/**
 * Nearest points and extents of exact shapes (BRep WGSL blueprint, work package W42 slice 4). A shape is a list of smooth
 * pieces: a face is its surface and the curves around it. The nearest points of two shapes lie inside one piece of each,
 * or at its ends, so every pair of pieces near enough is searched from several samples and refined by Newton's method to
 * the rounding of 64-bit floats. A search from samples is no proof: a dip narrower than the samples are apart can be missed.
 */

import { finishSteps } from '#graphics/three/materials/brep-table-grids.js';
import { distance, dot, subtract } from '#graphics/three/materials/brep-table-measure-shape.js';
import type { ShapePiece, Vector } from '#graphics/three/materials/brep-table-measure-shape.js';

/** Samples each pair of pieces is refined from, and as many again of those on the trimmed face. */
const startCount = 4;

/** Newton steps before a search gives up; one that converges takes about six. */
const maximumSteps = 40;

/** How many pairs of pieces are looked at between two yields. */
const pairsPerStep = 20_000;

/** Pairs of cells looked at to tell that two pieces are farther apart than what is found; then they are searched. */
const mostCellPairs = 256;

/** What a speed is raised by: the axes of a surface are 32-bit floats, and can be this much longer than one. */
const roundedUp = 1 + 1e-6;

/** Rows the pairs of two large shapes are put in, by distance. */
const pairRows = 1024;

type Objective = (x: readonly number[]) => Readonly<{ value: number; gradient: readonly number[] }>;

/** Solves `matrix · x = right` for a symmetric positive definite matrix; `undefined` when it is not one. */
const solve = (matrix: readonly number[][], right: readonly number[]): number[] | undefined => {
  const count = right.length;
  const lower = matrix.map((row) => [...row]);
  for (let row = 0; row < count; row++) {
    for (let column = 0; column <= row; column++) {
      let sum = matrix[row]![column]!;
      for (let k = 0; k < column; k++) {
        sum -= lower[row]![k]! * lower[column]![k]!;
      }
      if (row === column) {
        if (!(sum > 1e-14 * Math.max(matrix[row]![row]!, Number.MIN_VALUE))) {
          return undefined;
        }
        lower[row]![row] = Math.sqrt(sum);
      } else {
        lower[row]![column] = sum / lower[column]![column]!;
      }
    }
  }
  const x = [...right];
  for (let row = 0; row < count; row++) {
    for (let k = 0; k < row; k++) {
      x[row]! -= lower[row]![k]! * x[k]!;
    }
    x[row]! /= lower[row]![row]!;
  }
  for (let row = count - 1; row >= 0; row--) {
    for (let k = row + 1; k < count; k++) {
      x[row]! -= lower[k]![row]! * x[k]!;
    }
    x[row]! /= lower[row]![row]!;
  }
  return x;
};

type Range = Readonly<{ low: readonly number[]; high: readonly number[] }>;
type Found = Readonly<{ x: readonly number[]; value: number }>;

/** The second derivatives along the free parameters, each scaled to its range, so an angle and a length weigh the same. */
const hessianAt = (
  objective: Objective,
  x: readonly number[],
  { free, spans }: Readonly<{ free: readonly number[]; spans: readonly number[] }>,
): number[][] => {
  const slopes = free.map((index) => {
    const shift = 1e-5 * spans[index]!;
    const gradientAt = (by: number): readonly number[] =>
      objective(x.map((value, other) => (other === index ? value + by : value))).gradient;
    const [before, after] = [gradientAt(-shift), gradientAt(shift)];
    return free.map((other) => ((after[other]! - before[other]!) / (2 * shift)) * spans[index]! * spans[other]!);
  });
  return slopes.map((row, index) => row.map((value, other) => (value + slopes[other]![index]!) / 2));
};

/**
 * One step of {@link minimize}: Newton's, damped until the value falls.
 *
 * @returns The better place, or `undefined` when there is none.
 */
const stepFrom = (
  objective: Objective,
  { x, now }: Readonly<{ x: readonly number[]; now: ReturnType<Objective> }>,
  { low, high }: Range,
): Readonly<{ x: readonly number[]; now: ReturnType<Objective> }> | undefined => {
  const { gradient } = now;
  const spans = low.map((from, index) => high[index]! - from);
  const free = x.flatMap((value, index) =>
    spans[index]! > 0 &&
    !((value <= low[index]! && gradient[index]! > 0) || (value >= high[index]! && gradient[index]! < 0))
      ? [index]
      : [],
  );
  if (free.length === 0) {
    return undefined;
  }
  const hessian = hessianAt(objective, x, { free, spans });
  const right = free.map((index) => -gradient[index]! * spans[index]!);
  const scale = Math.max(...hessian.map((row, index) => Math.abs(row[index]!)), Number.MIN_VALUE);
  for (let attempt = 0; attempt < 24; attempt++) {
    const damping = attempt === 0 ? 0 : 1e-9 * scale * 10 ** (attempt - 1);
    const move = solve(
      hessian.map((row, index) => row.map((value, other) => (index === other ? value + damping : value))),
      right,
    );
    if (move?.every((value) => Number.isFinite(value)) !== true) {
      continue;
    }
    const next = [...x];
    let moved = 0;
    for (const [place, index] of free.entries()) {
      next[index] = Math.min(Math.max(x[index]! + move[place]! * spans[index]!, low[index]!), high[index]!);
      moved = Math.max(moved, Math.abs(next[index] - x[index]!) / spans[index]!);
    }
    if (moved < 1e-14) {
      return undefined;
    }
    const tried = objective(next);
    if (tried.value < now.value) {
      return { x: next, now: tried };
    }
  }
  return undefined;
};

/**
 * Finds the least value of a function near a start, within a box: Newton's method on the parameters that are not held by
 * the box, damped where the function is not convex.
 */
const minimize = (objective: Objective, range: Range, start: readonly number[]): Found => {
  const x = start.map((value, index) => Math.min(Math.max(value, range.low[index]!), range.high[index]!));
  let at: NonNullable<ReturnType<typeof stepFrom>> = { x, now: objective(x) };
  for (let step = 0; step < maximumSteps; step++) {
    const next = stepFrom(objective, at, range);
    if (next === undefined) {
      break;
    }
    at = next;
  }
  return { x: at.x, value: at.now.value };
};

/** A box of a piece's parameters: the point in its middle, and how far any other of its points can be from that. */
type Cell = Readonly<{ center: Vector; reach: number; halves: () => readonly [Cell, Cell] }>;

/** The cells of the pieces one search has looked at: many pairs share a piece, and nothing of them is kept after it. */
export type SearchedCells = Map<ShapePiece, Cell>;

/** The cell around some parameters, `reaches` how far the piece can go along each from there; its halves are made once. */
const cellOf = (
  piece: ShapePiece,
  middle: readonly number[],
  { half, reaches }: Readonly<{ half: readonly number[]; reaches: readonly number[] }>,
): Cell => {
  let halves: readonly [Cell, Cell] | undefined;
  return {
    center: piece.at(middle).point,
    reach: reaches.reduce((sum, reach) => sum + reach, 0),
    halves() {
      if (halves === undefined) {
        const widest = reaches.indexOf(Math.max(...reaches));
        const inHalf = (values: readonly number[]): readonly number[] =>
          values.map((value, index) => (index === widest ? value / 2 : value));
        const next = { half: inHalf(half), reaches: inHalf(reaches) };
        const side = (sign: number): Cell =>
          cellOf(
            piece,
            middle.map((value, index) => (index === widest ? value + sign * next.half[index]! : value)),
            next,
          );
        halves = [side(-1), side(1)];
      }
      return halves;
    },
  };
};

/** The cell of all of a piece's parameters. */
const wholeOf = (piece: ShapePiece, cells: SearchedCells): Cell => {
  const known = cells.get(piece);
  if (known !== undefined) {
    return known;
  }
  const { low, high } = piece;
  const half = low.map((from, index) => (high[index]! - from) / 2);
  const speeds = piece.fastest();
  const whole = cellOf(
    piece,
    low.map((from, index) => from + half[index]!),
    { half, reaches: half.map((by, index) => by * speeds[index]! * roundedUp) },
  );
  cells.set(piece, whole);
  return whole;
};

/** A piece in the frame two shapes share, with its samples and a ball that holds all of it. */
type Placed = Readonly<{
  piece: ShapePiece;
  samples: ReadonlyArray<Readonly<{ at: readonly number[]; point: Vector; isHeld: boolean }>>;
  center: Vector;
  radius: number;
  /** Whether a sample is on the shape: the trims can leave nothing of a patch, and then its ball bounds no distance. */
  isPresent: boolean;
}>;

/**
 * Pieces ready to be searched.
 *
 * @public
 */
export type MeasuredShape = readonly Placed[];

/**
 * Samples the pieces of a shape, a step a piece.
 *
 * @param pieces - The pieces, in one frame.
 * @returns The shape, for {@link nearestSteps} and {@link farthestAlong}; keep it for the next search.
 * @public
 */
export function* placeSteps(pieces: readonly ShapePiece[]): Generator<void, MeasuredShape, void> {
  const placed: Placed[] = [];
  for (const piece of pieces) {
    const samples = piece.seeds().map((at) => ({ at, point: piece.at(at).point, isHeld: piece.holds(at) }));
    placed.push({ piece, samples, ...piece.ball(), isPresent: samples.some(({ isHeld }) => isHeld) });
    yield;
  }
  return placed;
}

/** {@link placeSteps} at once, for a face or an edge. */
export const placeShape = (pieces: readonly ShapePiece[]): MeasuredShape => finishSteps(placeSteps(pieces));

/**
 * The nearest points of two shapes.
 *
 * @public
 */
export type NearestPoints = Readonly<{ distance: number; points: readonly [Vector, Vector] }>;

/** The best starts among scored samples: the least first, each some way from those before it. */
const startsOf = <Start extends Readonly<{ x: readonly number[]; score: number }>>(
  scored: readonly Start[],
  spans: readonly number[],
): readonly Start[] => {
  const starts: Start[] = [];
  const rest = [...scored].sort((a, b) => a.score - b.score);
  for (const candidate of rest) {
    const isNew = starts.every(({ x }) =>
      x.some((value, index) => Math.abs(value - candidate.x[index]!) > 0.13 * Math.max(spans[index]!, 1e-12)),
    );
    if (isNew) {
      starts.push(candidate);
      if (starts.length === startCount) {
        break;
      }
    }
  }
  return starts;
};

/**
 * Whether no point of one piece is nearer to the other than a distance, and that is certain: the larger cell of a pair is
 * halved until its ball is far enough from the other's. A piece is taken with what its trims cut off, which only makes it
 * nearer.
 */
const isApart = (whole: readonly [Cell, Cell], least: number): boolean => {
  const pending = [whole];
  for (let count = 0; count < mostCellPairs; count++) {
    const pair = pending.pop();
    if (pair === undefined) {
      return true;
    }
    const [one, other] = pair;
    const apart = distance(one.center, other.center);
    if (apart < least) {
      return false;
    }
    if (apart - one.reach - other.reach < least) {
      if (one.reach >= other.reach) {
        const [low, high] = one.halves();
        pending.push([low, other], [high, other]);
      } else {
        const [low, high] = other.halves();
        pending.push([one, low], [one, high]);
      }
    }
  }
  return pending.length === 0;
};

/** Searches one pair of pieces, a step a start; answers `best` when nothing nearer is on both. */
function* searchPair(
  a: Placed,
  b: Placed,
  { best, cells }: Readonly<{ best: NearestPoints | undefined; cells: SearchedCells }>,
): Generator<void, NearestPoints | undefined, void> {
  if (best !== undefined && isApart([wholeOf(a.piece, cells), wholeOf(b.piece, cells)], best.distance)) {
    return best;
  }
  const split = a.piece.low.length;
  const box = { low: [...a.piece.low, ...b.piece.low], high: [...a.piece.high, ...b.piece.high] };
  const spans = box.low.map((from, index) => box.high[index]! - from);
  const objective: Objective = (x) => {
    const [first, second] = [a.piece.at(x.slice(0, split)), b.piece.at(x.slice(split))];
    const apart = subtract(first.point, second.point);
    return {
      value: dot(apart, apart) / 2,
      gradient: [
        ...first.partials.map((partial) => dot(apart, partial)),
        ...second.partials.map((partial) => -dot(apart, partial)),
      ],
    };
  };
  let found = best;
  const accept = (x: readonly number[]): void => {
    const [atA, atB] = [x.slice(0, split), x.slice(split)];
    if (!a.piece.holds(atA) || !b.piece.holds(atB)) {
      return;
    }
    const points = [a.piece.at(atA).point, b.piece.at(atB).point] as const;
    const apart = distance(...points);
    if (found === undefined || apart < found.distance) {
      found = { distance: apart, points };
    }
  };
  // Each sample of the first piece with the nearest one of the second: enough starts, and few to sort.
  const scored: Array<Readonly<{ x: readonly number[]; score: number; isHeld: boolean }>> = [];
  const pairUp = (from: Placed['samples'], to: Placed['samples'], isSwapped: boolean): void => {
    for (const one of from) {
      let score = Infinity;
      let nearest: (typeof to)[number] | undefined;
      for (const other of to) {
        const apart = distance(one.point, other.point);
        if (apart < score) {
          [score, nearest] = [apart, other];
        }
      }
      if (nearest !== undefined) {
        scored.push({
          x: isSwapped ? [...nearest.at, ...one.at] : [...one.at, ...nearest.at],
          score,
          isHeld: one.isHeld && nearest.isHeld,
        });
      }
    }
  };
  pairUp(a.samples, b.samples, false);
  pairUp(b.samples, a.samples, true);
  const starts = new Set([
    ...startsOf(scored, spans),
    ...startsOf(
      scored.filter(({ isHeld }) => isHeld),
      spans,
    ),
  ]);
  for (const { x } of starts) {
    accept(minimize(objective, box, x).x);
    yield;
  }
  return found;
}

/**
 * Finds points of two shapes that are nearer than those already known, in steps far shorter than a frame.
 *
 * @param first - One shape.
 * @param second - The other, in the same frame.
 * @param search - The points already known, and the cells that the searches of many shapes share.
 * @returns The nearest points, after the steps; what was known when these shapes have none nearer.
 * @public
 */
export function* nearerSteps(
  first: MeasuredShape,
  second: MeasuredShape,
  { known, cells }: Readonly<{ known: NearestPoints | undefined; cells: SearchedCells }>,
): Generator<void, NearestPoints | undefined, void> {
  const isLarge = first.length * second.length > pairsPerStep;
  // The shapes are no farther apart than the far sides of two balls that both hold some of them.
  let atMost = known?.distance ?? Infinity;
  const present = second.filter(({ isPresent }) => isPresent);
  for (const a of first) {
    for (const b of a.isPresent ? present : []) {
      atMost = Math.min(atMost, distance(a.center, b.center) + a.radius + b.radius);
    }
    if (isLarge) {
      yield;
    }
  }
  // By how near they can be, in rows, so that only the rows looked at are sorted.
  const rows = Array.from({ length: isLarge ? pairRows : 1 }, (): Array<readonly [number, Placed, Placed]> => []);
  const rowsPerLength = atMost > 0 && atMost < Infinity ? (rows.length - 1) / atMost : 0;
  for (const a of first) {
    for (const b of second) {
      const least = Math.max(0, distance(a.center, b.center) - a.radius - b.radius);
      if (least <= atMost) {
        rows[Math.floor(least * rowsPerLength)]!.push([least, a, b]);
      }
    }
    if (isLarge) {
      yield;
    }
  }
  let best = known;
  for (const row of rows) {
    for (const [least, a, b] of row.sort(([one], [other]) => one - other)) {
      if (best !== undefined && (least >= best.distance || best.distance === 0)) {
        return best;
      }
      best = yield* searchPair(a, b, { best, cells });
      yield;
    }
  }
  return best;
}

/**
 * Finds the nearest points of two shapes, in steps far shorter than a frame.
 *
 * @param first - One shape.
 * @param second - The other, in the same frame.
 * @returns The points, after the steps; `undefined` for a shape of no pieces.
 * @public
 */
export const nearestSteps = (
  first: MeasuredShape,
  second: MeasuredShape,
): Generator<void, NearestPoints | undefined, void> =>
  nearerSteps(first, second, { known: undefined, cells: new Map() });

/**
 * The point of a shape farthest along a direction.
 *
 * @param shape - The shape.
 * @param axis - The direction.
 * @returns The point; `undefined` for a shape of no pieces.
 * @public
 */
export const farthestAlong = (shape: MeasuredShape, axis: Vector): Vector | undefined => {
  let best: Vector | undefined;
  let most = -Infinity;
  const ordered = shape
    .map((placed) => ({ placed, reach: dot(placed.center, axis) + placed.radius * Math.hypot(...axis) }))
    .sort((a, b) => b.reach - a.reach);
  for (const { placed, reach } of ordered) {
    if (reach <= most) {
      break;
    }
    const { piece, samples } = placed;
    const objective: Objective = (x) => {
      const { point, partials } = piece.at(x);
      return { value: -dot(point, axis), gradient: partials.map((partial) => -dot(partial, axis)) };
    };
    const spans = piece.low.map((from, index) => piece.high[index]! - from);
    const scored = samples.map(({ at, point, isHeld }) => ({ x: at, score: -dot(point, axis), isHeld }));
    const starts = new Set([
      ...startsOf(scored, spans),
      ...startsOf(
        scored.filter(({ isHeld }) => isHeld),
        spans,
      ),
    ]);
    for (const { x } of starts) {
      const { x: at, value } = minimize(objective, piece, x);
      if (-value > most && piece.holds(at)) {
        [most, best] = [-value, piece.at(at).point];
      }
    }
  }
  return best;
};
