// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { Texture } from 'three';
import type { InstancedBufferGeometry, Material, Mesh } from 'three';
import { StorageBufferAttribute } from 'three/webgpu';
import { describe, expect, it, vi } from 'vitest';
import { brepLayerKey } from '#graphics/three/materials/brep-table-blend.js';
import type { BrepTableBlendLayer } from '#graphics/three/materials/brep-table-blend.js';
import { brepInstanceOffsetKey } from '#graphics/three/materials/brep-table-instance-runs.js';
import { loadBrepTable } from '#graphics/three/materials/brep-table-pack.js';
import type { BrepTablePack } from '#graphics/three/materials/brep-table-pack.js';
import { createBrepTablePresenter } from '#graphics/three/materials/brep-table-presenter.node.js';
import type { BrepTablePresenter } from '#graphics/three/materials/brep-table-presenter.node.js';

// The texture's file is loaded through an image element.
vi.mock('#graphics/three/materials/matcap-material.js', () => ({ matcapMaterial: () => new Texture() }));

const bench = fileURLToPath(new URL('../../../bench/brep-gh/fixtures/', import.meta.url));
const tables = fileURLToPath(new URL('../../../../../core/brep-table/src/fixtures/tables/', import.meta.url));

/** A committed table, with an opacity written into its first material when one is given. */
const loaded = (path: string, opacity?: number): BrepTablePack => {
  const load = loadBrepTable(new Uint8Array(gunzipSync(readFileSync(path))));
  if (!load.ok) {
    throw new Error(load.refusal.detail);
  }
  if (opacity !== undefined) {
    load.pack.table.floats(-1, 'materials')[3] = opacity;
  }
  return load.pack;
};

type Drawn = BrepTableBlendLayer & Readonly<{ first: number; count: number; material: string }>;

/** The blended meshes in the order Three draws those of one depth, without the ones that only compile a set. */
const meshesOf = ({ mesh }: BrepTablePresenter): Mesh[] =>
  mesh.children.filter((child): child is Mesh => child.name.endsWith('Blended')).toSorted((a, b) => a.id - b.id);
const drawnBy = (presenter: BrepTablePresenter): Drawn[] =>
  meshesOf(presenter)
    .map(({ geometry, material }) => ({
      ...(geometry.userData[brepLayerKey] as BrepTableBlendLayer),
      first: geometry.userData[brepInstanceOffsetKey] as number,
      count: (geometry as InstancedBufferGeometry).instanceCount,
      material: (material as Material).name,
    }))
    .filter(({ count }) => count > 0);

describe('the faces light passes through', () => {
  it('should add no mesh to a table without one, and take the meshes away when the last fades back', () => {
    const presenter = createBrepTablePresenter(loaded(`${bench}six-axis-arm.table.bin.gz`));
    expect(meshesOf(presenter)).toEqual([]);

    presenter.setOpacities(new Map([[1, 0.5]]));
    expect(drawnBy(presenter).length).toBeGreaterThan(0);
    presenter.setOpacities(new Map([[1, 1]]));
    expect(meshesOf(presenter)).toEqual([]);
    presenter.dispose();
  });

  it('should draw an open part’s back and then its front, over its own faces alone', () => {
    const pack = loaded(`${bench}six-axis-arm.table.bin.gz`);
    const presenter = createBrepTablePresenter(pack);
    presenter.setOpacities(new Map([[1, 0.5]]));

    const faces = pack.table.header.parts.map(({ counts }) => counts.faces);
    const run = { first: faces[0], count: faces[1], layer: 0, material: 'TauBrepTablePresenterBlended' };
    expect(drawnBy(presenter)).toEqual([
      { ...run, side: 1 },
      { ...run, side: 0 },
    ]);
    presenter.dispose();
  });

  it('should show a closed opaque part from its front alone when it is faded, and from both sides under the matcap', () => {
    const presenter = createBrepTablePresenter(loaded(`${tables}hollow-box.tft1.gz`));
    presenter.setOpacities(new Map([[0, 0.5]]));
    expect(drawnBy(presenter).map(({ side }) => side)).toEqual([0]);

    presenter.setMatcap(1);
    expect(drawnBy(presenter).map(({ side }) => side)).toEqual([1, 0]);
    presenter.dispose();
  });

  it('should draw both sides of a material that lets light through, and the farther layer of a torus before the nearer', () => {
    const presenter = createBrepTablePresenter(loaded(`${tables}drinking-glass.tft1.gz`, 0.25));

    expect(drawnBy(presenter).map(({ side, layer }) => [side, layer])).toEqual([
      [1, 1],
      [1, 0],
      [0, 1],
      [0, 0],
    ]);
    // The host's opacity takes the place of the material's: 1 leaves its own.
    presenter.setOpacities(new Map([[0, 1]]));
    expect(drawnBy(presenter)).toHaveLength(4);
    presenter.setHiddenInstances(new Set([0]));
    expect(drawnBy(presenter)).toEqual([]);
    presenter.dispose();
  });

  it('should let go of what its meshes draw from when the presenter is disposed', () => {
    const presenter = createBrepTablePresenter(loaded(`${bench}six-axis-arm.table.bin.gz`));
    presenter.setOpacities(new Map([[1, 0.5]]));
    const geometries = meshesOf(presenter).map(({ geometry }) => geometry);
    // One taken away before then, too.
    presenter.setOpacities(new Map());
    const disposed = vi.fn<() => void>();
    for (const geometry of geometries) {
      geometry.addEventListener('dispose', disposed);
    }
    presenter.setOpacities(new Map([[1, 0.4]]));
    expect(disposed).not.toHaveBeenCalled();
    presenter.dispose();
    expect(disposed).toHaveBeenCalledTimes(geometries.length);
  });

  it('should write each opacity as one word of its instance, in the buffer and not in the pack', () => {
    const arm = loaded(`${bench}six-axis-arm.table.bin.gz`);
    const host = new StorageBufferAttribute(Uint32Array.from(arm.host), 1);
    const writes: number[] = [];
    const presenter = createBrepTablePresenter(arm, {
      words: new StorageBufferAttribute(Uint32Array.from(arm.words), 1),
      host,
      failure: Promise.resolve(undefined),
      write: (_attribute, start, values) => {
        writes.push(start - arm.host[8]!, values.length);
        return true;
      },
      dispose: () => undefined,
    });
    const transparencies = (words: Uint32Array): number[] => [
      ...new Float32Array(Uint32Array.from(words.subarray(arm.host[8], arm.host[8]! + 5)).buffer),
    ];

    presenter.setOpacities(
      new Map([
        [1, 0.25],
        [2, 0],
        [3, 1],
      ]),
    );
    expect(transparencies(host.array as Uint32Array)).toEqual([0, 0.75, 1, 0, 0]);
    expect(writes).toEqual([1, 1, 2, 1]);
    // A cached pack is shown again as it was loaded.
    expect(transparencies(presenter.pack().host)).toEqual([0, 0, 0, 0, 0]);

    presenter.replace(loaded(`${bench}six-axis-arm.table.bin.gz`));
    expect(meshesOf(presenter)).toEqual([]);
    presenter.dispose();
  });

  it('should sort a faded part by where a parameter step moved it', () => {
    const pack = loaded(`${tables}hollow-box.tft1.gz`);
    const presenter = createBrepTablePresenter(pack);
    presenter.setOpacities(new Map([[0, 0.5]]));
    const centre = (): number => meshesOf(presenter)[0]!.geometry.boundingSphere!.center.x;
    const before = centre();

    const x = pack.host[3]! + 9;
    const moved = new Float32Array([new Float32Array(pack.host.buffer, pack.host.byteOffset)[x]! + 40]);
    presenter.writeHost(x, new Uint32Array(moved.buffer));
    presenter.setBounds([...pack.table.header.bounds]);
    expect(centre()).toBeCloseTo(before + 40, 4);
    presenter.dispose();
  });
});
