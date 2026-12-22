/* oxlint-disable no-bitwise -- Curve headers, face words and group words are bit fields. */
/**
 * The trim index of the BRep table presenter (BRep WGSL blueprint, work package W45a; principal architect ruling PA-4
 * § 1): for each face of many trim curves, uniform bands of `v` that list the curves crossing them. The trim test
 * (`tb_inside_loops` of `brep-table-wgsl.ts`) counts the crossings of the ray `+u` with every curve of the face, and one
 * gearbox face has 3,673; with the index a point tests the curves of its band.
 *
 * The outcome is the full walk's, bit for bit. The full walk adds nothing for a curve that is wholly above or below the
 * point, so a band leaves out only such curves; the others are tested by the same function, on the same joint values,
 * behind the same loop box test. What is above a band is decided in the shader's own `f32` band arithmetic, which never
 * decreases with `v`, on extents widened by the error WGSL allows `sin`, `cos`, division and a compiler's reordering. So
 * the seams, the tie rules at the joints and the parity stay those of the full walk.
 *
 * Bands of `v` alone, not cells of `u` and `v`: cells test up to two times fewer curves on the bench tables, take two to
 * seven times the memory and drew no faster (the lane's record, 2026-12-22).
 *
 * Derived data (D32): built from the written words into the host block, never on the wire, and rebuilt from the words
 * when an edit moves trims. A face without an index (few curves, or an edit not indexed yet) is walked whole, which draws
 * the same.
 */

import { curveType } from '@taucad/brep-table-core';
import { finishSteps } from '#graphics/three/materials/brep-table-grids.js';
import { brepTrimIndexCountShift, brepTrimIndexHeaderWords } from '#graphics/three/materials/brep-table-wgsl.js';

/** The fewest curves of a face that is indexed: below it the walk costs less than the band's look-up. */
export const brepTrimIndexMinCurves = 9;

/** The most bands of a face. */
const brepTrimIndexMaxBands = 1024;

/** The most words of an index for each of its face's curves (a curve is 8 words of the table). */
export const brepTrimIndexWordsPerCurve = 16;

/**
 * What WGSL allows `sin` to be off by within a half turn of 0 (2⁻¹¹; the shader's `tb_turn` brings every angle there),
 * with room for the angle's own rounding, as a share of an arc's radius.
 */
const arcError = 2 ** -10;

/** The `f32` rounding of the coordinates and of the shader's sums over them, as a share of the largest `v`. */
const rounding = 2 ** -19;

/** The sections of a part the trim test reads, as word offsets into the `surface` block (its directory's words). */
type TrimSections = Readonly<{ faces: number; loops: number; loopBoxes: number; curves: number; poles: number }>;

/** The words of a `surface` block as both types. */
type Block = Readonly<{ words: Uint32Array; floats: Float32Array }>;

const blockOf = (words: Uint32Array): Block => ({
  words,
  floats: new Float32Array(words.buffer, words.byteOffset, words.length),
});

const sectionsOf = (words: Uint32Array, part: number): TrimSections => {
  const at = 16 + 16 * part;
  return {
    faces: words[at + 1]!,
    loopBoxes: words[at + 3]!,
    loops: words[at + 5]!,
    curves: words[at + 6]!,
    poles: words[at + 7]!,
  };
};

/** The bands of a face: the band of a `v` is `floor((v - low) * scale)`, clamped, in `f32`. */
type Bands = Readonly<{ low: number; scale: number; count: number }>;

/** The shader's band of a `v`: it never decreases with `v`, so what it orders the shader orders. */
const bandOf = ({ low, scale, count }: Bands, v: number): number => {
  const band = Math.floor(Math.fround(Math.fround(Math.fround(v) - low) * scale));
  return band > 0 ? Math.min(band, count - 1) : 0;
};

/** The built index of one face, with offsets from its own first word, so it can be moved. */
type BrepTrimIndex = Readonly<{
  words: Uint32Array<ArrayBuffer>;
  bands: number;
  /** Curves listed in the fullest band. */
  fullest: number;
}>;

/** A growing list of `(band, word)` pairs in the order they are stored. */
type Emission = { bands: Uint32Array; words: Uint32Array; length: number };

const push = (list: Emission, band: number, word: number): void => {
  if (list.length === list.words.length) {
    const bands = new Uint32Array(list.length * 2);
    const words = new Uint32Array(list.length * 2);
    bands.set(list.bands);
    words.set(list.words);
    list.bands = bands;
    list.words = words;
  }
  list.bands[list.length] = band;
  list.words[list.length] = word;
  list.length += 1;
};

/** The range of `v` a curve and its end joint can take in the shader, with the error of its evaluation. */
type CurveSpan = { low: number; high: number; endLow: number; endHigh: number };

/** Reads a curve's range of `v`, in 64-bit floats of its words. */
// oxlint-disable-next-line max-params -- A block, where a curve and its poles are, and where to put the answer.
const readCurve = ({ words, floats }: Block, at: number, poles: number, out: CurveSpan): void => {
  const header = words[at]!;
  const kind = header & 0xff;
  if (kind === curveType.line) {
    // Drawn between its joints: the caller adds the first.
    out.low = floats[at + 4]!;
    out.high = out.low;
    out.endLow = out.low;
    out.endHigh = out.low;
    return;
  }
  if (kind === curveType.arc) {
    const [cv, radius, a0, sweep] = [floats[at + 2]!, Math.abs(floats[at + 3]!), floats[at + 4]!, floats[at + 5]!];
    const error = radius * arcError;
    const from = Math.min(a0, a0 + sweep);
    const to = Math.max(a0, a0 + sweep);
    /** Whether the arc passes an angle, give or take what the shader's own split of the arc is off by. */
    const passes = (angle: number): boolean =>
      angle + Math.ceil((from - 1e-3 - angle) / (2 * Math.PI)) * 2 * Math.PI <= to + 1e-3;
    const start = cv + radius * Math.sin(a0);
    const end = cv + radius * Math.sin(a0 + sweep);
    out.low = (passes(-Math.PI / 2) ? cv - radius : Math.min(start, end)) - error;
    out.high = (passes(Math.PI / 2) ? cv + radius : Math.max(start, end)) + error;
    out.endLow = end - error;
    out.endHigh = end + error;
    return;
  }
  const degree = Math.min(Math.max((header >>> 8) & 15, 1), 3);
  const first = poles + words[at + 1]! * 3;
  out.low = Infinity;
  out.high = -Infinity;
  for (let pole = first; pole <= first + degree * 3; pole += 3) {
    const v = floats[pole + 1]! / floats[pole + 2]!;
    out.low = Math.min(out.low, v);
    out.high = Math.max(out.high, v);
    out.endLow = v;
    out.endHigh = v;
  }
};

/** The most curves one step of {@link bandSteps} places. */
const curvesPerStep = 1024;

/**
 * Builds the index of one face in steps of about a thousand curves.
 *
 * @param block - The `surface` block's words.
 * @param sections - Where the part's sections are in it.
 * @param face - The face's ordinal in the part.
 * @param size - How many bands, and the most words the index may take.
 * @returns The index, or undefined where it is over the limit, or the face's loops have no height or hold a curve the
 * shader does not test.
 */
// oxlint-disable-next-line max-params -- The block, the face in it and the index's size.
function* bandSteps(
  block: Block,
  sections: TrimSections,
  face: number,
  { bands, limit }: Readonly<{ bands: number; limit: number }>,
): Generator<void, BrepTrimIndex | undefined, void> {
  const { words, floats } = block;
  const record = sections.faces + face * 16;
  const [firstLoop, loopCount] = [words[record + 2]!, words[record + 3]!];
  let [v0, v1] = [Infinity, -Infinity];
  for (let loop = firstLoop; loop < firstLoop + loopCount; loop++) {
    v0 = Math.min(v0, floats[sections.loopBoxes + loop * 4 + 2]!);
    v1 = Math.max(v1, floats[sections.loopBoxes + loop * 4 + 3]!);
  }
  const axis: Bands = { low: Math.fround(v0), scale: Math.fround(bands / (v1 - v0)), count: bands };
  if (!(v1 > v0 && Number.isFinite(axis.scale))) {
    return undefined;
  }
  const pad = rounding * Math.max(Math.abs(v0), Math.abs(v1));
  const listsAt = brepTrimIndexHeaderWords + bands + 1;
  const list: Emission = { bands: new Uint32Array(1024), words: new Uint32Array(1024), length: 0 };
  /** Each band's last group: its loop, and where its word is in the list. */
  const groupLoop = new Int32Array(bands).fill(-1);
  const groupAt = new Uint32Array(bands);
  const curvesOf = new Uint32Array(bands);
  const span: CurveSpan = { low: 0, high: 0, endLow: 0, endHigh: 0 };
  let placed = 0;
  for (let loop = 0; loop < loopCount; loop++) {
    const loopRecord = sections.loops + (firstLoop + loop) * 4;
    const firstCurve = sections.curves + words[loopRecord]! * 8;
    const curveCount = words[loopRecord + 1]!;
    if (curveCount > 0) {
      readCurve(block, firstCurve + (curveCount - 1) * 8, sections.poles, span);
    }
    for (let curve = 0; curve < curveCount; curve++) {
      // A curve is tested from the end of the one before it to its own, whatever it evaluates to between them.
      const { endLow, endHigh } = span;
      const at = firstCurve + curve * 8;
      if ((words[at]! & 0xff) > curveType.bezier) {
        return undefined;
      }
      readCurve(block, at, sections.poles, span);
      const last = bandOf(axis, Math.max(span.high, endHigh) + pad);
      for (let band = bandOf(axis, Math.min(span.low, endLow) - pad); band <= last; band++) {
        if (groupLoop[band] !== loop) {
          groupLoop[band] = loop;
          groupAt[band] = list.length;
          push(list, band, loop);
        }
        list.words[groupAt[band]!]! += 1 << brepTrimIndexCountShift;
        push(list, band, curve);
        curvesOf[band]! += 1;
      }
      if (listsAt + list.length > limit) {
        return undefined;
      }
      placed += 1;
      if (placed % curvesPerStep === 0) {
        yield;
      }
    }
  }
  // The lists band by band, each in the order it was filled.
  const out = new Uint32Array(listsAt + list.length);
  out[0] = bands;
  new Float32Array(out.buffer).set([axis.low, axis.scale], 1);
  const next = new Uint32Array(bands);
  for (let entry = 0; entry < list.length; entry++) {
    next[list.bands[entry]!]! += 1;
  }
  let start = listsAt;
  for (let band = 0; band < bands; band++) {
    out[brepTrimIndexHeaderWords + band] = start;
    start += next[band]!;
    next[band] = out[brepTrimIndexHeaderWords + band]!;
  }
  out[brepTrimIndexHeaderWords + bands] = start;
  for (let entry = 0; entry < list.length; entry++) {
    const band = list.bands[entry]!;
    out[next[band]!] = list.words[entry]!;
    next[band]! += 1;
  }
  return { words: out, bands, fullest: Math.max(...curvesOf) };
}

/** Curves of a face's loops. */
const curvesOfFace = (words: Uint32Array, sections: TrimSections, face: number): number => {
  const record = sections.faces + face * 16;
  let curves = 0;
  for (let loop = words[record + 2]!; loop < words[record + 2]! + words[record + 3]!; loop++) {
    curves += words[sections.loops + loop * 4 + 1]!;
  }
  return curves;
};

/** The index of a face within a limit of words: in the bands asked for, or halved until it fits. */
// oxlint-disable-next-line max-params -- As `bandSteps`.
function* fittingSteps(
  block: Block,
  sections: TrimSections,
  face: number,
  { bands, limit }: Readonly<{ bands: number; limit: number }>,
): Generator<void, BrepTrimIndex | undefined, void> {
  for (let count = bands; count >= 1; count /= 2) {
    const index = yield* bandSteps(block, sections, face, { bands: count, limit });
    if (index !== undefined) {
      return index;
    }
  }
  return undefined;
}

/** Ranges `[start, end)` of the `surface` block that hold a face's record of its loops, and what they are made of. */
type BrepTrimSources = Readonly<
  Record<'record' | 'loops' | 'loopBoxes' | 'curves' | 'poles', readonly [start: number, end: number]>
>;

/** Where a face's index lives, and the words of the `surface` block it was built from. */
export type BrepTrimSlot = Readonly<{
  part: number;
  face: number;
  /** The face's word in the directory: its global index. */
  globalFace: number;
  /** The index's first word and the most it may take, from the directory's start. */
  offset: number;
  capacity: number;
  bands: number;
  sources: BrepTrimSources;
}>;

/** The trim indices of a table: the directory and the indices as one block, and what an edit needs to rebuild one. */
export type BrepTrimPlan = Readonly<{
  /** The directory (a word a global face), then the indices, each with room to grow. */
  words: Uint32Array<ArrayBuffer>;
  slots: readonly BrepTrimSlot[];
  /** The most curves any point of a face is tested against with the indices, and without them. */
  fullest: number;
  fullestWhole: number;
}>;

/**
 * A table's plan without its indices: every face is walked whole.
 *
 * @param plan - The plan.
 * @returns The plan that draws the same in no words.
 */
export const withoutBrepTrimIndices = ({ fullestWhole }: BrepTrimPlan): BrepTrimPlan => ({
  words: new Uint32Array(0),
  slots: [],
  fullest: fullestWhole,
  fullestWhole,
});

/** The words of the `surface` block a face's index is built from. A range covers what lies between its records too. */
const sourcesOf = (words: Uint32Array, sections: TrimSections, face: number): BrepTrimSources => {
  const record = sections.faces + face * 16;
  const [firstLoop, loops] = [words[record + 2]!, words[record + 3]!];
  const curves: [number, number] = [Infinity, -Infinity];
  const poles: [number, number] = [Infinity, -Infinity];
  for (let loop = firstLoop; loop < firstLoop + loops; loop++) {
    const first = sections.curves + words[sections.loops + loop * 4]! * 8;
    const end = first + words[sections.loops + loop * 4 + 1]! * 8;
    curves[0] = Math.min(curves[0], first);
    curves[1] = Math.max(curves[1], end);
    for (let at = first; at < end; at += 8) {
      if ((words[at]! & 0xff) === curveType.bezier) {
        const pole = sections.poles + words[at + 1]! * 3;
        poles[0] = Math.min(poles[0], pole);
        poles[1] = Math.max(poles[1], pole + (((words[at]! >>> 8) & 15) + 1) * 3);
      }
    }
  }
  return {
    record: [record + 2, record + 5],
    loops: [sections.loops + firstLoop * 4, sections.loops + (firstLoop + loops) * 4],
    loopBoxes: [sections.loopBoxes + firstLoop * 4, sections.loopBoxes + (firstLoop + loops) * 4],
    curves,
    poles,
  };
};

/** Bands of a face: about one for each curve, a power of two. */
const bandsFor = (curves: number): number => Math.min(brepTrimIndexMaxBands, 2 ** Math.ceil(Math.log2(curves)));

/**
 * Builds the trim indices of a table's drawn parts in steps.
 *
 * @param words - The `surface` block.
 * @param drawnParts - The parts of drawn instances, repeats allowed.
 * @returns The indices.
 */
export function* brepTrimPlanSteps(
  words: Uint32Array,
  drawnParts: readonly number[],
): Generator<void, BrepTrimPlan, void> {
  const block = blockOf(words);
  const drawn = new Set(drawnParts);
  const partCount = words[2]!;
  let faces = 0;
  for (let part = 0; part < partCount; part++) {
    faces += words[16 + 16 * part]!;
  }
  const slots: BrepTrimSlot[] = [];
  const indices: Array<Uint32Array<ArrayBuffer>> = [];
  let length = faces;
  let fullest = 0;
  let fullestWhole = 0;
  let base = 0;
  for (let part = 0; part < partCount; part++) {
    const faceCount = words[16 + 16 * part]!;
    const sections = sectionsOf(words, part);
    for (let face = 0; drawn.has(part) && face < faceCount; face++) {
      const curves = curvesOfFace(words, sections, face);
      const index =
        curves < brepTrimIndexMinCurves
          ? undefined
          : yield* fittingSteps(block, sections, face, {
              bands: bandsFor(curves),
              limit: brepTrimIndexWordsPerCurve * curves,
            });
      fullest = Math.max(fullest, index?.fullest ?? curves);
      fullestWhole = Math.max(fullestWhole, curves);
      if (index !== undefined) {
        // Room for an edit that lists a few curves more: a rebuild that does not fit takes wider bands.
        const capacity = Math.ceil(index.words.length * 1.25);
        slots.push({
          part,
          face,
          globalFace: base + face,
          offset: length,
          capacity,
          bands: index.bands,
          sources: sourcesOf(words, sections, face),
        });
        indices.push(index.words);
        length += capacity;
        yield;
      }
    }
    base += faceCount;
    yield;
  }
  const out = new Uint32Array(slots.length > 0 ? length : 0);
  for (const [nth, { globalFace, offset }] of slots.entries()) {
    out[globalFace] = offset;
    out.set(indices[nth]!, offset);
  }
  return { words: out, slots, fullest, fullestWhole };
}

/**
 * Finds the faces whose index a write of the `surface` block makes stale, without a look at every face: a drag writes a
 * range a face, and a table has hundreds.
 *
 * @param slots - The indexed faces.
 * @returns The slots built from any word of a range `[start, end)`, each once.
 */
export const brepTrimSlotFinder = (
  slots: readonly BrepTrimSlot[],
): ((start: number, end: number) => BrepTrimSlot[]) => {
  const ranges = slots
    .flatMap((slot) => Object.values(slot.sources).map(([from, to]) => ({ from, to, slot })))
    .filter(({ from, to }) => from < to)
    .toSorted((a, b) => a.from - b.from);
  // Where the ranges up to each one end at the latest: it never decreases, so the first that can reach a word is found
  // by halving.
  const reach: number[] = [];
  for (const { to } of ranges) {
    reach.push(Math.max(to, reach.at(-1) ?? 0));
  }
  return (start, end) => {
    let [low, high] = [0, ranges.length];
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (reach[middle]! > start) {
        high = middle;
      } else {
        low = middle + 1;
      }
    }
    const found = new Set<BrepTrimSlot>();
    for (let nth = low; nth < ranges.length && ranges[nth]!.from < end; nth++) {
      if (ranges[nth]!.to > start) {
        found.add(ranges[nth]!.slot);
      }
    }
    return [...found];
  };
};

/**
 * Rebuilds one face's index from the written words, in the words its slot has.
 *
 * @param words - The `surface` block as it is now.
 * @param slot - The face's slot.
 * @returns The index's words, or undefined where the face cannot be indexed any more (it is then walked whole).
 */
export const rebuildBrepTrimIndex = (words: Uint32Array, slot: BrepTrimSlot): Uint32Array<ArrayBuffer> | undefined =>
  finishSteps(
    fittingSteps(blockOf(words), sectionsOf(words, slot.part), slot.face, {
      bands: slot.bands,
      limit: slot.capacity,
    }),
  )?.words;
