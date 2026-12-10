/**
 * Upstream half of `acceptance.mts`: settles a tscircuit project with an upstream `@tscircuit/core`
 * install, called directly with the platform object Tau's kernel passes, and prints the corpus
 * measurements as one JSON line. Runs under bun, as the 2026-12-09 review's `core-route-probe.tsx`
 * did, so its numbers (route hash included) are comparable with that evidence.
 *
 * Usage (normally spawned by acceptance.mts):
 *   bun scripts/acceptance-upstream.mts <install dir> <project dir> <entry> [--placement-gate]
 *
 * `<project dir>` must resolve `react` from `<install dir>` (acceptance.mts links its node_modules).
 * Without `--placement-gate` the platform sets `placementDrcChecksDisabled`, as blueprint R11 has Tau do.
 *
 * Exit codes:
 *   0  Measured
 *   1  Bad arguments or the project failed to settle
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

import { measureCircuit, probeRouteSha256 } from '#fixtures/corpus/measure.js';
import type { CorpusElement } from '#fixtures/corpus/measure.js';

type CoreModule = {
  RootCircuit: new (options: { platform: Record<string, unknown> }) => {
    add(element: unknown): void;
    renderUntilSettled(): Promise<void>;
    getCircuitJson(): CorpusElement[];
  };
};
type ReactModule = {
  default: {
    createElement(type: unknown, props: Record<string, unknown>): unknown;
  };
};

const main = async (): Promise<void> => {
  const [installDirectory, projectDirectory, entry, ...flags] = process.argv.slice(2);
  if (!installDirectory || !projectDirectory || !entry) {
    throw new Error('usage: bun acceptance-upstream.mts <install dir> <project dir> <entry> [--placement-gate]');
  }
  const modules = join(installDirectory, 'node_modules');
  const core = (await import(pathToFileURL(join(modules, '@tscircuit/core/dist/index.js')).href)) as CoreModule;
  const react = (await import(pathToFileURL(join(modules, 'react/index.js')).href)) as ReactModule;
  const project = (await import(pathToFileURL(join(projectDirectory, entry)).href)) as { default: unknown };
  const { version } = JSON.parse(await readFile(join(modules, '@tscircuit/core/package.json'), 'utf8')) as {
    version: string;
  };

  const platform: Record<string, unknown> = { autorouter: 'auto' };
  if (!flags.includes('--placement-gate')) {
    platform['placementDrcChecksDisabled'] = true;
  }
  const started = performance.now();
  const circuit = new core.RootCircuit({ platform });
  circuit.add(react.default.createElement(project.default, {}));
  await circuit.renderUntilSettled();
  const circuitJson = circuit.getCircuitJson();
  /** Milliseconds. */
  const settleTime = Math.round(performance.now() - started);

  process.stdout.write(
    `${JSON.stringify({
      engine: version,
      platform,
      settleTime,
      circuit: await measureCircuit(circuitJson),
      probeRouteSha256: await probeRouteSha256(circuitJson),
      firstErrors: circuitJson
        .filter((element) => element.type.endsWith('_error'))
        .slice(0, 8)
        .map((element) => `${element.type}: ${String(element['message']).slice(0, 240)}`),
    })}\n`,
  );
};

try {
  await main();
  process.exit(0);
} catch (error) {
  console.error('acceptance-upstream failed:', error);
  process.exit(1);
}
