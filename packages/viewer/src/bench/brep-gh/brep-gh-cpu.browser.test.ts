/**
 * Hardware bench kit (W20): the host-side arithmetic of two measurements, in 64-bit floats.
 *
 * - A2 (in H7): the exact ray-surface distance of an analytic face record, found from the GPU's own hit by Newton
 *   steps on the surface's implicit function, so the GPU's depth is checked against a CPU intersection of the same
 *   table (S3's method) without a second trim test: the GPU's id names the face.
 * - H6: X4's word program (`tau.parametric/0`): evaluate every register for new slot values, check the guards, and
 *   return the output words, as the program lane does on each drag step (D16: CPU, 64-bit).
 */

import type { DecodedFace, Vector3 } from '#bench/brep-gh/brep-gh-table.browser.test.js';

const dot = (a: readonly number[], b: readonly number[]): number => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;

/** The implicit function of an analytic surface at a local point (zero on the surface), or undefined. */
const implicitOf = (face: DecodedFace): ((local: Vector3) => number) | undefined => {
  const { surface } = face;
  switch (surface.kind) {
    case 'plane': {
      return (local) => local[2];
    }
    case 'cylinder': {
      return (local) => Math.hypot(local[0], local[1]) - surface.radius;
    }
    case 'cone': {
      const slope = Math.tan(surface.semiAngle);
      return (local) =>
        (Math.hypot(local[0], local[1]) - (surface.radius + slope * local[2])) * Math.cos(surface.semiAngle);
    }
    case 'sphere': {
      return (local) => Math.hypot(local[0], local[1], local[2]) - surface.radius;
    }
    case 'torus': {
      return (local) => Math.hypot(Math.hypot(local[0], local[1]) - surface.major, local[2]) - surface.minor;
    }
    default: {
      return undefined;
    }
  }
};

/**
 * The exact distance along a ray to an analytic face's surface nearest the GPU's distance, or undefined for a
 * freeform face or when Newton does not settle.
 *
 * @param face - The face record the GPU id names.
 * @param ray - Origin (part space; the fixtures carry identity part transforms) and unit direction.
 * @param gpuDistance - The GPU's distance (f32 from the G-buffer).
 * @returns The CPU distance in mm.
 */
export const exactDistance = (
  face: DecodedFace,
  ray: {
    readonly eye: readonly number[];
    readonly direction: readonly number[];
  },
  gpuDistance: number,
): number | undefined => {
  const { eye, direction } = ray;
  const implicit = implicitOf(face);
  if (!implicit) {
    return undefined;
  }
  const { origin, x, y, z } = face.surface.frame;
  const at = (t: number): number => {
    const point = [0, 1, 2].map((axis) => eye[axis]! + direction[axis]! * t - origin[axis]!);
    return implicit([dot(point, x), dot(point, y), dot(point, z)]);
  };
  let t = gpuDistance;
  for (let iteration = 0; iteration < 40; iteration += 1) {
    const value = at(t);
    const step = 1e-4 * Math.max(1, Math.abs(t));
    const slope = (at(t + step) - at(t - step)) / (2 * step);
    if (!Number.isFinite(slope) || Math.abs(slope) < 1e-12) {
      return undefined;
    }
    const next = t - value / slope;
    if (Math.abs(next - t) < 1e-9 * Math.max(1, Math.abs(t))) {
      return next;
    }
    t = next;
  }
  return Math.abs(at(t)) < 1e-7 ? t : undefined;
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

/**
 * Point an artifact's outputs at the loaded block's words. X4 wrote its artifacts against S6's word block, built
 * from tables of S6's extractor; the bench's tables come from the fork's native extractor, which can start a face's
 * loop at another edge. Faces keep their words, so only segments move: each segment the program writes is matched,
 * inside its own face, to the one loaded segment whose words equal the program's at the base point.
 *
 * @param artifact - The X4 artifact.
 * @param words - The loaded word block.
 * @param baseValues - The program's outputs at the base point, in output order.
 * @returns The relocated outputs and how many segments moved, or undefined when a segment has no unique match.
 */
export const relocateOutputs = (
  artifact: ParametricArtifact,
  words: Uint32Array,
  baseValues: Float64Array,
): { outputs: ParametricArtifact['outputs']; movedSegments: number } | undefined => {
  const floats = new Float32Array(words.buffer, words.byteOffset, words.length);
  const [, faceCount = 0, faceOffset = 0, segmentOffset = 0] = words;
  const segmentEnd = segmentOffset + (words[10] ?? 0) * 20;
  // Output index lists by artifact segment.
  const bySegment = new Map<number, number[]>();
  for (const [index, output] of artifact.outputs.entries()) {
    if (output.word >= segmentOffset && output.word < segmentEnd) {
      const segment = Math.floor((output.word - segmentOffset) / 20);
      bySegment.set(segment, [...(bySegment.get(segment) ?? []), index]);
    }
  }
  const agrees = (indices: readonly number[], segment: number): boolean =>
    indices.every((index) => {
      const output = artifact.outputs[index]!;
      const word = segmentOffset + segment * 20 + ((output.word - segmentOffset) % 20);
      return wordsAgree(baseValues[index]!, floats[word]!, output.angle === true);
    });
  const target = new Map<number, number>();
  for (let face = 0; face < faceCount; face += 1) {
    const first = (words[faceOffset + face * 32 + 1]! - segmentOffset) / 20;
    const count = words[faceOffset + face * 32 + 2]!;
    const taken = new Set<number>();
    for (let segment = first; segment < first + count; segment += 1) {
      const indices = bySegment.get(segment);
      if (!indices) {
        continue;
      }
      const matches = Array.from({ length: count }, (_, offset) => first + offset).filter(
        (candidate) => !taken.has(candidate) && agrees(indices, candidate),
      );
      // The segment itself first, then the nearest match: equal segments in one face are interchangeable.
      const [chosen] = matches.toSorted((a, b) => Math.abs(a - segment) - Math.abs(b - segment));
      if (chosen === undefined) {
        return undefined;
      }
      taken.add(chosen);
      target.set(segment, chosen);
    }
  }
  if ([...bySegment.keys()].some((segment) => !target.has(segment))) {
    return undefined;
  }
  const outputs = artifact.outputs.map((output) => {
    if (output.word < segmentOffset || output.word >= segmentEnd) {
      return output;
    }
    const segment = Math.floor((output.word - segmentOffset) / 20);
    return {
      ...output,
      word: segmentOffset + target.get(segment)! * 20 + ((output.word - segmentOffset) % 20),
    };
  });
  const movedSegments = [...target.entries()].filter(([from, to]) => from !== to).length;
  return { outputs, movedSegments };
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
  outputs: ParametricArtifact['outputs'],
  words: Uint32Array,
  baseValues: Float64Array,
): { maxError: number; boundsContain: boolean } => {
  const floats = new Float32Array(words.buffer, words.byteOffset, words.length);
  const [, faceCount = 0, faceOffset = 0] = words;
  let maxError = 0;
  let boundsContain = true;
  for (const [index, output] of outputs.entries()) {
    const program = baseValues[index]!;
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
