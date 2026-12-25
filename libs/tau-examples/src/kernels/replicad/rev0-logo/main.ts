/**
 * Rev0 brandmark.
 *
 * "R0" on a pixel grid, with the slash that tells a zero from an O picked out
 * in Tau's teal. The letterforms are Geist Pixel Square, read cell by cell,
 * with one pixel added where the R's bowl and leg would otherwise meet at a
 * bare corner. The slash is six blocks of two by two pixels, each one pixel
 * left of the block above it.
 */
import { draw, type Drawing, type Point2D } from 'replicad';

export const defaultParams = {
  /**
   * Side of one pixel, in brand units. At 13 every edge also lands on a whole
   * pixel of a 1024 px app icon.
   */
  pixel: 13,
  /** Blank columns between the letters. */
  gap: 2,
  /**
   * Draw the tile behind the letters. Off by default, because a viewer that
   * strokes drawings shows a dark outline and hides what is inside it.
   */
  ground: false,
};

export const palette = {
  ground: '#0d0f0f',
  letters: '#ffffff',
  slash: '#1fc0a0',
};

/** Brand coordinate system, shared with the Tau logo. */
const brandBox = 512;
/** The Tau badge's corner, so the two tiles sit side by side. */
const cornerRadius = 111;

/** `#` is a letter pixel and `/` a slash pixel. */
const letterR = [
  '#########....',
  '###########..',
  '##.......###.',
  '##........###',
  '##.........##',
  '##.........##',
  '##.........##',
  '##........##.',
  '##.......##..',
  '##########...',
  '###########..',
  '##.......###.',
  '##........###',
  '##.........##',
  '##.........##',
  '##.........##',
  '##.........##',
  '##.........##',
  '##.........##',
] as const;

const zero = [
  '....#####....',
  '..#########..',
  '..##.....##..',
  '.##......###.',
  '.##.....//##.',
  '##......//.##',
  '##.....//..##',
  '##.....//..##',
  '##....//...##',
  '##....//...##',
  '##...//....##',
  '##...//....##',
  '##..//.....##',
  '##..//.....##',
  '.##//.....##.',
  '.##//.....##.',
  '..##.....##..',
  '..#########..',
  '....#####....',
] as const;

type Corner = readonly [column: number, row: number];

/**
 * The closed outlines around every pixel drawn with `ink`, corners only.
 * Outer outlines run clockwise on screen and holes run the other way.
 */
const outlines = (rows: readonly string[], ink: string): Corner[][] => {
  const isInk = (column: number, row: number): boolean =>
    rows[row]?.[column] === ink;
  // Pixel edges with ink on their right, keyed by where they start.
  const edges = new Map<string, Corner>();
  for (const [row, cells] of rows.entries()) {
    for (let column = 0; column < cells.length; column += 1) {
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

export const createRev0Logo = (p = defaultParams): LogoTile[] => {
  const { pixel } = p;
  const columns = letterR[0].length + p.gap + zero[0].length;
  const left = (brandBox - columns * pixel) / 2;
  const top = (brandBox - zero.length * pixel) / 2;

  const trace = (
    rows: readonly string[],
    ink: string,
    column: number,
  ): Drawing => {
    const loops = outlines(rows, ink).toSorted(
      (a, b) => signedArea(b) - signedArea(a),
    );
    const [outer, ...holes] = loops.map((loop) =>
      polygon(
        loop.map(([x, y]) => [left + (column + x) * pixel, -(top + y * pixel)]),
      ),
    );
    let shape = outer!;
    for (const hole of holes) {
      shape = shape.cut(hole);
    }
    return shape;
  };

  const zeroColumn = letterR[0].length + p.gap;
  return [
    ...(p.ground
      ? [{ shape: tile(), color: palette.ground, name: 'Ground' }]
      : []),
    {
      shape: trace(letterR, '#', 0).fuse(trace(zero, '#', zeroColumn)),
      color: palette.letters,
      name: 'Letters',
    },
    {
      shape: trace(zero, '/', zeroColumn),
      color: palette.slash,
      name: 'Slash',
    },
  ];
};

export default createRev0Logo;
