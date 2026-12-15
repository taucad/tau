// @vitest-environment node
/*
 * Process lifetime of the Omega worker: protocol stdout stays clean, a hang ends at the request deadline, a crash
 * and a panic are reported and the next request gets a fresh worker, cancellation is cooperative where the worker
 * can observe it, and shutting a client down releases every process listener.
 */
import { assertRenderingSuccess, createTestRuntimeClient } from '@taucad/runtime-testing';
import { installFetchTripwire } from '@taucad/runtime-testing/preparation';
import { defineRuntime } from '@taucad/runtime/worker';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { omega } from '#index.js';
import { blendSource } from '#omega-models.fixture.js';
import { nativeKernelOptions, nativeWorkerAvailable, probeWorkerAvailable } from '#omega-native.fixture.js';
import { createProbe, outcomeSchema } from '#omega-probe.fixture.js';
import type { Probe } from '#omega-probe.fixture.js';
import { OmegaWorkerError } from '#omega-worker-error.js';

beforeAll(() => installFetchTripwire());

describe.runIf(probeWorkerAvailable)('Omega worker lifetime', () => {
  const probes: Probe[] = [];
  const start = (options?: { requestTimeout?: number }): Probe => {
    const probe = createProbe(options);
    probes.push(probe);
    return probe;
  };

  afterEach(async () => {
    await Promise.all(probes.splice(0).map(async (probe) => probe.dispose()));
  });

  it('should keep protocol stdout clean when worker code prints', async () => {
    const probe = start();

    await expect(probe.stress({ action: 'stdout' }, z.object({ wrote: z.number() }))).resolves.toEqual({ wrote: 3 });
    // The next frame still parses: nothing the worker printed reached the protocol stream.
    await expect(probe.stress({ action: 'write-artifact' }, outcomeSchema)).resolves.toEqual({ allowed: true });
  }, 60_000);

  it('should end a hung request at its deadline and serve the next one from a new worker', async () => {
    const probe = start({ requestTimeout: 1500 });
    const started = Date.now();

    await expect(probe.stress({ action: 'hang' }, outcomeSchema)).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(15_000);
    await expect(probe.stress({ action: 'write-artifact' }, outcomeSchema)).resolves.toEqual({ allowed: true });
  }, 60_000);

  it('should report a crashed worker and recover', async () => {
    const probe = start();

    await expect(probe.stress({ action: 'crash' }, outcomeSchema)).rejects.toThrow(/42/u);
    await expect(probe.stress({ action: 'write-artifact' }, outcomeSchema)).resolves.toEqual({ allowed: true });
  }, 60_000);

  it('should turn a panic into an issue without losing the worker', async () => {
    const probe = start();

    const failure = await probe.stress({ action: 'panic' }, outcomeSchema).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(OmegaWorkerError);
    expect((failure as OmegaWorkerError).issues[0]).toMatchObject({ code: 'OMEGA_PANIC' });
    await expect(probe.stress({ action: 'write-artifact' }, outcomeSchema)).resolves.toEqual({ allowed: true });
  }, 60_000);

  it('should cancel a cooperative request without ending the worker', async () => {
    const probe = start();
    await probe.stress({ action: 'write-artifact' }, outcomeSchema);
    const controller = new AbortController();
    const pending = probe.stress({ action: 'hang-cooperative' }, outcomeSchema, {
      signal: controller.signal,
      cooperative: true,
    });
    setTimeout(() => {
      controller.abort();
    }, 200);

    await expect(pending).rejects.toThrow();
    await expect(probe.stress({ action: 'write-artifact' }, outcomeSchema)).resolves.toEqual({ allowed: true });
  }, 60_000);

  it('should stop a request that cannot observe cancellation by ending the worker', async () => {
    const probe = start();
    const controller = new AbortController();
    const pending = probe.stress({ action: 'hang' }, outcomeSchema, { signal: controller.signal });
    setTimeout(() => {
      controller.abort();
    }, 200);

    await expect(pending).rejects.toThrow();
    await expect(probe.stress({ action: 'write-artifact' }, outcomeSchema)).resolves.toEqual({ allowed: true });
  }, 60_000);

  it('should report resident memory that grows with what the worker holds', async () => {
    const probe = start();
    await probe.stress({ action: 'write-artifact' }, outcomeSchema);
    const before = await probe.session.sampleResident();
    await probe.stress({ action: 'allocate', bytes: 256 * 1024 * 1024 }, z.object({ held: z.number() }));
    const after = await probe.session.sampleResident();

    expect(before).toBeGreaterThan(0);
    expect(after! - before!).toBeGreaterThan(128 * 1024 * 1024);
  }, 60_000);
});

it.runIf(nativeWorkerAvailable)(
  'should release native listeners on client shutdown and preserve sibling sessions',
  async () => {
    const signals = ['exit', 'SIGINT', 'SIGTERM'] as const;
    const runtime = defineRuntime({
      plugins: [omega({ kernels: { default: { closure: nativeKernelOptions, requestTimeout: 60_000 } } })],
    });
    const makeClient = () => createTestRuntimeClient({ runtime, files: { 'main.gsl': blendSource } });
    const renderField = async (client: ReturnType<typeof makeClient>) => {
      const document = client.open({ source: { path: 'main.gsl' }, watch: false });
      const view = document.view('field');
      try {
        const outcome = await view.rendering();
        expect(outcome.superseded).toBe(false);
        if (outcome.superseded) {
          throw new Error('The Omega rendering was unexpectedly superseded.');
        }
        assertRenderingSuccess(outcome.rendering);
        return outcome.rendering;
      } finally {
        view.close();
        document.close();
      }
    };
    // The sandbox runtime registers its own process-wide cleanup listeners once, on first launch;
    // they outlive every session, so the baseline is taken after a warm-up session has released.
    const warmUp = makeClient();
    await renderField(warmUp);
    await warmUp.shutdown();
    const baseline = signals.map((signal) => process.listenerCount(signal));
    const first = makeClient();
    const second = makeClient();
    try {
      for (const client of [first, second]) {
        // oxlint-disable-next-line no-await-in-loop -- separate native clients initialize in a deterministic order.
        await renderField(client);
      }
      expect(signals.map((signal) => process.listenerCount(signal))).toEqual(baseline.map((count) => count + 2));
      await first.shutdown();
      expect(signals.map((signal) => process.listenerCount(signal))).toEqual(baseline.map((count) => count + 1));
      await renderField(second);
      await second.shutdown();
      expect(signals.map((signal) => process.listenerCount(signal))).toEqual(baseline);
    } finally {
      await Promise.all([first.shutdown(), second.shutdown()]);
    }
  },
  120_000,
);
