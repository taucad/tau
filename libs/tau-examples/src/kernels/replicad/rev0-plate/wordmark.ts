/**
 * The Rev0 wordmark as outlines on a grid of fine pixels, three to a cell.
 *
 * The letters and the way their sides are found are those of the `rev0-logo`
 * example, which owns the brand. They are repeated here because a project
 * holds only its own files.
 */

/** `#` is ink. */
const letterR = [
  '########...',
  '#########..',
  '##########.',
  '###....####',
  '###.....###',
  '###.....###',
  '###....####',
  '##########.',
  '#########..',
  '########...',
  '###.####...',
  '###..####..',
  '###...####.',
  '###....####',
  '###.....###',
] as const;

const letterE = [
  '..#######..',
  '.#########.',
  '.#########.',
  '####...####',
  '###.....###',
  '###.....###',
  '###########',
  '###########',
  '###########',
  '###........',
  '###........',
  '####....###',
  '.##########',
  '.#########.',
  '..#######..',
] as const;

const letterV = [
  '###.....###',
  '###.....###',
  '###.....###',
  '###.....###',
  '####...####',
  '.###...###.',
  '.###...###.',
  '.####.####.',
  '..###.###..',
  '..###.###..',
  '..#######..',
  '...#####...',
  '...#####...',
  '....###....',
  '....###....',
] as const;

const zero = [
  '...######...',
  '.##########.',
  '.##########.',
  '####...#####',
  '###....#####',
  '###...##.###',
  '###...##.###',
  '###..##..###',
  '###.##...###',
  '###.##...###',
  '#####....###',
  '#####...####',
  '.##########.',
  '.##########.',
  '...######...',
] as const;

/** Blank columns between the letters. */
const gap = 2;
/** Fine pixels along the side of a cell, and how far the letters stand out. */
const fine = 3;
/** How far two corners that touch are cut back, in fine pixels. */
const pinch = 0.1;

const cells = letterR.map((_, row) =>
  [letterR, letterE, letterV, zero]
    .map((letter) => letter[row]!)
    .join('.'.repeat(gap)),
);

/** Size of the whole mark in fine pixels, the sides of the letters included. */
export const markSize = {
  width: (cells[0]!.length + 1) * fine,
  height: (cells.length + 1) * fine,
};

/** Middle of the clear strip between the e and the v, where the plate can be cut. */
export const clearColumn =
  (letterR[0].length + gap + letterE[0].length + 1.5) * fine;

/** How high a fine pixel stands: the plate, an underside, a right side, a letter. */
export type Level = 0 | 1 | 2 | 3;

const isLetter = (x: number, y: number): boolean =>
  x >= 0 &&
  y >= 0 &&
  cells[Math.floor(y / fine)]?.[Math.floor(x / fine)] === '#';

const levelAt = (x: number, y: number): Level => {
  if (isLetter(x, y)) {
    return 3;
  }
  for (let step = 1; step <= fine; step += 1) {
    if (isLetter(x - step, y - step)) {
      return isLetter(x - step + 1, y - step) ? 1 : 2;
    }
  }
  return 0;
};

export type Corner = readonly [column: number, row: number];

/**
 * The closed outlines around every fine pixel that stands at `level` or
 * higher. Rows run down the page; outer outlines run clockwise on it and
 * holes the other way.
 */
export const outlinesFrom = (level: Exclude<Level, 0>): Corner[][] => {
  const isIn = (x: number, y: number): boolean => levelAt(x, y) >= level;
  const edges = new Map<string, Corner[]>();
  const add = (from: Corner, to: Corner): void => {
    const key = from.join(',');
    edges.set(key, [...(edges.get(key) ?? []), to]);
  };
  for (let y = 0; y < markSize.height; y += 1) {
    for (let x = 0; x < markSize.width; x += 1) {
      if (!isIn(x, y)) {
        continue;
      }
      if (!isIn(x, y - 1)) {
        add([x, y], [x + 1, y]);
      }
      if (!isIn(x + 1, y)) {
        add([x + 1, y], [x + 1, y + 1]);
      }
      if (!isIn(x, y + 1)) {
        add([x + 1, y + 1], [x, y + 1]);
      }
      if (!isIn(x - 1, y)) {
        add([x, y + 1], [x, y]);
      }
    }
  }

  const loops: Corner[][] = [];
  while (edges.size > 0) {
    const [key] = edges.keys();
    const start = key!.split(',').map(Number) as [number, number];
    const loop: Corner[] = [];
    let at: Corner = start;
    let heading: Corner = [0, 0];
    do {
      const from = at;
      const before = heading;
      const choices = edges.get(from.join(','))!;
      // Where two pixels touch only at a corner, turning clockwise stays with
      // the same pixel.
      const isPinched = choices.length > 1;
      const turn = choices.findIndex(
        ([x, y]) => before[0] * (y - from[1]) - before[1] * (x - from[0]) > 0,
      );
      const [next] = choices.splice(Math.max(turn, 0), 1);
      if (choices.length === 0) {
        edges.delete(from.join(','));
      }
      at = next!;
      heading = [at[0] - from[0], at[1] - from[1]];
      if (isPinched) {
        // Solids that share one edge cannot be printed reliably, so both
        // corners are cut back by a hair and the solid no longer meets itself.
        loop.push(
          [from[0] - before[0] * pinch, from[1] - before[1] * pinch],
          [from[0] + heading[0] * pinch, from[1] + heading[1] * pinch],
        );
      } else if (heading[0] !== before[0] || heading[1] !== before[1]) {
        loop.push(from);
      }
    } while (at[0] !== start[0] || at[1] !== start[1]);
    // The walk may begin part of the way along a straight edge.
    if (loop[0]![0] === loop[1]![0] && loop[0]![0] === loop.at(-1)![0]) {
      loop.shift();
    } else if (loop[0]![1] === loop[1]![1] && loop[0]![1] === loop.at(-1)![1]) {
      loop.shift();
    }
    loops.push(loop);
  }
  return loops;
};
