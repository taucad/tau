/**
 * A kernel's `identityOptions` names the initialization options one build's keys read, given that build's
 * construction options. An option it leaves out enters no key; a kernel without it keys every option.
 */

import { describe, it, expect, vi } from 'vitest';
import { z } from 'zod';
import { KernelRuntimeWorker } from '#framework/kernel-runtime-worker.js';
import { defineRuntime } from '#worker/runtime-definition.js';
import { defineMiddlewareV2 as defineMiddleware } from '#middleware/runtime-middleware-v2.js';
import { defineKernelV2 as defineKernel } from '#types/runtime-kernel-v2.types.js';
/* oxlint-disable no-restricted-imports, import/extensions -- Runtime-private white-box fixture stays outside the package build graph. */
import {
  createGeometryFile,
  initializeWorkerForTesting,
  seedTestFileSystem,
} from '../../test/support/kernel-worker.fixture.js';
import { runtimeDocumentIdSchema, runtimeRequestIdSchema, runtimeSubscriptionIdSchema } from '#types/runtime-ids.js';
/* oxlint-enable no-restricted-imports, import/extensions */

const entry = 'main.ts';

const declaration = {
  schema: {
    $schema: 'https://json-structure.org/meta/extended/v0/#',
    $id: 'urn:taucad:test:identity-options',
    $uses: ['JSONSchemaUnits'],
    name: 'IdentityOptions',
    type: 'object',
    properties: { width: { type: 'double' } },
  },
  defaults: { width: 1 },
} as const;

type KernelOptions = { artifact?: 'serial' | 'multi'; heap?: number };

/** The evaluate key one document's first evaluation is keyed on, for one kernel configuration. */
const evaluateKey = async (input: {
  kernelOptions: KernelOptions;
  lane: 'fast' | 'exact';
  /** `lane-aware`: the exact lane reads no option. `lane-blind`: both lanes read `artifact` alone. */
  identity: 'lane-aware' | 'lane-blind' | false;
}): Promise<string> => {
  const keys: string[] = [];
  const kernel = defineKernel({
    id: 'identity-kernel',
    extensions: ['ts'],
    detectImport: /from 'identity-kernel'/,
    name: 'Identity kernel',
    version: '1.0.0',
    optionsSchema: z.object({
      artifact: z.enum(['serial', 'multi']).default('serial'),
      heap: z.number().default(1536),
    }),
    ...(input.identity === 'lane-aware'
      ? {
          // The exact lane always runs the serial artifact, and no byte reads the heap policy.
          identityOptions: ({ artifact }: { artifact: 'serial' | 'multi' }, build?: { lane: 'fast' | 'exact' }) =>
            build?.lane === 'exact' ? {} : { artifact },
        }
      : {}),
    ...(input.identity === 'lane-blind'
      ? { identityOptions: ({ artifact }: { artifact: 'serial' | 'multi' }) => ({ artifact }) }
      : {}),
    evaluateOptionsSchema: z.object({ lane: z.enum(['fast', 'exact']).default('fast') }),
    views: { display: { title: 'Display', mimeType: 'image/svg+xml' } },
    exports: {},
    async initialize() {
      return {};
    },
    async resolve({ entryPath }) {
      return { resolved: [entryPath], unresolved: [] };
    },
    async describe() {
      return { success: true, data: { parameters: declaration }, issues: [] };
    },
    async evaluate({ options }) {
      return { handle: { lane: options.lane } };
    },
    async render({ handle }) {
      return { content: `<svg xmlns="http://www.w3.org/2000/svg"><text>${handle.lane}</text></svg>` };
    },
  })(input.kernelOptions);
  const keyObserver = defineMiddleware({
    id: 'key-observer',
    name: 'KeyObserver',
    preservesParameters: true,
    async wrapEvaluate(evaluation, handler, runtime) {
      keys.push(runtime.dependencyHash);
      return handler(evaluation);
    },
  })();
  await seedTestFileSystem({ [entry]: "import { box } from 'identity-kernel';" });
  const worker = new KernelRuntimeWorker({
    runtime: defineRuntime({ kernels: [kernel], middleware: [keyObserver] }),
  });
  await initializeWorkerForTesting(worker);
  try {
    worker.handleOpenDocument({
      documentId: runtimeDocumentIdSchema.parse('doc'),
      intent: 0,
      file: createGeometryFile(entry),
      parameters: {},
      evaluateOptions: { lane: input.lane },
      watch: false,
    });
    worker.handleOpenView({
      documentId: runtimeDocumentIdSchema.parse('doc'),
      subscriptionId: runtimeSubscriptionIdSchema.parse('view'),
      requestId: runtimeRequestIdSchema.parse('initial'),
      view: 'display',
    });
    await vi.waitFor(() => {
      expect(keys).toHaveLength(1);
    });
    return keys[0]!;
  } finally {
    await worker.cleanup();
  }
};

/** Each configuration's key in turn: the workers share the test filesystem. */
const keysFor = async (
  configurations: readonly KernelOptions[],
  input: { lane: 'fast' | 'exact'; identity: 'lane-aware' | 'lane-blind' | false },
): Promise<string[]> => {
  const keys: string[] = [];
  for (const kernelOptions of configurations) {
    // oxlint-disable-next-line no-await-in-loop -- one worker at a time over the shared test filesystem.
    keys.push(await evaluateKey({ kernelOptions, ...input }));
  }
  return keys;
};

describe('KernelWorker identityOptions', () => {
  it('should key an exact build alike across options it leaves out, and a fast build by its artifact', async () => {
    const exact = await keysFor(
      [
        { artifact: 'serial', heap: 1536 },
        { artifact: 'multi', heap: 1536 },
        { artifact: 'multi', heap: 512 },
      ],
      { lane: 'exact', identity: 'lane-aware' },
    );
    expect(new Set(exact).size).toBe(1);

    const fast = await keysFor(
      [
        { artifact: 'serial', heap: 1536 },
        { artifact: 'serial', heap: 512 },
        { artifact: 'multi', heap: 512 },
      ],
      { lane: 'fast', identity: 'lane-aware' },
    );
    expect(fast[1]).toBe(fast[0]);
    expect(fast[2]).not.toBe(fast[0]);
    expect(fast[0]).not.toBe(exact[0]);
  });

  it('should key the lane itself when both lanes read the same options', async () => {
    const configurations = [
      { artifact: 'serial', heap: 1536 },
      { artifact: 'serial', heap: 512 },
    ] as const;
    const fast = await keysFor(configurations, { lane: 'fast', identity: 'lane-blind' });
    const exact = await keysFor(configurations, { lane: 'exact', identity: 'lane-blind' });
    // Same projection in each lane: the heap enters neither key ...
    expect(fast[1]).toBe(fast[0]);
    expect(exact[1]).toBe(exact[0]);
    // ... so only the lane separates them.
    expect(exact[0]).not.toBe(fast[0]);
  });

  it('should key every option for a kernel that declares no identityOptions', async () => {
    const [serial, multi, smallHeap] = await keysFor([{ artifact: 'serial' }, { artifact: 'multi' }, { heap: 512 }], {
      lane: 'exact',
      identity: false,
    });
    expect(multi).not.toBe(serial);
    expect(smallHeap).not.toBe(serial);
  });
});
