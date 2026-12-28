/* oxlint-disable no-bitwise -- Material flags are bit fields. */
/**
 * The meshes that draw the faces light passes through (BRep WGSL blueprint, work package W42): the table view's
 * counterpart of a glTF part whose material blends.
 *
 * Blending is over what is drawn already, so it needs an order that one draw of the whole table does not have. Each
 * such instance therefore has meshes of its own, over its run of the presenter's instances: its back, then its front, as
 * Three draws a two-sided glTF material that blends. Three sorts the instances by the centre of their bounds, as it
 * sorts the glTF's meshes, and meshes at one depth by age, so the meshes are kept in the order of the instances.
 *
 * A ray meets one side of a plane, a cylinder, a cone or a sphere once, and one side of a torus twice: an instance with a
 * torus has a mesh more a side, which draws the farther layer. The grids of Bézier sets are rasterised, layers and all.
 */
import { InstancedBufferGeometry, Mesh, Sphere } from 'three';
import type { Box3, Material } from 'three';
import { faceKind, none } from '@taucad/brep-table-core';
import type { FaceTable } from '@taucad/brep-table-core';
import {
  brepInstanceBounds,
  brepInstanceOffsetKey,
  brepInstanceRunsOf,
} from '#graphics/three/materials/brep-table-instance-runs.js';
import type { BrepInstanceRun, BrepInstanceRuns } from '#graphics/three/materials/brep-table-instance-runs.js';
import type { BrepTablePack } from '#graphics/three/materials/brep-table-pack.js';

/** The `userData` key of the {@link BrepTableBlendLayer} a geometry's instances show, beside `brepInstanceOffsetKey`. */
export const brepLayerKey = 'tauBrepLayer';

/** Which hits of its faces a mesh draws: those on their front (side 0) or back (side 1), and how many are nearer. */
export type BrepTableBlendLayer = Readonly<{ side: 0 | 1; layer: 0 | 1 }>;

/** The bit of a material's flags that says its author chose it (face-table-v1.md § 7.2). */
const authoredMaterial = 1;

/** Words of a face, an instance and a material record (face-table-v1.md §§ 5.1, 7.1, 7.2). */
const recordWords = { face: 16, instance: 16, material: 8 } as const;

/** What an instance's own faces need, before the host gives it an opacity. */
type InstanceTraits = Readonly<{
  /** Whether a material of its own lets light through. */
  isTransparent: boolean;
  isClosed: boolean;
  hasTorus: boolean;
}>;

const traitsOf = (table: FaceTable): ((instance: number) => InstanceTraits) => {
  const [materials, opacities] = [table.words(-1, 'materials'), table.floats(-1, 'materials')];
  const instances = table.words(-1, 'instances');
  const isTransparent = (material: number): boolean => {
    const at = material * recordWords.material;
    return at < materials.length && (materials[at + 6]! & authoredMaterial) !== 0 && opacities[at + 3]! < 1;
  };
  const parts = table.header.parts.map(({ closed }, part) => {
    const faces = table.words(part, 'faces');
    let [hasTorus, isAnyTransparent] = [false, false];
    for (let at = 0; at < faces.length; at += recordWords.face) {
      hasTorus ||= faces[at] === faceKind.torus;
      isAnyTransparent ||= isTransparent(faces[at + 6]!);
    }
    return { isClosed: closed, hasTorus, isTransparent: isAnyTransparent };
  });
  return (instance) => {
    const at = instance * recordWords.instance;
    const part = parts[instances[at]!]!;
    const material = instances[at + 2]!;
    return material === none ? part : { ...part, isTransparent: isTransparent(material) };
  };
};

/** What one mesh draws. */
type BlendDraw = BrepTableBlendLayer & Readonly<{ source: Mesh; instance: number; run: BrepInstanceRun }>;

/** A mesh, and its geometry over each set it has drawn from: they share the sets' attributes. */
type BlendSlot = Readonly<{ mesh: Mesh; geometries: Map<Mesh, InstancedBufferGeometry> }>;

/** What the meshes draw. */
export type BrepTableBlendState = Readonly<{
  pack: BrepTablePack;
  /** The opacity the host gives instances, each below 1. */
  opacities: ReadonlyMap<number, number>;
  hidden: ReadonlySet<number>;
  /** Whether every instance shows its back too, as every glTF part does in the matcap view. */
  isTwoSided: boolean;
}>;

/** The meshes of the faces light passes through. */
export type BrepTableBlend = Readonly<{
  /** Draw what a state asks for. */
  update: (state: BrepTableBlendState) => void;
  /** Follow a parameter step: the bounds the meshes are sorted by. */
  follow: () => void;
  /** Let go of the meshes' geometries, with the presenter's: that frees the attributes they share with it. */
  dispose: () => void;
}>;

/**
 * Creates the meshes of the faces light passes through, as children of the presenter's mesh. There are none, and no
 * material is asked for, until a face needs one.
 *
 * @param sets - The presenter's mesh of analytic proxies, and its meshes of evaluated grids.
 * @param materialOf - The blended material of a set's meshes now.
 * @returns The meshes' updates.
 */
export const createBrepTableBlend = (
  { analytic, grids }: Readonly<{ analytic: Mesh; grids: readonly Mesh[] }>,
  materialOf: (source: Mesh) => Material,
): BrepTableBlend => {
  const slots: BlendSlot[] = [];
  let drawn: readonly BlendDraw[] = [];
  let read:
    | Readonly<{
        pack: BrepTablePack;
        traits: (instance: number) => InstanceTraits;
        runs: ReadonlyArray<readonly [number, BrepInstanceRuns]>;
      }>
    | undefined;

  const drawsOf = ({ pack, opacities, hidden, isTwoSided }: BrepTableBlendState): readonly BlendDraw[] => {
    if (read?.pack !== pack) {
      read = {
        pack,
        traits: traitsOf(pack.table),
        runs: [...brepInstanceRunsOf(pack)].sort(([a], [b]) => a - b),
      };
    }
    const { traits, runs } = read;
    const draws = runs.flatMap(([instance, run]): readonly BlendDraw[] => {
      const { isTransparent, isClosed, hasTorus } = traits(instance);
      if (hidden.has(instance) || (!isTransparent && !opacities.has(instance))) {
        return [];
      }
      // A closed part that is opaque by itself is one-sided in the glTF, and stays so when it is faded.
      const sides = isTransparent || !isClosed || isTwoSided ? ([1, 0] as const) : ([0] as const);
      const layers = hasTorus ? ([1, 0] as const) : ([0] as const);
      return sides.flatMap((side): readonly BlendDraw[] => [
        ...(run.analytic.count > 0
          ? layers.map((layer) => ({ source: analytic, instance, run: run.analytic, side, layer }))
          : []),
        ...run.grids.map(
          ({ level, ...grid }): BlendDraw => ({ source: grids[level]!, instance, run: grid, side, layer: 0 }),
        ),
      ]);
    });
    if (draws.length === 0) {
      return draws;
    }
    // A pass compiles both sets with its first such face, with no instance of the one that has none (I2).
    const [{ instance }] = draws as [BlendDraw];
    return [
      ...draws,
      ...[analytic, grids[0]!]
        .filter((source) => draws.every((draw) => (draw.source === analytic) !== (source === analytic)))
        .map((source): BlendDraw => ({ source, instance, run: { first: 0, count: 0 }, side: 0, layer: 0 })),
    ];
  };

  const newSlot = (): BlendSlot => {
    const mesh = new Mesh();
    mesh.name = `${analytic.name}Blended`;
    mesh.raycast = () => undefined;
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    return { mesh, geometries: new Map() };
  };

  // Disposed with the presenter and not before: Three frees the presenter's own attribute buffers with them.
  const geometryOf = ({ geometries }: BlendSlot, source: Mesh): InstancedBufferGeometry => {
    let geometry = geometries.get(source);
    if (geometry === undefined) {
      geometry = new InstancedBufferGeometry();
      geometry.index = source.geometry.index;
      geometry.setAttribute('position', source.geometry.getAttribute('position'));
      geometries.set(source, geometry);
    }
    return geometry;
  };

  const place = (): void => {
    const boxes = new Map<number, Box3>();
    for (const [index, { source, instance }] of drawn.entries()) {
      const box = boxes.get(instance) ?? brepInstanceBounds(read!.pack, instance);
      boxes.set(instance, box);
      const geometry = geometryOf(slots[index]!, source);
      geometry.boundingBox = box;
      geometry.boundingSphere = box.getBoundingSphere(new Sphere());
    }
  };

  return {
    update(state) {
      drawn = drawsOf(state);
      for (const [index, { source, run, side, layer }] of drawn.entries()) {
        slots[index] ??= newSlot();
        const { mesh } = slots[index];
        const geometry = geometryOf(slots[index], source);
        geometry.instanceCount = run.count;
        geometry.userData[brepInstanceOffsetKey] = run.first;
        geometry.userData[brepLayerKey] = { side, layer } satisfies BrepTableBlendLayer;
        mesh.geometry = geometry;
        mesh.material = materialOf(source);
        if (mesh.parent === null) {
          analytic.add(mesh);
        }
      }
      place();
      for (const { mesh } of slots.slice(drawn.length)) {
        mesh.removeFromParent();
      }
    },
    follow: place,
    dispose() {
      for (const { mesh, geometries } of slots.splice(0)) {
        mesh.removeFromParent();
        for (const geometry of geometries.values()) {
          geometry.dispose();
        }
      }
      drawn = [];
    },
  };
};
