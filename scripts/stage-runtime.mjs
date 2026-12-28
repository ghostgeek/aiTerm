import { chmod, copyFile, cp, mkdir, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runtimeDir = path.join(root, 'src-tauri', 'runtime');
const hostDist = path.join(root, 'terminal-host', 'dist', 'terminal-host.mjs');
const nodePtyDir = path.join(root, 'node_modules', 'node-pty');
const targetTriple = `${process.platform}-${process.arch}`;

if (!['win32', 'darwin', 'linux'].includes(process.platform)) {
  throw new Error(`unsupported platform: ${process.platform}`);
}

try {
  await rm(runtimeDir, { recursive: true, force: true });
} catch (error) {
  if (error && ['EBUSY', 'EPERM', 'EACCES'].includes(error.code)) {
    throw new Error(
      '无法更新 runtime：aiTerm 或 terminal-host 可能仍在运行。请先完全退出 aiTerm 后重试构建。',
      { cause: error },
    );
  }
  throw error;
}

const nodeDir = path.join(runtimeDir, 'node');
const nodeTarget = process.platform === 'win32'
  ? path.join(nodeDir, 'node.exe')
  : path.join(nodeDir, 'bin', 'node');
await mkdir(path.dirname(nodeTarget), { recursive: true });
await copyFile(process.execPath, nodeTarget);
if (process.platform !== 'win32') {
  await chmod(nodeTarget, 0o755);
}

const hostDir = path.join(runtimeDir, 'terminal-host');
await mkdir(hostDir, { recursive: true });
await copyFile(hostDist, path.join(hostDir, 'terminal-host.mjs'));

const nodePtyTarget = path.join(hostDir, 'node_modules', 'node-pty');
await mkdir(nodePtyTarget, { recursive: true });
for (const name of ['package.json', 'LICENSE']) {
  await copyFile(path.join(nodePtyDir, name), path.join(nodePtyTarget, name));
}
await cp(path.join(nodePtyDir, 'lib'), path.join(nodePtyTarget, 'lib'), { recursive: true });

const prebuildSource = path.join(nodePtyDir, 'prebuilds', targetTriple);
const prebuildTarget = path.join(nodePtyTarget, 'prebuilds', targetTriple);
await cp(prebuildSource, prebuildTarget, {
  recursive: true,
  filter: (source) => !source.endsWith('.pdb'),
});

if (process.platform === 'win32') {
  const conptySourceRoot = path.join(nodePtyDir, 'third_party', 'conpty');
  const conptyTargetRoot = path.join(nodePtyTarget, 'third_party', 'conpty');
  for (const version of await readdir(conptySourceRoot)) {
    const architecture = `win10-${process.arch}`;
    await cp(
      path.join(conptySourceRoot, version, architecture),
      path.join(conptyTargetRoot, version, architecture),
      { recursive: true },
    );
  }
}

console.log(`staged runtime: ${runtimeDir}`);
console.log(`node: ${nodeTarget}`);
console.log(`node-pty prebuild: ${targetTriple}`);
