// Sheet metal: one flat blank, cut and then bent. Every project has this file.
//
// const metal = sheetMetal({ thickness: 1.5 });
// const floor = metal.base(120, 80);
// const wall = floor.flange('+y', { height: 30 });
// wall.hole({ along: 0, height: 18, diameter: 5 });
// return { shape: metal.shape(), name: 'Bracket', flat: metal };
//
// All sizes are outside sizes of the bent part, in millimetres. The base lies on Z = 0 and is centred.
import { draw, drawCircle, drawRectangle, FaceFinder, measureVolume, Plane } from 'replicad';
import type { Drawing, Face, Shape3D } from 'replicad';

type Vector = [number, number, number];
type Point = [number, number];
/** A face of the sheet: `u` runs along the bend, `v` away from it and `w` out of the side that faces up. Left-handed. */
type Frame = { at: Vector; u: Vector; v: Vector; w: Vector };
type Edge = '+x' | '-x' | '+y' | '-y';

export type Stock = {
  thickness: number;
  /** Inside radius of every bend. As much as the thickness when left out, which suits steel and soft aluminium. */
  radius?: number;
  /** Where in the thickness the sheet neither stretches nor shrinks, from the inside. Ask the workshop for theirs. */
  k?: number;
  /** 1 is bent, 0 is the flat blank as it is cut. Between them the sheet is on its way. */
  fold?: number;
  /** Between two walls that meet in a corner. */
  gap?: number;
};
export type Bend = {
  /** From the outer face of the sheet it is bent from, to its own end. */
  height: number;
  /** How far it is turned out of the flat. */
  angle?: number;
  /** Shorter than its edge: how wide, and how far its middle is from the middle of the edge. */
  width?: number;
  offset?: number;
  /** `up` is the way the base faces, which on a wall is inwards. */
  to?: 'up' | 'down';
  radius?: number;
  /** Rounds the two corners at its own end, when nothing is bent from there. */
  corner?: number;
};
/** The part as it is cut, seen from the side that faces up, and the middle of each bend on it. */
export type Pattern = { face: Face; thickness: number; bends: Crease[] };
export type Crease = { from: Point; to: Point; up: boolean; angle: number; radius: number };
export type Hole = { diameter: number; along?: number; height?: number; x?: number; y?: number };

const add = (a: Vector, b: Vector, by = 1): Vector => [a[0] + b[0] * by, a[1] + b[1] * by, a[2] + b[2] * by];
const turned = (a: Vector, b: Vector, by: number): Vector => {
  const [c, s] = [Math.cos(by), Math.sin(by)];
  return [a[0] * c + b[0] * s, a[1] * c + b[1] * s, a[2] * c + b[2] * s];
};
/** What is drawn with `u` to the right and `v` up, as thick as the sheet. */
const sheet = ({ at, u, w }: Frame, drawing: Drawing, thickness: number): Shape3D =>
  drawing.sketchOnPlane(new Plane(add(at, w, thickness), u, [-w[0], -w[1], -w[2]])).extrude(thickness) as Shape3D;
const round = (n: number): number => Math.round(n * 100) / 100;

class Bent {
  readonly cuts: Array<{ drawing: Drawing; at: Point }> = [];
  readonly holes: Array<{ at: Point; radius: number }> = [];
  next?: Bent;
  /** At both ends: how much further it reaches than its bend, whether another wall meets it there, and whether it is cut
   * at 45 degrees to leave that one's lip its half of the corner. */
  reach: Point = [0, 0];
  meets: [boolean, boolean] = [false, false];
  leans: [boolean, boolean] = [false, false];
  readonly radius: number;
  readonly angle: number;
  /** From the end of the sheet as drawn to where the bend begins, and the same along the new wall. */
  readonly setback: number;
  constructor(
    readonly metal: SheetMetal,
    readonly name: string,
    readonly bend: Bend,
    /** 1 when `along` runs the way `u` does. */
    readonly way: number,
  ) {
    this.radius = bend.radius ?? metal.radius;
    this.angle = bend.angle ?? 90;
    if (!(this.angle > 0 && this.angle <= 180)) {
      throw new Error(`${name}: a bend turns by more than 0 and at most 180 degrees`);
    }
    const outside = this.radius + metal.thickness;
    this.setback = this.angle > 90 ? outside : outside * Math.tan((this.angle * Math.PI) / 360);
    if (bend.height - this.setback < 3 * metal.thickness) {
      metal.warn(
        `${name} is ${round(bend.height)} mm high. A press brake cannot hold less than ${round(this.setback + 3 * metal.thickness)} mm here`,
      );
    }
    if (this.angle < 179 && this.radius < metal.thickness / 2) {
      metal.warn(`${name} is bent tighter than half the thickness, and may crack`);
    }
  }

  /** A round hole. `along` is from the middle of the wall, towards +X or +Y, and `height` from the base's outer face. */
  hole({ diameter, along = 0, height = 0 }: Hole): this {
    this.metal.fits(this.name, diameter);
    const v = height - this.setback;
    if (v - diameter / 2 < 1.5 * this.metal.thickness) {
      this.metal.warn(
        `${this.name}: the hole at height ${round(height)} is so near the bend that it will stretch. Put it at ${round(this.setback + 1.5 * this.metal.thickness + diameter / 2)} mm or higher, or make it smaller`,
      );
    }
    if (height + diameter / 2 + this.metal.thickness > this.bend.height) {
      this.metal.warn(`${this.name}: the hole at height ${round(height)} is too near the edge`);
    }
    this.holes.push({ at: [along * this.way, v], radius: diameter / 2 });
    return this;
  }

  /** Any outline, drawn as somebody sees it who has `along` to the right and `height` up. */
  cut(drawing: Drawing, { along = 0, height = 0 }: { along?: number; height?: number } = {}): this {
    this.cuts.push({
      drawing: this.way < 0 ? drawing.mirror([0, 1], [0, 0], 'plane') : drawing,
      at: [along * this.way, height - this.setback],
    });
    return this;
  }

  /** Bend its end once more, for a lip or a return. */
  flange(bend: Bend): Bent {
    if (this.next) {
      throw new Error(`${this.name} already has something at its end`);
    }
    this.next = new Bent(this.metal, `the lip on ${this.name}`, bend, this.way);
    return this.next;
  }

  /** Fold its end flat onto itself, which makes a safe and stiff edge. */
  hem({
    height,
    gap = this.metal.thickness / 2,
    to = 'up',
  }: { height?: number; gap?: number; to?: 'up' | 'down' } = {}): this {
    const t = this.metal.thickness;
    this.flange({ height: height ?? gap / 2 + 5 * t, angle: 180, radius: gap / 2, to });
    return this;
  }
}

class Base {
  readonly walls: Array<{ edge: number; bent: Bent }> = [];
  readonly cuts: Drawing[] = [];
  constructor(
    readonly metal: SheetMetal,
    readonly points: Point[],
    readonly corner: number,
    readonly names: string[],
  ) {}

  private side(edge: Edge | number): number {
    const found = typeof edge === 'number' ? edge : this.names.indexOf(edge);
    if (found < 0 || found >= this.points.length) {
      throw new Error(`The base has no edge ${String(edge)}. It has ${this.names.join(', ')}`);
    }
    return found;
  }

  /** Bend a wall up, or down, from an edge. An edge can have several that are narrower than it. */
  flange(edge: Edge | number, bend: Bend): Bent {
    const side = this.side(edge);
    if (this.walls.some((wall) => wall.edge === side && !(wall.bent.bend.width && bend.width))) {
      throw new Error(`The edge ${this.names[side]} already has a wall. Give both a width and an offset`);
    }
    const [a, b] = this.ends(side);
    const way = b[0] - a[0] + (b[1] - a[1]) < -1e-9 ? -1 : 1;
    const bent = new Bent(this.metal, `the wall at ${this.names[side]}`, bend, way);
    this.walls.push({ edge: side, bent });
    return bent;
  }

  hole({ diameter, x = 0, y = 0 }: Hole): this {
    this.metal.fits('the base', diameter);
    for (const { edge, bent } of this.walls) {
      const [a, b] = this.ends(edge);
      const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const inside = ((b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0])) / long;
      if (inside - bent.setback - diameter / 2 < 1.5 * this.metal.thickness) {
        this.metal.warn(
          `the base: the hole at (${round(x)}, ${round(y)}) is so near the bend at ${this.names[edge]} that it will stretch`,
        );
      }
    }
    this.cuts.push(drawCircle(diameter / 2).translate(x, y));
    return this;
  }

  cut(drawing: Drawing, { x = 0, y = 0 }: { x?: number; y?: number } = {}): this {
    this.cuts.push(drawing.translate(x, y));
    return this;
  }

  ends(edge: number): [Point, Point] {
    return [this.points[edge], this.points[(edge + 1) % this.points.length]];
  }

  /** How far each whole edge moves in, to leave the room its bend takes. */
  private inset(edge: number): number {
    const wall = this.walls.find((one) => one.edge === edge && !one.bent.bend.width);
    return wall ? wall.bent.setback : 0;
  }

  /** The base without the room of its bends. */
  private inner(): Point[] {
    const count = this.points.length;
    const lines = this.points.map((_, edge) => {
      const [a, b] = this.ends(edge);
      const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const u: Point = [(b[0] - a[0]) / long, (b[1] - a[1]) / long];
      const by = this.inset(edge);
      return { at: [a[0] - u[1] * by, a[1] + u[0] * by] as Point, u };
    });
    return this.points.map((_, edge) => {
      const [p, q] = [lines[(edge + count - 1) % count], lines[edge]];
      const cross = p.u[0] * q.u[1] - p.u[1] * q.u[0];
      const t = ((q.at[0] - p.at[0]) * q.u[1] - (q.at[1] - p.at[1]) * q.u[0]) / cross;
      return [p.at[0] + p.u[0] * t, p.at[1] + p.u[1] * t];
    });
  }

  /** @internal */
  build(): { base: Shape3D; pieces: Shape3D[] } {
    const { metal, points } = this;
    const count = points.length;
    const inner = this.inner();
    const bare = (corner: number) => this.inset(corner) === 0 && this.inset((corner + count - 1) % count) === 0;
    const start = inner.findIndex((_, corner) => !(this.corner > 0 && bare(corner)));
    const from = Math.max(start, 0);
    let pen = draw(inner[from]);
    for (let i = 1; i < count; i++) {
      const corner = (from + i) % count;
      pen = pen.lineTo(inner[corner]);
      if (this.corner > 0 && bare(corner)) {
        pen = pen.customCorner(this.corner);
      }
    }
    let outline = start < 0 ? pen.closeWithCustomCorner(this.corner) : pen.close();
    const pieces: Shape3D[] = [];
    for (const { edge, bent } of this.walls) {
      const [a, b] = this.ends(edge);
      const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const u: Vector = [(b[0] - a[0]) / long, (b[1] - a[1]) / long, 0];
      const v: Vector = [u[1], -u[0], 0];
      const middle: Vector = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, 0];
      let range: Point;
      if (bent.bend.width) {
        const at = (bent.bend.offset ?? 0) * bent.way;
        range = [at - bent.bend.width / 2, at + bent.bend.width / 2];
        // Without a slit beside it the sheet would tear where the bend ends.
        const slit = metal.thickness;
        const deep = bent.setback;
        const notch = drawRectangle(bent.bend.width + 2 * slit, deep + 1)
          .translate(at, deep / 2 - 0.5)
          .rotate((Math.atan2(u[1], u[0]) * 180) / Math.PI)
          .translate(middle[0], middle[1]);
        outline = outline.cut(notch);
      } else {
        const along = (p: Point) => (p[0] - middle[0]) * u[0] + (p[1] - middle[1]) * u[1];
        range = [along(inner[edge]), along(inner[(edge + 1) % count])];
        for (const end of [0, 1]) {
          const beside = this.walls.find(
            (one) => one.edge === (edge + (end ? 1 : count - 1)) % count && !one.bent.bend.width,
          )?.bent;
          if (
            beside &&
            beside.angle === 90 &&
            bent.angle === 90 &&
            (beside.bend.to ?? 'up') === (bent.bend.to ?? 'up')
          ) {
            bent.reach[end] = beside.setback - metal.thickness - metal.gap;
            bent.meets[end] = true;
          }
        }
      }
      const at = add(middle, v, -bent.setback);
      metal.bend(bent, { at, u, v, w: [0, 0, 1] }, range, pieces);
    }
    if (this.cuts.length > 0) {
      outline = this.cuts.reduce((rest, cut) => rest.cut(cut), outline);
    }
    return { base: outline.sketchOnPlane('XY').extrude(metal.thickness) as Shape3D, pieces };
  }
}

class SheetMetal {
  readonly thickness: number;
  readonly radius: number;
  readonly k: number;
  private fold: number;
  readonly gap: number;
  private floor?: Base;
  private creases: Crease[] = [];
  private readonly said = new Set<string>();
  constructor({ thickness, radius = thickness, k = 0.44, fold = 1, gap = 0.3 }: Stock) {
    if (!(thickness > 0 && radius > 0)) {
      throw new Error('Sheet metal needs a thickness and a bend radius above 0');
    }
    [this.thickness, this.radius, this.k, this.fold, this.gap] = [
      thickness,
      radius,
      k,
      Math.min(1, Math.max(0, fold)),
      gap,
    ];
  }

  /** A rectangle, or any outline as corners in order, counter-clockwise. Those have edges by number: 0 begins at the first. */
  base(width: number, depth: number, corner?: number): Base;
  base(points: Point[], corner?: number): Base;
  base(first: number | Point[], second = 0, third = 0): Base {
    if (this.floor) {
      throw new Error('A sheet has one base. Make another with sheetMetal()');
    }
    if (typeof first === 'number') {
      const [x, y] = [first / 2, second / 2];
      const points: Point[] = [
        [-x, -y],
        [x, -y],
        [x, y],
        [-x, y],
      ];
      this.floor = new Base(this, points, third, ['-y', '+x', '+y', '-x']);
    } else {
      const area = first.reduce(
        (sum, [x, y], i) => sum + x * first[(i + 1) % first.length][1] - y * first[(i + 1) % first.length][0],
        0,
      );
      const points = area < 0 ? first.toReversed() : first;
      this.floor = new Base(
        this,
        points,
        second,
        points.map((_, i) => String(i)),
      );
    }
    return this.floor;
  }

  /** The part, bent as far as `fold` says. */
  shape(): Shape3D {
    if (!this.floor) {
      throw new Error('Sheet metal begins with base()');
    }
    const { base, pieces } = this.floor.build();
    return pieces.reduce((whole, piece) => whole.fuse(piece) as Shape3D, base);
  }

  /** The blank and its bends, whatever `fold` says. Give the part `flat: metal`, and the app writes this as a DXF file. */
  pattern(): Pattern {
    if (!this.floor) {
      throw new Error('Sheet metal begins with base()');
    }
    const { fold } = this;
    [this.fold, this.creases] = [0, []];
    try {
      const { base, pieces } = this.floor.build();
      const sum = pieces.reduce((all, piece) => all + measureVolume(piece), measureVolume(base));
      const whole = pieces.reduce((all, piece) => all.fuse(piece) as Shape3D, base);
      if (sum - measureVolume(whole) > 0.01 * this.thickness) {
        throw new Error('Laid flat, this part would lie over itself, so it cannot be cut from one sheet');
      }
      const faces = new FaceFinder().inPlane('XY', this.thickness).find(whole);
      if (faces.length !== 1) {
        throw new Error('Laid flat, this part is not in one piece');
      }
      return { face: faces[0], thickness: this.thickness, bends: this.creases };
    } finally {
      this.fold = fold;
    }
  }

  /** @internal The app gives this to the assistant. */
  warn(words: string): void {
    if (!this.said.has(words)) {
      this.said.add(words);
      console.warn(`Sheet metal: ${words}`);
    }
  }

  /** @internal */
  fits(name: string, diameter: number): void {
    if (diameter < this.thickness) {
      this.warn(
        `${name}: a hole of ${round(diameter)} mm is smaller than the sheet is thick, and cannot be punched or cut cleanly`,
      );
    }
  }

  /** @internal A bend and the wall after it. The bend begins at `frame`. */
  bend(bent: Bent, frame: Frame, range: Point, pieces: Shape3D[]): void {
    const { thickness: t } = this;
    const { at, u, v, w } = frame;
    const whole = (bent.angle * Math.PI) / 180;
    // The layer that keeps its length is as long in the flat as in the bend, whatever the angle is by now.
    const long = whole * (bent.radius + this.k * t);
    const now = whole * this.fold;
    const up = bent.bend.to !== 'down';
    const [middle, width] = [(range[0] + range[1]) / 2, range[1] - range[0]];
    if (width <= 0) {
      throw new Error(`There is no room for ${bent.name}`);
    }
    let after: Frame;
    if (now < 0.01) {
      const strip = drawRectangle(width, long).translate(middle, long / 2);
      pieces.push(sheet(frame, strip, t));
      const crease = (along: number): Point => {
        const [x, y] = add(add(at, u, along), v, long / 2);
        return [x, y];
      };
      this.creases.push({ from: crease(range[0]), to: crease(range[1]), up, angle: bent.angle, radius: bent.radius });
      after = { at: add(at, v, long), u, v, w };
    } else {
      const inside = long / now - this.k * t;
      const centre = add(at, w, up ? t + inside : -inside);
      const section = drawRectangle(width, t).translate(middle, t / 2);
      pieces.push(
        section
          .sketchOnPlane(new Plane(at, u, v))
          .revolve(up ? [-u[0], -u[1], -u[2]] : u, { origin: centre, angle: (now * 180) / Math.PI }) as Shape3D,
      );
      const sign = up ? 1 : -1;
      const [v2, w2] = [turned(v, w, now * sign), turned(w, v, -now * sign)];
      const arm = add(at, centre, -1);
      const [along, out] = [
        arm[0] * v[0] + arm[1] * v[1] + arm[2] * v[2],
        arm[0] * w[0] + arm[1] * w[1] + arm[2] * w[2],
      ];
      after = { at: add(add(centre, v2, along), w2, out), u, v: v2, w: w2 };
    }
    const { next } = bent;
    const end = bent.bend.height - bent.setback - (next ? next.setback : 0);
    if (end <= 0) {
      throw new Error(
        `${bent.name} is too short for its bend. Make it higher than ${round(bent.bend.height - end)} mm`,
      );
    }
    const [left, right] = [range[0] - bent.reach[0], range[1] + bent.reach[1]];
    const lean = (side: number) => (bent.leans[side] ? end : 0);
    const corner = next ? 0 : (bent.bend.corner ?? 0);
    const pen = draw([left, 0])
      .lineTo([right, 0])
      .lineTo([right - lean(1), end]);
    const across = (corner > 0 ? pen.customCorner(corner) : pen).lineTo([left + lean(0), end]);
    const wall = (corner > 0 ? across.customCorner(corner) : across).close();
    const holes = bent.holes.map(({ at: [x, y], radius }) => drawCircle(radius).translate(x, y));
    const cuts = [...holes, ...bent.cuts.map(({ drawing, at: [x, y] }) => drawing.translate(x, y))];
    pieces.push(
      sheet(
        after,
        cuts.reduce((rest, cut) => rest.cut(cut), wall),
        t,
      ),
    );
    if (next) {
      const inwards = next.bend.to !== 'down';
      next.leans = [inwards && bent.meets[0], inwards && bent.meets[1]];
      const trim = (side: number) => (next.leans[side] ? this.gap : 0) + lean(side);
      let to: Point = [range[0] + trim(0), range[1] - trim(1)];
      if (next.bend.width) {
        const from = (next.bend.offset ?? 0) * next.way;
        to = [from - next.bend.width / 2, from + next.bend.width / 2];
        next.leans = [false, false];
      }
      this.bend(next, { ...after, at: add(after.at, after.v, end) }, to, pieces);
    }
  }
}

/** A slot with round ends to cut out, `long` in all, along the wall or up it. */
export const slot = (long: number, wide: number, turn: 'along' | 'up' = 'along'): Drawing => {
  const [x, y] = [(long - wide) / 2, wide / 2];
  const drawn = draw([-x, -y])
    .lineTo([x, -y])
    .threePointsArcTo([x, y], [x + y, 0])
    .lineTo([-x, y])
    .threePointsArcTo([-x, -y], [-x - y, 0])
    .close();
  return turn === 'up' ? drawn.rotate(90) : drawn;
};

/** Begin a part of sheet metal. */
export const sheetMetal = (stock: Stock): SheetMetal => new SheetMetal(stock);
