import { buildSync } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const dir = mkdtempSync(join(tmpdir(), 'cindy-tool-fold-test-'));
try {
  const file = join(dir, 'source.test.cjs');
  buildSync({ entryPoints: ['src/__tests__/index.ts'], outfile: file, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const run = spawnSync(process.execPath, ['--test', file, '.tests/main.test.mjs'], { stdio: 'inherit' });
  process.exitCode = run.status ?? 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
