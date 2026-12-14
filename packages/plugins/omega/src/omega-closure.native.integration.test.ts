// @vitest-environment node
/*
 * The checked-in manifest's closures, for every target it pins. An Omega closure is one archive unpacked into `bin/`,
 * so any host can seal any target's closure: the suite prepares each pinned target offline from the seed, with that
 * target's host indicators, and compares the sealed tree with the golden receipt. A seed that lacks a target's
 * archive skips that target; it never downloads. `TAU_OMEGA_RECORD_GOLDEN=1` rewrites the golden file instead.
 */
import { existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { createPreparationHost, targetKey } from '@taucad/runtime/preparation/node';
import type { ClosureReceipt, HostIndicators } from '@taucad/runtime/preparation/node';
import {
  appendGoldenSummary,
  compareWithGolden,
  installFetchTripwire,
  readGoldenReceipts,
} from '@taucad/runtime-testing/preparation';
import { beforeAll, describe, expect, it } from 'vitest';

import { omegaLaunchSet, omegaNative } from '#native.js';
import { pinnedDeployment, seedRoot, workspaceRoot } from '#omega-native.fixture.js';

const goldenPath = resolve(import.meta.dirname, '../tau-plugin.golden.json');
const golden = await readGoldenReceipts(goldenPath);
const record = process.env['TAU_OMEGA_RECORD_GOLDEN'] === '1';
const variants = pinnedDeployment.dependencies['engine'] ?? [];

const hex = (integrity: string): string =>
  Buffer.from(integrity.slice(integrity.indexOf('-') + 1), 'base64').toString('hex');

const cases = variants.flatMap(({ target, files }) => {
  if (target.runtime !== 'native') {
    return [];
  }
  const indicators: HostIndicators = {
    os: target.os,
    arch: target.arch,
    ...(target.os === 'linux' ? { libc: target.libc, libcVersion: target.libc === 'musl' ? '1.2.5' : '2.39' } : {}),
    ...(target.os === 'linux' ? {} : { osVersion: target.os === 'darwin' ? '15.0' : '10.0.26100' }),
    translated: false,
    wasm: { threads: true },
  };
  const seeded = files.every(({ integrity }) => existsSync(resolve(seedRoot, 'blobs/sha256', hex(integrity))));
  return [{ key: targetKey(target), indicators, seeded }];
});

const prepare = async (key: string, indicators: HostIndicators): Promise<ClosureReceipt> => {
  const host = createPreparationHost({
    plugins: [{ package: '@taucad/omega', deployment: pinnedDeployment, launchSet: omegaLaunchSet }],
    store: resolve(workspaceRoot, 'out/cache/omega/golden-store', key),
    seed: seedRoot,
    indicators,
  });
  try {
    const outcome = await host.prepare({
      package: '@taucad/omega',
      offline: true,
      signal: AbortSignal.timeout(120_000),
    });
    const receipt = outcome.status === 'ready' ? outcome.receipts['engine'] : undefined;
    if (receipt === undefined) {
      throw new Error(`Preparing the ${key} Omega closure ended ${JSON.stringify(outcome)}.`);
    }
    return receipt;
  } finally {
    host.dispose();
  }
};

describe('Omega pinned closures', () => {
  beforeAll(() => installFetchTripwire());

  const observed: Record<string, unknown> = {};

  it('should have a golden receipt for every target the manifest pins, and no other', () => {
    if (record) {
      return;
    }
    expect(Object.keys(golden).sort()).toEqual(cases.map(({ key }) => key).sort());
  });

  for (const { key, indicators, seeded } of cases) {
    it(`should seal the tree the golden receipt records for ${key}`, async (context) => {
      context.skip(!seeded, `the seed holds no archive for ${key}; run omega:prepare-layer-all`);
      const sealed = await prepare(key, indicators);
      const comparison = compareWithGolden(sealed, golden, key);
      await appendGoldenSummary('@taucad/omega engine', comparison);
      observed[key] = comparison.observed;
      if (record) {
        writeFileSync(goldenPath, `${JSON.stringify(observed, undefined, 2)}\n`);
        return;
      }

      // The message carries the observed entry, which is what a producer records when a pin moves.
      expect(comparison, JSON.stringify(comparison.observed)).toMatchObject({ status: 'match' });
      // One executable, its licence texts, its SBOM and the store's launch record; a launch reads the executable only.
      const options = omegaNative.optionsFromClosure(sealed);
      expect(options.executablePath).toBe(resolve(sealed.root, 'bin/omega'));
      expect(sealed.files.map(({ path }) => path).filter((path) => !path.startsWith('bin/licenses/'))).toEqual([
        'bin/omega',
        'bin/tau-omega-sbom.cdx.json',
        'launch.json',
      ]);
    });
  }
});
