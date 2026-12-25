import '#test/browser.css';
/*
 * The table view against the mesh view (BRep WGSL blueprint, W42) in the production viewer: one build as its glTF and as
 * its table, one camera. The ids under a grid of pixels (A4), the edge lines (A5), and hover and selection through real
 * pointer events, which must reach the same state and compile nothing (A3). Then the measure tool on a table: its numbers
 * against the kernel's, with no kernel run, and none left when a preview or another table takes the screen.
 */
import { cleanup, render } from '@testing-library/react';
import { useFrame } from '@react-three/fiber';
import type { RootState } from '@react-three/fiber';
import type { ComponentProps, ReactNode } from 'react';
import { DoubleSide, Raycaster, Vector2, Vector3 } from 'three';
import type {
  BufferGeometry,
  InterleavedBufferAttribute,
  Intersection,
  Matrix4,
  Mesh,
  Object3D,
  OrthographicCamera,
} from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { createActor, createAsyncLogic } from 'xstate';
import { afterAll, afterEach, describe, expect, inject, it, vi } from 'vitest';
import { commands } from 'vitest/browser';
import { planPreview } from '@taucad/scalar-core';
import {
  brepTableMediaType,
  intersectRay,
  readFaceTable,
  readParametricArtifact,
  writeFaceTable,
  writeParametricArtifact,
} from '@taucad/brep-table-core';
import type { FaceTable } from '@taucad/brep-table-core';
import type { KnownArtifact } from '@taucad/runtime';
import { KeyboardProvider } from '@taucad/ui/components/keyboard';
import {
  captureRendererOutput,
  createRendererOutputCanvas,
  disposeRendererOutput,
  installRendererOutput,
} from '@taucad/runtime-testing/browser/three-renderer-output';
import { CadViewer } from '#cad/cad-viewer.jsx';
import { defaultViewerEnvironment, ViewerEnvironmentProvider } from '#environment/viewer-environment.jsx';
import { createBrepTableComponents } from '#graphics/metadata/brep-table-component-manifest.js';
import { ExactMeasurementProvider } from '#graphics/three/react/exact-measurement.jsx';
import { createBrepTablePreviewSource } from '#graphics/three/materials/brep-table-preview-source.js';
import type { ExactOccurrenceDistance } from '#graphics/three/react/exact-measurement.jsx';
import type * as tableMeshModule from '#graphics/three/react/brep-table-mesh.jsx';
import { getBrepTablePick } from '#graphics/three/react/use-brep-table-interaction.js';
import { isPendingModelPick } from '#graphics/three/react/gltf-mesh.jsx';
import type * as threeContextModule from '#graphics/three/three-context.jsx';
import type { ThreeProvider } from '#graphics/three/three-context.jsx';
import type * as rendererModule from '#graphics/three/renderer.js';
import type { MeasurementOperation } from '#constants/measurement.types.js';
import { sceneTag } from '#graphics/three/utils/scene-tags.js';
import { getModelComponentIdInHierarchy } from '#graphics/three/utils/model-component-owner.js';
import { setRaycasterFromCamera } from '#graphics/three/utils/raycaster-from-camera.js';
import { GraphicsProvider } from '#hooks/use-graphics.jsx';
import { graphicsMachine } from '#machines/graphics.machine.js';
import { deriveModelInteractionUnitId, getModelInteractionUnitState } from '#machines/model-interaction.machine.js';

let state: RootState | undefined;
let frames = 0;
let captureFrame: (() => Promise<void>) | undefined;

vi.mock('#graphics/three/renderer.js', async (importOriginal) => {
  const actual = await importOriginal<typeof rendererModule>();
  return {
    ...actual,
    createRenderer: async (...args: Parameters<typeof actual.createRenderer>) => {
      const renderer = await actual.createRenderer(...args);
      installRendererOutput(renderer, inject('webGpuProfile'));
      return renderer;
    },
  };
});

function FrameProbe(): undefined {
  useFrame((current) => {
    state = current;
    frames += 1;
    const requested = captureFrame;
    captureFrame = undefined;
    if (requested) {
      void requested();
    }
  }, 4);
  return undefined;
}

vi.mock('#graphics/three/three-context.jsx', async (importOriginal) => {
  const actual = await importOriginal<typeof threeContextModule>();
  return {
    ...actual,
    ThreeProvider: (props: ComponentProps<typeof ThreeProvider>): ReactNode => (
      <actual.ThreeProvider {...props}>
        {props.children}
        <FrameProbe />
      </actual.ThreeProvider>
    ),
  };
});

// The host's drag feeds the viewer's own preview (W43); the tests hand the table view a source of theirs.
const preview = createBrepTablePreviewSource();
vi.mock('#graphics/three/react/brep-table-mesh.jsx', async (importOriginal) => {
  const actual = await importOriginal<typeof tableMeshModule>();
  return {
    ...actual,
    BrepTableMesh: (props: ComponentProps<typeof actual.BrepTableMesh>): ReactNode => (
      <actual.BrepTableMesh {...props} preview={preview} />
    ),
  };
});

const [width, height] = [512, 384];
const sourceFile = 'main.ts';
const unitId = deriveModelInteractionUnitId({ sourceFile });
const isEvidenceKept = inject('brepPresenterEvidence') === true;

type PreviewStep = Parameters<typeof preview.show>[0]['plan'];

const actors: Array<Readonly<{ stop: () => unknown }>> = [];

afterEach(async () => {
  for (const actor of actors.splice(0)) {
    actor.stop();
  }
  if (state) {
    await disposeRendererOutput(state.gl);
  }
  cleanup();
  state = undefined;
  frames = 0;
});

const evidence: Record<string, unknown> = {};
afterAll(async () => {
  if (isEvidenceKept) {
    await commands.writeFile(
      '../../out/test-results/brep-table-interaction/results.json',
      JSON.stringify(evidence, undefined, 2),
    );
  }
});

const benchFixtures = 'src/bench/brep-gh/fixtures/';
const coreFixtures = '../core/brep-table/src/fixtures/';
const measuredFixtures = 'src/graphics/three/materials/fixtures/';
const previewFixtures = 'src/graphics/three/materials/brep-table-fixtures/';

const readFixture = async (path: string): Promise<Uint8Array<ArrayBuffer>> => {
  const hex = await commands.readFile(path, 'hex');
  const gz = Uint8Array.from({ length: hex.length / 2 }, (_, index) =>
    Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16),
  );
  const stream = new Blob([gz]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
};

/** A glTF with its authored transparency off: opacity is not in the table view yet, and lines show through glass. */
const opaque = (glb: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> => {
  const bytes = new Uint8Array(glb);
  const length = new DataView(bytes.buffer).getUint32(12, true);
  const chunk = bytes.subarray(20, 20 + length);
  const json = new TextDecoder().decode(chunk).replaceAll(',"alphaMode":"BLEND"', (match) => ' '.repeat(match.length));
  chunk.set(new TextEncoder().encode(json));
  return bytes;
};

/** `other` is another build's table, for the same view to go on to. */
type Models = Readonly<{
  mesh?: Uint8Array<ArrayBuffer>;
  table: Uint8Array<ArrayBuffer>;
  other?: Uint8Array<ArrayBuffer>;
}>;

const benchModel = async (model: string): Promise<Models> => ({
  mesh: opaque(await readFixture(`${benchFixtures}${model}.glb.gz`)),
  table: await readFixture(`${benchFixtures}${model}.table.bin.gz`),
});

const tableOf = (bytes: Uint8Array<ArrayBuffer>): FaceTable => {
  const parametric = readParametricArtifact(bytes);
  if (parametric.ok) {
    return parametric.value.table;
  }
  const read = readFaceTable(bytes);
  if (!read.ok) {
    throw new Error(read.issues[0].code);
  }
  return read.value;
};

type ViewKind = 'mesh' | 'table';
type ShownKind = ViewKind | 'other';
type Shown = Readonly<{ kind: ShownKind; enableLines?: boolean }>;

/** The host's exact distance query, which runs the kernel. */
const measureInKernel = vi.fn<ExactOccurrenceDistance>();

const requireState = (): RootState => {
  if (!state) {
    throw new Error('The viewer has not rendered a frame');
  }
  return state;
};

type DeviceLike = Readonly<{ queue: Readonly<{ onSubmittedWorkDone: () => Promise<void> }> }>;

const deviceOf = (): DeviceLike => (requireState().gl as unknown as { backend: { device: DeviceLike } }).backend.device;

/** Draws one more frame and waits for the work it submitted. */
const drawFrame = async (): Promise<void> => {
  const before = frames;
  requireState().invalidate();
  await vi.waitFor(
    () => {
      expect(frames).toBeGreaterThan(before);
    },
    { timeout: 60_000, interval: 4 },
  );
  await deviceOf().queue.onSubmittedWorkDone();
};
/**
 * Draws until a change is on screen: a frame, and for another model as many more as its warm-up and framing move the
 * camera. A frame takes a software adapter over a second, so none is drawn to be safe.
 */
const settle = async (isNewModel: boolean): Promise<void> => {
  const poseOf = (): string => {
    const { camera } = requireState();
    return [...camera.matrixWorld.elements, ...camera.projectionMatrix.elements].join(',');
  };
  if (!isNewModel) {
    await drawFrame();
    return;
  }
  let pose: string | undefined;
  while (pose !== poseOf()) {
    pose = poseOf();
    // oxlint-disable-next-line no-await-in-loop -- One frame after another.
    await drawFrame();
  }
};

/** The pose a table is looked at from. */
const poseOf = (table: Uint8Array<ArrayBuffer>) => {
  type Triple = [number, number, number];
  const [x0, y0, z0, x1, y1, z1] = tableOf(table).header.bounds.map((millimetres) => millimetres / 1000) as [
    ...Triple,
    ...Triple,
  ];
  return {
    target: [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2] as Triple,
    direction: [0.55, -0.65, 0.5] as Triple,
    up: [0, 0, 1] as Triple,
    verticalSpan: Math.hypot(x1 - x0, y1 - y0, z1 - z0) * 1.05,
    perspectiveZoom: 1,
  };
};

const mountViewer = async (
  bytes: Models,
  { fov, colorScheme = 'light' }: Readonly<{ fov: number; colorScheme?: 'light' | 'dark' }>,
) => {
  document.documentElement.classList.toggle('dark', colorScheme === 'dark');
  const actor = createActor(
    graphicsMachine.provide({ actors: { probeWebGpu: createAsyncLogic({ run: async () => true }) } }),
    {
      input: {
        enableShadows: false,
        // A pose of its own: the default one is fitted to the bounds, which the two views measure a little apart.
        camera: {
          cameraFovAngle: fov,
          cameraView: { ...poseOf(bytes.table), frameId: 'tau:root' },
        },
      },
    },
  ).start();
  actors.push(actor);
  await vi.waitFor(() => {
    expect(actor.getSnapshot().context.webGpuAvailable).toBe(true);
  });
  const artifacts: Readonly<Record<ShownKind, KnownArtifact>> = {
    mesh: { mimeType: 'model/gltf-binary', content: bytes.mesh! },
    table: { mimeType: brepTableMediaType, content: bytes.table },
    other: { mimeType: brepTableMediaType, content: bytes.other! },
  };
  const viewerOf = ({ kind, enableLines = true }: Shown): React.JSX.Element => (
    <div style={{ width, height, position: 'relative' }}>
      <ViewerEnvironmentProvider value={{ ...defaultViewerEnvironment, colorScheme, graphicsBackend: 'webgpu' }}>
        <KeyboardProvider>
          <GraphicsProvider graphicsRef={actor}>
            <ExactMeasurementProvider measure={measureInKernel}>
              <CadViewer
                enableGrid={false}
                enableAxes={false}
                enableGizmo={false}
                enableLines={enableLines}
                artifact={artifacts[kind]}
                artifactHash={kind}
                sourceFile={sourceFile}
              />
            </ExactMeasurementProvider>
          </GraphicsProvider>
        </KeyboardProvider>
      </ViewerEnvironmentProvider>
    </div>
  );
  let view: ReturnType<typeof render> | undefined;
  let kind: ShownKind | undefined;
  return {
    actor,
    unit: () =>
      getModelInteractionUnitState(actor.getSnapshot().context.modelInteractionRef.getSnapshot().context, unitId),
    async show(next: Shown): Promise<void> {
      const isNewKind = kind !== next.kind;
      if (isNewKind) {
        kind = next.kind;
        actor.send({ type: 'updateArtifact', artifact: artifacts[kind], hash: kind, sourceFile });
      }
      if (view === undefined) {
        view = render(viewerOf(next));
      } else {
        view.rerender(viewerOf(next));
      }
      await vi.waitFor(
        () => {
          state?.invalidate();
          expect(
            state?.scene.getObjectByName(kind === 'mesh' ? 'TauBrepTable' : 'TauBrepTablePresenter') === undefined,
          ).toBe(kind === 'mesh');
          expect(actor.getSnapshot().context.presentedManifest?.geometryHash).toBe(kind);
        },
        { timeout: 60_000, interval: 250 },
      );
      await deviceOf().queue.onSubmittedWorkDone();
      await settle(isNewKind);
    },
    stop(): void {
      actor.stop();
    },
  };
};

const capture = async (): Promise<Uint8ClampedArray> => {
  const done = Promise.withResolvers<Uint8ClampedArray>();
  captureFrame = async () => {
    try {
      done.resolve(await captureRendererOutput(requireState().gl));
    } catch (error) {
      done.reject(error);
    }
  };
  requireState().invalidate();
  return done.promise;
};

const saveCapture = async (name: string, pixels: Uint8ClampedArray): Promise<void> => {
  const canvas = createRendererOutputCanvas({ renderer: requireState().gl, pixels });
  await commands.writeFile(
    `../../out/test-results/brep-table-interaction/${name}.png`,
    canvas.toDataURL('image/png').split(',')[1]!,
    'base64',
  );
};

const pointerAt = (x: number, y: number): Vector2 => new Vector2((x / width) * 2 - 1, 1 - (y / height) * 2);

/** The object whose rays the model answers from the GPU pick. */
const pickRootOf = (kind: ViewKind): Object3D => {
  const { scene } = requireState();
  if (kind === 'table') {
    return scene.getObjectByName('TauBrepTable')!;
  }
  let root: Object3D | undefined;
  scene.traverse((object) => {
    if (root === undefined && object.type === 'Group' && Object.hasOwn(object, 'raycast')) {
      root = object;
    }
  });
  return root!;
};

/** The pixels of a grid, tile by tile: a pick pass reads the tile around the pixel that asked first, its centre. */
const gridOf = (step: number): ReadonlyArray<readonly [number, number]> => {
  const tile = 128;
  const pixels: Array<readonly [number, number]> = [];
  for (let top = 0; top < height; top += tile) {
    for (let left = 0; left < width; left += tile) {
      pixels.push([left + tile / 2, top + tile / 2]);
      for (let y = top + step / 2; y < top + tile; y += step) {
        for (let x = left + step / 2; x < left + tile; x += step) {
          pixels.push([x, y]);
        }
      }
    }
  }
  return pixels;
};

/** What the viewer answers a pointer ray with, once its pick has landed. */
const viewerPick = async (kind: ViewKind, x: number, y: number): Promise<Intersection | undefined> => {
  const root = pickRootOf(kind);
  const raycaster = new Raycaster();
  setRaycasterFromCamera(raycaster, pointerAt(x, y), requireState().camera);
  const deadline = performance.now() + 20_000;
  while (performance.now() < deadline) {
    const hits: Intersection[] = [];
    root.raycast(raycaster, hits);
    if (hits.length === 0 || !isPendingModelPick(hits[0]!)) {
      return hits[0];
    }
    // No frame is asked for: the pass comes by itself, and on a software adapter would wait for every frame before it.
    // oxlint-disable-next-line no-await-in-loop -- Until the pass is read back.
    await new Promise((resolve) => {
      requestAnimationFrame(resolve);
    });
  }
  throw new Error('The pick never landed');
};

type MeshFace = Readonly<{ componentId: string; faceId: number }>;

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

const idOf = (face: MeshFace | undefined): string =>
  face === undefined ? '' : `${face.componentId}/face:${face.faceId}`;

/** Which pixels change when the lines are shown: the lines on screen. */
const linePixels = (
  withLines: Uint8ClampedArray,
  without: Uint8ClampedArray,
  threshold: number,
): Uint8Array<ArrayBuffer> => {
  const lines = new Uint8Array(width * height);
  for (let index = 0; index < lines.length; index++) {
    const at = index * 4;
    lines[index] =
      Math.max(...[0, 1, 2].map((channel) => Math.abs(withLines[at + channel]! - without[at + channel]!))) > threshold
        ? 1
        : 0;
  }
  return lines;
};

/** How many of the marked pixels have a marked pixel of the other picture within 1 pixel. */
const covered = (
  lines: Uint8Array<ArrayBuffer>,
  others: Uint8Array<ArrayBuffer>,
): Readonly<{ pixels: number; share: number }> => {
  let [pixels, near] = [0, 0];
  for (const [index, isLine] of lines.entries()) {
    if (isLine === 0) {
      continue;
    }
    pixels += 1;
    const [x, y] = [index % width, Math.floor(index / width)];
    near += [-1, 0, 1].some((dy) =>
      [-1, 0, 1].some((dx) => x + dx >= 0 && x + dx < width && others[(y + dy) * width + x + dx] === 1),
    )
      ? 1
      : 0;
  }
  return { pixels, share: near / pixels };
};

/** What the device is asked to compile from now on, of the labels `isCounted` keeps. */
const countDevice = (
  isCounted: (label: string) => boolean = () => true,
): { shaderModules: number; pipelines: number } => {
  const device = deviceOf() as unknown as Record<string, unknown>;
  const counts = { shaderModules: 0, pipelines: 0 };
  for (const [method, key] of [
    ['createShaderModule', 'shaderModules'],
    ['createRenderPipeline', 'pipelines'],
    ['createRenderPipelineAsync', 'pipelines'],
    ['createComputePipeline', 'pipelines'],
  ] as const) {
    const original = device[method] as (...parameters: unknown[]) => unknown;
    device[method] = (...parameters: unknown[]): unknown => {
      const { label = '' } = parameters[0] as Readonly<{ label?: string }>;
      counts[key] += isCounted(label) ? 1 : 0;
      return original.apply(device, parameters);
    };
  }
  return counts;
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

/**
 * The table view's picks against `intersectRay` on a table, over the pixels inside a face. `named` has the components'
 * ids: a preview keeps those of the table it started from.
 */
const comparePicks = async (
  table: FaceTable,
  named = table,
): Promise<{ interior: number; components: ReadonlySet<string>; wrong: readonly string[] }> => {
  const { componentIds } = createBrepTableComponents(named, { sourceFile, geometryHash: 'table' });
  const toTable = pickRootOf('table').matrixWorld.clone().invert();
  const raycaster = new Raycaster();
  const idAt = (x: number, y: number): string => {
    setRaycasterFromCamera(raycaster, pointerAt(x, y), requireState().camera);
    const ray = raycaster.ray.clone().applyMatrix4(toTable);
    const hit = intersectRay(table, ray.origin.toArray(), ray.direction.toArray());
    if (hit === undefined) {
      return '';
    }
    return `${componentIds.get(hit.instance)}/face:${hit.face}`;
  };
  const components = new Set<string>();
  const wrong: string[] = [];
  let interior = 0;
  for (const [x, y] of gridOf(8)) {
    const id = idAt(x, y);
    if (![-1.5, 1.5].every((dy) => [-1.5, 1.5].every((dx) => idAt(x + dx, y + dy) === id))) {
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- One read-back at a time.
    const hit = await viewerPick('table', x, y);
    const picked = idOf(hit === undefined ? undefined : getBrepTablePick(hit));
    if (picked !== id) {
      wrong.push(`${x},${y}: ${picked} for ${id}`);
    }
    if (id !== '') {
      interior += 1;
      components.add(id.split('/')[0]!);
    }
  }
  return { interior, components, wrong };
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
    return new Vector2(((end.x + 1) * width) / 2, ((1 - end.y) * height) / 2);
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

const models = ['gridfinity-box', 'drinking-glass', 'helical-gear', 'six-axis-arm'] as const;
const cameras = [
  { camera: 'perspective', fov: 40 },
  { camera: 'orthographic', fov: 0 },
] as const;
const allCases = models.flatMap((model) => cameras.map((camera) => ({ model, ...camera })));
// The merge check draws each model once and both cameras; the evidence run draws all eight.
const cases = isEvidenceKept ? allCases : allCases.filter((_, index) => index % 4 === 0 || index % 4 === 3);

/** A parametric build of the hollow box, a step of its parameters, and the kernel's own table there. */
const hollowBoxStep = async (): Promise<
  Readonly<{ content: Uint8Array<ArrayBuffer>; plan: PreviewStep; fresh: FaceTable }>
> => {
  const example = readParametricArtifact(await readFixture(`${previewFixtures}hollow-box.tpa0.gz`));
  if (!example.ok || example.value.capability !== 'traced') {
    throw new Error('no program');
  }
  // The example's program around the same build's table that carries edges.
  const { table: _table, structure: _structure, ...program } = example.value;
  const written = writeParametricArtifact({
    ...program,
    table: await readFixture(`${coreFixtures}tables/hollow-box.tft1.gz`),
  });
  if (!written.ok) {
    throw new Error(written.issues[0].code);
  }
  const manifest = JSON.parse(await commands.readFile(`${previewFixtures}manifest.json`)) as Record<
    string,
    ReadonlyArray<Readonly<{ file: string; values: Readonly<Record<string, number>> }>>
  >;
  const { file, values } = manifest['hollow-box']!.at(-1)!;
  const plan = planPreview(
    example.value,
    Object.fromEntries(Object.entries(values).map(([name, value]) => [`/${name}`, value])),
  );
  if (plan.lane !== 'program') {
    throw new Error('the kernel lane');
  }
  // The kernel's own table at those values.
  const fresh = tableOf(await readFixture(`${previewFixtures}${file}`));
  return { content: written.value, plan, fresh };
};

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

      const meshLines = linePixels(meshWith, meshWithout, 40);
      const tableLines = linePixels(tableWith, tableWithout, 24);
      const results = {
        interior,
        differing,
        mesh: covered(meshLines, tableLines),
        table: covered(tableLines, meshLines),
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
      viewer.stop();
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

/** A build of `count` of a table's first part, side by side. */
const rowOf = (table: FaceTable, count: number): Uint8Array<ArrayBuffer> => {
  const { build, parts, tolerance } = table.header;
  const { name, componentId, selector, closed, bounds } = parts[0]!;
  const step = (bounds[3] - bounds[0]) * 1.2;
  const written = writeFaceTable({
    build,
    parts: [
      {
        name,
        componentId,
        selector,
        closed,
        material: 0,
        sections: {
          faces: table.words(0, 'faces'),
          surfaces: table.words(0, 'surfaces'),
          loops: table.words(0, 'loops'),
          curves: table.words(0, 'curves'),
          trimPoles: table.floats(0, 'trimPoles'),
        },
        tolerance: { surfaceFit: tolerance.surfaceFit, trimApproximation: tolerance.trimApproximation },
      },
    ],
    instances: Array.from({ length: count }, (_, index) => ({
      part: 0,
      transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, index * step, 0, 0],
    })),
    materials: [{ authored: true, colour: [0.7, 0.4, 0.2], opacity: 1, roughness: 0.5, metallic: 0 }],
  });
  if (!written.ok) {
    throw new Error(written.issues[0].code);
  }
  return written.value;
};

describe('a table in place of another in one renderer', () => {
  const benchTable = async (model: string): Promise<Uint8Array<ArrayBuffer>> => {
    const { table } = await benchModel(model);
    return table;
  };
  type Swap = Readonly<{ from: Uint8Array<ArrayBuffer>; to: Uint8Array<ArrayBuffer>; plan?: PreviewStep }>;
  const swaps: ReadonlyArray<Readonly<{ name: string; swapOf: () => Promise<Swap> }>> = [
    {
      name: 'a larger one',
      swapOf: async () => ({
        from: await benchTable('drinking-glass'),
        to: await benchTable('gridfinity-box'),
      }),
    },
    {
      name: 'one over 2 MB',
      swapOf: async () => ({
        from: await benchTable('drinking-glass'),
        to: await benchTable('step-planetary-gearbox'),
      }),
    },
    {
      // The build has more of the part than the one that was dragged, as after a count, so it needs larger buffers.
      name: 'the build after a parameter release',
      swapOf: async () => {
        const { content, plan, fresh } = await hollowBoxStep();
        return { from: content, to: rowOf(fresh, 5), plan };
      },
    },
  ];

  it.each(swaps)(
    'should draw $name as a fresh viewer does',
    async ({ name, swapOf }) => {
      const { from, to, plan } = await swapOf();
      const viewer = await mountViewer({ table: from, other: to }, { fov: 40 });
      await viewer.show({ kind: 'table' });
      if (plan !== undefined) {
        expect(preview.show({ content: from, plan })).toBe('drawn');
        await drawFrame();
      }
      const errors: string[] = [];
      (deviceOf() as unknown as EventTarget).addEventListener('uncapturederror', (event) => {
        errors.push((event as Event & Readonly<{ error: Readonly<{ message: string }> }>).error.message);
      });
      await viewer.show({ kind: 'other' });
      // The viewer keeps its camera over a change of model, and a fresh one frames its own.
      viewer.actor.getSnapshot().context.cameraRef.send({ type: 'poseObserved', source: 'input', ...poseOf(to) });
      await settle(true);
      const swapped = await capture();
      if (isEvidenceKept) {
        await saveCapture(`swap-to-${name.replaceAll(' ', '-')}`, swapped);
      }
      viewer.stop();
      preview.clear();
      await disposeRendererOutput(requireState().gl);
      cleanup();
      state = undefined;

      const fresh = await mountViewer({ table: to }, { fov: 40 });
      await fresh.show({ kind: 'table' });
      const wanted = await capture();
      fresh.stop();
      const differing = linePixels(swapped, wanted, 0).reduce((sum, pixel) => sum + pixel, 0);
      evidence[`swap to ${name}`] = { differing, errors: errors.length };
      console.info(`W42 swap to ${name} ${JSON.stringify({ differing, errors: errors.length, first: errors[0] })}`);
      expect(errors).toEqual([]);
      expect(differing).toBe(0);
    },
    300_000,
  );
});
