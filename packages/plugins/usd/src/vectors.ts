import type { Vector } from '#transform.js';

/** `from + to * share`. */
export const along = (from: Vector, to: Vector, share: number): Vector => [
  from[0] + to[0] * share,
  from[1] + to[1] * share,
  from[2] + to[2] * share,
];
/** The dot product. */
export const dot = (left: Vector, right: Vector): number =>
  left[0] * right[0] + left[1] * right[1] + left[2] * right[2];
/** The cross product. */
export const cross = (left: Vector, right: Vector): Vector => [
  left[1] * right[2] - left[2] * right[1],
  left[2] * right[0] - left[0] * right[2],
  left[0] * right[1] - left[1] * right[0],
];
/** How long a vector is. */
export const lengthOf = (vector: Vector): number => Math.hypot(...vector);
/** A vector made one unit long; next to nothing stays so. */
export const unit = (vector: Vector): Vector => {
  const size = Math.max(lengthOf(vector), 1e-12);
  return [vector[0] / size, vector[1] / size, vector[2] / size];
};
/** The direction from one point to another. */
export const way = (from: Vector, to: Vector): Vector => unit(along(to, from, -1));
/** How far apart two points are. */
export const apart = (left: Vector, right: Vector): number => lengthOf(along(left, right, -1));
/** The axis of the drawing that lies most across a direction, made square to it. */
export const leastAlong = (ahead: Vector): Vector => {
  const sizes = ahead.map((part) => Math.abs(part));
  const least = sizes.indexOf(Math.min(...sizes));
  return [0, 1, 2].map((axis) => (axis === least ? 1 : 0) - ahead[least]! * ahead[axis]!) as unknown as Vector;
};
