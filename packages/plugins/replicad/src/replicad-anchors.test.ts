// @vitest-environment node
/**
 * Replicad's tables as the anchors of a drag (parametric-v0.md § 10): a recorded drag is replayed against the kernel's
 * own answers at every value the pointer passes. One answer is in flight at a time and takes 300 ms, the picture between
 * two answers is combined from those that came, and what it shows is held against the table the kernel gives there.
 *
 * The same replay is the conformance test of any kernel whose tables are to be anchors.
 */
import { describe, expect, it, vi } from 'vitest';
import { createRuntimeClient } from '@taucad/runtime/client';
import { fromMemoryFs } from '@taucad/runtime/filesystem';
import { inProcessTransport } from '@taucad/runtime/transport/in-process';
import { esbuildBundler } from '@taucad/esbuild';
import { defineRuntime } from '@taucad/runtime/worker';
import { asKnownArtifact } from '@taucad/runtime/types';
import {
  applyOutputs,
  combineAnchors,
  evaluateSurface,
  partWordsOf,
  readFaceTable,
  readSurface,
} from '@taucad/brep-table-core';
import type { FaceTable, TableAnchor } from '@taucad/brep-table-core';
import { replicadKernel } from '#replicad.kernel.js';

vi.setConfig({ testTimeout: 120_000 });

/** A drilled bracket that leans over: every one of its words follows a curve. Past 34 degrees the hole is gone. */
const source = `
  import { makeBaseBox, makeCylinder } from 'replicad';
  export const defaultParams = { lean: 0 };
  export default ({ lean }: typeof defaultParams) => {
    const foot = makeBaseBox(60, 40, 8);
    const wall = makeBaseBox(8, 40, 60).translateX(-26);
    const body = foot.fuse(wall);
    const drilled = lean > 34 ? body : body.cut(makeCylinder(6, 20, [10, 0, -5]));
    return { name: 'Bracket', shape: drilled.rotate(lean, [30, 0, 0], [0, 1, 0]) };
  };
`;

const read = (content: Uint8Array<ArrayBuffer>): FaceTable => {
  const table = readFaceTable(content);
  if (!table.ok) {
    throw new Error(table.issues[0].message);
  }
  return table.value;
};

/** The kernel's tables of the model at some values of its parameter. */
const tablesAt = async (values: readonly number[]): Promise<ReadonlyMap<number, Uint8Array<ArrayBuffer>>> => {
  const client = createRuntimeClient({
    transport: inProcessTransport({
      runtime: defineRuntime({ kernels: [replicadKernel({ wasm: 'single' })], bundlers: [esbuildBundler()] }),
      fileSystem: fromMemoryFs({ 'main.ts': source }),
    }),
  });
  const document = client.open({ source: { path: 'main.ts' }, watch: false });
  const view = document.view('brep');
  const tables = new Map<number, Uint8Array<ArrayBuffer>>();
  for (const lean of values) {
    // oxlint-disable-next-line no-await-in-loop -- one build at a time, as in a drag.
    await document.update({ parameters: { lean }, transient: true });
    // oxlint-disable-next-line no-await-in-loop -- as above.
    const outcome = await view.rendering();
    const artifact =
      !outcome.superseded && outcome.rendering.success ? asKnownArtifact(outcome.rendering.artifact) : undefined;
    if (artifact?.mimeType !== 'model/vnd.tau.brep-table') {
      throw new Error(`no table at ${lean}`);
    }
    tables.set(lean, artifact.content);
  }
  document.close();
  await client.shutdown();
  return tables;
};

/** Where the trim curves of a table start, in part space. */
const cornersOf = (table: FaceTable): number[] =>
  table.header.parts.flatMap((_, part) => {
    const words = partWordsOf(table, part);
    const corners: number[] = [];
    for (let face = 0; face < words.faces.length; face += 16) {
      const surface = readSurface(words, face / 16)!;
      const loop = words.faces[face + 2]!;
      for (let at = loop * 4; at < (loop + words.faces[face + 3]!) * 4; at += 4) {
        for (let curve = words.loops[at]!; curve < words.loops[at]! + words.loops[at + 1]!; curve++) {
          const float = (word: number): number => words.curveFloats[curve * 8 + word]!;
          // oxlint-disable-next-line no-bitwise -- the curve's type is the low byte.
          const [radius, start] = (words.curves[curve * 8]! & 255) === 1 ? [float(3), float(4)] : [0, 0];
          const point = evaluateSurface(
            surface,
            float(1) + radius * Math.cos(start),
            float(2) + radius * Math.sin(start),
          );
          corners.push(...(point ?? [0, 0, 0]));
        }
      }
    }
    return corners;
  });

const errorOf = (drawn: FaceTable, built: FaceTable): number => {
  const [a, b] = [cornersOf(drawn), cornersOf(built)];
  let largest = 0;
  for (let at = 0; at < a.length; at += 3) {
    largest = Math.max(largest, Math.hypot(a[at]! - b[at]!, a[at + 1]! - b[at + 1]!, a[at + 2]! - b[at + 2]!));
  }
  return largest;
};

const percentile95 = (values: readonly number[]): number =>
  values.toSorted((a, b) => a - b)[Math.floor(values.length * 0.95)]!;

describe('a drag between the kernel’s answers', () => {
  it('should follow the kernel’s own tables closer than its last answer does, and blend no two structures', async () => {
    // Two seconds over the range, an event every 50 ms: the pointer passes a value 1.5 degrees on each time.
    const path = Array.from({ length: 41 }, (_, event) => ({ time: event * 50, lean: event * 1.5 }));
    const contents = await tablesAt(path.map(({ lean }) => lean));
    const anchorAt = (lean: number): TableAnchor => ({ value: lean, table: read(contents.get(lean)!) });

    const latency = 300;
    const errors = { hold: [] as number[], line: [] as number[], parabola: [] as number[] };
    let isBrokenSeen = false;
    /** The kernel's answers so far, newest first. */
    const anchors: TableAnchor[] = [anchorAt(0)];
    let flight: Readonly<{ lean: number; lands: number }> | undefined;
    for (const { time, lean } of path.slice(1)) {
      if (flight !== undefined && flight.lands <= time) {
        anchors.unshift(anchorAt(flight.lean));
        flight = undefined;
      }
      flight ??= { lean, lands: time + latency };
      const [newest] = anchors;
      const built = read(contents.get(lean)!);
      const drawnFrom = (count: number): FaceTable => {
        const table = read(Uint8Array.from(newest!.table.bytes));
        const words = combineAnchors(anchors.slice(0, count));
        const outputs = words?.valuesAt(lean);
        if (words !== undefined && outputs !== undefined) {
          applyOutputs({
            table,
            outputs: words.outputs,
            values: { lane: 'program', slots: new Float64Array(0), outputs, moved: [] },
          });
        }
        return table;
      };
      const alike = anchors.filter(({ table }) => table.header.structure === newest!.table.header.structure);
      if (alike.length < anchors.length) {
        isBrokenSeen = true;
        // The hole is gone: until a second answer without it has come, the first is all there is to show.
        expect(combineAnchors(anchors) === undefined).toBe(alike.length < 2);
      }
      if (alike.length > 1 && built.header.structure === newest!.table.header.structure) {
        errors.hold.push(errorOf(newest!.table, built));
        errors.line.push(errorOf(drawnFrom(2), built));
        errors.parabola.push(errorOf(drawnFrom(anchors.length), built));
      }
    }

    expect(isBrokenSeen).toBe(true);
    expect(errors.hold.length).toBeGreaterThan(15);
    const [hold, line, parabola] = [errors.hold, errors.line, errors.parabola].map((values) => percentile95(values));
    expect(parabola).toBeLessThan(hold! / 5);
    expect(parabola).toBeLessThan(line!);
    expect(line).toBeLessThan(hold! / 4);
  });
});
