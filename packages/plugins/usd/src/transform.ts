import type { UsdValue } from '#usda-layer.js';

/**
 * Sixteen numbers, the rows of a USD matrix one after another. USD writes a point as a row before the matrix, so the
 * same numbers are a glTF matrix, which goes column by column and has the point after it.
 */
export type Matrix = readonly number[];
/** A point or a direction. */
export type Vector = readonly [number, number, number];

/** The transform that moves nothing. */
export const identityMatrix: Matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/**
 * Two transforms after each other.
 *
 * @param first - Applied first.
 * @param second - Applied to what comes of it.
 * @returns Both in one.
 */
export const multiply = (first: Matrix, second: Matrix): Matrix =>
  Array.from({ length: 16 }, (_unused, index) => {
    const row = index - (index % 4);
    const column = index % 4;
    return (
      first[row]! * second[column]! +
      first[row + 1]! * second[4 + column]! +
      first[row + 2]! * second[8 + column]! +
      first[row + 3]! * second[12 + column]!
    );
  });

/**
 * The determinant of the part that turns and stretches.
 *
 * @param matrix - An affine transform.
 * @returns The change in volume; negative when it mirrors.
 */
export const determinant = (matrix: Matrix): number =>
  matrix[0]! * (matrix[5]! * matrix[10]! - matrix[6]! * matrix[9]!) -
  matrix[1]! * (matrix[4]! * matrix[10]! - matrix[6]! * matrix[8]!) +
  matrix[2]! * (matrix[4]! * matrix[9]! - matrix[5]! * matrix[8]!);

/**
 * The way back.
 *
 * @param matrix - An affine transform.
 * @returns Its inverse, or `undefined` when it flattens space.
 */
export const invert = (matrix: Matrix): Matrix | undefined => {
  const size = determinant(matrix);
  if (!Number.isFinite(size) || Math.abs(size) < 1e-300) {
    return undefined;
  }
  const [a, b, c, , d, k, f, , g, h, i, , x, y, z] = matrix as number[];
  const back = [
    (k! * i! - f! * h!) / size,
    (c! * h! - b! * i!) / size,
    (b! * f! - c! * k!) / size,
    (f! * g! - d! * i!) / size,
    (a! * i! - c! * g!) / size,
    (c! * d! - a! * f!) / size,
    (d! * h! - k! * g!) / size,
    (b! * g! - a! * h!) / size,
    (a! * k! - b! * d!) / size,
  ];
  const moved = [0, 1, 2].map((axis) => -(x! * back[axis]! + y! * back[3 + axis]! + z! * back[6 + axis]!));
  return [
    back[0]!,
    back[1]!,
    back[2]!,
    0,
    back[3]!,
    back[4]!,
    back[5]!,
    0,
    back[6]!,
    back[7]!,
    back[8]!,
    0,
    moved[0]!,
    moved[1]!,
    moved[2]!,
    1,
  ];
};

/** Move by a vector. */
export const translation = ([x, y, z]: Vector): Matrix => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];

/** Stretch each axis. */
export const scaling = ([x, y, z]: Vector): Matrix => [x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1];

/** Where a point goes. */
export const applyToPoint = (matrix: Matrix, [x, y, z]: Vector): Vector => [
  x * matrix[0]! + y * matrix[4]! + z * matrix[8]! + matrix[12]!,
  x * matrix[1]! + y * matrix[5]! + z * matrix[9]! + matrix[13]!,
  x * matrix[2]! + y * matrix[6]! + z * matrix[10]! + matrix[14]!,
];

/** Which way a direction goes. */
export const applyToDirection = (matrix: Matrix, [x, y, z]: Vector): Vector => [
  x * matrix[0]! + y * matrix[4]! + z * matrix[8]!,
  x * matrix[1]! + y * matrix[5]! + z * matrix[9]!,
  x * matrix[2]! + y * matrix[6]! + z * matrix[10]!,
];

/**
 * Turn by a quaternion.
 *
 * @param quaternion - The real part first, as USD writes it; any length but zero.
 * @returns The turn.
 */
export const rotationOf = (quaternion: readonly number[]): Matrix => {
  const size = Math.hypot(...quaternion) || 1;
  const [w = 1, x = 0, y = 0, z = 0] = quaternion.map((part) => part / size);
  return [
    1 - 2 * (y * y + z * z),
    2 * (x * y + w * z),
    2 * (x * z - w * y),
    0,
    2 * (x * y - w * z),
    1 - 2 * (x * x + z * z),
    2 * (y * z + w * x),
    0,
    2 * (x * z + w * y),
    2 * (y * z - w * x),
    1 - 2 * (x * x + y * y),
    0,
    0,
    0,
    0,
    1,
  ];
};

/**
 * Turn round an axis through the origin.
 *
 * @param axis - Its direction, one unit long.
 * @param degrees - How far, against the clock when the axis points at the viewer.
 * @returns The turn.
 */
export const rotationAround = ([x, y, z]: Vector, degrees: number): Matrix => {
  const half = (degrees * Math.PI) / 360;
  const sine = Math.sin(half);
  return rotationOf([Math.cos(half), x * sine, y * sine, z * sine]);
};

const axes: Readonly<Record<string, Vector>> = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };

/**
 * The numbers of a value, however deep they stand.
 *
 * @param value - Any value.
 * @returns The numbers in order.
 */
export const numbersOf = (value: UsdValue | undefined): number[] => {
  if (typeof value === 'number') {
    return [value];
  }
  return Array.isArray(value) ? value.flatMap((item: UsdValue) => numbersOf(item)) : [];
};

/** The transform of one op, or `undefined` when it is none that is known or its value does not fit. */
const operation = (kind: string, value: UsdValue | undefined): Matrix | undefined => {
  const given = numbersOf(value);
  const [x, y, z] = given;
  if (x === undefined || !given.every((number) => Number.isFinite(number))) {
    return undefined;
  }
  const single = /^(?:translate|scale|rotate)(?<axis>[X-Z])$/.exec(kind)?.groups?.['axis']?.toLowerCase();
  if (single !== undefined) {
    const axis = axes[single]!;
    if (kind.startsWith('rotate')) {
      return rotationAround(axis, x);
    }
    const along = (rest: number): Vector => [axis[0] ? x : rest, axis[1] ? x : rest, axis[2] ? x : rest];
    return kind.startsWith('scale') ? scaling(along(1)) : translation(along(0));
  }
  if (kind === 'transform') {
    return given.length === 16 ? given : undefined;
  }
  if (kind === 'orient') {
    return given.length === 4 ? rotationOf(given) : undefined;
  }
  if (kind === 'scale' && y === undefined) {
    return scaling([x, x, x]);
  }
  if (y === undefined || z === undefined) {
    return undefined;
  }
  if (kind === 'translate') {
    return translation([x, y, z]);
  }
  if (kind === 'scale') {
    return scaling([x, y, z]);
  }
  const order = /^rotate(?<order>XYZ|XZY|YXZ|YZX|ZXY|ZYX)$/.exec(kind)?.groups?.['order'];
  if (order === undefined) {
    return undefined;
  }
  // The axis that is named first turns first.
  const angles: Readonly<Record<string, number>> = { x, y, z };
  let turned = identityMatrix;
  for (const axis of order.toLowerCase()) {
    turned = multiply(turned, rotationAround(axes[axis]!, angles[axis]!));
  }
  return turned;
};

/** A prim's own transform, from its ops. */
export type LocalTransform = Readonly<{
  matrix: Matrix;
  /** It does not move with what it stands in. */
  resets: boolean;
  /** An op that was left out, because it or its value is not known. */
  unknown?: string;
}>;

/**
 * Work out a prim's own transform.
 *
 * @param order - `xformOpOrder`: the first is the outermost.
 * @param valueOf - The value of an op.
 * @returns The transform.
 */
export const localTransform = (
  order: readonly string[],
  valueOf: (name: string) => UsdValue | undefined,
): LocalTransform => {
  let matrix = identityMatrix;
  let resets = false;
  let unknown: string | undefined;
  for (const entry of order) {
    if (entry === '!resetXformStack!') {
      matrix = identityMatrix;
      resets = true;
      continue;
    }
    const isInverse = entry.startsWith('!invert!');
    const name = isInverse ? entry.slice('!invert!'.length) : entry;
    const forward = operation(name.split(':')[1] ?? '', valueOf(name));
    const found = forward && isInverse ? invert(forward) : forward;
    if (found) {
      matrix = multiply(found, matrix);
    } else {
      unknown ??= entry;
    }
  }
  return { matrix, resets, ...(unknown === undefined ? {} : { unknown }) };
};
