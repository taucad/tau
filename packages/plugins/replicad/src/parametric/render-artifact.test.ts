// @vitest-environment node
/**
 * What the parametric view answers when it has no program (PA-5): a `TPA0` of capability `table` that no cache keeps.
 * Stored bytes are a pure function of their key, so neither a transient refusal nor a demotion may enter them.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as LiftCore from '@taucad/brep-lift-core';
import type { KernelServices } from '@taucad/runtime/kernel';
import { readParametricArtifact } from '@taucad/brep-table-core';
import { createRuntimeClient } from '@taucad/runtime/client';
import { fromMemoryFs } from '@taucad/runtime/filesystem';
import { inProcessTransport } from '@taucad/runtime/transport/in-process';
import { createSqliteComputeEngine, fromSqlite } from '@taucad/runtime/node';
import { esbuildBundler } from '@taucad/esbuild';
import { geometryCache } from '@taucad/middleware';
import { defineRuntime } from '@taucad/runtime/worker';
import { asKnownArtifact } from '@taucad/runtime/types';
import type * as LiveTier from '#live-tier/live-tier.js';
import type * as CommitCheck from '#parametric/commit-check.js';
import { renderParametricArtifact } from '#parametric/parametric-view.js';
import { replicadKernel } from '#replicad.kernel.js';

const calls = vi.hoisted(() => ({
  lifts: 0,
  failLift: false,
  failMemo: false,
  /** Called by a lift that then never ends. */
  stalled: undefined as (() => void) | undefined,
  /** Comparisons that demote every moved parameter. */
  demote: undefined as string | undefined,
  /** Estimated bytes the live tier may keep; its own bound when undefined. */
  tierBytes: undefined as number | undefined,
}));

vi.mock('@taucad/brep-lift-core', async (importOriginal) => {
  const original = await importOriginal<typeof LiftCore>();
  return {
    ...original,
    *liftSteps(input: LiftCore.LiftInput) {
      calls.lifts++;
      if (calls.failLift) {
        throw new Error('lift fault');
      }
      if (calls.stalled) {
        calls.stalled();
        for (;;) {
          yield;
        }
      }
      return yield* original.liftSteps(input);
    },
  };
});

vi.mock('#parametric/commit-check.js', async (importOriginal) => {
  const original = await importOriginal<typeof CommitCheck>();
  return {
    ...original,
    createCommitMemo(): CommitCheck.CommitMemo {
      const memo = original.createCommitMemo();
      return {
        ...memo,
        *compare(commit) {
          if (calls.failMemo) {
            throw new Error('memo fault');
          }
          return yield* memo.compare(commit);
        },
        demoted: (structure) => (calls.demote === undefined ? memo.demoted(structure) : new Set([calls.demote])),
      };
    },
  };
});

vi.mock('#live-tier/live-tier.js', async (importOriginal) => {
  const original = await importOriginal<typeof LiveTier>();
  return {
    ...original,
    createLiveTier: <Scene>(options: LiveTier.LiveTierOptions<Scene>) =>
      original.createLiveTier(calls.tierBytes === undefined ? options : { ...options, byteBudget: calls.tierBytes }),
  };
});

vi.setConfig({ testTimeout: 120_000 });

const box = `
  import { makeBaseBox } from 'replicad';
  export const defaultParams = { width: 24, height: 9 };
  export default (p: typeof defaultParams) => makeBaseBox(p.width, 5, p.height);
`;
const base = { width: 24, height: 9 };

const directories: string[] = [];
afterEach(async () => {
  Object.assign(calls, { failLift: false, failMemo: false, demote: undefined, tierBytes: undefined });
  await Promise.all(directories.splice(0).map(async (directory) => rm(directory, { recursive: true, force: true })));
});

type Session = (parameters: Record<string, number>, parametric?: boolean) => Promise<string>;

/** Run one session on a store: a client of its own, as after a reload. */
const session = async (directory: string, run: (render: Session) => Promise<void>): Promise<void> => {
  const store = createSqliteComputeEngine({ directory });
  const client = createRuntimeClient({
    transport: inProcessTransport({
      runtime: defineRuntime({
        kernels: [replicadKernel({ wasm: 'single' })],
        bundlers: [esbuildBundler()],
        middleware: [geometryCache()],
      }),
      fileSystem: fromMemoryFs({ 'box.ts': box }),
      compute: { mode: 'durable', store: fromSqlite({ store, workspace: '/render-artifact' }) },
    }),
  });
  try {
    await run(async (parameters, parametric = true) => {
      const document = client.open({ source: { path: 'box.ts' }, watch: false, parameters });
      try {
        const outcome = await document.view('brep', { options: { parametric } }).rendering();
        if (outcome.superseded || !outcome.rendering.success) {
          throw new Error(`Expected a table: ${JSON.stringify(outcome)}`);
        }
        const content = asKnownArtifact(outcome.rendering.artifact)?.content;
        if (!(content instanceof Uint8Array)) {
          throw new TypeError('Expected bytes');
        }
        const read = readParametricArtifact(content, { strict: true });
        if (!read.ok) {
          return read.issues[0].code;
        }
        const { capability, slots } = read.value;
        return [capability, ...slots.map(({ name, level, reason }) => `${name}=${level}/${reason}`)].join(' ');
      } finally {
        document.close();
      }
    });
  } finally {
    await client.shutdown();
    await store.dispose();
  }
};

const freshStore = async (): Promise<string> => {
  const directory = await mkdtemp(join(tmpdir(), 'tau-render-artifact-'));
  directories.push(directory);
  return directory;
};

const exact = 'traced height=exact/lifted width=exact/lifted';

describe('stored artifacts', () => {
  it('serves an exact artifact from the store', async () => {
    const store = await freshStore();
    await session(store, async (render) => {
      expect(await render(base)).toBe(exact);
    });
    const { lifts } = calls;
    await session(store, async (render) => {
      expect(await render(base)).toBe(exact);
    });
    expect(calls.lifts).toBe(lifts);
  });

  it('does not store an answer the tier refused: a new session traces again', async () => {
    const store = await freshStore();
    // No room in the tier: every answer of the build goes as it is made.
    calls.tierBytes = 0;
    await session(store, async (render) => {
      expect(await render(base)).toMatch(/^table height=structural\/parity-unavailable/u);
    });
    calls.tierBytes = undefined;
    await session(store, async (render) => {
      expect(await render(base)).toBe(exact);
    });
  });

  it.each([
    ['the assembly fails', { failMemo: true }, /^table height=structural\/no-trace width=structural\/no-trace$/u],
    ['the lift fails', { failLift: true }, /^anchors height=first-order\/no-rule/u],
    ['a parameter is demoted', { demote: '/width' }, /^traced height=exact\/lifted width=first-order\/check-failed$/u],
  ])('does not store the answer when %s', async (_name, fault, expected) => {
    const store = await freshStore();
    Object.assign(calls, fault);
    await session(store, async (render) => {
      expect(await render(base)).toMatch(expected);
    });
    Object.assign(calls, { failLift: false, failMemo: false, demote: undefined });
    await session(store, async (render) => {
      expect(await render(base)).not.toMatch(expected);
    });
  });
});

describe('an aborted request', () => {
  it('stops after the trace, before the assembly', async () => {
    const controller = new AbortController();
    const untouched = calls.lifts;
    const answer = renderParametricArtifact(
      {
        table: { content: new Uint8Array(0), shadows: [], parameterMaps: [] },
        build: {
          parameters: base,
          program: {},
          async trace() {
            // The abort is a message the worker reads only when it yields.
            setImmediate(() => {
              controller.abort();
            });
            return { outcome: 'answered', replayTime: 0, escapes: [], instances: 0, slots: [], structural: [] };
          },
        },
        instances: [],
        kernelVersion: 'test',
      },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- the view reads the signal and starts one span.
      {
        signal: controller.signal,
        tracer: { startSpan: () => ({ end: () => undefined }) },
      } as unknown as KernelServices,
    );
    await expect(answer).rejects.toMatchObject({ name: 'AbortError' });
    expect(calls.lifts).toBe(untouched);
  });

  it('lets the edit in that arrives during the assembly', async () => {
    const client = createRuntimeClient({
      transport: inProcessTransport({
        runtime: defineRuntime({ kernels: [replicadKernel({ wasm: 'single' })], bundlers: [esbuildBundler()] }),
        fileSystem: fromMemoryFs({ 'box.ts': box }),
        compute: { mode: 'memory' },
      }),
    });
    try {
      const document = client.open({ source: { path: 'box.ts' }, watch: false, parameters: base });
      const view = document.view('brep', { options: { parametric: true } });
      const started = new Promise<void>((resolve) => {
        calls.stalled = resolve;
      });
      const first = Promise.allSettled([view.rendering()]);
      await started;
      calls.stalled = undefined;
      const { lifts } = calls;
      // The host drops the view with the edit. The lift would go on for ever: only the abort lets the edit in.
      view.close();
      const edited = await document.update({ parameters: { width: 30, height: 9 } });
      expect(edited).toMatchObject({ superseded: false, evaluation: { success: true } });
      const outcome = await document.view('brep', { options: { parametric: true } }).rendering();
      expect(!outcome.superseded && outcome.rendering.success).toBe(true);
      expect(calls.lifts).toBe(lifts + 1);
      await first;
    } finally {
      await client.shutdown();
    }
  });
});
