/* oxlint-disable no-bitwise -- Flags are bit fields. */
/**
 * `writeFaceTable`: the one writer of `tau.face-table/1` (G2 ruling 16, O2). It assembles the container from neutral
 * part input: derived boxes, the word directory, the GPU blocks, the header and the structure signature, then
 * validates what it wrote (strict).
 */

import {
  booleanOperator,
  faceFlag,
  faceTableFormat,
  faceTableMagic,
  instanceFlag,
  materialAuthoredFlag,
  none,
  prefixBytes,
  prefixVersion,
  recordWords,
  sectionInfo,
} from '#constants.js';
import type { SectionName } from '#constants.js';
import { faceBoxesOf, loopBoxesOf } from '#derived.js';
import type { Box3, FaceTableHeader, PartCounts, SectionEntry } from '#header.js';
import type { FaceTableInput, FaceTablePartInput, OrdinalIds, Transform } from '#input.js';
import type { Read } from '#issues.js';
import { partWords } from '#records.js';
import { signatureOfPreimage, structurePreimageOf } from '#signature.js';
import { directoryWordsOf } from '#validate-directory.js';
import { readFaceTable } from '#validate.js';
import { bitsOfFloat } from '#words.js';

const align8 = (value: number): number => Math.ceil(value / 8) * 8;

const copyWords = (array: ArrayLike<number>): Uint32Array<ArrayBuffer> => Uint32Array.from(array);

type PlannedSection = { name: SectionName; part: number; bytes: Uint8Array<ArrayBuffer>; offset: number };

/** A byte view of a section's words; later writes through either view are shared. Sections are never shared memory. */
const bytesOf = (array: Uint32Array | Int32Array | Float32Array): Uint8Array<ArrayBuffer> =>
  new Uint8Array(array.buffer as ArrayBuffer, array.byteOffset, array.byteLength);

/** One part prepared for writing: section words (aligned copies), derived boxes and ids. */
type PreparedPart = {
  input: FaceTablePartInput;
  faces: Uint32Array;
  faceBoxes: Float32Array;
  loopBoxes: Float32Array;
  surfaces: Uint32Array;
  loops: Uint32Array;
  curves: Uint32Array;
  trimPoles: Float32Array;
  edges: Uint32Array;
  edgePoints: Float32Array;
  counts: PartCounts;
  bounds: Box3;
  ids: { faces: Int32Array; edges: Int32Array } | undefined;
};

/**
 * Maps each ordinal to the mesh element with the same kernel id (face-table-v1.md § 8 item 2), −1 when the mesh has
 * none. Undefined when every ordinal maps to itself and the counts agree, which is `ids.complete`.
 *
 * @param ids - Kernel ids by ordinal and the mesh's kernel ids in mesh order.
 * @returns Mesh ids by ordinal, or undefined when complete.
 */
const meshOrdinals = (ids: FaceTablePartInput['ids']): { faces: Int32Array; edges: Int32Array } | undefined => {
  if (!ids) {
    return undefined;
  }
  const map = (kernel: Int32Array, mesh: Int32Array): Int32Array => {
    const queues = new Map<number, number[]>();
    for (const [index, id] of mesh.entries()) {
      queues.set(id, [...(queues.get(id) ?? []), index]);
    }
    return Int32Array.from(kernel, (id) => queues.get(id)?.shift() ?? -1);
  };
  const result = { faces: map(ids.kernel.faces, ids.mesh.faces), edges: map(ids.kernel.edges, ids.mesh.edges) };
  const identity = (mapped: Int32Array, mesh: Int32Array): boolean =>
    mapped.length === mesh.length && mapped.every((value, index) => value === index);
  return identity(result.faces, ids.mesh.faces) && identity(result.edges, ids.mesh.edges) ? undefined : result;
};

const unionBox = (boxes: Float32Array, count: number): Box3 => {
  if (count === 0) {
    return [0, 0, 0, 0, 0, 0];
  }
  const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let record = 0; record < count; record++) {
    for (let axis = 0; axis < 3; axis++) {
      box[axis] = Math.min(box[axis]!, boxes[record * 6 + axis]!);
      box[axis + 3] = Math.max(box[axis + 3]!, boxes[record * 6 + axis + 3]!);
    }
  }
  return box.every((value) => Number.isFinite(value)) ? (box as unknown as Box3) : [0, 0, 0, 0, 0, 0];
};

const prepare = (input: FaceTablePartInput): PreparedPart => {
  const { sections } = input;
  const faces = copyWords(sections.faces);
  const surfaces = copyWords(sections.surfaces);
  const loops = copyWords(sections.loops);
  const curves = copyWords(sections.curves);
  const trimPoles = Float32Array.from(sections.trimPoles);
  const words = partWords({
    faces,
    faceBoxes: new Float32Array(0),
    loopBoxes: new Float32Array(0),
    surfaces,
    loops,
    curves,
    trimPoles,
  });
  const faceBoxes = faceBoxesOf(words);
  const loopBoxes = loopBoxesOf(words);
  const edges = copyWords(sections.edges ?? []);
  const edgePoints = Float32Array.from(sections.edgePoints ?? []);
  const counts: PartCounts = {
    faces: Math.floor(faces.length / recordWords.face),
    loops: Math.floor(loops.length / recordWords.loop),
    curves: Math.floor(curves.length / recordWords.curve),
    trimPoles: Math.floor(trimPoles.length / recordWords.trimPole),
    surfaceWords: surfaces.length,
    edges: Math.floor(edges.length / recordWords.edge),
    edgePoints: Math.floor(edgePoints.length / recordWords.edgePoint),
  };
  return {
    input,
    faces,
    faceBoxes,
    loopBoxes,
    surfaces,
    loops,
    curves,
    trimPoles,
    edges,
    edgePoints,
    counts,
    bounds: unionBox(faceBoxes, counts.faces),
    ids: meshOrdinals(input.ids),
  };
};

const instanceWords = (input: FaceTableInput): Uint32Array => {
  const words = new Uint32Array(input.instances.length * recordWords.instance);
  for (const [index, instance] of input.instances.entries()) {
    const base = index * recordWords.instance;
    words[base] = instance.part;
    words[base + 1] = (instance.hidden ? instanceFlag.hidden : 0) | (instance.operand ? instanceFlag.operand : 0);
    words[base + 2] = instance.material ?? none;
    for (const [component, value] of instance.transform.entries()) {
      words[base + 4 + component] = bitsOfFloat(value);
    }
  }
  return words;
};

const materialWords = (input: FaceTableInput): Uint32Array => {
  const words = new Uint32Array(input.materials.length * recordWords.material);
  for (const [index, material] of input.materials.entries()) {
    const base = index * recordWords.material;
    for (const [word, value] of [
      ...material.colour,
      material.opacity,
      material.roughness,
      material.metallic,
    ].entries()) {
      words[base + word] = bitsOfFloat(value);
    }
    words[base + 6] = material.authored ? materialAuthoredFlag : 0;
  }
  return words;
};

const operatorCode = {
  fuse: booleanOperator.fuse,
  cut: booleanOperator.cut,
  intersect: booleanOperator.intersect,
} as const;

const booleanWords = (input: FaceTableInput): Uint32Array | undefined => {
  const trees = input.booleans?.trees;
  if (!trees) {
    return undefined;
  }
  const total = trees.reduce((sum, tree) => sum + tree.postfix.length, 0);
  const head = recordWords.booleanHead + recordWords.booleanTree * trees.length;
  const words = new Uint32Array(head + total);
  words[0] = trees.length;
  words[1] = total;
  let cursor = head;
  for (const [index, tree] of trees.entries()) {
    const at = recordWords.booleanHead + recordWords.booleanTree * index;
    words[at] = cursor;
    words[at + 1] = tree.postfix.length;
    words[at + 2] = bitsOfFloat(tree.eps);
    for (const value of tree.postfix) {
      words[cursor++] = (typeof value === 'number' ? value : operatorCode[value]) >>> 0;
    }
  }
  return words;
};

/**
 * Transforms a box by an instance transform: the box of its eight transformed corners.
 *
 * @param box - The part-space box.
 * @param transform - The instance transform.
 * @returns The world box.
 * @public
 */
export function transformBox(box: Box3, transform: Transform): Box3 {
  const out = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let corner = 0; corner < 8; corner++) {
    const point = [box[corner & 1 ? 3 : 0], box[corner & 2 ? 4 : 1], box[corner & 4 ? 5 : 2]];
    for (let axis = 0; axis < 3; axis++) {
      const value =
        transform[axis]! * point[0]! +
        transform[3 + axis]! * point[1]! +
        transform[6 + axis]! * point[2]! +
        transform[9 + axis]!;
      out[axis] = Math.min(out[axis]!, value);
      out[axis + 3] = Math.max(out[axis + 3]!, value);
    }
  }
  return out as unknown as Box3;
}

const worldBounds = (input: FaceTableInput, parts: readonly PreparedPart[]): Box3 => {
  const out = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (const instance of input.instances) {
    const part = parts[instance.part];
    if (instance.hidden === true || instance.operand === true || !part) {
      continue;
    }
    const box = transformBox(part.bounds, instance.transform);
    for (let axis = 0; axis < 3; axis++) {
      out[axis] = Math.min(out[axis]!, box[axis]!);
      out[axis + 3] = Math.max(out[axis + 3]!, box[axis + 3]!);
    }
  }
  return out.every((value) => Number.isFinite(value)) ? (out as unknown as Box3) : [0, 0, 0, 0, 0, 0];
};

/**
 * Writes a `TFT1` face table from neutral input, then validates it (strict). Derived boxes, part and world bounds,
 * the word directory, `ids.complete` with its id sections, and the structure signature are computed here.
 *
 * @param input - The parts, instances, materials and build.
 * @returns The table bytes, or the issues the written table fails with.
 * @public
 */
export function writeFaceTable(input: FaceTableInput): Read<Uint8Array<ArrayBuffer>> {
  const bytes = encodeFaceTable(input);
  const read = readFaceTable(bytes, { strict: true });
  return read.ok ? { ok: true, value: bytes, issues: [] } : read;
}

/**
 * Lays out the container without validating it: what `writeFaceTable` writes before its check. For tests that need a
 * table the validator refuses (the negative corpus).
 *
 * @param input - The parts, instances, materials and build.
 * @returns The table bytes.
 */
// oxlint-disable-next-line max-lines-per-function, max-statements -- The container is laid out in § 2 order.
export function encodeFaceTable(input: FaceTableInput): Uint8Array<ArrayBuffer> {
  const parts = input.parts.map((part) => prepare(part));
  const instances = instanceWords(input);
  const materials = materialWords(input);
  const booleans = booleanWords(input);
  const hasLines = parts.some((part) => part.input.sections.edges !== undefined);
  const complete = parts.every((part) => part.ids === undefined);
  const directory = new Uint32Array(recordWords.directoryHead + recordWords.directoryPart * parts.length);

  const planned: PlannedSection[] = [];
  let cursor = 0;
  const place = (name: SectionName, part: number, bytes: Uint8Array<ArrayBuffer>): void => {
    cursor = align8(cursor);
    planned.push({ name, part, bytes, offset: cursor });
    cursor += bytes.byteLength;
  };
  place('directory', -1, bytesOf(directory));
  for (const [index, part] of parts.entries()) {
    place('faces', index, bytesOf(part.faces));
    place('faceBoxes', index, bytesOf(part.faceBoxes));
    place('loopBoxes', index, bytesOf(part.loopBoxes));
    place('surfaces', index, bytesOf(part.surfaces));
    place('loops', index, bytesOf(part.loops));
    place('curves', index, bytesOf(part.curves));
    place('trimPoles', index, bytesOf(part.trimPoles));
  }
  place('instances', -1, bytesOf(instances));
  place('materials', -1, bytesOf(materials));
  if (booleans) {
    place('booleans', -1, bytesOf(booleans));
  }
  const surfaceEnd = cursor;
  const linesStart = align8(cursor);
  if (hasLines) {
    for (const [index, part] of parts.entries()) {
      place('edges', index, bytesOf(part.edges));
      place('edgePoints', index, bytesOf(part.edgePoints));
    }
  }
  const linesEnd = cursor;
  if (!complete) {
    for (const [index, part] of parts.entries()) {
      const ids = part.ids ?? identityIds(part.counts);
      place('faceIds', index, bytesOf(ids.faces));
      place('edgeIds', index, bytesOf(ids.edges));
    }
  }
  const bodyLength = cursor;

  const sections: SectionEntry[] = planned.map((entry) => ({
    name: entry.name,
    part: entry.part,
    offset: entry.offset,
    length: entry.bytes.byteLength,
    element: sectionInfo[entry.name].element,
  }));
  const counts = parts.map((part) => part.counts);
  const structure = signatureOfPreimage(
    structurePreimageOf({
      parts: parts.map((part) => ({
        counts: part.counts,
        faces: part.faces,
        loops: part.loops,
        curves: part.curves,
        surfaces: part.surfaces,
      })),
      instances,
      materialCount: input.materials.length,
      ...(input.booleans && booleans
        ? {
            booleans: {
              trees: input.booleans.trees.map((tree) => ({
                postfix: Int32Array.from(tree.postfix, (value) =>
                  typeof value === 'number' ? value : operatorCode[value],
                ),
                replaces: tree.replaces,
              })),
              leaves: input.booleans.leaves,
            },
          }
        : {}),
    }),
  );
  const header: FaceTableHeader = {
    format: faceTableFormat,
    frame: { length: 'mm', up: '+z', handedness: 'right' },
    build: input.build,
    structure,
    tolerance: {
      surfaceFit: Math.max(0, ...input.parts.map((part) => part.tolerance.surfaceFit)),
      trimApproximation: Math.max(0, ...input.parts.map((part) => part.tolerance.trimApproximation)),
      edge: hasLines ? (input.edgeTolerance ?? null) : null,
    },
    ids: { scheme: 'tau-cad-topology', complete },
    bounds: worldBounds(input, parts),
    parts: parts.map((part, index) => ({
      name: part.input.name,
      componentId: part.input.componentId,
      selector: part.input.selector,
      closed: part.input.closed,
      material: part.input.material,
      bounds: part.bounds,
      counts: counts[index]!,
    })),
    instances: input.instances.map((instance) => ({
      part: instance.part,
      ...(instance.componentId === undefined ? {} : { componentId: instance.componentId }),
      ...(instance.name === undefined ? {} : { name: instance.name }),
    })),
    ...(input.mechanism ? { mechanism: input.mechanism } : {}),
    ...(input.booleans
      ? {
          booleans: {
            leaves: input.booleans.leaves,
            trees: input.booleans.trees.map((tree) => ({ replaces: tree.replaces })),
          },
        }
      : {}),
    sections,
    blocks: {
      surface: { offset: 0, length: surfaceEnd },
      ...(hasLines ? { lines: { offset: linesStart, length: linesEnd - linesStart } } : {}),
    },
  };
  const untrimmedOnly = parts.every((part) => {
    for (let face = 0; face < part.counts.faces; face++) {
      if ((part.faces[face * recordWords.face + 4]! & faceFlag.untrimmed) === 0) {
        return false;
      }
    }
    return true;
  });
  directory.set(directoryWordsOf(header, untrimmedOnly));

  const json = new TextEncoder().encode(JSON.stringify(header));
  const headerBytes = align8(prefixBytes + json.byteLength) - prefixBytes;
  const bodyOffset = prefixBytes + headerBytes;
  const out = new Uint8Array(bodyOffset + bodyLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, faceTableMagic.table, true);
  view.setUint32(4, prefixVersion, true);
  view.setUint32(8, headerBytes, true);
  view.setUint32(12, bodyOffset, true);
  out.fill(0x20, prefixBytes, bodyOffset);
  out.set(json, prefixBytes);
  for (const entry of planned) {
    out.set(entry.bytes, bodyOffset + entry.offset);
  }
  return out;
}

const identityIds = (counts: PartCounts): OrdinalIds => ({
  faces: Int32Array.from({ length: counts.faces }, (_, index) => index),
  edges: Int32Array.from({ length: counts.edges }, (_, index) => index),
});
