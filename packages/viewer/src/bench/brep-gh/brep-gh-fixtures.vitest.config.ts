import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { testReporters, testRetry } from '@taucad/vitest-ci';
import { defineConfig } from 'vitest/config';

/*
 * The bench's fixture generator (W20; `bench:brep-gh:fixtures`), in Node. Operator-run only: no CI lane and no other
 * config collects it. `replicad` resolves to the one copy the Replicad plugin uses, so the examples, the plugin's
 * render path and the generator share one OpenCascade instance.
 */
const repoRoot = resolve(import.meta.dirname, '../../../../..');
const fromPlugin = createRequire(join(repoRoot, 'packages/plugins/replicad/package.json'));
const replicadRoot = dirname(fromPlugin.resolve('replicad')).replace(/\/dist$/u, '');
const replicadManifest = JSON.parse(readFileSync(join(replicadRoot, 'package.json'), 'utf8')) as { module: string };

export default defineConfig({
  cacheDir: '../../node_modules/.cache/viewer-brep-gh-fixtures',
  resolve: {
    alias: [{ find: /^replicad$/u, replacement: join(replicadRoot, replicadManifest.module) }],
  },
  test: {
    environment: 'node',
    include: ['src/bench/brep-gh/brep-gh-fixtures-generate.browser.test.ts'],
    reporters: testReporters('verbose'),
    retry: testRetry(),
  },
});
