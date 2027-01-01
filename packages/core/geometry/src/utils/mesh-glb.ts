/* eslint-disable @typescript-eslint/naming-convention -- glTF extension keys use standardized names. */
import { cadEdgeOverlayMaterialDefaults } from '@taucad/runtime/types';

import { createCreasedMesh } from '#utils/creased-mesh.js';
import { detectEdges } from '#utils/edge-detection.js';
import type { MaterialLook } from '#utils/engineering-materials.js';
import { writeGlb } from '#utils/glb-writer.js';
import type { GlbPrimitive } from '#utils/glb-writer.js';

/** Triangles with shared vertices, in millimetres with Z up. @public */
export type MillimetreMesh = Readonly<{
  /** Three numbers for each vertex. */
  positions: ArrayLike<number>;
  /** Three vertices for each triangle, against the clock seen from outside. */
  indices: ArrayLike<number>;
}>;

/** A piece of a mesh with a look of its own. @public */
export type MeshPiece = Readonly<{ mesh: MillimetreMesh; look?: Partial<MaterialLook> }>;

/** How {@link createMeshGlb} writes. @public */
export type MeshGlbOptions = Readonly<{
  /** What the mesh is called. */
  name: string;
  /** The angle from which an edge is sharp, and drawn. Defaults to 30. */
  creaseDegrees?: number;
  /** Whether to draw the sharp edges. */
  includeEdges: boolean;
}>;

/** The colour of a solid that nothing gives one, linear. */
const plain = [0.7, 0.7, 0.7] as const;

/**
 * Write meshes that a kernel made by itself as a GLB: smooth where they are smooth, sharp at their creases.
 *
 * @param pieces - The triangles, each piece with its look.
 * @param options - The name, the crease angle and whether to draw the edges.
 * @returns The GLB, Y up and in metres, as kernels give their views. Without a triangle it has no node.
 * @public
 */
export const createMeshGlb = (
  pieces: readonly MeshPiece[],
  { name, creaseDegrees = 30, includeEdges }: MeshGlbOptions,
): Uint8Array<ArrayBuffer> => {
  const primitives = pieces.flatMap(({ mesh, look }): GlbPrimitive[] => {
    const upright = new Float64Array(mesh.positions.length);
    for (let at = 0; at < upright.length; at += 3) {
      upright[at] = mesh.positions[at]! / 1000;
      upright[at + 1] = mesh.positions[at + 2]! / 1000;
      upright[at + 2] = -mesh.positions[at + 1]! / 1000;
    }
    const { positions, normals } = createCreasedMesh(upright, mesh.indices, creaseDegrees);
    if (positions.length === 0) {
      return [];
    }
    const [red, green, blue] = look?.color ?? plain;
    const opacity = look?.opacity ?? 1;
    const surface: GlbPrimitive = {
      mode: 4,
      positions,
      normals,
      material: {
        pbrMetallicRoughness: {
          baseColorFactor: [red, green, blue, opacity],
          metallicFactor: look?.metalness ?? 0,
          roughnessFactor: look?.roughness ?? 0.6,
        },
        doubleSided: true,
        ...(opacity < 1 ? { alphaMode: 'BLEND' } : {}),
      },
    };
    const lines = includeEdges ? detectEdges(positions, undefined, creaseDegrees).positions : new Float32Array(0);
    if (lines.length === 0) {
      return [surface];
    }
    const [edgeRed, edgeGreen, edgeBlue, edgeOpacity] = cadEdgeOverlayMaterialDefaults.baseColorFactor;
    return [
      surface,
      {
        mode: 1,
        positions: lines,
        material: {
          pbrMetallicRoughness: {
            baseColorFactor: [edgeRed, edgeGreen, edgeBlue, edgeOpacity],
            metallicFactor: 0,
          },
          doubleSided: true,
          extensions: { KHR_materials_unlit: {} },
        },
      },
    ];
  });
  return writeGlb({ nodes: primitives.length === 0 ? [] : [{ name, primitives }] });
};
