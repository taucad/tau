// @vitest-environment node
/**
 * The published `@taulabs/replicad` carries the native face-table extractor: one WASM call returns a
 * part's `TFN2` buffer (version 3), `@taucad/occt-core` decodes it, and `@taucad/brep-table-core` writes a strict
 * `tau.face-table/1` table from it. Every face of a part comes back with a record, in mesh face order, with closed trim
 * loops, no fatal face and no diagnostics (A13), and W24's reader returns the decoded sections byte for byte (W27).
 * Guards the catalog pin against a release that drops or breaks the
 * extractor before Tau's table view (which reads it) lands.
 */
import * as replicad from 'replicad';
import { extractFaceTableV1Bytes, hasFaceTableExtractor, mesh, meshEdges } from 'replicad/shape-functions';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  evaluateSurface,
  identityTransform,
  intersectRay,
  partWordsOf,
  readFaceTable,
  readSurface,
  writeFaceTable,
} from '@taucad/brep-table-core';
import type { FaceTablePartInput } from '@taucad/brep-table-core';
import { decodeTfn2Part, initOcct, wrapOcForExceptions } from '@taucad/occt-core';
import type { Tfn2Part } from '@taucad/occt-core';
import { loadReplicadSingleWasm } from '#replicad-wasm-single-loader.js';

beforeAll(async () => {
  const raw = await initOcct(
    new URL(import.meta.resolve('replicad-opencascadejs/wasm')).href,
    await loadReplicadSingleWasm(),
  );
  replicad.setOC(wrapOcForExceptions(raw));
}, 120_000);

const edgeTolerance = { linear: 0.1, angular: 0.5 } as const;
/** The same deflection for the mesh view: only its ids are compared, and the default is about 100,000 triangles a torus. */
const meshTolerance = { tolerance: edgeTolerance.linear, angularTolerance: edgeTolerance.angular } as const;

/** Extracts and decodes one part, with the mesh view's ids so the writer can decide `ids.complete`. */
const decodedPart = (shape: replicad.Shape3D): Tfn2Part => {
  const bytes = extractFaceTableV1Bytes(shape, meshTolerance);
  const meshIds = {
    faces: Int32Array.from(mesh(shape, meshTolerance).faceGroups, ({ faceId }) => faceId),
    edges: Int32Array.from(meshEdges(shape, meshTolerance).edgeGroups, ({ edgeId }) => edgeId),
  };
  const result = decodeTfn2Part(new Uint8Array(bytes), {
    name: 'part',
    componentId: 'part',
    selector: 'part',
    meshIds,
  });
  if (!result.ok) {
    throw new Error(result.issues.map((issue) => `${issue.code} ${issue.message}`).join('; '));
  }
  return result.value;
};

/** Writes a one-part table; strict, so an open loop or an invalid record refuses it. */
const written = (part: FaceTablePartInput): Uint8Array<ArrayBuffer> => {
  const result = writeFaceTable({
    build: { kernel: 'replicad', kernelVersion: 'test', extractor: 'tfn2', extractorVersion: '3' },
    parts: [part],
    instances: [{ part: 0, transform: identityTransform }],
    materials: [{ authored: false, colour: [0.5, 0.5, 0.5], opacity: 1, roughness: 0.5, metallic: 0 }],
    edgeTolerance,
  });
  if (!result.ok) {
    throw new Error(result.issues.map((issue) => `${issue.code} ${issue.message}`).join('; '));
  }
  return result.value;
};

/** The part sections a table carries, as the reader names them. */
const sectionNames = ['faces', 'surfaces', 'loops', 'curves', 'trimPoles', 'edges', 'edgePoints'] as const;

const bytesOf = (words: ArrayBufferView): Uint8Array<ArrayBuffer> =>
  new Uint8Array(words.buffer, words.byteOffset, words.byteLength).slice();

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
  // Rule V5 against the kernel's own trims (fork release 4). A run of 0.03 mm edges on a 1000 mm face is below the
  // join tolerance (1e-4 of the face's parameter box): chords replace it.
  [
    'steps below the join tolerance',
    () => {
      let pen = replicad.draw([0, 0]).hLine(1000).vLine(1000).lineTo([0.3, 1000]);
      for (let step = 1; step <= 10; step++) {
        pen = pen.lineTo([0.3 - 0.03 * step, 1000 - 0.03 * step]);
      }
      return pen.lineTo([0, 900]).close().sketchOnPlane().extrude(10);
    },
  ],
  // Fillets whose plane faces' trims meet only within the shared vertex's tolerance (0.095 mm apart; card-holder).
  [
    'filleted handle',
    () =>
      new replicad.Sketcher('XY')
        .vLine(89)
        .hLine(20.5)
        .line(36.5, -3.5)
        .vLine(-82)
        .line(-36.5, -3.5)
        .hLine(-20.5)
        .close()
        .extrude(9)
        .fillet(5, (edges) => edges.inDirection('Z').containsPoint([57, 3.5, 0]))
        .fillet(5, (edges) => edges.inDirection('Z').containsPoint([57, 85.5, 0]))
        .fillet(1, (edges) => edges.inBox([0, 0, 9], [20.5, 89, 0])),
  ],
];

/** A spline profile revolved: a surface of revolution the extractor writes as an exact Bézier set (kind 7). */
const revolvedSpline = (): replicad.Shape3D =>
  replicad
    .draw([4, 0])
    .lineTo([10, 0])
    .cubicBezierCurveTo([8, 12], [14, 4], [6, 8])
    .lineTo([4, 12])
    .close()
    .sketchOnPlane('XZ')
    .revolve();

/** A whole torus that a fuse unifies into one face with no wire (standing-fan's badge ring). */
const unifiedTorus = (): replicad.Shape3D =>
  replicad
    .drawCircle(1)
    .translate([18, 0])
    .sketchOnPlane('XY')
    .revolve([0, 1, 0], { origin: [0, 0, 0] })
    .fuse(replicad.makeBox([-2, -2, -2], [2, 2, 2]));

/**
 * The area in `(u, v)` that a face's trim loops enclose, holes taken off. Every curve must be a line, so the shoelace sum
 * is exact.
 */
const trimmedArea = ({ faces, loops, curves }: FaceTablePartInput['sections'], face: number): number => {
  const floats = new Float32Array(curves.buffer, curves.byteOffset, curves.length);
  const [firstLoop, loopCount] = faces.subarray(face * 16 + 2, face * 16 + 4);
  let sum = 0;
  for (let loop = firstLoop!; loop < firstLoop! + loopCount!; loop++) {
    const [first, count] = loops.subarray(loop * 4, loop * 4 + 2);
    for (let curve = first!; curve < first! + count!; curve++) {
      // oxlint-disable-next-line no-bitwise -- The curve type is bits 0 to 7 of the header word.
      expect(curves[curve * 8]! & 0xff).toBe(0);
      const [u0, v0, u1, v1] = floats.subarray(curve * 8 + 1, curve * 8 + 5);
      sum += (u0! * v1! - u1! * v0!) / 2;
    }
  }
  return Math.abs(sum);
};

/**
 * A cylinder of radius 160 mm, whose join tolerance is 0.1 mm, with a square hole through its wall. The seam is at angle
 * 0 and `past` is how far the hole reaches over it.
 */
const drilledCylinder = (size: number, past: number, degrees: number): replicad.Shape3D =>
  replicad
    .makeCylinder(160, 1000)
    .cut(replicad.makeBox([100, -past, 500], [170, size - past, 500 + size]).rotate(degrees, [0, 0, 0], [0, 0, 1]));

type Vector = [number, number, number];

const subtract = (a: ArrayLike<number>, b: ArrayLike<number>): Vector => [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];

const cross = (a: Vector, b: Vector): Vector => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

const dot = (a: Vector, b: Vector): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

const along = (from: Vector, direction: Vector, distance: number): Vector => [
  from[0] + direction[0] * distance,
  from[1] + direction[1] * distance,
  from[2] + direction[2] * distance,
];

/**
 * Compares each face's outside in the table (`dU × dV`, turned round when the face is reversed) with the winding of the
 * kernel's mesh, at the largest triangle of the face.
 *
 * @returns For each face, its kind and the cosine between the two normals.
 */
const outsides = (shape: replicad.Shape3D): Array<{ kind: number; cosine: number }> => {
  const read = readFaceTable(written(decodedPart(shape).part), { strict: true });
  if (!read.ok) {
    throw new Error(read.issues.map((issue) => issue.code).join(', '));
  }
  const words = partWordsOf(read.value, 0);
  const { vertices, triangles, faceGroups } = mesh(shape, meshTolerance);
  const corner = (index: number): Vector => {
    const at = triangles[index]! * 3;
    return [vertices[at]!, vertices[at + 1]!, vertices[at + 2]!];
  };
  return faceGroups.map(({ start, count }, face) => {
    let normal: Vector = [0, 0, 0];
    let centre = normal;
    for (let index = start; index < start + count; index += 3) {
      const [a, b, c] = [corner(index), corner(index + 1), corner(index + 2)];
      const winding = cross(subtract(b, a), subtract(c, a));
      if (Math.hypot(...winding) > Math.hypot(...normal)) {
        normal = winding;
        centre = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
      }
    }
    const unit = along([0, 0, 0], normal, 1 / Math.hypot(...normal));
    // The triangle lies within the deflection of the surface, on either side of it.
    const reach = 2 * edgeTolerance.linear;
    const down = along([0, 0, 0], unit, -1);
    const hit = intersectRay(read.value, along(centre, unit, reach), down, { tMax: 2 * reach });
    expect(hit?.face).toBe(face);
    const { u, v } = hit!;
    const surface = readSurface(words, face)!;
    const at = (du: number, dv: number): Vector => evaluateSurface(surface, u + du, v + dv)! as Vector;
    const natural = cross(subtract(at(1e-3, 0), at(-1e-3, 0)), subtract(at(0, 1e-3), at(0, -1e-3)));
    // Flag bit 0 is `reversed`.
    // oxlint-disable-next-line no-bitwise -- Face flags are a bit field.
    const sign = (words.faces[face * 16 + 4]! & 1) === 0 ? 1 : -1;
    return { kind: words.faces[face * 16]!, cosine: (sign * dot(natural, unit)) / Math.hypot(...natural) };
  });
};

const profile = (): replicad.Drawing =>
  replicad.draw([4, 0]).lineTo([10, 0]).lineTo([12, 5]).sagittaArcTo([6, 12], 1.5).lineTo([4, 12]).close();

const revolve = (drawing: replicad.Drawing, angle = 360): replicad.Shape3D =>
  (drawing.sketchOnPlane('XZ') as replicad.Sketch).revolve([0, 0, 1], { angle });

/** Shapes whose kernel frames are left-handed on some faces: every mirrored one, and the first cap of a revolve. */
const handed: Array<[string, () => replicad.Shape3D]> = [
  ['box', () => replicad.makeBaseBox(10, 20, 30)],
  ['mirrored box', () => replicad.makeBaseBox(10, 20, 30).mirror('XY')],
  ['twice mirrored box', () => replicad.makeBaseBox(10, 20, 30).mirror('XY').mirror('XZ')],
  ['revolved profile', () => revolve(profile())],
  ['mirrored revolved profile', () => revolve(profile()).mirror('YZ', [30, 0, 0])],
  ['part revolve', () => revolve(profile(), 140)],
  ['mirrored part revolve', () => revolve(profile(), 140).mirror('XY')],
  ['revolved spline', () => revolvedSpline()],
  ['mirrored torus', () => revolve(replicad.drawCircle(3).translate([12, 0])).mirror('XY')],
  ['mirrored sphere', () => replicad.makeSphere(8).translate([3, 2, 1]).mirror('XZ')],
  [
    'box fused with its mirror image',
    () => {
      const box = replicad.makeBaseBox(10, 20, 30).chamfer(2);
      return box.clone().fuse(box.clone().mirror('YZ', [4, 0, 0]));
    },
  ],
  [
    'block cut by a mirrored revolve',
    () => replicad.makeBaseBox(70, 70, 70).translate([0, 0, -35]).cut(revolve(profile()).mirror('XY')),
  ],
];

describe('face-table extractor in the published replicad', () => {
  it('is present', () => {
    expect(hasFaceTableExtractor()).toBe(true);
  });

  // The sphere and cylinder case takes about 3 s on its own (two extractions and meshes): the default 5 s timeout fails
  // it when the suite runs under load.
  it.each(models)(
    '%s: one record per mesh face, closed loops, no fatal face, a strict table',
    (_name, build) => {
      const shape = build();
      const { part, kernelIds, fatalFaces, diagnostics, statistics } = decodedPart(shape);

      expect(fatalFaces).toEqual([]);
      expect(diagnostics).toEqual([]);
      expect(statistics.fittedSurfaces).toBe(0);
      expect([...kernelIds.faces]).toEqual([...part.ids!.mesh.faces]);
      const read = readFaceTable(written(part), { strict: true });
      if (!read.ok) {
        expect.fail(read.issues.map((issue) => `${issue.code} ${issue.message}`).join('; '));
      }
      expect(read.value.header.ids.complete).toBe(true);
      // W27: W24's reader returns each part section of the written table byte for byte as the decoder produced it.
      for (const name of sectionNames) {
        const decoded = part.sections[name];
        const actual = read.value.words(0, name);
        expect(bytesOf(actual), name).toEqual(bytesOf(decoded!));
      }
      // The written table is deterministic for the same shape.
      expect(written(decodedPart(shape).part)).toEqual(written(part));
      shape.delete();
    },
    30_000,
  );

  it('reports chords, and gaps the kernel closes, as separate statistics', () => {
    const [steps, handle] = ['steps below the join tolerance', 'filleted handle'].map((name) => {
      const shape = models.find(([model]) => model === name)![1]();
      const { part, statistics } = decodedPart(shape);
      shape.delete();
      return { trimApproximation: part.tolerance.trimApproximation, statistics };
    });

    expect(steps!.statistics.droppedDegenerateTrims).toBeGreaterThan(0);
    expect(steps!.statistics.kernelClosure).toBe(0);
    expect(steps!.trimApproximation).toBeGreaterThan(0);
    expect(handle!.statistics).toMatchObject({ droppedDegenerateTrims: 0, closedGaps: 4 });
    expect(handle!.statistics.kernelClosure).toBeCloseTo(0.0956, 3);
    expect(handle!.trimApproximation).toBe(0);
  });

  // The mesh view draws a face with no wire (fork release 5), so its face ids are the table's here too.
  it('writes a face with no wire as an untrimmed face, with the mesh view ids', () => {
    const shape = unifiedTorus();
    const { part, kernelIds, fatalFaces, diagnostics } = decodedPart(shape);

    expect(fatalFaces).toEqual([]);
    expect(diagnostics).toEqual([]);
    const { faces } = part.sections;
    const torus = Array.from({ length: faces.length / 16 }, (_, face) => face).find((face) => faces[face * 16] === 4);
    expect(torus).toBeDefined();
    // Flag bit 3 is `untrimmed`; the face has no loop.
    // oxlint-disable-next-line no-bitwise -- Face flags are a bit field.
    expect(faces[torus! * 16 + 4]! & 8).toBe(8);
    expect(faces[torus! * 16 + 3]).toBe(0);
    expect([...kernelIds.faces]).toEqual([...part.ids!.mesh.faces]);
    const group = mesh(shape, meshTolerance).faceGroups.find(({ faceId }) => faceId === kernelIds.faces[torus!]);
    expect(group?.count).toBeGreaterThan(0);
    const read = readFaceTable(written(part), { strict: true });
    if (!read.ok) {
      expect.fail(read.issues.map((issue) => `${issue.code} ${issue.message}`).join('; '));
    }
    expect(read.value.header.ids.complete).toBe(true);
    shape.delete();
  });

  // A hole that a seam cuts is notches in the outer loop, and losing them hardly changes that loop's area (release 6).
  it.each([
    ['on the seam', 0],
    ['off the seam', 60],
  ])('refuses a hole below the join tolerance %s', (_place, degrees) => {
    const shape = drilledCylinder(0.08, 0.04, degrees);
    const { fatalFaces, diagnostics } = decodedPart(shape);

    // Surface class 1 is a cylinder.
    expect(fatalFaces).toHaveLength(1);
    expect(fatalFaces[0]).toMatchObject({ cause: 'wire-dropped', surfaceClass: 1 });
    expect(diagnostics.join('\n')).toContain('face refused');
    shape.delete();
  });

  // The deep case is cut in half by the seam; the shallow one only just crosses it, and loses its shallow notch.
  it.each([
    ['halfway', 10],
    ['by 0.04 mm', 0.04],
  ])('writes a hole that crosses the seam %s with its area', (_name, past) => {
    const shape = drilledCylinder(20, past, 0);
    const { part, fatalFaces } = decodedPart(shape);

    expect(fatalFaces).toEqual([]);
    const { faces } = part.sections;
    const wall = Array.from({ length: faces.length / 16 }, (_, face) => face).find((face) => faces[face * 16] === 1);
    // The angle the hole takes, at the wall: its sides are planes `past` and `20 - past` mm from the axis.
    const angle = Math.asin(past / 160) + Math.asin((20 - past) / 160);
    const removed = 2 * Math.PI * 1000 - trimmedArea(part.sections, wall!);
    expect(removed / (angle * 20)).toBeGreaterThan(0.99);
    expect(removed / (angle * 20)).toBeLessThan(1.01);
    expect(readFaceTable(written(part), { strict: true }).ok).toBe(true);
    shape.delete();
  });

  // A notch 400 mm deep and narrower than the join tolerance (0.1 mm). Its bottom is dropped and the gap closed by moving
  // the next side's end: only the piece split off at the joint, not the whole side, which would halve the notch.
  it('splits a long edge where it closes a gap, so the notch beside it keeps its area', () => {
    const width = 0.08;
    const shape = replicad
      .draw([0, 0])
      .lineTo([500, 0])
      .lineTo([500, 400])
      .lineTo([500 + width, 400])
      .lineTo([500 + width, 0])
      .lineTo([1000, 0])
      .lineTo([1000, 1000])
      .lineTo([0, 1000])
      .close()
      .sketchOnPlane()
      .extrude(10);
    const { part, fatalFaces, statistics } = decodedPart(shape);

    expect(fatalFaces).toEqual([]);
    expect(statistics.droppedDegenerateTrims).toBeGreaterThan(0);
    const { faces } = part.sections;
    // The two plates: the only faces whose area is near a square metre (a plane's parameters are mm).
    const removed = Array.from(
      { length: faces.length / 16 },
      (_, face) => 1e6 - trimmedArea(part.sections, face),
    ).filter((area) => area < 1e5);
    expect(removed).toHaveLength(2);
    for (const area of removed) {
      expect(area / (width * 400)).toBeGreaterThan(0.95);
      expect(area / (width * 400)).toBeLessThan(1.05);
    }
    expect(readFaceTable(written(part), { strict: true }).ok).toBe(true);
    shape.delete();
  });

  it.each(handed)("puts every face's outside where the kernel's mesh does: %s", (_name, build) => {
    const shape = build();
    const faces = outsides(shape);

    expect(faces.length).toBeGreaterThan(0);
    expect(faces.filter(({ cosine }) => !(cosine > 0.9))).toEqual([]);
    shape.delete();
  });

  it('writes a revolved spline as an exact revolution in the patch-linear parameter', () => {
    const shape = revolvedSpline();
    const { part, fatalFaces, statistics } = decodedPart(shape);

    expect(fatalFaces).toEqual([]);
    expect(statistics.exactRevolutions).toBeGreaterThan(0);
    expect(statistics.fittedSurfaces).toBe(0);
    expect([...part.parameterMaps!]).toContain(1);
    expect(readFaceTable(written(part), { strict: true }).ok).toBe(true);
    shape.delete();
  });
});
