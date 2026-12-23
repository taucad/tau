// @vitest-environment node
/*
 * The edge lines of the table view (W42) on the CPU: where the polylines are, that they follow the trims of a parameter
 * step, and which one is under the pointer. What they look like is in brep-table-interaction.browser.test.ts.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { OrthographicCamera, PerspectiveCamera, Vector2, Vector3 } from 'three';
import type { Camera, InterleavedBufferAttribute } from 'three';
import type { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { describe, expect, it } from 'vitest';
import { planPreview } from '@taucad/scalar-core';
import { readParametricArtifact } from '@taucad/brep-table-core';
import type { FaceTable, TracedArtifact } from '@taucad/brep-table-core';
import { parseGltfBytes } from '#graphics/metadata/gltf-component-manifest.js';
import { createBrepTableEdgeFollower } from '#graphics/three/materials/brep-table-edge-anchors.js';
import { createBrepTableEdges } from '#graphics/three/materials/brep-table-edges.js';
import type { BrepTableEdges } from '#graphics/three/materials/brep-table-edges.js';
import { loadBrepTable } from '#graphics/three/materials/brep-table-pack.js';
import type { BrepTablePack } from '#graphics/three/materials/brep-table-pack.js';
import { createBrepTablePresenter } from '#graphics/three/materials/brep-table-presenter.node.js';
import { createBrepTablePreview, drawnBrepTable } from '#graphics/three/materials/brep-table-preview.js';
import type { BrepTablePreview } from '#graphics/three/materials/brep-table-preview.js';

const pathOf = (path: string): string => fileURLToPath(new URL(path, import.meta.url));
const bytesOf = (path: string): Uint8Array<ArrayBuffer> => new Uint8Array(gunzipSync(readFileSync(pathOf(path))));
const core = '../../../../../core/brep-table/src/fixtures/';

const packOf = (bytes: Uint8Array<ArrayBuffer>): BrepTablePack => {
  const load = loadBrepTable(bytes);
  if (!load.ok) {
    throw new Error(load.refusal.message);
  }
  return load.pack;
};

const tracedOf = (path: string): TracedArtifact => {
  const read = readParametricArtifact(bytesOf(path));
  if (!read.ok || read.value.capability !== 'traced') {
    throw new Error(`${path}: no traced artifact`);
  }
  return read.value;
};

const linesOf = (edges: BrepTableEdges): LineSegments2[] =>
  edges.group.children.filter(({ name }) => name === 'TauBrepTableEdge') as LineSegments2[];
const positionsOf = (line: LineSegments2): Float32Array =>
  (line.geometry.getAttribute('instanceStart') as InterleavedBufferAttribute).data.array as Float32Array;

/** The same table with the two faces of every edge exchanged, so a follower starts from the other one. */
const otherSide = (table: FaceTable, part: number): FaceTable => ({
  ...table,
  words: (index, section) => {
    const words = table.words(index, section);
    if (index !== part || section !== 'edges') {
      return words;
    }
    const swapped = new Uint32Array(words);
    for (let at = 0; at < swapped.length; at += 4) {
      swapped.set([words[at + 1]!, words[at]!], at);
    }
    return swapped;
  },
});

const edgesIn = (table: FaceTable, part: number): number[] =>
  Array.from({ length: table.words(part, 'edges').length / 4 }, (_, edge) => edge);

const farthestApart = (a: Float32Array, b: Float32Array): number => {
  let farthest = 0;
  for (let at = 0; at < a.length; at += 3) {
    farthest = Math.max(farthest, Math.hypot(a[at]! - b[at]!, a[at + 1]! - b[at + 1]!, a[at + 2]! - b[at + 2]!));
  }
  return farthest;
};

describe('createBrepTableEdgeFollower', () => {
  // An edge of one face, drawn across it (the seam of a face that needs none), has no trim: the arm has two.
  it.each([
    { model: 'gridfinity-box', seams: 0 },
    { model: 'drinking-glass', seams: 0 },
    { model: 'helical-gear', seams: 0 },
    { model: 'six-axis-arm', seams: 2 },
    { model: 'bottle', seams: 0 },
  ])('should find every point of every edge on a trim of a face beside it, $model', ({ model, seams }) => {
    const { table } = packOf(bytesOf(`../../../bench/brep-gh/fixtures/${model}.table.bin.gz`));
    let farthest = 0;
    let withoutTrim = 0;
    for (const part of table.header.parts.keys()) {
      const records = table.words(part, 'edges');
      const committed = table.floats(part, 'edgePoints');
      const found = createBrepTableEdgeFollower(table, part).pointsOf(table, edgesIn(table, part));
      for (const [edge, points] of found) {
        const first = records[edge * 4 + 2]! * 3;
        if (points === undefined) {
          withoutTrim += 1;
        } else {
          farthest = Math.max(farthest, farthestApart(points, committed.subarray(first, first + points.length)));
        }
      }
    }
    expect(withoutTrim).toBe(seams);
    expect(farthest).toBeLessThan(0.001);
  });
});

describe('the edge ids', () => {
  it.each(['gridfinity-box', 'drinking-glass', 'helical-gear', 'six-axis-arm'])(
    'should be those of the same edges in the glTF, %s',
    (model) => {
      const { table } = packOf(bytesOf(`../../../bench/brep-gh/fixtures/${model}.table.bin.gz`));
      const { json, bin } = parseGltfBytes(bytesOf(`../../../bench/brep-gh/fixtures/${model}.glb.gz`));
      let compared = 0;
      for (const [part, mesh] of json.meshes!.entries()) {
        const { attributes, indices, extras } = mesh.primitives!.find(({ mode }) => mode === 1)!;
        expect(indices).toBeUndefined();
        const accessor = json.accessors![attributes!['POSITION']!]!;
        const at = (json.bufferViews![accessor.bufferView!]!.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
        const points = new Float32Array(bin.slice(at, at + accessor.count * 12).buffer);
        const records = table.words(part, 'edges');
        const lines = table.floats(part, 'edgePoints');
        const groups = extras!['edgeGroups'] as unknown as ReadonlyArray<
          Readonly<{ edgeId: number; start: number; count: number }>
        >;
        expect(groups.map(({ edgeId }) => edgeId)).toEqual(edgesIn(table, part));
        for (const { edgeId, start, count } of groups) {
          // The writer counts vertices here; the ends of the line are what both have.
          const ends = [start, start + count - 1].map((vertex) => {
            const [x, y, z] = points.subarray(vertex * 3, vertex * 3 + 3);
            return new Vector3(x! * 1000, -z! * 1000, y! * 1000);
          });
          const [first, length] = records.subarray(edgeId * 4 + 2, edgeId * 4 + 4);
          for (const [index, end] of ends.entries()) {
            const point = new Vector3().fromArray(lines, (first! + index * (length! - 1)) * 3);
            expect(point.distanceTo(end), `part ${part} edge ${edgeId}`).toBeLessThan(0.01);
          }
          compared += 1;
        }
      }
      expect(compared).toBeGreaterThan(3);
    },
  );
});

describe('createBrepTableEdges', () => {
  // The example artifacts carry no edges; the tables of the same builds do.
  const parametric = [
    {
      model: 'hollow-box',
      path: 'brep-table-fixtures/hollow-box.tpa0.gz',
      table: `${core}tables/hollow-box.tft1.gz`,
    },
    {
      model: 'drinking-glass',
      path: 'brep-table-fixtures/drinking-glass.tpa0.gz',
      table: `${core}tables/drinking-glass.tft1.gz`,
    },
  ] as const;

  const stageOf = ({ path, table, model }: (typeof parametric)[number]) => {
    const artifact = tracedOf(path);
    const pack = packOf(bytesOf(table));
    const presenter = createBrepTablePresenter(pack);
    const edges = createBrepTableEdges(pack, 0);
    const preview: BrepTablePreview = createBrepTablePreview(presenter, artifact.outputs, edges.follow);
    const manifest = JSON.parse(readFileSync(pathOf('brep-table-fixtures/manifest.json'), 'utf8')) as Record<
      string,
      ReadonlyArray<Readonly<{ values: Readonly<Record<string, number>> }>>
    >;
    const step = manifest[model]!.at(-1)!.values;
    const plan = planPreview(
      artifact,
      Object.fromEntries(Object.entries(step).map(([name, value]) => [`/${name}`, value])),
    );
    if (plan.lane !== 'program') {
      throw new Error(`${model}: the kernel lane`);
    }
    return { pack, edges, preview, plan };
  };

  it.each(parametric)('should move the edges with the trims of both their faces in a step, and back, $model', (row) => {
    const { pack, edges, preview, plan } = stageOf(row);
    const [line] = linesOf(edges);
    const committed = new Float32Array(positionsOf(line!));
    const { matrix } = line!;
    expect(preview.draw(plan)).toBe('drawn');
    expect(edges.lostEdges()).toBe(0);
    expect(positionsOf(line!)).not.toEqual(committed);
    expect(line!.matrix).toBe(matrix);

    // The other face of each edge, asked at the words on screen, puts it in the same place: the model stays closed.
    const other = createBrepTableEdgeFollower(otherSide(pack.table, 0), 0);
    let first = 0;
    for (const [edge, points] of other.pointsOf(drawnBrepTable(pack), edgesIn(pack.table, 0))) {
      expect(points, `edge ${edge}`).toBeDefined();
      const drawn = new Float32Array(points!.length);
      const segments = points!.length / 3 - 1;
      for (let segment = 0; segment < segments; segment++) {
        drawn.set(positionsOf(line!).subarray((first + segment) * 6, (first + segment + 1) * 6), segment * 3);
      }
      first += segments;
      expect(farthestApart(drawn, points!), `edge ${edge}`).toBeLessThan(0.02);
    }

    preview.clear();
    expect(positionsOf(line!)).toEqual(committed);
    edges.dispose();
  });

  it('should draw one line an instance over one buffer a part, and none for a hidden or an operand instance', () => {
    const pack = packOf(bytesOf('../../../bench/brep-gh/fixtures/six-axis-arm.table.bin.gz'));
    const edges = createBrepTableEdges(pack, 0);
    const lines = linesOf(edges);
    expect(lines).toHaveLength(pack.counts.drawnInstances);
    const parts = new Set(pack.table.header.instances.map(({ part }) => part));
    expect(new Set(lines.map(({ geometry }) => geometry)).size).toBe(parts.size);
    expect(new Set(lines.map(({ material }) => material)).size).toBe(1);

    const cube = packOf(bytesOf(`${core}corpus/positive/posed-instance.tft1.gz`));
    edges.show(cube);
    const [posed] = linesOf(edges);
    const transform = cube.table.floats(-1, 'instances').subarray(4, 16);
    expect(posed!.matrix.elements.filter((_, index) => index % 4 !== 3)).toEqual([...transform]);
    edges.dispose();
  });

  it('should give a line its component emphasis and take its place back', () => {
    const pack = packOf(bytesOf(`${core}corpus/positive/cube.tft1.gz`));
    const edges = createBrepTableEdges(pack, 0x12_34_56);
    const [line] = linesOf(edges);
    const base = line!.material;
    edges.present(() => ({ visible: true, emphasis: 'hover' }));
    const hover = line!.material;
    edges.present(() => ({ visible: true, emphasis: 'selected' }));
    expect(new Set([base, hover, line!.material]).size).toBe(3);
    edges.setColor(0x65_43_21);
    edges.present(() => ({ visible: false, emphasis: 'none' }));
    expect(line!.material).toBe(base);
    expect(line!.material.color.getHex()).toBe(0x65_43_21);
    expect(line!.visible).toBe(false);
    edges.dispose();
  });

  describe('pick', () => {
    const cubePack = packOf(bytesOf(`${core}corpus/positive/cube.tft1.gz`));
    const [x0, y0, z0, x1, y1, z1] = cubePack.table.header.bounds;
    const centre = new Vector3((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    const size = x1 - x0;

    const cameras: ReadonlyArray<readonly [string, () => Camera]> = [
      ['perspective', () => new PerspectiveCamera(40, 1, size / 10, size * 20)],
      ['orthographic', () => new OrthographicCamera(-size, size, size, -size, size / 10, size * 20)],
    ];

    it.each(cameras)(
      'should answer the nearest edge in 3 pixels and none that is behind the face, %s',
      (_name, make) => {
        const edges = createBrepTableEdges(cubePack, 0);
        // The top face from above, its far side straight behind it.
        const camera = make();
        camera.up.set(0, 1, 0);
        camera.position.set(centre.x, centre.y, z1 + size * 4);
        camera.lookAt(centre);
        camera.updateMatrixWorld();
        edges.group.updateMatrixWorld(true);
        const canvas = { width: 800, height: 800 };
        const records = cubePack.table.words(0, 'edges');
        const boxes = cubePack.table.floats(0, 'faceBoxes');
        const topFace = [0, 1, 2, 3, 4, 5].find((face) => boxes[face * 6 + 2] === z1)!;
        const askAt = (point: Vector3): ReturnType<BrepTableEdges['pick']> => {
          const { x, y } = point.clone().project(camera);
          return edges.pick({
            camera,
            pointer: new Vector2(x, y),
            ...canvas,
            surface: { point, instance: 0, face: topFace },
          });
        };
        const pixel = new Vector3(x1, centre.y, z1).project(camera).x * (canvas.width / 2);
        const perPixel = (x1 - centre.x) / pixel;

        const hit = askAt(new Vector3(x1 - perPixel * 2, centre.y + size / 5, z1));
        expect(hit?.distance).toBeCloseTo(2, 1);
        expect([...records.subarray(hit!.edge * 4, hit!.edge * 4 + 2)]).toContain(topFace);
        expect(askAt(new Vector3(x1 - perPixel * 4, centre.y + size / 5, z1))).toBeUndefined();
        expect(askAt(centre.clone().setZ(z1))).toBeUndefined();

        // The far edge of the bottom face, seen through the top one in perspective: hidden.
        const behind = new Vector3(x1, centre.y, z0).project(camera);
        const ray = new Vector3(behind.x, behind.y, 0).unproject(camera).sub(camera.position);
        const through = camera.position.clone().addScaledVector(ray, (camera.position.z - z1) / -ray.z);
        if (camera instanceof PerspectiveCamera) {
          expect(askAt(through)).toBeUndefined();
        }

        // The near plane cuts the top face's edges away as it cuts their picture.
        const besideEdge = new Vector3(x1 - perPixel * 2, centre.y + size / 5, z1);
        const cameraWithPlanes = camera as PerspectiveCamera | OrthographicCamera;
        cameraWithPlanes.near = size * 4.5;
        cameraWithPlanes.updateProjectionMatrix();
        expect(askAt(besideEdge)?.edge).not.toBe(hit!.edge);
        cameraWithPlanes.near = size / 10;
        cameraWithPlanes.updateProjectionMatrix();
        expect(askAt(besideEdge)?.edge).toBe(hit!.edge);

        edges.present(() => ({ visible: false, emphasis: 'none' }));
        expect(askAt(new Vector3(x1 - perPixel * 2, centre.y, z1))).toBeUndefined();
        edges.dispose();
      },
    );
  });
});
