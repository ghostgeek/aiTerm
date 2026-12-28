import { readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

export const HOST_VERSION = '0.1.0';
export const NODE_PTY_VERSION = '1.1.0';

export async function readConptyVersion(): Promise<string | null> {
  if (process.platform !== 'win32') {
    return null;
  }
  try {
    const require = createRequire(import.meta.url);
    const packageJson = require.resolve('node-pty/package.json');
    const conptyRoot = path.join(path.dirname(packageJson), 'third_party', 'conpty');
    const versions = await readdir(conptyRoot);
    return versions[0] ?? null;
  } catch {
    return null;
  }
}
