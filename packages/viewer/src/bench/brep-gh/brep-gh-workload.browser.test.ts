/**
 * Hardware bench kit (W20): what a fixture asks of the analytic proxy programs, counted from its table and a camera on
 * the CPU, so a slow row can be read against a cause: many boxes over each pixel, or many trim curves in each box. And what
 * the shipped programs test of them with their trim index.
 */
// oxlint-disable no-bitwise -- Face flags are bit fields.

import { cameraOf } from '#bench/brep-gh/brep-gh-host.browser.test.js';
import type { BenchView } from '#bench/brep-gh/brep-gh-host.browser.test.js';
import type { DecodedFace, DecodedTable } from '#bench/brep-gh/brep-gh-table.browser.test.js';
import { loadBrepTable } from '#graphics/three/materials/brep-table-pack.js';
import { heldInBox, trimWalker } from '#graphics/three/materials/brep-table-trims.test-utils.js';
import {
  brepHostDrawWords,
  brepHostTransformWords,
  brepTorusSteps,
} from '#graphics/three/materials/brep-table-wgsl.js';

/** The counts of one fixture and view. */
export type FixtureWorkload = {
  /** Faces of each kind. */
  facesByKind: Record<string, number>;
  parts: number;
  /** Trim curves of each type, over every face. */
  trimCurves: { line: number; arc: number; bezier: number };
  /** Trim curves of the analytic faces: the mean and the largest of one face. */
  trimCurvesPerFace: { mean: number; max: number };
  /** Analytic faces' proxy-box fragments over the frame's pixels: how often each pixel runs the hit program. */
  proxyFragmentsPerPixel: number;
  /**
   * Trim curves in the loops of the boxes over a pixel, averaged over the frame: the most one trim test a fragment
   * reads. A fragment that misses its surface or its parameter box reads none; a second root reads them again.
   */
  trimCurvesPerPixel: number;
  /** The share of `trimCurvesPerPixel` that the ten costliest faces make. */
  topTenFacesShare: number;
};

type Point = readonly [number, number];

const turn = (a: Point, b: Point, c: Point): number => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

/**
 * The area of the convex hull of points in the plane.
 *
 * @param points - The points.
 * @returns The area.
 */
export const hullArea = (points: readonly Point[]): number => {
  const sorted = points.toSorted((a, b) => a[0] - b[0] || a[1] - b[1]);
  const chain = (ordered: readonly Point[]): Point[] => {
    const hull: Point[] = [];
    for (const point of ordered) {
      while (hull.length > 1 && turn(hull.at(-2)!, hull.at(-1)!, point) <= 0) {
        hull.pop();
      }
      hull.push(point);
    }
    return hull.slice(0, -1);
  };
  const hull = [...chain(sorted), ...chain(sorted.toReversed())];
  let doubled = 0;
  for (const [index, point] of hull.entries()) {
    const next = hull[(index + 1) % hull.length]!;
    doubled += point[0] * next[1] - next[0] * point[1];
  }
  return Math.abs(doubled) / 2;
};

/** A box's silhouette in pixels: its corners' hull. The bench's views hold the whole model, so nothing is clipped. */
const boxPixels = (box: readonly number[], view: BenchView, camera: ReturnType<typeof cameraOf>): number => {
  const corners = Array.from({ length: 8 }, (_, corner): Point => {
    const offset = [0, 1, 2].map((axis) => box[axis + (Math.floor(corner / 2 ** axis) % 2) * 3]! - camera.eye[axis]!);
    const along = (axis: readonly number[]): number =>
      offset[0]! * axis[0]! + offset[1]! * axis[1]! + offset[2]! * axis[2]!;
    const depth = along(camera.forward);
    return [
      (along(camera.right) / (depth * camera.tanX)) * 0.5 * view.width,
      (along(camera.up) / (depth * camera.tanY)) * 0.5 * view.height,
    ];
  });
  return hullArea(corners);
};

const freeform = new Set(['bezierSet', 'extrusion', 'revolution']);

const sumOf = (values: readonly number[]): number => {
  let sum = 0;
  for (const value of values) {
    sum += value;
  }
  return sum;
};

const curvesOf = (face: DecodedFace): number => sumOf(face.loops.map((loop) => loop.curves.length));

/**
 * Counts a fixture's work.
 *
 * @param table - The decoded table.
 * @param view - The view the frame rows draw.
 * @returns The counts.
 */
export const workloadOf = (table: DecodedTable, view: BenchView): FixtureWorkload => {
  const camera = cameraOf(view);
  const pixels = view.width * view.height;
  const facesByKind: Record<string, number> = {};
  const trimCurves = { line: 0, arc: 0, bezier: 0 };
  const perFace: number[] = [];
  const costs: number[] = [];
  let fragments = 0;
  for (const part of table.parts) {
    for (const [index, face] of part.faces.entries()) {
      const { kind } = face.surface;
      facesByKind[kind] = (facesByKind[kind] ?? 0) + 1;
      for (const curve of face.loops.flatMap((loop) => loop.curves)) {
        trimCurves[curve.type] += 1;
      }
      const box = part.faceBoxes?.[index];
      if (freeform.has(kind) || !box) {
        continue;
      }
      const curves = curvesOf(face);
      const area = boxPixels(box, view, camera);
      perFace.push(curves);
      fragments += area;
      costs.push(area * curves);
    }
  }
  const total = sumOf(costs);
  const topTen = costs.toSorted((a, b) => b - a).slice(0, 10);
  return {
    facesByKind,
    parts: table.parts.length,
    trimCurves,
    trimCurvesPerFace: {
      mean: perFace.length > 0 ? sumOf(perFace) / perFace.length : 0,
      max: Math.max(0, ...perFace),
    },
    proxyFragmentsPerPixel: fragments / pixels,
    trimCurvesPerPixel: total / pixels,
    topTenFacesShare: total > 0 ? sumOf(topTen) / total : 0,
  };
};

type Vector = readonly [number, number, number];

const dot = (a: Vector, b: Vector): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

const along = (origin: Vector, direction: Vector, t: number): Vector => [
  origin[0] + direction[0] * t,
  origin[1] + direction[1] * t,
  origin[2] + direction[2] * t,
];

/** `tb_wrap`: an angle a whole number of turns away, at or just past `low`. */
const wrapped = (value: number, low: number, high: number): number => {
  const turns = value - 2 * Math.PI * Math.floor((value - low) / (2 * Math.PI));
  return turns > high + 1e-5 && turns - 2 * Math.PI >= low - 1e-5 ? turns - 2 * Math.PI : turns;
};

/** An analytic surface in its own frame, as the shader reads it: its kind, radius and second parameter, and `(u, v)` box. */
type Surface = Readonly<{ kind: number; radius: number; second: number; box: readonly number[] }>;

/** `tb_uv`: the parameter of a point of the surface. */
const parameterOf = ({ kind, radius, second, box }: Surface, [x, y, z]: Vector): Point => {
  if (kind === 0) {
    return [x, y];
  }
  const u = wrapped(Math.atan2(y, x), box[0]!, box[1]!);
  switch (kind) {
    case 1: {
      return [u, z];
    }
    case 2: {
      return [u, z / Math.cos(second)];
    }
    case 3: {
      return [u, Math.asin(Math.min(1, Math.max(-1, z / radius)))];
    }
    default: {
      return [u, wrapped(Math.atan2(z, Math.hypot(x, y) - radius), box[2]!, box[3]!)];
    }
  }
};

/** Calls `trim` at each point `tb_hit_local` tests, nearest first, until one is inside the face. */
const walkHits = (
  surface: Surface,
  [origin, direction]: readonly [Vector, Vector],
  trim: (uv: Point) => boolean,
): void => {
  const { kind, radius, second } = surface;
  const isInside = (t: number): boolean => trim(parameterOf(surface, along(origin, direction, t)));
  if (kind === 0) {
    const t = -origin[2] / direction[2];
    if (t > 0 && Number.isFinite(t)) {
      isInside(t);
    }
    return;
  }
  const slope = kind === 2 ? Math.tan(second) : 0;
  const reach = kind === 4 ? radius + second : radius + slope * origin[2];
  const isRound = kind > 2;
  const a = isRound ? 1 : direction[0] ** 2 + direction[1] ** 2 - (slope * direction[2]) ** 2;
  const b = isRound
    ? dot(origin, direction)
    : origin[0] * direction[0] + origin[1] * direction[1] - slope * direction[2] * reach;
  const c = (isRound ? dot(origin, origin) : origin[0] ** 2 + origin[1] ** 2) - reach ** 2;
  const discriminant = b * b - a * c;
  if (discriminant < 0 || a === 0) {
    return;
  }
  const roots = [(-b - Math.sqrt(discriminant)) / a, (-b + Math.sqrt(discriminant)) / a].toSorted((x, y) => x - y);
  if (kind !== 4) {
    roots.some(
      (t) => t > 0 && radius + slope * along(origin, direction, t)[2] >= -1e-4 * Math.max(1, radius) && isInside(t),
    );
    return;
  }
  // `tb_hit_torus`: steps by the distance to the surface, and on past a point the trims reject.
  const near = 2e-5 * reach;
  let t = Math.max(roots[0]!, 0);
  for (let step = 0; step < brepTorusSteps && t <= roots[1]! + near; step += 1) {
    const [x, y, z] = along(origin, direction, t);
    const distance = Math.abs(Math.hypot(Math.hypot(x, y) - radius, z) - second);
    if (distance < near && isInside(t)) {
      return;
    }
    t += distance < near ? 16 * near : distance;
  }
};

/** Whether a ray meets a box, as its proxy's back faces cover the pixel. */
const isBoxHit = (box: ArrayLike<number>, origin: Vector, direction: Vector): boolean => {
  let near = 0;
  let far = Infinity;
  for (let axis = 0; axis < 3; axis += 1) {
    const low = (box[axis]! - 1e-3 - origin[axis]!) / direction[axis]!;
    const high = (box[axis + 3]! + 1e-3 - origin[axis]!) / direction[axis]!;
    near = Math.max(near, Math.min(low, high));
    far = Math.min(far, Math.max(low, high));
  }
  return near <= far;
};

/** The pixels a count samples: a grid over the whole screen, whatever the frame's size. */
const testedPixels = { width: 192, height: 108 } as const;

/**
 * The trim curves the shipped programs test a screen pixel in a view: the mean over the whole screen, background
 * included, with the table's trim index. It follows the shader over every analytic face whose box is over the pixel (the
 * programs write their depth, so none is hidden from the test). The grids of freeform faces are not in it.
 *
 * @param bytes - The face table.
 * @param view - The view; its size gives only the aspect.
 * @returns Curve tests a pixel.
 */
// oxlint-disable-next-line max-statements -- One face after another, from its words to its pixels.
export const curveTestsOf = (bytes: Uint8Array<ArrayBuffer>, view: BenchView): number => {
  const loaded = loadBrepTable(bytes);
  if (!loaded.ok) {
    throw new Error(`The presenter refuses the table: ${loaded.refusal.code}: ${loaded.refusal.message}`);
  }
  const { words, host, counts } = loaded.pack;
  const floats = new Float32Array(words.buffer, words.byteOffset, words.length);
  const hostFloats = new Float32Array(host.buffer, host.byteOffset, host.length);
  const trims = host[7] === 0 ? new Uint32Array() : host.subarray(host[7]);
  const walker = trimWalker({ words, trims, cos: Math.cos, sin: Math.sin, isReassociated: false });
  const { width, height } = testedPixels;
  const camera = cameraOf(view);
  const eye = camera.eye as unknown as Vector;
  const rays = Array.from({ length: width * height }, (_, pixel): Vector => {
    const x = (((pixel % width) + 0.5) / width) * 2 - 1;
    const y = 1 - ((Math.floor(pixel / width) + 0.5) / height) * 2;
    const axis = (at: number): number =>
      camera.forward[at]! + x * camera.tanX * camera.right[at]! + y * camera.tanY * camera.up[at]!;
    return [axis(0), axis(1), axis(2)];
  });
  const vectorAt = (block: Float32Array, at: number): Vector => [block[at]!, block[at + 1]!, block[at + 2]!];
  const count = { tested: 0 };
  // The draws come instance by instance: the last one's rays are kept.
  let last: { instance: number; eye: Vector; rays: Vector[] } | undefined;
  /** The eye and the rays in the part's space, by the instance's inverse transform: the second 12 of its words. */
  const eyeAndRaysOf = (instance: number): Readonly<{ eye: Vector; rays: Vector[] }> => {
    if (last?.instance === instance) {
      return last;
    }
    const inverse = host[3]! + instance * brepHostTransformWords + 12;
    const [ix, iy, iz, it] = [0, 3, 6, 9].map((offset) => vectorAt(hostFloats, inverse + offset)) as [
      Vector,
      Vector,
      Vector,
      Vector,
    ];
    const toPart = (v: Vector): Vector => along(along(along([0, 0, 0], ix, v[0]), iy, v[1]), iz, v[2]);
    last = { instance, eye: along(toPart(eye), it, 1), rays: rays.map((ray) => toPart(ray)) };
    return last;
  };
  for (let draw = 0; draw < counts.analyticDraws; draw += 1) {
    const [instance, part, face, globalFace] = host.subarray(host[2]! + draw * brepHostDrawWords);
    const directory = 16 + 16 * part!;
    const record = words[directory + 1]! + face! * 16;
    const at = words[directory + 4]! + words[record + 1]!;
    const surface: Surface = {
      kind: words[record]!,
      radius: floats[at + 12]!,
      second: floats[at + 13]!,
      box: [...floats.subarray(record + 7, record + 11)],
    };
    const isUntrimmed = (words[record + 4]! & 8) !== 0;
    const trim = (uv: Point): boolean => {
      const held = heldInBox(words, part!, face!, [Math.fround(uv[0]), Math.fround(uv[1])]);
      if (!held || isUntrimmed) {
        return held !== undefined;
      }
      const answer = walker.indexed(part!, face!, globalFace!, held);
      count.tested += answer.tested;
      return answer.inside;
    };
    const inPart = eyeAndRaysOf(instance!);
    const [centre, ax, ay, az] = [0, 3, 6, 9].map((offset) => vectorAt(floats, at + offset)) as [
      Vector,
      Vector,
      Vector,
      Vector,
    ];
    const toFrame = (v: Vector): Vector => [dot(v, ax), dot(v, ay), dot(v, az)];
    const origin = toFrame(along(inPart.eye, centre, -1));
    const box = floats.subarray(words[directory + 2]! + face! * 6);
    for (const ray of inPart.rays) {
      if (isBoxHit(box, inPart.eye, ray)) {
        const local = toFrame(ray);
        walkHits(surface, [origin, along([0, 0, 0], local, 1 / Math.sqrt(dot(local, local)))], trim);
      }
    }
  }
  return count.tested / rays.length;
};
