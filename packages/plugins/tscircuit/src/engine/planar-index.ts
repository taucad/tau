/**
 * Lookups over many points and segments of the board plane, held in typed arrays: a map keyed by an exact pair of
 * numbers, and the distance and side of a point against a region's contours without visiting every segment. Both
 * answer exactly what the plain search they replace answers.
 *
 * It lives in the lazily loaded engine, beside the relief builder that uses it.
 */

/* oxlint-disable no-bitwise -- integer hashing for open-addressing tables. */

import type { SimplePolygon } from '@tscircuit/manifold-2d';

/** A map from an exact pair of numbers to a non-negative integer, by open addressing. `-0` and `0` are one key. */
export class PairMap {
  #mask: number;
  #size = 0;
  #first: Float64Array;
  #second: Float64Array;
  /** Value + 1, so an empty slot is 0. */
  #values: Int32Array;

  public constructor(expected = 16) {
    const capacity = 2 ** Math.ceil(Math.log2(Math.max(16, expected * 2)));
    this.#mask = capacity - 1;
    this.#first = new Float64Array(capacity);
    this.#second = new Float64Array(capacity);
    this.#values = new Int32Array(capacity);
  }

  /** The value stored under a pair, or `-1`. */
  public get(first: number, second: number): number {
    return this.#values[this.#slotOf(first, second)]! - 1;
  }

  /** Stores a value under a pair, replacing any other. */
  public set(first: number, second: number, value: number): void {
    const slot = this.#slotOf(first, second);
    if (this.#values[slot] === 0) {
      this.#first[slot] = first;
      this.#second[slot] = second;
      this.#size++;
    }
    this.#values[slot] = value + 1;
    if (this.#size * 2 > this.#mask) {
      this.#grow();
    }
  }

  #slotOf(first: number, second: number): number {
    let hash = Math.imul(first, 0x9e_37_79_b1) ^ Math.imul(second, 0x85_eb_ca_77);
    hash = Math.imul(hash ^ (hash >>> 15), 0x2c_1b_3c_6d);
    let slot = (hash ^ (hash >>> 13)) & this.#mask;
    while (this.#values[slot] !== 0 && (this.#first[slot] !== first || this.#second[slot] !== second)) {
      slot = (slot + 1) & this.#mask;
    }
    return slot;
  }

  #grow(): void {
    const [first, second, values] = [this.#first, this.#second, this.#values];
    const capacity = values.length * 2;
    this.#mask = capacity - 1;
    this.#first = new Float64Array(capacity);
    this.#second = new Float64Array(capacity);
    this.#values = new Int32Array(capacity);
    for (const [slot, value] of values.entries()) {
      if (value !== 0) {
        const target = this.#slotOf(first[slot]!, second[slot]!);
        this.#first[target] = first[slot]!;
        this.#second[target] = second[slot]!;
        this.#values[target] = value;
      }
    }
  }
}

/**
 * Distance from a point to a segment.
 * @param ax - The segment's start x.
 * @param ay - The segment's start y.
 * @param bx - The segment's end x.
 * @param by - The segment's end y.
 * @param x - The point's x.
 * @param y - The point's y.
 * @returns Millimetres.
 */
// oxlint-disable-next-line eslint/max-params -- called per vertex and segment, where a tuple would allocate.
export const distanceToSegment = (ax: number, ay: number, bx: number, by: number, x: number, y: number): number => {
  const dx = bx - ax;
  const dy = by - ay;
  const length = dx * dx + dy * dy;
  const t = length === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / length));
  return Math.hypot(x - (ax + t * dx), y - (ay + t * dy));
};

/** Consecutive segments per leaf box of a {@link ContourIndex}. */
const leafSize = 8;
/** How much nearer than computed a box's far side may lie, so rounding never skips the nearest segment. */
const boxSlack = 1 - 1e-9;

/**
 * The segments of a region's contours under a binary tree of bounding boxes. Consecutive segments of a contour lie
 * beside each other, so the tree splits their order in halves and needs no sorting.
 */
export class ContourIndex {
  /** `[ax, ay, bx, by, ...]` per segment. */
  readonly #segments: Float64Array;
  readonly #leaves: number;
  /** `[minX, minY, maxX, maxY, ...]` per node, a heap: the children of `n` are `2n` and `2n + 1`, the root is 1. */
  readonly #boxes: Float64Array;
  readonly #stack = new Int32Array(128);

  public constructor(contours: readonly SimplePolygon[]) {
    const count = contours.reduce((total, contour) => total + contour.length, 0);
    const segments = new Float64Array(count * 4);
    let at = 0;
    for (const contour of contours) {
      for (let index = 0, previous = contour.length - 1; index < contour.length; previous = index++) {
        const [start, end] = [contour[previous]!, contour[index]!];
        segments[at++] = start[0];
        segments[at++] = start[1];
        segments[at++] = end[0];
        segments[at++] = end[1];
      }
    }
    this.#segments = segments;
    this.#leaves = 2 ** Math.ceil(Math.log2(Math.max(1, Math.ceil(count / leafSize))));
    const boxes = new Float64Array(this.#leaves * 8);
    for (let node = 0; node < this.#leaves * 2; node++) {
      boxes.set([Infinity, Infinity, -Infinity, -Infinity], node * 4);
    }
    for (let segment = 0; segment < count; segment++) {
      const box = (this.#leaves + Math.floor(segment / leafSize)) * 4;
      for (let axis = 0; axis < 2; axis++) {
        const [a, b] = [segments[segment * 4 + axis]!, segments[segment * 4 + axis + 2]!];
        boxes[box + axis] = Math.min(boxes[box + axis]!, a, b);
        boxes[box + axis + 2] = Math.max(boxes[box + axis + 2]!, a, b);
      }
    }
    for (let node = this.#leaves - 1; node >= 1; node--) {
      for (let axis = 0; axis < 2; axis++) {
        boxes[node * 4 + axis] = Math.min(boxes[node * 8 + axis]!, boxes[node * 8 + 4 + axis]!);
        boxes[node * 4 + axis + 2] = Math.max(boxes[node * 8 + axis + 2]!, boxes[node * 8 + 6 + axis]!);
      }
    }
    this.#boxes = boxes;
  }

  /**
   * Distance from a point to the nearest contour edge.
   * @param x - The point's x.
   * @param y - The point's y.
   * @param limit - A distance to look within.
   * @returns Millimetres, or `limit` when no edge is nearer than it.
   */
  public distance(x: number, y: number, limit = Number.POSITIVE_INFINITY): number {
    const segments = this.#segments;
    const stack = this.#stack;
    let nearest = limit;
    let depth = 1;
    stack[0] = 1;
    while (depth > 0) {
      const node = stack[--depth]!;
      if (this.#boxDistance(node, x, y) * boxSlack - 1e-12 >= nearest) {
        continue;
      }
      if (node >= this.#leaves) {
        const first = (node - this.#leaves) * leafSize * 4;
        const last = Math.min(first + leafSize * 4, segments.length);
        for (let at = first; at < last; at += 4) {
          const distance = distanceToSegment(
            segments[at]!,
            segments[at + 1]!,
            segments[at + 2]!,
            segments[at + 3]!,
            x,
            y,
          );
          if (distance < nearest) {
            nearest = distance;
          }
        }
        continue;
      }
      // The nearer child is searched first, so the other is often skipped.
      const [left, right] = [node * 2, node * 2 + 1];
      const leftFirst = this.#boxDistance(left, x, y) <= this.#boxDistance(right, x, y);
      stack[depth++] = leftFirst ? right : left;
      stack[depth++] = leftFirst ? left : right;
    }
    return nearest;
  }

  /**
   * Whether a point is inside the region the contours bound (even-odd).
   * @param x - The point's x.
   * @param y - The point's y.
   * @returns `true` inside.
   */
  public contains(x: number, y: number): boolean {
    const segments = this.#segments;
    const boxes = this.#boxes;
    const stack = this.#stack;
    let inside = false;
    let depth = 1;
    stack[0] = 1;
    while (depth > 0) {
      const node = stack[--depth]!;
      // Only an edge that spans `y` and reaches past `x` can cross the ray; a hair of slack covers the crossing's
      // rounding.
      const right = boxes[node * 4 + 2]!;
      if (boxes[node * 4 + 1]! > y || boxes[node * 4 + 3]! < y || right + 1e-9 * (1 + Math.abs(right)) < x) {
        continue;
      }
      if (node < this.#leaves) {
        stack[depth++] = node * 2;
        stack[depth++] = node * 2 + 1;
        continue;
      }
      const first = (node - this.#leaves) * leafSize * 4;
      const last = Math.min(first + leafSize * 4, segments.length);
      for (let at = first; at < last; at += 4) {
        const [bx, by, ax, ay] = [segments[at]!, segments[at + 1]!, segments[at + 2]!, segments[at + 3]!];
        if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) {
          inside = !inside;
        }
      }
    }
    return inside;
  }

  #boxDistance(node: number, x: number, y: number): number {
    const boxes = this.#boxes;
    const at = node * 4;
    const dx = Math.max(boxes[at]! - x, 0, x - boxes[at + 2]!);
    const dy = Math.max(boxes[at + 1]! - y, 0, y - boxes[at + 3]!);
    // oxlint-disable-next-line unicorn/prefer-modern-math-apis -- `Math.hypot` is several times slower, and this is asked per box and vertex.
    return Math.sqrt(dx * dx + dy * dy);
  }
}

/** A box of the plane, `[minX, minY, maxX, maxY]`, millimetres. */
export type Box = readonly [number, number, number, number];

/** A side of a cell boxes are found by, millimetres. */
const boxCell = 1;

/** The cells a box lies in. */
const cellsOf = ([x0, y0, x1, y1]: Box): Array<readonly [number, number]> => {
  const cells: Array<readonly [number, number]> = [];
  for (let x = Math.floor(x0 / boxCell); x <= Math.floor(x1 / boxCell); x++) {
    for (let y = Math.floor(y0 / boxCell); y <= Math.floor(y1 / boxCell); y++) {
      cells.push([x, y]);
    }
  }
  return cells;
};

/** Boxes of the plane, each with the number of what it belongs to, found by the boxes they meet. */
export class BoxIndex {
  readonly #boxes: Box[] = [];
  readonly #owners: number[] = [];
  /** The boxes in each cell, by the place in the list that a cell has here. */
  readonly #places = new PairMap();
  readonly #cells: number[][] = [];

  /** Adds an owner's boxes. */
  public add(owner: number, boxes: readonly Box[]): void {
    for (const box of boxes) {
      const index = this.#boxes.push(box) - 1;
      this.#owners.push(owner);
      for (const [x, y] of cellsOf(box)) {
        let place = this.#places.get(x, y);
        if (place < 0) {
          place = this.#cells.push([]) - 1;
          this.#places.set(x, y, place);
        }
        this.#cells[place]!.push(index);
      }
    }
  }

  /** The owners of the boxes that some boxes, each widened by a margin, meet. */
  public meeting(boxes: readonly Box[], margin = 0): Set<number> {
    const owners = new Set<number>();
    for (const box of boxes) {
      const wide: Box = [box[0] - margin, box[1] - margin, box[2] + margin, box[3] + margin];
      for (const [x, y] of cellsOf(wide)) {
        const place = this.#places.get(x, y);
        for (const index of place < 0 ? [] : this.#cells[place]!) {
          const other = this.#boxes[index]!;
          if (other[0] <= wide[2] && other[2] >= wide[0] && other[1] <= wide[3] && other[3] >= wide[1]) {
            owners.add(this.#owners[index]!);
          }
        }
      }
    }
    return owners;
  }
}

/**
 * Gathers things that are linked, directly or through others.
 *
 * @param count - How many things there are.
 * @param linked - The things each one is linked to.
 * @returns The groups in the order of their first things, each in order.
 */
export const gathered = (count: number, linked: (index: number) => Iterable<number>): number[][] => {
  // Each thing points towards the first of its group.
  const first = Array.from({ length: count }, (_, index) => index);
  const firstOf = (index: number): number => {
    let at = index;
    while (first[at] !== at) {
      first[at] = first[first[at]!]!;
      at = first[at]!;
    }
    return at;
  };
  for (let index = 0; index < count; index++) {
    for (const other of linked(index)) {
      const [a, b] = [firstOf(index), firstOf(other)];
      first[Math.max(a, b)] = Math.min(a, b);
    }
  }
  const groups = new Map<number, number[]>();
  for (let index = 0; index < count; index++) {
    const own = firstOf(index);
    const group = groups.get(own);
    if (group) {
      group.push(index);
    } else {
      groups.set(own, [index]);
    }
  }
  return [...groups.values()];
};
