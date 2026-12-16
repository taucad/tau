/**
 * Per-vertex colour through libassimp exports.
 *
 * libassimp 0.5 writes glTF `COLOR_0` to OBJ (`v x y z r g b`, sRGB) and PLY (`red green blue alpha` uchar, sRGB) but
 * leaves PLY alpha 0 for a VEC3 source and writes no colour to 3MF. Tau repairs both here: an opaque source gets PLY
 * alpha 255, and a 3MF gets one 3MF Materials `colorgroup` per object, filled from a PLY export of the same model.
 * Both exports come from one import, so the PLY lists every 3MF object's vertices in order; the 3MF is left as
 * libassimp wrote it whenever the two do not line up vertex for vertex.
 */

import { unzipSync, zipSync } from 'fflate';

/**
 * How the source model's primitives carry `COLOR_0`: not at all, on every primitive as VEC3 (`opaque`) or with any
 * VEC4 (`alpha`), or on only some primitives (`partial`).
 */
export type SourceVertexColors = 'none' | 'opaque' | 'alpha' | 'partial';

type GltfDocument = {
  meshes?: Array<{ primitives?: Array<{ attributes?: Record<string, number> }> }>;
  accessors?: Array<{ type?: string }>;
};

/**
 * Whether the source primitives carry vertex colours, and whether every colour is opaque (VEC3).
 *
 * @param document - the source glTF JSON, or `undefined` when the input is not glTF
 * @returns how the primitives carry `COLOR_0`
 */
export const sourceVertexColors = (document: unknown): SourceVertexColors => {
  const { meshes = [], accessors = [] } = (document ?? {}) as GltfDocument;
  const primitives = meshes.flatMap((mesh) => mesh.primitives ?? []);
  const types = primitives
    .map((primitive) => primitive.attributes?.['COLOR_0'])
    .filter((accessor) => accessor !== undefined)
    .map((accessor) => accessors[accessor]?.type);
  if (types.length === 0) {
    return 'none';
  }
  if (types.length < primitives.length) {
    return 'partial';
  }
  return types.every((type) => type === 'VEC3') ? 'opaque' : 'alpha';
};

const plyTypeSizes: Readonly<Record<string, number>> = {
  char: 1,
  uchar: 1,
  int8: 1,
  uint8: 1,
  short: 2,
  ushort: 2,
  int16: 2,
  uint16: 2,
  int: 4,
  uint: 4,
  int32: 4,
  uint32: 4,
  float: 4,
  float32: 4,
  double: 8,
  float64: 8,
};

type PlyProperty = { name: string; type: string; offset: number };

/** A PLY file's vertex element: where it lies and how its scalar properties are laid out. */
type PlyVertexLayout = {
  format: 'ascii' | 'binary_little_endian' | 'binary_big_endian';
  count: number;
  /** Byte offset of the first vertex (binary) or of the first vertex line (ascii). */
  start: number;
  /** Bytes per vertex (binary). */
  stride: number;
  properties: Map<string, PlyProperty>;
};

const endHeader = 'end_header\n';

const readPlyLayout = (bytes: Uint8Array<ArrayBuffer>): PlyVertexLayout | undefined => {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.byteLength, 4096)));
  const end = head.indexOf(endHeader);
  if (!head.startsWith('ply\n') || end === -1) {
    return undefined;
  }
  const lines = head.slice(0, end).split('\n');
  const format = lines.find((line) => line.startsWith('format '))?.split(' ')[1];
  const vertexLine = lines.findIndex((line) => line.startsWith('element '));
  const [, element, count] = lines[vertexLine]?.split(' ') ?? [];
  if (
    (format !== 'ascii' && format !== 'binary_little_endian' && format !== 'binary_big_endian') ||
    element !== 'vertex'
  ) {
    return undefined;
  }
  const properties = new Map<string, PlyProperty>();
  let offset = 0;
  for (const line of lines.slice(vertexLine + 1)) {
    if (!line.startsWith('property ')) {
      break;
    }
    const [, type = '', name = ''] = line.split(' ');
    const size = plyTypeSizes[type];
    if (size === undefined) {
      return undefined;
    }
    properties.set(name, { name, type, offset });
    offset += size;
  }
  return { format, count: Number(count), start: end + endHeader.length, stride: offset, properties };
};

/** Positions and sRGB colours of a PLY file's vertices, in file order. */
export type PlyVertices = {
  /** Position xyz per vertex. */
  positions: Float64Array;
  /** Colour per vertex: sRGB red, green and blue bytes. */
  colors: Uint8Array<ArrayBuffer>;
};

type BinaryReader = { view: DataView; littleEndian: boolean };

const readBinaryScalar = ({ view, littleEndian }: BinaryReader, offset: number, type: string): number => {
  switch (type) {
    case 'float':
    case 'float32': {
      return view.getFloat32(offset, littleEndian);
    }
    case 'double':
    case 'float64': {
      return view.getFloat64(offset, littleEndian);
    }
    default: {
      return view.getUint8(offset);
    }
  }
};

/**
 * Read the vertex positions and colours of an ASCII or binary PLY whose vertices carry float positions and uchar
 * `red`, `green` and `blue`.
 *
 * @param bytes - the PLY file
 * @returns the vertices, or `undefined` when the file has no such vertex element
 */
export const readPlyVertices = (bytes: Uint8Array<ArrayBuffer>): PlyVertices | undefined => {
  const layout = readPlyLayout(bytes);
  const names = ['x', 'y', 'z', 'red', 'green', 'blue'] as const;
  const properties = names.map((name) => layout?.properties.get(name));
  if (
    layout === undefined ||
    properties.some((property) => property === undefined) ||
    properties.slice(3).some((property) => property!.type !== 'uchar' && property!.type !== 'uint8')
  ) {
    return undefined;
  }
  const positions = new Float64Array(layout.count * 3);
  const colors = new Uint8Array(layout.count * 3);
  if (layout.format === 'ascii') {
    const columns = names.map((name) => [...layout.properties.keys()].indexOf(name));
    const rows = new TextDecoder().decode(bytes.subarray(layout.start)).split('\n', layout.count);
    for (const [vertex, row] of rows.entries()) {
      const values = row.trim().split(/\s+/u);
      for (const [component, column] of columns.entries()) {
        const value = Number(values[column]);
        if (component < 3) {
          positions[vertex * 3 + component] = value;
        } else {
          colors[vertex * 3 + component - 3] = value;
        }
      }
    }
    return { positions, colors };
  }
  const littleEndian = layout.format === 'binary_little_endian';
  if (layout.start + layout.count * layout.stride > bytes.byteLength) {
    return undefined;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let vertex = 0; vertex < layout.count; vertex++) {
    const base = layout.start + vertex * layout.stride;
    for (const [component, property] of properties.entries()) {
      const value = readBinaryScalar({ view, littleEndian }, base + property!.offset, property!.type);
      if (component < 3) {
        positions[vertex * 3 + component] = value;
      } else {
        colors[vertex * 3 + component - 3] = value;
      }
    }
  }
  return { positions, colors };
};

/**
 * Set every vertex's uchar `alpha` to 255. libassimp writes 0 when the source colour has no alpha channel.
 *
 * @param bytes - the PLY file libassimp wrote
 * @returns the PLY with opaque vertex colours, or the same bytes when its vertices have no uchar alpha
 */
export const opaquePlyAlpha = (bytes: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> => {
  const layout = readPlyLayout(bytes);
  const alpha = layout?.properties.get('alpha');
  if (layout === undefined || alpha === undefined || (alpha.type !== 'uchar' && alpha.type !== 'uint8')) {
    return bytes;
  }
  if (layout.format !== 'ascii') {
    const output = new Uint8Array(bytes);
    for (let vertex = 0; vertex < layout.count; vertex++) {
      const offset = layout.start + vertex * layout.stride + alpha.offset;
      if (offset < output.byteLength) {
        output[offset] = 255;
      }
    }
    return output;
  }
  const column = [...layout.properties.keys()].indexOf('alpha');
  const body = new TextDecoder().decode(bytes.subarray(layout.start)).split('\n');
  for (let vertex = 0; vertex < Math.min(layout.count, body.length); vertex++) {
    const values = body[vertex]!.split(' ');
    values[column] = '255';
    body[vertex] = values.join(' ');
  }
  const header = bytes.subarray(0, layout.start);
  const encoded = new TextEncoder().encode(body.join('\n'));
  const output = new Uint8Array(header.byteLength + encoded.byteLength);
  output.set(header);
  output.set(encoded, header.byteLength);
  return output;
};

const materialNamespace = 'http://schemas.microsoft.com/3dmanufacturing/material/2015/02';

const attribute = (tag: string, name: string): string | undefined =>
  new RegExp(`\\s${name}="([^"]*)"`, 'u').exec(tag)?.[1];

/**
 * Whether the 3MF vertices are the PLY vertices under one rigid motion and uniform scale (the export's unit and
 * axis conversion), judged by every vertex's distance from the first.
 *
 * @param model - 3MF vertex positions, xyz per vertex
 * @param ply - PLY vertex positions in the same order
 * @returns whether the two agree vertex for vertex
 */
const sameVertices = (model: Float64Array, ply: Float64Array): boolean => {
  const distance = (positions: Float64Array, index: number): number =>
    Math.hypot(
      positions[index * 3]! - positions[0]!,
      positions[index * 3 + 1]! - positions[1]!,
      positions[index * 3 + 2]! - positions[2]!,
    );
  const count = ply.length / 3;
  let farthest = 0;
  for (let index = 1; index < count; index++) {
    if (distance(ply, index) > distance(ply, farthest)) {
      farthest = index;
    }
  }
  const extent = distance(ply, farthest);
  const scale = extent === 0 ? 1 : distance(model, farthest) / extent;
  const tolerance = 1e-5 * Math.max(extent * scale, 1e-9);
  for (let index = 1; index < count; index++) {
    if (Math.abs(distance(model, index) - scale * distance(ply, index)) > tolerance) {
      return false;
    }
  }
  return true;
};

const hex = (value: number): string => value.toString(16).padStart(2, '0').toUpperCase();

/**
 * The PLY's vertices with each position kept once, at its first occurrence. libassimp's 3MF writer has no normals,
 * so it merges vertices a mesh splits at a crease, in this order; the PLY keeps them apart.
 *
 * @param vertices - the PLY export's vertices
 * @returns the vertices with exact duplicate positions removed, each kept with its first colour
 */
const weldPlyVertices = (vertices: PlyVertices): PlyVertices => {
  const seen = new Set<string>();
  const kept: number[] = [];
  for (let vertex = 0; vertex < vertices.positions.length / 3; vertex++) {
    const key = vertices.positions.subarray(vertex * 3, vertex * 3 + 3).join(',');
    if (!seen.has(key)) {
      seen.add(key);
      kept.push(vertex);
    }
  }
  return {
    positions: Float64Array.from(
      kept.flatMap((vertex) => [...vertices.positions.subarray(vertex * 3, vertex * 3 + 3)]),
    ),
    colors: Uint8Array.from(kept.flatMap((vertex) => [...vertices.colors.subarray(vertex * 3, vertex * 3 + 3)])),
  };
};

/**
 * Colour a libassimp 3MF from a PLY export of the same model: one `colorgroup` per object with a colour per vertex,
 * and each triangle's `pid`, `p1`, `p2` and `p3` pointing at its corners' colours.
 *
 * @param archive - the 3MF package libassimp wrote
 * @param exported - the PLY export's vertices, which list every 3MF object's vertices in order; where the 3MF has
 *   fewer, it merged vertices split at a crease, and the PLY's are merged the same way (first position, first colour)
 * @returns the coloured 3MF, or `undefined` when the PLY and the 3MF do not line up vertex for vertex
 */
export const colour3mf = (
  archive: Uint8Array<ArrayBuffer>,
  exported: PlyVertices,
): Uint8Array<ArrayBuffer> | undefined => {
  const entries = unzipSync(archive);
  const modelPaths = Object.keys(entries).filter((path) => path.toLowerCase().endsWith('.model'));
  if (modelPaths.length !== 1) {
    return undefined;
  }
  const modelPath = modelPaths[0]!;
  const model = new TextDecoder().decode(entries[modelPath]);
  const objects = [...model.matchAll(/<object\b[^>]*>[\s\S]*?<\/object>/gu)];
  const objectVertices = objects.map(([object]) => [...object.matchAll(/<vertex\b[^>]*>/gu)].map(([tag]) => tag));
  const modelPositions = Float64Array.from(
    objectVertices.flat().flatMap((tag) => ['x', 'y', 'z'].map((name) => Number(attribute(tag, name)))),
  );
  const vertices = modelPositions.length < exported.positions.length ? weldPlyVertices(exported) : exported;
  if (
    objects.length === 0 ||
    modelPositions.length !== vertices.positions.length ||
    objects.some(([object]) => /<triangle\b[^>]*\spid="/u.test(object)) ||
    !sameVertices(modelPositions, vertices.positions)
  ) {
    return undefined;
  }

  const prefix = new RegExp(`xmlns:(\\w+)="${materialNamespace}"`, 'u').exec(model)?.[1];
  const m = prefix ?? 'm';
  let nextId = Math.max(0, ...[...model.matchAll(/\sid="(\d+)"/gu)].map(([, id]) => Number(id))) + 1;
  let firstVertex = 0;
  const replacements = objects.map(([object], index) => {
    const count = objectVertices[index]!.length;
    const id = nextId++;
    const colours = Array.from({ length: count }, (_unused, vertex) => {
      const offset = (firstVertex + vertex) * 3;
      const [red, green, blue] = vertices.colors.subarray(offset, offset + 3);
      return `<${m}:color color="#${hex(red!)}${hex(green!)}${hex(blue!)}"/>`;
    });
    firstVertex += count;
    const triangles = object.replaceAll(/<triangle\b([^>]*?)\s*\/>/gu, (tag, attributes: string) => {
      const corners = ['v1', 'v2', 'v3'].map((name) => attribute(tag, name));
      return `<triangle${attributes} pid="${id}" p1="${corners[0]}" p2="${corners[1]}" p3="${corners[2]}" />`;
    });
    return `<${m}:colorgroup id="${id}">${colours.join('')}</${m}:colorgroup>\n\t\t${triangles}`;
  });
  let cursor = 0;
  const parts: string[] = [];
  for (const [index, object] of objects.entries()) {
    parts.push(model.slice(cursor, object.index), replacements[index]!);
    cursor = object.index + object[0].length;
  }
  parts.push(model.slice(cursor));
  let coloured = parts.join('');
  if (prefix === undefined) {
    coloured = coloured.replace(/<model\b/u, `<model xmlns:${m}="${materialNamespace}"`);
  }
  entries[modelPath] = new TextEncoder().encode(coloured);
  return zipSync(entries);
};
