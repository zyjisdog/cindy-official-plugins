// Kernel unit cases for the tool-fold plugin. The kernel is TypeScript and
// ships as a bundle, so the cases are built the same way (with the plugin's
// own esbuild, installed by `npm ci`) and loaded through `node:test`.
import process from 'node:process';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const plugin = new URL('../cindy-tool-fold/', import.meta.url);
const esbuild = createRequire(new URL('package.json', plugin))('esbuild');

const outDir = mkdtempSync(join(tmpdir(), 'cindy-tool-fold-cases-'));
process.on('exit', () => rmSync(outDir, { recursive: true, force: true }));
await esbuild.build({
  entryPoints: [fileURLToPath(new URL('src/__tests__/index.ts', plugin))],
  bundle: true, format: 'esm', platform: 'node', target: 'node22',
  outfile: join(outDir, 'cases.mjs'), logLevel: 'silent',
});
// Importing at the top level registers the cases on the root test, which
// waits for this module to finish loading before it completes.
await import(pathToFileURL(join(outDir, 'cases.mjs')).href);
