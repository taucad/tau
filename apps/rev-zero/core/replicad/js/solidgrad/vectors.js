// Points, directions, planes and moves, with the names Replicad has for them.
/* oxlint-disable typescript/no-unsafe-argument, typescript/no-unsafe-assignment, typescript/no-unsafe-call, typescript/no-unsafe-member-access, typescript/no-unsafe-return, typescript/restrict-plus-operands -- Models have no types here. */
/* oxlint-disable eslint/max-params -- The order of arguments is Replicad's, and a point beside a point reads best so. */

const radians = Math.PI / 180;
export const DEG2RAD = radians;
export const RAD2DEG = 180 / Math.PI;

export const add = (a, b, by = 1) => a.map((value, i) => value + b[i] * by);
export const dot = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0);
export const cross = ([a, b, c], [x, y, z]) => [b * z - c * y, c * x - a * z, a * y - b * x];
export const length = (a) => Math.hypot(...a);
export const unit = (a) => {
  const long = length(a);
  if (!(long > 1e-12)) {
    throw new Error('A direction has no length');
  }
  return a.map((value) => value / long);
};

const axes = { X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1], '-X': [-1, 0, 0], '-Y': [0, -1, 0], '-Z': [0, 0, -1] };

/** Three numbers from anything Replicad takes as a point or a direction. */
/** Nothing at all is no point either, and is refused with the same words. */
const points = (from) => {
  const { x, y, z } = from ?? {};
  return [x, y, z];
};
export const tuple = (from = [0, 0, 0]) => {
  if (from instanceof Vector) {
    return from.toTuple();
  }
  if (typeof from === 'string' && axes[from.toUpperCase()]) {
    return axes[from.toUpperCase()];
  }
  const [x, y, z = 0] = Array.isArray(from) ? from : points(from);
  if (![x, y, z].every((it) => Number.isFinite(it))) {
    throw new TypeError('A point needs two or three numbers');
  }
  return [x, y, z];
};

/** Turned about an axis through `at`. */
export const turned = (point, angle, at, way) => {
  const k = unit(way);
  const v = add(point, at, -1);
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  const along = dot(k, v) * (1 - c);
  const side = cross(k, v);
  return v.map((value, i) => value * c + side[i] * s + k[i] * along + at[i]);
};

export class Vector {
  constructor(from) {
    [this.x, this.y, this.z] = tuple(from);
  }
  get Length() {
    return length(this.toTuple());
  }
  get repr() {
    return `x: ${this.x}, y: ${this.y}, z: ${this.z}`;
  }
  toTuple() {
    return [this.x, this.y, this.z];
  }
  clone() {
    return new Vector(this);
  }
  delete() {
    return undefined;
  }
  add(other) {
    return new Vector(add(this.toTuple(), tuple(other)));
  }
  sub(other) {
    return new Vector(add(this.toTuple(), tuple(other), -1));
  }
  multiply(by) {
    return new Vector(this.toTuple().map((value) => value * by));
  }
  dot(other) {
    return dot(this.toTuple(), tuple(other));
  }
  cross(other) {
    return new Vector(cross(this.toTuple(), tuple(other)));
  }
  normalized() {
    return new Vector(unit(this.toTuple()));
  }
  normalize() {
    [this.x, this.y, this.z] = unit(this.toTuple());
    return this;
  }
  getCenter() {
    return this;
  }
  getAngle(other) {
    return Math.acos(Math.min(1, Math.max(-1, dot(unit(this.toTuple()), unit(tuple(other)))))) / radians;
  }
  equals(other, within = 1e-6) {
    return length(add(this.toTuple(), tuple(other), -1)) <= within;
  }
  projectToPlane(plane) {
    const from = add(this.toTuple(), plane.origin.toTuple(), -1);
    const normal = plane.zDir.toTuple();
    return new Vector(add(this.toTuple(), normal, -dot(from, normal)));
  }
  rotate(angle, at = [0, 0, 0], way = [0, 0, 1]) {
    [this.x, this.y, this.z] = turned(this.toTuple(), angle * radians, tuple(at), tuple(way));
    return this;
  }
}

/** The X axis that OpenCascade gives a plane which has only a normal. */
const beside = ([x, y, z]) => {
  const [a, b, c] = [Math.abs(x), Math.abs(y), Math.abs(z)];
  if (b <= a && b <= c) {
    return a > c ? [-z, 0, x] : [z, 0, -x];
  }
  if (a <= b && a <= c) {
    return b > c ? [0, -z, y] : [0, z, -y];
  }
  return a > b ? [-y, x, 0] : [y, -x, 0];
};

const named = {
  XY: [
    [1, 0, 0],
    [0, 0, 1],
  ],
  YZ: [
    [0, 1, 0],
    [1, 0, 0],
  ],
  ZX: [
    [0, 0, 1],
    [0, 1, 0],
  ],
  XZ: [
    [1, 0, 0],
    [0, -1, 0],
  ],
  YX: [
    [0, 1, 0],
    [0, 0, -1],
  ],
  ZY: [
    [0, 0, 1],
    [-1, 0, 0],
  ],
  front: [
    [1, 0, 0],
    [0, 0, 1],
  ],
  back: [
    [-1, 0, 0],
    [0, 0, -1],
  ],
  left: [
    [0, 0, 1],
    [-1, 0, 0],
  ],
  right: [
    [0, 0, -1],
    [1, 0, 0],
  ],
  top: [
    [1, 0, 0],
    [0, 1, 0],
  ],
  bottom: [
    [1, 0, 0],
    [0, -1, 0],
  ],
};

export class Plane {
  constructor(origin, xDirection, normal = [0, 0, 1]) {
    this.origin = new Vector(origin);
    this.zDir = new Vector(unit(tuple(normal)));
    const z = this.zDir.toTuple();
    const x = xDirection ? tuple(xDirection) : beside(z);
    this.yDir = new Vector(unit(cross(z, unit(x))));
    this.xDir = new Vector(unit(cross(this.yDir.toTuple(), z)));
  }
  delete() {
    return undefined;
  }
  clone() {
    return new Plane(this.origin, this.xDir, this.zDir);
  }
  translateTo(point) {
    return new Plane(point, this.xDir, this.zDir);
  }
  translate(x, y = 0, z = 0) {
    return this.translateTo(this.origin.add(typeof x === 'number' ? [x, y, z] : x));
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
  pivot(angle, way = [1, 0, 0]) {
    const [x, z] = [this.xDir, this.zDir].map((it) => it.clone().rotate(angle, [0, 0, 0], way));
    return new Plane(this.origin, x, z);
  }
  rotate2DAxes(angle) {
    return new Plane(this.origin, this.xDir.clone().rotate(angle, [0, 0, 0], this.zDir), this.zDir);
  }
  setOrigin2d(x, y) {
    this.origin = this.toWorldCoords([x, y]);
  }
  toWorldCoords(point) {
    const [x, y, z] = tuple(point);
    return this.origin.add(this.xDir.multiply(x)).add(this.yDir.multiply(y)).add(this.zDir.multiply(z));
  }
  toLocalCoords(point) {
    const from = new Vector(point).sub(this.origin);
    return new Vector([from.dot(this.xDir), from.dot(this.yDir), from.dot(this.zDir)]);
  }
}

export const createNamedPlane = (name, origin = [0, 0, 0]) => {
  if (!Object.hasOwn(named, name)) {
    throw new Error(`Could not find plane ${name}`);
  }
  const [x, normal] = named[name];
  return new Plane(typeof origin === 'number' ? normal.map((value) => value * origin) : origin, x, normal);
};
export const makePlane = (plane = 'XY', origin = undefined) =>
  plane instanceof Plane ? plane.clone() : createNamedPlane(plane, origin);

/** Rows of three by four, for a step that puts a shape elsewhere. */
export const move = {
  by: ([x, y, z]) => [
    [1, 0, 0, x],
    [0, 1, 0, y],
    [0, 0, 1, z],
  ],
  /** From the ground to a plane. */
  onto: ({ origin, xDir, yDir, zDir }) =>
    ['x', 'y', 'z'].map((axis) => [xDir[axis], yDir[axis], zDir[axis], origin[axis]]),
  turn(angle, at, way) {
    // A quarter turn about an axis has to stay exact, or faces that lie on each other no longer do.
    const turns = angle / 90;
    const exact = Number.isInteger(turns)
      ? [
          [1, 0],
          [0, 1],
          [-1, 0],
          [0, -1],
        ][((turns % 4) + 4) % 4]
      : undefined;
    const [c, s] = exact ?? [Math.cos(angle * radians), Math.sin(angle * radians)];
    const k = unit(way);
    const columns = [axes.X, axes.Y, axes.Z].map((axis) => {
      const side = cross(k, axis);
      return axis.map((value, i) => value * c + side[i] * s + k[i] * dot(k, axis) * (1 - c));
    });
    return [0, 1, 2].map((row) => {
      const turning = columns.map((column) => column[row]);
      return [...turning, at[row] - dot(turning, at)];
    });
  },
  mirror(at, way) {
    const n = unit(way);
    const by = 2 * dot(n, at);
    return [0, 1, 2].map((row) => [...n.map((value, i) => Number(i === row) - 2 * value * n[row]), n[row] * by]);
  },
};
