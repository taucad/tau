/**
 * Hardware bench kit (W20): the host-side arithmetic of two measurements, in 64-bit floats.
 *
 * - A2 (in H7): the CPU intersection of a pixel's ray with the face the GPU's id names, found from the ray's origin
 *   alone (S3's method): every root of the surface along the ray (closed form for planes and quadrics, Lipschitz
 *   marching for tori, subdivision then Newton for Bézier patches), nearest first, the first one inside the face's
 *   parameter box and trim loops. Nothing is seeded from the GPU's distance, so a back-side root or an out-of-trim hit
 *   on the named face reads as a depth error, and a pixel with no CPU hit on its face reads as a miss.
 * - H6: X4's word program (`tau.parametric/0`): evaluate every register for new slot values, check the guards, and
 *   return the output words, as the program lane does on each drag step (D16: CPU, 64-bit).
 */

import {
  closedCurves,
  facePatches,
  netBox,
  splitNet,
  untrimmedFlag,
} from '#bench/brep-gh/brep-gh-table.browser.test.js';
import type { DecodedFace, Patch, TrimCurve, Vector3 } from '#bench/brep-gh/brep-gh-table.browser.test.js';

const dot = (a: readonly number[], b: readonly number[]): number => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;

const twoPi = 2 * Math.PI;

/** `a` wrapped into [low, low + 2 pi), as the WGSL's `wrapP`. */
const wrapAngle = (a: number, low: number): number => {
  const r = a - low;
  return low + r - twoPi * Math.floor(r / twoPi);
};

/** A ray in part space (the fixtures carry identity part transforms): origin and unit direction. */
export type CpuRay = {
  readonly eye: readonly number[];
  readonly direction: readonly number[];
};

/** What the CPU found on the named face: the nearest trimmed hit, no hit, or a surface kind the bench cannot draw. */
export type CpuFaceHit =
  | { readonly kind: 'hit'; readonly distance: number; readonly freeform: boolean }
  | { readonly kind: 'miss'; readonly freeform: boolean }
  | { readonly kind: 'unsupported' };

// ------------------------------------------------------------------------------------------------------- trim test

const binomial = (n: number, k: number): number => {
  let value = 1;
  for (let index = 1; index <= k; index += 1) {
    value = (value * (n - k + index)) / index;
  }
  return value;
};

const crossingsOfCurve = (curve: TrimCurve, u: number, v: number): number => {
  if (curve.type === 'line') {
    const [a, b] = [curve.a, curve.b];
    if (a[1] > v !== b[1] > v) {
      const x = a[0] + ((v - a[1]) * (b[0] - a[0])) / (b[1] - a[1]);
      return x > u ? 1 : 0;
    }
    return 0;
  }
  if (curve.type === 'arc') {
    const dv = v - curve.centre[1];
    if (Math.abs(dv) >= curve.radius) {
      return 0;
    }
    const dx = Math.sqrt(curve.radius * curve.radius - dv * dv);
    let count = 0;
    for (const sx of [dx, -dx]) {
      if (curve.centre[0] + sx <= u) {
        continue;
      }
      const angle = Math.atan2(dv, sx);
      const relative = curve.sweep >= 0 ? wrapAngle(angle - curve.start, 0) : wrapAngle(curve.start - angle, 0);
      count += relative < Math.abs(curve.sweep) ? 1 : 0;
    }
    return count;
  }
  // A rational Bézier trim curve as a fine polyline: the samples A2 reads lie inside faces, away from their trims.
  const samples = 128;
  const point = (t: number): [number, number] => {
    let pu = 0;
    let pv = 0;
    let pw = 0;
    for (let index = 0; index <= curve.degree; index += 1) {
      const coefficient = binomial(curve.degree, index) * (1 - t) ** (curve.degree - index) * t ** index;
      pu += coefficient * curve.controlPoints[index * 3]!;
      pv += coefficient * curve.controlPoints[index * 3 + 1]!;
      pw += coefficient * curve.controlPoints[index * 3 + 2]!;
    }
    return [pu / pw, pv / pw];
  };
  let count = 0;
  let previous = point(0);
  for (let sample = 1; sample <= samples; sample += 1) {
    const next = point(sample / samples);
    count += crossingsOfCurve({ type: 'line', a: previous, b: next }, u, v);
    previous = next;
  }
  return count;
};

/** Even-odd over the face's closed trim curves, as the presenter tests them; a face with no curves is untrimmed. */
const insideLoops = (curves: readonly TrimCurve[], u: number, v: number): boolean => {
  if (curves.length === 0) {
    return true;
  }
  let crossings = 0;
  for (const curve of curves) {
    crossings += crossingsOfCurve(curve, u, v);
  }
  return crossings % 2 === 1;
};

const trimCurvesOf = (face: DecodedFace): TrimCurve[] => {
  const scale = Math.max(...face.box.map((value) => Math.abs(value)));
  return face.loops.flatMap((loop) => closedCurves(loop.curves, scale));
};

/** Analytic faces: the parameter box first (S2 and S3 semantics), then the loops. */
const insideAnalyticTrim = (face: DecodedFace, curves: readonly TrimCurve[], [u, v]: [number, number]): boolean => {
  const [u0, u1, v0, v1] = face.box;
  const slackU = 1e-5 * Math.max(1, Math.abs(u1 - u0));
  const slackV = 1e-5 * Math.max(1, Math.abs(v1 - v0));
  if (u < u0 - slackU || u > u1 + slackU || v < v0 - slackV || v > v1 + slackV) {
    return false;
  }
  return insideLoops(curves, u, v);
};

// --------------------------------------------------------------------------------------------------- analytic faces

type Local = { readonly origin: readonly number[]; readonly direction: Vector3 };

const toLocal = (face: DecodedFace, ray: CpuRay): Local => {
  const { origin, x, y, z } = face.surface.frame;
  const offset = [0, 1, 2].map((axis) => ray.eye[axis]! - origin[axis]!);
  return {
    origin: [dot(offset, x), dot(offset, y), dot(offset, z)],
    direction: [dot(ray.direction, x), dot(ray.direction, y), dot(ray.direction, z)],
  };
};

const pointAt = (local: Local, t: number): Vector3 => [
  local.origin[0]! + local.direction[0] * t,
  local.origin[1]! + local.direction[1] * t,
  local.origin[2]! + local.direction[2] * t,
];

/** Real roots of a t^2 + b t + c, ascending. */
const quadraticRoots = (a: number, b: number, c: number): number[] => {
  if (Math.abs(a) < 1e-300) {
    return Math.abs(b) < 1e-300 ? [] : [-c / b];
  }
  const discriminant = b * b - 4 * a * c;
  if (discriminant < 0) {
    return [];
  }
  const q = -0.5 * (b + Math.sign(b || 1) * Math.sqrt(discriminant));
  const roots = [q / a, q === 0 ? q / a : c / q];
  return roots.toSorted((first, second) => first - second);
};

/** The face's surface parameters at a local point (the table's parameterization, as the presenter computes it). */
const parametersOf = (face: DecodedFace, local: Vector3): [number, number] => {
  const { surface } = face;
  const u = wrapAngle(Math.atan2(local[1], local[0]), face.box[0]);
  switch (surface.kind) {
    case 'plane': {
      return [local[0], local[1]];
    }
    case 'cylinder': {
      return [u, local[2]];
    }
    case 'cone': {
      return [
        u,
        (Math.hypot(local[0], local[1]) - surface.radius) * Math.sin(surface.semiAngle) +
          local[2] * Math.cos(surface.semiAngle),
      ];
    }
    case 'sphere': {
      return [u, Math.asin(Math.min(1, Math.max(-1, local[2] / Math.hypot(local[0], local[1], local[2]))))];
    }
    default: {
      const major = surface.kind === 'torus' ? surface.major : 0;
      return [u, wrapAngle(Math.atan2(local[2], Math.hypot(local[0], local[1]) - major), face.box[2])];
    }
  }
};

/** Lipschitz-1 signed distance to a torus, for marching from the ray's origin. */
const torusDistance = (major: number, minor: number, point: Vector3): number =>
  Math.hypot(Math.hypot(point[0], point[1]) - major, point[2]) - minor;

/** Every root of the torus along the ray inside [start, end]: marching by the distance bound, then bisection. */
const torusRoots = (
  { major, minor }: { major: number; minor: number },
  local: Local,
  [start, end]: [number, number],
): number[] => {
  const roots: number[] = [];
  const minimumStep = 1e-4 * Math.max(1, minor);
  const at = (t: number): number => torusDistance(major, minor, pointAt(local, t));
  let t = start;
  let value = at(t);
  for (let iteration = 0; iteration < 100_000 && t < end; iteration += 1) {
    const next = Math.min(end, t + Math.max(Math.abs(value) * 0.95, minimumStep));
    const nextValue = at(next);
    if (value === 0) {
      roots.push(t);
    } else if (Math.sign(nextValue) !== Math.sign(value)) {
      let low = t;
      let high = next;
      for (let step = 0; step < 80; step += 1) {
        const middle = (low + high) / 2;
        if (Math.sign(at(middle)) === Math.sign(value)) {
          low = middle;
        } else {
          high = middle;
        }
      }
      roots.push((low + high) / 2);
    }
    if (next >= end) {
      break;
    }
    t = next;
    value = nextValue;
  }
  return roots;
};

/** The ray's parameter range inside an axis-aligned box, or undefined when it misses. */
const boxRange = (box: readonly number[], ray: CpuRay, pad: number): [number, number] | undefined => {
  let low = -Infinity;
  let high = Infinity;
  for (let axis = 0; axis < 3; axis += 1) {
    const origin = ray.eye[axis]!;
    const direction = ray.direction[axis]!;
    const min = box[axis]! - pad;
    const max = box[axis + 3]! + pad;
    if (Math.abs(direction) < 1e-300) {
      if (origin < min || origin > max) {
        return undefined;
      }
      continue;
    }
    const first = (min - origin) / direction;
    const second = (max - origin) / direction;
    low = Math.max(low, Math.min(first, second));
    high = Math.min(high, Math.max(first, second));
  }
  return high >= Math.max(low, 0) ? [Math.max(low, 0), high] : undefined;
};

const analyticRoots = (face: DecodedFace, local: Local): number[] => {
  const { surface } = face;
  const [o, d] = [local.origin, local.direction];
  switch (surface.kind) {
    case 'plane': {
      return Math.abs(d[2]) < 1e-300 ? [] : [-o[2]! / d[2]];
    }
    case 'cylinder': {
      return quadraticRoots(
        d[0] * d[0] + d[1] * d[1],
        2 * (o[0]! * d[0] + o[1]! * d[1]),
        o[0]! * o[0]! + o[1]! * o[1]! - surface.radius * surface.radius,
      );
    }
    case 'cone': {
      const k = Math.tan(surface.semiAngle);
      const radiusAt0 = surface.radius + k * o[2]!;
      return quadraticRoots(
        d[0] * d[0] + d[1] * d[1] - k * k * d[2] * d[2],
        2 * (o[0]! * d[0] + o[1]! * d[1] - k * d[2] * radiusAt0),
        o[0]! * o[0]! + o[1]! * o[1]! - radiusAt0 * radiusAt0,
      ).filter((t) => surface.radius + k * pointAt(local, t)[2] >= 0);
    }
    case 'sphere': {
      return quadraticRoots(1, 2 * dot(o, d), dot(o, o) - surface.radius * surface.radius);
    }
    case 'torus': {
      // The torus lies inside the sphere of radius major + minor about its centre: march across it.
      const [enter, exit] = quadraticRoots(1, 2 * dot(o, d), dot(o, o) - (surface.major + surface.minor) ** 2);
      return enter === undefined || exit === undefined ? [] : torusRoots(surface, local, [Math.max(enter, 0), exit]);
    }
    default: {
      return [];
    }
  }
};

const analyticHit = (face: DecodedFace, ray: CpuRay): CpuFaceHit => {
  const local = toLocal(face, ray);
  const { surface } = face;
  const curves = trimCurvesOf(face);
  for (const t of analyticRoots(face, local)) {
    if (t <= 1e-4) {
      continue;
    }
    const point = pointAt(local, t);
    if (insideAnalyticTrim(face, curves, parametersOf(face, point))) {
      return { kind: 'hit', distance: t, freeform: false };
    }
    // A spindle torus (minor above major) can carry the point at u + pi with major + minor cos v below zero.
    if (surface.kind === 'torus' && surface.minor > surface.major) {
      const u2 = wrapAngle(Math.atan2(point[1], point[0]) + Math.PI, face.box[0]);
      const v2 = wrapAngle(Math.atan2(point[2], -Math.hypot(point[0], point[1]) - surface.major), face.box[2]);
      if (insideAnalyticTrim(face, curves, [u2, v2])) {
        return { kind: 'hit', distance: t, freeform: false };
      }
    }
  }
  return { kind: 'miss', freeform: false };
};

// --------------------------------------------------------------------------------------------------- Bézier patches

const basis = (degree: number, t: number): { value: number[]; derivative: number[] } => {
  const value = Array.from(
    { length: degree + 1 },
    (_, index) => binomial(degree, index) * (1 - t) ** (degree - index) * t ** index,
  );
  const lower =
    degree === 0
      ? []
      : Array.from(
          { length: degree },
          (_, index) => binomial(degree - 1, index) * (1 - t) ** (degree - 1 - index) * t ** index,
        );
  const derivative = Array.from(
    { length: degree + 1 },
    (_, index) => degree * ((index >= 1 ? lower[index - 1]! : 0) - (index < degree ? lower[index]! : 0)),
  );
  return { value, derivative };
};

type SurfacePoint = { point: Vector3; du: Vector3; dv: Vector3 };

/** A rational patch and its first derivatives at (u, v) in [0, 1]^2, in 64-bit floats. */
const evaluatePatch = (patch: Patch, u: number, v: number): SurfacePoint => {
  const bu = basis(patch.degreeU, u);
  const bv = basis(patch.degreeV, v);
  const h = [0, 0, 0, 0];
  const hu = [0, 0, 0, 0];
  const hv = [0, 0, 0, 0];
  const countU = patch.degreeU + 1;
  for (let j = 0; j <= patch.degreeV; j += 1) {
    for (let i = 0; i < countU; i += 1) {
      const offset = (j * countU + i) * 4;
      for (let component = 0; component < 4; component += 1) {
        const c = patch.controlPoints[offset + component]!;
        h[component]! += bu.value[i]! * bv.value[j]! * c;
        hu[component]! += bu.derivative[i]! * bv.value[j]! * c;
        hv[component]! += bu.value[i]! * bv.derivative[j]! * c;
      }
    }
  }
  const w = h[3]!;
  const point: Vector3 = [h[0]! / w, h[1]! / w, h[2]! / w];
  const derivative = (d: number[]): Vector3 => [
    (d[0]! - point[0] * d[3]!) / w,
    (d[1]! - point[1] * d[3]!) / w,
    (d[2]! - point[2] * d[3]!) / w,
  ];
  return { point, du: derivative(hu), dv: derivative(hv) };
};

/** Every root of the ray with one patch: subdivision of the net against the ray, then Newton in (u, v). */
const patchRoots = (patch: Patch, ray: CpuRay): Array<{ t: number; u: number; v: number }> => {
  const d = ray.direction;
  const n1: Vector3 =
    Math.abs(d[0]!) > Math.abs(d[1]!) && Math.abs(d[0]!) > Math.abs(d[2]!) ? [d[1]!, -d[0]!, 0] : [0, d[2]!, -d[1]!];
  const length1 = Math.hypot(...n1);
  const p1: Vector3 = [n1[0] / length1, n1[1] / length1, n1[2] / length1];
  const p2: Vector3 = [d[1]! * p1[2] - d[2]! * p1[1], d[2]! * p1[0] - d[0]! * p1[2], d[0]! * p1[1] - d[1]! * p1[0]];
  const whole = netBox(patch.controlPoints);
  const size = Math.hypot(whole.max[0] - whole.min[0], whole.max[1] - whole.min[1], whole.max[2] - whole.min[2]);
  const tolerance = 1e-9 * Math.max(1, size);
  const roots: Array<{ t: number; u: number; v: number }> = [];
  const newton = ({ u0, u1, v0, v1 }: { u0: number; u1: number; v0: number; v1: number }): void => {
    let u = (u0 + u1) / 2;
    let v = (v0 + v1) / 2;
    for (let iteration = 0; iteration < 30; iteration += 1) {
      const surface = evaluatePatch(patch, u, v);
      const r = [0, 1, 2].map((axis) => surface.point[axis]! - ray.eye[axis]!);
      const f1 = dot(p1, r);
      const f2 = dot(p2, r);
      if (Math.max(Math.abs(f1), Math.abs(f2)) < tolerance) {
        const slackU = 1e-3 * (u1 - u0) + 1e-9;
        const slackV = 1e-3 * (v1 - v0) + 1e-9;
        if (u >= u0 - slackU && u <= u1 + slackU && v >= v0 - slackV && v <= v1 + slackV) {
          roots.push({ t: dot(r, d), u: Math.min(1, Math.max(0, u)), v: Math.min(1, Math.max(0, v)) });
        }
        return;
      }
      const a = dot(p1, surface.du);
      const b = dot(p1, surface.dv);
      const c = dot(p2, surface.du);
      const d22 = dot(p2, surface.dv);
      const determinant = a * d22 - b * c;
      if (Math.abs(determinant) < 1e-300) {
        return;
      }
      u -= (d22 * f1 - b * f2) / determinant;
      v -= (-c * f1 + a * f2) / determinant;
      if (!Number.isFinite(u) || !Number.isFinite(v)) {
        return;
      }
    }
  };
  type Visit = { net: Float64Array; u0: number; u1: number; v0: number; v1: number; depth: number };
  const stack: Visit[] = [{ net: patch.controlPoints, u0: 0, u1: 1, v0: 0, v1: 1, depth: 0 }];
  while (stack.length > 0) {
    const { net, u0, u1, v0, v1, depth } = stack.pop()!;
    const box = netBox(net);
    const diagonal = Math.hypot(box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]);
    if (!boxRange([...box.min, ...box.max], ray, 1e-6 * Math.max(1, size))) {
      continue;
    }
    if (depth >= 18 || diagonal <= 1e-3 * Math.max(1, size)) {
      newton({ u0, u1, v0, v1 });
      continue;
    }
    const [low, high] = splitNet(patch, net, 0);
    const [lowLow, lowHigh] = splitNet(patch, low, 1);
    const [highLow, highHigh] = splitNet(patch, high, 1);
    const um = (u0 + u1) / 2;
    const vm = (v0 + v1) / 2;
    stack.push(
      { net: lowLow, u0, u1: um, v0, v1: vm, depth: depth + 1 },
      { net: highLow, u0: um, u1, v0, v1: vm, depth: depth + 1 },
      { net: lowHigh, u0, u1: um, v0: vm, v1, depth: depth + 1 },
      { net: highHigh, u0: um, u1, v0: vm, v1, depth: depth + 1 },
    );
  }
  return roots;
};

const freeformHit = (face: DecodedFace, ray: CpuRay): CpuFaceHit => {
  // oxlint-disable-next-line no-bitwise -- Face flags are bit fields shared with the WGSL.
  const curves = (face.flags & untrimmedFlag) === 0 ? trimCurvesOf(face) : [];
  const candidates = facePatches(face, 0, 0).flatMap((patch) =>
    patchRoots(patch, ray).map((root) => ({ ...root, domain: patch.domain })),
  );
  for (const { t, u, v, domain } of candidates.toSorted((a, b) => a.t - b.t)) {
    if (t <= 1e-4) {
      continue;
    }
    const fu = domain[0]! + (domain[1]! - domain[0]!) * u;
    const fv = domain[2]! + (domain[3]! - domain[2]!) * v;
    if (insideLoops(curves, fu, fv)) {
      return { kind: 'hit', distance: t, freeform: true };
    }
  }
  return { kind: 'miss', freeform: true };
};

/**
 * The CPU intersection of a ray with one face, from the ray's origin: the nearest root on the face's surface that lies
 * inside its parameter box and trim loops, in 64-bit floats. Nothing is seeded from the GPU.
 *
 * @param face - The face record the GPU id names.
 * @param ray - Origin (part space; the fixtures carry identity part transforms) and unit direction.
 * @returns The nearest trimmed hit, a miss, or `unsupported` for a surface kind the presenter does not draw.
 */
export const cpuFaceHit = (face: DecodedFace, ray: CpuRay): CpuFaceHit => {
  switch (face.surface.kind) {
    case 'plane':
    case 'cylinder':
    case 'cone':
    case 'sphere':
    case 'torus': {
      return analyticHit(face, ray);
    }
    case 'bezierSet':
    case 'extrusion': {
      return freeformHit(face, ray);
    }
    default: {
      return { kind: 'unsupported' };
    }
  }
};

/** One register instruction of X4's word program. */
export type ProgramInstruction = { op: string; a: number[] };

/** The parts of X4's parametric artifact the bench reads. */
export type ParametricArtifact = {
  format: string;
  layout: { packing: string; words: number; floatWords: number };
  topology: { signature: string; faces: number; curves: number };
  slots: Array<{ name: string; base: number; level: string }>;
  program: { ins: ProgramInstruction[]; constants: number[] };
  outputs: Array<{ reg: number; word: number; angle?: boolean }>;
  guards: Array<{ reg: number; name: string }>;
};

/** The result of one program step. */
export type ProgramStep = {
  words: Float64Array;
  guardsHold: boolean;
  failedGuards: number;
};

const binaryOps: Record<string, (a: number, b: number) => number> = {
  add: (a, b) => a + b,
  sub: (a, b) => a - b,
  mul: (a, b) => a * b,
  div: (a, b) => a / b,
  atan2: (a, b) => Math.atan2(a, b),
  min: (a, b) => Math.min(a, b),
  max: (a, b) => Math.max(a, b),
};

const unaryOps: Record<string, (a: number) => number> = {
  neg: (a) => -a,
  sqrt: (a) => Math.sqrt(a),
  sin: (a) => Math.sin(a),
  cos: (a) => Math.cos(a),
  abs: (a) => Math.abs(a),
  floor: (a) => Math.floor(a),
};

/**
 * Evaluate the word program for slot values: every register in 64-bit floats, every guard (`> 0`), and the output
 * words in output order.
 *
 * @param artifact - The parametric artifact.
 * @param slots - One value a slot, in slot order.
 * @param registers - Scratch registers, at least one an instruction.
 * @returns The output words and the guard verdict.
 */
export const evaluateProgram = (
  artifact: ParametricArtifact,
  slots: readonly number[],
  registers: Float64Array,
): ProgramStep => {
  const { ins, constants } = artifact.program;
  for (const [index, instruction] of ins.entries()) {
    const [first = 0, second = 0, third = 0] = instruction.a;
    const binary = binaryOps[instruction.op];
    const unary = unaryOps[instruction.op];
    if (binary) {
      registers[index] = binary(registers[first]!, registers[second]!);
      continue;
    }
    if (unary) {
      registers[index] = unary(registers[first]!);
      continue;
    }
    switch (instruction.op) {
      case 'const': {
        registers[index] = constants[first]!;
        break;
      }
      case 'slot': {
        registers[index] = slots[first]!;
        break;
      }
      case 'sel': {
        registers[index] = registers[first]! > 0 ? registers[second]! : registers[third]!;
        break;
      }
      default: {
        throw new Error(`Unknown program operation ${instruction.op}`);
      }
    }
  }
  let failedGuards = 0;
  for (const guard of artifact.guards) {
    if (!(registers[guard.reg]! > 0)) {
      failedGuards += 1;
    }
  }
  const words = new Float64Array(artifact.outputs.length);
  for (const [index, output] of artifact.outputs.entries()) {
    words[index] = registers[output.reg]!;
  }
  return { words, guardsHold: failedGuards === 0, failedGuards };
};

const wordsAgree = (program: number, loaded: number, angle: boolean): boolean => {
  const tolerance = 1e-3 * Math.max(1, Math.abs(loaded));
  const difference = Math.abs(program - loaded);
  if (!angle) {
    return difference <= tolerance;
  }
  return Math.abs(difference - Math.round(difference / (2 * Math.PI)) * 2 * Math.PI) <= tolerance;
};

/** An artifact output pointed at the loaded block: the word it writes and the sign it writes with. */
export type BlockOutput = ParametricArtifact['outputs'][number] & {
  sign: 1 | -1;
};

/**
 * Face words (of 32) a right-handed re-frame changes: `z` negates; on kinds 1 to 4 `v0` and `v1` also exchange and
 * negate (a plane keeps its `u` and `v`).
 */
const mirroredFaceWord = (local: number, kind: number): { local: number; sign: 1 | -1 } => {
  if ((local === 10 || local === 11) && kind !== 0) {
    return { local: 21 - local, sign: -1 };
  }
  // The frame's z axis (21 to 23) and a cone's semi-angle (25).
  if ((local >= 21 && local <= 23) || (local === 25 && kind === 2)) {
    return { local, sign: -1 };
  }
  return { local, sign: 1 };
};

/** Segment words (of 20) a reflection in `v` changes, by segment type: the box's `v` exchanges, `v` values negate. */
const mirroredSegmentWord = (local: number, type: number): { local: number; sign: 1 | -1 } => {
  if (local === 6 || local === 7) {
    return { local: 13 - local, sign: -1 };
  }
  const negated = type === 0 ? [9, 11] : type === 1 ? [9, 11, 12] : [9, 12, 15, 18];
  return { local, sign: negated.includes(local) ? -1 : 1 };
};

/** A word that keeps its place and sign. */
const unmirrored = (local: number): { local: number; sign: 1 | -1 } => ({ local, sign: 1 });

/**
 * Point an artifact's outputs at the loaded block's words. X4 wrote its artifacts against S6's word block, built
 * from version 0 tables of S6's extractor. The bench's tables are version 1 from the fork's native extractor, which
 * differ in two ways the program cannot know: the extractor can start a face's loop at another edge, so segments
 * move inside their face; and the version 1 writer makes a left-handed kernel frame right-handed (contract § 6), which
 * reflects that face's `v` (its box, its frame's `z`, a cone's angle and its trims' `v`). Each face is matched first
 * as it is and then reflected; its segments are matched, inside the face, to loaded segments whose words equal the
 * program's at the base point, by a complete one-to-one assignment.
 *
 * @param artifact - The X4 artifact.
 * @param words - The loaded word block.
 * @param baseValues - The program's outputs at the base point, in output order.
 * @returns The outputs with their target word and sign, how many segments moved and how many faces were reflected,
 *   or undefined when some face has no assignment.
 */
// oxlint-disable-next-line max-lines-per-function -- One assignment a face, as it is and reflected.
export const relocateOutputs = (
  artifact: ParametricArtifact,
  words: Uint32Array,
  baseValues: Float64Array,
): { outputs: BlockOutput[]; movedSegments: number; reflectedFaces: number } | undefined => {
  const floats = new Float32Array(words.buffer, words.byteOffset, words.length);
  const [, faceCount = 0, faceOffset = 0, segmentOffset = 0] = words;
  const segmentEnd = segmentOffset + (words[10] ?? 0) * 20;
  const faceEnd = faceOffset + faceCount * 32;
  // Output index lists by artifact segment and by face.
  const bySegment = new Map<number, number[]>();
  const byFace = new Map<number, number[]>();
  for (const [index, output] of artifact.outputs.entries()) {
    if (output.word >= segmentOffset && output.word < segmentEnd) {
      const segment = Math.floor((output.word - segmentOffset) / 20);
      bySegment.set(segment, [...(bySegment.get(segment) ?? []), index]);
    } else if (output.word >= faceOffset && output.word < faceEnd) {
      const face = Math.floor((output.word - faceOffset) / 32);
      byFace.set(face, [...(byFace.get(face) ?? []), index]);
    }
  }
  const outputs: BlockOutput[] = artifact.outputs.map((output) => ({ ...output, sign: 1 }));
  const agrees = (index: number, word: number, sign: 1 | -1): boolean =>
    wordsAgree(sign * baseValues[index]!, floats[word]!, artifact.outputs[index]!.angle === true);
  /** The face record holding a loaded segment. */
  const faceOf = (segment: number): number => {
    for (let face = 0; face < faceCount; face += 1) {
      const record = faceOffset + face * 32;
      const first = (words[record + 1]! - segmentOffset) / 20;
      if (segment >= first && segment < first + words[record + 2]!) {
        return record;
      }
    }
    return faceOffset;
  };
  const segmentTarget = (index: number, segment: number, mirrored: boolean): { word: number; sign: 1 | -1 } => {
    const local = (artifact.outputs[index]!.word - segmentOffset) % 20;
    const base = segmentOffset + segment * 20;
    // A re-framed plane keeps its trims; kinds 1 to 4 reflect theirs in v.
    const mapped =
      mirrored && words[faceOf(segment)]! !== 0 ? mirroredSegmentWord(local, words[base]!) : unmirrored(local);
    return { word: base + mapped.local, sign: mapped.sign };
  };
  let movedSegments = 0;
  let reflectedFaces = 0;
  const handled = new Set<number>();
  for (let face = 0; face < faceCount; face += 1) {
    const record = faceOffset + face * 32;
    const first = (words[record + 1]! - segmentOffset) / 20;
    const count = words[record + 2]!;
    const segments = Array.from({ length: count }, (_, offset) => first + offset).filter((segment) =>
      bySegment.has(segment),
    );
    const faceOutputs = byFace.get(face) ?? [];
    if (segments.length === 0 && faceOutputs.length === 0) {
      continue;
    }
    let assigned: Map<number, number> | undefined;
    let mirrored = false;
    for (const mirror of [false, true]) {
      const faceAgrees = faceOutputs.every((index) => {
        const local = artifact.outputs[index]!.word - record;
        if (local >= 26) {
          // The part-space box: the program pads it, so it is compared by containment (layoutAgreement).
          return true;
        }
        const mapped = mirror ? mirroredFaceWord(local, words[record]!) : unmirrored(local);
        return agrees(index, record + mapped.local, mapped.sign);
      });
      if (!faceAgrees) {
        continue;
      }
      // Candidates nearest first; augmenting paths give a complete assignment whenever one exists.
      const candidates = new Map(
        segments.map((segment) => [
          segment,
          Array.from({ length: count }, (_, offset) => first + offset)
            .filter((candidate) =>
              bySegment.get(segment)!.every((index) => {
                const target = segmentTarget(index, candidate, mirror);
                return agrees(index, target.word, target.sign);
              }),
            )
            .toSorted((a, b) => Math.abs(a - segment) - Math.abs(b - segment)),
        ]),
      );
      const owner = new Map<number, number>();
      const place = (segment: number, seen: Set<number>): boolean => {
        for (const candidate of candidates.get(segment)!) {
          if (seen.has(candidate)) {
            continue;
          }
          seen.add(candidate);
          const holder = owner.get(candidate);
          if (holder === undefined || place(holder, seen)) {
            owner.set(candidate, segment);
            return true;
          }
        }
        return false;
      };
      if (segments.every((segment) => place(segment, new Set()))) {
        assigned = new Map([...owner.entries()].map(([candidate, segment]) => [segment, candidate]));
        mirrored = mirror;
        break;
      }
    }
    if (!assigned) {
      return undefined;
    }
    reflectedFaces += mirrored ? 1 : 0;
    for (const index of faceOutputs) {
      const local = artifact.outputs[index]!.word - record;
      const mapped = mirrored ? mirroredFaceWord(local, words[record]!) : unmirrored(local);
      outputs[index] = { ...outputs[index]!, word: record + mapped.local, sign: mapped.sign };
    }
    for (const [segment, candidate] of assigned) {
      handled.add(segment);
      movedSegments += segment === candidate ? 0 : 1;
      for (const index of bySegment.get(segment)!) {
        const target = segmentTarget(index, candidate, mirrored);
        outputs[index] = { ...outputs[index]!, word: target.word, sign: target.sign };
      }
    }
  }
  // A segment the program writes outside every face's range has no place in this block.
  if (handled.size !== bySegment.size) {
    return undefined;
  }
  return { outputs, movedSegments, reflectedFaces };
};

/**
 * How far the program at its base point is from the loaded words, X4's way: every word by its relative error (angles
 * modulo 2 pi), except the faces' part-space boxes (words 26 to 31), which the program pads and must only contain.
 *
 * @param outputs - The artifact's outputs, relocated to the loaded block.
 * @param words - The loaded word block.
 * @param baseValues - The program's outputs at the base point, in output order.
 * @returns The largest relative word error and whether every program box contains the loaded one.
 */
export const layoutAgreement = (
  outputs: readonly BlockOutput[],
  words: Uint32Array,
  baseValues: Float64Array,
): { maxError: number; boundsContain: boolean } => {
  const floats = new Float32Array(words.buffer, words.byteOffset, words.length);
  const [, faceCount = 0, faceOffset = 0] = words;
  let maxError = 0;
  let boundsContain = true;
  for (const [index, output] of outputs.entries()) {
    const program = output.sign * baseValues[index]!;
    const loaded = floats[output.word]!;
    const local = (output.word - faceOffset) % 32;
    if (output.word >= faceOffset && output.word < faceOffset + faceCount * 32 && local >= 26) {
      const contains = local < 29 ? program <= loaded + 1e-4 : program >= loaded - 1e-4;
      boundsContain &&= contains;
      continue;
    }
    let difference = Math.abs(program - loaded);
    if (output.angle) {
      difference = Math.abs(difference - Math.round(difference / (2 * Math.PI)) * 2 * Math.PI);
    }
    maxError = Math.max(maxError, difference / Math.max(1, Math.abs(loaded)));
  }
  return { maxError, boundsContain };
};
