import { describe, expect, it, vi } from 'vitest';
import { createKernelSuccess } from '#kernels/kernel-helpers.js';
import { KernelRuntimeWorker } from '#framework/kernel-runtime-worker.js';
import { defineKernelV2 } from '#types/runtime-kernel-v2.types.js';
import type { KernelInterrupt, KernelRuntime } from '#types/runtime-kernel.types.js';
import { defineRuntime } from '#worker/runtime-definition.js';
import { abortReason } from '#types/runtime-wire.types.js';
import { checkAbort } from '#framework/cooperative-abort.js';
import type { InterruptHandoff } from '#framework/interrupt-handoff.js';
import { signalDocumentAbort } from '#transport/_internal/abort-channel.js';
/* oxlint-disable no-restricted-imports, import/extensions -- Runtime-private white-box fixture. */
import {
  createGeometryFile,
  initializeWorkerForTesting,
  seedTestFileSystem,
} from '../../test/support/kernel-worker.fixture.js';
import { runtimeDocumentIdSchema } from '#types/runtime-ids.js';
import type { RuntimeEvaluationId } from '#types/runtime-ids.js';
/* oxlint-enable no-restricted-imports, import/extensions */

const parameters = {
  schema: {
    $schema: 'https://json-structure.org/meta/extended/v0/#',
    $id: 'urn:taucad:test:interrupt-kernel',
    $uses: ['JSONSchemaUnits'],
    name: 'InterruptKernelParameters',
    type: 'object',
  },
  defaults: {},
} as const;

type Build = {
  /** What `armInterrupt` answered, or undefined when the runtime has none. */
  readonly armed: boolean | undefined;
  /** The cancel word when the build checked it. */
  readonly cancel: number;
};

/** A kernel whose evaluate arms an interrupt on `buffer`, then waits on `hold` before reading its cancel word. */
const interruptKernel = (buffer: ArrayBufferLike, hold: (runtime: KernelRuntime) => Promise<void>, builds: Build[]) => {
  let epoch = 0;
  return defineKernelV2({
    id: 'interrupt',
    extensions: ['circuit'] as const,
    name: 'Interrupt',
    version: '1.0.0',
    views: {},
    exports: {},
    async initialize() {
      return {};
    },
    async resolve({ entryPath }) {
      return { resolved: [entryPath], unresolved: [] };
    },
    async describe() {
      return createKernelSuccess({ parameters });
    },
    async evaluate(_input, runtime) {
      epoch += 1;
      const interrupt: KernelInterrupt = { words: { buffer, index: 0 }, epoch };
      const armed = runtime.armInterrupt?.(interrupt);
      await hold(runtime);
      builds.push({ armed, cancel: Atomics.load(new Int32Array(buffer), 1) });
      checkAbort();
      return { handle: {}, views: [] as const, exports: [] as const };
    },
  })();
};

const openDocument = (worker: KernelRuntimeWorker, intent = 0): void => {
  worker.handleOpenDocument({
    documentId: runtimeDocumentIdSchema.parse('doc'),
    intent,
    file: createGeometryFile('model.circuit'),
    parameters: {},
    watch: false,
  });
};

describe('KernelRuntime.armInterrupt', () => {
  it('hands shared words to the client once, and a won abort raises the running build epoch from the client', async () => {
    const words = new SharedArrayBuffer(8);
    const builds: Build[] = [];
    let release: (() => void) | undefined;
    let armedBuild: (() => void) | undefined;
    const armedBuildPromise = new Promise<void>((resolve) => {
      armedBuild = resolve;
    });
    const kernel = interruptKernel(
      words,
      async () => {
        armedBuild?.();
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      },
      builds,
    );
    await seedTestFileSystem({ 'model.circuit': 'board' });
    const worker = new KernelRuntimeWorker({ runtime: defineRuntime({ kernels: [kernel] }) });
    await initializeWorkerForTesting(worker);
    const signalBuffer = new SharedArrayBuffer(8);
    worker.setSignalBuffer(signalBuffer);
    const handoffs: InterruptHandoff[] = [];
    worker.onInterruptWords = (handoff) => {
      handoffs.push(handoff);
    };
    let evaluationId: RuntimeEvaluationId | undefined;
    worker.onDocumentProgressUpdate = (event) => {
      if (event.phase === 'evaluate') {
        evaluationId = event.evaluationId;
      }
    };
    const evaluated: Array<Parameters<NonNullable<KernelRuntimeWorker['onEvaluated']>>[0]> = [];
    worker.onEvaluated = (event) => {
      evaluated.push(event);
    };
    try {
      openDocument(worker);
      await armedBuildPromise;
      expect(handoffs).toHaveLength(1);
      expect(handoffs[0]).toMatchObject({ buffer: words, index: 0 });
      expect(Atomics.load(new Int32Array(words), 1)).toBe(0);
      expect(signalDocumentAbort(signalBuffer, evaluationId!, undefined, abortReason.superseded, handoffs[0])).toBe(
        true,
      );
      // The client raised the cancel word before the build's thread ran again.
      expect(Atomics.load(new Int32Array(words), 1)).toBe(1);
      release?.();
      await vi.waitFor(() => {
        expect(builds).toHaveLength(1);
      });
      expect(builds[0]).toEqual({ armed: true, cancel: 1 });
      expect(evaluated.some((event) => event.success)).toBe(false);
    } finally {
      release?.();
      await worker.cleanup();
    }
  });

  it('cancels locally when the abort was won before the slot named the build', async () => {
    const words = new SharedArrayBuffer(8);
    const builds: Build[] = [];
    const kernel = interruptKernel(words, async () => undefined, builds);
    await seedTestFileSystem({ 'model.circuit': 'board' });
    const worker = new KernelRuntimeWorker({ runtime: defineRuntime({ kernels: [kernel] }) });
    await initializeWorkerForTesting(worker);
    const signalBuffer = new SharedArrayBuffer(8);
    worker.setSignalBuffer(signalBuffer);
    const handoffs: InterruptHandoff[] = [];
    worker.onInterruptWords = (handoff) => {
      handoffs.push(handoff);
    };
    worker.onDocumentProgressUpdate = (event) => {
      if (event.phase === 'evaluate') {
        // The client has no words yet: only the document word changes.
        expect(signalDocumentAbort(signalBuffer, event.evaluationId, undefined, abortReason.superseded)).toBe(true);
      }
    };
    try {
      openDocument(worker);
      await vi.waitFor(() => {
        expect(builds).toHaveLength(1);
      });
      expect(handoffs).toHaveLength(1);
      expect(builds[0]).toEqual({ armed: true, cancel: 1 });
    } finally {
      await worker.cleanup();
    }
  });

  it('publishes each build of the same words in their one hand-off, under its own operation', async () => {
    const words = new SharedArrayBuffer(8);
    const builds: Build[] = [];
    const kernel = interruptKernel(words, async () => undefined, builds);
    await seedTestFileSystem({ 'model.circuit': 'board' });
    const worker = new KernelRuntimeWorker({ runtime: defineRuntime({ kernels: [kernel] }) });
    await initializeWorkerForTesting(worker);
    worker.setSignalBuffer(new SharedArrayBuffer(8));
    const handoffs: InterruptHandoff[] = [];
    worker.onInterruptWords = (handoff) => {
      handoffs.push(handoff);
    };
    const evaluationIds: string[] = [];
    worker.onDocumentProgressUpdate = (event) => {
      if (event.phase === 'evaluate') {
        evaluationIds.push(event.evaluationId);
      }
    };
    try {
      openDocument(worker);
      await vi.waitFor(() => {
        expect(builds).toHaveLength(1);
      });
      worker.handleUpdateDocument({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        intent: 1,
        parameters: { revision: 2 },
      });
      await vi.waitFor(() => {
        expect(builds).toHaveLength(2);
      });
      expect(builds.map((build) => build.armed)).toEqual([true, true]);
      expect(handoffs).toHaveLength(1);
      const slot = Atomics.load(new BigUint64Array(handoffs[0]!.slot, 0, 1), 0);
      expect(slot).toBe(BigInt(evaluationIds.at(-1)!) * 4_294_967_296n + 2n);
    } finally {
      await worker.cleanup();
    }
  });

  it.each([
    { host: 'unshared words', words: new ArrayBuffer(8), signal: true, listens: true },
    { host: 'a host without a signal buffer', words: new SharedArrayBuffer(8), signal: false, listens: true },
    { host: 'a worker no client listens to', words: new SharedArrayBuffer(8), signal: true, listens: false },
  ] as const)('arms nothing for $host, so the build stops between calls', async ({ words, signal, listens }) => {
    const builds: Build[] = [];
    const kernel = interruptKernel(words, async () => undefined, builds);
    await seedTestFileSystem({ 'model.circuit': 'board' });
    const worker = new KernelRuntimeWorker({ runtime: defineRuntime({ kernels: [kernel] }) });
    await initializeWorkerForTesting(worker);
    if (signal) {
      worker.setSignalBuffer(new SharedArrayBuffer(8));
    }
    const handoffs: InterruptHandoff[] = [];
    if (listens) {
      worker.onInterruptWords = (handoff) => {
        handoffs.push(handoff);
      };
    }
    try {
      openDocument(worker);
      await vi.waitFor(() => {
        expect(builds).toHaveLength(1);
      });
      expect(builds[0]).toEqual({ armed: false, cancel: 0 });
      expect(handoffs).toHaveLength(0);
    } finally {
      await worker.cleanup();
    }
  });
});
