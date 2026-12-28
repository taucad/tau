import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { curveType, faceKind, identityTransform, readFaceTable, writeFaceTable } from '@taucad/brep-table-core';
import type { FaceTable } from '@taucad/brep-table-core';
import { createBrepTableComponents } from '#graphics/metadata/brep-table-component-manifest.js';
import { createBrepTableMeasure } from '#graphics/three/materials/brep-table-measure.js';
import { getMeasurementSource, measureFeature } from '#graphics/three/utils/measurement-features.js';
import type { MeasurementTarget } from '#graphics/three/utils/measurement-features.js';

type Point = readonly [number, number, number];

/** What the tool shows of an edge; `undefined` when it does not offer the edge. */
type Shown = Readonly<{
  length: number;
  lengthError: number;
  radius: number | undefined;
  middle: THREE.Vector3;
  middleError: number;
}>;

/** Reads what is shown of some edges of each part, by the part's index. */
const showEdges = async (table: FaceTable): Promise<(part: number, edge: number) => Shown | undefined> => {
  const { componentIds } = createBrepTableComponents(table, { sourceFile: 'main.ts' });
  const measure = createBrepTableMeasure(table, componentIds);
  const root = new THREE.Group();
  root.add(...measure.carriers.values());
  root.updateMatrixWorld(true);
  await Promise.all(
    [...measure.carriers.values()].map(async (carrier) => getMeasurementSource(carrier)!.prepare(carrier)),
  );
  return (part, edge) => {
    const carrier = measure.carriers.get(table.header.instances.findIndex((instance) => instance.part === part))!;
    const source = getMeasurementSource(carrier)!;
    const feature = source.graph(carrier)!.features.find(({ id }) => id.endsWith(`:edge:${edge}:0`));
    if (feature?.kind !== 'edge') {
      return undefined;
    }
    const target = (kind: MeasurementTarget['kind']): MeasurementTarget => ({
      id: feature.id,
      featureId: feature.id,
      kind,
      position: feature.points[0]!.clone(),
      localPosition: feature.points[0]!,
      evidence: 'cad',
      distancePx: 0,
      label: '',
      feature,
      sourceMesh: carrier,
      revision: 'test',
    });
    const measured = measureFeature(target('edge'), carrier);
    const length = measured.find(({ operation }) => operation === 'length')!;
    const middle = target('midpoint');
    return {
      length: length.value,
      lengthError: length.error!,
      radius: measured.find(({ operation }) => operation === 'radius')?.value,
      middle: source.refine(middle).localPosition,
      // The distance between two of it states its error twice.
      middleError: source.measurePair(middle, middle)[0]!.error! / 2,
    };
  };
};

const bitsOf = (values: readonly number[]): readonly number[] => [...new Uint32Array(Float32Array.from(values).buffer)];

/** A trim: its type and the floats of its record. */
type Curve = readonly [type: number, ...floats: number[]];
type Segment = Readonly<{
  /** The directions of the segment's plane and its normal. */
  frame: readonly [Point, Point, Point];
  radius: number;
  /** The angle of the arc's middle, and half of what it spans. */
  turn: number;
  half: number;
}>;

/** Where the ends and the middles of a segment's chord and arc are. */
const placesOf = ({ frame: [x, y], radius, turn, half }: Segment) => {
  const at = (u: number, v: number): Point => x.map((value, axis) => u * value + v * y[axis]!) as unknown as Point;
  const on = (angle: number, reach: number): Point => at(reach * Math.cos(angle), reach * Math.sin(angle));
  return {
    from: on(turn - half, radius),
    to: on(turn + half, radius),
    middleOfChord: on(turn, radius * Math.cos(half)),
    middleOfArc: on(turn, radius),
  };
};

/**
 * A prism over each circular segment. Its edge 0 is the chord, between the segment and the flat, and its edge 1 the arc,
 * between the segment and the cylinder; both are the same two points, as a kernel writes a shallow arc.
 *
 * @param segments - The segments.
 * @param trimApproximation - The tolerance the table states.
 * @param isChordKnown - Whether the segment has a trim for its chord; its arc again when not.
 * @returns The table, a part a segment.
 */
const prismsOver = (segments: readonly Segment[], trimApproximation = 0, isChordKnown = true): FaceTable => {
  const height = 5;
  const parts = segments.map((segment, index) => {
    const { frame, radius, turn, half } = segment;
    const [x, y, z] = frame;
    const { from, to } = placesOf(segment);
    const chord = 2 * radius * Math.sin(half);
    const along = from.map((value, axis) => (value - to[axis]!) / chord);
    const outward = [
      along[1]! * z[2] - along[2]! * z[1],
      along[2]! * z[0] - along[0]! * z[2],
      along[0]! * z[1] - along[1]! * z[0],
    ];
    const cornersOf = (u0: number, u1: number): readonly Curve[] => [
      [curveType.line, u0, 0, u1, 0],
      [curveType.line, u1, 0, u1, height],
      [curveType.line, u1, height, u0, height],
      [curveType.line, u0, height, u0, 0],
    ];
    const [start, end] = [turn - half, turn + half].map((angle) => [
      radius * Math.cos(angle),
      radius * Math.sin(angle),
    ]) as [number[], number[]];
    const faces: ReadonlyArray<
      Readonly<{ kind: number; surface: readonly number[]; box: readonly number[]; loop: readonly Curve[] }>
    > = [
      {
        kind: faceKind.plane,
        surface: [0, 0, 0, ...x, ...y, ...z],
        box: [-radius, radius, -radius, radius],
        loop: [
          [curveType.arc, 0, 0, radius, turn - half, 2 * half],
          isChordKnown ? [curveType.line, ...end, ...start] : [curveType.arc, 0, 0, radius, turn + half, -2 * half],
        ],
      },
      {
        kind: faceKind.plane,
        surface: [...to, ...along, ...z, ...outward],
        box: [0, chord, 0, height],
        loop: cornersOf(0, chord),
      },
      {
        kind: faceKind.cylinder,
        surface: [0, 0, 0, ...x, ...y, ...z, radius],
        box: [turn - half, turn + half, 0, height],
        loop: cornersOf(turn - half, turn + half),
      },
    ];
    const [faceWords, surfaces, loops, curves]: [number[], number[], number[], number[]] = [[], [], [], []];
    for (const [ordinal, { kind, surface, box, loop }] of faces.entries()) {
      faceWords.push(kind, surfaces.length, ordinal, 1, 0, ordinal, 0, ...bitsOf(box), 0, 0, 0, 0, 0);
      surfaces.push(...bitsOf(surface));
      loops.push(curves.length / 8, loop.length, 1, 0);
      for (const [type, ...floats] of loop) {
        curves.push(type, ...bitsOf([...floats, 0, 0, 0].slice(0, 7)));
      }
    }
    return {
      name: `prism-${index}`,
      componentId: `prism-${index}`,
      selector: `#prism-${index}`,
      closed: true,
      material: 0,
      sections: {
        faces: Uint32Array.from(faceWords),
        surfaces: Uint32Array.from(surfaces),
        loops: Uint32Array.from(loops),
        curves: Uint32Array.from(curves),
        trimPoles: new Float32Array(),
        edges: Uint32Array.from([0, 1, 0, 2, 0, 2, 2, 2]),
        edgePoints: Float32Array.from([...to, ...from, ...from, ...to]),
      },
      tolerance: { surfaceFit: 0, trimApproximation },
    };
  });
  const written = writeFaceTable({
    build: { kernel: 'test', kernelVersion: '1', extractor: 'test', extractorVersion: '1' },
    parts,
    // What a kernel is asked for: it leaves out the middle of an arc of less than 12 degrees and 0.1 mm.
    edgeTolerance: { linear: 0.1, angular: Math.PI / 15 },
    instances: parts.map((_, part) => ({ part, transform: identityTransform })),
    materials: [{ authored: true, colour: [0.7, 0.7, 0.7], opacity: 1, roughness: 0.5, metallic: 0 }],
  });
  const read = written.ok ? readFaceTable(written.value) : written;
  if (!read.ok) {
    throw new Error(read.issues[0].message);
  }
  return read.value;
};

const level: Segment['frame'] = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

/** Segments of random size and direction, the same in every run. */
const randomSegments = (count: number): readonly Segment[] => {
  let seed = 5;
  const random = (low: number, high: number): number => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return low + ((high - low) * seed) / 2_147_483_648;
  };
  return Array.from({ length: count }, (_, index) => {
    const turned = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(random(0, 6), random(0, 6), random(0, 6)));
    const [x, y, z] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    turned.extractBasis(x, y, z);
    return {
      frame: index % 2 === 0 ? [x.toArray(), y.toArray(), z.toArray()] : level,
      radius: random(3, 20),
      half: random(0.03, 0.1),
      turn: random(0, 6),
    };
  });
};

describe('a chord and an arc between the same two points', () => {
  // The larger tolerance is more than the arcs are high, so there the shapes cannot be told apart by where they run.
  it.each([
    [0, 0],
    [100, 0],
    [200, 0],
    [300, 0],
    [0, 0.1],
  ])('are each measured as what they are: a hundred from %d, at a tolerance of %d mm', async (from, tolerance) => {
    const segments = randomSegments(400).slice(from, from + 100);
    const shown = await showEdges(prismsOver(segments, tolerance));
    const wrong = segments.flatMap((segment, part) => {
      const { radius, half } = segment;
      const { middleOfChord, middleOfArc } = placesOf(segment);
      return (
        [
          ['chord', 0, 2 * radius * Math.sin(half), middleOfChord],
          ['arc', 1, 2 * radius * half, middleOfArc],
        ] as const
      ).flatMap(([name, edge, length, middle]) => {
        const got = shown(part, edge);
        const isRight =
          got !== undefined &&
          Math.abs(got.length - length) <= got.lengthError &&
          got.middle.distanceTo(new THREE.Vector3(...middle)) <= Math.min(got.middleError, 1e-4) &&
          (name === 'chord' ? got.radius === undefined : Math.abs(got.radius! - radius) < 1e-4);
        return isRight ? [] : [{ part, name, got }];
      });
    });
    expect(wrong).toEqual([]);
  });

  it('are nothing to measure where the two faces have another shape', async () => {
    // The segment has its arc twice, 0.05 mm from the straight end of the flat.
    const shown = await showEdges(prismsOver([{ frame: level, radius: 10, turn: 1, half: 0.1 }], 0, false));
    expect(shown(0, 0)).toBeUndefined();
    expect(shown(0, 1)?.radius).toBeCloseTo(10, 5);
  });

  it('have a length and no radius where the two faces differ by less than the table is off by', async () => {
    const shown = await showEdges(prismsOver([{ frame: level, radius: 10, turn: 1, half: 0.1 }], 0.1, false));
    expect(shown(0, 0)?.length).toBeCloseTo(20 * Math.sin(0.1), 2);
    expect(shown(0, 0)?.radius).toBeUndefined();
  });
});

it('measures the ends of shallow flats on shafts as the kernel has them', async () => {
  // Shafts with a flat over half of their length, in the file, whose step is a face between a chord and an arc.
  const pathOf = (path: string): string => fileURLToPath(new URL(path, import.meta.url));
  const kernel = JSON.parse(readFileSync(pathOf('fixtures/shallow-flats.kernel.json'), 'utf8')) as Readonly<{
    parts: ReadonlyArray<
      Readonly<{
        name: string;
        edges: ReadonlyArray<Readonly<{ kind: string; length: number; middle: Point; radius?: number }>>;
      }>
    >;
  }>;
  const read = readFaceTable(new Uint8Array(gunzipSync(readFileSync(pathOf('fixtures/shallow-flats.table.bin.gz')))));
  if (!read.ok) {
    throw new Error(read.issues[0].message);
  }
  const table = read.value;
  const shown = await showEdges(table);
  const wrong = kernel.parts.flatMap(({ name, edges }) => {
    const part = table.header.parts.findIndex((candidate) => candidate.name === name);
    return edges.flatMap(({ kind, length, middle, radius }, edge) => {
      const got = shown(part, edge);
      const isRight =
        got !== undefined &&
        Math.abs(got.length - length) <= got.lengthError &&
        // The middle of a whole circle depends on where it starts.
        (length > 2 * Math.PI * (radius ?? Infinity) - 1e-6 ||
          got.middle.distanceTo(new THREE.Vector3(...middle)) <= got.middleError) &&
        (radius === undefined ? got.radius === undefined : Math.abs(got.radius! - radius) < 1e-4);
      return isRight ? [] : [{ name, edge, kind, got }];
    });
  });
  expect(kernel.parts.flatMap(({ edges }) => edges)).toHaveLength(54);
  expect(wrong).toEqual([]);
});
