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
import type { BrepTableEdgeTrims, SampledCurve } from '#graphics/three/materials/brep-table-edge-anchors.js';
import { finishSteps } from '#graphics/three/materials/brep-table-grids.js';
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
  ShapeCircle,
  ShapePiece,
  Vector,
} from '#graphics/three/materials/brep-table-measure-shape.js';
import { farthestAlong, nearestSteps, placeShape } from '#graphics/three/materials/brep-table-measure-solve.js';
import type { MeasuredShape, NearestPoints } from '#graphics/three/materials/brep-table-measure-solve.js';
import { runInSlices } from '#graphics/three/materials/brep-table-pack.js';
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

/** How many times a ray is cast on past what is hidden or cut away before it counts as a miss. */
const maximumCasts = 64;

/** How far past a hit, in millimetres, the next cast starts. */
const castStep = 1e-6;

/** Normals this near parallel make two planes spaced, as for the planar faces of a mesh. */
const parallelAgreement = 0.9995;

/** An edge as the trim curves of one face that run along it, in the order of its polyline. */
type EdgePath = Readonly<{
  face: number;
  pieces: ReadonlyArray<Readonly<{ curve: number; isReversed: boolean; length: number }>>;
  length: number;
}>;

type PartEdge = Readonly<{
  points: readonly THREE.Vector3[];
  isClosed: boolean;
  /** `undefined` for an edge no trim curve was found for: its polyline is all there is. */
  path: EdgePath | undefined;
  circle: (ShapeCircle & Readonly<{ isClosed: boolean; sweep: number }>) | undefined;
}>;

/** What the instances of a part share. */
type PartFeatures = Readonly<{
  shape: BrepPartShape;
  edges: readonly PartEdge[];
  /** The edges around each face. */
  edgesOfFace: ReadonlyMap<number, readonly number[]>;
  centroids: ReadonlyArray<Vector | undefined>;
}>;

const toVector3 = ([x, y, z]: Vector): THREE.Vector3 => new THREE.Vector3(x, y, z);
const toVector = ({ x, y, z }: THREE.Vector3): Vector => [x, y, z];

/** The length along a polyline of the place nearest a point. */
const placeOn = (points: readonly THREE.Vector3[], point: Vector): number => {
  const at = toVector3(point);
  let [least, place, before] = [Infinity, 0, 0];
  for (let index = 1; index < points.length; index++) {
    const [from, to] = [points[index - 1]!, points[index]!];
    const run = to.clone().sub(from);
    const long = run.length();
    const t = long === 0 ? 0 : THREE.MathUtils.clamp(at.clone().sub(from).dot(run) / (long * long), 0, 1);
    const apart = from.clone().addScaledVector(run, t).distanceTo(at);
    if (apart < least) {
      [least, place] = [apart, before + t * long];
    }
    before += long;
  }
  return place;
};

/** How much longer lengths are under a transform; `undefined` when that depends on their direction. */
const uniformScaleOf = (matrix: THREE.Matrix4): number | undefined => {
  const [x, y, z] = [0, 1, 2].map((axis) => new THREE.Vector3().setFromMatrixColumn(matrix, axis).length()) as [
    number,
    number,
    number,
  ];
  return Math.max(x, y, z) - Math.min(x, y, z) > 1e-6 * x ? undefined : x;
};

const polylineLength = (points: readonly THREE.Vector3[]): number =>
  points.slice(1).reduce((total, point, index) => total + point.distanceTo(points[index]!), 0);

/** Puts the trim curves found along an edge in its polyline's order; `undefined` when they do not cover it once. */
const pathOf = (
  shape: BrepPartShape,
  face: number,
  {
    points,
    isClosed,
    found,
    slack,
    nothing,
  }: Readonly<{
    points: readonly THREE.Vector3[];
    isClosed: boolean;
    found: readonly SampledCurve[];
    slack: number;
    /** Lengths no longer than this are none. */
    nothing: number;
  }>,
): EdgePath | undefined => {
  const total = polylineLength(points);
  const wrap = (span: number): number => (isClosed ? span - Math.round(span / total) * total : span);
  const pieces = found
    // A trim along the pole of a sphere is a point of the edges that meet there.
    .filter(({ curve }) => shape.curveLength(face, curve) > nothing)
    .map(({ curve, samples }) => {
      const middle = placeOn(points, samples[8]!);
      return {
        curve,
        length: shape.curveLength(face, curve),
        middle,
        isReversed: wrap(middle - placeOn(points, samples[4]!)) < 0,
      };
    })
    .sort((a, b) => b.length - a.length);
  // Both sides of a seam run along its edge: one of them is the edge.
  const kept: typeof pieces = [];
  for (const piece of pieces) {
    if (kept.every(({ middle, length: long }) => Math.abs(wrap(middle - piece.middle)) >= 0.49 * long)) {
      kept.push(piece);
    }
  }
  const covered = kept.reduce((sum, piece) => sum + piece.length, 0);
  if (kept.length === 0 || Math.abs(covered - total) > 0.02 * total + 4 * slack) {
    return undefined;
  }
  return { face, pieces: kept.sort((a, b) => a.middle - b.middle), length: covered };
};

/** The circle all of a path's pieces lie on. */
const circleOf = (
  shape: BrepPartShape,
  { face, pieces }: EdgePath,
  within: number,
): (ShapeCircle & Readonly<{ sweep: number }>) | undefined => {
  let circle: ShapeCircle | undefined;
  let sweep = 0;
  for (const { curve } of pieces) {
    const next = shape.circleOf(face, curve);
    if (next === undefined) {
      return undefined;
    }
    if (
      circle !== undefined &&
      (Math.abs(circle.radius - next.radius) > within || distance(circle.center, next.center) > within)
    ) {
      return undefined;
    }
    circle ??= next;
    sweep += next.sweep;
  }
  return circle === undefined || circle.radius <= within ? undefined : { ...circle, sweep };
};

/** Reads one part, in steps far shorter than a frame. */
function* partSteps(table: FaceTable, part: number, reach: number): Generator<void, PartFeatures, void> {
  const shape = readBrepPartShape(table, part);
  const trims: BrepTableEdgeTrims = brepTableEdgeTrims(table, part);
  const floats = table.floats(part, 'edgePoints');
  const { trimApproximation, surfaceFit } = table.header.tolerance;
  const within = trimApproximation + surfaceFit + rounding * reach;
  yield;
  const edges: PartEdge[] = [];
  const edgesOfFace = new Map<number, number[]>();
  for (let edge = 0; edge < trims.edgeCount; edge++) {
    const [first, count] = trims.runOf(edge);
    const points = Array.from({ length: count }, (_, index) =>
      new THREE.Vector3().fromArray(floats, (first + index) * 3),
    );
    const isClosed = count > 2 && points[0]!.distanceTo(points.at(-1)!) <= within;
    /** How well a face states the edge: best one whose surface is no net and whose trims are the kernel's own. */
    const worth = (face: number): number =>
      (shape.hasApproximatedTrims(face) ? 1 : 0) + (shape.surface(face)?.kind === 'bezierSet' ? 2 : 0);
    let circle: PartEdge['circle'];
    let path: EdgePath | undefined;
    for (const face of [...trims.sidesOf(edge)].sort((a, b) => worth(a) - worth(b))) {
      const around = edgesOfFace.get(face);
      if (around === undefined) {
        edgesOfFace.set(face, [edge]);
      } else {
        around.push(edge);
      }
      // Only a face that is no net can still say that the edge is a circle.
      if (circle !== undefined || (path !== undefined && shape.surface(face)?.kind === 'bezierSet')) {
        continue;
      }
      const found = (yield* trims.curvesOf(face)).get(edge);
      const candidate =
        found && pathOf(shape, face, { points, isClosed, found, slack: trims.slack, nothing: rounding * reach });
      const round = candidate && circleOf(shape, candidate, within);
      if (candidate !== undefined && (path === undefined || round !== undefined)) {
        path = candidate;
        circle = round && { ...round, isClosed };
      }
    }
    edges.push({ points, isClosed, path, circle });
    yield;
  }
  const centroids: Array<Vector | undefined> = [];
  for (let face = 0; face < shape.faceCount; face++) {
    centroids.push(yield* shape.centroidSteps(face));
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
  };
};

const pointPiece = (point: Vector): ShapePiece => ({
  low: [],
  high: [],
  at: () => ({ point, partials: [] }),
  holds: () => true,
  seeds: () => [[]],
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
  clock?: BrepTableSliceClock,
): BrepTableMeasure => {
  const { header } = table;
  const { trimApproximation, surfaceFit, edge: deflection } = header.tolerance;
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
  const preparing = new Map<number, Promise<PartFeatures | undefined>>();
  /** What ends the work under way when another table is shown, each wait on it answered with nothing. */
  const stops = new Set<() => void>();
  let isDisposed = false;
  const isShown = (): boolean => !isDisposed;
  let areSurfacesDrawn = true;

  /** The parts still to read, one at a time: many at once would each take a slice of every frame. */
  const waiting: Array<Readonly<{ part: number; read: (settled: () => void) => void }>> = [];
  let isReading = false;
  const readNext = (): void => {
    const next = isReading || isDisposed ? undefined : waiting.shift();
    if (next !== undefined) {
      isReading = true;
      next.read(() => {
        isReading = false;
        readNext();
      });
    }
  };
  const preparePart = async (part: number): Promise<PartFeatures | undefined> => {
    if (isDisposed) {
      return undefined;
    }
    const running = preparing.get(part);
    if (running !== undefined) {
      return running;
    }
    const next = new Promise<PartFeatures | undefined>((resolve, reject) => {
      const abandon = (): void => {
        resolve(undefined);
      };
      stops.add(abandon);
      const read = (settled: () => void): void => {
        const stop = runInSlices(
          partSteps(table, part, reach),
          {
            done(features) {
              parts.set(part, features);
              stops.delete(abandon);
              resolve(features);
              settled();
            },
            failed(error) {
              // Asked again, it is read again.
              preparing.delete(part);
              stops.delete(abandon);
              reject(error instanceof Error ? error : new Error(String(error)));
              settled();
            },
          },
          clock,
        );
        stops.add(stop);
      };
      waiting.push({ part, read });
    });
    preparing.set(part, next);
    readNext();
    return next;
  };

  const faceError = (shape: BrepPartShape, face: number): number =>
    roundingError + (shape.isFitted(face) ? surfaceFit : 0);
  const pathError = (shape: BrepPartShape, { path }: PartEdge): number =>
    path === undefined
      ? roundingError + trimApproximation + (deflection?.linear ?? 0)
      : faceError(shape, path.face) + trimApproximation;

  const occurrences = new Map<THREE.Object3D, Occurrence>();

  const topologyId = (part: number, index: number, kind: 'face' | 'edge'): number =>
    header.ids.complete ? index : table.words(part, `${kind}Ids`)[index]!;

  /** The features of an instance: its part's, under its component's ids, which are the mesh view's. */
  const graphOf = ({ part, instance, exact }: Occurrence, features: PartFeatures): MeshFeatureGraph => {
    const owner = `topology:${componentIds.get(instance)!}`;
    const { shape } = features;
    const list: MeshFeature[] = [];
    const edgeIds = features.edges.map((_, index) => `${owner}:edge:${topologyId(part, index, 'edge')}:0`);
    const points: THREE.Vector3[] = [];
    for (const [index, edge] of features.edges.entries()) {
      const id = edgeIds[index]!;
      const long = edge.path?.length ?? polylineLength(edge.points);
      if (long === 0) {
        // The pole of a sphere or the apex of a cone: a point, for which a table has no polyline.
        continue;
      }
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
        length: long,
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
        centroid: toVector3(centroid),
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
  };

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
  const partScaleOf = ({ instance }: Occurrence): number =>
    Math.max(1, new THREE.Vector3().setFromMatrixColumn(matrixOf(instance), 0).length());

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
  const edgePieces = ({ shape }: PartFeatures, { path, points }: PartEdge): readonly ShapePiece[] =>
    path === undefined
      ? points.slice(1).map((to, index): ShapePiece => {
          const [start, run] = [toVector(points[index]!), subtract(toVector(to), toVector(points[index]!))];
          return {
            low: [0],
            high: [1],
            at: ([t]) => ({ point: add(start, run, t), partials: [run] }),
            holds: () => true,
            seeds: () => [[0], [0.5], [1]],
          };
        })
      : path.pieces.map(({ curve }) => shape.curve(path.face, curve)!);
  const bodyShape = (occurrence: Occurrence, { shape }: PartFeatures): MeasuredShape =>
    shapeOf(occurrence, 'body', () =>
      Array.from({ length: shape.faceCount }, (_, face) => shape.facePieces(face)).flat(),
    );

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
        error: pathError(features.shape, edge) * partScaleOf(occurrence),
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
    const { shape } = parts.get(occurrence.part)!;
    const exact = occurrence.exact.get(target.feature.id);
    const partScale = partScaleOf(occurrence);
    if (exact?.kind === 'edge') {
      return pathError(shape, exact.edge) * partScale;
    }
    if (exact?.kind === 'face') {
      return (faceError(shape, exact.index) + trimApproximation) * partScale;
    }
    return largestError * partScale;
  };

  const nearestOf = (first: MeasuredShape, second: MeasuredShape): NearestPoints | undefined =>
    finishSteps(nearestSteps(first, second));

  /** The place on an edge a length along it. */
  const pointAlong = (shape: BrepPartShape, { path, points }: PartEdge, place: number): Vector | undefined => {
    if (path === undefined) {
      return undefined;
    }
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
        if (shape.curveLength(path.face, curve, middle) < goal) {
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
    const middle = pointAlong(shape, edge, (edge.path?.length ?? 0) / 2);
    const isStraight =
      middle === undefined ||
      from.clone().lerp(to, 0.5).distanceTo(toVector3(middle)) <= pathError(shape, edge) + roundingError;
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
    const scale = uniformScaleOf(carrier.matrixWorld);
    if (scale === undefined) {
      return [];
    }
    const world = (reach_: number): THREE.Vector3 =>
      toVector3(add(center, toward, reach_)).applyMatrix4(carrier.matrixWorld);
    return [
      {
        operation: 'radius',
        value: radius * scale,
        error: error * scale,
        evidence: 'cad',
        witnesses: [world(0), world(radius)],
        label: `${name} radius`,
      },
      {
        operation: 'diameter',
        value: 2 * radius * scale,
        error: 2 * error * scale,
        evidence: 'cad',
        witnesses: [world(-radius), world(radius)],
        label: `${name} diameter`,
      },
    ];
  };

  const measureEdge = (target: MeasurementTarget, occurrence: Occurrence, edge: PartEdge): FeatureMeasurement[] => {
    const { shape } = parts.get(occurrence.part)!;
    const { sourceMesh, feature } = target;
    const scale = uniformScaleOf(sourceMesh.matrixWorld);
    if (scale === undefined) {
      return [];
    }
    const results: FeatureMeasurement[] = [];
    if (target.kind === 'edge' && feature.kind === 'edge') {
      // Each joint between two trims, and each end, may be off by the error.
      const joints = (edge.path?.pieces.length ?? edge.points.length) + 1;
      results.push({
        operation: 'length',
        value: feature.length * scale,
        error: pathError(shape, edge) * joints * scale,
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
          error: pathError(shape, edge),
          name: edge.isClosed ? 'Circle' : 'Arc',
        }),
      );
    }
    return results;
  };

  /** The point of an instance farthest along a direction, from the faces whose boxes reach that far. */
  const farthestOf = (occurrence: Occurrence, direction: Vector): Vector | undefined => {
    const { shape } = parts.get(occurrence.part)!;
    const matrix = matrixOf(occurrence.instance);
    const boxes = table.floats(occurrence.part, 'faceBoxes');
    const box = new THREE.Box3();
    const [middle, half, axis] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    const faces = Array.from({ length: shape.faceCount }, (_, face) => {
      box.setFromArray(boxes.subarray(face * 6, face * 6 + 6)).applyMatrix4(matrix);
      box.getCenter(middle);
      box.getSize(half);
      axis.fromArray(direction);
      const reachAlong =
        middle.dot(axis) + (half.x * Math.abs(axis.x) + half.y * Math.abs(axis.y) + half.z * Math.abs(axis.z)) / 2;
      return { face, reachAlong };
    }).toSorted((a, b) => b.reachAlong - a.reachAlong);
    let best: Vector | undefined;
    for (const { face, reachAlong } of faces) {
      if (best !== undefined && reachAlong <= dot(best, direction)) {
        break;
      }
      const placedFace = shapeOf(occurrence, `face:${face}`, () => shape.facePieces(face));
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

  const source: MeasurementSource = {
    graph: (carrier) => {
      const occurrence = occurrences.get(carrier);
      const features = occurrence && parts.get(occurrence.part);
      if (occurrence === undefined || features === undefined) {
        return undefined;
      }
      const known = graphs.get(carrier);
      if (known !== undefined) {
        return known;
      }
      const graph = graphOf(occurrence, features);
      graphs.set(carrier, graph);
      return graph;
    },
    async prepare(carrier) {
      const occurrence = occurrences.get(carrier);
      if (occurrence === undefined || isDisposed) {
        return undefined;
      }
      await preparePart(occurrence.part);
      // Another table can be on screen by now.
      return isShown() ? source.graph(carrier) : undefined;
    },
    prioritize(carrier) {
      const part = occurrences.get(carrier)?.part;
      const place = waiting.findIndex((entry) => entry.part === part);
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
      if (exact?.kind !== 'edge' || exact.edge.path === undefined) {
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
          return measureEdge(target, occurrence, exact.edge);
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
          const { part, exact } = occurrenceOf(sourceMesh);
          const { edge } = exact.get(feature.id) as Extract<Exact, { kind: 'edge' }>;
          return (2 * pathError(parts.get(part)!.shape, edge)) / Math.max(polylineLength(edge.points), 1e-9);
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
        if (Math.abs(normalA.dot(normalB)) > parallelAgreement) {
          const first = a.feature.centroid.clone().applyMatrix4(a.sourceMesh.matrixWorld);
          const second = b.feature.centroid.clone().applyMatrix4(b.sourceMesh.matrixWorld);
          const offset = second.clone().sub(first).dot(normalA);
          results.push({
            operation: 'plane-spacing',
            value: Math.abs(offset),
            // Planes a little out of parallel are spaced by where the second one's centroid is.
            error:
              (2 * roundingError + trimApproximation * (1 + 2 * Math.sin(between))) *
              Math.max(...[a, b].map(({ sourceMesh }) => partScaleOf(occurrenceOf(sourceMesh)))) *
              scale,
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
      const [featuresA, featuresB] = await Promise.all([preparePart(first.part), preparePart(second.part)]);
      if (featuresA === undefined || featuresB === undefined || !isShown()) {
        return undefined;
      }
      const steps = function* (): Generator<void, NearestPoints | undefined, void> {
        const shapeA = bodyShape(first, featuresA);
        yield;
        const shapeB = bodyShape(second, featuresB);
        yield;
        const nearest = yield* nearestSteps(shapeA, shapeB);
        // One solid inside the other touches it everywhere: its distance is none, as the CAD kernel's is.
        if (nearest !== undefined && nearest.distance > 0) {
          for (const [inner, outer] of [
            [shapeA, second],
            [shapeB, first],
          ] as const) {
            const { piece } = inner[0]!;
            const { point } = piece.at(piece.low);
            if (isInside(outer.instance, point)) {
              return { distance: 0, points: [point, point] };
            }
          }
        }
        return nearest;
      };
      const nearest = await new Promise<NearestPoints | undefined>((resolve, reject) => {
        const cancel = runInSlices(steps(), { done: resolve, failed: reject }, clock);
        const stop = (): void => {
          cancel();
          resolve(undefined);
        };
        stops.add(stop);
        signal?.addEventListener('abort', stop);
      });
      if (nearest === undefined || !isShown()) {
        return undefined;
      }
      const { matrix, scale } = worldOf(a);
      return {
        value: nearest.distance * scale,
        error: largestError * (partScaleOf(first) + partScaleOf(second)) * scale,
        witnesses: [
          toVector3(nearest.points[0]).applyMatrix4(matrix),
          toVector3(nearest.points[1]).applyMatrix4(matrix),
        ],
      };
    },
  };
  const graphs = new Map<THREE.Object3D, MeshFeatureGraph>();

  /** Casts a ray, and past each hit a test turns down, until one is accepted. */
  const cast = (
    { origin, direction, farthest }: Readonly<{ origin: Vector; direction: Vector; farthest: number }>,
    accept: (hit: RayHit, t: number) => boolean,
  ): Readonly<{ hit: RayHit; t: number }> | undefined => {
    let from = 0;
    for (let count = 0; count < maximumCasts; count++) {
      let hit: RayHit | undefined;
      try {
        hit = intersectRay(table, add(origin, direction, from), direction, { tMax: farthest - from });
      } catch (error) {
        // The ray runs along a freeform face: it crosses it at no one place.
        if (error instanceof RangeError) {
          return undefined;
        }
        throw error;
      }
      if (hit === undefined) {
        return undefined;
      }
      const t = from + hit.t;
      if (accept(hit, t)) {
        return { hit, t };
      }
      from = t + castStep;
    }
    return undefined;
  };

  /** Whether a closed part holds a point: a ray from it leaves the part once more than it enters. */
  const isInside = (instance: number, point: Vector): boolean => {
    if (!header.parts[header.instances[instance]!.part]!.closed) {
      return false;
    }
    let crossings = 0;
    cast({ origin: point, direction: [0.539142, 0.643217, 0.543718], farthest: Infinity }, (hit) => {
      crossings += hit.instance === instance ? 1 : 0;
      return false;
    });
    return crossings % 2 === 1;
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
      const isAccepted = ({ instance }: RayHit, t: number): boolean => {
        const carrier = carriers.get(instance);
        if (carrier?.visible !== true) {
          return false;
        }
        const point = worldAt(t);
        return point.distanceTo(raycaster.ray.origin) >= raycaster.near && (isKept === undefined || isKept(point));
      };
      // The ray in the table is as long as the one in the world, in the table's units.
      const found = cast(
        { origin, direction, farthest: Math.min(raycaster.far, farthest) / worldOf(any).scale },
        isAccepted,
      );
      if (found === undefined) {
        return undefined;
      }
      const point = worldAt(found.t);
      const apart = point.distanceTo(raycaster.ray.origin);
      return apart > raycaster.far
        ? undefined
        : { object: carriers.get(found.hit.instance)!, point, distance: apart, faceIndex: found.hit.face };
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
