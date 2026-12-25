import { Box3, InstancedBufferGeometry, Mesh, Vector3 } from 'three';
import { transformBox } from '@taucad/brep-table-core';
import { getModelOwnMaterials, setModelOwnMaterials } from '#graphics/three/materials/model-own-materials.js';
import type { BrepTablePack } from '#graphics/three/materials/brep-table-pack.js';
import { drawnBrepTable } from '#graphics/three/materials/brep-table-preview.js';
import { brepInstanceOffsetKey } from '#graphics/three/materials/brep-table-presenter.node.js';
import type { BrepTablePresenter } from '#graphics/three/materials/brep-table-presenter.node.js';
import {
  brepHostDrawWords,
  brepHostGridWords,
  brepHostTransformWords,
} from '#graphics/three/materials/brep-table-wgsl.js';

/** A run of a set's instances. */
type Run = Readonly<{ first: number; count: number }>;

/** What draws one instance of a table: its run of the analytic proxies, and of each grid level that holds any. */
type InstanceRuns = Readonly<{ analytic: Run; grids: ReadonlyArray<Readonly<{ level: number }> & Run> }>;

/**
 * Where each instance's draws and grids are in the host block. The packer writes the draws instance by instance, and each
 * grid level in the draws' order, so an instance is one run of each.
 *
 * @param pack - The packed table.
 * @returns The runs of each instance that draws anything.
 */
const instanceRunsOf = ({ host, counts }: BrepTablePack): ReadonlyMap<number, InstanceRuns> => {
  const drawsAt = host[2]!;
  const instanceOf = (draw: number): number => host[drawsAt + draw * brepHostDrawWords]!;
  const runs = (first: number, count: number, of: (index: number) => number): Map<number, Run> => {
    const found = new Map<number, Run>();
    for (let index = first; index < first + count; index++) {
      const instance = of(index);
      const run = found.get(instance);
      found.set(instance, { first: run?.first ?? index, count: (run?.count ?? 0) + 1 });
    }
    return found;
  };
  const analytic = runs(0, counts.analyticDraws, instanceOf);
  const grids = new Map<number, Array<Readonly<{ level: number }> & Run>>();
  let first = 0;
  for (const [level, count] of counts.gridLevels.entries()) {
    for (const [instance, run] of runs(first, count, (grid) =>
      instanceOf(host[host[6]! + grid * brepHostGridWords]!),
    )) {
      grids.set(instance, [...(grids.get(instance) ?? []), { level, ...run }]);
    }
    first += count;
  }
  return new Map(
    [...new Set([...analytic.keys(), ...grids.keys()])].map((instance) => [
      instance,
      { analytic: analytic.get(instance) ?? { first: 0, count: 0 }, grids: grids.get(instance) ?? [] },
    ]),
  );
};

/**
 * The box of an instance as it is on screen, in table millimetres: a parameter step moves its faces and its transform.
 *
 * @param pack - The pack on the presenter.
 * @param instance - The instance.
 * @returns The box.
 */
const instanceBounds = (pack: BrepTablePack, instance: number): Box3 => {
  const { table, host } = pack;
  const boxes = drawnBrepTable(pack).floats(table.header.instances[instance]!.part, 'faceBoxes');
  const box = new Box3();
  for (let at = 0; at < boxes.length; at += 6) {
    box.expandByPoint(new Vector3().fromArray(boxes, at)).expandByPoint(new Vector3().fromArray(boxes, at + 3));
  }
  const transform = [...new Float32Array(host.buffer, (host[3]! + instance * brepHostTransformWords) * 4, 12)];
  const [x0, y0, z0, x1, y1, z1] = transformBox(
    [...box.min.toArray(), ...box.max.toArray()] as Parameters<typeof transformBox>[0],
    transform as unknown as Parameters<typeof transformBox>[1],
  );
  return new Box3(new Vector3(x0, y0, z0), new Vector3(x1, y1, z1));
};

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
  let runs: ReadonlyMap<number, InstanceRuns> | undefined;
  const made = new Map<number, readonly Mesh[]>();

  // The geometries are never disposed: Three would free the presenter's own attribute buffers with them.
  const meshOf = (source: Mesh, { first, count }: Run, bounds: Box3): Mesh => {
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

  const nothing: Run = { first: 0, count: 0 };
  return {
    of: (instance) => {
      const known = made.get(instance);
      if (known !== undefined) {
        return known;
      }
      runs ??= instanceRunsOf(pack);
      const run = runs.get(instance);
      if (run === undefined) {
        return [];
      }
      const bounds = instanceBounds(pack, instance);
      const meshes = [
        ...(run.analytic.count > 0 ? [meshOf(presenter.mesh, run.analytic, bounds)] : []),
        ...run.grids.map(({ level, ...grids }) => meshOf(presenter.freeformMeshes[level]!, grids, bounds)),
      ];
      made.set(instance, meshes);
      return meshes;
    },
    empty: [presenter.mesh, presenter.freeformMeshes[0]!].map((source) =>
      meshOf(source, nothing, new Box3().setFromArray([0, 0, 0, 1, 1, 1])),
    ),
    follow: () => {
      for (const [instance, meshes] of made) {
        const bounds = instanceBounds(pack, instance);
        for (const { geometry } of meshes) {
          geometry.boundingBox!.copy(bounds);
        }
      }
    },
  };
};
