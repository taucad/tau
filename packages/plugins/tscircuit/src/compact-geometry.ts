/**
 * Removes the vertex data a board's document carries and nothing reads. The converter writes every triangle with three
 * vertices of its own and a texture coordinate on each, though no part has a texture: on a dense board that is most of
 * the file, and of what the viewer uploads. Only exact copies are merged, so every triangle keeps the positions and
 * normals it had, in the order it had them.
 */

/* oxlint-disable no-bitwise -- integer hashing for open-addressing tables. */

import type { Accessor, Document, Material, TypedArray } from '@gltf-transform/core';
import { Primitive, Root, Texture } from '@gltf-transform/core';

/** The largest index a 16-bit index buffer may hold: 65,535 is the primitive restart value. */
const maxUint16Index = 65_534;

/** An array's elements as integers, equal exactly where the stored bits are. */
const bitsOf = (array: TypedArray): TypedArray =>
  array instanceof Float32Array ? new Uint32Array(array.buffer, array.byteOffset, array.length) : array;

const mix = (hash: number, value: number): number => {
  const mixed = Math.imul(hash ^ value, 0x9e_37_79_b1);
  return mixed ^ (mixed >>> 15);
};

/** Whether a material, or an extension on it, samples any texture. */
const samplesTexture = (document: Document, material: Material): boolean =>
  [material, ...material.listExtensions()].some((property) =>
    document
      .getGraph()
      .listChildren(property)
      .some((child) => child instanceof Texture),
  );

/** The triangle primitives that share one set of attributes and one index, so they stay sharing it. */
type SharedGeometry = { readonly primitives: Primitive[]; readonly attributes: ReadonlyMap<string, Accessor> };

const sharedGeometries = (primitives: readonly Primitive[]): SharedGeometry[] => {
  const ids = new Map<Accessor, number>();
  const idOf = (accessor: Accessor | undefined): string => {
    if (!accessor) {
      return '-';
    }
    const id = ids.get(accessor) ?? ids.size;
    ids.set(accessor, id);
    return String(id);
  };
  const geometries = new Map<string, SharedGeometry>();
  for (const primitive of primitives) {
    const attributes = new Map(
      primitive.listSemantics().map((semantic) => [semantic, primitive.getAttribute(semantic)!] as const),
    );
    const key = [
      idOf(primitive.getIndices() ?? undefined),
      ...[...attributes].map(([semantic, accessor]) => `${semantic}:${idOf(accessor)}`),
    ].join(' ');
    const shared = geometries.get(key);
    if (shared) {
      shared.primitives.push(primitive);
    } else {
      geometries.set(key, { primitives: [primitive], attributes });
    }
  }
  return [...geometries.values()];
};

/**
 * Numbers the distinct vertices a geometry's triangles use, in the order they first use them.
 *
 * @returns The new index, and for each new vertex the old one it copies.
 */
const distinctVertices = (
  attributes: ReadonlyArray<{ readonly bits: TypedArray; readonly size: number }>,
  { count, indices }: { readonly count: number; readonly indices: TypedArray | undefined },
): { index: Uint32Array<ArrayBuffer>; sources: Uint32Array } => {
  const mask = 2 ** Math.ceil(Math.log2(Math.max(16, count * 2))) - 1;
  // New vertex + 1 by hash slot, and by old vertex.
  const slots = new Uint32Array(mask + 1);
  const renumbered = new Uint32Array(count);
  const sources = new Uint32Array(count);
  let distinct = 0;
  const same = (a: number, b: number): boolean => {
    for (const { bits, size } of attributes) {
      for (let component = 0; component < size; component++) {
        if (bits[a * size + component] !== bits[b * size + component]) {
          return false;
        }
      }
    }
    return true;
  };
  const numberOf = (vertex: number): number => {
    let hash = 0;
    for (const { bits, size } of attributes) {
      for (let component = 0; component < size; component++) {
        hash = mix(hash, bits[vertex * size + component]!);
      }
    }
    let slot = hash & mask;
    while (slots[slot] !== 0) {
      if (same(sources[slots[slot]! - 1]!, vertex)) {
        return slots[slot]!;
      }
      slot = (slot + 1) & mask;
    }
    sources[distinct++] = vertex;
    slots[slot] = distinct;
    return distinct;
  };
  const index = new Uint32Array(indices?.length ?? count);
  for (let corner = 0; corner < index.length; corner++) {
    const vertex = indices ? indices[corner]! : corner;
    renumbered[vertex] ||= numberOf(vertex);
    index[corner] = renumbered[vertex] - 1;
  }
  return { index, sources: sources.subarray(0, distinct) };
};

const weld = (document: Document, { primitives, attributes }: SharedGeometry): void => {
  const [first] = primitives;
  const position = attributes.get('POSITION');
  const read = [...attributes].map(([semantic, accessor]) => {
    const array = accessor.getArray();
    return { semantic, accessor, array, size: accessor.getElementSize() };
  });
  if (!first || !position || read.some(({ array, accessor }) => !array || accessor.getSparse())) {
    return;
  }
  const count = position.getCount();
  const before = first.getIndices();
  const { index, sources } = distinctVertices(
    read.map(({ array, size }) => ({ bits: bitsOf(array!), size })),
    { count, indices: before?.getArray() ?? undefined },
  );
  if (sources.length === count) {
    return;
  }
  for (const { semantic, accessor, array, size } of read) {
    const { constructor } = array!;
    const values = new (constructor as new (length: number) => TypedArray)(sources.length * size);
    for (const [vertex, kept] of sources.entries()) {
      const source = kept * size;
      for (let component = 0; component < size; component++) {
        values[vertex * size + component] = array![source + component]!;
      }
    }
    const welded = document
      .createAccessor(accessor.getName())
      .setType(accessor.getType())
      .setNormalized(accessor.getNormalized())
      .setBuffer(accessor.getBuffer())
      .setArray(values);
    for (const primitive of primitives) {
      primitive.setAttribute(semantic, welded);
    }
  }
  const indices = document
    .createAccessor(before?.getName())
    .setType('SCALAR')
    .setBuffer(before?.getBuffer() ?? position.getBuffer())
    .setArray(sources.length - 1 <= maxUint16Index ? new Uint16Array(index) : index);
  for (const primitive of primitives) {
    primitive.setIndices(indices);
  }
};

/** Points every primitive at one of each set of accessors with equal contents, as the parts of one kind have. */
const shareEqualAccessors = (primitives: readonly Primitive[]): void => {
  const kept = new Map<string, Accessor[]>();
  const replacements = new Map<Accessor, Accessor>();
  const replacementOf = (accessor: Accessor): Accessor => {
    const known = replacements.get(accessor);
    if (known) {
      return known;
    }
    const array = accessor.getArray();
    if (!array) {
      return accessor;
    }
    const bits = bitsOf(array);
    let hash = 0;
    for (const value of bits) {
      hash = mix(hash, value);
    }
    const key = [
      accessor.getType(),
      accessor.getComponentType(),
      accessor.getNormalized(),
      accessor.getName(),
      bits.length,
      hash,
    ].join(' ');
    const candidates = kept.get(key) ?? [];
    kept.set(key, candidates);
    let replacement = candidates.find((candidate) => {
      const other = bitsOf(candidate.getArray()!);
      return bits.every((value, element) => value === other[element]);
    });
    if (!replacement) {
      replacement = accessor;
      candidates.push(accessor);
    }
    replacements.set(accessor, replacement);
    return replacement;
  };
  for (const primitive of primitives) {
    for (const semantic of primitive.listSemantics()) {
      primitive.setAttribute(semantic, replacementOf(primitive.getAttribute(semantic)!));
    }
    const indices = primitive.getIndices();
    if (indices) {
      primitive.setIndices(replacementOf(indices));
    }
  }
};

/**
 * Disposes the accessors nothing refers to, which would be written all the same.
 *
 * @param document - The document to clear of them, in place.
 */
export const disposeUnusedAccessors = (document: Document): void => {
  for (const accessor of document.getRoot().listAccessors()) {
    if (accessor.listParents().every((parent) => parent instanceof Root)) {
      accessor.dispose();
    }
  }
};

/**
 * Drops texture coordinates no texture reads, merges the vertices of a primitive that agree in every remaining
 * attribute to the bit, and stores equal vertex and index data once. Triangles, their order and their shading are
 * untouched; so are lines and morphed primitives.
 *
 * @param document - The document to compact, in place.
 */
export const compactGeometry = (document: Document): void => {
  const triangles = document
    .getRoot()
    .listMeshes()
    .flatMap((mesh) => mesh.listPrimitives())
    .filter((primitive) => primitive.getMode() === Primitive.Mode['TRIANGLES'] && primitive.listTargets().length === 0);
  const textured = new Map<Material, boolean>();
  for (const primitive of triangles) {
    const material = primitive.getMaterial();
    const keeps = material !== null && (textured.get(material) ?? samplesTexture(document, material));
    if (material) {
      textured.set(material, keeps);
    }
    for (const semantic of keeps ? [] : primitive.listSemantics()) {
      if (semantic.startsWith('TEXCOORD_')) {
        primitive.setAttribute(semantic, null);
      }
    }
  }
  for (const geometry of sharedGeometries(triangles)) {
    weld(document, geometry);
  }
  shareEqualAccessors(triangles);
  disposeUnusedAccessors(document);
};
