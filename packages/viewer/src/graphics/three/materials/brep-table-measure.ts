/* oxlint-disable no-bitwise -- Instance flags are bit fields. */
/**
 * Measuring a BRep table from its own records (BRep WGSL blueprint, work package W42 slice 4). The measure tool asks a
 * table for what it asks a mesh: the features of each part, what is under a ray, and what a picked feature or two measure.
 * The answers come from the committed table's surfaces and trim curves in 64-bit floats; no triangle is made and no
 * kernel runs.
 *
 * What each answer may be off by is stated with it: the rounding of the table's 32-bit words, the fit of a fitted surface,
 * and, wherever a trim is part of the answer, the table's trim approximation (PA-3). Gaps the kernel closed within its own
 * tolerance are not recorded in a table, so they are not in that number.
 */

import * as THREE from 'three';
import { instanceTransform, intersectRay } from '@taucad/brep-table-core';
import type { FaceTable, RayHit } from '@taucad/brep-table-core';
import type { BrepTableComponents } from '#graphics/metadata/brep-table-component-manifest.js';
import { brepTableEdgeTrims } from '#graphics/three/materials/brep-table-edge-anchors.js';
import type { BrepTableEdgeTrims } from '#graphics/three/materials/brep-table-edge-anchors.js';
import { finishSteps } from '#graphics/three/materials/brep-table-grids.js';
import { nearestBodySteps } from '#graphics/three/materials/brep-table-measure-bodies.js';
import type { BodyFaces } from '#graphics/three/materials/brep-table-measure-bodies.js';
import { agreedEdgeSteps, edgePathsSteps } from '#graphics/three/materials/brep-table-measure-edges.js';
import type { AgreedEdge, EdgePath } from '#graphics/three/materials/brep-table-measure-edges.js';
import { holdsSteps, shellPoints } from '#graphics/three/materials/brep-table-measure-inside.js';
import {
  add,
  cross,
  distance,
  dot,
  length,
  readBrepPartShape,
  subtract,
} from '#graphics/three/materials/brep-table-measure-shape.js';
import type {
  BrepPartShape,
  Calculated,
  ShapePiece,
  Vector,
} from '#graphics/three/materials/brep-table-measure-shape.js';
import {
  farthestAlong,
  nearestSteps,
  placeShape,
  placeSteps,
} from '#graphics/three/materials/brep-table-measure-solve.js';
import type { MeasuredShape, NearestPoints } from '#graphics/three/materials/brep-table-measure-solve.js';
import { browserClock, runInSlices } from '#graphics/three/materials/brep-table-pack.js';
import type { BrepTableSliceClock } from '#graphics/three/materials/brep-table-pack.js';
import { setMeasurementSource } from '#graphics/three/utils/measurement-features.js';
import type {
  CircleFeature,
  EdgeFeature,
  FaceFeature,
  FeatureMeasurement,
  MeasurementCarrier,
  MeasurementSource,
  MeasurementSurface,
  MeasurementTarget,
  MeshFeature,
  MeshFeatureGraph,
} from '#graphics/three/utils/measurement-features.js';

/** What a 32-bit float can be off by, as a part of its value; a point sums a few of them. */
const rounding = 4 * 2 ** -24;

/** How far, in radians, two planes can be from parallel and still be spaced: what the rounding of a normal leaves open. */
const parallelWithin = 1e-5;

/** Edges or faces made into features between two yields. */
const featuresPerStep = 256;

/** How far, in millimetres, a kernel's own tolerance can put a border beside the table's: a ray this near to one is unclear. */
const borderDoubt = 1e-2;

type PartEdge = Readonly<{
  points: readonly THREE.Vector3[];
  isClosed: boolean;
  path: EdgePath;
  circle: AgreedEdge['circle'];
  /** What a place on the edge, and its length, may be off by, in the part's frame. */
  error: number;
  lengthError: number;
}>;

/** What the instances of a part share. */
type PartFeatures = Readonly<{
  shape: BrepPartShape;
  /**
   * `undefined` for an edge that no trim of a face is, or that its two faces have otherwise: a table says too little of it
   * to measure it.
   */
  edges: ReadonlyArray<PartEdge | undefined>;
  /** The edges around each face. */
  edgesOfFace: ReadonlyMap<number, readonly number[]>;
  centroids: ReadonlyArray<Calculated<Vector> | undefined>;
}>;

const toVector3 = ([x, y, z]: Vector): THREE.Vector3 => new THREE.Vector3(x, y, z);
const toVector = ({ x, y, z }: THREE.Vector3): Vector => [x, y, z];

/** How much longer lengths are under a transform, at least and at most; `undefined` when that depends on their direction. */
const uniformScaleOf = (matrix: THREE.Matrix4): Readonly<{ scale: number; spread: number }> | undefined => {
  const [x, y, z] = [0, 1, 2].map((axis) => new THREE.Vector3().setFromMatrixColumn(matrix, axis).length()) as [
    number,
    number,
    number,
  ];
  const spread = Math.max(x, y, z) - Math.min(x, y, z);
  return spread > 1e-6 * x ? undefined : { scale: x, spread };
};

/** Reads one part, in steps far shorter than a frame. */
function* partSteps(table: FaceTable, part: number, reach: number): Generator<void, PartFeatures, void> {
  const shape = readBrepPartShape(table, part);
  const trims: BrepTableEdgeTrims = brepTableEdgeTrims(table, part);
  const floats = table.floats(part, 'edgePoints');
  const { trimApproximation, surfaceFit } = table.header.tolerance;
  const nothing = rounding * reach;
  const within = trimApproximation + surfaceFit + nothing;
  const errorOf = ({ face, deviation }: EdgePath): number =>
    nothing + trimApproximation + Math.max(shape.isFitted(face) ? surfaceFit : 0, deviation - trimApproximation);
  yield;
  const edges: Array<PartEdge | undefined> = [];
  const edgesOfFace = new Map<number, number[]>();
  for (let edge = 0; edge < trims.edgeCount; edge++) {
    const [first, count] = trims.runOf(edge);
    const points = Array.from({ length: count }, (_, index): Vector => {
      const at = (first + index) * 3;
      return [floats[at]!, floats[at + 1]!, floats[at + 2]!];
    });
    const isClosed = count > 2 && distance(points[0]!, points.at(-1)!) <= within;
    /** How well a face states the edge: best one whose surface is no net and whose trims are the kernel's own. */
    const worth = (face: number): number =>
      (shape.hasApproximatedTrims(face) ? 1 : 0) + (shape.surface(face)?.kind === 'bezierSet' ? 2 : 0);
    const sides: Array<readonly EdgePath[]> = [];
    for (const face of [...trims.sidesOf(edge)].sort((a, b) => worth(a) - worth(b))) {
      const around = edgesOfFace.get(face);
      if (around === undefined) {
        edgesOfFace.set(face, [edge]);
      } else {
        around.push(edge);
      }
      const found = (yield* trims.curvesOf(face)).get(edge) ?? [];
      sides.push(yield* edgePathsSteps(shape, face, { points, isClosed, found, slack: trims.slack, nothing }));
      yield;
    }
    const agreed = yield* agreedEdgeSteps(shape, sides, { within, errorOf });
    if (agreed === undefined) {
      edges.push(undefined);
      continue;
    }
    const { path, circle, lengthSpread } = agreed;
    const error = errorOf(path);
    edges.push({
      points: points.map((point) => toVector3(point)),
      isClosed,
      path,
      circle,
      error,
      // Each joint between two trims, and each end, may be off by the error; and the two faces have the edge each their way.
      lengthError: error * (path.pieces.length + 1) + path.lengthError + lengthSpread,
    });
  }
  const centroids: Array<PartFeatures['centroids'][number]> = [];
  for (let face = 0; face < shape.faceCount; face++) {
    centroids.push(yield* shape.centroidSteps(face, within));
    yield;
  }
  return { shape, edges, edgesOfFace, centroids };
}

/** A piece moved by an instance's transform. */
const movedPiece = (piece: ShapePiece, matrix: THREE.Matrix4): ShapePiece => {
  const m = matrix.elements;
  const turn = ([x, y, z]: Vector): Vector => [
    m[0] * x + m[4] * y + m[8] * z,
    m[1] * x + m[5] * y + m[9] * z,
    m[2] * x + m[6] * y + m[10] * z,
  ];
  const origin: Vector = [m[12], m[13], m[14]];
  return {
    ...piece,
    at(parameters) {
      const { point, partials } = piece.at(parameters);
      return { point: add(origin, turn(point)), partials: partials.map((partial) => turn(partial)) };
    },
    ball() {
      const { center, radius } = piece.ball();
      return { center: add(origin, turn(center)), radius: radius * matrix.getMaxScaleOnAxis() };
    },
    fastest: () => piece.fastest().map((speed) => speed * matrix.getMaxScaleOnAxis()),
  };
};

const pointPiece = (point: Vector): ShapePiece => ({
  low: [],
  high: [],
  at: () => ({ point, partials: [] }),
  holds: () => true,
  seeds: () => [[]],
  ball: () => ({ center: point, radius: 0 }),
  fastest: () => [],
});

/** The exact feature a target names. */
type Exact =
  | Readonly<{ kind: 'edge'; index: number; edge: PartEdge }>
  | Readonly<{ kind: 'face'; index: number }>
  | Readonly<{ kind: 'body' }>;

/** A drawn instance of a table, as the measure tool sees it. */
type Occurrence = Readonly<{
  instance: number;
  part: number;
  carrier: MeasurementCarrier;
  exact: Map<string, Exact>;
}>;

/**
 * A table the measure tool can measure.
 *
 * @public
 */
export type BrepTableMeasure = Readonly<{
  /** One object an instance, to be put in the table's group. They draw nothing. */
  carriers: ReadonlyMap<number, MeasurementCarrier>;
  /** Shows or hides an instance to the tool, and says whether surfaces are drawn at all. */
  present: (isVisible: (instance: number) => boolean, areSurfacesDrawn: boolean) => void;
  dispose: () => void;
}>;

const emptyGeometry = new THREE.BufferGeometry();

/**
 * Makes a table measurable.
 *
 * @param table - The committed table; a parameter preview must not be measured from it.
 * @param componentIds - The component of each drawn instance.
 * @param clock - What the slices tell the time by.
 * @returns The table's measurement; dispose of it when another table is shown.
 * @public
 */
// oxlint-disable-next-line max-lines-per-function -- One table's answers behind one set of caches.
export const createBrepTableMeasure = (
  table: FaceTable,
  componentIds: BrepTableComponents['componentIds'],
  clock: BrepTableSliceClock = browserClock,
): BrepTableMeasure => {
  const { header } = table;
  const { trimApproximation, surfaceFit } = header.tolerance;
  /** The largest coordinate a point of the table has, which its rounding grows with. */
  const reach = Math.max(
    1,
    ...header.bounds.map((value) => Math.abs(value)),
    ...header.parts.flatMap(({ bounds }) => bounds.map((value) => Math.abs(value))),
  );
  const roundingError = rounding * reach;
  /** What any place on a part may be off by, whichever face or edge it is on. */
  const largestError = roundingError + surfaceFit + trimApproximation;
  const parts = new Map<number, PartFeatures>();
  const graphs = new Map<THREE.Object3D, MeshFeatureGraph>();
  const preparing = new Map<Occurrence, Promise<MeshFeatureGraph | undefined>>();
  /** What ends the work under way when another table is shown, each wait on it answered with nothing. */
  const stops = new Set<() => void>();
  /**
   * Runs steps in slices until they end or are stopped, and lets go of them then. The first slice is a task of its own
   * too: a tool that asks for many things at once would run one of each in the same.
   */
  const startJob = <Result>(
    steps: Generator<void, Result, void>,
    on: Readonly<{ done: (result: Result) => void; failed: (error: Error) => void; stopped: () => void }>,
    signal?: AbortSignal,
  ): void => {
    const end = (): void => {
      stops.delete(stop);
      signal?.removeEventListener('abort', stop);
    };
    let cancel = clock.later(() => {
      cancel = runInSlices(
        steps,
        {
          done(result) {
            end();
            on.done(result);
          },
          failed(error) {
            end();
            on.failed(error instanceof Error ? error : new Error(String(error)));
          },
        },
        clock,
      );
    });
    const stop = (): void => {
      end();
      cancel();
      on.stopped();
    };
    if (signal?.aborted === true) {
      stop();
      return;
    }
    stops.add(stop);
    signal?.addEventListener('abort', stop);
  };
  let isDisposed = false;
  const isShown = (): boolean => !isDisposed;
  let areSurfacesDrawn = true;

  /** The instances still to prepare, one after the other in one job: many at once would each take a slice of every frame. */
  const waiting: Array<
    Readonly<{
      occurrence: Occurrence;
      settle: (graph: MeshFeatureGraph | undefined) => void;
      fail: (error: unknown) => void;
    }>
  > = [];
  let isReading = false;
  const prepareWaiting = function* (): Generator<void, void, void> {
    for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) {
      const { occurrence, settle, fail } = next;
      const abandon = (): void => {
        settle(undefined);
      };
      stops.add(abandon);
      try {
        const features = parts.get(occurrence.part) ?? (yield* partSteps(table, occurrence.part, reach));
        parts.set(occurrence.part, features);
        const graph = yield* graphSteps(occurrence, features);
        graphs.set(occurrence.carrier, graph);
        settle(graph);
      } catch (error) {
        // Asked again, it is prepared again.
        preparing.delete(occurrence);
        fail(error);
      }
      stops.delete(abandon);
      yield;
    }
  };
  /** The features of an instance; nothing when the table goes before they are ready. */
  const prepareOccurrence = async (occurrence: Occurrence): Promise<MeshFeatureGraph | undefined> => {
    if (isDisposed) {
      return undefined;
    }
    const running = preparing.get(occurrence);
    if (running !== undefined) {
      return running;
    }
    const next = new Promise<MeshFeatureGraph | undefined>((resolve, reject) => {
      waiting.push({ occurrence, settle: resolve, fail: reject });
    });
    preparing.set(occurrence, next);
    if (!isReading) {
      isReading = true;
      const ended = (): void => {
        isReading = false;
        for (const { settle } of waiting.splice(0)) {
          settle(undefined);
        }
      };
      startJob(prepareWaiting(), { done: ended, failed: ended, stopped: ended });
    }
    return next;
  };

  const faceError = (shape: BrepPartShape, face: number): number =>
    roundingError + (shape.isFitted(face) ? surfaceFit : 0);

  const occurrences = new Map<THREE.Object3D, Occurrence>();

  const topologyId = (part: number, index: number, kind: 'face' | 'edge'): number =>
    header.ids.complete ? index : table.words(part, `${kind}Ids`)[index]!;

  /** The features of an instance, in steps: its part's, under its component's ids, which are the mesh view's. */
  function* graphSteps(
    { part, instance, exact }: Occurrence,
    features: PartFeatures,
  ): Generator<void, MeshFeatureGraph, void> {
    const owner = `topology:${componentIds.get(instance)!}`;
    const { shape } = features;
    const list: MeshFeature[] = [];
    const edgeIds = features.edges.map((_, index) => `${owner}:edge:${topologyId(part, index, 'edge')}:0`);
    const points: THREE.Vector3[] = [];
    for (const [index, edge] of features.edges.entries()) {
      if (index % featuresPerStep === 0) {
        yield;
      }
      if (edge === undefined) {
        // Among them the pole of a sphere and the apex of a cone: a point, for which a table has no polyline.
        continue;
      }
      const id = edgeIds[index]!;
      const polyline = edge.isClosed ? edge.points.slice(0, -1) : [...edge.points];
      for (const point of polyline) {
        points.push(point);
      }
      const place: Pick<EdgeFeature, 'evidence' | 'points' | 'regionId'> = {
        evidence: 'cad',
        points: polyline,
        regionId: 'line',
      };
      exact.set(id, { kind: 'edge', index, edge });
      list.push({
        ...place,
        id,
        kind: 'edge',
        closed: edge.isClosed,
        length: edge.path.length,
        loopRole: edge.isClosed ? 'outer' : 'open',
      } satisfies EdgeFeature);
      if (edge.circle !== undefined) {
        const circleId = `${id}:circle`;
        exact.set(circleId, { kind: 'edge', index, edge });
        list.push({
          ...place,
          id: circleId,
          kind: 'circle',
          isArc: !edge.isClosed,
          center: toVector3(edge.circle.center),
          normal: toVector3(edge.circle.normal),
          radius: edge.circle.radius,
          maxResidual: 0,
          rmsResidual: 0,
          angularCoverage: edge.circle.sweep,
          loopRole: 'outer',
        } satisfies CircleFeature);
      }
    }
    const faceIds: string[] = [];
    for (let face = 0; face < shape.faceCount; face++) {
      if (face % featuresPerStep === 0) {
        yield;
      }
      const id = `${owner}:face:${topologyId(part, face, 'face')}`;
      faceIds.push(id);
      const read = shape.surface(face);
      const centroid = features.centroids[face];
      if (read === undefined || centroid === undefined) {
        continue;
      }
      exact.set(id, { kind: 'face', index: face });
      list.push({
        id,
        kind: 'face',
        evidence: 'cad',
        planar: read.kind === 'plane',
        normal: read.kind === 'plane' ? toVector3(read.frame.z) : new THREE.Vector3(0, 0, 1),
        centroid: toVector3(centroid.value),
        centroidOnSurface: false,
        area: 0,
        triangleIndices: [],
        loopIds: (features.edgesOfFace.get(face) ?? []).map((edge) => edgeIds[edge]!),
      } satisfies FaceFeature);
    }
    const bodyId = `${owner}:body`;
    exact.set(bodyId, { kind: 'body' });
    const [x0, y0, z0, x1, y1, z1] = header.parts[part]!.bounds;
    list.push({
      id: bodyId,
      kind: 'body',
      evidence: 'cad',
      bounds: new THREE.Box3(new THREE.Vector3(x0, y0, z0), new THREE.Vector3(x1, y1, z1)),
      points: points.length > 0 ? points : facePoints(shape, 0),
    });
    return {
      geometry: emptyGeometry,
      revision: 'brep-table',
      features: list,
      triangleRegion: [],
      triangleBody: [],
      triangleFeatureId: faceIds,
      wholeBody: bodyId,
    };
  }

  /** Points of a face, to tell whether any of it is in view. */
  const facePoints = (shape: BrepPartShape, face: number): THREE.Vector3[] =>
    shape
      .facePieces(face)
      .flatMap((piece) =>
        piece
          .seeds()
          .filter((seed) => piece.holds(seed))
          .map((seed) => toVector3(piece.at(seed).point)),
      )
      .filter((_, index, all) => index % Math.ceil(all.length / 32) === 0);

  const matrices = new Map<number, THREE.Matrix4>();
  const matrixOf = (instance: number): THREE.Matrix4 => {
    const known = matrices.get(instance);
    if (known !== undefined) {
      return known;
    }
    const linear = instanceTransform(table, instance);
    const matrix = new THREE.Matrix4();
    for (const [index, value] of linear.entries()) {
      matrix.elements[Math.floor(index / 3) * 4 + (index % 3)] = value;
    }
    matrices.set(instance, matrix);
    return matrix;
  };

  const occurrenceOf = (object: THREE.Object3D): Occurrence => {
    const occurrence = occurrences.get(object);
    if (occurrence === undefined) {
      throw new Error('The measured object is not of this table.');
    }
    return occurrence;
  };

  /** The matrix from table millimetres to the world, and how much longer lengths are there. */
  const worldOf = (carrier: THREE.Object3D): Readonly<{ matrix: THREE.Matrix4; scale: number }> => {
    carrier.updateWorldMatrix(true, false);
    const matrix = carrier.parent?.matrixWorld ?? new THREE.Matrix4();
    return { matrix, scale: new THREE.Vector3().setFromMatrixColumn(matrix, 0).length() };
  };

  /** How much longer a part's lengths, and so what they may be off by, are in the table's frame. */
  const partScaleOf = ({ instance }: Occurrence): number => Math.max(1, matrixOf(instance).getMaxScaleOnAxis());

  /** The boxes of an instance's faces in the table's frame. */
  const faceBoxesOf = ({ part, instance }: Occurrence): BodyFaces['boxes'] => {
    const matrix = matrixOf(instance);
    const boxes = table.floats(part, 'faceBoxes');
    const m = matrix.elements;
    return Array.from({ length: boxes.length / 6 }, (_, face) => {
      const [low, high] = [
        [m[12], m[13], m[14]],
        [m[12], m[13], m[14]],
      ] as [[number, number, number], [number, number, number]];
      for (let column = 0; column < 3; column++) {
        const [from, to] = [boxes[face * 6 + column]!, boxes[face * 6 + column + 3]!];
        for (let axis = 0; axis < 3; axis++) {
          const by = m[column * 4 + axis]!;
          low[axis]! += Math.min(by * from, by * to);
          high[axis]! += Math.max(by * from, by * to);
        }
      }
      return [...low, ...high];
    });
  };

  /** Shapes already sampled, in the table's frame. */
  const placed = new Map<string, MeasuredShape>();
  const shapeOf = (occurrence: Occurrence, key: string, pieces: () => readonly ShapePiece[]): MeasuredShape => {
    const name = `${occurrence.instance}:${key}`;
    const known = placed.get(name);
    if (known !== undefined) {
      return known;
    }
    const matrix = matrixOf(occurrence.instance);
    const shape = placeShape(pieces().map((piece) => movedPiece(piece, matrix)));
    placed.set(name, shape);
    return shape;
  };
  const edgePieces = ({ shape }: PartFeatures, { path }: PartEdge): readonly ShapePiece[] =>
    path.pieces.map(({ curve }) => shape.curve(path.face, curve)!);
  /** The faces of a body in the table's frame, each read when it is asked for. */
  const bodyOf = (occurrence: Occurrence): BodyFaces => {
    const { shape } = parts.get(occurrence.part)!;
    const matrix = matrixOf(occurrence.instance);
    return {
      boxes: faceBoxesOf(occurrence),
      *read(face) {
        const name = `${occurrence.instance}:face:${face}`;
        const pieces = placed.has(name) ? [] : shape.facePieces(face).map((piece) => movedPiece(piece, matrix));
        yield;
        const known = placed.get(name) ?? (yield* placeSteps(pieces));
        placed.set(name, known);
        return known;
      },
    };
  };

  /** What two targets are nearest between, and what its place may be off by. */
  const supportOf = (
    target: MeasurementTarget,
    toTable: THREE.Matrix4,
  ): Readonly<{ shape: MeasuredShape; error: number }> => {
    const occurrence = occurrenceOf(target.sourceMesh);
    const features = parts.get(occurrence.part)!;
    const exact = occurrence.exact.get(target.feature.id);
    if (target.kind === 'edge' && exact?.kind === 'edge') {
      const { index, edge } = exact;
      return {
        shape: shapeOf(occurrence, `edge:${index}`, () => edgePieces(features, edge)),
        error: edge.error * partScaleOf(occurrence),
      };
    }
    if (target.kind === 'face' && exact?.kind === 'face') {
      const { index } = exact;
      return {
        shape: shapeOf(occurrence, `face:${index}`, () => features.shape.facePieces(index)),
        // The nearest point can be on a trim.
        error: (faceError(features.shape, index) + trimApproximation) * partScaleOf(occurrence),
      };
    }
    return {
      shape: placeShape([pointPiece(toVector(target.position.clone().applyMatrix4(toTable)))]),
      error: pointError(target),
    };
  };

  /** What a picked point may be off by, in table millimetres. */
  const pointError = (target: MeasurementTarget): number => {
    const occurrence = occurrenceOf(target.sourceMesh);
    const { shape, centroids } = parts.get(occurrence.part)!;
    const exact = occurrence.exact.get(target.feature.id);
    const partScale = partScaleOf(occurrence);
    if (exact?.kind === 'edge') {
      // Halfway along is off by half of what the length is, too.
      return (exact.edge.error + (target.kind === 'midpoint' ? exact.edge.lengthError / 2 : 0)) * partScale;
    }
    if (exact?.kind === 'face' && target.kind === 'centroid') {
      return (faceError(shape, exact.index) + centroids[exact.index]!.error) * partScale;
    }
    if (exact?.kind === 'face') {
      return (faceError(shape, exact.index) + trimApproximation) * partScale;
    }
    return largestError * partScale;
  };

  const nearestOf = (first: MeasuredShape, second: MeasuredShape): NearestPoints | undefined =>
    finishSteps(nearestSteps(first, second));

  /** The place on an edge a length along it. */
  const pointAlong = (shape: BrepPartShape, { path, points }: PartEdge, place: number): Vector => {
    let left = place;
    for (const { curve, isReversed, length: long } of path.pieces) {
      if (left > long) {
        left -= long;
        continue;
      }
      const goal = isReversed ? long - left : left;
      let [low, high] = [0, 1];
      for (let step = 0; step < 40; step++) {
        const middle = (low + high) / 2;
        if (shape.curveLength(path.face, curve, middle).value < goal) {
          low = middle;
        } else {
          high = middle;
        }
      }
      return shape.curve(path.face, curve)!.at([(low + high) / 2]).point;
    }
    return toVector(points.at(-1)!);
  };

  /** The direction of a straight edge, first point to last; `undefined` for any other. */
  const directionOf = ({ feature, sourceMesh, kind }: MeasurementTarget): THREE.Vector3 | undefined => {
    const { part, exact: names } = occurrenceOf(sourceMesh);
    const exact = names.get(feature.id);
    if (kind !== 'edge' || exact?.kind !== 'edge' || exact.edge.isClosed || exact.edge.points.length !== 2) {
      return undefined;
    }
    const { shape } = parts.get(part)!;
    const { edge } = exact;
    const [from, to] = [edge.points[0]!, edge.points[1]!];
    const middle = pointAlong(shape, edge, edge.path.length / 2);
    const isStraight = from.clone().lerp(to, 0.5).distanceTo(toVector3(middle)) <= edge.error + roundingError;
    return isStraight ? to.clone().sub(from).transformDirection(sourceMesh.matrixWorld) : undefined;
  };

  const measureFace = (target: MeasurementTarget, occurrence: Occurrence, face: number): FeatureMeasurement[] => {
    const { shape } = parts.get(occurrence.part)!;
    const read = shape.surface(face);
    if (read === undefined || (read.kind !== 'cylinder' && read.kind !== 'sphere' && read.kind !== 'torus')) {
      return [];
    }
    const { origin, z } = read.frame;
    const point = toVector(target.localPosition);
    const height = dot(subtract(point, origin), z);
    let center: Vector = read.kind === 'cylinder' ? add(origin, z, height) : origin;
    if (read.kind === 'torus') {
      const outward = subtract(point, add(origin, z, height));
      center = add(origin, outward, read.major / (length(outward) || 1));
    }
    const radius = read.kind === 'torus' ? read.minor : read.radius;
    const outward = subtract(point, center);
    return radiusOf(target.sourceMesh, {
      center,
      toward: add([0, 0, 0], outward, 1 / (length(outward) || 1)),
      radius,
      // No trim is in it, but no length states less than the table does of any.
      error: trimApproximation + rounding * radius + (shape.isFitted(face) ? surfaceFit : 0),
      name: read.kind === 'torus' ? 'Tube' : 'Face',
    });
  };

  const radiusOf = (
    carrier: THREE.Object3D,
    circle: Readonly<{ center: Vector; toward: Vector; radius: number; error: number; name: string }>,
  ): FeatureMeasurement[] => {
    const { center, toward, radius, error, name } = circle;
    const uniform = uniformScaleOf(carrier.matrixWorld);
    if (uniform === undefined) {
      return [];
    }
    const { scale, spread } = uniform;
    const worldError = error * scale + radius * spread;
    const world = (reach_: number): THREE.Vector3 =>
      toVector3(add(center, toward, reach_)).applyMatrix4(carrier.matrixWorld);
    return [
      {
        operation: 'radius',
        value: radius * scale,
        error: worldError,
        evidence: 'cad',
        witnesses: [world(0), world(radius)],
        label: `${name} radius`,
      },
      {
        operation: 'diameter',
        value: 2 * radius * scale,
        error: 2 * worldError,
        evidence: 'cad',
        witnesses: [world(-radius), world(radius)],
        label: `${name} diameter`,
      },
    ];
  };

  const measureEdge = (target: MeasurementTarget, edge: PartEdge): FeatureMeasurement[] => {
    const { sourceMesh, feature } = target;
    const uniform = uniformScaleOf(sourceMesh.matrixWorld);
    if (uniform === undefined) {
      return [];
    }
    const results: FeatureMeasurement[] = [];
    if (target.kind === 'edge' && feature.kind === 'edge') {
      results.push({
        operation: 'length',
        value: feature.length * uniform.scale,
        error: edge.lengthError * uniform.scale + feature.length * uniform.spread,
        evidence: 'cad',
        witnesses: edge.points.map((point) => point.clone().applyMatrix4(sourceMesh.matrixWorld)),
        label: 'Edge length',
      });
    }
    if (edge.circle !== undefined && (target.kind === 'edge' || feature.kind === 'circle')) {
      const { center, radius } = edge.circle;
      const outward = subtract(toVector(edge.points[0]!), center);
      results.push(
        ...radiusOf(sourceMesh, {
          center,
          toward: add([0, 0, 0], outward, 1 / (length(outward) || 1)),
          radius,
          error: edge.error + edge.circle.spread,
          name: edge.isClosed ? 'Circle' : 'Arc',
        }),
      );
    }
    return results;
  };

  /** The point of an instance farthest along a direction, from the faces whose boxes reach that far. */
  const farthestOf = (occurrence: Occurrence, direction: Vector): Vector | undefined => {
    const { shape } = parts.get(occurrence.part)!;
    const faces = faceBoxesOf(occurrence)
      .map((box, face) => ({
        face,
        reachAlong: direction.reduce((sum, along, axis) => sum + along * box[along > 0 ? axis + 3 : axis]!, 0),
      }))
      .toSorted((a, b) => b.reachAlong - a.reachAlong);
    let best: Vector | undefined;
    for (const { face, reachAlong } of faces) {
      if (best !== undefined && reachAlong <= dot(best, direction)) {
        break;
      }
      const placedFace = shapeOf(occurrence, `face:${face}`, () => shape.facePieces(face));
      if (placedFace.length === 0) {
        // A face that cannot be read could reach further.
        return undefined;
      }
      const found = farthestAlong(placedFace, direction);
      if (found !== undefined && (best === undefined || dot(found, direction) > dot(best, direction))) {
        best = found;
      }
    }
    return best;
  };

  const measureBody = (
    { sourceMesh }: MeasurementTarget,
    occurrence: Occurrence,
    axes: readonly THREE.Vector3[],
  ): FeatureMeasurement[] => {
    const { matrix, scale } = worldOf(sourceMesh);
    const toTable = matrix.clone().invert();
    return axes.flatMap((axis, index): FeatureMeasurement[] => {
      const direction = toVector(axis.clone().transformDirection(toTable));
      const [low, high] = [
        farthestOf(occurrence, [-direction[0], -direction[1], -direction[2]]),
        farthestOf(occurrence, direction),
      ];
      if (low === undefined || high === undefined) {
        return [];
      }
      // Both ends on one line through the middle, as the mesh view draws an extent.
      const middle = add(add([0, 0, 0], low, 0.5), high, 0.5);
      const half = dot(subtract(high, low), direction) / 2;
      return [
        {
          operation: 'extent',
          value: 2 * half * scale,
          error: 2 * largestError * partScaleOf(occurrence) * scale,
          evidence: 'cad',
          witnesses: [
            toVector3(add(middle, direction, -half)).applyMatrix4(matrix),
            toVector3(add(middle, direction, half)).applyMatrix4(matrix),
          ],
          label: `${['X', 'Y', 'Z'][index]} extent`,
        },
      ];
    });
  };

  /** A point of a body inside another, `none` when each of its shells is outside, or `undefined` when it cannot be told. */
  function* heldSteps(inner: Occurrence, outer: Occurrence): Generator<void, Vector | 'none' | undefined, void> {
    const { shape } = parts.get(outer.part)!;
    const [from, to] = [matrixOf(inner.instance), matrixOf(outer.instance).clone().invert()];
    const within = borderDoubt + largestError;
    const points = shellPoints(table, inner.part, parts.get(inner.part)!.shape);
    if (points === undefined) {
      return undefined;
    }
    for (const local of points) {
      const point = toVector3(local).applyMatrix4(from);
      const isHeld = yield* holdsSteps(
        { table, part: outer.part, shape },
        toVector(point.clone().applyMatrix4(to)),
        within,
      );
      if (isHeld !== false) {
        return isHeld ? toVector(point) : undefined;
      }
    }
    return 'none';
  }

  const source: MeasurementSource = {
    graph: (carrier) => graphs.get(carrier),
    async prepare(carrier) {
      const occurrence = occurrences.get(carrier);
      const graph = occurrence && (await prepareOccurrence(occurrence));
      // Another table can be on screen by now.
      return isShown() ? graph : undefined;
    },
    prioritize(carrier) {
      const place = waiting.findIndex(({ occurrence }) => occurrence.carrier === carrier);
      if (place > 0) {
        waiting.unshift(...waiting.splice(place, 1));
      }
    },
    supports({ id }, carrier) {
      const { part, exact } = occurrenceOf(carrier);
      const named = exact.get(id);
      return named?.kind === 'face' ? facePoints(parts.get(part)!.shape, named.index) : [];
    },
    refine(target) {
      const occurrence = occurrenceOf(target.sourceMesh);
      const features = parts.get(occurrence.part)!;
      const exact = occurrence.exact.get(target.feature.id);
      if (exact?.kind !== 'edge') {
        return target;
      }
      let point: Vector | undefined;
      if (target.kind === 'midpoint') {
        point = pointAlong(features.shape, exact.edge, exact.edge.path.length / 2);
      } else if (target.kind === 'edge' || target.kind === 'nearest') {
        const matrix = matrixOf(occurrence.instance);
        const shape = shapeOf(occurrence, `edge:${exact.index}`, () => edgePieces(features, exact.edge));
        const near = toVector(target.localPosition.clone().applyMatrix4(matrix));
        const found = nearestOf(placeShape([pointPiece(near)]), shape);
        point = found && toVector(toVector3(found.points[1]).applyMatrix4(matrix.clone().invert()));
      }
      if (point === undefined) {
        return target;
      }
      const localPosition = toVector3(point);
      return { ...target, localPosition, position: localPosition.clone().applyMatrix4(target.sourceMesh.matrixWorld) };
    },
    measure(target, axes) {
      target.sourceMesh.updateWorldMatrix(true, false);
      const occurrence = occurrenceOf(target.sourceMesh);
      const exact = occurrence.exact.get(target.feature.id);
      switch (exact?.kind) {
        case 'edge': {
          return measureEdge(target, exact.edge);
        }
        case 'face': {
          return target.kind === 'face' ? measureFace(target, occurrence, exact.index) : [];
        }
        case 'body': {
          return target.kind === 'body' ? measureBody(target, occurrence, axes) : [];
        }
        default: {
          return [];
        }
      }
    },
    measurePair(a, b) {
      const { matrix, scale } = worldOf(a.sourceMesh);
      b.sourceMesh.updateWorldMatrix(true, false);
      const toTable = matrix.clone().invert();
      const isCenters = a.kind === 'center' && b.kind === 'center';
      const results: FeatureMeasurement[] = [
        {
          operation: isCenters ? 'center-distance' : 'distance',
          value: a.position.distanceTo(b.position),
          error: (pointError(a) + pointError(b)) * scale,
          evidence: 'cad',
          witnesses: [a.position.clone(), b.position.clone()],
          label: isCenters ? 'Center distance' : 'Selected points distance',
        },
      ];
      const isWide = ({ kind }: MeasurementTarget): boolean => kind === 'edge' || kind === 'face';
      if ((isWide(a) || isWide(b)) && a.kind !== 'body' && b.kind !== 'body') {
        const [first, second] = [supportOf(a, toTable), supportOf(b, toTable)];
        const nearest = nearestOf(first.shape, second.shape);
        if (nearest !== undefined) {
          results.push({
            operation: 'minimum-distance',
            value: nearest.distance * scale,
            error: (first.error + second.error) * scale,
            evidence: 'cad',
            witnesses: nearest.points.map((point) => toVector3(point).applyMatrix4(matrix)),
            label: 'Minimum distance',
          });
        }
      }
      const angleBetween = (u: THREE.Vector3, v: THREE.Vector3): number =>
        Math.atan2(length(cross(toVector(u), toVector(v))), u.dot(v));
      const [alongA, alongB] = [directionOf(a), directionOf(b)];
      if (alongA !== undefined && alongB !== undefined) {
        const slope = ({ feature, sourceMesh }: MeasurementTarget): number => {
          const { edge } = occurrenceOf(sourceMesh).exact.get(feature.id) as Extract<Exact, { kind: 'edge' }>;
          return (2 * edge.error) / Math.max(edge.path.length, 1e-9);
        };
        results.push({
          operation: 'angle',
          value: angleBetween(alongA, alongB),
          error: slope(a) + slope(b),
          evidence: 'cad',
          witnesses: [],
          label: 'Edge direction angle',
        });
      }
      if (
        a.kind === 'face' &&
        b.kind === 'face' &&
        a.feature.kind === 'face' &&
        b.feature.kind === 'face' &&
        a.feature.planar &&
        b.feature.planar
      ) {
        const normalA = a.feature.normal.clone().transformDirection(a.sourceMesh.matrixWorld);
        const normalB = b.feature.normal.clone().transformDirection(b.sourceMesh.matrixWorld);
        const between = angleBetween(normalA, normalB);
        results.push({
          operation: 'angle',
          value: Math.min(between, Math.PI - between),
          error: 2 * rounding,
          evidence: 'cad',
          witnesses: [],
          label: 'Angle between the planes',
        });
        if (Math.min(between, Math.PI - between) <= parallelWithin) {
          const first = a.feature.centroid.clone().applyMatrix4(a.sourceMesh.matrixWorld);
          const second = b.feature.centroid.clone().applyMatrix4(b.sourceMesh.matrixWorld);
          const offset = second.clone().sub(first).dot(normalA);
          results.push({
            operation: 'plane-spacing',
            value: Math.abs(offset),
            // Planes a little out of parallel are spaced a little otherwise elsewhere on them.
            error:
              (2 * roundingError + trimApproximation) *
                Math.max(...[a, b].map(({ sourceMesh }) => partScaleOf(occurrenceOf(sourceMesh)))) *
                scale +
              Math.sin(between) * 2 * reach * scale,
            evidence: 'cad',
            witnesses: [first, first.clone().addScaledVector(normalA, offset)],
            label: 'Plane spacing',
          });
        }
      }
      return results;
    },
    async measureBodies(a, b, signal) {
      const [first, second] = [occurrenceOf(a), occurrenceOf(b)];
      const ready = await Promise.all([prepareOccurrence(first), prepareOccurrence(second)]);
      if (ready.includes(undefined) || !isShown()) {
        return undefined;
      }
      const error = largestError * (partScaleOf(first) + partScaleOf(second));
      const steps = function* (): Generator<void, NearestPoints | undefined, void> {
        const bodyA = bodyOf(first);
        yield;
        const bodyB = bodyOf(second);
        yield;
        const nearest = yield* nearestBodySteps(bodyA, bodyB, roundingError);
        // Where they touch it is one answer inside or out, to within what is stated.
        if (nearest === undefined || nearest.distance <= error) {
          return nearest;
        }
        // One solid inside the other touches it everywhere: its distance is none, as the CAD kernel's is.
        for (const [inner, outer] of [
          [first, second],
          [second, first],
        ] as const) {
          const inside = yield* heldSteps(inner, outer);
          if (inside !== 'none') {
            return inside && { distance: 0, points: [inside, inside] };
          }
        }
        return nearest;
      };
      const nearest = await new Promise<NearestPoints | undefined>((resolve, reject) => {
        startJob(
          steps(),
          {
            done: resolve,
            failed: reject,
            stopped() {
              resolve(undefined);
            },
          },
          signal,
        );
      });
      if (nearest === undefined || !isShown()) {
        return undefined;
      }
      const { matrix, scale } = worldOf(a);
      return {
        value: nearest.distance * scale,
        error: error * scale,
        witnesses: [
          toVector3(nearest.points[0]).applyMatrix4(matrix),
          toVector3(nearest.points[1]).applyMatrix4(matrix),
        ],
      };
    },
  };

  const carriers = new Map<number, MeasurementCarrier>();
  const largestPartScale = (): number => Math.max(1, ...[...occurrences.values()].map((shown) => partScaleOf(shown)));
  const surface: MeasurementSurface = {
    pick(raycaster, isKept, farthest = Infinity) {
      const [any] = carriers.values();
      if (any === undefined || !areSurfacesDrawn) {
        return undefined;
      }
      const { matrix } = worldOf(any);
      const ray = raycaster.ray.clone().applyMatrix4(matrix.clone().invert());
      const [origin, direction] = [toVector(ray.origin), toVector(ray.direction)];
      const worldAt = (t: number): THREE.Vector3 => toVector3(add(origin, direction, t)).applyMatrix4(matrix);
      let found: RayHit | undefined;
      try {
        found = intersectRay(table, origin, direction, {
          // The ray in the table is as long as the one in the world, in the table's units.
          tMax: Math.min(raycaster.far, farthest) / worldOf(any).scale,
          accept({ instance, t, isUndecided }) {
            if (carriers.get(instance)?.visible !== true) {
              return false;
            }
            if (isUndecided) {
              return true;
            }
            const point = worldAt(t);
            return point.distanceTo(raycaster.ray.origin) >= raycaster.near && (isKept === undefined || isKept(point));
          },
        });
      } catch (error) {
        // The ray runs along a freeform face: it crosses it at no one place.
        if (!(error instanceof RangeError)) {
          throw error;
        }
      }
      if (found === undefined) {
        return undefined;
      }
      const point = worldAt(found.t);
      const apart = point.distanceTo(raycaster.ray.origin);
      return apart > raycaster.far
        ? undefined
        : { object: carriers.get(found.instance)!, point, distance: apart, faceIndex: found.face };
    },
    solidAt(raycaster, distanceTo) {
      const [any] = carriers.values();
      if (any === undefined || !areSurfacesDrawn) {
        return undefined;
      }
      const { matrix } = worldOf(any);
      const toTable = matrix.clone().invert();
      const point = raycaster.ray.at(distanceTo, new THREE.Vector3());
      const inTable = point.clone().applyMatrix4(toTable);
      const holders = new Set<number>();
      for (const { instance, part, carrier } of occurrences.values()) {
        if (!carrier.visible || !header.parts[part]!.closed) {
          continue;
        }
        const local = toVector(inTable.clone().applyMatrix4(matrixOf(instance).clone().invert()));
        const { bounds } = header.parts[part]!;
        if (local.some((value, axis) => value < bounds[axis]! || value > bounds[axis + 3]!)) {
          continue;
        }
        const shape = parts.get(part)?.shape ?? readBrepPartShape(table, part);
        if (finishSteps(holdsSteps({ table, part, shape }, local, borderDoubt + largestError)) === true) {
          holders.add(instance);
        }
      }
      if (holders.size === 0) {
        return undefined;
      }
      const direction = toVector(raycaster.ray.direction.clone().transformDirection(toTable));
      let exit: RayHit | undefined;
      try {
        exit = intersectRay(table, toVector(inTable), direction, {
          accept: ({ instance, t }) => t >= 0 && holders.has(instance),
        });
      } catch (error) {
        if (!(error instanceof RangeError)) {
          throw error;
        }
      }
      const instance = exit?.instance ?? [...holders][0]!;
      return { object: carriers.get(instance)!, point, distance: distanceTo, faceIndex: exit?.face ?? 0 };
    },
    // An edge is on two faces, each off by its own error, and a ray meets a face at a slant.
    tolerance() {
      const [any] = carriers.values();
      return any === undefined ? 0 : worldOf(any).scale * (0.01 + 4 * largestError * largestPartScale());
    },
    pointError() {
      const [any] = carriers.values();
      return any === undefined ? 0 : worldOf(any).scale * largestError * largestPartScale();
    },
  };

  for (const [instance, componentId] of componentIds) {
    const carrier: MeasurementCarrier = Object.assign(new THREE.Object3D(), { geometry: emptyGeometry });
    carrier.name = 'TauBrepTableMeasure';
    carrier.matrixAutoUpdate = false;
    carrier.matrix.copy(matrixOf(instance));
    carrier.userData['measurementFeatures'] = {
      kind: 'table',
      componentId,
      occurrenceId: `${componentId}@instance:${instance}`,
    };
    setMeasurementSource(carrier, source, surface);
    carriers.set(instance, carrier);
    occurrences.set(carrier, {
      instance,
      part: header.instances[instance]!.part,
      carrier,
      exact: new Map(),
    });
  }

  return {
    carriers,
    present(isVisible, surfaces) {
      areSurfacesDrawn = surfaces;
      for (const [instance, carrier] of carriers) {
        carrier.visible = isVisible(instance);
      }
    },
    dispose() {
      isDisposed = true;
      for (const stop of stops) {
        stop();
      }
      stops.clear();
    },
  };
};
