// @vitest-environment node
/* oxlint-disable eslint/no-await-in-loop -- builds run in order: each one's history is the next one's input. */
/**
 * The program of a build returned to, through the real runtime and the real kernel: switching the parametric view on,
 * typing a value back and undo. `main` runs are counted where the kernel starts them, so an answer that took a kernel
 * run nobody asked for shows (I8).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRuntimeClient } from '@taucad/runtime/client';
import { fromMemoryFs } from '@taucad/runtime/filesystem';
import { inProcessTransport } from '@taucad/runtime/transport/in-process';
import { esbuildBundler } from '@taucad/esbuild';
import { defineRuntime } from '@taucad/runtime/worker';
import { asKnownArtifact } from '@taucad/runtime/types';
import { readParametricArtifact } from '@taucad/brep-table-core';
import type { ParametricArtifact } from '@taucad/brep-table-core';
import type * as OcctCore from '@taucad/occt-core';
import { planPreview } from '@taucad/scalar-core';
import type * as EntryTables from '#live-tier/entry-table.js';
import { replicadKernel } from '#replicad.kernel.js';

const runs = vi.hoisted(() => ({ main: 0 }));
vi.mock('@taucad/occt-core', async (importOriginal) => {
  const original = await importOriginal<typeof OcctCore>();
  return {
    ...original,
    runOcMain: async (...parameters: Parameters<typeof original.runOcMain>) => {
      runs.main++;
      return original.runOcMain(...parameters);
    },
  };
});

/** The entry table of each document's tier, in the order the documents opened. */
const tables = vi.hoisted((): Array<{ readonly size: number }> => []);
vi.mock('#live-tier/entry-table.js', async (importOriginal) => {
  const original = await importOriginal<typeof EntryTables>();
  return {
    ...original,
    createEntryTable: <Retained>(options: EntryTables.EntryTableOptions<Retained>) => {
      const table = original.createEntryTable(options);
      tables.push(table);
      return table;
    },
  };
});

vi.setConfig({ testTimeout: 120_000 });

const model = (note: string): string => `// ${note}
  import { drawRoundedRectangle } from 'replicad';
  export const defaultParams = { width: 30, depth: 20, height: 12, wall: 2 };
  export default (p: typeof defaultParams) =>
    drawRoundedRectangle(p.width, p.depth, 3).sketchOnPlane().extrude(p.height)
      .shell(p.wall, (f) => f.inPlane('XY', p.height));
`;
const entries = ['switch', 'typed', 'undo', 'long', 'aside', 'again', 'settle', 'opted-out'] as const;
type Entry = (typeof entries)[number];
// Each entry is a document of its own in the live tier, so no test meets another's builds.
const files = Object.fromEntries(entries.map((name) => [`${name}.ts`, model(name)]));

const fileSystem = fromMemoryFs(files);

const createClient = (options: { parameterTracing?: false } = {}) =>
  createRuntimeClient({
    transport: inProcessTransport({
      runtime: defineRuntime({
        kernels: [replicadKernel({ wasm: 'single', ...options })],
        bundlers: [esbuildBundler()],
      }),
      fileSystem,
      compute: { mode: 'memory' },
    }),
  });

let client: ReturnType<typeof createClient>;
beforeAll(() => {
  client = createClient();
});
beforeEach(() => {
  runs.main = 0;
});
afterAll(async () => client.shutdown());

const base = { width: 30, depth: 20, height: 12, wall: 2 };
const at = (width: number) => ({ ...base, width });
const openIn = (from: ReturnType<typeof createClient>, entry: Entry, width = 30) =>
  from.open({ source: { path: `${entry}.ts` }, watch: false, parameters: at(width) });
const open = (entry: Entry, width?: number) => openIn(client, entry, width);
type Session = ReturnType<typeof open>;

const contentOf = async (session: Session, parametric: boolean): Promise<Uint8Array<ArrayBuffer>> => {
  const view = session.view('brep', parametric ? { options: { parametric } } : undefined);
  try {
    const outcome = await view.rendering();
    if (outcome.superseded || !outcome.rendering.success) {
      throw new Error(`Expected a table: ${JSON.stringify(outcome)}`);
    }
    const known = asKnownArtifact(outcome.rendering.artifact);
    if (known?.mimeType !== 'model/vnd.tau.brep-table') {
      throw new Error(`Expected a brep-table artifact, not ${outcome.rendering.artifact.mimeType}`);
    }
    return known.content;
  } finally {
    view.close();
  }
};

/** What the plain view shows, as with the setting off. */
const plain = async (session: Session): Promise<void> => {
  await contentOf(session, false);
};

const artifactOf = async (session: Session): Promise<ParametricArtifact> => {
  const read = readParametricArtifact(await contentOf(session, true), { strict: true });
  if (!read.ok) {
    throw new Error(`${read.issues[0].code}: ${read.issues[0].message}`);
  }
  return read.value;
};

/** What a kernel that built nothing else answers at `width`. */
const freshContent = async (entry: Entry, width: number): Promise<Uint8Array<ArrayBuffer>> => {
  const other = createClient();
  try {
    return await contentOf(openIn(other, entry, width), true);
  } finally {
    await other.shutdown();
  }
};

/** The artifact holds a program whose base is `width` and that can draw a step from there. */
const expectProgramAt = (artifact: ParametricArtifact, width: number): void => {
  expect(artifact.capability, JSON.stringify(artifact.slots)).toBe('traced');
  if (artifact.capability !== 'traced') {
    return;
  }
  expect(artifact.slots.find(({ name }) => name === 'width')?.base).toBe(width);
  expect(planPreview(artifact, { '/width': width + 0.25 }).lane).toBe('program');
};

describe('the program of a build returned to', () => {
  it('comes when the view is switched on after a drag that returned to its start', async () => {
    const session = open('switch');
    await plain(session);
    for (const width of [31, 32, 31.5]) {
      await session.update({ parameters: at(width), transient: true });
      await plain(session);
    }
    await session.update({ parameters: at(30) });
    await plain(session);
    expect(runs.main).toBe(4);
    expectProgramAt(await artifactOf(session), 30);
    expect(runs.main).toBe(4);
    session.close();
  });

  it('comes when a value the kernel drew during a drag is typed, with the view on', async () => {
    const session = open('typed');
    expectProgramAt(await artifactOf(session), 30);
    for (const width of [31, 32]) {
      await session.update({ parameters: at(width), transient: true });
      await plain(session);
    }
    await session.update({ parameters: at(33) });
    expectProgramAt(await artifactOf(session), 33);
    await session.update({ parameters: at(31) });
    expectProgramAt(await artifactOf(session), 31);
    expect(runs.main).toBe(4);
    session.close();
  });

  it('comes on undo and redo, with the view switched on between them', async () => {
    const session = open('undo');
    for (const width of [30, 34, 38]) {
      await session.update({ parameters: at(width) });
      await plain(session);
    }
    await session.update({ parameters: at(34) });
    expectProgramAt(await artifactOf(session), 34);
    await session.update({ parameters: at(30) });
    expectProgramAt(await artifactOf(session), 30);
    await session.update({ parameters: at(38) });
    expectProgramAt(await artifactOf(session), 38);
    expect(runs.main).toBe(3);
    session.close();
  });

  it('comes for the oldest build the scene table keeps, past the decay of the tier', async () => {
    const session = open('long');
    await plain(session);
    for (let step = 1; step < 8; step++) {
      await session.update({ parameters: at(30 + step) });
      await plain(session);
    }
    await session.update({ parameters: at(30) });
    expectProgramAt(await artifactOf(session), 30);
    expect(runs.main).toBe(8);
    session.close();
  });

  it('is the one a fresh kernel writes: no other build shows in it', async () => {
    const session = open('undo');
    for (const width of [30, 41, 42, 43, 44]) {
      await session.update({ parameters: at(width) });
      await plain(session);
    }
    await session.update({ parameters: at(41) });
    expect(Buffer.compare(await contentOf(session, true), await freshContent('undo', 41))).toBe(0);
    session.close();
  });

  it('comes for a build still on screen after another document of the file built more than the table keeps', async () => {
    const session = open('aside');
    await plain(session);
    const other = open('aside');
    for (let step = 1; step < 13; step++) {
      await other.update({ parameters: at(30 + step) });
      await plain(other);
    }
    expect(runs.main).toBe(13);
    expectProgramAt(await artifactOf(session), 30);
    expect(runs.main).toBe(13);
    other.close();
    session.close();
  });

  it('still comes after the handle of an earlier return was released', async () => {
    const session = open('again');
    await plain(session);
    await session.update({ parameters: at(31) });
    await plain(session);
    await session.update({ parameters: at(30) });
    await plain(session);
    // More builds than the tier's decay, fewer than the scene table keeps.
    for (let step = 2; step < 8; step++) {
      await session.update({ parameters: at(30 + step) });
      await plain(session);
    }
    await session.update({ parameters: at(30) });
    expectProgramAt(await artifactOf(session), 30);
    expect(runs.main).toBe(8);
    session.close();
  });

  it('leaves no entry behind once its scene and handles are gone', async () => {
    const sizes: number[] = [];
    let width = 30;
    for (let round = 0; round < 3; round++) {
      const session = open('settle', width);
      // More new values than the scene table keeps, so each round replaces every build of the last.
      for (let step = 0; step < 12; step++) {
        await plain(session);
        width += 0.5;
        await session.update({ parameters: at(width) });
      }
      await plain(session);
      sizes.push(tables.at(-1)!.size);
      session.close();
    }
    expect(sizes[0]).toBeGreaterThan(0);
    expect(sizes).toEqual([sizes[0], sizes[0], sizes[0]]);
  });

  it('is left out, with no kernel run, when the project opted out of tracing', async () => {
    const other = createClient({ parameterTracing: false });
    const session = openIn(other, 'opted-out');
    await plain(session);
    await session.update({ parameters: at(31) });
    await session.update({ parameters: at(30) });
    const { capability, slots } = await artifactOf(session);
    expect([capability, slots[0]?.reason]).toEqual(['table', 'opted-out']);
    expect(runs.main).toBe(2);
    await other.shutdown();
  });
});
