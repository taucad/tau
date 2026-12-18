/**
 * The board frame of a drawing that declares one: the affine map from its real units (millimetres) to SVG user units,
 * read from the root's `data-real-to-screen-transform`, and its inverse for the pointer readout.
 */

/**
 * A 2D affine transform as SVG writes it, `matrix(a, b, c, d, e, f)`: `x' = a x + c y + e`, `y' = b x + d y + f`.
 *
 * @public
 */
export type AffineMatrix = readonly [a: number, b: number, c: number, d: number, e: number, f: number];

/** A point in the plane. @public */
export type PlanePoint = readonly [x: number, y: number];

const identity: AffineMatrix = [1, 0, 0, 1, 0, 0];

/**
 * The product `left × right`: applies `right` first, as an SVG transform list applies its last item first.
 *
 * @param left - The outer transform.
 * @param right - The inner transform.
 * @returns The composed transform.
 */
const multiply = (left: AffineMatrix, right: AffineMatrix): AffineMatrix => {
  const [a1, b1, c1, d1, tx1, ty1] = left;
  const [a2, b2, c2, d2, tx2, ty2] = right;
  return [
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * tx2 + c1 * ty2 + tx1,
    b1 * tx2 + d1 * ty2 + ty1,
  ];
};

const degrees = Math.PI / 180;

/** One transform function of an SVG transform list, or `undefined` when its name or argument count is not SVG's. */
const transformFunction = (name: string, values: readonly number[]): AffineMatrix | undefined => {
  const [first = 0, second, third] = values;
  switch (name) {
    case 'matrix': {
      return values.length === 6 ? (values as unknown as AffineMatrix) : undefined;
    }
    case 'translate': {
      return values.length <= 2 ? [1, 0, 0, 1, first, second ?? 0] : undefined;
    }
    case 'scale': {
      return values.length <= 2 ? [first, 0, 0, second ?? first, 0, 0] : undefined;
    }
    case 'rotate': {
      if (values.length !== 1 && values.length !== 3) {
        return undefined;
      }
      const [cos, sin] = [Math.cos(first * degrees), Math.sin(first * degrees)];
      const rotation: AffineMatrix = [cos, sin, -sin, cos, 0, 0];
      const [cx = 0, cy = 0] = [second, third];
      return multiply(multiply([1, 0, 0, 1, cx, cy], rotation), [1, 0, 0, 1, -cx, -cy]);
    }
    case 'skewX': {
      return values.length === 1 ? [1, 0, Math.tan(first * degrees), 1, 0, 0] : undefined;
    }
    case 'skewY': {
      return values.length === 1 ? [1, Math.tan(first * degrees), 0, 1, 0, 0] : undefined;
    }
    default: {
      return undefined;
    }
  }
};

const transformListPattern = /^\s*(?:[A-Za-z]+\s*\([^()]*\)\s*,?\s*)+$/;
const transformItemPattern = /([A-Za-z]+)\s*\(([^()]*)\)/g;

/**
 * Parses an SVG transform list (`matrix`, `translate`, `scale`, `rotate`, `skewX`, `skewY`) into one matrix.
 *
 * @param value - The attribute's text, such as `matrix(10,0,0,-10,50,50)`.
 * @returns The matrix, or `undefined` when the text is not a transform list or the map cannot be inverted.
 * @public
 */
export const parseAffineTransform = (value: string | undefined): AffineMatrix | undefined => {
  if (!value || !transformListPattern.test(value)) {
    return undefined;
  }
  let matrix = identity;
  for (const [, name = '', argumentsText = ''] of value.matchAll(transformItemPattern)) {
    const values = argumentsText
      .trim()
      .split(/[\s,]+/)
      .filter((part) => part !== '')
      .map(Number);
    const item = values.every((part) => Number.isFinite(part)) ? transformFunction(name, values) : undefined;
    if (item === undefined) {
      return undefined;
    }
    matrix = multiply(matrix, item);
  }
  return matrix.every((part) => Number.isFinite(part)) && determinant(matrix) !== 0 ? matrix : undefined;
};

/**
 * The determinant `ad - bc`: its sign says whether the map mirrors. A board's top view flips y to point down the page
 * (negative); its bottom view mirrors x as well (positive).
 *
 * @param matrix - The transform.
 * @returns Its determinant.
 * @public
 */
export const determinant = ([a, b, c, d]: AffineMatrix): number => a * d - b * c;

/**
 * Maps a point through a transform.
 *
 * @param matrix - The transform.
 * @param point - The point.
 * @returns The image of the point.
 * @public
 */
export const applyAffine = ([a, b, c, d, tx, ty]: AffineMatrix, [x, y]: PlanePoint): PlanePoint => [
  a * x + c * y + tx,
  b * x + d * y + ty,
];

/**
 * The inverse of an invertible transform.
 *
 * @param matrix - The transform; its determinant is not zero.
 * @returns The transform that undoes it.
 * @public
 */
export const invertAffine = (matrix: AffineMatrix): AffineMatrix => {
  const [a, b, c, d, tx, ty] = matrix;
  const scale = determinant(matrix);
  return [d / scale, -b / scale, -c / scale, a / scale, (c * ty - d * tx) / scale, (b * tx - a * ty) / scale];
};

/**
 * Real units per user unit along a transform's axes: the square root of its area scale, so a mirror or a rotation
 * changes nothing.
 *
 * @param matrix - The transform from real units to user units.
 * @returns The user units one real unit spans.
 * @public
 */
export const affineScale = (matrix: AffineMatrix): number => Math.sqrt(Math.abs(determinant(matrix)));

/**
 * Parses a `minX minY maxX maxY` extent in real units, such as a board's bounding box.
 *
 * @param value - The attribute's text.
 * @returns The extent's width and height, or `undefined` when the text is not four finite numbers enclosing an area.
 * @public
 */
export const parseExtentSize = (value: string | undefined): PlanePoint | undefined => {
  const parts =
    value
      ?.trim()
      .split(/[\s,]+/)
      .map(Number) ?? [];
  const [minX = Number.NaN, minY = Number.NaN, maxX = Number.NaN, maxY = Number.NaN] = parts;
  const size: PlanePoint = [maxX - minX, maxY - minY];
  return parts.length === 4 && size.every((length) => Number.isFinite(length) && length > 0) ? size : undefined;
};
