/**
 * P5-MEM3 (copied from P5 C6/SG-0/SG-1): prepare the checked-in manifest's pinned PicoGK closure for this host (here darwin-arm64) into a
 * lane-owned store, exactly as `src/picogk-native.fixture.ts` does under TAU_PICOGK_CLOSURE=pinned, and print the
 * kernel options (paths and hashes only) as JSON.
 * Usage: node --import <oxc-node register> prepare-closure.mts <store-dir> <out.json>
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createPreparationHost, parsePluginDeployment } from '@taucad/runtime/preparation/node';
import { picogkLaunchSet, picogkOptionsFromClosure } from '@taucad/picogk';

const [store, out] = process.argv.slice(2);
if (!store || !out) throw new Error('usage: prepare-closure.mts <store> <out.json>');
const require = createRequire(import.meta.url);
const manifestPath = require.resolve('@taucad/picogk/tau-plugin.json');
const deployment = parsePluginDeployment(JSON.parse(readFileSync(manifestPath, 'utf8')), 'tau-plugin.json');
const host = createPreparationHost({
  plugins: [{ package: '@taucad/picogk', deployment, launchSet: picogkLaunchSet }],
  store,
  fetch: globalThis.fetch,
});
try {
  const started = performance.now();
  const outcome = await host.prepare({ package: '@taucad/picogk', signal: AbortSignal.timeout(10 * 60 * 1000) });
  const receipt = outcome.status === 'ready' ? outcome.receipts['runtime'] : undefined;
  if (!receipt) throw new Error(`prepare ended ${JSON.stringify(outcome).slice(0, 2000)}`);
  const options = picogkOptionsFromClosure(receipt);
  writeFileSync(out, JSON.stringify({ preparedMs: Math.round(performance.now() - started), options }, null, 1));
  console.log(JSON.stringify({ ok: true, preparedMs: Math.round(performance.now() - started) }));
} finally {
  host.dispose();
}
