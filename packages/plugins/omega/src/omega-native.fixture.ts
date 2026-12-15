// The native suites' kernel options, prepared exactly as `tau prepare omega` would: the closure is unpacked from a
// layer archive, verified against its pin and sealed in a digest-keyed store. The archives come from the seed
// `omega:prepare-layer` staged (out/omega-layer/seed), so the suites never use the network and a change to the Go
// worker is tested from its own build. Two closures: the shipped compile-only worker, and the probe worker (the same
// source with the `omega_probe` tag, which adds the `stress` method the sandbox and lifecycle suites drive).
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { createPreparationHost, parsePluginDeployment } from '@taucad/runtime/preparation/node';
import type { ClosureReceipt } from '@taucad/runtime/preparation/node';
import type { z } from 'zod';

import { omegaLaunchSet, omegaNative } from '#native.js';
import { composeManifest, omegaLayerRecordSchema, omegaLayerTargets } from '#omega-layer.js';
import type { omegaClosureSchema } from '#omega.schemas.js';

type OmegaClosureOptions = z.infer<typeof omegaClosureSchema>;

/** The workspace root. */
export const workspaceRoot = resolve(import.meta.dirname, '../../../..');
/** Where `omega:prepare-layer` writes layers and their seed. */
export const layerRoot = resolve(workspaceRoot, 'out/omega-layer');
/** The seed directory every suite prepares from. */
export const seedRoot = resolve(layerRoot, 'seed');
/** This host as a layer target, when the worker is built for it and the native sandbox can contain it. */
export const hostTarget = omegaLayerTargets.find(
  (target) => target === `${process.platform}-${process.arch}` && !target.startsWith('win32-'),
);

/** The checked-in manifest, as `tau prepare omega` reads it. */
export const pinnedDeployment = parsePluginDeployment(
  JSON.parse(readFileSync(resolve(import.meta.dirname, '../tau-plugin.json'), 'utf8')),
  '@taucad/omega tau-plugin.json',
);

const recordPath = (directory: string): string => resolve(layerRoot, directory, 'tau-layer.json');
const hostRecord = recordPath(hostTarget ?? 'unavailable');
const probeRecord = recordPath(`${hostTarget ?? 'unavailable'}-probe`);

/** Whether the shipped worker's layer exists for this host. */
export const nativeWorkerAvailable = hostTarget !== undefined && existsSync(hostRecord);
/** Whether the probe worker's layer exists for this host. */
export const probeWorkerAvailable = hostTarget !== undefined && existsSync(probeRecord);

/**
 * Seal one layer's closure offline, as `tau prepare omega` would from a seed.
 * @param record - A `tau-layer.json` the prepare script wrote.
 * @param store - Workspace-relative store root.
 * @param seed - The seed directory holding the layer archive.
 * @returns The sealed closure's receipt.
 */
export const prepareOmegaLayer = async (record: string, store: string, seed = seedRoot): Promise<ClosureReceipt> => {
  const layer = omegaLayerRecordSchema.parse(JSON.parse(readFileSync(record, 'utf8')));
  // A probe or full layer is never composed into the checked-in manifest; the suites give it a manifest of its own.
  const deployment = parsePluginDeployment(composeManifest([layer]), 'omega native test manifest');
  const host = createPreparationHost({
    plugins: [{ package: '@taucad/omega', deployment, launchSet: omegaLaunchSet }],
    store: resolve(workspaceRoot, store),
    seed,
  });
  try {
    const outcome = await host.prepare({
      package: '@taucad/omega',
      offline: true,
      signal: AbortSignal.timeout(120_000),
    });
    const receipt = outcome.status === 'ready' ? outcome.receipts['engine'] : undefined;
    if (receipt === undefined) {
      throw new Error(`Preparing the Omega test closure ended ${JSON.stringify(outcome)}.`);
    }
    return receipt;
  } finally {
    host.dispose();
  }
};

const unavailable: OmegaClosureOptions = {
  executablePath: resolve(layerRoot, 'unavailable/bin/omega'),
  executableSha256: '0'.repeat(64),
  runtimePath: resolve(layerRoot, 'unavailable'),
};

/** The shipped worker's sealed closure, when this host has one. */
export const nativeReceipt: ClosureReceipt | undefined = nativeWorkerAvailable
  ? await prepareOmegaLayer(hostRecord, 'out/cache/omega/store')
  : undefined;

/**
 * The prepared closure the suites pass as the kernel's `closure` option; on a host that skips the native suites, a
 * schema-valid closure that names no file, so the suites still define their runtimes and launch nothing.
 */
export const nativeKernelOptions: OmegaClosureOptions =
  nativeReceipt === undefined ? unavailable : omegaNative.optionsFromClosure(nativeReceipt);

/** The probe worker's closure options, for the sandbox and lifecycle suites. */
export const probeKernelOptions: OmegaClosureOptions = probeWorkerAvailable
  ? omegaNative.optionsFromClosure(await prepareOmegaLayer(probeRecord, 'out/cache/omega/probe-store'))
  : unavailable;
