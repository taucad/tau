// @vitest-environment node
import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { Object3D, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { createBrepInstanceHolds } from '#graphics/three/materials/brep-table-holds.js';
import { loadBrepTable } from '#graphics/three/materials/brep-table-pack.js';
import type { BrepTablePack } from '#graphics/three/materials/brep-table-pack.js';

const packOf = (path: string): BrepTablePack => {
  const load = loadBrepTable(new Uint8Array(gunzipSync(readFileSync(new URL(path, import.meta.url)))));
  if (!load.ok) {
    throw new Error(load.refusal.message);
  }
  return load.pack;
};

describe('createBrepInstanceHolds', () => {
  it('should hold what lies between the walls of a hollow box and not what lies in its hollow, where the box is drawn', () => {
    const pack = packOf('../../../bench/brep-gh/fixtures/hollow-box.table.bin.gz');
    const [x0, y0, z0, x1, y1, z1] = pack.table.header.bounds;
    const object = new Object3D();
    object.scale.setScalar(0.001);
    object.position.set(3, -2, 1);
    object.updateMatrixWorld(true);
    let revision = 0;
    const holds = createBrepInstanceHolds(pack, 0, { object, revision: () => revision });
    const at = (x: number, y: number, z: number): boolean =>
      holds(new Vector3(x, y, z).applyMatrix4(object.matrixWorld));
    const [x, y, z] = [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2];
    expect(at(x, y, z)).toBe(false);
    expect(at(x0 + 0.5, y, z)).toBe(true);
    expect(at(x0 - 0.5, y, z)).toBe(false);
    // The same point after the table moved.
    expect(at(x1 - 0.5, y, z)).toBe(true);
    const inWall = new Vector3(x1 - 0.5, y, z).applyMatrix4(object.matrixWorld);
    object.position.x += 0.02;
    object.updateMatrixWorld(true);
    revision += 1;
    expect(holds(inWall)).toBe(false);
  });
});
