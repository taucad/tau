import { Box3, InstancedBufferGeometry, Mesh } from 'three';
import { getModelOwnMaterials, setModelOwnMaterials } from '#graphics/three/materials/model-own-materials.js';
import {
  brepInstanceBounds,
  brepInstanceOffsetKey,
  brepInstanceRunsOf,
} from '#graphics/three/materials/brep-table-instance-runs.js';
import type { BrepInstanceRun, BrepInstanceRuns } from '#graphics/three/materials/brep-table-instance-runs.js';
import type { BrepTablePresenter } from '#graphics/three/materials/brep-table-presenter.node.js';

/**
 * Meshes that draw some instances of a presenter's table, for the passes that emphasise a component.
 *
 * @public
 */
export type BrepTableComponentMeshes = Readonly<{
  /**
   * The meshes of one instance: none for an instance that draws nothing. The same meshes answer until the presenter shows
   * another pack, so an unchanged emphasis is an equal set.
   */
  of: (instance: number) => readonly Mesh[];
  /**
   * {@link BrepTableComponentMeshes.of}, for a pass that makes its materials when it first draws: with a mesh of no
   * instance for a set that the table has and this instance does not. What it compiles for one instance does for all (I2).
   */
  withEachSet: (instance: number) => readonly Mesh[];
  /**
   * Meshes with no instance, one of each set. A pass that draws them compiles what any component of any table needs, and
   * draws nothing.
   */
  empty: readonly Mesh[];
  /** Follow a parameter step: the bounds of the meshes handed out. */
  follow: () => void;
}>;

/**
 * Creates the component meshes of a presenter. They are never in the scene: they share the presenter's geometry, own
 * materials and world matrix, and differ in which run of its instances they draw, so emphasising a component uploads one
 * uniform and compiles nothing (I2).
 *
 * @param presenter - The presenter, whose pack must not change while these are in use.
 * @returns The component meshes.
 * @public
 */
export const createBrepTableComponentMeshes = (presenter: BrepTablePresenter): BrepTableComponentMeshes => {
  const pack = presenter.pack();
  let runs: ReadonlyMap<number, BrepInstanceRuns> | undefined;
  const made = new Map<number, readonly Mesh[]>();

  // The geometries are never disposed: Three would free the presenter's own attribute buffers with them.
  const meshOf = (source: Mesh, { first, count }: BrepInstanceRun, bounds: Box3): Mesh => {
    const geometry = new InstancedBufferGeometry();
    geometry.index = source.geometry.index;
    geometry.setAttribute('position', source.geometry.getAttribute('position'));
    geometry.instanceCount = count;
    geometry.userData[brepInstanceOffsetKey] = first;
    geometry.boundingBox = bounds;
    const mesh = new Mesh(geometry, source.material);
    mesh.name = `${source.name}Component`;
    mesh.matrixAutoUpdate = false;
    mesh.matrixWorldAutoUpdate = false;
    // The presenter's own matrix object: the overlay copies it each frame, after the scene updated it.
    mesh.matrixWorld = source.matrixWorld;
    setModelOwnMaterials(mesh, getModelOwnMaterials(source));
    return mesh;
  };

  const nothing: BrepInstanceRun = { first: 0, count: 0 };
  const hasGrids = pack.counts.gridLevels.some((count) => count > 0);
  const paired = new Map<number, readonly Mesh[]>();
  const of = (instance: number): readonly Mesh[] => {
    const known = made.get(instance);
    if (known !== undefined) {
      return known;
    }
    runs ??= brepInstanceRunsOf(pack);
    const run = runs.get(instance);
    if (run === undefined) {
      return [];
    }
    const bounds = brepInstanceBounds(pack, instance);
    const meshes = [
      ...(run.analytic.count > 0 ? [meshOf(presenter.mesh, run.analytic, bounds)] : []),
      ...run.grids.map(({ level, ...grids }) => meshOf(presenter.freeformMeshes[level]!, grids, bounds)),
    ];
    made.set(instance, meshes);
    return meshes;
  };
  return {
    of,
    withEachSet: (instance) => {
      const known = paired.get(instance);
      if (known !== undefined) {
        return known;
      }
      const meshes = of(instance);
      const [first] = meshes;
      if (first === undefined) {
        return meshes;
      }
      const run = runs!.get(instance)!;
      // The bounds are the instance's own object, which `follow` moves.
      const bounds = first.geometry.boundingBox!;
      const pair = [
        ...meshes,
        ...(run.analytic.count === 0 && pack.counts.analyticDraws > 0 ? [meshOf(presenter.mesh, nothing, bounds)] : []),
        ...(run.grids.length === 0 && hasGrids ? [meshOf(presenter.freeformMeshes[0]!, nothing, bounds)] : []),
      ];
      paired.set(instance, pair);
      return pair;
    },
    empty: [presenter.mesh, presenter.freeformMeshes[0]!].map((source) =>
      meshOf(source, nothing, new Box3().setFromArray([0, 0, 0, 1, 1, 1])),
    ),
    follow: () => {
      for (const [instance, meshes] of made) {
        const bounds = brepInstanceBounds(pack, instance);
        for (const { geometry } of meshes) {
          geometry.boundingBox!.copy(bounds);
        }
      }
    },
  };
};
