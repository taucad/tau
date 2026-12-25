import { Document, NodeIO } from '@gltf-transform/core';
import { describe, expect, it } from 'vitest';

import { assembleGlb, piecesOf } from '#engine/assemble-board.js';
import type { Piece } from '#engine/assemble-board.js';

/** A triangle `width` wide, in a material with or without a texture. */
const trianglePiece = async (width: number, isTextured = false): Promise<Piece> => {
  const document = new Document();
  const buffer = document.createBuffer();
  const position = document
    .createAccessor()
    .setType('VEC3')
    .setArray(new Float32Array([0, 0, 0, width, 0, 0, 0, 1, 0]))
    .setBuffer(buffer);
  const indices = document
    .createAccessor()
    .setArray(new Uint16Array([0, 1, 2]))
    .setBuffer(buffer);
  const material = document.createMaterial('plate').setRoughnessFactor(0.5);
  if (isTextured) {
    const image = new Uint8Array([1, 2, 3, 4, 5]);
    material.setBaseColorTexture(document.createTexture().setMimeType('image/png').setImage(image));
  }
  const primitive = document
    .createPrimitive()
    .setAttribute('POSITION', position)
    .setIndices(indices)
    .setMaterial(material);
  document.createScene().addChild(document.createNode('part').setMesh(document.createMesh().addPrimitive(primitive)));
  const [placed] = piecesOf(new Uint8Array(await new NodeIO().writeBinary(document)));
  return placed!.piece;
};

const root = { name: 'scene', scale: 0.001 };

describe('assembleGlb', () => {
  it('should store a piece once for all the nodes that show it, each where it lies', async () => {
    const [piece, other] = [await trianglePiece(1), await trianglePiece(2)];
    const glb = assembleGlb({
      root,
      nodes: [
        { identity: 'a', name: 'A', translation: [1, 2, 3], pieces: [{ key: 'shape/1', piece }] },
        { identity: 'b', name: 'B', translation: [4, 5, 6], pieces: [{ key: 'shape/1', piece }] },
        { identity: 'c', name: 'C', pieces: [{ key: 'shape/2', piece: other }] },
      ],
    });
    const document = await new NodeIO().readBinary(glb);
    const nodes = new Map(
      document
        .getRoot()
        .listNodes()
        .map((node) => [node.getName(), node]),
    );
    expect(nodes.get('A')!.getMesh()).toBe(nodes.get('B')!.getMesh());
    expect(nodes.get('B')!.getTranslation()).toEqual([4, 5, 6]);
    expect(nodes.get('scene')!.listChildren()).toHaveLength(3);
    expect(document.getRoot().listMeshes()).toHaveLength(2);
    // One material for equal ones, whichever piece brought them.
    expect(document.getRoot().listMaterials()).toHaveLength(1);
    const [primitive] = nodes.get('C')!.getMesh()!.listPrimitives();
    expect([...primitive!.getAttribute('POSITION')!.getArray()!]).toEqual([0, 0, 0, 2, 0, 0, 0, 1, 0]);
    expect([...primitive!.getIndices()!.getArray()!]).toEqual([0, 1, 2]);
  });

  it("should carry a piece's textures beside other pieces' materials", async () => {
    const [plain, textured] = [await trianglePiece(1), await trianglePiece(1, true)];
    const glb = assembleGlb({
      root,
      nodes: [
        { identity: 'a', name: 'A', pieces: [{ key: 'shape/1', piece: plain }] },
        { identity: 'b', name: 'B', pieces: [{ key: 'shape/2', piece: textured }] },
      ],
    });
    const document = await new NodeIO().readBinary(glb);
    const [first, second] = document.getRoot().listMaterials();
    expect(first!.getBaseColorTexture()).toBeNull();
    expect([...second!.getBaseColorTexture()!.getImage()!]).toEqual([1, 2, 3, 4, 5]);
  });

  it('should say which geometry a primitive holds and what a node is, in the same bytes every time', async () => {
    const piece = await trianglePiece(1);
    const scene = {
      root,
      nodes: [{ identity: 'a', name: 'A', extras: { note: 'kept' }, pieces: [{ key: 'shape/1', piece }] }],
    };
    const glb = assembleGlb(scene);
    const document = await new NodeIO().readBinary(glb);
    const node = document.getRoot().listNodes()[0]!;
    expect(node.getExtras()).toEqual({ note: 'kept', tau: { id: 'a' } });
    expect(node.getMesh()!.listPrimitives()[0]!.getExtras()).toEqual({ tau: { digest: 'shape/1/0' } });
    expect(assembleGlb(scene)).toEqual(glb);
  });
});
