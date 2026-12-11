import { build } from 'esbuild';
import { chmod } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outfile = path.join(root, 'out/orchestrator/cos.cjs');
await build({
  absWorkingDir: root, entryPoints: ['src/orchestrator/cli.ts'],
  outfile, platform: 'node', target: 'node22', format: 'cjs',
  bundle: true, packages: 'external',
  banner: { js: '#!/usr/bin/env node' }
});
await chmod(outfile, 0o755);
console.log('COS Orchestrator built: out/orchestrator/cos.cjs');
