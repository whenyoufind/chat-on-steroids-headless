import { mkdir, lstat, readlink, symlink, realpath } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const target = await realpath(path.join(root, 'out/orchestrator/cos.cjs'));
const directory = path.resolve(process.env.COS_BIN_DIR || path.join(os.homedir(), '.local/bin'));
const name = path.join(directory, 'cos');
await mkdir(directory, { recursive: true });
try {
  await symlink(target, name);
} catch (error) {
  if (error.code !== 'EEXIST' || !(await lstat(name)).isSymbolicLink() ||
      path.resolve(directory, await readlink(name)) !== target) throw new Error('Refusing to overwrite existing ' + name);
}
console.log('Installed ' + name + ' -> ' + target);
console.log('Ensure this bin directory is on PATH, or use the absolute path.');
