/**
 * Part markings: the laser-etched part number and pin-1 dot of an IC or module, drawn on its model's top face.
 *
 * Real ICs carry their part number (or a short code) and a pin-1 dot; modules carry a printed shield label. Circuit JSON
 * has what a marking needs: `source_component.manufacturer_part_number`, the placed model (its top face, measured from
 * the converter's GLB) and pin 1 (from the part's pads). Every rule is derived from the package's measured size, with
 * no per-part tables, aliases or hand-set turns:
 *
 * - **Which parts:** chips, op-amps, transistors, MOSFETs and diodes with a model, but not a model from a KiCad connector,
 *   switch, terminal-block or jumper library (they have no marking face). The model must have a flat top: its highest
 *   upward faces must cover at least {@link flatTopShare} of the plan of its top quarter (so a part whose top is an
 *   actuator, pins or a dome is skipped) and fill the rectangle they span.
 * - **Text:** the full part number, on one line or broken in two after a `/`, `-` or at a space, when it fits the face
 *   less a margin at a cap height of at least {@link minCapHeight} (settings that reach {@link preferredCapHeight} are
 *   tried first). When it does not, the longest leading part of it that ends at a natural boundary
 *   ({@link partNumberPrefixes}) and fits, shrunk to fit like the whole; otherwise none. No code is invented, looked up
 *   or tabled, and no reference designator is drawn. Text and dot keep off a band in another finish across one end of
 *   the face (a diode's cathode band). The text runs along the face's long side when the face is elongated, else along
 *   the part's own X axis, and reads with pin 1 on its left. On the bottom layer it reads correctly seen from below.
 * - **Pin-1 dot:** in the face corner nearest pin 1, when text is drawn or the part is an IC package (five pads or
 *   more), unless the model already marks pin 1 (KiCad models carry a dimple; authored and generic bodies do not).
 *   Diodes get none: their polarity mark is the cathode band.
 * - **Chip resistors:** the value code ({@link resistorCode}) on the printed film of a KiCad chip resistor, 0603 and
 *   larger as they are sold; smaller ones are blank. No dot, as a resistor has no polarity.
 * - **Look:** thin slabs ({@link inkThickness}) of matte ink on the face, drawn with the silkscreen's stroke font: light
 *   grey on dark epoxy, dark grey on a light or metal top (a module's shield).
 *
 * Frames: the board frame is millimetres with x and y as in circuit JSON and z up from the board's mid-plane; the
 * converter's scene is Y-up millimetres with scene X = -x and scene Z = y.
 *
 * It lives in the lazily loaded engine so the toolkit stays small.
 */

import type { Document, Material, Node as GltfNode } from '@gltf-transform/core';

import { lineAlphabet } from '#engine/alphabet.js';
import { glyphSegments } from '#engine/stroke-font.js';

type Element = { readonly type: string } & Record<string, unknown>;
type Vec2 = readonly [number, number];

/** Millimetres: the smallest cap height a marking is drawn at (laser marks on small packages reach about this). */
export const minCapHeight = 0.2;

/** Millimetres: the cap height a setting must reach to be taken before the others are tried at {@link minCapHeight}. */
export const preferredCapHeight = 0.35;

/** The fewest characters a shortened part number keeps. */
export const minPrefixLength = 3;

/** The fewest characters before a letter-digit transition for it to end a shortened part number. */
const minTransitionPrefix = 4;

/** Millimetres: the ink's thickness above the face. */
export const inkThickness = 0.005;

/**
 * The share of a model's top-quarter plan its top face must cover for the model to count as flat-topped. The top
 * quarter leaves out leads, which leave a package at about half its height.
 */
export const flatTopShare = 0.6;

/** Part kinds that carry markings: ICs, modules and discrete semiconductors in moulded packages. */
const markedKinds = new Set(['simple_chip', 'simple_op_amp', 'simple_transistor', 'simple_mosfet', 'simple_diode']);

/** Part kinds whose polarity mark is the body's cathode band, not a pin-1 dot. */
const bandedKinds = new Set(['simple_diode']);

/** The KiCad library of chip resistors, whose printed film carries the value code. */
const codedLibrary = 'Resistor_SMD';
/** Millimetres: the narrowest film a value code is printed on (an 0603's is 0.7, an 0402's 0.44, sold blank). */
const minCodedFilm = 0.6;
/** A value code's largest cap height per unit of the film's width. */
const codeCapRatio = 0.5;

/** KiCad libraries of parts with no marking face: connectors, switches, terminal blocks and jumpers. */
const unmarkedLibrary = /^(?:Connector|Button_Switch|TerminalBlock|Jumper)/u;

/** An upward face: its normal within about 5 degrees of the outward vertical. */
const upwardCosine = 0.996;
/** Millimetres: faces within this of the highest upward face are the top face. */
const topTolerance = 0.01;
/** Millimetres: marks a model prints or engraves on its top face stand this close to the face (above or below). */
const markDepth = 0.1;
/** Separate marks in another finish on a top face that make it printed text (a logo, a part number), not a dot. */
const printedMarks = 3;
/** The share of its spanned rectangle a top face must fill for text placed in the rectangle to lie on it. */
const minFill = 0.85;
/** Faces whose sides differ by more than this ratio are elongated, and text runs along the long side. */
const elongated = 1.2;

/** Margin to the face edge per unit of the face's short side, clamped (millimetres). */
const marginRatio = 0.08;
const marginRange = [0.15, 0.6] as const;
/** Largest cap height (millimetres) and per unit of the face's short side. */
const maxCap = 1;
const maxCapRatio = 0.2;
/** Stroke width per unit of cap height (the silkscreen's ratio), and line pitch per unit of cap height. */
const strokeRatio = 1 / 7;
const linePitch = 1.6;
/** Pin-1 dot diameter per unit of the face's short side, clamped (millimetres), and its gap to the text. */
const dotRatio = 0.12;
const dotRange = [0.25, 0.8] as const;
const dotGap = 0.15;

/**
 * Ink finishes: light grey (sRGB 0.6) on dark epoxy, dark grey (sRGB 0.12) on light or metal tops. Colours are linear,
 * as glTF stores them.
 */
const inks = {
  light: { name: 'part-marking-light', color: 0.3185, roughness: 0.85 },
  dark: { name: 'part-marking-dark', color: 0.0134, roughness: 0.7 },
} as const;
/** Linear luminance of sRGB 0.5: a top at least this light takes dark ink. */
const lightTop = 0.214;
type Ink = keyof typeof inks;

const clamp = (value: number, [low, high]: readonly [number, number]): number => Math.min(high, Math.max(low, value));

const dot2 = (a: Vec2, b: Vec2): number => a[0] * b[0] + a[1] * b[1];

const stringOf = (element: Element | undefined, key: string): string | undefined => {
  const value = element?.[key];
  return typeof value === 'string' ? value : undefined;
};

const numberOf = (element: Element | undefined, key: string): number | undefined => {
  const value = element?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
};

// =============================================================================
// Stroke font
// =============================================================================

/** The least and greatest of some numbers, by a loop: a dense model's vertices overflow a spread argument list. */
const extent = (values: Iterable<number>): Vec2 => {
  let [low, high] = [Infinity, -Infinity];
  for (const value of values) {
    low = Math.min(low, value);
    high = Math.max(high, value);
  }
  return [low, high];
};

/** Whether the stroke font draws every character of a text (spaces aside), so no character is silently left out. */
export const hasGlyphs = (text: string): boolean =>
  [...text].every(
    (char) => char === ' ' || lineAlphabet[char] !== undefined || lineAlphabet[char.toUpperCase()] !== undefined,
  );

const glyphMetrics = (() => {
  let width = 0;
  for (const segments of Object.values(lineAlphabet)) {
    for (const segment of segments) {
      width = Math.max(width, segment.x1, segment.x2);
    }
  }
  const capital = lineAlphabet['H'] ?? [];
  const ys = capital.flatMap((segment) => [segment.y1, segment.y2]);
  const [baseline, top] = extent(ys);
  return { width, baseline, cap: top - baseline };
})();

/** A text block at cap height 1: its stroke segments about the block's centre, and its inked width and height. */
type TextBlock = {
  readonly lines: readonly string[];
  readonly segments: ReadonlyArray<readonly [Vec2, Vec2]>;
  readonly width: number;
  readonly height: number;
};

const layoutBlock = (lines: readonly string[]): TextBlock => {
  const scale = 1 / glyphMetrics.cap;
  const spacing = glyphMetrics.width * 0.2;
  const advance = (glyphMetrics.width + spacing) * scale;
  const raw: Array<[Vec2, Vec2]> = [];
  for (const [index, line] of lines.entries()) {
    const width = line.length * advance - spacing * scale;
    const baseline = ((lines.length - 1) / 2 - index) * linePitch - 0.5;
    let cursor = -width / 2;
    for (const char of line) {
      for (const segment of glyphSegments(char)) {
        raw.push([
          [cursor + segment.x1 * scale, baseline + (segment.y1 - glyphMetrics.baseline) * scale],
          [cursor + segment.x2 * scale, baseline + (segment.y2 - glyphMetrics.baseline) * scale],
        ]);
      }
      cursor += advance;
    }
  }
  const xs = raw.flatMap(([a, b]) => [a[0], b[0]]);
  const ys = raw.flatMap(([a, b]) => [a[1], b[1]]);
  if (raw.length === 0) {
    return { lines, segments: [], width: 0, height: 0 };
  }
  const [[minX, maxX], [minY, maxY]] = [extent(xs), extent(ys)];
  const [cx, cy] = [(minX + maxX) / 2, (minY + maxY) / 2];
  return {
    lines,
    segments: raw.map(([a, b]) => [
      [a[0] - cx, a[1] - cy],
      [b[0] - cx, b[1] - cy],
    ]),
    width: maxX - minX + strokeRatio,
    height: maxY - minY + strokeRatio,
  };
};

/**
 * The ways to set a part number: whole on one line, or broken once in two after a `/` or `-`, or at a space (which is
 * dropped). The setting never shortens the text; {@link partNumberPrefixes} does.
 *
 * @param text - The part number.
 * @returns One-line and two-line settings, one line first.
 */
export const textSettings = (text: string): string[][] => {
  const settings: string[][] = [[text]];
  for (let index = 1; index < text.length; index++) {
    const previous = text[index - 1]!;
    if (previous === '/' || previous === '-') {
      settings.push([text.slice(0, index), text.slice(index)]);
    } else if (text[index] === ' ' && index + 1 < text.length) {
      settings.push([text.slice(0, index), text.slice(index + 1)]);
    }
  }
  return settings;
};

/**
 * The value code printed on a chip resistor: two significant figures and a power of ten (`103` is 10 kΩ), or three
 * figures where the value needs them (`1022` is 10.2 kΩ), with `R` for a decimal point (`4R7`) and `0` for a jumper.
 *
 * @param ohms - The resistance.
 * @returns The code, or `undefined` for a value no code of up to four characters states.
 */
export const resistorCode = (ohms: number): string | undefined => {
  if (ohms === 0) {
    return '0';
  }
  if (!Number.isFinite(ohms) || ohms < 0) {
    return undefined;
  }
  const isShort = Math.abs(Number(ohms.toPrecision(2)) - ohms) <= 1e-6 * ohms;
  const figures = isShort ? 2 : 3;
  const [mantissa = '', power = '0'] = ohms.toExponential(figures - 1).split('e');
  const digits = mantissa.replace('.', '');
  const exponent = Number(power) - (figures - 1);
  if (exponent >= 0) {
    return exponent <= 9 ? `${digits}${exponent}` : undefined;
  }
  const padded = digits.padStart(-exponent, '0');
  // `R001`, not `R0010`: a milliohm value drops the zero no code has room for.
  const code = `${padded.slice(0, exponent)}R${padded.slice(exponent)}`.replace(/^(R\d{3})0$/u, '$1');
  return code.length <= 4 ? code : undefined;
};

const characterClass = (char: string): 'letter' | 'digit' | 'other' =>
  /\p{L}/u.test(char) ? 'letter' : /\p{Nd}/u.test(char) ? 'digit' : 'other';

/**
 * The shortened forms of a part number, longest first: each leading part that ends at a natural boundary, before a
 * `-`, `/` or space, or at a change between letters and digits after at least four characters (`AP2112K-3.3TRG1`
 * gives `AP2112K-3.3`, …, `AP2112K`, `AP2112`), keeping at least {@link minPrefixLength} characters. Trailing
 * punctuation is dropped. The whole part number is not among them.
 *
 * @param text - The part number.
 * @returns Its distinct shortened forms, longest first.
 */
export const partNumberPrefixes = (text: string): string[] => {
  const prefixes = new Set<string>();
  const chars = [...text];
  for (let index = 1; index < chars.length; index++) {
    const [previous, current] = [characterClass(chars[index - 1]!), characterClass(chars[index]!)];
    const separator = chars[index] === '-' || chars[index] === '/' || chars[index] === ' ';
    const transition =
      index >= minTransitionPrefix && previous !== 'other' && current !== 'other' && previous !== current;
    if (!separator && !transition) {
      continue;
    }
    const prefix = chars
      .slice(0, index)
      .join('')
      .replace(/[^\p{L}\p{Nd}]+$/u, '');
    if ([...prefix].length >= minPrefixLength && prefix !== text) {
      prefixes.add(prefix);
    }
  }
  return [...prefixes].toSorted((a, b) => [...b].length - [...a].length);
};

// =============================================================================
// Model geometry
// =============================================================================

type ModelMesh = {
  /** Board frame, `[x, y, z, ...]`. */
  readonly positions: number[];
  readonly triangles: number[];
  /** Each triangle's material. */
  readonly materials: Array<Material | undefined>;
};

const modelMeshOf = (node: GltfNode, isIncluded?: (material: Material | undefined) => boolean): ModelMesh => {
  const positions: number[] = [];
  const triangles: number[] = [];
  const materials: Array<Material | undefined> = [];
  const visit = (current: GltfNode): void => {
    const m = current.getWorldMatrix();
    for (const primitive of current.getMesh()?.listPrimitives() ?? []) {
      const array = primitive.getAttribute('POSITION')?.getArray();
      const material = primitive.getMaterial() ?? undefined;
      if (!array || primitive.getMode() !== 4 || isIncluded?.(material) === false) {
        continue;
      }
      const base = positions.length / 3;
      for (let index = 0; index + 2 < array.length; index += 3) {
        const [x, y, z] = [array[index]!, array[index + 1]!, array[index + 2]!];
        const sceneX = m[0] * x + m[4] * y + m[8] * z + m[12];
        const sceneY = m[1] * x + m[5] * y + m[9] * z + m[13];
        const sceneZ = m[2] * x + m[6] * y + m[10] * z + m[14];
        positions.push(-sceneX, sceneZ, sceneY);
      }
      const indices = primitive.getIndices()?.getArray();
      const total = indices ? indices.length : array.length / 3;
      for (let index = 0; index + 2 < total; index += 3) {
        for (let corner = 0; corner < 3; corner++) {
          triangles.push(base + (indices ? indices[index + corner]! : index + corner));
        }
        materials.push(material);
      }
    }
    for (const child of current.listChildren()) {
      visit(child);
    }
  };
  visit(node);
  return { positions, triangles, materials };
};

/** A rectangle in the board plane: its centre, unit axes and half extents. */
type Rect = {
  readonly centre: Vec2;
  readonly u: Vec2;
  readonly v: Vec2;
  readonly halfU: number;
  readonly halfV: number;
};

const cross = (o: Vec2, a: Vec2, b: Vec2): number => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

const convexHull = (points: readonly Vec2[]): Vec2[] => {
  const sorted = points.toSorted((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (sorted.length < 3) {
    return sorted;
  }
  const half = (list: readonly Vec2[]): Vec2[] => {
    const hull: Vec2[] = [];
    for (const point of list) {
      while (hull.length >= 2 && cross(hull.at(-2)!, hull.at(-1)!, point) <= 1e-12) {
        hull.pop();
      }
      hull.push(point);
    }
    hull.pop();
    return hull;
  };
  return [...half(sorted), ...half(sorted.toReversed())];
};

/** The smallest-area rectangle around points, with one side along a hull edge. */
const minAreaRect = (points: readonly Vec2[]): Rect | undefined => {
  const hull = convexHull(points);
  let best: { area: number; rect: Rect } | undefined;
  for (const [index, a] of hull.entries()) {
    const b = hull[(index + 1) % hull.length]!;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (length < 1e-9) {
      continue;
    }
    const u: Vec2 = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
    const v: Vec2 = [-u[1], u[0]];
    let [minU, maxU, minV, maxV] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const point of hull) {
      const pu = point[0] * u[0] + point[1] * u[1];
      const pv = point[0] * v[0] + point[1] * v[1];
      [minU, maxU, minV, maxV] = [Math.min(minU, pu), Math.max(maxU, pu), Math.min(minV, pv), Math.max(maxV, pv)];
    }
    const area = (maxU - minU) * (maxV - minV);
    if (!best || area < best.area - 1e-12) {
      const [mu, mv] = [(minU + maxU) / 2, (minV + maxV) / 2];
      best = {
        area,
        rect: {
          centre: [mu * u[0] + mv * v[0], mu * u[1] + mv * v[1]],
          u,
          v,
          halfU: (maxU - minU) / 2,
          halfV: (maxV - minV) / 2,
        },
      };
    }
  }
  return best?.rect;
};

/**
 * A model's top face: its height (board z), the rectangle it spans, its area, its ink, and the part of the rectangle
 * clear of a band in another finish across one end (a diode's cathode band), where markings go.
 */
export type TopFace = {
  readonly height: number;
  readonly rect: Rect;
  readonly area: number;
  readonly ink: Ink;
  readonly clear: Rect;
  /** Whether the model prints its own text on the face: several separate marks in another finish. */
  readonly printed: boolean;
};

/** The share of the face's other side a region in another finish must span to count as a band across it. */
const bandSpan = 0.75;

/**
 * The part of a top face's rectangle clear of a band in another finish than the face's main one: a band spans most
 * of the face's other side and lies on one side of its centre, and the clear part stops at its inner edge.
 */
const clearOfBands = (
  rect: Rect,
  top: ReadonlyArray<{
    area: number;
    corners: ReadonlyArray<readonly [number, number, number]>;
    triangle: number;
  }>,
  materials: ReadonlyArray<Material | undefined>,
): Rect => {
  const areas = new Map<Material | undefined, number>();
  for (const face of top) {
    const material = materials[face.triangle];
    areas.set(material, (areas.get(material) ?? 0) + face.area);
  }
  const main = [...areas.entries()].toSorted((a, b) => b[1] - a[1])[0]?.[0];
  const other = top.filter((face) => materials[face.triangle] !== main);
  if (other.length === 0) {
    return rect;
  }
  const project = (axis: Vec2, centre: number): number[] =>
    other.flatMap((face) => face.corners.map(([x, y]) => x * axis[0] + y * axis[1] - centre));
  const [cu, cv] = [dot2(rect.centre, rect.u), dot2(rect.centre, rect.v)];
  const [us, vs] = [project(rect.u, cu), project(rect.v, cv)];
  let [minU, maxU, minV, maxV] = [-rect.halfU, rect.halfU, -rect.halfV, rect.halfV];
  /** The clear range along one axis: up to a band across the other, on one side of the centre. */
  const cut = (along: readonly number[], across: readonly number[], [half, halfAcross]: Vec2): [number, number] => {
    const [low, high] = extent(along);
    const [acrossLow, acrossHigh] = extent(across);
    if (acrossHigh - acrossLow < bandSpan * 2 * halfAcross) {
      return [-half, half];
    }
    if (low > 0) {
      return [-half, low];
    }
    return high < 0 ? [high, half] : [-half, half];
  };
  [minU, maxU] = cut(us, vs, [rect.halfU, rect.halfV]);
  if (minU === -rect.halfU && maxU === rect.halfU) {
    [minV, maxV] = cut(vs, us, [rect.halfV, rect.halfU]);
  }
  const [mu, mv] = [(minU + maxU) / 2, (minV + maxV) / 2];
  return {
    centre: [rect.centre[0] + mu * rect.u[0] + mv * rect.v[0], rect.centre[1] + mu * rect.u[1] + mv * rect.v[1]],
    u: rect.u,
    v: rect.v,
    halfU: (maxU - minU) / 2,
    halfV: (maxV - minV) / 2,
  };
};

/** Why a part's model has no top face to mark. */
export type NoTopFace = 'no-geometry' | 'not-flat' | 'not-rectangular';

const materialInk = (material: Material | undefined): Ink => {
  if (!material) {
    return 'light';
  }
  const [r = 0, g = 0, b = 0] = material.getBaseColorFactor();
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return material.getMetallicFactor() >= 0.5 || luminance >= lightTop ? 'dark' : 'light';
};

/**
 * How many separate marks some faces make: groups of faces joined by shared corners (to 1 µm), each a glyph, a logo
 * piece or a dot.
 * @param corners - Each face's corners.
 * @returns The count of groups.
 */
const separateMarks = (corners: ReadonlyArray<ReadonlyArray<readonly [number, number, number]>>): number => {
  const parent = corners.map((_, index) => index);
  const find = (index: number): number => {
    let root = index;
    while (parent[root] !== root) {
      root = parent[root]!;
    }
    parent[index] = root;
    return root;
  };
  const byCorner = new Map<string, number>();
  for (const [face, points] of corners.entries()) {
    for (const [x, y] of points) {
      const key = `${Math.round(x * 1e3)},${Math.round(y * 1e3)}`;
      const other = byCorner.get(key);
      if (other === undefined) {
        byCorner.set(key, face);
      } else {
        parent[find(face)] = find(other);
      }
    }
  }
  return new Set(corners.map((_, index) => find(index))).size;
};

/**
 * The top face of a model in the board frame: its highest upward faces, when they cover at least
 * {@link flatTopShare} of the plan of the model's top quarter and fill the rectangle they span.
 *
 * @param mesh - The model's triangles in the board frame.
 * @param up - `1` for a part on the top layer, `-1` on the bottom layer.
 * @returns The face, or why there is none.
 */
export const topFaceOf = (mesh: ModelMesh, up: 1 | -1): TopFace | NoTopFace => {
  const { positions, triangles, materials } = mesh;
  const point = (index: number): [number, number, number] => [
    positions[index * 3]!,
    positions[index * 3 + 1]!,
    positions[index * 3 + 2]! * up,
  ];
  const faces: Array<{
    height: number;
    area: number;
    corners: Array<[number, number, number]>;
    triangle: number;
  }> = [];
  let highest = -Infinity;
  for (let triangle = 0; triangle * 3 + 2 < triangles.length; triangle++) {
    const corners = [0, 1, 2].map((corner) => point(triangles[triangle * 3 + corner]!));
    const [a, b, c] = corners as [[number, number, number], [number, number, number], [number, number, number]];
    const normal = [
      (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]),
      (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]),
      (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]),
    ] as const;
    const length = Math.hypot(...normal);
    // The z axis is flipped on the bottom layer, which flips the winding: either orientation of a flat face counts.
    if (length < 1e-12 || Math.abs(normal[2]) / length < upwardCosine) {
      continue;
    }
    const height = Math.max(a[2], b[2], c[2]);
    faces.push({ height, area: length / 2, corners, triangle });
    highest = Math.max(highest, height);
  }
  if (faces.length === 0) {
    return 'no-geometry';
  }
  // An upward face is one whose normal points out of the model: the highest is, whatever its winding.
  const top = faces.filter((face) => face.height >= highest - topTolerance);
  const area = top.reduce((sum, face) => sum + face.area, 0);
  const rect = minAreaRect(top.flatMap((face) => face.corners.map(([x, y]): Vec2 => [x, y])));
  if (!rect) {
    return 'no-geometry';
  }
  if (area < minFill * 4 * rect.halfU * rect.halfV) {
    return 'not-rectangular';
  }
  // The plan of the top quarter: vertices in the top quarter of the model's height, measured along the face's axes.
  let lowest = Infinity;
  for (let index = 0; index * 3 < positions.length; index++) {
    lowest = Math.min(lowest, point(index)[2]);
  }
  const middle = lowest + 0.75 * (highest - lowest);
  let [minU, maxU, minV, maxV] = [Infinity, -Infinity, Infinity, -Infinity];
  for (let index = 0; index * 3 < positions.length; index++) {
    const [x, y, z] = point(index);
    if (z >= middle) {
      const pu = x * rect.u[0] + y * rect.u[1];
      const pv = x * rect.v[0] + y * rect.v[1];
      [minU, maxU, minV, maxV] = [Math.min(minU, pu), Math.max(maxU, pu), Math.min(minV, pv), Math.max(maxV, pv)];
    }
  }
  if (area < flatTopShare * (maxU - minU) * (maxV - minV)) {
    return 'not-flat';
  }
  const inkArea = { light: 0, dark: 0 };
  const byMaterial = new Map<Material | undefined, number>();
  for (const face of top) {
    inkArea[materialInk(materials[face.triangle])] += face.area;
    byMaterial.set(materials[face.triangle], (byMaterial.get(materials[face.triangle]) ?? 0) + face.area);
  }
  const main = [...byMaterial.entries()].toSorted((a, b) => b[1] - a[1])[0]?.[0];
  // A model's own marks: faces in another finish on the face, printed on it or engraved a little into it.
  const marks = faces.filter((face) => {
    if (face.height < highest - markDepth || materials[face.triangle] === main) {
      return false;
    }
    const [cx, cy] = [0, 1].map(
      (axis) => (face.corners[0]![axis]! + face.corners[1]![axis]! + face.corners[2]![axis]!) / 3,
    );
    const offset: Vec2 = [cx! - rect.centre[0], cy! - rect.centre[1]];
    return Math.abs(dot2(offset, rect.u)) <= rect.halfU && Math.abs(dot2(offset, rect.v)) <= rect.halfV;
  });
  return {
    height: highest * up,
    rect,
    area,
    ink: inkArea.dark > inkArea.light ? 'dark' : 'light',
    clear: clearOfBands(rect, top, materials),
    printed: separateMarks(marks.map((face) => face.corners)) >= printedMarks,
  };
};

// =============================================================================
// Plan
// =============================================================================

/** A part's marking, in the board frame. */
export type MarkingPlan = {
  readonly part: string;
  /** The face height (board z) the ink stands on, and which way is out of the face. */
  readonly height: number;
  readonly up: 1 | -1;
  readonly ink: Ink;
  /** The text's lines, cap height (mm), centre and reading and up directions, when text is drawn. */
  readonly text?: {
    readonly lines: readonly string[];
    readonly capHeight: number;
    readonly centre: Vec2;
    readonly reading: Vec2;
    readonly upward: Vec2;
    readonly segments: ReadonlyArray<readonly [Vec2, Vec2]>;
    readonly strokeWidth: number;
  };
  /** The pin-1 dot's centre and diameter, when one is drawn. */
  readonly dot?: { readonly centre: Vec2; readonly diameter: number };
};

/** Why a part gets no marking. */
export type MarkingSkip =
  | 'not-marked-kind'
  | 'connector-or-switch'
  | 'no-model'
  | NoTopFace
  | 'model-printed'
  | 'no-code'
  | 'nothing-fits';

/** What the plan decided for one part, for reports and tests. */
export type MarkingDecision =
  /** `component` is the part's `pcb_component_id`, which its marking node carries so readers join it to its part. */
  | { readonly part: string; readonly component: string | undefined; readonly marked: MarkingPlan }
  | { readonly part: string; readonly skipped: MarkingSkip };

const pinOne = (pads: readonly Element[], ports: ReadonlyMap<string, Element>): Vec2 | undefined => {
  const isPinOne = (pad: Element): boolean => {
    const hints = Array.isArray(pad['port_hints']) ? (pad['port_hints'] as unknown[]) : [];
    if (hints.some((hint) => hint === '1' || hint === 'pin1')) {
      return true;
    }
    const port = ports.get(stringOf(pad, 'pcb_port_id') ?? '');
    return port !== undefined && numberOf(port, 'pin_number') === 1;
  };
  const pad = pads.find((candidate) => isPinOne(candidate));
  const [x, y] = [numberOf(pad, 'x'), numberOf(pad, 'y')];
  return x === undefined || y === undefined ? undefined : [x, y];
};

/** The KiCad library a part's model comes from, read from its URL's folder (`…/Connector_USB/USB_C….step`). */
const modelLibrary = (...cads: Array<Element | undefined>): string | undefined => {
  const urls = cads.flatMap((cad) =>
    ['model_glb_url', 'model_gltf_url', 'model_step_url', 'model_wrl_url'].map((key) => stringOf(cad, key) ?? ''),
  );
  // A downloaded model reaches the converter as a `data:` URL; its authored URL names the library.
  for (const url of urls.filter((candidate) => !candidate.startsWith('data:'))) {
    const folder = /([^/:]+)\/[^/]+$/u.exec(url)?.[1];
    if (folder !== undefined) {
      return folder;
    }
  }
  return undefined;
};

/** Whether a model is a KiCad model, which marks pin 1 itself (a dimple): a pack model or a STEP model. */
const modelMarksPin1 = (cad: Element | undefined): boolean => {
  const glb = stringOf(cad, 'model_glb_url');
  return glb === undefined ? stringOf(cad, 'model_step_url') !== undefined : glb.startsWith('tau-models:kicad/');
};

type Fitted = { block: TextBlock; capHeight: number; offset: Vec2 };
type FitSpace = {
  width: number;
  height: number;
  cap: number;
  dot?: { reserve: number; side: Vec2 };
};

/**
 * The best setting of a text in a face at a least cap height: the largest cap height over placements that keep the
 * text clear of the dot's corner, or `undefined` when no setting reaches `least`. With `firstFit`, the first setting
 * (one line before two) that reaches `least` is taken; without it, the largest cap height over all settings.
 *
 * @param text - The text to set.
 * @param space - The face less its margin, the largest cap height and the dot's reserve.
 * @param rule - The least cap height, and whether the first setting that reaches it is taken.
 * @returns The setting, its cap height and its offset from the face centre, or `undefined`.
 */
const fitSettings = (
  text: string,
  { width, height, cap, dot }: FitSpace,
  { least, firstFit }: { least: number; firstFit: boolean },
): Fitted | undefined => {
  let best: { block: TextBlock; capHeight: number; offset: Vec2 } | undefined;
  for (const lines of textSettings(text)) {
    const block = layoutBlock(lines);
    if (block.width === 0) {
      continue;
    }
    const placements: Array<{
      limit: number;
      offset: (size: number) => Vec2;
      clear: (size: number) => boolean;
    }> = [
      {
        limit: Math.min(width / block.width, height / block.height),
        offset: () => [0, 0],
        // Centred, the text clears a dot in its corner unless it reaches into the corner on both axes.
        clear: (size) =>
          !dot || size * block.width <= width - 2 * dot.reserve || size * block.height <= height - 2 * dot.reserve,
      },
    ];
    if (dot) {
      placements.push(
        {
          limit: Math.min((width - dot.reserve) / block.width, height / block.height),
          offset: () => [(-dot.side[0] * dot.reserve) / 2, 0],
          clear: () => true,
        },
        {
          limit: Math.min(width / block.width, (height - dot.reserve) / block.height),
          offset: () => [0, (-dot.side[1] * dot.reserve) / 2],
          clear: () => true,
        },
      );
    }
    for (const placement of placements) {
      const size = Math.min(cap, placement.limit);
      if (size >= least && placement.clear(size) && (!best || size > best.capHeight + 1e-9)) {
        best = { block, capHeight: size, offset: placement.offset(size) };
      }
    }
    // A shorter setting is only taken when a longer one does not fit at all.
    if (best && firstFit) {
      break;
    }
  }
  return best;
};

/**
 * A text's best setting in a face: the first that reaches {@link preferredCapHeight}, else, shrunk to fit, the one
 * with the largest cap height that reaches {@link minCapHeight}.
 *
 * @param text - The text to set.
 * @param space - The face less its margin, the largest cap height and the dot's reserve.
 * @returns The setting, or `undefined` when none reaches {@link minCapHeight}.
 */
const fitText = (text: string, space: FitSpace): Fitted | undefined =>
  fitSettings(text, space, { least: preferredCapHeight, firstFit: true }) ??
  fitSettings(text, space, { least: minCapHeight, firstFit: false });

/**
 * The marking text of a face: the whole part number when it fits, else its longest shortened form that fits
 * ({@link partNumberPrefixes}), else none. A text with a character the stroke font cannot draw is never marked.
 *
 * @param text - The manufacturer's part number to mark.
 * @param space - The face less its margin, the largest cap height and the dot's reserve.
 * @returns The setting of the longest text that fits, or `undefined`.
 */
const fitPartNumber = (text: string, space: FitSpace): Fitted | undefined => {
  for (const candidate of [text, ...partNumberPrefixes(text)].filter((candidate) => hasGlyphs(candidate))) {
    const fitted = fitText(candidate, space);
    if (fitted) {
      return fitted;
    }
  }
  return undefined;
};

/** What a marking node says of its ink (`extras.tscircuit.marking`). */
export type PartMarking = {
  readonly part: string;
  /** The lines of text. */
  readonly text?: readonly string[];
  readonly capHeight?: number;
  readonly reading?: Vec2;
  readonly upward?: Vec2;
  /** The pin-1 dot's centre, in the frame the marking was planned in. */
  readonly pin1?: Vec2;
};

/** A part's marking is on a chip resistor's film, on a package's top, or not drawn at all. */
const markingKindOf = (source: Element, library: string): 'code' | 'package' | undefined => {
  const ftype = stringOf(source, 'ftype') ?? '';
  return ftype === 'simple_resistor' && library === codedLibrary
    ? 'code'
    : markedKinds.has(ftype)
      ? 'package'
      : undefined;
};

/**
 * One part's elements for {@link addPartMarkings}, reduced to what its marking is planned from, so parts that take the
 * same marking have the same elements.
 *
 * @param part - The part's own elements, its pads in the frame its body is modelled in, each with its source port.
 * @returns The elements and the extras that name the part to them, or `undefined` for a part of an unmarked kind.
 */
export const markingElements = ({
  cad,
  authored,
  source,
  pcbComponent,
  pads,
}: {
  readonly cad: Element;
  readonly authored: Element;
  readonly source: Element;
  readonly pcbComponent: Element | undefined;
  readonly pads: ReadonlyArray<{ readonly pad: Element; readonly port: Element | undefined }>;
}):
  | {
      readonly input: readonly Element[];
      readonly authored: readonly Element[];
      readonly nodeExtras: { readonly tscircuit: Readonly<Record<string, string>> };
    }
  | undefined => {
  const kind = markingKindOf(source, modelLibrary(authored, cad) ?? '');
  if (kind === undefined) {
    return undefined;
  }
  const pick = (element: Element | undefined, ...keys: string[]): Record<string, unknown> =>
    Object.fromEntries(
      keys.flatMap((key) => (element?.[key] === undefined ? [] : [[key, element[key]] as [string, unknown]])),
    );
  const id = 'part';
  /* eslint-disable @typescript-eslint/naming-convention -- circuit JSON field names. */
  // A `data:` URL names no library: that it is one is all a marking reads of it.
  const model = (element: Element): Element => ({
    type: 'cad_component',
    cad_component_id: id,
    source_component_id: id,
    pcb_component_id: id,
    ...Object.fromEntries(
      Object.entries(pick(element, 'model_glb_url', 'model_gltf_url', 'model_step_url', 'model_wrl_url')).map(
        ([key, url]) => [key, typeof url === 'string' && url.startsWith('data:') ? 'data:' : url],
      ),
    ),
  });
  return {
    input: [
      {
        type: 'source_component',
        source_component_id: id,
        name: id,
        ...pick(source, 'ftype', ...(kind === 'code' ? ['resistance'] : ['manufacturer_part_number'])),
      },
      { type: 'pcb_component', pcb_component_id: id, ...pick(pcbComponent, 'layer', 'rotation') },
      model(cad),
      ...(kind === 'code' ? [] : pads).flatMap(({ pad, port }, index): Element[] => [
        {
          type: pad.type,
          pcb_component_id: id,
          pcb_port_id: String(index),
          ...pick(pad, 'x', 'y', 'port_hints'),
        },
        { type: 'pcb_port', pcb_port_id: String(index), source_port_id: String(index) },
        { type: 'source_port', source_port_id: String(index), ...pick(port, 'pin_number') },
      ]),
    ],
    authored: [model(authored)],
    nodeExtras: { tscircuit: { cad_component_id: id } },
  };
  /* eslint-enable @typescript-eslint/naming-convention -- end of circuit JSON field names. */
};

/**
 * Plans the markings of a board's parts.
 *
 * @param input - The converter's input (circuit JSON after model resolution): parts, models, pads and ports.
 * @param nodes - The converter's part nodes, each carrying its `cad_component_id` in `extras.tscircuit`.
 * @param authored - The circuit JSON before model resolution, whose model URLs name their KiCad libraries.
 * @returns A decision per part of a marked kind.
 */
export const planPartMarkings = (
  input: readonly Element[],
  nodes: readonly GltfNode[],
  authored: readonly Element[] = input,
): MarkingDecision[] => {
  const byType = (type: string): Element[] => input.filter((element) => element.type === type);
  const sources = new Map(
    byType('source_component').map((element) => [stringOf(element, 'source_component_id'), element]),
  );
  const pcbComponents = new Map(
    byType('pcb_component').map((element) => [stringOf(element, 'pcb_component_id'), element]),
  );
  const sourcePorts = new Map(byType('source_port').map((element) => [stringOf(element, 'source_port_id'), element]));
  const ports = new Map(
    byType('pcb_port').flatMap((element) => {
      const source = sourcePorts.get(stringOf(element, 'source_port_id'));
      return source ? [[stringOf(element, 'pcb_port_id') ?? '', source] as const] : [];
    }),
  );
  const cadsOf = (elements: readonly Element[]) =>
    new Map(
      elements
        .filter((element) => element.type === 'cad_component')
        .map((element) => [stringOf(element, 'cad_component_id'), element]),
    );
  const cads = cadsOf(input);
  const authoredCads = cadsOf(authored);
  const decisions: MarkingDecision[] = [];
  for (const node of nodes) {
    const metadata: unknown = Reflect.get(node.getExtras(), 'tscircuit');
    const id: unknown =
      typeof metadata === 'object' && metadata !== null ? Reflect.get(metadata, 'cad_component_id') : undefined;
    const cad = typeof id === 'string' ? cads.get(id) : undefined;
    const source = sources.get(stringOf(cad, 'source_component_id'));
    const pcb = pcbComponents.get(stringOf(cad, 'pcb_component_id'));
    const part = stringOf(source, 'name') ?? node.getName();
    if (!cad || !source) {
      continue;
    }
    const library = modelLibrary(authoredCads.get(stringOf(cad, 'cad_component_id')), cad) ?? '';
    const kind = markingKindOf(source, library);
    if (kind === undefined) {
      continue;
    }
    const isCoded = kind === 'code';
    const decide = (decision: MarkingSkip | MarkingPlan): void => {
      decisions.push(
        typeof decision === 'string'
          ? { part, skipped: decision }
          : { part, component: stringOf(pcb, 'pcb_component_id'), marked: decision },
      );
    };
    if (unmarkedLibrary.test(library)) {
      decide('connector-or-switch');
      continue;
    }
    const up: 1 | -1 = stringOf(pcb, 'layer') === 'bottom' ? -1 : 1;
    const rotation = numberOf(pcb, 'rotation') ?? 0;
    // A chip resistor's code is printed on its film, the dark part of its top between the metal ends.
    const face = topFaceOf(
      modelMeshOf(node, isCoded ? (material) => materialInk(material) === 'light' : undefined),
      up,
    );
    if (typeof face === 'string') {
      decide(face);
      continue;
    }
    if (isCoded) {
      const width = 2 * Math.min(face.rect.halfU, face.rect.halfV);
      const text = width < minCodedFilm ? undefined : resistorCode(numberOf(source, 'resistance') ?? Number.NaN);
      decide(
        text === undefined
          ? 'no-code'
          : (planFace(face, { part, up, rotation, text, cap: codeCapRatio * width }) ?? 'nothing-fits'),
      );
      continue;
    }
    // A model that prints its own part number (as EasyEDA models do) needs no second one over it.
    if (face.printed) {
      decide('model-printed');
      continue;
    }
    const pcbId = stringOf(pcb, 'pcb_component_id');
    const pads = input.filter(
      (element) =>
        (element.type === 'pcb_smtpad' || element.type === 'pcb_plated_hole') &&
        stringOf(element, 'pcb_component_id') === pcbId,
    );
    const pin = pinOne(pads, ports);
    decide(
      planFace(face, {
        part,
        up,
        rotation,
        pin,
        ...markingSubject(source, cad, pads),
      }) ?? 'nothing-fits',
    );
  }
  return decisions;
};

const markingSubject = (
  source: Element,
  cad: Element,
  pads: readonly Element[],
): { text: string; dotWithText: boolean; dotAlways: boolean } => {
  const text = (stringOf(source, 'manufacturer_part_number') ?? '').trim();
  const dotWithText = !modelMarksPin1(cad) && !bandedKinds.has(stringOf(source, 'ftype') ?? '');
  // An IC package (five pads or more) carries a dot even with no text.
  return { text, dotWithText, dotAlways: dotWithText && pads.length >= 5 };
};

/** The text and dot of one part's face, or `undefined` when neither is drawn. */
const planFace = (
  face: TopFace,
  {
    part,
    up,
    rotation,
    pin,
    text,
    cap,
    dotWithText = false,
    dotAlways = false,
  }: {
    part: string;
    up: 1 | -1;
    rotation: number;
    pin?: Vec2 | undefined;
    text: string;
    /** The largest cap height, where the part's kind sets its own. */
    cap?: number;
    dotWithText?: boolean;
    dotAlways?: boolean;
  },
): MarkingPlan | undefined => {
  const { rect, clear } = face;
  const short = 2 * Math.min(rect.halfU, rect.halfV);
  // The reading axis: the long side of an elongated face, else the axis nearest the part's own X (mirrored below).
  const angle = ((up > 0 ? rotation : 180 - rotation) * Math.PI) / 180;
  const ownX: Vec2 = [Math.cos(angle), Math.sin(angle)];
  const ratio = Math.max(rect.halfU, rect.halfV) / Math.min(rect.halfU, rect.halfV);
  let axis =
    ratio > elongated
      ? rect.halfU >= rect.halfV
        ? rect.u
        : rect.v
      : Math.abs(dot2(rect.u, ownX)) >= Math.abs(dot2(rect.v, ownX))
        ? rect.u
        : rect.v;
  if (dot2(axis, ownX) < 0) {
    axis = [-axis[0], -axis[1]];
  }
  // Text and dot go in the part of the face clear of a band in another finish.
  const along = (direction: Vec2): number => (Math.abs(dot2(direction, clear.u)) > 0.5 ? clear.halfU : clear.halfV);
  const pinOffset: Vec2 | undefined = pin ? [pin[0] - clear.centre[0], pin[1] - clear.centre[1]] : undefined;
  // Pin 1 on the reading's left.
  let reading = axis;
  if (pinOffset && dot2(pinOffset, reading) > 0.05 * along(reading)) {
    reading = [-reading[0], -reading[1]];
  }
  // Seen from below, the board's handedness flips: the text's up turns the other way so it reads from its own side.
  const upward: Vec2 = up > 0 ? [-reading[1], reading[0]] : [reading[1], -reading[0]];
  const halfR = along(reading);
  const halfUp = along(upward);
  const margin = clamp(marginRatio * short, marginRange);
  const [width, height] = [2 * (halfR - margin), 2 * (halfUp - margin)];
  if (width <= 0 || height <= 0) {
    return undefined;
  }
  const diameter = clamp(dotRatio * short, dotRange);
  const side: Vec2 = pinOffset
    ? [dot2(pinOffset, reading) > 0 ? 1 : -1, dot2(pinOffset, upward) < 0 ? -1 : 1]
    : [-1, 1];
  const capLimit = cap ?? Math.min(maxCap, maxCapRatio * short);
  const dotFits = pin !== undefined && diameter <= Math.min(width, height);
  const fitted =
    text === ''
      ? undefined
      : fitPartNumber(text, {
          width,
          height,
          cap: capLimit,
          ...(dotWithText && dotFits ? { dot: { reserve: diameter + dotGap, side } } : {}),
        });
  const drawDot = dotFits && (dotAlways || (dotWithText && fitted !== undefined));
  if (!fitted && !drawDot) {
    return undefined;
  }
  // The dot stays in its corner square (the space the text leaves it), as near pin 1 as that allows.
  const towardPin = (sign: number, half: number, pinAt: number | undefined): number =>
    sign * clamp(sign * (pinAt ?? half), [half - diameter - dotGap + diameter / 2, half - diameter / 2]);
  const at = (r: number, u: number): Vec2 => [
    clear.centre[0] + r * reading[0] + u * upward[0],
    clear.centre[1] + r * reading[1] + u * upward[1],
  ];
  return {
    part,
    height: face.height,
    up,
    ink: face.ink,
    ...(fitted
      ? {
          text: {
            lines: fitted.block.lines,
            capHeight: fitted.capHeight,
            centre: at(fitted.offset[0], fitted.offset[1]),
            reading,
            upward,
            strokeWidth: fitted.capHeight * strokeRatio,
            segments: fitted.block.segments.map(([a, b]) => [
              at(fitted.offset[0] + a[0] * fitted.capHeight, fitted.offset[1] + a[1] * fitted.capHeight),
              at(fitted.offset[0] + b[0] * fitted.capHeight, fitted.offset[1] + b[1] * fitted.capHeight),
            ]),
          },
        }
      : {}),
    ...(drawDot
      ? {
          dot: {
            centre: at(
              towardPin(side[0], width / 2, pinOffset && dot2(pinOffset, reading)),
              towardPin(side[1], height / 2, pinOffset && dot2(pinOffset, upward)),
            ),
            diameter,
          },
        }
      : {}),
  };
};

// =============================================================================
// Geometry
// =============================================================================

const capSegments = 8;
/** Walls meeting at less than about 40 degrees shade as one smooth surface. */
const smoothWallCosine = Math.cos((40 * Math.PI) / 180);
const dotSegments = 24;

/** A convex outline (counter-clockwise in the board plane) of a round-capped stroke. */
const strokeOutline = ([a, b]: readonly [Vec2, Vec2], width: number): Vec2[] => {
  const radius = width / 2;
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const angle = length < 1e-9 ? 0 : Math.atan2(b[1] - a[1], b[0] - a[0]);
  const outline: Vec2[] = [];
  for (let step = 0; step <= capSegments; step++) {
    const theta = angle - Math.PI / 2 + (step * Math.PI) / capSegments;
    outline.push([b[0] + radius * Math.cos(theta), b[1] + radius * Math.sin(theta)]);
  }
  for (let step = 0; step <= capSegments; step++) {
    const theta = angle + Math.PI / 2 + (step * Math.PI) / capSegments;
    outline.push([a[0] + radius * Math.cos(theta), a[1] + radius * Math.sin(theta)]);
  }
  return outline;
};

const circleOutline = (centre: Vec2, diameter: number): Vec2[] =>
  Array.from({ length: dotSegments }, (_, step): Vec2 => {
    const theta = (step * 2 * Math.PI) / dotSegments;
    return [centre[0] + (diameter / 2) * Math.cos(theta), centre[1] + (diameter / 2) * Math.sin(theta)];
  });

/** Slabs over convex outlines, in the converter's scene frame: a cap and side walls, open at the face. */
type Slabs = {
  readonly positions: number[];
  readonly normals: number[];
  readonly indices: number[];
  readonly add: (outline: readonly Vec2[]) => void;
};

const slabsOn = (base: number, up: 1 | -1): Slabs => {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const top = base + up * inkThickness;
  // Scene = (-x, z, y): the board plane's counter-clockwise turns clockwise seen from scene +Y.
  const scene = (point: Vec2, z: number): [number, number, number] => [-point[0], z, point[1]];
  const at = (index: number) => positions.slice(index * 3, index * 3 + 3) as [number, number, number];
  // A triangle wound counter-clockwise seen from the side its normal points to.
  const triangle = (corners: readonly [number, number, number], normal: readonly [number, number, number]): void => {
    const [a, b, c] = corners;
    const [pa, pb, pc] = [at(a), at(b), at(c)];
    const u = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]] as const;
    const v = [pc[0] - pa[0], pc[1] - pa[1], pc[2] - pa[2]] as const;
    const facing =
      (u[1] * v[2] - u[2] * v[1]) * normal[0] +
      (u[2] * v[0] - u[0] * v[2]) * normal[1] +
      (u[0] * v[1] - u[1] * v[0]) * normal[2];
    indices.push(...(facing >= 0 ? [a, b, c] : [a, c, b]));
  };
  const add = (outline: readonly Vec2[]): void => {
    const capStart = positions.length / 3;
    for (const point of outline) {
      positions.push(...scene(point, top));
      normals.push(0, up, 0);
    }
    for (let index = 1; index + 1 < outline.length; index++) {
      triangle([capStart, capStart + index, capStart + index + 1], [0, up, 0]);
    }
    // Outward in the board plane (the outline is counter-clockwise), then into the scene frame; none for a
    // zero-length edge.
    const outward = outline.map((a, index): [number, number, number] | undefined => {
      const b = outline[(index + 1) % outline.length]!;
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      return length < 1e-9 ? undefined : [-(b[1] - a[1]) / length, 0, -(b[0] - a[0]) / length];
    });
    const edgeBefore = (index: number) => {
      for (let step = 1; step < outline.length; step++) {
        const normal = outward[(index - step + outline.length) % outline.length];
        if (normal) {
          return normal;
        }
      }
      return undefined;
    };
    // A wall corner where the outline turns gently (round caps) shares the mean of its two walls' normals, so the
    // curve shades smoothly; at a sharper turn each wall keeps its own.
    const cornerNormal = (
      own: readonly [number, number, number],
      other: readonly [number, number, number] | undefined,
    ): [number, number, number] => {
      if (!other || own[0] * other[0] + own[2] * other[2] < smoothWallCosine) {
        return [...own];
      }
      const [x, z] = [own[0] + other[0], own[2] + other[2]];
      const length = Math.hypot(x, z);
      return [x / length, 0, z / length];
    };
    for (const [index, a] of outline.entries()) {
      const normal = outward[index];
      if (!normal) {
        continue;
      }
      const b = outline[(index + 1) % outline.length]!;
      const atA = cornerNormal(normal, edgeBefore(index));
      const atB = cornerNormal(normal, edgeBefore(index + 2));
      const start = positions.length / 3;
      for (const [corner, cornerNormalAt] of [
        [scene(a, base), atA],
        [scene(b, base), atB],
        [scene(b, top), atB],
        [scene(a, top), atA],
      ] as const) {
        positions.push(...corner);
        normals.push(...cornerNormalAt);
      }
      triangle([start, start + 1, start + 2], normal);
      triangle([start, start + 2, start + 3], normal);
    }
  };
  return { positions, normals, indices, add };
};

/**
 * Plans and draws the markings of a board's parts: one node per marked part, named `<part> marking`, holding its ink
 * slabs, with its text and its part's `pcb_component_id` in `extras.tscircuit.marking`. Nodes are added to `parent` in the converter's scene frame.
 *
 * @param document - The converter's document, after the presentation materials.
 * @param parent - Where the marking nodes go (the scene's root node list is read through `nodes`).
 * @param context - The converter's input, its part nodes and the circuit JSON before model resolution.
 * @returns The decision for each part of a marked kind.
 */
export const addPartMarkings = (
  document: Document,
  parent: { addChild: (node: GltfNode) => unknown },
  {
    input,
    nodes,
    authored,
  }: {
    readonly input: readonly Element[];
    readonly nodes: readonly GltfNode[];
    readonly authored: readonly Element[];
  },
): MarkingDecision[] => {
  const decisions = planPartMarkings(input, nodes, authored);
  const materials = new Map<Ink, Material>();
  const inkMaterial = (ink: Ink): Material => {
    const existing = materials.get(ink);
    if (existing) {
      return existing;
    }
    const { name, color, roughness } = inks[ink];
    const material = document
      .createMaterial(name)
      .setBaseColorFactor([color, color, color, 1])
      .setMetallicFactor(0)
      .setRoughnessFactor(roughness);
    materials.set(ink, material);
    return material;
  };
  const buffer = document.getRoot().listBuffers()[0] ?? document.createBuffer();
  for (const decision of decisions) {
    if (!('marked' in decision)) {
      continue;
    }
    const { marked, component } = decision;
    const slabs = slabsOn(marked.height, marked.up);
    for (const segment of marked.text?.segments ?? []) {
      slabs.add(strokeOutline(segment, marked.text!.strokeWidth));
    }
    if (marked.dot) {
      slabs.add(circleOutline(marked.dot.centre, marked.dot.diameter));
    }
    const primitive = document
      .createPrimitive()
      .setAttribute(
        'POSITION',
        document.createAccessor().setType('VEC3').setArray(new Float32Array(slabs.positions)).setBuffer(buffer),
      )
      .setAttribute(
        'NORMAL',
        document.createAccessor().setType('VEC3').setArray(new Float32Array(slabs.normals)).setBuffer(buffer),
      )
      .setIndices(
        document.createAccessor().setType('SCALAR').setArray(new Uint32Array(slabs.indices)).setBuffer(buffer),
      )
      .setMaterial(inkMaterial(marked.ink));
    const node = document
      .createNode(`${marked.part} marking`)
      .setMesh(document.createMesh(`${marked.part} marking`).addPrimitive(primitive))
      .setExtras({
        tscircuit: {
          marking: {
            part: marked.part,
            // eslint-disable-next-line @typescript-eslint/naming-convention -- circuit JSON's own id key, as on the part node.
            ...(component === undefined ? {} : { pcb_component_id: component }),
            ...(marked.text
              ? {
                  text: marked.text.lines,
                  capHeight: marked.text.capHeight,
                  reading: marked.text.reading,
                  upward: marked.text.upward,
                }
              : {}),
            ...(marked.dot ? { pin1: marked.dot.centre } : {}),
          },
        },
      });
    parent.addChild(node);
  }
  return decisions;
};
