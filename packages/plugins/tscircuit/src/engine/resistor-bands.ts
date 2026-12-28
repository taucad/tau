/**
 * Colour bands for through-hole axial resistors.
 *
 * KiCad's axial resistor models are a plain lacquered body: the value code is printed on the real part, not
 * modelled. This module works out the IEC 60062 code for a resistance and paints it onto the body by cutting the
 * body mesh into slices across its axis, so the bands have crisp edges whatever the model's tessellation.
 */

import type { Document, Material, Primitive } from '@gltf-transform/core';

/** The IEC 60062 band colours. @public */
export type BandColor =
  | 'black'
  | 'brown'
  | 'red'
  | 'orange'
  | 'yellow'
  | 'green'
  | 'blue'
  | 'violet'
  | 'grey'
  | 'white'
  | 'gold'
  | 'silver';

const digitColors: readonly BandColor[] = [
  'black',
  'brown',
  'red',
  'orange',
  'yellow',
  'green',
  'blue',
  'violet',
  'grey',
  'white',
];

/** Multiplier bands from 10^-2 (silver) to 10^9 (white). */
const multiplierColor = (exponent: number): BandColor | undefined =>
  exponent === -2 ? 'silver' : exponent === -1 ? 'gold' : digitColors[exponent];

/**
 * The colour code of a resistance in ohms: two significant digits, a multiplier and a gold (5 %) tolerance band,
 * the code of the carbon-film parts KiCad's beige axial body models. `undefined` when the value cannot be coded
 * (not positive, below 0.1 Ω or above 99 GΩ).
 *
 * @public
 */
export const resistorBandColors = (ohms: number): readonly BandColor[] | undefined => {
  if (!Number.isFinite(ohms) || ohms <= 0) {
    return undefined;
  }
  // Two significant digits: 4.7 kΩ is 47 × 10^2.
  let exponent = Math.floor(Math.log10(ohms)) - 1;
  let significant = Math.round(ohms / 10 ** exponent);
  if (significant >= 100) {
    significant = Math.round(significant / 10);
    exponent += 1;
  }
  const multiplier = multiplierColor(exponent);
  if (!multiplier) {
    return undefined;
  }
  return [digitColors[Math.floor(significant / 10)]!, digitColors[significant % 10]!, multiplier, 'gold'];
};

/**
 * Where each band sits along the painted section, as fractions of its length from the end it is read from: the
 * digit and multiplier bands grouped towards one end and the tolerance band apart at the other.
 */
const bandLayout: ReadonlyArray<readonly [number, number]> = [
  [0.05, 0.17],
  [0.25, 0.37],
  [0.45, 0.57],
  [0.78, 0.9],
];

/**
 * The stretch of the body the bands go on. A carbon-film body is a "dog bone": end caps wider than the film
 * between them, and a band over the shoulder would show a ridge. The section is the widest gap, around the middle,
 * between vertices on the body's full radius, less a margin for the shoulders (a straight body's gap is its whole
 * length).
 */
const paintedSection = (along: readonly number[], radius: readonly number[]): { start: number; length: number } => {
  const start = Math.min(...along);
  const end = Math.max(...along);
  const middle = (start + end) / 2;
  const widest = Math.max(...radius);
  const rims = along.filter((_, index) => radius[index]! >= widest * 0.97).toSorted((a, b) => a - b);
  let low = start;
  let high = end;
  for (const [index, value] of rims.entries()) {
    const next = rims[index + 1];
    if (next !== undefined && value <= middle && next >= middle) {
      [low, high] = [value, next];
    }
  }
  if (high - low < 0.3 * (end - start)) {
    return { start, length: end - start };
  }
  const margin = 0.08 * (high - low);
  return { start: low + margin, length: high - low - 2 * margin };
};

type Vec3 = [number, number, number];

/** The body's long axis: the dominant eigenvector of its vertex covariance (power iteration). */
const principalAxis = (points: readonly Vec3[]): { origin: Vec3; axis: Vec3 } => {
  const origin: Vec3 = [0, 0, 0];
  for (const point of points) {
    for (let index = 0; index < 3; index++) {
      origin[index]! += point[index]! / points.length;
    }
  }
  const covariance = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (const point of points) {
    const offset = point.map((value, index) => value - origin[index]!);
    for (let row = 0; row < 3; row++) {
      for (let column = 0; column < 3; column++) {
        covariance[row * 3 + column]! += offset[row]! * offset[column]!;
      }
    }
  }
  let axis: Vec3 = [1, 1, 1];
  for (let iteration = 0; iteration < 32; iteration++) {
    const next: Vec3 = [0, 0, 0];
    for (let row = 0; row < 3; row++) {
      next[row] = axis.reduce((sum, value, column) => sum + covariance[row * 3 + column]! * value, 0);
    }
    const length = Math.hypot(...next) || 1;
    axis = next.map((value) => value / length) as Vec3;
  }
  return { origin, axis };
};

type Vertex = { readonly position: Vec3; readonly normal: Vec3; readonly along: number };

const lerp = (a: Vertex, b: Vertex, t: number): Vertex => {
  const mix = (from: Vec3, to: Vec3): Vec3 => from.map((value, index) => value + (to[index]! - value) * t) as Vec3;
  const normal = mix(a.normal, b.normal);
  const length = Math.hypot(...normal) || 1;
  return {
    position: mix(a.position, b.position),
    normal: normal.map((value) => value / length) as Vec3,
    along: a.along + (b.along - a.along) * t,
  };
};

/** Clip a convex polygon to the half-space `sign * (along - limit) >= 0` (Sutherland–Hodgman). */
const clip = (polygon: readonly Vertex[], limit: number, sign: 1 | -1): Vertex[] => {
  const kept: Vertex[] = [];
  for (const [index, current] of polygon.entries()) {
    const next = polygon[(index + 1) % polygon.length]!;
    const inside = sign * (current.along - limit) >= 0;
    const nextInside = sign * (next.along - limit) >= 0;
    if (inside) {
      kept.push(current);
    }
    if (inside !== nextInside) {
      kept.push(lerp(current, next, (limit - current.along) / (next.along - current.along)));
    }
  }
  return kept;
};

/**
 * Paint colour bands onto an axial resistor's body primitive. The body keeps the slices between bands; each band
 * becomes a primitive of its own with `materialOf(color)`, returned for the caller to add to the mesh.
 *
 * @public
 */
export const paintColorBands = (
  primitive: Primitive,
  bands: readonly BandColor[],
  materials: { readonly document: Document; readonly materialOf: (color: BandColor) => Material },
): Primitive[] => {
  const position = primitive.getAttribute('POSITION');
  const normal = primitive.getAttribute('NORMAL');
  if (!position || !normal || bands.length > bandLayout.length) {
    return [];
  }
  const points: Vec3[] = [];
  const normals: Vec3[] = [];
  for (let index = 0; index < position.getCount(); index++) {
    points.push(position.getElement(index, [0, 0, 0]) as Vec3);
    normals.push(normal.getElement(index, [0, 0, 0]) as Vec3);
  }
  const { origin, axis } = principalAxis(points);
  const along = points.map((point) =>
    point.reduce((sum, value, index) => sum + (value - origin[index]!) * axis[index]!, 0),
  );
  const radius = points.map((point, vertex) =>
    Math.hypot(...point.map((value, index) => value - origin[index]! - along[vertex]! * axis[index]!)),
  );
  const { start, length } = paintedSection(along, radius);
  const indices = primitive.getIndices()?.getArray() ?? Array.from(points, (_, index) => index);
  // Slab boundaries along the axis; slab 2k + 1 is band k, the others stay body.
  const cuts = bands.flatMap((_, index) => bandLayout[index]!.map((fraction) => start + fraction * length));
  const slabs: Array<{ positions: number[]; normals: number[] }> = Array.from({ length: cuts.length + 1 }, () => ({
    positions: [],
    normals: [],
  }));
  for (let corner = 0; corner + 2 < indices.length; corner += 3) {
    const triangle = [0, 1, 2].map((offset) => {
      const index = indices[corner + offset]!;
      return { position: points[index]!, normal: normals[index]!, along: along[index]! };
    });
    const low = Math.min(...triangle.map((vertex) => vertex.along));
    const high = Math.max(...triangle.map((vertex) => vertex.along));
    for (const [slab, target] of slabs.entries()) {
      const from = slab === 0 ? -Infinity : cuts[slab - 1]!;
      const to = slab === cuts.length ? Infinity : cuts[slab]!;
      if (high <= from || low >= to) {
        continue;
      }
      let polygon: Vertex[] = triangle;
      if (Number.isFinite(from)) {
        polygon = clip(polygon, from, 1);
      }
      if (Number.isFinite(to)) {
        polygon = clip(polygon, to, -1);
      }
      // Fan-triangulate the clipped convex polygon.
      for (let fan = 1; fan + 1 < polygon.length; fan++) {
        for (const vertex of [polygon[0]!, polygon[fan]!, polygon[fan + 1]!]) {
          target.positions.push(...vertex.position);
          target.normals.push(...vertex.normal);
        }
      }
    }
  }
  const { document, materialOf } = materials;
  const buffer = position.getBuffer() ?? document.getRoot().listBuffers()[0];
  const accessor = (values: readonly number[]) => {
    const created = document.createAccessor().setType('VEC3').setArray(new Float32Array(values));
    return buffer ? created.setBuffer(buffer) : created;
  };
  const body = { positions: [] as number[], normals: [] as number[] };
  const painted: Primitive[] = [];
  for (const [slab, { positions, normals: slabNormals }] of slabs.entries()) {
    if (slab % 2 === 0) {
      body.positions.push(...positions);
      body.normals.push(...slabNormals);
      continue;
    }
    painted.push(
      document
        .createPrimitive()
        .setAttribute('POSITION', accessor(positions))
        .setAttribute('NORMAL', accessor(slabNormals))
        .setMaterial(materialOf(bands[(slab - 1) / 2]!)),
    );
  }
  primitive
    .setIndices(null)
    .setAttribute('POSITION', accessor(body.positions))
    .setAttribute('NORMAL', accessor(body.normals));
  for (const semantic of primitive.listSemantics()) {
    if (semantic !== 'POSITION' && semantic !== 'NORMAL') {
      primitive.setAttribute(semantic, null);
    }
  }
  return painted;
};
