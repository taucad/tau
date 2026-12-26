/**
 * Rev0 brandmark.
 *
 * A heavy pixel "R0" in black and white, pushed one cell out of the page like
 * an extruded solid. The zero carries the slash that tells it from an O. The
 * letters are Rev0's own, drawn on a grid of 25 by 15 cells with strokes three
 * cells wide. Two greys carry the sides; there is no other colour.
 *
 * Everything is traced from one grid of fine pixels, three to a cell, so the
 * depth is stepped like the letters and no edge leaves the grid.
 *
 * With `word` set it is the wordmark: the same R and zero, with an e and a v
 * between them drawn on the same grid with the same strokes.
 */
import { draw, type Drawing, type Point2D } from 'replicad';

export const defaultParams = {
  /**
   * Side of one fine pixel, in brand units. A cell is three of them. At 4.8
   * the letters are 360 wide, which leaves 76 on each side of them.
   */
  pixel: 4.8,
  /** How far the letters stand out of the page, in cells. 0 is the flat mark. */
  depth: 1,
  /**
   * Draw the tile behind the letters. Off by default, because a viewer that
   * strokes drawings shows a dark outline and hides what is inside it.
   */
  ground: false,
  /**
   * Spell the whole name, "Rev0", for places with room for it. It is twice as
   * wide as the mark, so it needs a `pixel` of 3 to stay in the brand box.
   */
  word: false,
};

/** White letters on black. */
export const palette = {
  ground: '#000000',
  letters: '#ffffff',
  right: '#9c9c9c',
  under: '#5a5a5a',
};

/** The same mark where it stands on a light ground. */
export const paletteOnLight = {
  letters: '#000000',
  right: '#6f6f6f',
  under: '#a9a9a9',
};

/** Brand coordinate system, shared with the Tau logo. */
const brandBox = 512;
/** The Tau badge's corner, so the two tiles sit side by side. */
const cornerRadius = 111;
/** Fine pixels along the side of a cell. */
const fine = 3;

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

/** The slash runs from corner to corner of the counter and joins the ring at both ends. */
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

/** The small letters of the wordmark: eleven cells tall, on the same foot as the R. */
const letterE = [
  '..######..',
  '.########.',
  '####..####',
  '###....###',
  '##########',
  '##########',
  '##########',
  '###.......',
  '####...###',
  '.#########',
  '..######..',
] as const;

const letterV = [
  '###.....###',
  '###.....###',
  '####...####',
  '.###...###.',
  '.####.####.',
  '..###.###..',
  '..#######..',
  '...#####...',
  '...#####...',
  '....###....',
  '....###....',
] as const;

/** Blank columns between the letters. */
const gap = 2;

/** Letters side by side, standing on one line. */
const setInLine = (letters: ReadonlyArray<readonly string[]>): string[] => {
  const height = Math.max(...letters.map((letter) => letter.length));
  return Array.from({ length: height }, (_, row) =>
    letters
      .map(
        (letter) =>
          letter[row - (height - letter.length)] ??
          '.'.repeat(letter[0]!.length),
      )
      .join('.'.repeat(gap)),
  );
};

const markCells = setInLine([letterR, zero]);
const wordCells = setInLine([letterR, letterE, letterV, zero]);
const cellsOf = (word: boolean): string[] => (word ? wordCells : markCells);

/** What a fine pixel shows: a letter, a side that looks right, or one that looks down. */
export type Face = 'letters' | 'right' | 'under';
const marks: Record<Face, string> = { letters: '#', right: 'r', under: 'b' };
/** What each drawing is called, in the order they are returned. */
export const faceNames: Record<Face, string> = {
  letters: 'Letters',
  right: 'Right sides',
  under: 'Undersides',
};

/** The depth in whole fine pixels. A depth below nothing is the flat mark. */
const depthSteps = (depth: number): number =>
  Math.max(0, Math.round(depth * fine));

/** Width and height of the mark in fine pixels, depth included. */
export const extent = (
  depth: number,
  word = false,
): readonly [number, number] => {
  const cells = cellsOf(word);
  return [
    cells[0]!.length * fine + depthSteps(depth),
    cells.length * fine + depthSteps(depth),
  ];
};

/**
 * The top left corner of the mark in the brand box. The letters alone are
 * centred from left to right: the eye reads them as the mark, and a side
 * counted in would push them to the left. Top to bottom, the depth counts.
 */
export const origin = (
  depth: number,
  pixel: number,
  word = false,
): readonly [number, number] => [
  (brandBox - cellsOf(word)[0]!.length * fine * pixel) / 2,
  (brandBox - extent(depth, word)[1] * pixel) / 2,
];

/**
 * The mark as fine pixels. A pixel off the letters belongs to a side when a
 * letter lies up and to the left of it, within the depth; which side depends
 * on whether it lies under that letter or beside it.
 */
const fineGrid = (depth: number, word: boolean): string[] => {
  const cells = cellsOf(word);
  const steps = depthSteps(depth);
  const [width, height] = extent(depth, word);
  const isLetter = (x: number, y: number): boolean =>
    x >= 0 &&
    y >= 0 &&
    cells[Math.floor(y / fine)]?.[Math.floor(x / fine)] === '#';

  const side = (x: number, y: number): string => {
    for (let step = 1; step <= steps; step += 1) {
      if (isLetter(x - step, y - step)) {
        // Under the nearest letter pixel is an underside; beside it, a right side.
        return isLetter(x - step + 1, y - step) ? marks.under : marks.right;
      }
    }
    return '.';
  };

  return Array.from({ length: height }, (_, y) =>
    Array.from({ length: width }, (_, x) =>
      isLetter(x, y) ? marks.letters : side(x, y),
    ).join(''),
  );
};

type Corner = readonly [column: number, row: number];

/**
 * The closed outlines around every pixel drawn with `ink`, corners only.
 * Outer outlines run clockwise on screen and holes run the other way.
 */
const outlines = (rows: readonly string[], ink: string): Corner[][] => {
  const isInk = (column: number, row: number): boolean =>
    rows[row]?.[column] === ink;
  // Pixel edges with ink on their right, by where they start. Where two
  // pixels of a face touch only at a corner, that corner starts two edges.
  const edges = new Map<string, Corner[]>();
  const add = (from: Corner, to: Corner): void => {
    const key = from.join(',');
    edges.set(key, [...(edges.get(key) ?? []), to]);
  };
  for (const [row, line] of rows.entries()) {
    for (let column = 0; column < line.length; column += 1) {
      if (!isInk(column, row)) {
        continue;
      }
      if (!isInk(column, row - 1)) {
        add([column, row], [column + 1, row]);
      }
      if (!isInk(column + 1, row)) {
        add([column + 1, row], [column + 1, row + 1]);
      }
      if (!isInk(column, row + 1)) {
        add([column + 1, row + 1], [column, row + 1]);
      }
      if (!isInk(column - 1, row)) {
        add([column, row + 1], [column, row]);
      }
    }
  }

  // At such a corner the outline turns clockwise and so stays with its own
  // pixel: pixels that meet at a corner alone are two outlines, never one.
  const turnsClockwise = (from: Corner, at: Corner, to: Corner): boolean =>
    (at[0] - from[0]) * (to[1] - at[1]) - (at[1] - from[1]) * (to[0] - at[0]) >
    0;

  /** Where the outline goes after the edge that ran from `previous` to `at`. */
  const onward = (previous: Corner, at: Corner): Corner => {
    const choices = edges.get(at.join(','))!;
    return (
      choices.find((next) => turnsClockwise(previous, at, next)) ?? choices[0]!
    );
  };

  const walked = new Set<string>();
  /** The corners of the outline that starts with one edge; none once walked. */
  const walk = (start: Corner, first: Corner): Corner[] => {
    const loop: Corner[] = [];
    let from = start;
    let to = first;
    for (
      let id = `${from.join(',')}>${to.join(',')}`;
      !walked.has(id);
      id = `${from.join(',')}>${to.join(',')}`
    ) {
      walked.add(id);
      loop.push(to);
      [from, to] = [to, onward(from, to)];
    }
    return loop;
  };

  const loops: Corner[][] = [];
  for (const [key, targets] of edges) {
    const [column, row] = key.split(',').map(Number);
    for (const first of targets) {
      const loop = walk([column!, row!], first);
      if (loop.length === 0) {
        continue;
      }
      loops.push(
        loop.filter(([x, y], index) => {
          const before = loop.at(index - 1)!;
          const after = loop[(index + 1) % loop.length]!;
          return !(
            (before[0] === x && after[0] === x) ||
            (before[1] === y && after[1] === y)
          );
        }),
      );
    }
  }
  return loops;
};

/** Twice the signed area: positive for an outer outline, negative for a hole. */
const signedArea = (loop: readonly Corner[]): number => {
  let sum = 0;
  for (const [index, [x, y]] of loop.entries()) {
    const [nextX, nextY] = loop[(index + 1) % loop.length]!;
    sum += x * nextY - nextX * y;
  }
  return sum;
};

/** Whether a point lies inside an outline, by counting crossings to its right. */
const contains = (loop: readonly Corner[], [x, y]: Corner): boolean => {
  let inside = false;
  for (const [index, [ax, ay]] of loop.entries()) {
    const [bx, by] = loop[(index + 1) % loop.length]!;
    if (ax === bx && ay > y !== by > y && ax > x) {
      inside = !inside;
    }
  }
  return inside;
};

const polygon = (points: readonly Point2D[]): Drawing => {
  const pen = draw(points[0]);
  for (const point of points.slice(1)) {
    pen.lineTo(point);
  }
  return pen.close();
};

/** The tile, drawn y-down like SVG; Replicad is y-up, so y is negated. */
const tile = (): Drawing => {
  const near = cornerRadius;
  const far = brandBox - cornerRadius;
  const inset = cornerRadius * (1 - Math.SQRT1_2);
  return draw([near, 0])
    .lineTo([far, 0])
    .threePointsArcTo([brandBox, -near], [brandBox - inset, -inset])
    .lineTo([brandBox, -far])
    .threePointsArcTo([far, -brandBox], [brandBox - inset, -(brandBox - inset)])
    .lineTo([near, -brandBox])
    .threePointsArcTo([0, -far], [inset, -(brandBox - inset)])
    .lineTo([0, -near])
    .threePointsArcTo([near, 0], [inset, -inset])
    .close();
};

export type LogoTile = {
  readonly shape: Drawing;
  readonly color: string;
  readonly name: string;
};

/**
 * The letters come first, because a viewer that shows one drawing shows the
 * first. Paint them last: the sides lie beside them, never under them.
 */
export const createRev0Logo = (p = defaultParams): LogoTile[] => {
  const { pixel, depth, word } = p;
  const grid = fineGrid(depth, word);
  const [left, top] = origin(depth, pixel, word);

  const trace = (face: Face): Drawing | undefined => {
    const loops = outlines(grid, marks[face]);
    const holes = loops.filter((loop) => signedArea(loop) < 0);
    const shapes = loops
      .filter((loop) => signedArea(loop) > 0)
      .map((outer) => {
        const drawn = (loop: readonly Corner[]): Drawing =>
          polygon(loop.map(([x, y]) => [left + x * pixel, -(top + y * pixel)]));
        let shape = drawn(outer);
        for (const hole of holes) {
          if (contains(outer, hole[0]!)) {
            shape = shape.cut(drawn(hole));
          }
        }
        return shape;
      });
    let all = shapes[0];
    for (const shape of shapes.slice(1)) {
      all = all!.fuse(shape);
    }
    return all;
  };

  const part = (face: Face): LogoTile[] => {
    const shape = trace(face);
    return shape
      ? [{ shape, color: palette[face], name: faceNames[face] }]
      : [];
  };

  return [
    ...part('letters'),
    ...part('right'),
    ...part('under'),
    ...(p.ground
      ? [{ shape: tile(), color: palette.ground, name: 'Ground' }]
      : []),
  ];
};

export default createRev0Logo;
