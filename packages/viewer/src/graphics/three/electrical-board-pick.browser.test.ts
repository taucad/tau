/*
 * Gate G3 (electronics viewer charter, W7): G2's sample of the JST board (every pad, trace midpoint, via and points
 * across the pours) through the 3D pick and the board binding, on both backends. Each sample's expected answer is the
 * document's topmost copper at that point on that side's outer layers, as the PCB view of that side names it; the 3D
 * answer is what a ray from the camera to the sample's world point picks, carried back through the inverse binding.
 * The board is drawn bare: parts are their own meshes and are tested apart (they hide what is under them, below).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { RenderTarget, WebGPUBackend, WebGPURenderer } from 'three/webgpu';
import type { ElectricalNetId, ElectricalPoint, TauElectricalPayload } from '@taucad/electrical';
import { tauElectricalExtension } from '@taucad/types/constants';
import drawing from '#graphics/svg/fixtures/pcb-electrical.svg?raw';
import { readGltfElectrical } from '#graphics/metadata/electrical-manifest.js';
import {
  createElectricalBoardFrame,
  electricalBoardPointAt,
  electricalBoardToWorld,
  electricalCandidatesAt,
  isElectricalBoardObject,
  outerCopperLayers,
} from '#graphics/three/electrical-board-frame.js';
import type { ElectricalBoardFrame, ElectricalPickCandidate } from '#graphics/three/electrical-board-frame.js';
import { createElectricalEmphasisShapes } from '#graphics/three/electrical-emphasis-geometry.js';
import {
  createElectricalEmphasisMaterial,
  createElectricalEmphasisMeshes,
  electricalEmphasisLayers,
  electricalEmphasisWorldMatrix,
} from '#graphics/three/react/electrical-emphasis-overlay.jsx';
import type { ElectricalEmphasisLayer } from '#graphics/three/react/electrical-emphasis-overlay.jsx';
import { createSectionClip, writeSectionClip } from '#graphics/three/materials/section-clip.js';
import { createRenderer } from '#graphics/three/renderer.js';
import { ensureBvh } from '#graphics/three/utils/bvh-cache.js';
import { raycastFirstVisibleMeshHit } from '#graphics/three/utils/bvh-raycast.js';
import { createModelGpuPicker } from '#graphics/three/utils/model-gpu-pick.js';
import type { ModelGpuPicker } from '#graphics/three/utils/model-gpu-pick.js';

const width = 520;
const height = 840;
const block = 64;
/** The tscircuit producer's binding: board (x, y, z) is node (-x, z, y), the board's normal the node's +Y. */
const yUpBinding = [-1, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 1];

/** A deterministic sequence in [0, 1), as G2 draws its random points. */
const createRandom = (): (() => number) => {
  let seed = 7;
  return (): number => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed / 2_147_483_648;
  };
};

/** The JST board's document, from the PCB drawing W3 produced, admitted as its GLB would carry it with a binding. */
const jstDocument = (): TauElectricalPayload => {
  const parsed = new DOMParser().parseFromString(drawing, 'image/svg+xml');
  const text = parsed.querySelector('metadata[data-tau-electrical]')?.textContent ?? '';
  const bin = new TextEncoder().encode(text);
  const document = readGltfElectrical({
    json: {
      bufferViews: [{ byteOffset: 0, byteLength: bin.byteLength }],
      extensions: {
        [tauElectricalExtension]: {
          schemaVersion: 1,
          payloadBufferView: 0,
          boards: { 'board:0': { node: 0, matrix: yUpBinding } },
        },
      },
    },
    bin,
  });
  if (document === undefined) {
    throw new Error('The JST document was not admitted.');
  }
  return document;
};

type Sample = Readonly<{ point: ElectricalPoint; side: 'top' | 'bottom' }>;

/** G2's sample, on each side whose outer copper the sampled object reaches (random points on both). */
const g2Sample = (document: TauElectricalPayload, frame: ElectricalBoardFrame): Sample[] => {
  const random = createRandom();
  const outer = (side: 'top' | 'bottom'): string[] =>
    frame.board.layers.filter((layer) => layer.kind === 'copper' && layer.side === side).map(({ id }) => id);
  const sidesOf = (layers: readonly string[]): Array<'top' | 'bottom'> =>
    (['top', 'bottom'] as const).filter((side) => layers.some((layer) => outer(side).includes(layer)));
  const both = ['top', 'bottom'] as const;
  const [outline = []] = frame.board.outline;
  const xs = outline.filter((_, index) => index % 2 === 0);
  const ys = outline.filter((_, index) => index % 2 === 1);
  const [minX, minY, maxX, maxY] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  const points: Sample[] = [];
  for (const pad of document.pads) {
    if (pad.shape.type !== 'rect' && pad.shape.type !== 'circle') {
      continue;
    }
    const { shape } = pad;
    const angle = ((shape.type === 'rect' ? (shape.rotation ?? 0) : 0) * Math.PI) / 180;
    const [halfWidth, halfHeight] =
      shape.type === 'rect' ? [shape.size[0] * 0.3, shape.size[1] * 0.3] : [shape.diameter * 0.3, 0];
    const offsets = [
      [0, 0],
      [halfWidth, halfHeight],
      [-halfWidth, halfHeight],
      [halfWidth, -halfHeight],
      [-halfWidth, -halfHeight],
    ] as const;
    for (const side of sidesOf(pad.layers)) {
      for (const [x, y] of offsets) {
        points.push({
          point: [
            shape.at[0] + x * Math.cos(angle) - y * Math.sin(angle),
            shape.at[1] + x * Math.sin(angle) + y * Math.cos(angle),
          ],
          side,
        });
      }
    }
  }
  for (const trace of document.traces) {
    for (const side of sidesOf([trace.layer])) {
      for (let index = 0; index + 3 < trace.points.length; index += 2) {
        points.push({
          point: [
            (trace.points[index]! + trace.points[index + 2]!) / 2,
            (trace.points[index + 1]! + trace.points[index + 3]!) / 2,
          ],
          side,
        });
      }
    }
  }
  for (const via of document.vias) {
    for (const side of sidesOf(via.layers)) {
      points.push({ point: via.at, side });
    }
  }
  for (let index = 0; index < 200; index++) {
    const point: ElectricalPoint = [
      minX + 0.5 + random() * (maxX - minX - 1),
      minY + 0.5 + random() * (maxY - minY - 1),
    ];
    for (const side of both) {
      points.push({ point, side });
    }
  }
  return points;
};

/** The bare board as the producer writes it: a millimetre-to-metre wrapper over the bound node and its slab. */
const boardScene = (document: TauElectricalPayload) => {
  const scene = new THREE.Scene();
  const wrapper = new THREE.Group();
  wrapper.scale.setScalar(0.001);
  const node = new THREE.Group();
  const outline = document.boards[0]!.outline[0]!;
  const xs = outline.filter((_, index) => index % 2 === 0);
  const ys = outline.filter((_, index) => index % 2 === 1);
  const [boardWidth, boardHeight] = [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
  const [centerX, centerY] = [(Math.max(...xs) + Math.min(...xs)) / 2, (Math.max(...ys) + Math.min(...ys)) / 2];
  const { thickness } = document.boards[0]!;
  const slab = new THREE.Mesh(
    new THREE.BoxGeometry(boardWidth, thickness, boardHeight),
    // oxlint-disable-next-line tau-lint/no-hardcoded-color -- Test geometry colour, read back as pixels, not UI styling.
    new THREE.MeshBasicMaterial({ color: 0x2a_6b_3c }),
  );
  slab.name = 'board';
  slab.position.set(-centerX, 0, centerY);
  node.add(slab);
  wrapper.add(node);
  scene.add(wrapper);
  scene.updateMatrixWorld(true);
  const frame = createElectricalBoardFrame({ document, scene, associations: new Map([[node, { nodes: 0 }]]) });
  if (frame === undefined) {
    throw new Error('No board frame.');
  }
  return { scene, wrapper, node, slab, frame, center: { x: centerX, y: centerY }, size: { boardWidth, boardHeight } };
};

const worldAt = (frame: ElectricalBoardFrame, [x, y]: ElectricalPoint, z: number): THREE.Vector3 =>
  new THREE.Vector3(x, y, z).applyMatrix4(electricalBoardToWorld(frame));

const sameCandidate = (
  left: ElectricalPickCandidate | undefined,
  right: ElectricalPickCandidate | undefined,
): boolean => left?.featureId === right?.featureId && left?.componentId === right?.componentId;

const percentile = (values: readonly number[], fraction: number): number => {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))] ?? 0;
};

describe.each(['webgl', 'webgpu'] as const)('3D board pick on %s (gate G3)', (backend) => {
  const disposables: Array<{ dispose: () => void }> = [];
  let renderer: Awaited<ReturnType<typeof createRenderer>>;
  let picker: ModelGpuPicker;
  let document: TauElectricalPayload;
  let board: ReturnType<typeof boardScene>;
  const clip = createSectionClip(backend);

  /** A camera over (or under) the board, tilted a little so the ray is not along the board's normal. */
  const cameraFor = (side: 'top' | 'bottom'): THREE.PerspectiveCamera => {
    const { frame, size } = board;
    const camera = new THREE.PerspectiveCamera(30, width / height, 0.001, 1);
    const target = worldAt(frame, [board.center.x, board.center.y], 0);
    const reach = (Math.max(size.boardWidth, size.boardHeight) / 1000 / 2 / Math.tan((15 * Math.PI) / 180)) * 1.15;
    const normal = new THREE.Vector3(0, 0, side === 'top' ? 1 : -1).transformDirection(electricalBoardToWorld(frame));
    const tilt = new THREE.Vector3(1, 0, 0).transformDirection(electricalBoardToWorld(frame)).multiplyScalar(0.15);
    camera.position.copy(target).addScaledVector(normal.add(tilt).normalize(), reach);
    camera.up.set(0, 0, 1);
    camera.lookAt(target);
    // The viewport's conventions, as `canvas-three-gl.ts` restores them on its cameras.
    camera.coordinateSystem = renderer.coordinateSystem;
    Object.assign(camera, {
      _reversedDepth: 'reversedDepthBuffer' in renderer && Boolean(renderer.reversedDepthBuffer),
    });
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    return camera;
  };

  const pixelOf = (camera: THREE.Camera, world: THREE.Vector3): readonly [number, number] => {
    const ndc = world.clone().project(camera);
    return [Math.floor(((ndc.x + 1) / 2) * width), Math.floor(((1 - ndc.y) / 2) * height)];
  };

  /** Draws a frame into a target and reads its colour back, bottom row first. */
  const drawTo = async (scene: THREE.Scene, camera: THREE.Camera): Promise<Uint8Array<ArrayBuffer>> => {
    if (renderer instanceof THREE.WebGLRenderer) {
      const target = new THREE.WebGLRenderTarget(width, height);
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
      renderer.setRenderTarget(null);
      const pixels = new Uint8Array(width * height * 4);
      await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height, pixels);
      target.dispose();
      return pixels;
    }
    const target = new RenderTarget(width, height);
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
    const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height);
    target.dispose();
    if (!(pixels instanceof Uint8Array)) {
      throw new TypeError('The colour target read back as something other than bytes.');
    }
    return new Uint8Array(pixels);
  };

  beforeAll(async () => {
    const canvas = globalThis.document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    renderer = await createRenderer('viewport', backend, canvas);
    disposables.push(renderer);
    if (backend === 'webgpu' && !(renderer instanceof WebGPURenderer && renderer.backend instanceof WebGPUBackend)) {
      throw new Error('No WebGPU adapter, so three fell back to WebGL 2. Launch Chromium with one.');
    }
    document = jstDocument();
    board = boardScene(document);
    disposables.push(board.slab.geometry, board.slab.material as THREE.Material);
    await ensureBvh(board.slab.geometry);
    writeSectionClip(clip, []);
    picker = createModelGpuPicker({ renderer, sectionClip: clip, settleMilliseconds: 50 });
    expect(picker.supported).toBe(true);
    disposables.push(picker);
  }, 120_000);

  afterAll(() => {
    for (const resource of disposables.splice(0).reverse()) {
      resource.dispose();
    }
  });

  it("should name G2's answer at 99 % of sampled points or more, resolving each in under a millisecond", async () => {
    const { frame, slab, scene } = board;
    const samples = g2Sample(document, frame);
    /** The 3D path from a world point on the board: the face, and the topmost copper there on that face. */
    const resolve = (world: THREE.Vector3) => {
      const at = electricalBoardPointAt(frame, world);
      const candidate =
        at.face === 'edge'
          ? undefined
          : electricalCandidatesAt({ document, board: frame.board, point: at.point, side: at.face, tolerance: 0 })[0];
      return { face: at.face, candidate };
    };
    // The hit index is built once per document; the first resolve pays for it, as the first hover does.
    electricalCandidatesAt({ document, board: frame.board, point: [0, 0], side: 'top', tolerance: 0 });
    const disagreements: string[] = [];
    const cpuDisagreements: string[] = [];
    const resolveMilliseconds: number[] = [];
    for (const side of ['top', 'bottom'] as const) {
      const camera = cameraFor(side);
      // oxlint-disable-next-line no-await-in-loop -- The viewport draws a side before its pick reads it.
      await drawTo(scene, camera);
      picker.frame({ camera, width, height, meshes: [slab] });
      const z = side === 'top' ? frame.top : frame.bottom;
      const onSide = samples
        .filter((sample) => sample.side === side)
        .map((sample) => ({ sample, world: worldAt(frame, sample.point, z) }))
        .map((entry) => ({ ...entry, pixel: pixelOf(camera, entry.world) }))
        .sort(
          (left, right) =>
            Math.floor(left.pixel[1] / block) - Math.floor(right.pixel[1] / block) ||
            Math.floor(left.pixel[0] / block) - Math.floor(right.pixel[0] / block),
        );
      for (const { sample, world } of onSide) {
        const ray = new THREE.Raycaster(camera.position.clone(), world.clone().sub(camera.position).normalize());
        let answer = picker.pick(ray);
        if (answer.status === 'pending') {
          // oxlint-disable-next-line no-await-in-loop -- Each 64 px block is read once, as the pointer reads it.
          await picker.refresh();
          answer = picker.pick(ray);
        }
        const expected = electricalCandidatesAt({
          document,
          board: frame.board,
          point: sample.point,
          side,
          tolerance: 0,
        })[0];
        const label = `${side} (${sample.point[0].toFixed(3)}, ${sample.point[1].toFixed(3)})`;
        if (answer.status !== 'hit' || !isElectricalBoardObject(frame, answer.intersection.object)) {
          disagreements.push(`${label}: pick ${answer.status}, expected ${expected?.featureId}`);
          continue;
        }
        const started = performance.now();
        const gpu = resolve(answer.intersection.point);
        resolveMilliseconds.push(performance.now() - started);
        if (gpu.face !== side || !sameCandidate(gpu.candidate, expected)) {
          disagreements.push(`${label}: ${gpu.face} ${gpu.candidate?.featureId}, expected ${expected?.featureId}`);
        }
        // The CPU fallback, the BVH ray, must agree too.
        const { hit } = raycastFirstVisibleMeshHit({ raycaster: ray, meshes: [slab], clipping: undefined });
        const cpu = hit === undefined ? undefined : resolve(hit.point);
        if (cpu?.face !== side || !sameCandidate(cpu.candidate, expected)) {
          cpuDisagreements.push(`${label}: ${cpu?.face} ${cpu?.candidate?.featureId}, expected ${expected?.featureId}`);
        }
      }
    }
    const agreement = 1 - disagreements.length / samples.length;
    const cpuAgreement = 1 - cpuDisagreements.length / samples.length;
    const p99 = percentile(resolveMilliseconds, 0.99);
    console.info(
      `G3 on ${backend}: GPU pick ${(agreement * 100).toFixed(2)} %, BVH ray ${(cpuAgreement * 100).toFixed(2)} % of ${samples.length} points; resolve median ${percentile(resolveMilliseconds, 0.5).toFixed(4)} ms, p99 ${p99.toFixed(4)} ms, max ${Math.max(...resolveMilliseconds).toFixed(4)} ms`,
      disagreements.slice(0, 20),
    );

    expect(samples.length).toBeGreaterThan(1000);
    expect(agreement).toBeGreaterThanOrEqual(0.99);
    expect(cpuAgreement).toBeGreaterThanOrEqual(0.99);
    expect(p99).toBeLessThan(1);
  });

  it('should resolve a point on the edge wall to the board, never to copper', () => {
    const { frame, slab } = board;
    // A ray along the board plane, at mid-thickness, into the wall at the board's +X edge.
    const [outline = []] = frame.board.outline;
    const outlineX = Math.max(...outline.filter((_, index) => index % 2 === 0));
    const inside = worldAt(frame, [outlineX - 1, board.center.y], 0);
    const outside = worldAt(frame, [outlineX + 5, board.center.y], 0);
    const ray = new THREE.Raycaster(outside, inside.clone().sub(outside).normalize());
    const { hit } = raycastFirstVisibleMeshHit({ raycaster: ray, meshes: [slab], clipping: undefined });

    expect(hit).toBeDefined();
    expect(isElectricalBoardObject(frame, hit!.object)).toBe(true);
    expect(electricalBoardPointAt(frame, hit!.point).face).toBe('edge');
  });

  it('should pick the part, not the pad, where a part stands over copper, and hide the highlight under it', async () => {
    const { frame, slab, scene, node } = board;
    const pad = document.pads.find(({ layers, net }) => layers.length === 1 && net !== undefined)!;
    expect(pad.shape.type).toBe('rect');
    const at = pad.shape.type === 'rect' ? pad.shape.at : ([0, 0] as const);
    // A part body 1 mm tall standing over the pad, in board millimetres under the bound node.
    const part = new THREE.Mesh(
      new THREE.BoxGeometry(3, 3, 1),
      // oxlint-disable-next-line tau-lint/no-hardcoded-color -- Test geometry colour, read back as pixels, not UI styling.
      new THREE.MeshBasicMaterial({ color: 0x20_20_20 }),
    );
    part.name = 'part';
    part.matrixAutoUpdate = false;
    part.matrix.copy(frame.boardToNode).multiply(new THREE.Matrix4().makeTranslation(at[0], at[1], frame.top + 0.5));
    node.add(part);
    const camera = cameraFor('top');
    scene.updateMatrixWorld(true);
    await ensureBvh(part.geometry);

    // The pick: a ray to the pad's centre finds the part's body first.
    await drawTo(scene, camera);
    picker.frame({ camera, width, height, meshes: [slab, part] });
    const world = worldAt(frame, at, frame.top);
    const ray = new THREE.Raycaster(camera.position.clone(), world.clone().sub(camera.position).normalize());
    let answer = picker.pick(ray);
    if (answer.status === 'pending') {
      await picker.refresh();
      answer = picker.pick(ray);
    }
    expect(answer.status).toBe('hit');
    expect(answer.status === 'hit' ? answer.intersection.object : undefined).toBe(part);

    // The highlight: the pad's net tinted, read back where the part covers the pad and where copper of the net is bare.
    const materials = Object.fromEntries(
      electricalEmphasisLayers.map((layer) => [layer, createElectricalEmphasisMaterial(layer)]),
    ) as Record<ElectricalEmphasisLayer, THREE.MeshBasicMaterial>;
    // Placed as the overlay places itself each frame: the board's frame, pulled toward this camera.
    const overlay = new THREE.Group();
    overlay.matrixAutoUpdate = false;
    scene.updateMatrixWorld(true);
    electricalEmphasisWorldMatrix({ frame, camera, target: overlay.matrix });
    scene.add(overlay);
    const shapes = createElectricalEmphasisShapes(document, frame.board);
    const read = async (netIds: readonly ElectricalNetId[]): Promise<Uint8Array<ArrayBuffer>> => {
      overlay.clear();
      const meshes = createElectricalEmphasisMeshes({
        shapes,
        frame,
        state: {
          highlightedNetIds: netIds,
          selectedFeatureId: undefined,
          hoveredFeatureId: undefined,
        },
        materials,
      });
      if (meshes.length > 0) {
        overlay.add(...meshes);
      }
      scene.updateMatrixWorld(true);
      const pixels = await drawTo(scene, camera);
      for (const mesh of meshes) {
        mesh.geometry.dispose();
      }
      return pixels;
    };
    const pixel = (pixels: Uint8Array<ArrayBuffer>, point: THREE.Vector3): string => {
      const [column, row] = pixelOf(camera, point);
      // A colour target reads back bottom row first on both backends here.
      const y = height - 1 - row;
      const index = (y * width + column) * 4;
      return pixels.slice(index, index + 3).join(',');
    };
    const plain = await read([]);
    const lit = await read([pad.net!]);
    // The part's top face over the pad, and bare copper of the same net elsewhere (a trace's midpoint not under the part).
    const partTop = worldAt(frame, at, frame.top + 1);
    const bare = document.traces
      .filter((trace) => trace.net === pad.net && outerCopperLayers(frame.board, 'top').includes(trace.layer))
      .map(
        (trace): ElectricalPoint => [
          (trace.points[0]! + trace.points[2]!) / 2,
          (trace.points[1]! + trace.points[3]!) / 2,
        ],
      )
      .find(([x, y]) => Math.abs(x - at[0]) > 2 || Math.abs(y - at[1]) > 2);
    expect(bare).toBeDefined();
    const bareWorld = worldAt(frame, bare!, frame.top);

    // The part is what is drawn there, not the board under it.
    expect(pixel(plain, partTop)).not.toBe(pixel(plain, bareWorld));
    expect(pixel(lit, partTop)).toBe(pixel(plain, partTop));
    expect(pixel(lit, bareWorld)).not.toBe(pixel(plain, bareWorld));

    node.remove(part);
    scene.remove(overlay);
    part.geometry.dispose();
    (part.material as THREE.Material).dispose();
    for (const material of Object.values(materials)) {
      material.dispose();
    }
  });
});
