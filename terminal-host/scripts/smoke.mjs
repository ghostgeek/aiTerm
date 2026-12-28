import { spawn } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decode, encode } from '@msgpack/msgpack';

const hostPath = process.env.AITERM_SMOKE_HOST
  ? path.resolve(process.env.AITERM_SMOKE_HOST)
  : fileURLToPath(new URL('../dist/terminal-host.mjs', import.meta.url));
const nodePath = process.env.AITERM_SMOKE_NODE
  ? path.resolve(process.env.AITERM_SMOKE_NODE)
  : process.execPath;
const child = spawn(nodePath, [hostPath], {
  cwd: process.cwd(),
  stdio: ['pipe', 'pipe', 'pipe'],
});

let childStderr = '';
child.stderr.on('data', (chunk) => {
  childStderr += chunk.toString('utf8');
});

let buffered = Buffer.alloc(0);
let nextId = 1;
const pending = new Map();
const outputWaiters = [];
let outputText = '';
let lastEndSeq = 0;
let exitInfo = null;

function writeFrame(message) {
  const payload = encode(message);
  const header = Buffer.allocUnsafe(4);
  header.writeUInt32BE(payload.byteLength, 0);
  child.stdin.write(Buffer.concat([header, Buffer.from(payload)]));
}

function handleMessage(message) {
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
    outputText += message.payload.data;
    lastEndSeq = Math.max(lastEndSeq, message.payload.endSeq);
    for (const waiter of [...outputWaiters]) {
      if (outputText.includes(waiter.marker)) {
        outputWaiters.splice(outputWaiters.indexOf(waiter), 1);
        clearTimeout(waiter.timer);
        waiter.resolve();
      }
    }
  }
  if (message.event === 'exit') {
    exitInfo = message.payload;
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
    handleMessage(decode(payload));
  }
});

function request(method, params, timeoutMs = 10_000) {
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

function waitForOutput(marker, timeoutMs) {
  if (outputText.includes(marker)) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const waiter = {
      marker,
      resolve,
      timer: setTimeout(() => {
        outputWaiters.splice(outputWaiters.indexOf(waiter), 1);
        reject(new Error(`output marker not observed: ${marker}`));
      }, timeoutMs),
    };
    outputWaiters.push(waiter);
  });
}

async function run() {
  const init = await request('init', { protocolVersion: 1, maxSessions: 16, logLevel: 'info' });
  const shell = process.platform === 'win32' ? 'cmd.exe' : '/bin/sh';
  const created = await request('create', {
    requestId: 'smoke-create-1',
    shell,
    args: [],
    cwd: process.cwd(),
    cols: 80,
    rows: 24,
  });
  await request('write', {
    sessionId: created.sessionId,
    data: process.platform === 'win32' ? 'echo AITERM_SMOKE\r\n' : 'echo AITERM_SMOKE\n',
  });
  await waitForOutput('AITERM_SMOKE', 10_000);
  await request('ackOutput', {
    sessionId: created.sessionId,
    streamEpoch: created.streamEpoch,
    seq: lastEndSeq,
  });
  await request('kill', { sessionId: created.sessionId });
  await request('shutdown', {});
  const [code] = await once(child, 'exit');
  if (code !== 0) {
    throw new Error(`host exited with code ${code}`);
  }
  if (!exitInfo) {
    throw new Error('exit event was not observed');
  }
  console.log(JSON.stringify({
    ok: true,
    node: init.nodeVersion,
    nodePty: init.nodePtyVersion,
    conpty: init.conptyVersion,
    sessionId: created.sessionId,
    finalSeq: exitInfo.finalSeq,
    exitCode: exitInfo.exitCode,
  }, null, 2));
}

const timeout = setTimeout(() => {
  child.kill();
  console.error('smoke timed out');
  process.exit(1);
}, 20_000);

try {
  await run();
  clearTimeout(timeout);
} catch (error) {
  clearTimeout(timeout);
  child.kill();
  console.error(error instanceof Error ? error.message : String(error));
  if (childStderr) {
    console.error(childStderr);
  }
  process.exit(1);
}
