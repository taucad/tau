/**
 * A plate with the Rev0 wordmark on it, made to be 3D printed.
 *
 * The mark has three tones, and each stands at its own height: undersides
 * lowest, right sides above them, letters on top. Every step is a full slab
 * under the next, so a printer with one nozzle makes all the colours by
 * changing filament at three heights.
 */
import {
  draw,
  drawRoundedRectangle,
  makeCompound,
  type Drawing,
  type Shape3D,
} from 'replicad';
import {
  clearColumn,
  markSize,
  outlinesFrom,
  type Corner,
  type Level,
} from './wordmark.js';

export const defaultParams = {
  /**
   * Width of the plate. Its height follows from the mark and the margin. At 250
   * it lies flat on a 256 mm bed in one piece.
   */
  width: 250,
  /** Clear space between the mark and each of the four edges. */
  margin: 12.5,
  cornerRadius: 10,
  thickness: 4,
  /** Height of the undersides and of the right sides, each above the last. */
  sideStep: 0.6,
  /** Height of the letters above their right sides. */
  letterStep: 1.2,
  /** Two halves with keys, for a bed shorter than the plate. */
  halves: false,
  /** Space between the halves when they are laid out to print. */
  spacing: 10,
  /** Gap on every side of a key in its pocket. */
  keyClearance: 0.15,
};

const colors = {
  plate: '#ffffff',
  under: '#a9a9a9',
  right: '#6f6f6f',
  letters: '#000000',
};

/** A key is a bow tie: wide at both ends, so the halves cannot pull apart. */
const key = { length: 28, end: 14, waist: 7, thickness: 2.2 };

export type PlatePart = {
  readonly shape: Shape3D;
  readonly name: string;
  readonly color: string;
};

const drawKey = (clearance: number): Drawing => {
  const x = key.length / 2 + clearance;
  const end = key.end / 2 + clearance;
  const waist = key.waist / 2 + clearance;
  return draw([-x, -end])
    .lineTo([0, -waist])
    .lineTo([x, -end])
    .lineTo([x, end])
    .lineTo([0, waist])
    .lineTo([-x, end])
    .close();
};

const extrude = (drawing: Drawing, from: number, height: number): Shape3D =>
  drawing.sketchOnPlane('XY', from).extrude(height);

/** Positive for an outer outline, negative for a hole. */
const signedArea = (loop: readonly Corner[]): number => {
  let sum = 0;
  for (const [index, [x, y]] of loop.entries()) {
    const [nextX, nextY] = loop[(index + 1) % loop.length]!;
    sum += x * nextY - nextX * y;
  }
  return sum;
};

/** Whether a point lies inside an outline, by counting crossings to its right. */
const contains = (loop: readonly Corner[], [x, y]: Corner): boolean =>
  loop.filter(([ax, ay], index) => {
    const [bx, by] = loop[(index + 1) % loop.length]!;
    return ax === bx && ay > y !== by > y && ax > x;
  }).length %
    2 ===
  1;

export default function main(p = defaultParams): PlatePart[] {
  const markWidth = p.width - 2 * p.margin;
  const pixel = markWidth / markSize.width;
  const markHeight = markSize.height * pixel;
  const plateHeight = markHeight + 2 * p.margin;
  if (markWidth <= 0) {
    throw new Error('The margin leaves no room for the wordmark.');
  }

  const cutAt = clearColumn * pixel - markWidth / 2;
  /** Moves a shape with the half it belongs to. */
  const place = (shape: Shape3D, isRight: boolean): Shape3D =>
    p.halves
      ? shape.translate(((isRight ? 1 : -1) * p.spacing) / 2, 0, 0)
      : shape;

  const drawLoop = (loop: readonly Corner[]): Drawing => {
    const [first, ...rest] = loop.map(([x, y]): [number, number] => [
      x * pixel - markWidth / 2,
      markHeight / 2 - y * pixel,
    ]);
    const pen = draw(first);
    for (const point of rest) {
      pen.lineTo(point);
    }
    return pen.close();
  };

  /** Everything that stands at `level` or higher, one solid for each island. */
  const slab = (
    level: Exclude<Level, 0>,
    from: number,
    height: number,
  ): Shape3D => {
    const loops = outlinesFrom(level);
    const holes = loops.filter((loop) => signedArea(loop) < 0);
    const islands = loops
      .filter((loop) => signedArea(loop) > 0)
      .map((outer) => {
        let drawing = drawLoop(outer);
        for (const hole of holes) {
          if (contains(outer, hole[0]!)) {
            drawing = drawing.cut(drawLoop(hole));
          }
        }
        return place(
          extrude(drawing, from, height),
          outer[0]![0] > clearColumn,
        );
      });
    return makeCompound(islands) as Shape3D;
  };

  const plate = extrude(
    drawRoundedRectangle(p.width, plateHeight, p.cornerRadius),
    0,
    p.thickness,
  );

  const plates: PlatePart[] = [];
  const keys: PlatePart[] = [];
  if (p.halves) {
    // The pockets are in the back, a little deeper than the keys, so the
    // front shows only a hairline between two letters.
    const pocketDepth = key.thickness + 0.2;
    if (p.thickness < pocketDepth + 1) {
      throw new Error('The plate is too thin for the keys behind it.');
    }
    const keyOffset = plateHeight / 4;
    let body = plate;
    for (const y of [-keyOffset, keyOffset]) {
      const pocket = drawKey(p.keyClearance).translate(cutAt, y);
      body = body.cut(extrude(pocket, 0, pocketDepth));
    }
    for (const isRight of [false, true]) {
      const side = drawRoundedRectangle(p.width, plateHeight * 2).translate(
        cutAt + ((isRight ? 1 : -1) * p.width) / 2,
        0,
      );
      plates.push({
        shape: place(
          body.clone().intersect(extrude(side, 0, p.thickness)),
          isRight,
        ),
        name: isRight ? 'Right plate' : 'Left plate',
        color: colors.plate,
      });
    }
    for (const [index, x] of [-1, 1].entries()) {
      keys.push({
        shape: extrude(
          drawKey(0).translate(x * key.length, -plateHeight / 2 - key.end),
          0,
          key.thickness,
        ),
        name: `Key ${index + 1}`,
        color: colors.plate,
      });
    }
  } else {
    plates.push({ shape: plate, name: 'Plate', color: colors.plate });
  }

  const right = p.thickness + p.sideStep;
  const letters = right + p.sideStep;
  return [
    ...plates,
    {
      shape: slab(1, p.thickness, p.sideStep),
      name: 'Undersides',
      color: colors.under,
    },
    {
      shape: slab(2, right, p.sideStep),
      name: 'Right sides',
      color: colors.right,
    },
    {
      shape: slab(3, letters, p.letterStep),
      name: 'Letters',
      color: colors.letters,
    },
    ...keys,
  ];
}
