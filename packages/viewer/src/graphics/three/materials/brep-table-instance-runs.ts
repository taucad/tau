import { Box3, Color, Vector3 } from 'three';
import { transformBox } from '@taucad/brep-table-core';
import type { BrepTablePack } from '#graphics/three/materials/brep-table-pack.js';
import { drawnBrepTable } from '#graphics/three/materials/brep-table-preview.js';
import {
  brepHostDrawWords,
  brepHostGridWords,
  brepHostTransformWords,
} from '#graphics/three/materials/brep-table-wgsl.js';

/**
 * The `userData` key of the first draw (analytic proxies) or the first grid (evaluated grids) a geometry's instances show.
 * It is on the geometry, not the mesh: the pick and emphasis passes draw a proxy mesh of their own that shares only the
 * geometry.
 */
export const brepInstanceOffsetKey = 'tauBrepInstanceOffset';

/** A run of a set's instances. */
export type BrepInstanceRun = Readonly<{ first: number; count: number }>;

/** What draws one instance of a table: its run of the analytic proxies, and of each grid level that holds any. */
export type BrepInstanceRuns = Readonly<{
  analytic: BrepInstanceRun;
  grids: ReadonlyArray<Readonly<{ level: number }> & BrepInstanceRun>;
}>;

/**
 * Where each instance's draws and grids are in the host block. The packer writes the draws instance by instance, and each
 * grid level in the draws' order, so an instance is one run of each.
 *
 * @param pack - The packed table.
 * @returns The runs of each instance that draws anything.
 */
export const brepInstanceRunsOf = ({ host, counts }: BrepTablePack): ReadonlyMap<number, BrepInstanceRuns> => {
  const drawsAt = host[2]!;
  const instanceOf = (draw: number): number => host[drawsAt + draw * brepHostDrawWords]!;
  const runs = (first: number, count: number, of: (index: number) => number): Map<number, BrepInstanceRun> => {
    const found = new Map<number, BrepInstanceRun>();
    for (let index = first; index < first + count; index++) {
      const instance = of(index);
      const run = found.get(instance);
      found.set(instance, { first: run?.first ?? index, count: (run?.count ?? 0) + 1 });
    }
    return found;
  };
  const analytic = runs(0, counts.analyticDraws, instanceOf);
  const grids = new Map<number, Array<Readonly<{ level: number }> & BrepInstanceRun>>();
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
export const brepInstanceBounds = (pack: BrepTablePack, instance: number): Box3 => {
  const { table, host } = pack;
  const boxes = drawnBrepTable(pack).floats(table.header.instances[instance]!.part, 'faceBoxes');
  // Plain numbers: a preview step reads every face of every faded instance, and an object a corner would be collected.
  const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let at = 0; at < boxes.length; at += 6) {
    for (let axis = 0; axis < 3; axis++) {
      box[axis] = Math.min(box[axis]!, boxes[at + axis]!);
      box[axis + 3] = Math.max(box[axis + 3]!, boxes[at + axis + 3]!);
    }
  }
  const transform = [...new Float32Array(host.buffer, (host[3]! + instance * brepHostTransformWords) * 4, 12)];
  const [x0, y0, z0, x1, y1, z1] = transformBox(
    box as unknown as Parameters<typeof transformBox>[0],
    transform as unknown as Parameters<typeof transformBox>[1],
  );
  return new Box3(new Vector3(x0, y0, z0), new Vector3(x1, y1, z1));
};

/**
 * The colour of an instance: its own material, or its part's first face's, as the glTF view tints a part's cap by its first
 * material; Tau's grey when neither is authored.
 *
 * @param pack - The pack on the presenter.
 * @param instance - The instance.
 * @returns The colour, as an sRGB hex.
 */
export const brepInstanceTint = ({ table, words }: BrepTablePack, instance: number): number => {
  const none = 0xff_ff_ff_ff;
  const own = words[words[5]! + instance * 16 + 2]!;
  const material = own === none ? table.words(table.header.instances[instance]!.part, 'faces')[6]! : own;
  const at = words[6]! + material * 8;
  // oxlint-disable-next-line eslint/no-bitwise -- Flag bit 0 (face-table-v1.md § 7.2): authored.
  const isAuthored = material < words[4]! && (words[at + 6]! & 1) === 1;
  const color = isAuthored ? new Float32Array(words.buffer, words.byteOffset + at * 4, 3) : [0.7, 0.7, 0.7];
  return new Color().fromArray(color).getHex();
};
