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
 */
import { draw, type Drawing, type Point2D } from 'replicad';

export const defaultParams = {
  /**
   * Side of one fine pixel, in brand units. A cell is three of them. At 5
   * every edge lands on a whole pixel of a 1024 px app icon.
   */
  pixel: 5,
  /** How far the letters stand out of the page, in cells. 0 is the flat mark. */
  depth: 1,
  /**
   * Draw the tile behind the letters. Off by default, because a viewer that
   * strokes drawings shows a dark outline and hides what is inside it.
   */
  ground: false,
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

/** Blank columns between the letters. */
const gap = 2;
const cells = letterR.map((row, index) => row + '.'.repeat(gap) + zero[index]);

/** What a fine pixel shows: a letter, a side that looks right, or one that looks down. */
export type Face = 'letters' | 'right' | 'under';
const marks: Record<Face, string> = { letters: '#', right: 'r', under: 'b' };
/** What each drawing is called, in the order they are returned. */
export const faceNames: Record<Face, string> = {
  letters: 'Letters',
  right: 'Right sides',
  under: 'Undersides',
};

/** Width and height of the mark in fine pixels, depth included. */
export const extent = (depth: number): readonly [number, number] => [
  cells[0]!.length * fine + Math.round(depth * fine),
  cells.length * fine + Math.round(depth * fine),
];

/**
 * The mark as fine pixels. A pixel off the letters belongs to a side when a
 * letter lies up and to the left of it, within the depth; which side depends
 * on whether it lies under that letter or beside it.
 */
const fineGrid = (depth: number): string[] => {
  const steps = Math.round(depth * fine);
  const [width, height] = extent(depth);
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
  // Pixel edges with ink on their right, keyed by where they start. No two
  // pixels of one face touch only at a corner, so a start has one edge.
  const edges = new Map<string, Corner>();
  for (const [row, line] of rows.entries()) {
    for (let column = 0; column < line.length; column += 1) {
      if (!isInk(column, row)) {
        continue;
      }
      if (!isInk(column, row - 1)) {
        edges.set(`${column},${row}`, [column + 1, row]);
      }
      if (!isInk(column + 1, row)) {
        edges.set(`${column + 1},${row}`, [column + 1, row + 1]);
      }
      if (!isInk(column, row + 1)) {
        edges.set(`${column + 1},${row + 1}`, [column, row + 1]);
      }
      if (!isInk(column - 1, row)) {
        edges.set(`${column},${row + 1}`, [column, row]);
      }
    }
  }

  const loops: Corner[][] = [];
  while (edges.size > 0) {
    const [start] = edges.keys();
    const loop: Corner[] = [];
    for (let key = start!, next = edges.get(key); next; ) {
      edges.delete(key);
      loop.push(next);
      key = next.join(',');
      next = edges.get(key);
    }
    loops.push(
      loop.filter(([column, row], index) => {
        const before = loop.at(index - 1)!;
        const after = loop[(index + 1) % loop.length]!;
        return !(
          (before[0] === column && after[0] === column) ||
          (before[1] === row && after[1] === row)
        );
      }),
    );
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
  const { pixel, depth } = p;
  const grid = fineGrid(depth);
  const [width, height] = extent(depth);
  const left = (brandBox - width * pixel) / 2;
  const top = (brandBox - height * pixel) / 2;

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
