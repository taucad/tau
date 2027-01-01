// Timber and sheets in the sizes that shops sell. Every project has this file, and the sizes are the app's own table.
//
// const wood = timber('australasia');                                // or 'north-america', 'united-kingdom'
// const post = wood.along('z', '88 x 88', 1500, [0, 0, 0]);          // upright, its lowest corner at the origin
// const rail = wood.along('x', '90 x 45', 1800, [0, 0, 600]);        // level and on edge
// const rafter = wood.between('90 x 45', [0, 0, 1500], [900, 0, 1800], { ends: 'plumb' });
// const floor = wood.sheet(12, 1800, 900, [0, 0, 300]);
// return [{ shape: post, name: 'Post', ...treated }, { shape: floor, name: 'Floor', ...ply }];
import {
  assembleWire,
  basicFaceExtrusion,
  draw,
  makeBox,
  makeFace,
  makeLine,
  Plane,
  Vector as Vector3,
} from 'replicad';
import type { Drawing, Shape3D, Wire } from 'replicad';
import { materials } from './materials';
import type { Look } from './materials';

export type Market = 'australasia' | 'north-america' | 'united-kingdom';
export type Axis = 'x' | 'y' | 'z';
type Vector = [number, number, number];
/** How the ends of a sloping piece are cut: across it, upright as against a wall, or level as on a floor. */
export type End = 'square' | 'plumb' | 'level';
/** `timbers` has the name, the thickness, the width and the lengths of each. All in millimetres. */
export type Stock = {
  timbers: Array<[name: string, thick: number, wide: number, lengths: number[]]>;
  sheets: number[];
  sheet: [long: number, wide: number];
};

export const stock: Record<Market, Stock> = {
  /* TABLE */
};

const AXES: Record<Axis, Vector> = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
/** Which way a piece is wide when nobody says: rails and beams stand on edge, because they are stiffest so. */
const WIDE: Record<Axis, Axis> = { x: 'z', y: 'z', z: 'x' };
/** How far off a sheet's thickness may be: a 12 mm sheet is 11.5 mm in North America. */
const SHEET_SLACK = 0.7;

const dot = (a: Vector, b: Vector): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const add = (a: Vector, b: Vector, by = 1): Vector => [a[0] + b[0] * by, a[1] + b[1] * by, a[2] + b[2] * by];
const cross = (a: Vector, b: Vector): Vector => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (a: Vector): Vector => {
  const long = Math.hypot(...a);
  if (long < 1e-6) throw new Error('A piece of timber has no length, or its width runs along it');
  return [a[0] / long, a[1] / long, a[2] / long];
};
const plain = (name: string): string => name.toLowerCase().replace(/\s+/g, '');

class Timber {
  constructor(readonly market: Market) {
    if (!stock[market])
      throw new Error(`There is no timber for "${market}", only for ${Object.keys(stock).join(', ')}`);
  }

  /** The thickness and the width of a size, such as `90 x 45` or `2x4`, for working out where other pieces go. */
  size(name: string): { thick: number; wide: number; longest: number } {
    const { timbers } = stock[this.market];
    const found = timbers.find((one) => plain(one[0]) === plain(name));
    if (!found) throw new Error(`"${name}" is not sold there. There is ${timbers.map((one) => one[0]).join(', ')}`);
    return { thick: found[1], wide: found[2], longest: Math.max(...found[3]) };
  }

  /** The true thickness of a sheet that is sold as `thickness`. */
  thick(thickness: number): number {
    const { sheets } = stock[this.market];
    const best = sheets.reduce((a, b) => (Math.abs(b - thickness) < Math.abs(a - thickness) ? b : a));
    if (Math.abs(best - thickness) > SHEET_SLACK) {
      throw new Error(`Plywood of ${thickness} mm is not sold there. There is ${sheets.join(', ')} mm`);
    }
    return best;
  }

  /**
   * A piece that runs along X, Y or Z, with its lowest corner at `at`. `wide` is the axis that its width runs along: up for a
   * level piece when left out, and X for an upright one. A board that lies flat along X is wide along Y.
   */
  along(axis: Axis, size: string, length: number, at: Vector, wide: Axis = WIDE[axis]): Shape3D {
    if (wide === axis) throw new Error(`A piece along ${axis} cannot be wide along ${axis} too`);
    const { thick, wide: width } = this.fitting(size, length);
    const side = (one: Axis): number => (one === axis ? length : one === wide ? width : thick);
    return makeBox(at, add(at, [side('x'), side('y'), side('z')])) as Shape3D;
  }

  /**
   * A piece from one point to another, which are the middles of its ends: a rafter, a brace, a leg that leans. `wide` is about
   * the way its width runs, up when left out. `ends` is how both ends are cut, or each of them.
   */
  between(
    size: string,
    from: Vector,
    to: Vector,
    { wide, ends = 'square' }: { wide?: Vector; ends?: End | [End, End] } = {},
  ): Shape3D {
    const run = add(to, from, -1);
    const along = unit(run);
    const { thick, wide: width } = this.fitting(size, Math.hypot(...run));
    const rough = wide ?? (Math.abs(along[2]) > 0.99 ? AXES.x : AXES.z);
    const across = unit(add(rough, along, -dot(rough, along)));
    const through = cross(along, across);
    // The outline is drawn on the side that shows the slope, so that a slanted end is a line of it.
    const isOnEdge = Math.abs(across[2]) >= Math.abs(through[2]);
    const [up, deep, half, depth] = isOnEdge
      ? [across, through, width / 2, thick]
      : [through, across, thick / 2, width];
    const level: Vector = [along[0], along[1], 0];
    const slant = (end: End): number => {
      const facing = end === 'square' ? along : end === 'plumb' ? level : AXES.z;
      const straight = dot(along, facing);
      if (Math.abs(straight) < 0.05)
        throw new Error(`The end of a ${size} cannot be cut ${end}, because it runs that way`);
      return -dot(up, facing) / straight;
    };
    const [start, end] = typeof ends === 'string' ? [ends, ends] : ends;
    const long = Math.hypot(...run);
    const [a, b] = [slant(start) * half, slant(end) * half];
    const outline = draw([-a, -half])
      .lineTo([long - b, -half])
      .lineTo([long + b, half])
      .lineTo([a, half])
      .close();
    const facing = cross(along, up);
    return outline.sketchOnPlane(new Plane(add(from, facing, -depth / 2), along, facing)).extrude(depth) as Shape3D;
  }

  /** A sheet `long` by `wide`, lying flat on `at`, its lowest corner. In `xz` it stands along X, and in `yz` along Y. */
  sheet(thickness: number, long: number, wide: number, at: Vector, plane: 'xy' | 'xz' | 'yz' = 'xy'): Shape3D {
    const thick = this.thick(thickness);
    this.onSheet(long, wide);
    const sides: Record<string, Vector> = { xy: [long, wide, thick], xz: [long, thick, wide], yz: [thick, long, wide] };
    return makeBox(at, add(at, sides[plane])) as Shape3D;
  }

  /** A sheet of any outline, such as a gable or a wall with a doorway. `offset` is where its lower side is on the third axis. */
  panel(thickness: number, outline: Drawing, plane: 'xy' | 'xz' | 'yz', offset = 0): Shape3D {
    const thick = this.thick(thickness);
    const { width, height } = outline.boundingBox;
    this.onSheet(width, height);
    const planes: Record<string, Plane> = {
      xy: new Plane([0, 0, offset], AXES.x, AXES.z),
      // Its normal is -Y, so it is drawn on its far side.
      xz: new Plane([0, offset + thick, 0], AXES.x, [0, -1, 0]),
      yz: new Plane([offset, 0, 0], AXES.y, AXES.x),
    };
    return outline.sketchOnPlane(planes[plane]).extrude(thick) as Shape3D;
  }

  private fitting(size: string, length: number): { thick: number; wide: number } {
    const found = this.size(size);
    if (length > found.longest + 0.5) {
      console.warn(
        `A ${size} of ${Math.round(length)} mm is longer than any that is sold (${found.longest} mm). Join two over a support`,
      );
    }
    return found;
  }

  private onSheet(a: number, b: number): void {
    const [long, wide] = stock[this.market].sheet;
    if (Math.max(a, b) > long + 0.5 || Math.min(a, b) > wide + 0.5) {
      console.warn(
        `A sheet of ${Math.round(a)} by ${Math.round(b)} mm is larger than those sold (${long} by ${wide} mm). Join two over a support`,
      );
    }
  }
}

/** The timber that is sold in one part of the world. */
export const timber = (market: Market): Timber => new Timber(market);

/** How many boards cover `length`, and how far apart they begin, when each is `wide` with about `gap` between them. */
export const spread = (length: number, wide: number, gap = 0): { count: number; step: number } => {
  const count = Math.max(1, Math.floor((length + gap) / (wide + gap) + 1e-6));
  return { count, step: count > 1 ? (length - wide) / (count - 1) : 0 };
};

/**
 * Wire netting, `long` by `high`, with its lowest corner at `at`, 2 mm thick. Give it `...netted`. Its wires are drawn `step` apart.
 * What is bought may be finer, but thousands of openings would make the model slow, so say the true size in its name.
 */
export const netting = (
  long: number,
  high: number,
  at: Vector,
  plane: 'xz' | 'yz' | 'xy' = 'xz',
  step = 50,
): Shape3D => {
  const wire = 2;
  const turn = (u: number, v: number, w = 0): Vector =>
    plane === 'xz' ? [u, w, v] : plane === 'yz' ? [w, u, v] : [u, v, w];
  const ring = (u: number, v: number, right: number, up: number): Wire => {
    const [a, b, c, d] = [turn(u, v), turn(right, v), turn(right, up), turn(u, up)];
    return assembleWire([makeLine(a, b), makeLine(b, c), makeLine(c, d), makeLine(d, a)]);
  };
  const [columns, rows] = [Math.max(1, Math.round(long / step)), Math.max(1, Math.round(high / step))];
  const [across, up] = [(long - wire) / columns, (high - wire) / rows];
  // The other way round than the edge, which is what makes them openings.
  const openings = Array.from({ length: columns * rows }, (_, i) => {
    const [u, v] = [(i % columns) * across, Math.floor(i / columns) * up];
    return ring(u + across, v + wire, u + wire, v + up);
  });
  const sheet = makeFace(ring(0, 0, long, high), openings);
  return basicFaceExtrusion(sheet, new Vector3(turn(0, 0, wire))).translate(at) as Shape3D;
};

type Wood = Look & { made: 'woodworking' };
const wooden = (id: keyof typeof materials, color?: string): Wood => ({
  ...materials[id],
  ...(color ? { color } : {}),
  made: 'woodworking',
});
/** Pine as it comes, pine that is treated for outdoors, cedar, and plywood. */
export const pine = wooden('pine-radiata');
export const treated = wooden('pine-radiata', '#b9b184');
export const cedar = wooden('cedar');
export const ply = wooden('plywood-pine');
/** Painted or stained wood. */
export const stained = (color: string, base: Look = pine): Wood => ({
  ...base,
  color,
  roughness: 0.7,
  made: 'woodworking',
});
/** Galvanised netting. */
export const netted: Look & { made: 'bought' } = {
  ...materials['steel-s235'],
  color: '#b9bec2',
  roughness: 0.45,
  made: 'bought',
};
