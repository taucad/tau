import { Document, Primitive } from '@gltf-transform/core';
import type { Accessor } from '@gltf-transform/core';
import { describe, expect, it } from 'vitest';

import { compactGeometry } from '#engine/compact-geometry.js';

/** Two triangles sharing an edge, each with three vertices of its own, as the converter writes them. */
const soup = {
  positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0],
  uvs: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
};
const upward = Array.from({ length: 6 }, () => [0, 0, 1]).flat();

const documentWith = (parts: ReadonlyArray<{ positions?: number[]; normals?: number[]; texture?: boolean }>) => {
  const document = new Document();
  const buffer = document.createBuffer();
  const accessor = (type: 'VEC2' | 'VEC3', values: number[]): Accessor =>
    document.createAccessor().setType(type).setArray(new Float32Array(values)).setBuffer(buffer);
  const primitives = parts.map(({ positions = soup.positions, normals = upward, texture = false }) => {
    const material = document.createMaterial();
    if (texture) {
      material.setOcclusionTexture(document.createTexture());
    }
    const primitive = document
      .createPrimitive()
      .setMaterial(material)
      .setAttribute('POSITION', accessor('VEC3', positions))
      .setAttribute('NORMAL', accessor('VEC3', normals))
      .setAttribute('TEXCOORD_0', accessor('VEC2', soup.uvs));
    document.createMesh().addPrimitive(primitive);
    return primitive;
  });
  return { document, primitives };
};

/** Each triangle corner's attribute values, in triangle order. */
const cornersOf = (primitive: Primitive, semantic: string): number[][] => {
  const attribute = primitive.getAttribute(semantic)!;
  const indices = primitive.getIndices();
  return Array.from({ length: indices?.getCount() ?? attribute.getCount() }, (_, corner) =>
    attribute.getElement(indices?.getScalar(corner) ?? corner, []),
  );
};

describe('compactGeometry', () => {
  it('should merge equal vertices and keep every triangle corner as it was', () => {
    const { document, primitives } = documentWith([{}]);
    const [primitive] = primitives as [Primitive];
    const before = ['POSITION', 'NORMAL'].map((semantic) => cornersOf(primitive, semantic));

    compactGeometry(document);

    expect(primitive.getAttribute('TEXCOORD_0')).toBeNull();
    expect(primitive.getAttribute('POSITION')!.getCount()).toBe(4);
    expect(primitive.getIndices()!.getArray()).toEqual(new Uint16Array([0, 1, 2, 1, 3, 2]));
    expect(['POSITION', 'NORMAL'].map((semantic) => cornersOf(primitive, semantic))).toEqual(before);
    // Nothing replaced stays behind to be written.
    expect(document.getRoot().listAccessors()).toHaveLength(3);
  });

  it('should keep a crease: vertices whose normals differ stay apart', () => {
    const { document, primitives } = documentWith([
      { normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 1, 0, 0] },
    ]);
    compactGeometry(document);
    expect(primitives[0]!.getAttribute('POSITION')!.getCount()).toBe(6);
  });

  it('should keep the texture coordinates a texture reads', () => {
    const { document, primitives } = documentWith([{ texture: true }]);
    const before = cornersOf(primitives[0]!, 'TEXCOORD_0');
    compactGeometry(document);
    expect(cornersOf(primitives[0]!, 'TEXCOORD_0')).toEqual(before);
  });

  it('should store the equal geometry of two parts once', () => {
    const { document, primitives } = documentWith([{}, {}, { positions: soup.positions.map((value) => value + 1) }]);
    compactGeometry(document);
    const [first, second, moved] = primitives as [Primitive, Primitive, Primitive];
    expect(second.getAttribute('POSITION')).toBe(first.getAttribute('POSITION'));
    expect(second.getIndices()).toBe(first.getIndices());
    expect(moved.getAttribute('POSITION')).not.toBe(first.getAttribute('POSITION'));
    expect(moved.getAttribute('NORMAL')).toBe(first.getAttribute('NORMAL'));
  });

  it('should leave lines alone', () => {
    const { document, primitives } = documentWith([{}]);
    primitives[0]!.setMode(Primitive.Mode['LINES']!);
    compactGeometry(document);
    expect(primitives[0]!.getIndices()).toBeNull();
    expect(primitives[0]!.getAttribute('TEXCOORD_0')).not.toBeNull();
  });
});
