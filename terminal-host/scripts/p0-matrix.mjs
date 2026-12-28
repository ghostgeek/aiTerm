import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decode, encode } from '@msgpack/msgpack';

const hostPath = fileURLToPath(new URL('../dist/terminal-host.mjs', import.meta.url));
const cyclesArg = process.argv.find((value) => value.startsWith('--cycles='));
const cycles = cyclesArg ? Number(cyclesArg.slice('--cycles='.length)) : 50;
const concurrencyArg = process.argv.find((value) => value.startsWith('--concurrency='));
const concurrency = concurrencyArg ? Number(concurrencyArg.slice('--concurrency='.length)) : 9;
const outArg = process.argv.find((value) => value.startsWith('--out='));
const reportPath = outArg ? path.resolve(outArg.slice('--out='.length)) : null;

if (!Number.isInteger(cycles) || cycles < 0 || cycles > 1_000) {
  throw new Error('--cycles must be an integer between 0 and 1000');
}
if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 64) {
  throw new Error('--concurrency must be an integer between 1 and 64');
}

const child = spawn(process.execPath, [hostPath], {
  cwd: process.cwd(),
  stdio: ['pipe', 'pipe', 'pipe'],
});
const hostExitPromise = once(child, 'exit');

let stderr = '';
child.stderr.on('data', (chunk) => {
  stderr += chunk.toString('utf8');
});

let buffered = Buffer.alloc(0);
let nextId = 1;
const pending = new Map();
const outputs = new Map();
const exits = new Map();
const exitObservedAt = new Map();
const killStartedAt = new Map();
let hostExit = null;

function writeFrame(message) {
  const payload = encode(message);
  const header = Buffer.allocUnsafe(4);
  header.writeUInt32BE(payload.byteLength, 0);
  child.stdin.write(Buffer.concat([header, Buffer.from(payload)]));
}

function onMessage(message) {
  if (typeof message.id === 'number') {
    const entry = pending.get(message.id);
    if (!entry) {
      return;
    }
    pending.delete(message.id);
    clearTimeout(entry.timer);
    if (message.ok) {
      entry.resolve(message.result);
    } else {
      entry.reject(new Error(`${message.error.code}: ${message.error.message}`));
    }
    return;
  }
  if (message.event === 'output') {
    const { sessionId, data } = message.payload;
    outputs.set(sessionId, (outputs.get(sessionId) ?? '') + data);
  } else if (message.event === 'exit') {
    exits.set(message.payload.sessionId, message.payload);
    exitObservedAt.set(message.payload.sessionId, Date.now());
  } else if (message.event === 'host-exit') {
    hostExit = message.payload;
  }
}

child.stdout.on('data', (chunk) => {
  buffered = buffered.length === 0 ? chunk : Buffer.concat([buffered, chunk]);
  while (buffered.length >= 4) {
    const length = buffered.readUInt32BE(0);
    if (buffered.length < 4 + length) {
      break;
    }
    const payload = buffered.subarray(4, 4 + length);
    buffered = buffered.subarray(4 + length);
    onMessage(decode(payload));
  }
});

function request(method, params, timeoutMs = 15_000) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`${method} timed out`));
    }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    writeFrame({ id, method, params });
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(check, label, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) {
      return;
    }
    await sleep(15);
  }
  throw new Error(`timed out waiting for ${label}`);
}

async function createSession(requestId, options) {
  const created = await request('create', {
    requestId,
    cols: 80,
    rows: 24,
    ...options,
  });
  return created.sessionId;
}

async function killAndWait(sessionId, timeoutMs = 20_000) {
  killStartedAt.set(sessionId, Date.now());
  await request('kill', { sessionId });
  try {
    await waitFor(() => exits.has(sessionId), `exit ${sessionId}`, timeoutMs);
  } catch (error) {
    const listed = await request('list', {});
    const session = listed.sessions?.find((entry) => entry.sessionId === sessionId);
    let pidAlive = null;
    if (typeof session?.pid === 'number') {
      try {
        process.kill(session.pid, 0);
        pidAlive = true;
      } catch {
        pidAlive = false;
      }
    }
    throw new Error(
      `${error instanceof Error ? error.message : String(error)}; state=${session?.state ?? 'missing'}; pidAlive=${pidAlive}`,
    );
  }
  const observedAt = exitObservedAt.get(sessionId) ?? Date.now();
  return {
    ...exits.get(sessionId),
    killDurationMs: observedAt - (killStartedAt.get(sessionId) ?? observedAt),
  };
}

function shellCommand() {
  return process.platform === 'win32' ? 'cmd.exe' : '/bin/sh';
}

async function runMatrix() {
  const startedAt = Date.now();
  const checks = [];
  const maxSessions = Math.max(16, concurrency);
  const init = await request('init', { protocolVersion: 1, maxSessions, logLevel: 'info' });
  checks.push({ name: 'handshake', ok: init.protocolVersion === 1, nodePty: init.nodePtyVersion, conpty: init.conptyVersion });

  const shell = shellCommand();
  const command = await createSession('matrix-command', { shell });
  const commandMarker = process.platform === 'win32' ? 'echo CMD_MATRIX_OK\r\n' : 'echo CMD_MATRIX_OK\n';
  await request('write', { sessionId: command, data: commandMarker });
  await waitFor(() => outputs.get(command)?.includes('CMD_MATRIX_OK'), 'shell output');
  await request('resize', { sessionId: command, cols: 110, rows: 32 });
  checks.push({ name: 'shell-output-and-resize', ok: true });
  await killAndWait(command);

  const utf8 = await createSession('matrix-utf8', {
    shell: process.execPath,
    args: ['-e', 'process.stdout.write("UTF8_中文_🙂")'],
  });
  await waitFor(() => exits.has(utf8), 'utf8 exit');
  checks.push({
    name: 'utf8-output',
    ok: outputs.get(utf8)?.includes('UTF8_中文_🙂') ?? false,
    finalSeq: exits.get(utf8)?.finalSeq,
  });

  if (process.platform === 'win32') {
    const powershell = await createSession('matrix-powershell', {
      shell: 'powershell.exe',
      args: ['-NoLogo', '-NoProfile', '-Command', 'Write-Output PS_MATRIX_OK'],
    });
    await waitFor(() => exits.has(powershell), 'powershell exit');
    checks.push({
      name: 'powershell',
      ok: outputs.get(powershell)?.includes('PS_MATRIX_OK') ?? false,
      exitCode: exits.get(powershell)?.exitCode,
    });
  }

  const concurrentIds = await Promise.all(Array.from(
    { length: concurrency },
    (_, index) => createSession(`matrix-concurrent-${index + 1}`, { shell }),
  ));
  await Promise.all(concurrentIds.map((sessionId, index) => {
    const marker = `CONCURRENT_${index + 1}`;
    return request('write', {
      sessionId,
      data: process.platform === 'win32' ? `echo ${marker}\r\n` : `echo ${marker}\n`,
    });
  }));
  await Promise.all(concurrentIds.map((sessionId, index) => waitFor(
    () => outputs.get(sessionId)?.includes(`CONCURRENT_${index + 1}`),
    `concurrent marker ${index + 1}`,
    15_000,
  )));
  const concurrentExits = await Promise.all(concurrentIds.map((sessionId) => killAndWait(sessionId)));
  const killDurationsMs = concurrentExits.map((entry) => entry.killDurationMs);
  checks.push({
    name: `${concurrency}-concurrent-sessions`,
    ok: true,
    sessions: concurrency,
    maxKillDurationMs: Math.max(...killDurationsMs),
  });

  const cycleStart = Date.now();
  for (let index = 0; index < cycles; index += 1) {
    const sessionId = await createSession(`matrix-cycle-${index}`, { shell });
    await killAndWait(sessionId);
  }
  const cycleMs = Date.now() - cycleStart;
  checks.push({ name: 'create-close-cycles', ok: true, cycles, totalMs: cycleMs });

  await request('shutdown', {});
  const [exitCode] = await hostExitPromise;
  if (exitCode !== 0) {
    throw new Error(`terminal-host exited with code ${exitCode}`);
  }

  return {
    ok: checks.every((check) => check.ok),
    generatedAt: new Date().toISOString(),
    platform: process.platform,
    arch: process.arch,
    osRelease: os.release(),
    osVersion: os.version(),
    node: process.version,
    concurrency,
    host: {
      version: init.hostVersion,
      nodePty: init.nodePtyVersion,
      conpty: init.conptyVersion,
    },
    durationMs: Date.now() - startedAt,
    checks,
  };
}

const timeout = setTimeout(() => {
  child.kill();
  console.error('p0 matrix timed out');
  process.exit(1);
}, 180_000);

try {
  const report = await runMatrix();
  clearTimeout(timeout);
  if (reportPath) {
    await mkdir(path.dirname(reportPath), { recursive: true });
    await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  }
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) {
    process.exitCode = 1;
  }
} catch (error) {
  clearTimeout(timeout);
  child.kill();
  console.error(error instanceof Error ? error.message : String(error));
  if (stderr) {
    console.error(stderr);
  }
  process.exit(1);
}
