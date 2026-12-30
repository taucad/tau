// What a script imports as `replicad` when SolidGrad builds its shapes. The names, the order of arguments and which side
// things go to are Replicad's. What SolidGrad cannot do says so when it is called.
/* oxlint-disable typescript/no-unsafe-argument, typescript/no-unsafe-assignment, typescript/no-unsafe-call, typescript/no-unsafe-member-access, typescript/no-unsafe-return, typescript/restrict-plus-operands -- Models have no types here. */
/* oxlint-disable eslint/no-restricted-imports -- Both become one script, and the folder is no package. */
/* oxlint-disable no-barrel-files/no-barrel-files -- This is the package `replicad` to a script, so it has every name. */
/* oxlint-disable eslint/max-params -- The order of arguments is Replicad's, and a point beside a point reads best so. */
/* oxlint-disable unicorn/no-array-reduce -- Several solids become one, step by step. */
import { ask } from './ask.js';
import {
  Drawing,
  DrawingPen,
  draw,
  drawEllipse,
  drawCircle,
  drawPolysides,
  drawRoundedRectangle,
  flattened,
  isOpen,
  isSame,
  pointOf,
  solidOf,
} from './drawings.js';
import { Plane, Vector, add, cross, dot, length, makePlane, move, tuple, turned, unit } from './vectors.js';

export {
  CornerFinder,
  Drawing,
  DrawingPen,
  draw,
  drawCircle,
  drawEllipse,
  drawParametricFunction,
  drawPointsInterpolation,
  drawPolysides,
  drawRoundedRectangle,
  drawRoundedRectangle as drawRectangle,
  drawCircle as drawSingleCircle,
  drawEllipse as drawSingleEllipse,
} from './drawings.js';
export { DEG2RAD, Plane, RAD2DEG, Vector, createNamedPlane, makePlane } from './vectors.js';

const radians = Math.PI / 180;
/** The host calls these two. There is nothing to prepare. */
export const setOC = () => undefined;
export const loadFont = () => undefined;

/** Replicad has it, and SolidGrad does not yet. */
const without = (what) => () => {
  throw new Error(`SolidGrad does not have ${what} yet. Replicad does`);
};

// ---- lines through space

/** A piece of a wire: a line, an arc through `m`, a Bézier curve through its inner points `p`, or a smooth curve. */
const reversedPiece = (piece) => ({
  ...piece,
  a: piece.b,
  b: piece.a,
  ...(piece.p && { p: piece.p.toReversed() }),
  ...(piece.points && { points: piece.points.toReversed() }),
});
const middleOf = ({ a, m, b }) => {
  const [u, v] = [add(m, a, -1), add(b, a, -1)];
  const n = cross(u, v);
  const down = 2 * dot(n, n);
  return add(
    a,
    add(
      cross(v, n).map((it) => it * dot(u, u)),
      cross(n, u),
      dot(v, v),
    ).map((it) => it / down),
  );
};
const spot = (piece, share) => {
  if (piece.p) {
    let row = [piece.a, ...piece.p, piece.b];
    while (row.length > 1) {
      const from = row;
      row = from.slice(1).map((point, i) =>
        add(
          from[i].map((it) => it * (1 - share)),
          point,
          share,
        ),
      );
    }
    return row[0];
  }
  if (piece.m) {
    const c = middleOf(piece);
    const way = cross(add(piece.m, piece.a, -1), add(piece.b, piece.a, -1));
    const [from, to] = [add(piece.a, c, -1), add(piece.b, c, -1)];
    const angle = Math.atan2(dot(cross(from, to), unit(way)), dot(from, to));
    return turned(piece.a, (angle <= 0 ? angle + 2 * Math.PI : angle) * share, c, way);
  }
  if (piece.at) {
    return piece.at(share);
  }
  return add(piece.a, add(piece.b, piece.a, -1), share);
};
const wayAt = (piece, share) => {
  const step = 1e-5;
  const [from, to] = [Math.max(0, share - step), Math.min(1, share + step)];
  return unit(add(spot(piece, to), spot(piece, from), -1));
};

export class Wire {
  constructor(pieces, sketch) {
    this.pieces = pieces;
    /** The sketch it is the outline of, with its holes. */
    this.sketch = sketch;
  }
  clone() {
    return this;
  }
  delete() {
    return undefined;
  }
  get edges() {
    return this.pieces.map((piece) => new Wire([piece]));
  }
  get isClosed() {
    return length(add(this.pieces[0].a, this.pieces.at(-1).b, -1)) < 1e-6;
  }
  get startPoint() {
    return new Vector(this.pieces[0].a);
  }
  get endPoint() {
    return new Vector(this.pieces.at(-1).b);
  }
  pointAt(share = 0) {
    const at = share * this.pieces.length;
    const i = Math.min(this.pieces.length - 1, Math.floor(at));
    return new Vector(spot(this.pieces[i], at - i));
  }
  tangentAt(share = 0) {
    const at = share * this.pieces.length;
    const i = Math.min(this.pieces.length - 1, Math.floor(at));
    return new Vector(wayAt(this.pieces[i], at - i));
  }
  #moved(at) {
    return new Wire(
      this.pieces.map((piece) => ({
        ...piece,
        a: at(piece.a),
        b: at(piece.b),
        ...(piece.m && { m: at(piece.m) }),
        ...(piece.p && { p: piece.p.map(at) }),
        ...(piece.at && { at: (share) => at(piece.at(share)) }),
      })),
    );
  }
  translate(x, y = 0, z = 0) {
    const by = typeof x === 'number' ? [x, y, z] : tuple(x);
    return this.#moved((point) => add(point, by));
  }
  rotate(angle, at = [0, 0, 0], way = [0, 0, 1]) {
    return this.#moved((point) => turned(point, angle * radians, tuple(at), tuple(way)));
  }
}

const points = (list) => list.map((point) => tuple(point));
export const makeLine = (from, to) => new Wire([{ a: tuple(from), b: tuple(to) }]);
export const makeThreePointArc = (from, middle, to) => {
  const [a, m, b] = points([from, middle, to]);
  const isStraight = length(cross(add(m, a, -1), add(b, a, -1))) < 1e-12;
  return new Wire([isStraight ? { a, b } : { a, m, b }]);
};
export const makeTangentArc = (from, way, to) => {
  const [a, t, b] = [tuple(from), unit(tuple(way)), tuple(to)];
  const chord = add(b, a, -1);
  const side = add(chord, t, -dot(chord, t));
  if (length(side) < 1e-9 * length(chord)) {
    return makeLine(a, b);
  }
  const c = add(a, unit(side), dot(chord, chord) / (2 * length(side)));
  const radius = length(add(a, c, -1));
  // Halfway round from `a`, going its way.
  const half = Math.atan2(length(side), dot(chord, t));
  return new Wire([{ a, b, m: add(add(c, add(a, c, -1), Math.cos(half)), t, radius * Math.sin(half)) }]);
};
export const makeBezierCurve = (list) => {
  const all = points(list);
  return new Wire([{ a: all[0], b: all.at(-1), p: all.slice(1, -1) }]);
};
export const makeCircle = (radius, center = [0, 0, 0], normal = [0, 0, 1]) => {
  const plane = new Plane(center, undefined, normal);
  const at = (angle) => plane.toWorldCoords([radius * Math.cos(angle), radius * Math.sin(angle), 0]).toTuple();
  return new Wire([
    { a: at(0), m: at(Math.PI / 2), b: at(Math.PI) },
    { a: at(Math.PI), m: at(1.5 * Math.PI), b: at(0) },
  ]);
};
export const makeHelix = (pitch, height, radius, center = [0, 0, 0], way = [0, 0, 1], isLeft = false) => {
  const plane = new Plane(center, undefined, way);
  const turns = height / pitch;
  const at = (share) => {
    const angle = 2 * Math.PI * turns * share * (isLeft ? -1 : 1);
    return plane.toWorldCoords([radius * Math.cos(angle), radius * Math.sin(angle), height * share]).toTuple();
  };
  return new Wire([{ a: at(0), b: at(1), at, helix: { pitch, height, radius, turns, isLeft, plane } }]);
};
/** Edges in any order and direction, as one wire. */
export const assembleWire = (list) => {
  const rest = list.flatMap((wire) => {
    if (!(wire instanceof Wire)) {
      throw new TypeError('SolidGrad cannot make a wire from the edges of a solid yet. Replicad can');
    }
    return wire.pieces;
  });
  const joined = rest.splice(0, 1);
  const meets = (a, b) => length(add(a, b, -1)) < 1e-6;
  while (rest.length > 0) {
    const end = joined.at(-1).b;
    const start = joined[0].a;
    const next = rest.findIndex(({ a, b }) => [a, b].some((point) => meets(point, end) || meets(point, start)));
    if (next === -1) {
      throw new Error('The edges of a wire have to meet');
    }
    const [piece] = rest.splice(next, 1);
    if (meets(piece.a, end)) {
      joined.push(piece);
    } else if (meets(piece.b, end)) {
      joined.push(reversedPiece(piece));
    } else {
      joined.unshift(meets(piece.b, start) ? piece : reversedPiece(piece));
    }
  }
  return new Wire(joined);
};

// ---- sketches

const sheet = (plane, at = plane.origin) => ({ o: at.toTuple(), x: plane.xDir.toTuple(), y: plane.yDir.toTuple() });
/** The wire of a flat outline in space. */
const raise = (ring, plane) =>
  ring.map((side) => {
    const at = (point) => plane.toWorldCoords([...point, 0]).toTuple();
    const piece = { a: at(side.s), b: at(side.e) };
    if (side.p) {
      piece.p = side.p.map(at);
    } else if (side.t ?? side.r) {
      piece.at = (share) => at(pointOf(side, share));
    } else if (side.c) {
      piece.m = at(pointOf(side, 0.5));
    }
    return piece;
  });
/** A flat wire as a drawing on a plane. */
const lowered = (wire) => {
  const all = wire.pieces.flatMap((piece) => [piece.a, spot(piece, 0.37)]);
  // The sum over all sides does not care where the outline bends inwards.
  const normal = all.reduce(
    (sum, point, i) => add(sum, cross(add(point, all[0], -1), add(all[(i + 1) % all.length], all[0], -1))),
    [0, 0, 0],
  );
  let z = unit(normal);
  const plane = new Plane([0, 0, 0], undefined, z);
  const height = dot(all[0], z);
  if (Math.abs(z[2]) > 1 - 1e-12) {
    // Drawn as it is seen from above, so that numbers stay what they are.
    z = [0, 0, 1];
    [plane.xDir, plane.yDir, plane.zDir] = [new Vector([1, 0, 0]), new Vector([0, 1, 0]), new Vector(z)];
  }
  plane.origin = new Vector(z.map((it) => it * dot(all[0], z)));
  if (
    all.some(
      (point) => Math.abs(Math.abs(dot(point, unit(normal))) - Math.abs(height)) > 1e-6 * Math.max(1, length(point)),
    )
  ) {
    throw new Error('The wire is not flat');
  }
  const at = (point) => plane.toLocalCoords(point).toTuple().slice(0, 2);
  const ring = wire.pieces.map((piece) => {
    const side = { s: at(piece.a), e: at(piece.b) };
    if (piece.p) {
      side.p = piece.p.map(at);
    } else if (piece.m) {
      const [c, m] = [at(middleOf(piece)), at(piece.m)];
      Object.assign(side, {
        c,
        ccw: (m[0] - side.s[0]) * (side.e[1] - side.s[1]) - (m[1] - side.s[1]) * (side.e[0] - side.s[0]) > 0,
      });
    } else if (piece.at) {
      side.t = Array.from({ length: 65 }, (_, i) => at(piece.at(i / 64)));
    }
    return side;
  });
  return { drawing: new Drawing({ rings: [ring] }), plane };
};

const smoothStep = (share) => share * share * (3 - 2 * share);
/** How far what is cut away reaches beyond what it is cut from, for each level of cutting. */
const beyond = (depth) => 1 + 0.1 * Math.abs(depth);

export class Sketch {
  #wire;
  #flat;
  constructor(wire, { defaultOrigin = [0, 0, 0], defaultDirection = [0, 0, 1] } = {}) {
    this.#wire = wire;
    this.defaultOrigin = new Vector(defaultOrigin);
    this.defaultDirection = new Vector(defaultDirection);
  }
  static from(drawing, plane) {
    const sketch = new Sketch(undefined, { defaultOrigin: plane.origin, defaultDirection: plane.zDir });
    sketch.#flat = { drawing, plane };
    return sketch;
  }
  get flat() {
    this.#flat ??= lowered(this.#wire);
    return this.#flat;
  }
  get wire() {
    this.#wire ??= new Wire(raise(flattened(this.flat.drawing.tree)[0][0], this.flat.plane), this);
    return this.#wire;
  }
  set wire(wire) {
    this.#wire = wire;
    this.#flat = undefined;
  }
  clone() {
    return this;
  }
  delete() {
    return undefined;
  }
  wires() {
    return this.wire;
  }
  face() {
    return new FlatFace(this);
  }
  faces() {
    return this.face();
  }
  extrude(distance, { extrusionDirection, extrusionProfile, twistAngle, origin } = {}) {
    const { drawing, plane } = this.flat;
    const way = unit(tuple(extrusionDirection ?? this.defaultDirection));
    const { profile = 'linear', endFactor = 1 } = extrusionProfile ?? {};
    if (!twistAngle && endFactor === 1) {
      const local = [plane.xDir, plane.yDir, plane.zDir].map((axis) => axis.dot(way));
      const flat = solidOf(drawing.tree, (rings, level) => {
        const more = level * beyond(distance) * Math.sign(distance);
        const shape = ask({ op: 'extrude', rings, along: local.map((it) => it * (distance + 2 * more)) });
        return more ? ask({ op: 'place', shape, to: move.by(local.map((it) => -it * more)) }) : shape;
      });
      return new Solid(ask({ op: 'place', shape: flat, to: move.onto(plane) }));
    }
    const center = new Vector(origin ?? this.defaultOrigin);
    const start = center.toTuple();
    const count = profile === 's-curve' ? 8 : 1;
    const sizes = Array.from({ length: count + 1 }, (_, i) => {
      const share = i / count;
      return [share, 1 + (endFactor - 1) * (count === 1 ? share : smoothStep(share))];
    });
    const shift = around(plane, start);
    return Solid.of(flattened(drawing.tree), (rings) =>
      ask({
        op: 'sweep',
        on: sheet(plane, center),
        rings: rings.map((ring) => ring.map((side) => shifted(side, shift))),
        start,
        steps: [{ to: add(start, way, distance) }],
        twist: (twistAngle ?? 0) * radians * (dot(way, plane.zDir.toTuple()) * distance < 0 ? -1 : 1),
        sizes: endFactor === 1 ? [] : sizes,
      }),
    );
  }
  revolve(way = [0, 0, 1], { origin, angle = 360 } = {}) {
    const { drawing, plane } = this.flat;
    const at = plane.toLocalCoords(origin ?? this.defaultOrigin).toTuple();
    const axis = [plane.xDir, plane.yDir, plane.zDir].map((one) => one.dot(tuple(way)));
    const isWhole = Math.abs(Math.abs(angle) - 360) < 1e-9;
    const turn = (ring, more) => {
      const shape = ask({ op: 'revolve', ring, at, axis, angle: (isWhole ? 360 : angle + 2 * more) * radians });
      return more ? ask({ op: 'place', shape, to: move.turn(-more, at, axis) }) : shape;
    };
    const flat = solidOf(drawing.tree, (rings, level) => {
      const share = isWhole ? 0 : Math.min(1, (360 - Math.abs(angle)) / 8) * Math.sign(angle);
      return rings
        .slice(1)
        .reduce((a, hole) => ask({ op: 'cut', a, b: turn(hole, (level + 1) * share) }), turn(rings[0], level * share));
    });
    return new Solid(ask({ op: 'place', shape: flat, to: move.onto(plane) }));
  }
  loftWith(others, { ruled = true, startPoint, endPoint } = {}) {
    if (startPoint ?? endPoint) {
      return without('lofts to a point')();
    }
    const sections = [this, others]
      .flat()
      .map(({ flat: { drawing, plane } }) => ({ rings: flattened(drawing.tree), on: sheet(plane) }));
    if (sections.some(({ rings }) => rings.length !== 1 || rings[0].length !== sections[0].rings[0].length)) {
      throw new Error('A loft needs outlines with the same number of holes');
    }
    const [outside, ...holes] = sections[0].rings[0].map((_, i) =>
      ask({ op: 'loft', smooth: !ruled, sections: sections.map(({ rings, on }) => ({ on, ring: rings[0][i] })) }),
    );
    return new Solid(holes.reduce((a, b) => ask({ op: 'cut', a, b }), outside));
  }
  sweepSketch(draws, config = {}) {
    const { wire } = this;
    const start = wire.startPoint;
    const normal = wire.tangentAt(1e-9).multiply(-1).normalize();
    const across = normal.cross(this.defaultDirection).multiply(-1);
    return genericSweep(draws(new Plane(start, across, normal), start).wire, wire, config);
  }
  extrudeUntil() {
    return without('extruding until a face')();
  }
}
Drawing.sketch = (drawing, plane) => Sketch.from(drawing, plane);

/** Where a point of space lies on a plane, from the plane's own origin. */
const around = (plane, point) => plane.toLocalCoords(point).toTuple().slice(0, 2);
const shifted = (side, [x, y]) => {
  const at = ([a, b]) => [a - x, b - y];
  return {
    ...side,
    s: at(side.s),
    e: at(side.e),
    ...(side.c && { c: at(side.c) }),
    ...(side.p && { p: side.p.map(at) }),
    ...(side.t && { t: side.t.map(at) }),
  };
};

export const genericSweep = (
  profile,
  spine,
  { frenet = false, auxiliarySpine, law, transitionMode = 'right' } = {},
  isShell = false,
) => {
  if (isShell || Boolean(auxiliarySpine ?? law) || transitionMode === 'round') {
    return without('this kind of sweep')();
  }
  const { drawing, plane } = (profile.sketch ?? new Sketch(profile)).flat;
  const start = spine.startPoint;
  const way = wayAt(spine.pieces[0], 0);
  let on = plane;
  if (Math.abs(dot(way, plane.zDir.toTuple())) < 1e-6) {
    // The outline lies along the path. Turned a quarter, so that it faces the way it goes.
    const axis = cross(plane.zDir.toTuple(), way);
    on = new Plane(
      add(start.toTuple(), turned(add(plane.origin.toTuple(), start.toTuple(), -1), Math.PI / 2, [0, 0, 0], axis)),
      turned(plane.xDir.toTuple(), Math.PI / 2, [0, 0, 0], axis),
      way,
    );
  }
  const shift = around(on, start);
  let twist = 0;
  const steps = spine.pieces.map((piece) => {
    if (piece.m) {
      return { through: piece.m, to: piece.b };
    }
    if (!piece.p && !piece.at) {
      return { to: piece.b };
    }
    const { helix } = piece;
    const count = helix ? Math.max(16, Math.ceil(Math.abs(helix.turns) * 24)) : 32;
    if (helix && frenet) {
      // A sweep here does not turn about its path, and a thread keeps its upright. Along a helix the two part evenly.
      const long = Math.hypot(2 * Math.PI * helix.radius, helix.pitch);
      twist += (2 * Math.PI * helix.turns * helix.pitch * (helix.isLeft ? -1 : 1)) / long;
    }
    return {
      points: Array.from({ length: count }, (_, i) => spot(piece, (i + 1) / count)),
      from: wayAt(piece, 0),
      until: wayAt(piece, 1),
    };
  });
  return Solid.of(flattened(drawing.tree), (rings) => {
    if (rings.some((ring) => isOpen(ring))) {
      return without('sweeps of an open outline')();
    }
    return ask({
      op: 'sweep',
      on: sheet(on, start),
      rings: rings.map((ring) => ring.map((side) => shifted(side, shift))),
      start: start.toTuple(),
      steps,
      closed: spine.isClosed,
      twist,
    });
  });
};
export const loft = (wires, config) => {
  const [first, ...rest] = wires.map((wire) => wire.sketch ?? new Sketch(wire));
  return first.loftWith(rest, config);
};

/** Space for a pen that draws on a plane and gives a sketch. */
export class Sketcher extends DrawingPen {
  constructor(plane, origin) {
    super();
    this.plane = makePlane(plane, origin);
  }
  finish(sides) {
    return super.finish(sides).sketchOnPlane(this.plane);
  }
}
const canned =
  (make) =>
  (...given) => {
    const { plane, origin } = given.length > make.length ? (given.pop() ?? {}) : {};
    return make(...given).sketchOnPlane(plane, origin);
  };
export const sketchCircle = canned((radius) => drawCircle(radius));
export const sketchEllipse = canned((across, up) => drawEllipse(across, up));
export const sketchRectangle = canned((width, height) => drawRoundedRectangle(width, height));
export const sketchRoundedRectangle = canned((width, height, radius) => drawRoundedRectangle(width, height, radius));
export const sketchPolysides = (radius, count, sagitta = 0, { plane, origin } = {}) =>
  drawPolysides(radius, count, sagitta).sketchOnPlane(plane, origin);
export const polysideInnerRadius = (radius, count, sagitta = 0) =>
  Math.cos(Math.PI / count) * radius + Math.min(0, sagitta);

/** A flat face that belongs to no solid. */
class FlatFace {
  constructor(sketch) {
    this.sketch = sketch;
  }
  clone() {
    return this;
  }
  delete() {
    return undefined;
  }
  outerWire() {
    return this.sketch.wire;
  }
  normalAt() {
    return this.sketch.flat.plane.zDir;
  }
}
export const makeFace = (wire) => {
  if (!wire.isClosed) {
    throw new Error('Failed to build the face. Your wire might be non planar.');
  }
  return new FlatFace(new Sketch(wire));
};
/** A straight push of a flat face, as far and in the direction that `by` says. */
export const basicFaceExtrusion = (face, by) => {
  const way = new Vector(by);
  return face.sketch.extrude(way.Length, { extrusionDirection: way });
};
export const makePolygon = (corners) =>
  makeFace(new Wire(points(corners).map((a, i, all) => ({ a, b: all[(i + 1) % all.length] }))));

// ---- what a solid is made of

class Edge {
  constructor(solid, index, said) {
    Object.assign(this, { solid, index, said });
  }
  get geomType() {
    return this.said.kind;
  }
  get length() {
    return this.said.length;
  }
  get startPoint() {
    return new Vector(this.said.from);
  }
  get endPoint() {
    return new Vector(this.said.to);
  }
  get isClosed() {
    return length(add(this.said.from, this.said.to, -1)) < 1e-9;
  }
  #at(share) {
    return ask({ op: 'along', shape: this.solid.wrapped, edge: this.index, share });
  }
  pointAt(share = 0) {
    return new Vector(this.#at(share)[0]);
  }
  tangentAt(share = 0) {
    return new Vector(share === 0 ? this.said.way : this.#at(share)[1]);
  }
  away(point) {
    return ask({ op: 'away', shape: this.solid.wrapped, edge: [this.index], point });
  }
  isSame(other) {
    return other.solid?.wrapped === this.solid.wrapped && other.index === this.index;
  }
  clone() {
    return this;
  }
  delete() {
    return undefined;
  }
}
class Face {
  constructor(solid, index, said) {
    Object.assign(this, { solid, index, said });
  }
  get geomType() {
    return this.said.kind;
  }
  get center() {
    return new Vector(this.said.center);
  }
  get edges() {
    return this.said.edges.map((edge) => this.solid.edges[edge]);
  }
  normalAt(point) {
    if (this.said.normal) {
      return new Vector(this.said.normal);
    }
    const at = tuple(point ?? this.said.center);
    return new Vector(ask({ op: 'normal', shape: this.solid.wrapped, face: this.index, point: at }));
  }
  away(point) {
    return ask({ op: 'away', shape: this.solid.wrapped, face: [this.index], point });
  }
  isSame(other) {
    return other.solid?.wrapped === this.solid.wrapped && other.index === this.index;
  }
  clone() {
    return this;
  }
  delete() {
    return undefined;
  }
}
export { Edge, Face };

const standard = { XY: 'Z', XZ: 'Y', YZ: 'X' };
class Finder {
  filters = [];
  clone() {
    const Finder = this.constructor;
    const copy = new Finder();
    copy.filters = [...this.filters];
    return copy;
  }
  delete() {
    return undefined;
  }
  when(filter) {
    this.filters.push(filter);
    return this;
  }
  and(builds) {
    for (const build of builds) {
      build(this);
    }
    return this;
  }
  not(build) {
    const Finder = this.constructor;
    const inner = new Finder();
    build(inner);
    return this.when(({ element }) => !inner.shouldKeep(element));
  }
  either(builds) {
    const all = builds.map((build) => {
      const Finder = this.constructor;
      const inner = new Finder();
      build(inner);
      return inner;
    });
    return this.when(({ element }) => all.some((inner) => inner.shouldKeep(element)));
  }
  inList(list) {
    return this.when(({ element }) => list.some((other) => other.isSame(element)));
  }
  atAngleWith(way = 'Z', angle = 0) {
    const direction = unit(tuple(way));
    return this.when(({ normal }) => {
      const between = Math.acos(Math.min(1, Math.abs(dot(unit(normal.toTuple()), direction))));
      return Math.abs(between - angle * radians) < 1e-6;
    });
  }
  atDistance(distance, point = [0, 0, 0], within = 1e-6) {
    const at = tuple(point);
    return this.when(({ element }) => Math.abs(element.away(at) - distance) < within);
  }
  containsPoint(point) {
    return this.atDistance(0, point);
  }
  near(point, within) {
    return this.atDistance(0, point, within);
  }
  withinDistance(distance, point = [0, 0, 0]) {
    const at = tuple(point);
    return this.when(({ element }) => element.away(at) - distance < 1e-6);
  }
  inBox(first, second) {
    const [a, b] = [tuple(first), tuple(second)];
    const [low, high] = [a.map((it, i) => Math.min(it, b[i]) - 1e-6), a.map((it, i) => Math.max(it, b[i]) + 1e-6)];
    return this.when(({ element }) =>
      (element instanceof Edge ? [element] : element.edges).some((edge) => {
        // Replicad keeps what touches the box. A curve is looked at in many places, a line exactly.
        if (edge.geomType === 'LINE') {
          const [from, by] = [edge.said.from, add(edge.said.to, edge.said.from, -1)];
          const spans = by.map((it, i) =>
            Math.abs(it) < 1e-12
              ? from[i] >= low[i] && from[i] <= high[i]
                ? [0, 1]
                : [1, 0]
              : [(low[i] - from[i]) / it, (high[i] - from[i]) / it].toSorted((p, q) => p - q),
          );
          return Math.max(0, ...spans.map(([it]) => it)) <= Math.min(1, ...spans.map(([, it]) => it));
        }
        return Array.from({ length: 33 }, (_, i) => edge.pointAt(i / 32).toTuple()).some((point) =>
          point.every((it, i) => it >= low[i] && it <= high[i]),
        );
      }),
    );
  }
  inShape() {
    return without('finding what is in a shape')();
  }
  shouldKeep(element) {
    const normal = this.wayOf(element);
    return this.filters.every((filter) => filter({ normal, element }));
  }
  find(shape, { unique = false } = {}) {
    const found = this.elements(shape).filter((element) => this.shouldKeep(element));
    if (unique && found.length !== 1) {
      throw new Error('Finder has not found a unique solution');
    }
    return unique ? found[0] : found;
  }
}
const inPlaneOf = (point, plane) =>
  Math.abs(dot(add(tuple(point), plane.origin.toTuple(), -1), plane.zDir.toTuple())) < 1e-6;
const normalOf = (plane) => (typeof plane === 'string' ? standard[plane] : (plane.zDir ?? plane.normalAt()));
export class EdgeFinder extends Finder {
  elements(shape) {
    return shape.edges;
  }
  wayOf(edge) {
    return new Vector(edge.said.way);
  }
  inDirection(way) {
    return this.atAngleWith(way, 0);
  }
  ofLength(long) {
    return this.when(({ element }) =>
      typeof long === 'number' ? Math.abs(element.length - long) < 1e-9 : long(element.length),
    );
  }
  ofCurveType(kind) {
    return this.when(({ element }) => element.geomType === kind);
  }
  parallelTo(plane) {
    return this.atAngleWith(normalOf(plane), 90);
  }
  inPlane(plane, origin) {
    const flat = makePlane(plane, origin);
    return this.atAngleWith(flat.zDir, 90).when(({ element }) => inPlaneOf(element.said.from, flat));
  }
}
export class FaceFinder extends Finder {
  elements(shape) {
    return shape.faces;
  }
  wayOf(face) {
    return face.normalAt();
  }
  ofSurfaceType(kind) {
    return this.when(({ element }) => element.geomType === kind);
  }
  parallelTo(plane) {
    return this.atAngleWith(normalOf(plane));
  }
  inPlane(plane, origin) {
    const flat = makePlane(plane, origin);
    return this.atAngleWith(flat.zDir).when(({ element }) => inPlaneOf(element.said.center, flat));
  }
}

const isSize = (it) => typeof it === 'number';
const list = (it) => (Array.isArray(it) ? it.flat(Infinity) : [it]);
export class Solid {
  #edges;
  #faces;
  constructor(wrapped) {
    /** Its name in the core. */
    this.wrapped = wrapped;
  }
  /** One solid from the pieces of a drawing. */
  static of(pieces, make) {
    return new Solid(pieces.map((rings) => make(rings)).reduce((a, b) => ask({ op: 'union', a, b })));
  }
  get edges() {
    this.#edges ??= ask({ op: 'edges', shape: this.wrapped }).map((said, i) => new Edge(this, i, said));
    return this.#edges;
  }
  get faces() {
    this.#faces ??= ask({ op: 'faces', shape: this.wrapped }).map((said, i) => new Face(this, i, said));
    return this.#faces;
  }
  get solids() {
    return [this];
  }
  get boundingBox() {
    const [low, high] = ask({ op: 'bounds', shape: this.wrapped });
    const center = low.map((it, i) => (it + high[i]) / 2);
    const [width, depth, height] = low.map((it, i) => high[i] - it);
    return { bounds: [low, high], center, width, height: depth, depth: height, delete: () => undefined };
  }
  clone() {
    return new Solid(this.wrapped);
  }
  delete() {
    return undefined;
  }
  asShape3D() {
    return this;
  }
  #moved(to) {
    return new Solid(ask({ op: 'place', shape: this.wrapped, to }));
  }
  translate(x, y = 0, z = 0) {
    return this.#moved(move.by(isSize(x) ? [x, y, z] : tuple(x)));
  }
  translateX(by) {
    return this.translate(by);
  }
  translateY(by) {
    return this.translate(0, by);
  }
  translateZ(by) {
    return this.translate(0, 0, by);
  }
  rotate(angle, at = [0, 0, 0], way = [0, 0, 1]) {
    return this.#moved(move.turn(angle, tuple(at), tuple(way)));
  }
  mirror(...given) {
    const [plane = 'YZ', origin] = given;
    if (typeof plane === 'string' || plane instanceof Plane) {
      const flat = makePlane(plane, origin);
      return this.#moved(move.mirror(tuple(origin ?? flat.origin), flat.zDir.toTuple()));
    }
    return this.#moved(move.mirror(tuple(origin), tuple(plane)));
  }
  scale(by, center = [0, 0, 0]) {
    const at = tuple(center);
    const large = new Solid(ask({ op: 'stretch', shape: this.wrapped, by: [by, by, by] }));
    return large.translate(at.map((it) => it * (1 - by)));
  }
  #with(op, others) {
    const all = list(others).flatMap((other) => other.solids);
    return new Solid(all.reduce((a, other) => ask({ op, a, b: other.wrapped }), this.wrapped));
  }
  fuse(other) {
    return this.#with('union', other);
  }
  fuseAll(others) {
    return this.#with('union', others);
  }
  cut(other) {
    return this.#with('cut', other);
  }
  cutAll(others) {
    return this.#with('cut', others);
  }
  intersect(other) {
    const [first, ...rest] = other.solids;
    const common = (one) => new Solid(ask({ op: 'common', a: this.wrapped, b: one.wrapped }));
    return rest.reduce((sum, one) => sum.fuse(common(one)), common(first));
  }
  intersectAll(others) {
    return others.reduce((rest, other) => rest.intersect(other), this);
  }
  /** The size for each edge, from anything Replicad takes. */
  #sizes(config, filter) {
    const sharp = this.edges.filter((edge) => !edge.said.smooth);
    const chosen = (build) => {
      const finder = typeof build === 'function' ? build(new EdgeFinder(), this) : build;
      return finder ? sharp.filter((edge) => finder.shouldKeep(edge)) : sharp;
    };
    if (typeof config === 'function') {
      return sharp.map((edge) => [edge, config(edge)]).filter(([, size]) => size);
    }
    const isSet = config && typeof config === 'object' && !Array.isArray(config) && 'radius' in config;
    const [size, build] = isSet ? [config.radius, config.filter] : [config, filter];
    return chosen(build).map((edge) => [edge, size]);
  }
  #blended(sizes, isRound) {
    if (sizes.length === 0) {
      return this;
    }
    const sets = new Map();
    for (const [edge, size] of sizes) {
      const key = JSON.stringify(isSize(size) ? size : { ...size, selectedFace: undefined });
      let set = sets.get(key);
      if (!set) {
        if (isSize(size)) {
          set = isRound ? { round: size } : { flat: size };
        } else if (isRound === true || size.selectedFace === undefined) {
          return without('a rounding that changes along an edge')();
        } else {
          const face = size.selectedFace(new FaceFinder(), this).find(this, { unique: true });
          const { distance, angle, distances = [distance, distance * Math.tan(angle * radians)] } = size;
          set = { uneven: distances, face: [face.index] };
        }
        set.edges = [];
        sets.set(key, set);
      }
      set.edges.push(edge.index);
    }
    return new Solid(ask({ op: 'blend', shape: this.wrapped, sets: [...sets.values()] }));
  }
  fillet(config, filter) {
    return this.#blended(this.#sizes(config, filter), true);
  }
  chamfer(config, filter) {
    return this.#blended(this.#sizes(config, filter), false);
  }
  shell(config, filter) {
    const thickness = isSize(config) ? config : config.thickness;
    const finder = isSize(config) ? filter?.(new FaceFinder(), this) : config.filter;
    const open = finder ? finder.find(this).map((face) => face.index) : [];
    return new Solid(ask({ op: 'shell', shape: this.wrapped, thickness, open }));
  }
  draft(angle, filter, plane = 'XY') {
    const flat = makePlane(plane);
    const faces = filter(new FaceFinder(), this)
      .find(this)
      .map((face) => face.index);
    return new Solid(
      ask({
        op: 'draft',
        shape: this.wrapped,
        faces,
        angle: angle * radians,
        pull: flat.zDir.toTuple(),
        at: flat.origin.toTuple(),
      }),
    );
  }
  cutPlane(plane = 'XY', offset = 0, keep = 'positive') {
    const flat = makePlane(plane);
    const normal = flat.zDir.toTuple();
    const [low, high] = this.boundingBox.bounds;
    const size = 4 * length(add(high, low, -1)) + 1;
    const middle = add(low, high).map((it) => it / 2);
    const at = add(middle, normal, offset - dot(add(middle, flat.origin.toTuple(), -1), normal));
    const half = drawRoundedRectangle(size, size)
      .sketchOnPlane(new Plane(at, flat.xDir, normal))
      .extrude(size);
    return keep === 'positive' ? this.intersect(half) : this.cut(half);
  }
}
/** Several shapes that stay what they are. */
export class Compound {
  constructor(solids) {
    this.solids = solids;
  }
  get wrapped() {
    return this.solids.map(({ wrapped }) => wrapped);
  }
  get edges() {
    return this.solids.flatMap(({ edges }) => edges);
  }
  get faces() {
    return this.solids.flatMap(({ faces }) => faces);
  }
  get boundingBox() {
    return this.#one().boundingBox;
  }
  #one() {
    const [first, ...rest] = this.solids;
    return first.fuseAll(rest);
  }
  clone() {
    return new Compound([...this.solids]);
  }
  delete() {
    return undefined;
  }
  asShape3D() {
    return this;
  }
  cut(other) {
    return new Compound(this.solids.map((solid) => solid.cut(other)));
  }
  cutAll(others) {
    return new Compound(this.solids.map((solid) => solid.cutAll(others)));
  }
}
for (const name of ['translate', 'translateX', 'translateY', 'translateZ', 'rotate', 'mirror', 'scale']) {
  Compound.prototype[name] = function (...given) {
    return new Compound(this.solids.map((solid) => solid[name](...given)));
  };
}
for (const name of [
  'fuse',
  'fuseAll',
  'intersect',
  'intersectAll',
  'fillet',
  'chamfer',
  'shell',
  'draft',
  'cutPlane',
]) {
  Compound.prototype[name] = function (...given) {
    const [first, ...rest] = this.solids;
    return first.fuseAll(rest)[name](...given);
  };
}
export const makeCompound = (shapes) => new Compound(list(shapes).flatMap(({ solids }) => solids));
export const compoundShapes = makeCompound;
export const isShape3D = (shape) => shape instanceof Solid || shape instanceof Compound;
export const isWire = (shape) => shape instanceof Wire;

const standing = (shape, at, way) =>
  new Solid(ask({ op: 'place', shape, to: ask({ op: 'standing', at: tuple(at), way: tuple(way) }) }));
export const makeCylinder = (radius, height, at = [0, 0, 0], way = [0, 0, 1]) =>
  standing(ask({ op: 'cylinder', radius, height }), at, way);
export const makeSphere = (radius) => new Solid(ask({ op: 'sphere', radius }));
export const makeEllipsoid = (x, y, z) =>
  new Solid(ask({ op: 'stretch', shape: ask({ op: 'sphere', radius: 1 }), by: [x, y, z] }));
export const makeBox = (first, second) => {
  const [a, b] = [tuple(first), tuple(second)];
  const low = a.map((it, i) => Math.min(it, b[i]));
  return new Solid(ask({ op: 'box', size: a.map((it, i) => Math.abs(it - b[i])) })).translate(low);
};
export const makeBaseBox = (x, y, z) => drawRoundedRectangle(x, y).sketchOnPlane().extrude(z);
export const translate = (shape, by) => shape.translate(by);
export const rotate = (shape, angle, at, way) => shape.rotate(angle, at, way);
export const mirror = (shape, plane, origin) => shape.mirror(plane, origin);
export const scale = (shape, center, by) => shape.scale(by, center);

const measured = (shape) => shape.solids.map((solid) => ask({ op: 'measure', shape: solid.wrapped }));
export const measureVolume = (shape) => measured(shape).reduce((sum, { volume }) => sum + volume, 0);
export const measureArea = (shape) =>
  shape instanceof Face ? shape.said.area : measured(shape).reduce((sum, { area }) => sum + area, 0);
export const measureLength = (shape) => (shape instanceof Edge ? shape.length : without('the length of this')());
export const measureShapeVolumeProperties = (shape) => {
  const all = measured(shape);
  const volume = all.reduce((sum, it) => sum + it.volume, 0);
  const centerOfMass = [0, 1, 2].map((i) => all.reduce((sum, it) => sum + it.volume * it.center[i], 0) / volume);
  return { volume, area: volume, centerOfMass, delete: () => undefined };
};
export const measureDistanceBetween = (a, b) =>
  Math.min(
    ...a.solids.flatMap((one) => b.solids.map((other) => ask({ op: 'apart', a: one.wrapped, b: other.wrapped }))),
  );

export const drawText = without('text');
export const sketchText = without('text');
export const textBlueprints = without('text');
export const makeOffset = without('faces beside a face');
export const makeSolid = without('solids from faces');
export const makeNonPlanarFace = without('curved faces');
export const makeNewFaceWithinFace = without('faces in a face');
export const addHolesInFace = without('faces with holes');
export const makeVertex = without('single points');
export const makeEllipse = without('ellipses in space');
export const makeEllipseArc = without('ellipses in space');
export const makeBSplineApproximation = without('smooth curves in space');
export const sketchHelix = without('sketched helixes');
export const sketchFaceOffset = without('sketches from faces');
export const sketchParametricFunction = without('sketched functions');
export const drawProjection = without('drawings of a solid');
export const drawFaceOutline = without('drawings of a face');
export const importSTEP = without('STEP files in a script');
export const importSTL = without('STL files in a script');
export const weldShellsAndFaces = without('solids from faces');
export const complexExtrude = without('this kind of extrusion');
export const extrudeFaceUntil = without('extruding until a face');
export const getSingleFace = without('finding what is in a shape');
export const iterTopo = without('finding what is in a shape');
export const lookFromPlane = without('drawings of a solid');
export const makePlaneFromFace = without('planes from faces');
export const makeProjectedEdges = without('drawings of a solid');
export const revolution = without('turning a face by itself');
export const supportExtrude = without('this kind of extrusion');
export const twistExtrude = without('this kind of extrusion');
export const isPoint = (it) =>
  it instanceof Vector || (Array.isArray(it) && it.length >= 2 && it.every((value) => Number.isFinite(value)));
void isSame;
void draw;
