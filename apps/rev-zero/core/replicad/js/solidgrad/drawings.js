// Flat outlines: a pen like Replicad's, and what can be done to a drawing before it becomes a solid.
/* oxlint-disable typescript/no-unsafe-argument, typescript/no-unsafe-assignment, typescript/no-unsafe-call, typescript/no-unsafe-member-access, typescript/no-unsafe-return, typescript/restrict-plus-operands -- Models have no types here. */
/* oxlint-disable eslint/no-restricted-imports -- Both become one script, and the folder is no package. */
/* oxlint-disable eslint/max-params -- The order of arguments is Replicad's, and a point beside a point reads best so. */
/* oxlint-disable unicorn/no-array-reduce -- Several solids become one, step by step. */
import { ask } from './ask.js';
import { makePlane } from './vectors.js';

// A side of an outline: `s` and `e` are its ends. `c` and `ccw` make it an arc, `r` and `a` (half axes and their turn) an
// arc of an ellipse, `p` a Bézier curve with these inner points and `t` a smooth curve through these points.
const radians = Math.PI / 180;
const add = ([a, b], [x, y], by = 1) => [a + x * by, b + y * by];
const minus = (a, b) => add(a, b, -1);
const dot = ([a, b], [x, y]) => a * x + b * y;
const cross = ([a, b], [x, y]) => a * y - b * x;
const size = ([x, y]) => Math.hypot(x, y);
const unit = (a) => {
  const long = size(a);
  return [a[0] / long, a[1] / long];
};
const polar = (long, angle) => [long * Math.cos(angle), long * Math.sin(angle)];
export const isSame = (a, b) => size(minus(a, b)) < 1e-9 * Math.max(1, size(a));
const bezier = (points, share) => {
  let row = points;
  while (row.length > 1) {
    const from = row;
    row = from.slice(1).map((point, i) => add([from[i][0] * (1 - share), from[i][1] * (1 - share)], point, share));
  }
  return row[0];
};
/** The angle at which an arc begins and how far it runs, against the clock. */
const sweepOf = ({ s, e, c, ccw, r, a = 0 }) => {
  const angle = (point) => {
    const [x, y] = minus(point, c);
    const [u, v] = [x * Math.cos(a) + y * Math.sin(a), y * Math.cos(a) - x * Math.sin(a)];
    return r ? Math.atan2(v / r[1], u / r[0]) : Math.atan2(y, x);
  };
  const from = angle(s);
  const by = ((((angle(e) - from) * (ccw ? 1 : -1)) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const whole = isSame(s, e) || by < 1e-12 ? 2 * Math.PI : by;
  return [from, ccw ? whole : -whole];
};
/** The point at a share of a side, by its own measure and not by length. */
export const pointOf = (side, share) => {
  if (side.c) {
    const [from, by] = sweepOf(side);
    const angle = from + by * share;
    if (!side.r) {
      return add(side.c, polar(size(minus(side.s, side.c)), angle));
    }
    const [x, y] = [side.r[0] * Math.cos(angle), side.r[1] * Math.sin(angle)];
    const [c, s] = [Math.cos(side.a), Math.sin(side.a)];
    return add(side.c, [x * c - y * s, x * s + y * c]);
  }
  if (side.p) {
    return bezier([side.s, ...side.p, side.e], share);
  }
  if (side.t) {
    const at = share * (side.t.length - 1);
    const i = Math.min(side.t.length - 2, Math.floor(at));
    return add(side.t[i], minus(side.t[i + 1], side.t[i]), at - i);
  }
  return add(side.s, minus(side.e, side.s), share);
};
/** The direction at one end. */
const wayOf = (side, isEnd) => {
  if (side.c && !side.r) {
    const [x, y] = minus(isEnd ? side.e : side.s, side.c);
    return unit(side.ccw ? [-y, x] : [y, -x]);
  }
  if (side.p) {
    const points = [side.s, ...side.p, side.e];
    return unit(isEnd ? minus(side.e, points.at(-2)) : minus(points[1], side.s));
  }
  const step = 1e-6;
  return unit(isEnd ? minus(side.e, pointOf(side, 1 - step)) : minus(pointOf(side, step), side.s));
};
const reversed = (side) => ({
  ...side,
  s: side.e,
  e: side.s,
  ...(side.c && { ccw: !side.ccw }),
  ...(side.p && { p: side.p.toReversed() }),
  ...(side.t && { t: side.t.toReversed() }),
});
/** Moved by a turn, a mirror or a scale: `at` moves a point, and `by` is how much larger everything gets. */
const movedSide = (side, { at, isMirror = false, by = 1, turn = (angle) => angle }) => ({
  ...side,
  s: at(side.s),
  e: at(side.e),
  ...(side.c && { c: at(side.c), ccw: side.ccw !== isMirror }),
  ...(side.r && { r: side.r.map((value) => value * by), a: turn(side.a) }),
  ...(side.p && { p: side.p.map(at) }),
  ...(side.t && { t: side.t.map(at) }),
});

/** A curve through or beside points, which has no centre. */
const isFree = (side) => Boolean(side.p) || Boolean(side.t);
const isBent = (side) => Boolean(side.c) || isFree(side);

const arc = (s, middle, end) => {
  const [u, v] = [minus(middle, s), minus(end, s)];
  const twice = 2 * cross(u, v);
  if (Math.abs(twice) < 1e-12 * size(u) * size(v)) {
    throw new Error('The three points of an arc lie on one line');
  }
  const [a, b] = [dot(u, u), dot(v, v)];
  const c = add(s, [(v[1] * a - u[1] * b) / twice, (u[0] * b - v[0] * a) / twice]);
  return { s, e: end, c, ccw: twice > 0 };
};
const tangentArc = (s, way, end) => {
  const chord = minus(end, s);
  const normal = [-way[1], way[0]];
  const down = 2 * dot(normal, chord);
  if (Math.abs(down) < 1e-12 * size(chord)) {
    return { s, e: end };
  }
  const by = dot(chord, chord) / down;
  return { s, e: end, c: add(s, normal, by), ccw: by > 0 };
};

/** Where two sides cross when each is moved to its left by `by`. Only straight lines and arcs. */
const crossings = (first, second, by) => {
  const moved = (side) => {
    if (isFree(side) || side.r) {
      throw new Error('SolidGrad rounds only corners between straight lines and arcs');
    }
    if (side.c) {
      return { c: side.c, long: size(minus(side.s, side.c)) - (side.ccw ? by : -by) };
    }
    const way = unit(minus(side.e, side.s));
    return { at: add(side.s, [-way[1], way[0]], by), way };
  };
  const [a, b] = [moved(first), moved(second)];
  if (a.long <= 0 || b.long <= 0) {
    return [];
  }
  if (a.way && b.way) {
    const down = cross(a.way, b.way);
    return Math.abs(down) < 1e-10 ? [] : [add(a.at, a.way, cross(minus(b.at, a.at), b.way) / down)];
  }
  const [line, round] = a.way ? [a, b] : [b, a];
  if (line.way) {
    const near = dot(minus(round.c, line.at), line.way);
    const off = cross(line.way, minus(round.c, line.at));
    const half = round.long ** 2 - off ** 2;
    return half < 0 ? [] : [-1, 1].map((sign) => add(line.at, line.way, near + sign * Math.sqrt(half)));
  }
  const between = minus(b.c, a.c);
  const far = size(between);
  const along = (far ** 2 + a.long ** 2 - b.long ** 2) / (2 * far);
  const half = a.long ** 2 - along ** 2;
  if (!(far > 1e-12) || half < 0) {
    return [];
  }
  const way = unit(between);
  return [-1, 1].map((sign) => add(add(a.c, way, along), [-way[1], way[0]], sign * Math.sqrt(half)));
};
/** The point of a side, or of the line or circle it is on, that is nearest to a point. */
const footOf = (side, point) => {
  if (side.c) {
    return add(side.c, unit(minus(point, side.c)), size(minus(side.s, side.c)));
  }
  const way = unit(minus(side.e, side.s));
  return add(side.s, way, dot(minus(point, side.s), way));
};
const holds = (side, point) => {
  if (!side.c) {
    const chord = minus(side.e, side.s);
    const share = dot(minus(point, side.s), chord) / dot(chord, chord);
    return share > -1e-9 && share < 1 + 1e-9;
  }
  return Math.abs(sweepOf({ ...side, e: point })[1]) < Math.abs(sweepOf(side)[1]) + 1e-9;
};
/** The corner between two sides, rounded or cut off. */
const corner = (first, second, radius, isRound) => {
  const turn = cross(wayOf(first, true), wayOf(second, false));
  if (Math.abs(turn) < 1e-10) {
    return [first, second];
  }
  const by = turn > 0 ? Math.abs(radius) : -Math.abs(radius);
  const found = crossings(first, second, by)
    .map((c) => ({ c, from: footOf(first, c), to: footOf(second, c) }))
    .filter(({ from, to }) => holds(first, from) && holds(second, to))
    .toSorted((a, b) => size(minus(a.c, first.e)) - size(minus(b.c, first.e)));
  if (found.length === 0) {
    throw new Error(`A corner has no room for a rounding of ${radius} mm`);
  }
  const { c, from, to } = found[0];
  const between = isRound ? { s: from, e: to, c, ccw: turn > 0 } : { s: from, e: to };
  return [{ ...first, e: from }, between, { ...second, s: to }].filter(
    (side) => side === between || !isSame(side.s, side.e),
  );
};

/** `[outline, ...holes]`, or two drawings and what is done with them. */
const walk = (tree, change) =>
  tree.op ? { op: tree.op, a: walk(tree.a, change), b: walk(tree.b, change) } : { rings: tree.rings.map(change) };
export const isOpen = (ring) => !isSame(ring[0].s, ring.at(-1).e);
/** Only outlines and holes, as a list for each piece. */
export const flattened = (tree) => {
  if (!tree.op) {
    return [tree.rings];
  }
  const found = ask({ op: 'outline', shape: raised(tree) });
  if (found.length === 0) {
    throw new Error('Nothing is left of the drawing');
  }
  return found;
};
/** One solid for a drawing. `make` gets the rings of a piece and how deep it is among what is cut away. */
export const solidOf = (tree, make, level = 0) => {
  if (!tree.op) {
    return make(tree.rings, level);
  }
  const a = solidOf(tree.a, make, level);
  return ask({ op: tree.op, a, b: solidOf(tree.b, make, tree.op === 'union' ? level : level + 1) });
};
const raised = (tree) =>
  solidOf(tree, (rings, level) => {
    const shape = ask({ op: 'extrude', rings, along: [0, 0, 1 + 2 * level] });
    return level
      ? ask({
          op: 'place',
          shape,
          to: [
            [1, 0, 0, 0],
            [0, 1, 0, 0],
            [0, 0, 1, -level],
          ],
        })
      : shape;
  });

export class CornerFinder {
  filters = [];
  when(filter) {
    this.filters.push(filter);
    return this;
  }
  inList(points) {
    return this.when(({ point }) => points.some((other) => isSame(point, other)));
  }
  atDistance(distance, point = [0, 0]) {
    return this.when(({ point: at }) => Math.abs(size(minus(at, point)) - distance) < 1e-9);
  }
  atPoint(point) {
    return this.when(({ point: at }) => size(minus(at, point)) < 1e-9);
  }
  inBox([x, y], [u, v]) {
    const [left, right, low, high] = [Math.min(x, u), Math.max(x, u), Math.min(y, v), Math.max(y, v)];
    return this.when(({ point: at }) => at[0] >= left && at[0] <= right && at[1] >= low && at[1] <= high);
  }
  ofAngle(angle) {
    return this.when(({ way, next }) => {
      const between = Math.acos(Math.min(1, Math.max(-1, dot(way, next)))) / radians;
      return Math.abs(180 - between - angle) < 1e-9 || Math.abs(between - angle) < 1e-9;
    });
  }
  not(build) {
    const inner = build(new CornerFinder());
    return this.when((it) => !inner.shouldKeep(it));
  }
  either(builds) {
    const inner = builds.map((build) => build(new CornerFinder()));
    return this.when((it) => inner.some((finder) => finder.shouldKeep(it)));
  }
  and(builds) {
    for (const build of builds) {
      build(this);
    }
    return this;
  }
  shouldKeep(it) {
    return this.filters.every((filter) => filter(it));
  }
}

const cornered = (ring, radius, isRound, finder) => {
  const wanted = (first, second) =>
    !finder || finder.shouldKeep({ point: first.e, way: wayOf(first, true), next: wayOf(second, false) });
  const sides = [ring[0]];
  for (const second of ring.slice(1)) {
    const first = sides.pop();
    sides.push(...(wanted(first, second) ? corner(first, second, radius, isRound) : [first, second]));
  }
  if (sides.length > 1 && !isOpen(sides)) {
    const [first, second] = [sides.pop(), sides.shift()];
    sides.push(...(wanted(first, second) ? corner(first, second, radius, isRound) : [first, second]));
  }
  return sides;
};
const areaOf = (ring) => {
  const points = ring.flatMap((side) =>
    Array.from({ length: isBent(side) ? 16 : 1 }, (_, i) => pointOf(side, isBent(side) ? i / 16 : i)),
  );
  return points.reduce((sum, point, i) => sum + cross(point, points[(i + 1) % points.length]) / 2, 0);
};
/** A ring moved outwards by `by`, or inwards. */
const offsetRing = (ring, by) => {
  const isAgainst = areaOf(ring) > 0;
  const left = isAgainst ? -by : by;
  const joined = [];
  const moved = ring.map((side) => {
    if (isFree(side) || side.r) {
      throw new Error('SolidGrad moves only outlines of straight lines and arcs outwards or inwards');
    }
    if (side.c) {
      const long = size(minus(side.s, side.c));
      const now = long - (side.ccw ? left : -left);
      if (now <= 1e-9) {
        throw new Error('An arc of the drawing is too small to move it in this far');
      }
      return {
        ...side,
        s: add(side.c, minus(side.s, side.c), now / long),
        e: add(side.c, minus(side.e, side.c), now / long),
      };
    }
    const way = unit(minus(side.e, side.s));
    return { s: add(side.s, [-way[1], way[0]], left), e: add(side.e, [-way[1], way[0]], left) };
  });
  const ends = ring.map((side, i) => {
    const next = (i + 1) % ring.length;
    if (isSame(moved[i].e, moved[next].s)) {
      return undefined;
    }
    const turn = cross(wayOf(side, true), wayOf(ring[next], false));
    if (turn * left < 0) {
      return { round: { s: moved[i].e, e: moved[next].s, c: side.e, ccw: turn > 0 } };
    }
    const at = crossings(side, ring[next], left).toSorted((a, b) => size(minus(a, side.e)) - size(minus(b, side.e)))[0];
    if (!at) {
      throw new Error('The drawing cannot be moved in this far');
    }
    return { at };
  });
  for (const [i, side] of moved.entries()) {
    const before = ends[(i + ring.length - 1) % ring.length];
    const now = { ...side, ...(before?.at && { s: before.at }), ...(ends[i]?.at && { e: ends[i].at }) };
    if (!side.c && dot(minus(now.e, now.s), minus(side.e, side.s)) <= 0) {
      throw new Error('The drawing cannot be moved in this far');
    }
    joined.push(now);
    if (ends[i]?.round) {
      joined.push(ends[i].round);
    }
  }
  return joined;
};

export class Drawing {
  constructor(tree) {
    this.tree = tree;
  }
  clone() {
    return this;
  }
  delete() {
    return undefined;
  }
  #moved(how) {
    return new Drawing(walk(this.tree, (ring) => ring.map((side) => movedSide(side, how))));
  }
  translate(x, y = 0) {
    const by = Array.isArray(x) ? x : [x, y];
    return this.#moved({ at: (point) => add(point, by) });
  }
  rotate(angle, center = [0, 0]) {
    const quarter = angle / 90;
    const exact = Number.isInteger(quarter)
      ? [
          [1, 0],
          [0, 1],
          [-1, 0],
          [0, -1],
        ][((quarter % 4) + 4) % 4]
      : undefined;
    const [c, s] = exact ?? polar(1, angle * radians);
    const at = (point) => {
      const [x, y] = minus(point, center);
      return add(center, [x * c - y * s, x * s + y * c]);
    };
    return this.#moved({ at, turn: (a) => a + angle * radians });
  }
  scale(by, center = [0, 0]) {
    return this.#moved({ at: (point) => add(center, minus(point, center), by), by });
  }
  mirror(way = [1, 0], origin = [0, 0], mode = 'center') {
    if (mode === 'center') {
      return this.rotate(180, way);
    }
    const along = unit(way);
    const at = (point) => {
      const from = minus(point, origin);
      const beside = cross(along, from);
      return add(origin, add(from, [-along[1], along[0]], -2 * beside));
    };
    return this.#moved({ at, isMirror: true, turn: (a) => 2 * Math.atan2(along[1], along[0]) - a });
  }
  #with(op, other) {
    return new Drawing({ op, a: this.tree, b: other.tree });
  }
  cut(other) {
    return this.#with('cut', other);
  }
  fuse(other) {
    return this.#with('union', other);
  }
  intersect(other) {
    return this.#with('common', other);
  }
  /** The same drawing with every ring changed, after its pieces are put together. */
  #changed(change) {
    const pieces = flattened(this.tree).map((rings) => ({ rings: rings.map((ring, i) => change(ring, i > 0)) }));
    return new Drawing(pieces.reduce((a, b) => ({ op: 'union', a, b })));
  }
  fillet(radius, filter) {
    const finder = filter?.(new CornerFinder(), this);
    return this.#changed((ring) => cornered(ring, radius, true, finder));
  }
  chamfer(radius, filter) {
    const finder = filter?.(new CornerFinder(), this);
    return this.#changed((ring) => cornered(ring, radius, false, finder));
  }
  offset(distance) {
    return this.#changed((ring, isHole) => offsetRing(ring, isHole ? -distance : distance));
  }
  get blueprint() {
    const [outline] = flattened(this.tree)[0];
    return { firstPoint: outline[0].s, lastPoint: outline.at(-1).e };
  }
  get boundingBox() {
    const points = flattened(this.tree).flatMap(([outline]) =>
      outline.flatMap((side) => {
        const extremes = [];
        if (side.c && !side.r) {
          const long = size(minus(side.s, side.c));
          extremes.push(
            ...[0, 1, 2, 3]
              .map((i) => add(side.c, polar(long, (i * Math.PI) / 2)))
              .filter((point) => holds(side, point)),
          );
        } else if (isBent(side)) {
          extremes.push(...Array.from({ length: 65 }, (_, i) => pointOf(side, i / 64)));
        }
        return [side.s, side.e, ...extremes];
      }),
    );
    const [xs, ys] = [points.map(([x]) => x), points.map(([, y]) => y)];
    const [low, high] = [
      [Math.min(...xs), Math.min(...ys)],
      [Math.max(...xs), Math.max(...ys)],
    ];
    return {
      bounds: [low, high],
      center: [(low[0] + high[0]) / 2, (low[1] + high[1]) / 2],
      width: high[0] - low[0],
      height: high[1] - low[1],
      delete: () => undefined,
    };
  }
  sketchOnPlane(plane, origin) {
    return Drawing.sketch(this, makePlane(plane, origin));
  }
  sketchOnFace() {
    throw new Error('SolidGrad cannot draw on a face yet. Replicad can');
  }
  toSVGPaths() {
    return [];
  }
}

const shares = (config) => {
  const isWay = (it) => it === 'symmetric' || typeof it === 'number' || (Array.isArray(it) && it.length === 2);
  const {
    endTangent = 0,
    startTangent,
    startFactor = 1,
    endFactor = 1,
  } = isWay(config) ? { endTangent: config } : (config ?? { endTangent: [1, 0] });
  const way = (it) => (typeof it === 'number' ? polar(1, it * radians) : it);
  return { endTangent: way(endTangent), startTangent: way(startTangent), startFactor, endFactor };
};

/** The centre form of an arc of an ellipse that is given by its ends, as an SVG has it. */
const ellipse = (s, end, [rx, ry], a, isLong, isAgainst) => {
  const [c, n] = [Math.cos(a), Math.sin(a)];
  const half = [(s[0] - end[0]) / 2, (s[1] - end[1]) / 2];
  const [x, y] = [half[0] * c + half[1] * n, half[1] * c - half[0] * n];
  const over = Math.hypot(x / rx, y / ry);
  const [u, v] = over > 1 ? [rx * over, ry * over] : [rx, ry];
  const sum = (u * y) ** 2 + (v * x) ** 2;
  const by = (isLong === isAgainst ? -1 : 1) * Math.sqrt(Math.max(0, ((u * v) ** 2 - sum) / sum));
  const [p, q] = [(by * u * y) / v, (-by * v * x) / u];
  const center = [p * c - q * n + (s[0] + end[0]) / 2, p * n + q * c + (s[1] + end[1]) / 2];
  return { s, e: end, c: center, r: [u, v], a, ccw: isAgainst };
};

export class DrawingPen {
  sides = [];
  #next;
  constructor(origin = [0, 0]) {
    this.at = [origin[0], origin[1]];
    this.first = this.at;
  }
  /** What a finished outline becomes. */
  finish(sides) {
    return new Drawing({ rings: [sides] });
  }
  get penPosition() {
    return [...this.at];
  }
  get penAngle() {
    const last = this.sides.at(-1);
    return last ? Math.atan2(...wayOf(last, true).toReversed()) / radians : 0;
  }
  #last(what) {
    const last = this.sides.at(-1);
    if (!last) {
      throw new Error(`You need a previous curve to sketch a ${what}`);
    }
    return wayOf(last, true);
  }
  #add(side) {
    if (![...side.s, ...side.e].every((it) => Number.isFinite(it))) {
      throw new TypeError('A drawing needs numbers');
    }
    this.at = side.e;
    if (this.#next) {
      const last = this.sides.pop();
      this.sides.push(...corner(last, side, ...this.#next));
      this.#next = undefined;
    } else {
      this.sides.push(side);
    }
    return this;
  }
  movePointerTo([x, y]) {
    if (this.sides.length > 0) {
      throw new Error('You can only move the pointer if there is no curve defined');
    }
    this.at = [x, y];
    this.first = this.at;
    return this;
  }
  lineTo([x, y]) {
    return this.#add({ s: this.at, e: [x, y] });
  }
  line(x, y) {
    return this.lineTo(add(this.at, [x, y]));
  }
  vLine(by) {
    return this.line(0, by);
  }
  hLine(by) {
    return this.line(by, 0);
  }
  vLineTo(y) {
    return this.lineTo([this.at[0], y]);
  }
  hLineTo(x) {
    return this.lineTo([x, this.at[1]]);
  }
  polarLineTo([long, angle]) {
    return this.lineTo(polar(long, angle * radians));
  }
  polarLine(long, angle) {
    return this.line(...polar(long, angle * radians));
  }
  tangentLine(long) {
    const [x, y] = this.#last('tangent line');
    return this.line(x * long, y * long);
  }
  threePointsArcTo(end, middle) {
    return this.#add(arc(this.at, middle, [end[0], end[1]]));
  }
  threePointsArc(x, y, viaX, viaY) {
    return this.threePointsArcTo(add(this.at, [x, y]), add(this.at, [viaX, viaY]));
  }
  sagittaArcTo(end, sagitta) {
    const [x, y] = unit(minus(end, this.at));
    const middle = add(this.at, minus(end, this.at), 0.5);
    return this.threePointsArcTo(end, add(middle, [-y, x], sagitta));
  }
  sagittaArc(x, y, sagitta) {
    return this.sagittaArcTo(add(this.at, [x, y]), sagitta);
  }
  vSagittaArc(by, sagitta) {
    return this.sagittaArc(0, by, sagitta);
  }
  hSagittaArc(by, sagitta) {
    return this.sagittaArc(by, 0, sagitta);
  }
  bulgeArcTo(end, bulge) {
    return bulge ? this.sagittaArcTo(end, (-bulge * size(minus(end, this.at))) / 2) : this.lineTo(end);
  }
  bulgeArc(x, y, bulge) {
    return this.bulgeArcTo(add(this.at, [x, y]), bulge);
  }
  vBulgeArc(by, bulge) {
    return this.bulgeArc(0, by, bulge);
  }
  hBulgeArc(by, bulge) {
    return this.bulgeArc(by, 0, bulge);
  }
  tangentArcTo([x, y]) {
    return this.#add(tangentArc(this.at, this.#last('tangent arc'), [x, y]));
  }
  tangentArc(x, y) {
    return this.tangentArcTo(add(this.at, [x, y]));
  }
  ellipseTo(end, across, up, rotation = 0, isLong = false, isAgainst = false) {
    return this.#add(ellipse(this.at, [end[0], end[1]], [across, up], rotation * radians, isLong, isAgainst));
  }
  ellipse(x, y, ...rest) {
    return this.ellipseTo(add(this.at, [x, y]), ...rest);
  }
  halfEllipseTo(end, small, isAgainst = false) {
    const by = minus(this.at, end);
    return this.ellipseTo(end, size(by) / 2, small, Math.atan2(by[1], by[0]) / radians, true, isAgainst);
  }
  halfEllipse(x, y, ...rest) {
    return this.halfEllipseTo(add(this.at, [x, y]), ...rest);
  }
  bezierCurveTo(end, controls) {
    const p = Array.isArray(controls[0]) ? controls : [controls];
    return this.#add({ s: this.at, e: [end[0], end[1]], p: p.map(([x, y]) => [x, y]) });
  }
  quadraticBezierCurveTo(end, control) {
    return this.bezierCurveTo(end, [control]);
  }
  cubicBezierCurveTo(end, first, second) {
    return this.bezierCurveTo(end, [first, second]);
  }
  smoothSplineTo(end, config) {
    const { endTangent, startTangent, startFactor, endFactor } = shares(config);
    const reach = size(minus(end, this.at)) / 4;
    const before = this.sides.at(-1);
    const from = unit(startTangent ?? (before ? wayOf(before, true) : [1, 0]));
    const until = endTangent === 'symmetric' ? [-from[0], -from[1]] : unit(endTangent);
    return this.cubicBezierCurveTo(end, add(this.at, from, startFactor * reach), add(end, until, -endFactor * reach));
  }
  smoothSpline(x, y, config) {
    return this.smoothSplineTo(add(this.at, [x, y]), config);
  }
  customCorner(radius, mode = 'fillet') {
    if (this.sides.length === 0) {
      throw new Error('You need a curve defined to fillet the angle');
    }
    if (typeof radius !== 'number' || mode === 'dogbone') {
      throw new TypeError('SolidGrad knows only round and bevelled corners');
    }
    this.#next = radius ? [radius, mode === 'fillet'] : undefined;
    return this;
  }
  #closed() {
    return isSame(this.at, this.first) ? this : this.lineTo(this.first);
  }
  done() {
    return this.finish(this.sides);
  }
  close() {
    return this.#closed().done();
  }
  closeWithMirror() {
    if (isSame(this.at, this.first)) {
      throw new Error('Cannot close with a mirror when the sketch is already closed');
    }
    const along = unit(minus(this.at, this.first));
    const at = (point) => {
      const from = minus(point, this.first);
      return add(this.first, add(from, [-along[1], along[0]], -2 * cross(along, from)));
    };
    const turn = (a) => 2 * Math.atan2(along[1], along[0]) - a;
    const back = this.sides.toReversed().map((side) => reversed(movedSide(side, { at, isMirror: true, turn })));
    // The mirrored first point is the first point, but rounding may have moved it.
    back.at(-1).e = this.first;
    this.sides.push(...back);
    return this.done();
  }
  closeWithCustomCorner(radius, mode = 'fillet') {
    this.#closed();
    if (radius) {
      const [first, second] = [this.sides.pop(), this.sides.shift()];
      this.sides.push(...corner(first, second, radius, mode === 'fillet'));
    }
    return this.done();
  }
}

export const draw = (at) => new DrawingPen(at);
export const drawCircle = (radius) =>
  new Drawing({ rings: [[{ s: [-radius, 0], e: [-radius, 0], c: [0, 0], ccw: true }]] });
export const drawEllipse = (across, up) =>
  across === up
    ? drawCircle(across)
    : new Drawing({ rings: [[{ s: [across, 0], e: [across, 0], c: [0, 0], r: [across, up], a: 0, ccw: true }]] });
export const drawPolysides = (radius, count, sagitta = 0) => {
  const points = Array.from({ length: count }, (_, i) => {
    const angle = (-2 * Math.PI * i) / count;
    return [radius * Math.sin(angle), radius * Math.cos(angle)];
  });
  const pen = draw(points.at(-1));
  for (const point of points) {
    if (sagitta) {
      pen.sagittaArcTo(point, sagitta);
    } else {
      pen.lineTo(point);
    }
  }
  return pen.done();
};
export const drawRoundedRectangle = (width, height, r = 0) => {
  const { rx: inputX = 0, ry: inputY = 0 } = typeof r === 'number' ? { rx: r, ry: r } : r;
  let [rx, ry] = [Math.min(inputX, width / 2), Math.min(inputY, height / 2)];
  if (!rx || !ry) {
    [rx, ry] = [0, 0];
  }
  const pen = draw([Math.min(0, -(width / 2 - rx)), -height / 2]);
  const round = (x, y) => {
    if (rx && rx === ry) {
      pen.tangentArc(x, y);
    } else if (rx) {
      pen.ellipse(x, y, rx, ry, 0, false, true);
    }
  };
  // The first corner of a shape without straight sides has nothing before it to go on from.
  if (rx === width / 2 && rx === ry) {
    pen.ellipse(rx, ry, rx, ry, 0, false, true);
  } else {
    if (rx < width / 2) {
      pen.hLine(width - 2 * rx);
    }
    round(rx, ry);
  }
  if (ry < height / 2) {
    pen.vLine(height - 2 * ry);
  }
  round(-rx, ry);
  if (rx < width / 2) {
    pen.hLine(-(width - 2 * rx));
  }
  round(-rx, -ry);
  if (ry < height / 2) {
    pen.vLine(-(height - 2 * ry));
  }
  round(rx, -ry);
  return pen.close();
};
export const drawPointsInterpolation = (points, _, { closeShape: isClosed = false } = {}) => {
  const t = points.map(([x, y]) => [x, y]);
  const sides = [{ s: t[0], e: t.at(-1), t }];
  if (isClosed && !isSame(t[0], t.at(-1))) {
    sides.push({ s: t.at(-1), e: t[0] });
  }
  return new Drawing({ rings: [sides] });
};
export const drawParametricFunction = (at, { pointsCount = 400, start = 0, stop = 1, closeShape = false } = {}) =>
  drawPointsInterpolation(
    Array.from({ length: pointsCount + 1 }, (_, i) => at(start + (i * (stop - start)) / pointsCount)),
    {},
    { closeShape },
  );
