/**
 * The program's words against a kernel build's, as surfaces rather than as numbers (parametric-v0.md § 8, D33).
 *
 * A record is not unique: the kernel may put a plane's origin anywhere in the plane and turn its axes, and the trims
 * of that face follow in the plane's own coordinates. So a plane is compared by its normal and its offset along it,
 * and its trims after they are moved into the kernel's frame. The other analytic kinds are compared by their frame
 * and radii, everything else word by word. A posed part's program holds it where it was at the base, so its frames
 * are first moved by the transform the program predicts; its trims are in face coordinates and do not move.
 *
 * Kernel neutral: it reads tables and words only.
 *
 * @internal
 */
import { curveType, faceKind } from '@taucad/brep-table-core';
import type { FaceTable } from '@taucad/brep-table-core';
import { liftAngleTolerance, liftWordTolerance } from '@taucad/brep-lift-core/check';
import type { LiftOutput, Shadows } from '@taucad/brep-lift-core';
import type { Steps } from '#parametric/steps.js';

/** A 4 by 3 transform: the x, y and z axes, then the translation. @internal */
export type SurfaceTransform = Readonly<{
  values: readonly number[];
  /** The registers it came from, blamed with the words it moved. */
  registers: readonly number[];
}>;

/** One part's two sides. @internal */
export type SurfaceComparisonInput = Readonly<{
  /** The base table: faces, loops and curves of both builds, whose structure is the same. */
  table: FaceTable;
  part: number;
  base: Shadows[number];
  kernel: Shadows[number];
  /** The program's outputs of this part. */
  outputs: readonly LiftOutput[];
  registers: ArrayLike<number>;
  /** Whether the program claims the words it does not write too: every moved parameter is `exact` or `pose`. */
  everyWord: boolean;
  /** The predicted placement of a posed part. */
  pose?: SurfaceTransform;
}>;

/** What disagreed. @internal */
export type SurfaceComparison = {
  /** Registers of the words the kernel does not confirm. */
  readonly registers: number[];
  /** Whether a word that no register writes disagreed: any moved parameter may be the cause. */
  unwritten: boolean;
  words: number;
  /** Largest difference, in mm (angles in radians). */
  maxWordError: number;
};

type Section = LiftOutput['section'];
type Vector = readonly [number, number, number];
type Frame = Readonly<{ origin: Vector; x: Vector; y: Vector; z: Vector }>;

const faceStride = 16;
const loopStride = 4;
const curveStride = 8;
const poleStride = 3;
/** Words before the scalars of an analytic surface record: origin, x, y and z. */
const frameWords = 12;
/** First word of a face record's parameter box: `u0, u1, v0, v1`. */
const boxWord = 7;
const tau = 2 * Math.PI;

/** Words after the frame of each analytic kind. */
const tailWords: ReadonlyMap<number, number> = new Map([
  [faceKind.plane, 0],
  [faceKind.cylinder, 1],
  [faceKind.cone, 2],
  [faceKind.sphere, 1],
  [faceKind.torus, 2],
]);

const dot = (a: Vector, b: Vector): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const minus = (a: Vector, b: Vector): Vector => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

const vectorAt = (words: ArrayLike<number>, at: number): Vector => [words[at]!, words[at + 1]!, words[at + 2]!];

const frameAt = (words: ArrayLike<number>, at: number, pose?: SurfaceTransform): Frame => {
  const moved = (offset: number, point: boolean): Vector => {
    const vector = vectorAt(words, at + offset);
    if (pose === undefined) {
      return vector;
    }
    const { values } = pose;
    const row = (index: number): number =>
      dot([values[index]!, values[3 + index]!, values[6 + index]!], vector) + (point ? values[9 + index]! : 0);
    return [row(0), row(1), row(2)];
  };
  return { origin: moved(0, true), x: moved(3, false), y: moved(6, false), z: moved(9, false) };
};

/** The program's words over the base's, and who wrote each. */
const predict = ({ base, outputs, registers }: SurfaceComparisonInput) => {
  const words = {
    faces: Float64Array.from(base.faces),
    surfaces: Float64Array.from(base.surfaces),
    curves: Float64Array.from(base.curves),
    trimPoles: Float64Array.from(base.trimPoles),
  };
  const writers: Record<Section, Map<number, LiftOutput>> = {
    faces: new Map(),
    surfaces: new Map(),
    curves: new Map(),
    trimPoles: new Map(),
  };
  for (const output of outputs) {
    words[output.section][output.word] = registers[output.reg]!;
    writers[output.section].set(output.word, output);
  }
  return { words, writers };
};

/**
 * Compare one part.
 * @param input - The part's words in both builds.
 * @returns What disagreed.
 * @internal
 */
export function* compareSurfaces(input: SurfaceComparisonInput): Steps<SurfaceComparison> {
  const { table, part, base, kernel, everyWord, pose } = input;
  const { words, writers } = predict(input);
  const found: SurfaceComparison = { registers: [], unwritten: false, words: 0, maxWordError: 0 };

  /** Judge one number; `from` are the words it was made of. */
  // oxlint-disable-next-line max-params -- the two numbers, where they came from and how they compare.
  const judge = (
    predicted: number,
    actual: number,
    section: Section,
    from: readonly number[],
    { angle = false, posed = false }: Readonly<{ angle?: boolean; posed?: boolean }> = {},
  ): void => {
    let error = Math.abs(predicted - actual);
    if (angle) {
      error = Math.min(error % tau, tau - (error % tau));
    }
    found.words += 1;
    found.maxWordError = Math.max(found.maxWordError, Number.isFinite(error) ? error : Number.POSITIVE_INFINITY);
    if (error <= (angle ? liftAngleTolerance : liftWordTolerance)) {
      return;
    }
    const blamed = from.flatMap((word) => writers[section].get(word)?.reg ?? []);
    if (posed) {
      blamed.push(...pose!.registers);
    }
    found.registers.push(...blamed);
    found.unwritten ||= blamed.length === 0;
  };

  /** Whether the program says anything of these words: it writes one, or it claims them all. */
  const claims = (section: Section, from: readonly number[]): boolean =>
    everyWord || from.some((word) => writers[section].has(word));

  /** Outputs a plane or a frame answers for: they are not compared again as numbers. */
  const settled: Record<Section, Set<number>> = {
    faces: new Set(),
    surfaces: new Set(),
    curves: new Set(),
    trimPoles: new Set(),
  };

  const faces = table.words(part, 'faces');
  const loops = table.words(part, 'loops');
  const curves = table.words(part, 'curves');

  /** Compare a plane's trims and box in the kernel's frame; `comparable` is false when the plane itself was not. */
  // oxlint-disable-next-line max-params -- the face, both frames and whether they were compared.
  const comparePlaneTrims = (face: number, from: Frame, to: Frame, comparable: boolean): void => {
    const shift = minus(from.origin, to.origin);
    const [cos, sin] = [dot(from.x, to.x), dot(from.x, to.y)];
    const axes = [
      [cos, dot(from.y, to.x), dot(shift, to.x)],
      [sin, dot(from.y, to.y), dot(shift, to.y)],
    ] as const;
    const turned = Math.abs(sin) > 1e-9 || cos < 0;

    /** Compare a point `(u, v)` (times its weight) at two words. */
    // oxlint-disable-next-line max-params -- the section, the point's two words and its weights on both sides.
    const point = (section: 'curves' | 'trimPoles', at: number, weight = 1): void => {
      const pair = [at, at + 1] as const;
      for (const word of pair) {
        settled[section].add(word);
      }
      const [u, v] = [words[section][at]!, words[section][at + 1]!];
      for (const [index, [fromU, fromV, offset]] of axes.entries()) {
        // Turned axes mix the two words, so both must be claimed; otherwise each stands for itself.
        const parts = turned ? pair : [pair[index]!];
        if (comparable && (turned ? pair.every((word) => claims(section, [word])) : claims(section, parts))) {
          judge(fromU * u + fromV * v + offset * weight, kernel[section][at + index]!, section, parts);
        }
      }
    };

    const [firstLoop, loopCount] = [faces[face * faceStride + 2]!, faces[face * faceStride + 3]!];
    for (let loop = firstLoop; loop < firstLoop + loopCount; loop++) {
      const [start, length] = [loops[loop * loopStride]!, loops[loop * loopStride + 1]!];
      for (let curve = start; curve < start + length; curve++) {
        const at = curve * curveStride;
        // oxlint-disable-next-line no-bitwise -- the curve header packs its type and degree.
        const [type, degree] = [curves[at]! & 0xff, (curves[at]! >>> 8) & 0xf];
        switch (type) {
          case curveType.line: {
            point('curves', at + 1);
            point('curves', at + 3);
            break;
          }
          case curveType.arc: {
            point('curves', at + 1);
            // Radius, start angle and sweep: only the start turns with the axes.
            for (const [word, turn] of [
              [at + 3, 0],
              [at + 4, Math.atan2(sin, cos)],
              [at + 5, 0],
            ] as const) {
              settled.curves.add(word);
              if (comparable && claims('curves', [word])) {
                judge(words.curves[word]! + turn, kernel.curves[word]!, 'curves', [word], { angle: word === at + 4 });
              }
            }
            break;
          }
          case curveType.bezier: {
            const first = curves[at + 1]!;
            for (let pole = first; pole <= first + degree; pole++) {
              const weight = pole * poleStride + 2;
              point('trimPoles', pole * poleStride, words.trimPoles[weight]);
              settled.trimPoles.add(weight);
              if (claims('trimPoles', [weight])) {
                judge(words.trimPoles[weight]!, kernel.trimPoles[weight]!, 'trimPoles', [weight]);
              }
            }
            break;
          }
          // An intersection trim is stored by its neighbour: its words are compared as numbers.
          default:
        }
      }
    }
    for (let index = 0; index < 4; index++) {
      const word = face * faceStride + boxWord + index;
      settled.faces.add(word);
      // A box does not turn with the axes; the trims it bounds were compared.
      if (comparable && !turned && claims('faces', [word])) {
        judge(words.faces[word]! + axes[index < 2 ? 0 : 1][2], kernel.faces[word]!, 'faces', [word]);
      }
    }
  };

  for (let face = 0; face * faceStride < faces.length; face++) {
    yield;
    const kind = faces[face * faceStride]!;
    const tail = tailWords.get(kind);
    if (tail === undefined) {
      continue;
    }
    const offset = faces[face * faceStride + 1]!;
    const record = Array.from({ length: frameWords }, (_, word) => offset + word);
    const actual = frameAt(kernel.surfaces, offset);
    const unmoved = (): boolean => {
      const rest = frameAt(base.surfaces, offset, pose);
      return (['origin', 'x', 'y', 'z'] as const).every((key) =>
        rest[key].every((value, index) => Math.abs(value - actual[key][index]!) <= liftWordTolerance),
      );
    };
    // Without a claim on every word, a frame the program writes in part may have moved in the rest.
    const comparable = everyWord || record.every((word) => writers.surfaces.has(word)) || unmoved();
    const predicted = frameAt(words.surfaces, offset, pose);
    const vector = (key: keyof Frame, at: number): void => {
      for (const [index, value] of predicted[key].entries()) {
        const from = pose ? record.slice(at, at + 3) : [record[at + index]!];
        judge(value, actual[key][index]!, 'surfaces', from, { posed: pose !== undefined });
      }
    };
    if (kind === faceKind.plane) {
      if (comparable) {
        vector('z', 9);
        const distance = dot(minus(predicted.origin, actual.origin), actual.z);
        judge(distance, 0, 'surfaces', [...record.slice(0, 3), ...record.slice(9)], { posed: pose !== undefined });
      }
      comparePlaneTrims(face, predicted, actual, comparable);
    } else if (comparable) {
      vector('origin', 0);
      vector('x', 3);
      vector('y', 6);
      vector('z', 9);
    }
    // A partly written frame of another kind is still compared by its written words, unless a pose moved it.
    if (comparable || kind === faceKind.plane || pose) {
      for (const word of record) {
        settled.surfaces.add(word);
      }
    }
    for (let word = offset + frameWords; word < offset + frameWords + tail; word++) {
      settled.surfaces.add(word);
      if (claims('surfaces', [word])) {
        judge(words.surfaces[word]!, kernel.surfaces[word]!, 'surfaces', [word]);
      }
    }
  }

  for (const { section, word, angle } of input.outputs) {
    if (!settled[section].has(word)) {
      judge(words[section][word]!, kernel[section][word] ?? Number.NaN, section, [word], { angle });
    }
  }
  return found;
}
