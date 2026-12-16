/**
 * The silkscreen stroke font with its curves refined.
 *
 * `@tscircuit/alphabet` draws each glyph as a dozen or so straight segments, so at board scale a bowl or an arch reads
 * as a polygon. Each glyph's strokes are chained at the points where exactly two segments meet, and every run of
 * gentle turns (under {@link cornerTurn}) is redrawn as a centripetal Catmull-Rom spline through the font's own points,
 * {@link curveSteps} segments per original one. A sharper turn or a junction stays a corner and a straight run stays
 * one segment, so stems, joins and ends keep the font's shape.
 */

import { lineAlphabet } from '#engine/alphabet.js';

/** A stroke segment in the font's units, as `@tscircuit/alphabet` gives it. */
export type GlyphSegment = { readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number };

type Point = readonly [number, number];

/** A turn sharper than this, between two segments that meet, is a corner rather than part of a curve. */
const cornerTurn = (50 * Math.PI) / 180;

/** Spline segments drawn for each font segment that touches a curve. */
const curveSteps = 4;

const pointKey = ([x, y]: Point): string => `${x.toFixed(5)},${y.toFixed(5)}`;

const turnAt = (before: Point, at: Point, after: Point): number => {
  const u = [at[0] - before[0], at[1] - before[1]] as const;
  const v = [after[0] - at[0], after[1] - at[1]] as const;
  return Math.abs(Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1]));
};

/** Chains of points joined end to end, broken where other than two segments meet; a loop repeats its first point. */
const chainsOf = (segments: readonly GlyphSegment[]): Point[][] => {
  const points = new Map<string, Point>();
  const links = new Map<string, Set<string>>();
  for (const { x1, y1, x2, y2 } of segments) {
    const [a, b]: [Point, Point] = [
      [x1, y1],
      [x2, y2],
    ];
    const [ka, kb] = [pointKey(a), pointKey(b)];
    if (ka === kb) {
      continue;
    }
    points.set(ka, a);
    points.set(kb, b);
    links.set(ka, (links.get(ka) ?? new Set()).add(kb));
    links.set(kb, (links.get(kb) ?? new Set()).add(ka));
  }
  const walked = new Set<string>();
  const edge = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const walk = (start: string, next: string): Point[] => {
    const chain = [points.get(start)!];
    let [previous, current] = [start, next];
    walked.add(edge(previous, current));
    for (;;) {
      chain.push(points.get(current)!);
      const onward = links.get(current)!;
      if (onward.size !== 2 || current === start) {
        return chain;
      }
      const following = [...onward].find((key) => key !== previous)!;
      if (walked.has(edge(current, following))) {
        return chain;
      }
      walked.add(edge(current, following));
      [previous, current] = [current, following];
    }
  };
  const chains: Point[][] = [];
  // Open chains first, from their ends and junctions, then whatever is left: closed loops.
  for (const pass of [true, false]) {
    for (const [key, onward] of links) {
      if (pass && onward.size === 2) {
        continue;
      }
      for (const next of onward) {
        if (!walked.has(edge(key, next))) {
          chains.push(walk(key, next));
        }
      }
    }
  }
  return chains;
};

/** A point on the centripetal Catmull-Rom spline from `p1` to `p2`, at `t` in [0, 1] (Barry and Goldman's pyramid). */
const splinePoint = (p0: Point, p1: Point, p2: Point, p3: Point, t: number): Point => {
  const knot = (a: Point, b: Point): number => Math.max(Math.hypot(b[0] - a[0], b[1] - a[1]) ** 0.5, 1e-9);
  const t1 = knot(p0, p1);
  const t2 = t1 + knot(p1, p2);
  const t3 = t2 + knot(p2, p3);
  const at = t1 + (t2 - t1) * t;
  const lerp = (a: Point, b: Point, ta: number, tb: number): Point => {
    const w = (at - ta) / (tb - ta);
    return [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w];
  };
  const a1 = lerp(p0, p1, 0, t1);
  const a2 = lerp(p1, p2, t1, t2);
  const a3 = lerp(p2, p3, t2, t3);
  const b1 = lerp(a1, a2, 0, t2);
  const b2 = lerp(a2, a3, t1, t3);
  return lerp(b1, b2, t1, t2);
};

const refineChain = (chain: readonly Point[]): GlyphSegment[] => {
  const closed = chain.length > 3 && pointKey(chain[0]!) === pointKey(chain.at(-1)!);
  const count = chain.length - 1;
  // The neighbour before and after a point, wrapping round a loop; undefined at an open chain's ends.
  const before = (index: number): Point | undefined => (index > 0 ? chain[index - 1] : closed ? chain[count - 1] : undefined);
  const after = (index: number): Point | undefined => (index < count ? chain[index + 1] : closed ? chain[1] : undefined);
  const smooth = (index: number): boolean => {
    const [b, a] = [before(index), after(index)];
    return b !== undefined && a !== undefined && turnAt(b, chain[index]!, a) < cornerTurn;
  };
  const segments: GlyphSegment[] = [];
  for (let index = 0; index < count; index++) {
    const [p1, p2] = [chain[index]!, chain[index + 1]!];
    if (!smooth(index) && !smooth(index + 1)) {
      segments.push({ x1: p1[0], y1: p1[1], x2: p2[0], y2: p2[1] });
      continue;
    }
    // At a corner or an end the spline leaves along the segment itself: its phantom neighbour is the reflection.
    const p0 = smooth(index) ? before(index)! : ([2 * p1[0] - p2[0], 2 * p1[1] - p2[1]] as const);
    const p3 = smooth(index + 1) ? after(index + 1)! : ([2 * p2[0] - p1[0], 2 * p2[1] - p1[1]] as const);
    let previous = p1;
    for (let step = 1; step <= curveSteps; step++) {
      const point = step === curveSteps ? p2 : splinePoint(p0, p1, p2, p3, step / curveSteps);
      segments.push({ x1: previous[0], y1: previous[1], x2: point[0], y2: point[1] });
      previous = point;
    }
  }
  return segments;
};

const refined = new Map<string, readonly GlyphSegment[]>();

/**
 * The refined stroke segments of `char`, falling back to its upper case; none for a character the font lacks.
 *
 * @param char - One character.
 * @returns Stroke segments in the font's units.
 */
export const glyphSegments = (char: string): readonly GlyphSegment[] => {
  const cached = refined.get(char);
  if (cached) {
    return cached;
  }
  const source = lineAlphabet[char] ?? lineAlphabet[char.toUpperCase()] ?? [];
  const segments = chainsOf(source).flatMap((chain) => refineChain(chain));
  refined.set(char, segments);
  return segments;
};
