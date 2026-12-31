// @vitest-environment node
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import type { InstancedBufferGeometry, Mesh } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { createBrepTableComponentMeshes } from '#graphics/three/materials/brep-table-component-meshes.js';
import { loadBrepTable } from '#graphics/three/materials/brep-table-pack.js';
import { createBrepTablePresenter } from '#graphics/three/materials/brep-table-presenter.node.js';

vi.mock('#graphics/three/materials/matcap-material.js', () => ({ matcapMaterial: () => undefined }));

const instancesOf = (mesh: Mesh): number => (mesh.geometry as InstancedBufferGeometry).instanceCount;
const isGrids = (mesh: Mesh): boolean => mesh.name.includes('Grids') || mesh.name.includes('Freeform');

describe('createBrepTableComponentMeshes', () => {
  it('should add an empty mesh of the set an instance lacks, and only where the table has it', () => {
    const path = new URL('../../../bench/brep-gh/fixtures/v8-engine.table.bin.gz', import.meta.url);
    const load = loadBrepTable(new Uint8Array(gunzipSync(readFileSync(path))));
    if (!load.ok) {
      throw new Error(load.refusal.message);
    }
    const presenter = createBrepTablePresenter(load.pack);
    const meshes = createBrepTableComponentMeshes(presenter);
    const instances = [...load.pack.table.header.instances.keys()];
    const hasGrids = load.pack.counts.gridLevels.some((count) => count > 0);
    for (const instance of instances) {
      const [own, both] = [meshes.of(instance), meshes.withEachSet(instance)];
      expect(both.slice(0, own.length)).toEqual(own);
      expect(both.slice(own.length).every((mesh) => instancesOf(mesh) === 0)).toBe(true);
      expect(new Set(both.map((mesh) => isGrids(mesh))).size).toBe(own.length === 0 ? 0 : hasGrids ? 2 : 1);
      expect(meshes.withEachSet(instance)).toBe(both);
    }
    presenter.dispose();
  });
});
