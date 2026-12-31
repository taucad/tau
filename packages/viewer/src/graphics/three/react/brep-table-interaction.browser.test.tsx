import '#test/browser.css';
/*
 * The table view against the mesh view (BRep WGSL blueprint, W42) in the production viewer: one build as its glTF and as
 * its table, one camera. The ids under a grid of pixels (A4), the edge lines (A5), and hover and selection through real
 * pointer events, which must reach the same state and compile nothing (A3). Then the measure tool on a table: its numbers
 * against the kernel's, with no kernel run, and none left when a preview or another table takes the screen.
 */
import { DoubleSide, Raycaster, Vector2, Vector3 } from 'three';
import type { BufferGeometry, InterleavedBufferAttribute, Matrix4, Mesh, OrthographicCamera } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { describe, expect, it, vi } from 'vitest';
import { commands } from 'vitest/browser';
import type { FaceTable } from '@taucad/brep-table-core';
import { createBrepTableComponents } from '#graphics/metadata/brep-table-component-manifest.js';
import type * as silhouetteModule from '#graphics/three/materials/model-emphasis-silhouette.node.js';
import { boxesModel } from '#graphics/three/materials/brep-table.test-utils.js';
import { matcapMaterial } from '#graphics/three/materials/matcap-material.js';
import { getBrepTablePick } from '#graphics/three/react/use-brep-table-interaction.js';
import type { MeasurementOperation } from '#constants/measurement.types.js';
import { sceneTag } from '#graphics/three/utils/scene-tags.js';
import { getModelComponentIdInHierarchy } from '#graphics/three/utils/model-component-owner.js';
import { setRaycasterFromCamera } from '#graphics/three/utils/raycaster-from-camera.js';
import { preview } from '#graphics/three/react/brep-table-view-mocks.test-utils.jsx';
import {
  canvasSize,
  sourceFile,
  unitId,
  isEvidenceKept,
  coreFixtures,
  readFixture,
  benchModel,
  tableOf,
  measureInKernel,
  requireState,
  drawFrame,
  settle,
  mountViewer,
  capture,
  saveCapture,
  pointerAt,
  pickRootOf,
  gridOf,
  viewerPick,
  idOf,
  linePixels,
  countDevice,
  comparePicks,
  cameras,
  hollowBoxStep,
  boxes,
  keepEvidence,
} from '#graphics/three/react/brep-table-view.test-utils.jsx';
import type { Build, ViewKind, MeshFace } from '#graphics/three/react/brep-table-view.test-utils.jsx';

vi.mock('#graphics/three/renderer.js', async (importOriginal) => {
  const { readableRenderer } = await import('#graphics/three/react/brep-table-view-mocks.test-utils.jsx');
  return readableRenderer(await importOriginal());
});
vi.mock('#graphics/three/three-context.jsx', async (importOriginal) => {
  const { probedThreeContext } = await import('#graphics/three/react/brep-table-view-mocks.test-utils.jsx');
  return probedThreeContext(await importOriginal());
});
vi.mock('#graphics/three/react/brep-table-mesh.jsx', async (importOriginal) => {
  const { previewedTableMesh } = await import('#graphics/three/react/brep-table-view-mocks.test-utils.jsx');
  return previewedTableMesh(await importOriginal());
});

const evidence = keepEvidence('results');

// The outline of the emphasised components, which A18 leaves out.
const outlines = new Set<{ visible: boolean }>();
vi.mock('#graphics/three/materials/model-emphasis-silhouette.node.js', async (importOriginal) => {
  const actual = await importOriginal<typeof silhouetteModule>();
  return {
    ...actual,
    createWebGpuSilhouetteMaterial: (...parameters: Parameters<typeof actual.createWebGpuSilhouetteMaterial>) => {
      const material = actual.createWebGpuSilhouetteMaterial(...parameters);
      outlines.add(material);
      return material;
    },
  };
});

const measuredFixtures = 'src/graphics/three/materials/fixtures/';

/** The mesh view's component and face along a pixel's ray, from the triangles on screen and their face groups. */
const createMeshReference = () => {
  const surfaces: Array<
    Readonly<{ bvh: MeshBVH; toLocal: Matrix4; componentId: string; faceOf: (triangle: number) => number }>
  > = [];
  requireState().scene.updateMatrixWorld(true);
  pickRootOf('mesh').traverse((object) => {
    const mesh = object as Mesh;
    const geometry = mesh.geometry as BufferGeometry | undefined;
    const groups = (mesh.userData['faceGroups'] ?? geometry?.userData['faceGroups']) as
      | ReadonlyArray<Readonly<{ faceId: number; start: number; count: number }>>
      | undefined;
    const componentId = getModelComponentIdInHierarchy(object);
    if (
      (object as Partial<Mesh>).isMesh !== true ||
      !mesh.visible ||
      geometry === undefined ||
      groups === undefined ||
      componentId === undefined
    ) {
      return;
    }
    const faces = new Int32Array(geometry.index!.count / 3);
    for (const { faceId, start, count } of groups) {
      faces.fill(faceId, start / 3, (start + count) / 3);
    }
    surfaces.push({
      bvh: new MeshBVH(geometry.clone(), { indirect: true }),
      toLocal: mesh.matrixWorld.clone().invert(),
      componentId,
      faceOf: (triangle) => faces[triangle]!,
    });
  });
  const raycaster = new Raycaster();
  return (x: number, y: number): MeshFace | undefined => {
    setRaycasterFromCamera(raycaster, pointerAt(x, y), requireState().camera);
    let nearest = Infinity;
    let found: MeshFace | undefined;
    for (const { bvh, toLocal, componentId, faceOf } of surfaces) {
      const hit = bvh.raycastFirst(raycaster.ray.clone().applyMatrix4(toLocal), DoubleSide);
      if (hit) {
        const point = hit.point.clone().applyMatrix4(toLocal.clone().invert());
        const distance = point.distanceTo(raycaster.ray.origin);
        if (distance < nearest) {
          nearest = distance;
          found = { componentId, faceId: faceOf(hit.faceIndex!) };
        }
      }
    }
    return found;
  };
};

/** How many of the marked pixels have a marked pixel of the other picture within 1 pixel. */
const covered = (
  lines: Uint8Array<ArrayBuffer>,
  others: Uint8Array<ArrayBuffer>,
): Readonly<{ pixels: number; share: number }> => {
  const columns = canvasSize.width;
  let [pixels, near] = [0, 0];
  for (const [index, isLine] of lines.entries()) {
    if (isLine === 0) {
      continue;
    }
    pixels += 1;
    const [x, y] = [index % columns, Math.floor(index / columns)];
    near += [-1, 0, 1].some((dy) =>
      [-1, 0, 1].some((dx) => x + dx >= 0 && x + dx < columns && others[(y + dy) * columns + x + dx] === 1),
    )
      ? 1
      : 0;
  }
  return { pixels, share: near / pixels };
};

/** A pointer event on the canvas, as the browser sends one. */
const point = (
  type: 'pointermove' | 'pointerdown' | 'pointerup' | 'click',
  [x, y]: readonly [number, number],
): void => {
  const canvas = requireState().gl.domElement;
  const { left, top } = canvas.getBoundingClientRect();
  const at = { clientX: left + x, clientY: top + y };
  const init = {
    ...at,
    bubbles: true,
    cancelable: true,
    button: 0,
    pointerId: 1,
    isPrimary: true,
    pointerType: 'mouse',
  };
  canvas.dispatchEvent(type === 'click' ? new MouseEvent(type, init) : new PointerEvent(type, init));
};

const frameSamples = 15;

/** The middle time of a few frames, until their work is done. Only its ratio to another of the same run means anything. */
const frameTime = async (): Promise<number> => {
  const times: number[] = [];
  await drawFrame();
  for (let index = 0; index < frameSamples; index++) {
    const start = performance.now();
    // oxlint-disable-next-line no-await-in-loop -- One frame after another.
    await drawFrame();
    times.push(performance.now() - start);
  }
  return times.sort((a, b) => a - b)[Math.floor(frameSamples / 2)]!;
};

/** Asks at the middle of every edge line as drawn, a pixel into a face beside it, which edge is there. */
const compareEdges = async (table: FaceTable): Promise<{ edges: number; wrong: readonly string[] }> => {
  const lines = requireState().scene.getObjectByName('TauBrepTableEdge') as Mesh;
  const positions = (lines.geometry.getAttribute('instanceStart') as InterleavedBufferAttribute).data.array;
  const records = table.words(0, 'edges');
  const wrong: string[] = [];
  let edges = 0;
  const onScreen = (at: number): Vector2 => {
    const end = new Vector3().fromArray(positions, at).applyMatrix4(lines.matrixWorld).project(requireState().camera);
    return new Vector2(((end.x + 1) * canvasSize.width) / 2, ((1 - end.y) * canvasSize.height) / 2);
  };
  const firsts = [0];
  for (let edge = 0; edge < records.length / 4; edge++) {
    firsts.push(firsts[edge]! + records[edge * 4 + 3]! - 1);
  }
  const eyeDepth = (at: number): number =>
    -new Vector3()
      .fromArray(positions, at)
      .applyMatrix4(lines.matrixWorld)
      .applyMatrix4(requireState().camera.matrixWorldInverse).z;
  /** How far an edge passes from a pixel, and how far from the eye it is there. */
  const passing = (edge: number, pixel: Vector2): Readonly<{ distance: number; depth: number }> => {
    let nearest = { distance: Infinity, depth: Infinity };
    for (let segment = firsts[edge]!; segment < firsts[edge + 1]!; segment++) {
      const [from, to] = [onScreen(segment * 6), onScreen(segment * 6 + 3)];
      const along = to.clone().sub(from);
      const t = along.lengthSq() === 0 ? 0 : pixel.clone().sub(from).dot(along) / along.lengthSq();
      const share = Math.min(Math.max(t, 0), 1);
      const distance = from.addScaledVector(along, share).distanceTo(pixel);
      if (distance < nearest.distance) {
        const depth = eyeDepth(segment * 6) * (1 - share) + eyeDepth(segment * 6 + 3) * share;
        nearest = { distance, depth };
      }
    }
    return nearest;
  };
  for (let edge = 0; edge < records.length / 4; edge++) {
    const segment = Math.floor((firsts[edge]! + firsts[edge + 1]!) / 2);
    const { x, y } = onScreen(segment * 6).lerp(onScreen(segment * 6 + 3), 0.5);
    const faces = new Set(records.subarray(edge * 4, edge * 4 + 2));
    for (const [dx, dy] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- One read-back at a time.
      const hit = await viewerPick('table', x + dx, y + dy);
      const pick = hit === undefined ? undefined : getBrepTablePick(hit);
      // An edge behind the model has another face in front of it.
      if (pick !== undefined && faces.has(pick.faceId)) {
        edges += 1;
        const answered = pick.edge()?.edgeId;

        // Two edges of a thin wall are a pixel apart: the answer can be the one nearer the pointer, or, of two that lie
        // within half a pixel of each other there, the one nearer the eye.
        const pixel = new Vector2(x + dx, y + dy);
        const asked = passing(edge, pixel);
        const found = answered === undefined ? undefined : passing(answered, pixel);
        const isRight =
          found !== undefined &&
          (found.distance <= asked.distance + 0.01 ||
            (found.distance <= asked.distance + 0.5 && found.depth < asked.depth));
        if (!isRight) {
          wrong.push(`edge:${edge} beside face:${pick.faceId}: ${answered}`);
        }
        break;
      }
    }
  }
  return { edges, wrong };
};

type Difference = Readonly<{
  pixels: number;
  mean: number;
  p99: number;
  near: Readonly<{ mean: number; p99: number }>;
}>;

/**
 * How far two pictures of the model are apart in 255ths, over the pixels where either differs from the page, by the
 * channel furthest apart (A18). `near` lets a pixel match one beside it: a mesh's outlines and facets lie up to a pixel
 * off the surface's own.
 */
const difference = (a: Uint8ClampedArray, b: Uint8ClampedArray, page: Uint8ClampedArray): Difference => {
  const [stepX, stepY] = [4, canvasSize.width * 4];
  const apart = (one: Uint8ClampedArray, other: Uint8ClampedArray, [at, to]: readonly [number, number]): number =>
    Math.max(...[0, 1, 2].map((channel) => Math.abs(one[at + channel]! - other[to + channel]!)));
  const beside = [-1, 0, 1].flatMap((dy) => [-1, 0, 1].map((dx) => dy * stepY + dx * stepX));
  const nearest = (one: Uint8ClampedArray, other: Uint8ClampedArray, at: number): number =>
    Math.min(
      ...beside.map((step) => (at + step < 0 || at + step >= other.length ? 255 : apart(one, other, [at, at + step]))),
    );
  const [all, near]: [number[], number[]] = [[], []];
  for (let at = 0; at < a.length; at += 4) {
    if (apart(a, page, [at, at]) > 1 || apart(b, page, [at, at]) > 1) {
      all.push(apart(a, b, [at, at]));
      near.push(Math.max(nearest(a, b, at), nearest(b, a, at)));
    }
  }
  const statistics = (values: number[]): Readonly<{ mean: number; p99: number }> => ({
    mean: Number((values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(3)),
    p99: values.toSorted((x, y) => x - y)[Math.floor(values.length * 0.99)]!,
  });
  return { pixels: all.length, ...statistics(all), near: statistics(near) };
};

/** The 99th percentile a picture may differ by (A18): 8, or what the opaque model's own two pictures differ by where that is more. */
const percentileLimit = (opaque: Difference): number => Math.max(8, opaque.p99);

/** The page behind the table view, without the model. */
const capturePage = async (): Promise<Uint8ClampedArray> => {
  const root = pickRootOf('table');
  root.visible = false;
  const page = await capture();
  root.visible = true;
  return page;
};

const models = ['gridfinity-box', 'drinking-glass', 'helical-gear', 'six-axis-arm'] as const;

const allCases = models.flatMap((model) => cameras.map((camera) => ({ model, ...camera })));
// The merge check draws each model once and both cameras; the evidence run draws all eight.
const cases = isEvidenceKept ? allCases : allCases.filter((_, index) => index % 4 === 0 || index % 4 === 3);

describe('the table view beside the mesh view', () => {
  it.each(cases)(
    'should answer the same component and face as the mesh, and draw its edge lines, $model $camera (A4, A5)',
    async ({ model, camera, fov }) => {
      const viewer = await mountViewer(await benchModel(model), { fov });
      await viewer.show({ kind: 'mesh' });
      const reference = createMeshReference();
      const samples: Array<Readonly<{ x: number; y: number; id: string; isInterior: boolean }>> = [];
      for (const [x, y] of gridOf(isEvidenceKept ? 4 : 8)) {
        const id = idOf(reference(x, y));
        const isInterior = [-1.5, 0, 1.5].every((dy) =>
          [-1.5, 0, 1.5].every((dx) => idOf(reference(x + dx, y + dy)) === id),
        );
        samples.push({ x, y, id, isInterior });
      }
      const meshWith = await capture();
      await viewer.show({ kind: 'mesh', enableLines: false });
      const meshWithout = await capture();

      await viewer.show({ kind: 'table' });
      let differing = 0;
      let interior = 0;
      const wrong: string[] = [];
      for (const { x, y, id, isInterior } of samples) {
        if (!isInterior) {
          continue;
        }
        // oxlint-disable-next-line no-await-in-loop -- One read-back at a time.
        const hit = await viewerPick('table', x, y);
        const pick = hit === undefined ? undefined : getBrepTablePick(hit);
        interior += id === '' ? 0 : 1;
        if (idOf(pick) !== id) {
          differing += 1;
          wrong.push(`${x},${y}: ${idOf(pick)} for ${id}`);
        }
      }
      const tableWith = await capture();
      await viewer.show({ kind: 'table', enableLines: false });
      const tableWithout = await capture();
      const surfaces = difference(meshWithout, tableWithout, await capturePage());

      const meshLines = linePixels(meshWith, meshWithout, 40);
      const tableLines = linePixels(tableWith, tableWithout, 24);
      const results = {
        interior,
        differing,
        mesh: covered(meshLines, tableLines),
        table: covered(tableLines, meshLines),
        surfaces,
      };
      evidence[`${model} ${camera}`] = { ...results, wrong: wrong.slice(0, 20) };
      console.info(`W42 ${model} ${camera} ${JSON.stringify(results)} ${wrong.slice(0, 5).join(' | ')}`);
      if (isEvidenceKept) {
        await saveCapture(`${model}-${camera}-mesh`, meshWith);
        await saveCapture(`${model}-${camera}-table`, tableWith);
      }
      viewer.stop();

      expect(interior).toBeGreaterThan(isEvidenceKept ? 500 : 100);
      expect(wrong).toEqual([]);
      expect(results.mesh.pixels).toBeGreaterThan(500);
      expect(results.mesh.share).toBeGreaterThanOrEqual(0.99);
      // The other way is looser: the mesh view loses parts of the lines at the glass's thin rim.
      expect(results.table.share).toBeGreaterThanOrEqual(0.94);
      expect(surfaces.mean).toBeLessThanOrEqual(2);
      if (model === 'drinking-glass') {
        // The others have facets and outlines enough that their opaque pictures differ by more at the 99th percentile.
        expect(surfaces.p99).toBeLessThanOrEqual(8);
      }
    },
    300_000,
  );

  // One theme in the merge check: they differ in colours alone. The evidence run draws both.
  it.each(isEvidenceKept ? (['light', 'dark'] as const) : (['light'] as const))(
    'should hover, select and hide the component the mesh view does, and compile nothing for it, %s (A3)',
    async (colorScheme) => {
      const viewer = await mountViewer(await benchModel('six-axis-arm'), { fov: 40, colorScheme });
      await viewer.show({ kind: 'mesh' });
      const reference = createMeshReference();
      const points = new Map<string, readonly [number, number]>();
      for (const [x, y] of gridOf(8)) {
        const ids = [-6, 0, 6].flatMap((dy) => [-6, 0, 6].map((dx) => reference(x + dx, y + dy)?.componentId));
        if (ids[0] !== undefined && ids.every((id) => id === ids[0]) && !points.has(ids[0])) {
          points.set(ids[0], [x, y]);
        }
      }
      const [[hoveredId, hoveredAt], [otherId, otherAt]] = [...points] as [
        [string, readonly [number, number]],
        [string, readonly [number, number]],
      ];
      const pictures: Record<string, Uint8ClampedArray> = {};
      const costs: Partial<Record<ViewKind, Record<string, number>>> = {};
      for (const kind of ['mesh', 'table'] as const) {
        // oxlint-disable no-await-in-loop -- One view after the other, one pointer event after another.
        await viewer.show({ kind });
        viewer.actor.send({ type: 'clearModelComponentSelection', unitId, source: 'viewer' });
        viewer.actor.send({ type: 'clearModelComponentFocus', unitId, source: 'viewer' });
        for (const componentId of [hoveredId, otherId]) {
          viewer.actor.send({ type: 'setModelComponentOpacity', unitId, componentId, opacity: 1, source: 'viewer' });
        }
        const compiled = countDevice();
        const milliseconds: Record<string, number> = {};
        const keep = async (name: string): Promise<void> => {
          // The merge check needs the change on screen, not its cost.
          if (isEvidenceKept) {
            milliseconds[name] = await frameTime();
          } else {
            await drawFrame();
          }
          const picture = await capture();
          pictures[`${name}-${kind}`] = picture;
          if (isEvidenceKept) {
            await saveCapture(`six-axis-arm-${colorScheme}-${name}-${kind}`, picture);
          }
        };
        await keep('idle');

        point('pointermove', hoveredAt);
        await vi.waitFor(
          () => {
            expect(viewer.unit().hoveredComponentId).toBe(hoveredId);
          },
          { timeout: 20_000 },
        );
        await keep('hovered');
        point('pointerdown', hoveredAt);
        point('pointerup', hoveredAt);
        point('click', hoveredAt);
        await vi.waitFor(() => {
          expect(viewer.unit().selectedComponentIds).toEqual([hoveredId]);
        });
        point('pointermove', otherAt);
        await vi.waitFor(
          () => {
            expect(viewer.unit().hoveredComponentId).toBe(otherId);
          },
          { timeout: 20_000 },
        );
        await keep('selected-and-hovered');
        point('pointermove', [2, 2]);
        await vi.waitFor(
          () => {
            expect(viewer.unit().hoveredComponentId).toBeUndefined();
          },
          { timeout: 20_000 },
        );
        await keep('selected');

        if (kind === 'table') {
          viewer.actor.send({ type: 'hideModelComponent', unitId, componentId: hoveredId, source: 'viewer' });
          await drawFrame();
          const behind = await viewerPick('table', ...hoveredAt);
          expect(behind === undefined ? undefined : getBrepTablePick(behind)?.componentId).not.toBe(hoveredId);
          await keep('hidden');
          expect(compiled).toEqual({ shaderModules: 0, pipelines: 0 });
          viewer.actor.send({ type: 'showModelComponent', unitId, componentId: hoveredId, source: 'viewer' });
        }

        // Two components a person fades, one of them selected before: seen through alike, and hovered without a compile.
        viewer.actor.send({ type: 'clearModelComponentSelection', unitId, source: 'viewer' });
        viewer.actor.send({ type: 'clearModelComponentFocus', unitId, source: 'viewer' });
        for (const componentId of [hoveredId, otherId]) {
          viewer.actor.send({ type: 'setModelComponentOpacity', unitId, componentId, opacity: 0.4, source: 'viewer' });
        }
        await keep('faded');
        if (kind === 'table') {
          const compiledFaded = countDevice();
          point('pointermove', hoveredAt);
          await vi.waitFor(
            () => {
              expect(viewer.unit().hoveredComponentId).toBe(hoveredId);
            },
            { timeout: 20_000 },
          );
          await keep('faded-and-hovered');
          expect(compiledFaded).toEqual({ shaderModules: 0, pipelines: 0 });
          pictures['page'] = await capturePage();
        }
        costs[kind] = Object.fromEntries(
          Object.entries(milliseconds).map(([name, value]) => [name, value / milliseconds['idle']!]),
        );
        evidence[`cost ${colorScheme} ${kind}`] = { ratios: costs[kind], compiled: { ...compiled } };
        // oxlint-enable no-await-in-loop
      }
      // The outline, with its fainter part behind another component, and the emphasised edges.
      const emphasis = Object.fromEntries(
        ['hovered', 'selected'].map((name) => {
          const [mesh, table] = (['mesh', 'table'] as const).map((kind) =>
            linePixels(pictures[`${name}-${kind}`]!, pictures[`idle-${kind}`]!, 24),
          ) as [Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>];
          return [name, { mesh: covered(mesh, table), table: covered(table, mesh) }];
        }),
      );
      evidence[`emphasis ${colorScheme}`] = emphasis;
      console.info(`W42 emphasis, ${colorScheme} ${JSON.stringify(emphasis)}`);
      console.info(`W42 cost over idle, ${colorScheme} ${JSON.stringify(costs)}`);
      const apart = Object.fromEntries(
        ['idle', 'faded'].map((name) => [
          name,
          difference(pictures[`${name}-mesh`]!, pictures[`${name}-table`]!, pictures['page']!),
        ]),
      ) as Record<'idle' | 'faded', Difference>;
      const changed = difference(pictures['idle-table']!, pictures['faded-table']!, pictures['page']!);
      evidence[`faded ${colorScheme}`] = { ...apart, changed };
      console.info(`W42 faded, ${colorScheme} ${JSON.stringify({ ...apart, changed })}`);
      viewer.stop();
      expect(changed.mean).toBeGreaterThan(5);
      expect(apart.faded.mean).toBeLessThanOrEqual(2);
      expect(apart.faded.p99).toBeLessThanOrEqual(percentileLimit(apart.idle));
      expect(emphasis['hovered']!.mesh.pixels).toBeGreaterThan(500);
      expect(emphasis['hovered']!.mesh.share).toBeGreaterThanOrEqual(0.97);
      expect(emphasis['selected']!.mesh.share).toBeGreaterThanOrEqual(0.97);
      expect(emphasis['hovered']!.table.share).toBeGreaterThanOrEqual(0.99);
      expect(emphasis['selected']!.table.share).toBeGreaterThanOrEqual(0.99);
    },
    300_000,
  );

  it('should name the instance under the pointer when two draw one part, in both cameras', async () => {
    const table = await readFixture(`${coreFixtures}corpus/positive/posed-instance.tft1.gz`);
    const viewer = await mountViewer({ table }, { fov: cameras[0].fov });
    await viewer.show({ kind: 'table' });
    for (const { fov } of cameras) {
      // oxlint-disable no-await-in-loop -- One camera after the other.
      const { cameraRef } = viewer.actor.getSnapshot().context;
      cameraRef.send({ type: 'setVerticalFieldOfView', verticalFieldOfView: fov });
      await settle(true);
      expect((requireState().camera as Partial<OrthographicCamera>).isOrthographicCamera === true).toBe(fov === 0);
      const { components, wrong } = await comparePicks(tableOf(table));
      expect(wrong).toEqual([]);
      expect(components.size).toBe(2);
      // oxlint-enable no-await-in-loop
    }
    viewer.stop();
  }, 300_000);

  it('should keep the ids and move the edges with the trims during a parameter preview', async () => {
    const { content, plan, fresh } = await hollowBoxStep();
    const viewer = await mountViewer({ table: content }, { fov: 40 });
    await viewer.show({ kind: 'table' });
    const committed = await comparePicks(tableOf(content));
    expect(committed.wrong).toEqual([]);
    const before = await capture();
    const compiled = countDevice();
    expect(preview.show({ content, plan })).toBe('drawn');
    await drawFrame();
    const stepped = await comparePicks(fresh, tableOf(content));
    const during = await capture();
    if (isEvidenceKept) {
      await saveCapture('hollow-box-preview-before', before);
      await saveCapture('hollow-box-preview-step', during);
    }
    evidence['preview'] = { compiled: { ...compiled }, interior: stepped.interior, wrong: stepped.wrong.length };
    expect(stepped.wrong).toEqual([]);
    // A point in the middle of an edge as drawn answers that edge.
    const { edges, wrong } = await compareEdges(tableOf(content));
    expect(wrong).toEqual([]);
    expect(edges).toBeGreaterThan(5);
    expect(compiled).toEqual({ shaderModules: 0, pipelines: 0 });
    preview.clear();
    viewer.stop();
  }, 300_000);

  it.each(isEvidenceKept ? (['light', 'dark'] as const) : (['light'] as const))(
    'should measure a table from its records and leave no number a preview or another table made old, %s',
    async (colorScheme) => {
      const { parts, pairs } = JSON.parse(
        await commands.readFile(`${measuredFixtures}measured-shapes.kernel.json`),
      ) as {
        parts: ReadonlyArray<Readonly<{ faces: ReadonlyArray<Readonly<{ radius?: number }>> }>>;
        pairs: ReadonlyArray<readonly [string, number, number, string, number, number, number]>;
      };
      const table = await readFixture(`${measuredFixtures}measured-shapes.table.bin.gz`);
      const { content, plan } = await hollowBoxStep();
      const { header } = tableOf(table);
      const { componentIds } = createBrepTableComponents(tableOf(table), { sourceFile, geometryHash: 'table' });
      const partOf = new Map([...componentIds].map(([instance, id]) => [id, header.instances[instance]!.part]));
      const viewer = await mountViewer({ table, other: content }, { fov: cameras[0].fov, colorScheme });
      const measured = () => viewer.actor.getSnapshot().context;
      const click = async (at: readonly [number, number], label: string): Promise<void> => {
        point('pointermove', at);
        await vi.waitFor(
          () => {
            const { measureActiveCandidateId, measureCandidates } = measured();
            expect(measureCandidates.find(({ id }) => id === measureActiveCandidateId)?.label).toContain(label);
          },
          { timeout: 30_000 },
        );
        point('pointerdown', at);
        point('pointerup', at);
      };
      /** Everything of the measure tool that is on screen. */
      const marks = (): number => {
        let count = 0;
        requireState().scene.traverseVisible((object) => {
          count += object.userData[sceneTag.measurementUi] === true ? 1 : 0;
        });
        return count;
      };
      const setUp = (filter: 'face' | 'body', operation: MeasurementOperation): void => {
        viewer.actor.send({ type: 'setMeasureFilter', filter });
        viewer.actor.send({ type: 'setMeasureOperation', operation });
      };
      /** The number the tool gives, in millimetres, once there is one more than before. */
      const answer = async (count: number): Promise<number> => {
        await vi.waitFor(
          () => {
            expect(measured().measurements).toHaveLength(count);
            expect(measured().measurements.at(-1)).toMatchObject({ status: 'current', quality: 'cad' });
          },
          { timeout: 30_000 },
        );
        return measured().measurements.at(-1)!.distance * 1000;
      };

      await viewer.show({ kind: 'table' });
      viewer.actor.send({ type: 'setMeasureActive', payload: true });
      const rows: Array<Readonly<{ camera: string; what: string; value: number; kernel: number }>> = [];
      const compiled: Array<ReturnType<typeof countDevice>> = [];
      let count = 0;
      for (const { camera, fov } of cameras) {
        // oxlint-disable no-await-in-loop -- One measurement after the other.
        viewer.actor.getSnapshot().context.cameraRef.send({ type: 'setVerticalFieldOfView', verticalFieldOfView: fov });
        await settle(true);
        // The table's own programs; the tool's marks are Three.js meshes with theirs, as over a mesh.
        const whileMeasuring = countDevice((label) => label.includes('TauBrep'));
        const seen: Array<Readonly<{ at: readonly [number, number]; part: number; face: number }>> = [];
        for (const at of gridOf(32)) {
          const hit = await viewerPick('table', ...at);
          const pick = hit && getBrepTablePick(hit);
          if (pick) {
            seen.push({ at, part: partOf.get(pick.componentId)!, face: pick.faceId });
          }
        }
        const between = (kind: 'face' | 'body') =>
          pairs.flatMap(([kindA, partA, indexA, kindB, partB, indexB, kernel]) => {
            const at = (part: number, index: number) =>
              seen.find((pick) => pick.part === part && (kind === 'body' || pick.face === index))?.at;
            const [first, second] = [at(partA, indexA), at(partB, indexB)];
            return kindA === kind && kindB === kind && partA !== partB && first && second
              ? [{ what: `${kind} ${partA}.${indexA} to ${partB}.${indexB}`, first, second, kernel }]
              : [];
          })[0]!;
        for (const kind of ['face', 'body'] as const) {
          setUp(kind, 'minimum-distance');
          const { what, first, second, kernel } = between(kind);
          await click(first, `CAD ${kind}`);
          await vi.waitFor(() => {
            expect(measured().currentMeasurementStart).toBeDefined();
          });
          await click(second, `CAD ${kind}`);
          rows.push({ camera, what, value: await answer(++count), kernel });
        }
        const { at, part, face } = seen.find((pick) => parts[pick.part]!.faces[pick.face]!.radius !== undefined)!;
        setUp('face', 'radius');
        await click(at, 'CAD face');
        const kernel = parts[part]!.faces[face]!.radius!;
        rows.push({ camera, what: `radius of face ${part}.${face}`, value: await answer(++count), kernel });
        await drawFrame();
        compiled.push({ ...whileMeasuring });
        // oxlint-enable no-await-in-loop
      }
      evidence[`measured ${colorScheme}`] = { rows, compiled, kernelRuns: measureInKernel.mock.calls.length };
      if (isEvidenceKept) {
        await saveCapture(`measured-${colorScheme}`, await capture());
      }
      for (const { value, kernel } of rows) {
        expect(Math.abs(value - kernel)).toBeLessThan(5e-5);
      }
      expect(compiled).toEqual(cameras.map(() => ({ shaderModules: 0, pipelines: 0 })));

      // Another table: nothing measured on the first one, and nothing picked on it, is left.
      setUp('face', 'minimum-distance');
      const { part } = tableOf(table).header.instances[0]!;
      expect(part).toBe(0);
      const isOld = (): void => {
        expect(measured().measurements.map(({ status }) => status)).toEqual(
          Array.from({ length: count }, () => 'out-of-date'),
        );
        expect(measured().currentMeasurementStart).toBeUndefined();
        expect(measured().measurePreviewDistance).toBeUndefined();
      };
      const start = async (): Promise<readonly [number, number]> => {
        let onModel: readonly [number, number] | undefined;
        for (const at of gridOf(32)) {
          // oxlint-disable-next-line no-await-in-loop -- One read-back at a time.
          onModel ??= (await viewerPick('table', ...at)) && at;
        }
        await click(onModel!, 'CAD face');
        await vi.waitFor(() => {
          expect(measured().currentMeasurementStart).toBeDefined();
        });
        expect(marks()).toBeGreaterThan(0);
        return onModel!;
      };
      await start();
      point('pointermove', [2, 2]);
      await viewer.show({ kind: 'other' });
      isOld();
      expect(marks()).toBe(0);

      // A step of a drag on that table: the point picked before it goes, and none can be picked until it is built.
      setUp('face', 'minimum-distance');
      const picked = await start();
      expect(preview.show({ content, plan })).toBe('drawn');
      await vi.waitFor(isOld);
      await drawFrame();
      expect(marks()).toBe(0);
      point('pointermove', [picked[0] + 1, picked[1]]);
      point('pointerdown', picked);
      point('pointerup', picked);
      await drawFrame();
      isOld();
      expect(marks()).toBe(0);
      expect(measured().measureMessage).toContain('until the change on screen is built');
      preview.clear();
      await start();
      // Use target right after a step, before the hover is taken again: the target is one of the build before.
      viewer.actor.send({ type: 'cancelCurrentMeasurement' });
      await drawFrame();
      expect(measured().measureActiveCandidateId).toBeDefined();
      expect(preview.show({ content, plan })).toBe('drawn');
      viewer.actor.send({ type: 'requestMeasureCandidateCommit' });
      await drawFrame();
      isOld();
      preview.clear();
      expect(measureInKernel).not.toHaveBeenCalled();
      viewer.stop();
    },
    300_000,
  );
});

type OpacityCase = Readonly<{
  name: string;
  model: string;
  fov: number;
  authored?: Readonly<Record<number, number>>;
  given?: Readonly<Record<number, number>>;
  focused?: number;
  enableMatcap?: boolean;
}>;
const opacityCases: readonly OpacityCase[] = [
  // Tori: a ray meets the glass's base up to four times.
  { name: 'glass given', model: 'drinking-glass', fov: 40, given: { 0: 0.6 } },
  { name: 'glass given orthographic', model: 'drinking-glass', fov: 0, given: { 0: 0.6 } },
  { name: 'glass matcap', model: 'drinking-glass', fov: 40, enableMatcap: true },
  { name: 'gearbox plain', model: 'spur-gearbox', fov: 40 },
  { name: 'gearbox authored', model: 'spur-gearbox', fov: 40, authored: { 0: 0.3 } },
  { name: 'gearbox authored nested', model: 'spur-gearbox', fov: 40, authored: { 0: 0.3, 1: 0.5, 2: 0.4 } },
  { name: 'gear plain', model: 'helical-gear', fov: 40 },
  { name: 'gear given', model: 'helical-gear', fov: 40, given: { 0: 0.5 } },
  { name: 'gear authored', model: 'helical-gear', fov: 40, authored: { 0: 0.5 } },
  { name: 'box given', model: 'gridfinity-box', fov: 40, given: { 0: 0.5 } },
  { name: 'arm plain', model: 'six-axis-arm', fov: 40 },
  { name: 'arm given', model: 'six-axis-arm', fov: 40, given: { 1: 0.5, 2: 0.25, 3: 0.6, 5: 0.5 } },
  { name: 'arm focused', model: 'six-axis-arm', fov: 0, focused: 3 },
  { name: 'arm matcap given', model: 'six-axis-arm', fov: 40, given: { 1: 0.5, 2: 0.25 }, enableMatcap: true },
];

/** A matcap with a colour of its own in every direction: the application's file is not served here. */
const drawMatcap = (): void => {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const context = canvas.getContext('2d')!;
  const picture = context.createImageData(256, 256);
  for (let index = 0; index < 256 * 256; index++) {
    picture.data.set([index % 256, Math.floor(index / 256), 160, 255], index * 4);
  }
  context.putImageData(picture, 0, 0);
  const texture = matcapMaterial();
  texture.image = canvas;
  texture.needsUpdate = true;
};

/** What a person or an author made of a model, and how it is looked at. */
type Appearance = Pick<OpacityCase, 'fov' | 'given' | 'focused' | 'enableMatcap'>;

/**
 * How far the two views of a model are apart (A18), without its lines and without the outline of a focus. `name` keeps
 * the pictures.
 */
const compareViews = async (
  models: Build,
  { fov, given = {}, focused, enableMatcap = false }: Appearance,
  name?: string,
): Promise<Difference> => {
  const viewer = await mountViewer(models, { fov });
  const { componentIds } = createBrepTableComponents(tableOf(models.table), { sourceFile });
  const pictures: Partial<Record<ViewKind | 'page', Uint8ClampedArray>> = {};
  for (const kind of ['mesh', 'table'] as const) {
    // oxlint-disable no-await-in-loop -- One view after the other.
    await viewer.show({ kind, enableMatcap });
    for (const [instance, opacity] of Object.entries(given)) {
      const componentId = componentIds.get(Number(instance))!;
      viewer.actor.send({ type: 'setModelComponentOpacity', unitId, componentId, opacity, source: 'viewer' });
    }
    if (focused !== undefined) {
      const componentId = componentIds.get(focused)!;
      viewer.actor.send({ type: 'focusModelComponent', unitId, componentId, source: 'viewer' });
    }
    await settle(true);
    if (name !== undefined && isEvidenceKept) {
      await saveCapture(`${name}-${kind}`, await capture());
    }
    await viewer.show({ kind, enableLines: false, enableMatcap });
    for (const outline of outlines) {
      outline.visible = false;
    }
    pictures[kind] = await capture();
    if (name !== undefined && isEvidenceKept) {
      await saveCapture(`${name}-${kind}-no-lines`, pictures[kind]);
    }
    if (kind === 'table') {
      pictures.page = await capturePage();
    }
    for (const outline of outlines) {
      outline.visible = true;
    }
    // oxlint-enable no-await-in-loop
  }
  viewer.stop();
  return difference(pictures.mesh!, pictures.table!, pictures.page!);
};

const opaqueBoxes = boxes.map((box) => ({ ...box, opacity: 1 }));

describe('flat faces beside the mesh view', () => {
  it.each([
    ...(isEvidenceKept ? [{ name: 'opaque', shown: opaqueBoxes, fov: 40 }] : []),
    { name: 'authored', shown: boxes, fov: 40 },
    {
      name: 'given',
      shown: opaqueBoxes,
      fov: 0,
      given: Object.fromEntries([...boxes.entries()].map(([instance, { opacity }]) => [instance, opacity])),
    },
  ])(
    'should blend nested and overlapping boxes as the mesh view does, $name (A18)',
    async ({ name, shown, ...appearance }) => {
      const surfaces = await compareViews(boxesModel(shown), appearance, `boxes-${name}`);
      evidence[`boxes ${name}`] = surfaces;
      console.info(`W42-2 boxes ${name} ${JSON.stringify(surfaces)}`);
      expect(surfaces.pixels).toBeGreaterThan(10_000);
      expect(surfaces.mean).toBeLessThanOrEqual(2);
      expect(surfaces.p99).toBeLessThanOrEqual(8);
    },
    300_000,
  );
});

// The evidence run's: the merge check compares the boxes, the glass as authored and two faded components above.
describe.runIf(isEvidenceKept)('opacity and appearance beside the mesh view', () => {
  const opaque = new Map<string, Promise<Difference>>();

  it.each(opacityCases)(
    'should show $name as the mesh view does (A18)',
    async ({ name, model, authored, ...appearance }) => {
      if (appearance.enableMatcap) {
        drawMatcap();
      }
      // The opaque picture's own difference, in this run, camera and look.
      const { fov, enableMatcap } = appearance;
      const key = JSON.stringify([model, fov, enableMatcap]);
      opaque.set(key, opaque.get(key) ?? compareViews(await benchModel(model, 'opaque'), { fov, enableMatcap }));
      const plain = await opaque.get(key)!;
      const surfaces = await compareViews(
        await benchModel(model, authored),
        appearance,
        `opacity-${name.replaceAll(' ', '-')}`,
      );
      evidence[`opacity ${name}`] = { surfaces, opaque: plain };
      console.info(`W42-2 ${name} ${JSON.stringify({ surfaces, opaque: plain })}`);
      expect(surfaces.mean).toBeLessThanOrEqual(2);
      expect(surfaces.p99).toBeLessThanOrEqual(percentileLimit(plain));
    },
    600_000,
  );
});
