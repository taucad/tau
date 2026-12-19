/**
 * Hardware bench kit (W20): turns the same build's GLB, as Tau's mesh path wrote it (with `TAU_cad_topology`), into
 * the mesh baseline the bench draws in the same page as the table. Promotes S7's `meshViewOf` (it ran in Node; here it
 * runs in the page, so the GLB's parse and upload are part of the mesh path like the table's decode and pack).
 *
 * Output layout (S6's display mesh): per vertex position (3 f32), normal (3 f32), id (u32: ((part << 16) | face
 * ordinal) + 1), part (u32). Coordinates leave glTF's y-up metres for the table's z-up millimetres.
 */

// oxlint-disable no-bitwise -- Ids pack (part, ordinal) into one u32, as the table programs write them.

import { floatBits } from '#bench/brep-gh/brep-gh-table.browser.test.js';

type GltfAccessor = {
  bufferView: number;
  byteOffset?: number;
  componentType: number;
  count: number;
  type: string;
};
type GltfPrimitive = {
  attributes: Record<string, number>;
  indices?: number;
  material?: number;
  mode?: number;
  extras?: {
    faceGroups?: Array<{ faceId: number; start: number; count: number }>;
    edgeGroups?: Array<{ edgeId: number; start: number; count: number }>;
  };
};
type GltfJson = {
  accessors: GltfAccessor[];
  bufferViews: Array<{ byteOffset?: number; byteLength: number }>;
  meshes: Array<{ primitives: GltfPrimitive[] }>;
  nodes: Array<{
    mesh?: number;
    matrix?: number[];
    translation?: number[];
    rotation?: number[];
    scale?: number[];
  }>;
  scenes: Array<{ nodes: number[] }>;
  scene?: number;
  materials?: Array<{ pbrMetallicRoughness?: { baseColorFactor?: number[] } }>;
};

/** The mesh baseline: vertex and index data, and the scene data for shading and lines. */
export type MeshBaseline = {
  vertices: Uint8Array<ArrayBuffer>;
  indices: Uint32Array<ArrayBuffer>;
  vertexCount: number;
  triangles: number;
  palette: Float32Array<ArrayBuffer>;
  facePalette: Uint32Array<ArrayBuffer>;
  segments: Float32Array<ArrayBuffer>;
  parts: number;
  /** The GLB's nodes carry transforms the bench does not apply (none of the fixtures do). */
  transformsPresent: boolean;
  parseMilliseconds: number;
};

const glbMagic = 0x46_54_6c_67; // 'glTF'
const jsonChunk = 0x4e_4f_53_4a;
const binaryChunk = 0x00_4e_49_42;

const parseGlb = (glb: Uint8Array<ArrayBuffer>): { json: GltfJson; binary: Uint8Array<ArrayBuffer> } => {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  if (view.getUint32(0, true) !== glbMagic) {
    throw new Error('Not a GLB');
  }
  let json: GltfJson | undefined;
  let binary: Uint8Array<ArrayBuffer> | undefined;
  for (let offset = 12; offset < glb.byteLength; ) {
    const length = view.getUint32(offset, true);
    const type = view.getUint32(offset + 4, true);
    const data = glb.subarray(offset + 8, offset + 8 + length);
    if (type === jsonChunk) {
      json = JSON.parse(new TextDecoder().decode(data)) as GltfJson;
    } else if (type === binaryChunk) {
      binary = data;
    }
    offset += 8 + length;
  }
  if (!json || !binary) {
    throw new Error('The GLB lacks a JSON or binary chunk');
  }
  return { json, binary };
};

// The glTF accessor types, by the names the format gives them.
const componentCounts = new Map<string, number>([
  ['SCALAR', 1],
  ['VEC2', 2],
  ['VEC3', 3],
  ['VEC4', 4],
]);
const floatType = 5126;
const uintType = 5125;
const ushortType = 5123;

const readAccessor = (
  json: GltfJson,
  binary: Uint8Array<ArrayBuffer>,
  index: number,
): Float32Array<ArrayBuffer> | Uint32Array<ArrayBuffer> | Uint16Array<ArrayBuffer> => {
  const accessor = json.accessors[index]!;
  const bufferView = json.bufferViews[accessor.bufferView]!;
  const start = (bufferView.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const count = accessor.count * (componentCounts.get(accessor.type) ?? 1);
  const bytes = accessor.componentType === ushortType ? 2 : 4;
  const copy = binary.slice(start, start + count * bytes);
  if (accessor.componentType === floatType) {
    return new Float32Array(copy.buffer);
  }
  if (accessor.componentType === uintType) {
    return new Uint32Array(copy.buffer);
  }
  return new Uint16Array(copy.buffer);
};

/** Linear RGB of the GLB's material colour (glTF base colours are linear). */
const materialColour = (json: GltfJson, material: number | undefined): number[] => {
  const factor = material === undefined ? undefined : json.materials?.[material]?.pbrMetallicRoughness?.baseColorFactor;
  return factor ? [factor[0] ?? 0.5, factor[1] ?? 0.5, factor[2] ?? 0.5, 1] : [0.5, 0.5, 0.5, 1];
};

/**
 * Parse the GLB into the bench's mesh baseline. Each scene node is one part, in table part order (Tau's mesh path
 * writes one node a shape, as the table writes one part a shape).
 *
 * @param glb - The GLB bytes.
 * @returns The mesh baseline.
 */
// oxlint-disable-next-line max-lines-per-function, complexity -- One walk over nodes and primitives, as S7's reader.
export const meshBaselineOf = (glb: Uint8Array<ArrayBuffer>): MeshBaseline => {
  const started = performance.now();
  const { json, binary } = parseGlb(glb);
  const nodes = json.scenes[json.scene ?? 0]!.nodes.map((index) => json.nodes[index]!);
  const vertexWords: number[] = [];
  const palette: number[] = [];
  const facePalette: number[] = Array.from({ length: nodes.length }, () => 0);
  const segments: number[] = [];
  const transformsPresent = nodes.some((node) => node.matrix ?? node.translation ?? node.rotation ?? node.scale);
  for (const [part, node] of nodes.entries()) {
    if (node.mesh === undefined) {
      continue;
    }
    facePalette[part] = facePalette.length;
    const faceColours = new Map<number, number>();
    for (const primitive of json.meshes[node.mesh]!.primitives) {
      const mode = primitive.mode ?? 4;
      if (mode === 4 && primitive.indices !== undefined) {
        const positions = readAccessor(json, binary, primitive.attributes['POSITION']!);
        const normals = readAccessor(json, binary, primitive.attributes['NORMAL']!);
        const indices = readAccessor(json, binary, primitive.indices);
        const colourIndex = palette.length / 4;
        palette.push(...materialColour(json, primitive.material));
        const triangleFace = new Int32Array(indices.length / 3).fill(-1);
        for (const group of primitive.extras?.faceGroups ?? []) {
          for (let index = group.start; index < group.start + group.count; index += 3) {
            triangleFace[index / 3] = group.faceId;
          }
          faceColours.set(group.faceId, colourIndex);
        }
        for (const [triangle, faceId] of triangleFace.entries()) {
          if (faceId < 0) {
            continue;
          }
          for (let corner = 0; corner < 3; corner += 1) {
            const vertex = indices[triangle * 3 + corner]!;
            const [x, y, z] = [positions[vertex * 3]!, positions[vertex * 3 + 1]!, positions[vertex * 3 + 2]!];
            const [nx, ny, nz] = [normals[vertex * 3]!, normals[vertex * 3 + 1]!, normals[vertex * 3 + 2]!];
            vertexWords.push(x * 1000, -z * 1000, y * 1000, nx, -nz, ny);
            // The id and part ride as raw u32 words; the face id here is the ordinal within the part.
            vertexWords.push(floatBits(((part << 16) | faceId) + 1), floatBits(part));
          }
        }
      } else if (mode === 1) {
        const positions = readAccessor(json, binary, primitive.attributes['POSITION']!);
        const groups = primitive.extras?.edgeGroups ?? [];
        // Tau labels edge groups in xyz scalars, but S7 found start and count in vertices: read whichever sums.
        const total = groups.reduce((sum, group) => sum + group.count, 0);
        const unit = total === positions.length ? 3 : 1;
        for (const group of groups) {
          const first = group.start / unit;
          const count = group.count / unit;
          for (let vertex = first; vertex + 1 < first + count; vertex += 2) {
            const a = vertex * 3;
            const b = (vertex + 1) * 3;
            segments.push(
              positions[a]! * 1000,
              -positions[a + 2]! * 1000,
              positions[a + 1]! * 1000,
              floatBits(part),
              positions[b]! * 1000,
              -positions[b + 2]! * 1000,
              positions[b + 1]! * 1000,
              floatBits(((part << 16) | group.edgeId) + 1),
            );
          }
        }
      }
    }
    const faceCount = Math.max(-1, ...faceColours.keys()) + 1;
    for (let face = 0; face < faceCount; face += 1) {
      facePalette.push(faceColours.get(face) ?? 0);
    }
  }
  const vertexCount = vertexWords.length / 8;
  const vertexFloats = Float32Array.from(vertexWords);
  // Ids were pushed as float bit patterns: copy the words verbatim.
  const vertices = new Uint8Array(vertexFloats.buffer);
  const indices = Uint32Array.from({ length: vertexCount }, (_, index) => index);
  return {
    vertices,
    indices,
    vertexCount,
    triangles: vertexCount / 3,
    palette: Float32Array.from(palette.length > 0 ? palette : [0.5, 0.5, 0.5, 1]),
    facePalette: Uint32Array.from(facePalette),
    segments: Float32Array.from(segments),
    parts: nodes.length,
    transformsPresent: Boolean(transformsPresent),
    parseMilliseconds: performance.now() - started,
  };
};
