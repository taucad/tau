// @vitest-environment node
/**
 * The published `@taulabs/replicad` carries the native face-table extractor (fork release 1): every face of a part
 * comes back with a record, in mesh face order, with closed trim loops and no diagnostics. Guards the catalog pin
 * against a release that drops or breaks the extractor before Tau's table view (which reads it) lands.
 */
import * as replicad from 'replicad';
import { extractFaceTablePart, faceTable, hasFaceTableExtractor, mesh } from 'replicad/shape-functions';
import { beforeAll, describe, expect, it } from 'vitest';
import { initOcct, wrapOcForExceptions } from '@taucad/occt-core';
import { loadReplicadSingleWasm } from '#replicad-wasm-single-loader.js';

beforeAll(async () => {
  const raw = await initOcct(
    new URL(import.meta.resolve('replicad-opencascadejs/wasm')).href,
    await loadReplicadSingleWasm(),
  );
  replicad.setOC(wrapOcForExceptions(raw));
}, 120_000);

type FaceTablePart = ReturnType<typeof extractFaceTablePart>;

const curveLine = 0;
const curveArc = 1;
const curveBezier = 2;
const faceWords = 16;

/** Start and end of one trim curve in the face's parameter space. */
const curveEnds = (loops: DataView, at: number, type: number): { start: number[]; end: number[]; words: number } => {
  const f = (k: number): number => loops.getFloat32((at + k) * 4, true);
  if (type === curveLine) {
    return { start: [f(1), f(2)], end: [f(3), f(4)], words: 5 };
  }

  if (type === curveArc) {
    const [cu, cv, r, a0, sweep] = [f(1), f(2), f(3), f(4), f(5)];
    const point = (angle: number): number[] => [cu + r * Math.cos(angle), cv + r * Math.sin(angle)];
    return { start: point(a0), end: point(a0 + sweep), words: 6 };
  }

  expect(type).toBe(curveBezier);
  const degree = loops.getUint32((at + 1) * 4, true);
  const pole = (index: number): number[] => {
    const base = 2 + index * 3;
    const weight = f(base + 2);
    return [f(base) / weight, f(base + 1) / weight];
  };
  return { start: pole(0), end: pole(degree), words: 2 + (degree + 1) * 3 };
};

/** The largest gap between one curve's end and the next curve's start, over every loop of the part. */
const worstLoopGap = (part: FaceTablePart): { gap: number; loops: number } => {
  const faces = new DataView(
    part.sections.faces.buffer,
    part.sections.faces.byteOffset,
    part.sections.faces.byteLength,
  );
  const loops = new DataView(
    part.sections.loops.buffer,
    part.sections.loops.byteOffset,
    part.sections.loops.byteLength,
  );
  let gap = 0;
  let loopTotal = 0;
  for (let face = 0; face < part.faceCount; face++) {
    // Face record words 2 and 3 hold the loop offset (in words) and the loop count.
    let at = faces.getUint32((face * faceWords + 2) * 4, true);
    const loopCount = faces.getUint32((face * faceWords + 3) * 4, true);
    for (let loop = 0; loop < loopCount; loop++) {
      const curveCount = loops.getUint32(at * 4, true);
      at += 2;
      const ends: Array<{ start: number[]; end: number[] }> = [];
      for (let curve = 0; curve < curveCount; curve++) {
        const decoded = curveEnds(loops, at, loops.getUint32(at * 4, true));
        ends.push(decoded);
        at += decoded.words;
      }

      for (let curve = 0; curve < curveCount; curve++) {
        const next = ends[(curve + 1) % curveCount]!;
        const current = ends[curve]!;
        gap = Math.max(gap, Math.hypot(next.start[0]! - current.end[0]!, next.start[1]! - current.end[1]!));
      }

      loopTotal++;
    }
  }

  return { gap, loops: loopTotal };
};

const models: Array<[string, () => replicad.Shape3D]> = [
  ['box', () => replicad.makeBaseBox(10, 20, 30)],
  [
    'holed plate',
    () => replicad.drawRoundedRectangle(40, 30, 3).cut(replicad.drawCircle(5)).sketchOnPlane().extrude(4),
  ],
  ['filleted box', () => replicad.makeBaseBox(20, 20, 10).fillet(2)],
  ['sphere and cylinder', () => replicad.makeSphere(8).fuse(replicad.makeCylinder(3, 20, [0, 0, -10]))],
  [
    'revolved profile',
    () =>
      replicad
        .draw([4, 0])
        .lineTo([10, 0])
        .lineTo([10, 4])
        .sagittaArcTo([6, 12], 1.5)
        .lineTo([4, 12])
        .close()
        .sketchOnPlane('XZ')
        .revolve(),
  ],
];

describe('face-table extractor in the published replicad', () => {
  it('is present', () => {
    expect(hasFaceTableExtractor()).toBe(true);
  });

  it.each(models)('%s: one record per mesh face, closed loops, no diagnostics', (_name, build) => {
    const shape = build();
    const part = extractFaceTablePart(shape);
    const meshFaceIds = mesh(shape).faceGroups.map(({ faceId }) => faceId);

    expect(part.diagnostics).toEqual([]);
    expect([...part.faceIds]).toEqual(meshFaceIds);
    const { gap, loops } = worstLoopGap(part);
    expect(loops).toBeGreaterThanOrEqual(part.faceCount);
    expect(gap).toBeLessThan(1e-4);
    // The assembled table is deterministic for the same shape.
    expect(faceTable(shape)).toEqual(faceTable(shape));
    shape.delete();
  });
});
