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
  PerspectiveCamera,
  Ray,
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
import type * as silhouetteModule from '#graphics/three/materials/model-emphasis-silhouette.node.js';
import { boxesModel } from '#graphics/three/materials/brep-table.test-utils.js';
import type { ModelBox } from '#graphics/three/materials/brep-table.test-utils.js';
import { matcapMaterial } from '#graphics/three/materials/matcap-material.js';
import type { ExactOccurrenceDistance } from '#graphics/three/react/exact-measurement.jsx';
import type * as tableMeshModule from '#graphics/three/react/brep-table-mesh.jsx';
import { getBrepTablePick } from '#graphics/three/react/use-brep-table-interaction.js';
import { isPendingModelPick } from '#graphics/three/react/gltf-mesh.jsx';
import type * as threeContextModule from '#graphics/three/three-context.jsx';
import type { ThreeProvider } from '#graphics/three/three-context.jsx';
import type * as stencilCapsModule from '#graphics/three/utils/section-stencil-caps.js';
import type * as rendererModule from '#graphics/three/renderer.js';
import type { MeasurementOperation } from '#constants/measurement.types.js';
import { sceneTag } from '#graphics/three/utils/scene-tags.js';
import { getModelComponentIdInHierarchy } from '#graphics/three/utils/model-component-owner.js';
import { setRaycasterFromCamera } from '#graphics/three/utils/raycaster-from-camera.js';
import { GraphicsProvider } from '#hooks/use-graphics.jsx';
import { isSectionRemoved, resolveSectionPieces } from '#graphics/section-cuts.js';
import type { SectionCutValues, SectionPiece } from '#graphics/section-cuts.js';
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

// The caps the viewer draws, in a flat colour of a part's own when a test measures which pixels are capped.
const capView = { isFlat: false, isHidden: false };
const capPalette = [0xff_00_ff, 0x00_ff_00, 0x00_ff_ff, 0xff_ff_00, 0x00_00_ff, 0xff_00_00] as const;
vi.mock('#graphics/three/utils/section-stencil-caps.js', async (importOriginal) => {
  const actual = await importOriginal<typeof stencilCapsModule>();
  return {
    ...actual,
    createSectionStencilCaps: (...parameters: Parameters<typeof actual.createSectionStencilCaps>) => {
      const caps = actual.createSectionStencilCaps(...parameters);
      return {
        ...caps,
        render(renderer, frame) {
          return caps.render(
            renderer,
            capView.isFlat || capView.isHidden
              ? {
                  ...frame,
                  outlineWidthPixels: 0,
                  stripes: { ...frame.stripes, stripeWidth: 0 },
                  sources: capView.isHidden
                    ? []
                    : frame.sources.map((source, index) => ({
                        ...source,
                        tintHex: capPalette[index % capPalette.length]!,
                      })),
                }
              : frame,
          );
        },
      } satisfies ReturnType<typeof actual.createSectionStencilCaps>;
    },
  };
});

let [width, height] = [512, 384];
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

/** One build for both views. */
type Build = Readonly<{ mesh: Uint8Array<ArrayBuffer>; table: Uint8Array<ArrayBuffer> }>;

/**
 * A build whose glTF and table agree on what a part is made of, with some components made of a material that lets light
 * through. The bench tables were written with a part's colour alone, and call most parts open, which a producer's glTF
 * then draws two-sided.
 */
const agreed = ({ mesh, table }: Build, opacities: Readonly<Record<number, number>> | 'opaque' = {}): Build => {
  const read = readFaceTable(new Uint8Array(table));
  if (!read.ok) {
    throw new Error(read.issues[0].code);
  }
  const { value } = read;
  const length = new DataView(mesh.buffer).getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(mesh.subarray(20, 20 + length))) as {
    meshes: Array<{
      primitives: Array<{
        mode?: number;
        material: number;
      }>;
    }>;
    materials: Array<{
      alphaMode?: string;
      doubleSided?: boolean;
      pbrMetallicRoughness: { baseColorFactor?: number[]; roughnessFactor?: number; metallicFactor?: number };
    }>;
  };
  for (const [instance, { part }] of value.header.instances.entries()) {
    const primitive = json.meshes[instance]!.primitives.find(({ mode }) => (mode ?? 4) === 4)!;
    const material = structuredClone(json.materials[primitive.material]!);
    primitive.material = json.materials.length;
    json.materials.push(material);
    const { pbrMetallicRoughness: pbr } = material;
    const color = pbr.baseColorFactor ?? [1, 1, 1, 1];
    pbr.baseColorFactor = color;
    if (opacities === 'opaque') {
      material.alphaMode = 'OPAQUE';
    }
    const authored = material.alphaMode === 'BLEND' ? color[3]! : 1;
    const opacity = opacities === 'opaque' ? 1 : (opacities[instance] ?? authored);
    material.doubleSided = opacity < 1 || !value.header.parts[part]!.closed;
    if (opacity < 1) {
      color[3] = opacity;
      material.alphaMode = 'BLEND';
    }
    const record = [...color.slice(0, 3), opacity, pbr.roughnessFactor ?? 1, pbr.metallicFactor ?? 1];
    value.floats(-1, 'materials').set(record, value.words(part, 'faces')[6]! * 8);
  }
  const text = new TextEncoder().encode(JSON.stringify(json));
  const padded = new Uint8Array(Math.ceil(text.length / 4) * 4).fill(0x20);
  padded.set(text);
  const rest = mesh.subarray(20 + length);
  const glb = new Uint8Array(20 + padded.length + rest.length);
  glb.set(mesh.subarray(0, 20));
  glb.set(padded, 20);
  glb.set(rest, 20 + padded.length);
  const view = new DataView(glb.buffer);
  view.setUint32(8, glb.length, true);
  view.setUint32(12, padded.length, true);
  return { mesh: glb, table: value.bytes };
};

/** `other` is another build's table, for the same view to go on to. */
type Models = Readonly<{
  mesh?: Uint8Array<ArrayBuffer>;
  table: Uint8Array<ArrayBuffer>;
  other?: Uint8Array<ArrayBuffer>;
}>;

const benchModel = async (model: string, opacities?: Readonly<Record<number, number>> | 'opaque'): Promise<Build> =>
  agreed(
    {
      mesh: await readFixture(`${benchFixtures}${model}.glb.gz`),
      table: await readFixture(`${benchFixtures}${model}.table.bin.gz`),
    },
    opacities,
  );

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
type Shown = Readonly<{ kind: ShownKind; enableLines?: boolean; enableMatcap?: boolean }>;
type Triple = [number, number, number];
/** How a model is looked at: how much larger than framed, and what of it is in the middle, in table millimetres. */
type Look = Readonly<{ fov: number; zoom?: number; target?: Triple; direction?: Triple }>;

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
const poseOf = (bytes: Models, { zoom = 1, target, direction = [0.55, -0.65, 0.5] }: Look) => {
  const { bounds } = tableOf(bytes.table).header;
  const [low, high] = [bounds.slice(0, 3), bounds.slice(3)];
  const middle = target ?? low.map((value, axis) => (value + high[axis]!) / 2);
  return {
    target: middle.map((millimetres) => millimetres / 1000) as Triple,
    direction,
    up: [0, 0, 1] as Triple,
    verticalSpan: (Math.hypot(...low.map((value, axis) => high[axis]! - value)) / 1000) * (1.05 / zoom),
    perspectiveZoom: 1,
  };
};

const mountViewer = async (
  bytes: Models,
  { colorScheme = 'light', ...look }: Look & Readonly<{ colorScheme?: 'light' | 'dark' }>,
) => {
  document.documentElement.classList.toggle('dark', colorScheme === 'dark');
  const actor = createActor(
    graphicsMachine.provide({ actors: { probeWebGpu: createAsyncLogic({ run: async () => true }) } }),
    {
      input: {
        enableShadows: false,
        // A pose of its own: the default one is fitted to the bounds, which the two views measure a little apart.
        camera: {
          cameraFovAngle: look.fov,
          cameraView: { ...poseOf(bytes, look), frameId: 'tau:root' },
        },
      },
    },
  ).start();
  actors.push(actor);
  await vi.waitFor(() => {
    expect(actor.getSnapshot().context.webGpuAvailable).toBe(true);
  });
  const artifactsOf = (models: Models): Record<ShownKind, KnownArtifact> => ({
    mesh: { mimeType: 'model/gltf-binary', content: models.mesh! },
    table: { mimeType: brepTableMediaType, content: models.table },
    other: { mimeType: brepTableMediaType, content: models.other! },
  });
  let models = bytes;
  let artifacts = artifactsOf(bytes);
  let loads = 0;
  const hashOf = (kind: ShownKind): string => (loads === 0 ? kind : `${kind}-${loads}`);
  const viewerOf = ({ kind, enableLines = true, enableMatcap = false }: Shown): React.JSX.Element => (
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
                enableMatcap={enableMatcap}
                artifact={artifacts[kind]}
                artifactHash={hashOf(kind)}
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
    /** Shows another model, in the renderer and with the programs of the last one. */
    async load(next: Models, shown: Shown): Promise<void> {
      models = next;
      artifacts = artifactsOf(next);
      loads += 1;
      kind = undefined;
      await this.show(shown);
    },
    async look(at: Look): Promise<void> {
      const { cameraRef } = actor.getSnapshot().context;
      cameraRef.send({ type: 'poseObserved', source: 'input', ...poseOf(models, at) });
      cameraRef.send({ type: 'setVerticalFieldOfView', verticalFieldOfView: at.fov });
      await settle(true);
    },
    unit: () =>
      getModelInteractionUnitState(actor.getSnapshot().context.modelInteractionRef.getSnapshot().context, unitId),
    async show(next: Shown): Promise<void> {
      const isNewKind = kind !== next.kind;
      if (isNewKind) {
        kind = next.kind;
        actor.send({ type: 'updateArtifact', artifact: artifacts[kind], hash: hashOf(kind), sourceFile });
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
          expect(actor.getSnapshot().context.presentedManifest?.geometryHash).toBe(hashOf(kind!));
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
  const columns = width;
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
 * ids: a preview keeps those of the table it started from. Past `pieces`, what a section removes, the ray goes on.
 */
const comparePicks = async (
  table: FaceTable,
  named = table,
  pieces: readonly SectionPiece[] = [],
): Promise<{ interior: number; components: ReadonlySet<string>; wrong: readonly string[] }> => {
  const { componentIds } = createBrepTableComponents(named, { sourceFile, geometryHash: 'table' });
  const toTable = pickRootOf('table').matrixWorld.clone().invert();
  const raycaster = new Raycaster();
  const idAt = (x: number, y: number): string => {
    setRaycasterFromCamera(raycaster, pointerAt(x, y), requireState().camera);
    const ray = raycaster.ray.clone().applyMatrix4(toTable);
    for (;;) {
      const hit = intersectRay(table, ray.origin.toArray(), ray.direction.toArray());
      if (hit === undefined) {
        return '';
      }
      const [px, py, pz] = ray.at(hit.t, new Vector3()).divideScalar(1000).toArray();
      if (!isSectionRemoved([px, py, pz], pieces)) {
        return `${componentIds.get(hit.instance)}/face:${hit.face}`;
      }
      ray.recast(hit.t + 1e-5);
    }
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
  const [stepX, stepY] = [4, width * 4];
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

/**
 * Three nested boxes and two that overlap, at two opacities, and an opaque box in the innermost. Their faces are flat, so
 * the opaque pictures agree and a wrong order of blending has nothing to hide behind.
 */
const boxes: readonly ModelBox[] = [
  { name: 'outer', min: [0, 0, 0], max: [60, 50, 40], colour: [0.8, 0.1, 0.1], opacity: 0.35 },
  { name: 'middle', min: [8, 6, 6], max: [50, 42, 34], colour: [0.1, 0.7, 0.2], opacity: 0.6 },
  { name: 'inner', min: [14, 12, 10], max: [42, 36, 30], colour: [0.1, 0.2, 0.8], opacity: 0.35 },
  { name: 'solid', min: [20, 18, 14], max: [34, 30, 24], colour: [0.8, 0.7, 0.1], opacity: 1 },
  { name: 'left', min: [70, 0, 0], max: [100, 30, 30], colour: [0.7, 0.1, 0.6], opacity: 0.6 },
  { name: 'right', min: [86, 12, 8], max: [118, 44, 36], colour: [0.1, 0.6, 0.7], opacity: 0.35 },
];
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

/**
 * The bench writer said nothing of closed parts, and every part of these builds is a closed solid: the table says so, in
 * the header and in the part's directory, as a producer's does.
 */
const closedBuild = async (model: string): Promise<Build> => {
  const { mesh, table } = await benchModel(model);
  const bytes = new Uint8Array(table);
  const text = new TextDecoder('latin1').decode(bytes);
  for (let at = text.indexOf('"closed":false'); at !== -1; at = text.indexOf('"closed":false', at + 1)) {
    bytes.set(new TextEncoder().encode('"closed": true'), at);
  }
  const { header, surfaceBlock } = tableOf(new Uint8Array(table));
  const words = new Uint32Array(bytes.buffer, surfaceBlock.byteOffset, 16 + 16 * header.parts.length);
  for (const part of header.parts.keys()) {
    words[16 + 16 * part + 11] = 1;
  }
  return { mesh, table: bytes };
};

/** Which pixels wear a cap, by the colour each part's caps are drawn flat in: 0 for none. */
const capOf = (pixels: Uint8ClampedArray): Uint8Array<ArrayBuffer> => {
  // oxlint-disable no-bitwise -- A colour's channels.
  const caps = new Uint8Array(width * height);
  for (let pixel = 0; pixel < caps.length; pixel++) {
    const [r, g, b] = pixels.subarray(pixel * 4, pixel * 4 + 3);
    // An overlay's line may lie over a cap, faintly.
    caps[pixel] =
      capPalette.findIndex((colour) =>
        [colour >> 16, (colour >> 8) & 255, colour & 255].every(
          (value, at) => Math.abs(value - [r!, g!, b!][at]!) <= 40,
        ),
      ) + 1;
  }
  // oxlint-enable no-bitwise
  return caps;
};
const capped = (caps: Uint8Array<ArrayBuffer>): number => caps.reduce((sum, cap) => sum + (cap > 0 ? 1 : 0), 0);

/** How two caps differ: a hole is a pixel the table leaves open whose 8 neighbours the mesh caps, a stray the reverse. */
const compareCaps = (mesh: Uint8Array<ArrayBuffer>, table: Uint8Array<ArrayBuffer>) => {
  const around = [-1, 0, 1].flatMap((dy) => [-1, 0, 1].map((dx) => dy * width + dx));
  let [differing, holes, strays] = [0, 0, 0];
  for (let pixel = 0; pixel < mesh.length; pixel++) {
    if (mesh[pixel] === table[pixel]) {
      continue;
    }
    differing += 1;
    holes += table[pixel] === 0 && around.every((step) => mesh[pixel + step]! > 0) ? 1 : 0;
    strays += around.every((step) => mesh[pixel + step] === 0) ? 1 : 0;
  }
  return { mesh: capped(mesh), table: capped(table), differing, share: differing / capped(mesh), holes, strays };
};

/** Draws until the cut on screen is committed and capped (a mesh's caps wait for its census), and reads the caps. */
const drawCaps = async (name?: string): Promise<Uint8Array<ArrayBuffer>> => {
  await vi.waitFor(
    async () => {
      await drawFrame();
      let completeness: Readonly<{ pendingSourceCount: number; admittedSourceCount: number }> | undefined;
      requireState().scene.traverse(({ userData }) => {
        completeness = (userData['sectionCapCompleteness'] as typeof completeness) ?? completeness;
      });
      expect(completeness?.admittedSourceCount).toBeGreaterThan(0);
      expect(completeness?.pendingSourceCount).toBe(0);
    },
    { timeout: 600_000, interval: 1 },
  );
  // The committed cut is drawn, and in the frame after it nothing has moved.
  if (isEvidenceKept && name !== undefined) {
    await saveCapture(`section-${name}`, await capture());
  }
  capView.isFlat = true;
  const flat = await capture();
  capView.isFlat = false;
  if (isEvidenceKept && name !== undefined) {
    await saveCapture(`section-${name}-flat`, flat);
  }
  return capOf(flat);
};

/** A table an instance, with the others hidden: where two parts touch, the reference answers one of the two hits. */
const instancesOf = (table: FaceTable): FaceTable[] => {
  const flags = table.words(-1, 'instances');
  const stride = flags.length / table.header.instances.length;
  return [...table.header.instances.keys()]
    .filter((instance) => flags[instance * stride + 1] === 0)
    .map((shown) => {
      const alone = flags.map((word, at) => (at % stride === 1 && at !== shown * stride + 1 ? 1 : word));
      return {
        ...table,
        words: (part, section) => (part === -1 && section === 'instances' ? alone : table.words(part, section)),
      };
    });
};

/** Whether the solid of a table's one instance holds a point, by the CPU reference's crossings of a ray from it. */
const isInstanceAt = (table: FaceTable, at: Vector3): boolean => {
  const along = new Vector3(0.531, 0.6173, 0.5805).normalize();
  const from = at.clone();
  let isInside = false;
  for (;;) {
    const hit = intersectRay(table, from.toArray(), along.toArray());
    if (hit === undefined) {
      return isInside;
    }
    isInside = !isInside;
    from.addScaledVector(along, hit.t + 1e-6);
  }
};

/** Where a ray is in what the pieces remove, in its order and without overlaps. */
const removedAlong = ({ origin, direction }: Ray, pieces: readonly SectionPiece[]): Array<[number, number]> => {
  const spans = pieces.flatMap(({ halfSpaces }): Array<[number, number]> => {
    let [from, to] = [0, Infinity];
    for (const { normal, constant } of halfSpaces) {
      const [past, rate] = [
        new Vector3(...normal).dot(origin) - constant * 1000,
        new Vector3(...normal).dot(direction),
      ];
      // Past the plane from there on, or up to there.
      [from, to] = rate > 0 ? [Math.max(from, -past / rate), to] : [from, Math.min(to, -past / rate)];
    }
    return from < to ? [[from, to]] : [];
  });
  const merged: Array<[number, number]> = [];
  for (const [from, to] of spans.sort(([a], [b]) => a - b)) {
    const last = merged.at(-1);
    if (last !== undefined && from <= last[1]) {
      last[1] = Math.max(last[1], to);
    } else {
      merged.push([from, to]);
    }
  }
  return merged;
};

/** Whether a ray shows a cap: it leaves what the section removes into the solid, with no surface kept in front. */
const isCapAlong = (
  { table, instances }: Readonly<{ table: FaceTable; instances: readonly FaceTable[] }>,
  ray: Ray,
  pieces: readonly SectionPiece[],
): boolean => {
  let from = 0;
  for (const [start, end] of removedAlong(ray, pieces)) {
    const hit = intersectRay(table, ray.at(from, new Vector3()).toArray(), ray.direction.toArray());
    if (end === Infinity || (hit !== undefined && from + hit.t < start)) {
      return false;
    }
    if (instances.some((instance) => isInstanceAt(instance, ray.at(end, new Vector3())))) {
      return true;
    }
    from = end;
  }
  return false;
};

/** Of the pixels whose caps differ, how many each view has wrong by the CPU reference on the pixel's ray. */
const judge = (
  { mesh, table }: Readonly<Record<ViewKind, Uint8Array<ArrayBuffer>>>,
  shown: FaceTable,
  pieces: readonly SectionPiece[],
): Readonly<{ meshWrong: number; tableWrong: number; at: readonly string[] }> => {
  const toTable = pickRootOf('table').matrixWorld.clone().invert();
  const raycaster = new Raycaster();
  const reference = { table: shown, instances: instancesOf(shown) };
  let meshWrong = 0;
  const at: string[] = [];
  for (const [pixel, cap] of mesh.entries()) {
    if (cap !== table[pixel]) {
      const [x, y] = [pixel % width, Math.floor(pixel / width)];
      setRaycasterFromCamera(raycaster, pointerAt(x + 0.5, y + 0.5), requireState().camera);
      const isCap = isCapAlong(reference, raycaster.ray.clone().applyMatrix4(toTable), pieces);
      meshWrong += cap > 0 === isCap ? 0 : 1;
      if (table[pixel]! > 0 !== isCap) {
        at.push(`${x},${y}:${cap}/${table[pixel]}`);
      }
    }
  }
  return { meshWrong, tableWrong: at.length, at: at.slice(0, 20) };
};

/** How many pixels of a table's caps the CPU reference has otherwise, of every pixel of the canvas. */
const judgeAll = (caps: Uint8Array<ArrayBuffer>, shown: FaceTable, pieces: readonly SectionPiece[]) => {
  // Against caps nobody drew, so that every pixel differs.
  const { tableWrong, at } = judge({ mesh: new Uint8Array(caps.length).fill(255), table: caps }, shown, pieces);
  return { table: capped(caps), tableWrong, at };
};

const plane = (axes: 'xy' | 'xz' | 'yz', millimetres: number, isFlipped = false): SectionCutValues => ({
  kind: 'plane',
  plane: axes,
  offset: millimetres / 1000,
  isFlipped,
});
const cutaway = (start: number, sweep: number, origin: Triple = [0, 0, 0]): SectionCutValues => ({
  kind: 'revolution',
  axis: 'z',
  origin: origin.map((millimetres) => millimetres / 1000) as Triple,
  start,
  sweep,
});
const piecesOf = (cuts: readonly SectionCutValues[]): SectionPiece[] =>
  resolveSectionPieces(cuts.map((cut, index) => ({ ...cut, id: String(index) })));
type Viewer = Awaited<ReturnType<typeof mountViewer>>;
const cutBy = (viewer: Viewer, cuts: readonly SectionCutValues[]): void => {
  viewer.actor.send({ type: 'adoptSectionView', section: { active: cuts.length > 0, cuts: [...cuts] } });
};

type SectionCase = Look & Readonly<{ name: string; model: string; cuts: readonly SectionCutValues[]; wall?: 'thin' }>;
/** Thin: the thinnest wall cut is under 8 pixels, where the two views' edges are most of what differs. */
const sectionCases: readonly SectionCase[] = [
  { name: 'box', model: 'gridfinity-box', cuts: [plane('yz', 0)], fov: 40, wall: 'thin' },
  { name: 'box near', model: 'gridfinity-box', cuts: [plane('yz', 0)], fov: 10, zoom: 5, target: [0, 18, 6] },
  // The eye is among the walls.
  { name: 'box from within', model: 'gridfinity-box', cuts: [plane('yz', 0)], fov: 40, zoom: 5, target: [0, 18, 6] },
  { name: 'arm x', model: 'six-axis-arm', cuts: [plane('yz', 150.5)], fov: 40 },
  { name: 'arm z', model: 'six-axis-arm', cuts: [plane('xy', 310)], fov: 40 },
  { name: 'arm quadrant', model: 'six-axis-arm', cuts: [cutaway(-90, 90)], fov: 40 },
  { name: 'arm orthographic', model: 'six-axis-arm', cuts: [plane('xz', 8, true)], fov: 0 },
  { name: 'glass', model: 'drinking-glass', cuts: [plane('yz', 0)], fov: 40, wall: 'thin' },
  { name: 'glass near', model: 'drinking-glass', cuts: [plane('yz', 0)], fov: 10, zoom: 4, target: [0, 25, 10] },
  { name: 'gear', model: 'helical-gear', cuts: [plane('xy', 0.013)], fov: 40, wall: 'thin' },
  { name: 'gear near', model: 'helical-gear', cuts: [plane('xy', 0.013)], fov: 10, zoom: 2.5, target: [15, -12, 0] },
  { name: 'gear orthographic', model: 'helical-gear', cuts: [plane('yz', 0.013)], fov: 0 },
  {
    name: 'gear, eight pieces',
    model: 'helical-gear',
    cuts: [
      cutaway(-145, 190),
      cutaway(-140, 185, [1, 1, 0]),
      cutaway(-150, 195, [-1, 0, 0]),
      cutaway(-147, 200, [0, -1, 0]),
    ],
    fov: 40,
  },
  // The eye is within the bounds of a part that is cut.
  { name: 'arm from within', model: 'six-axis-arm', cuts: [plane('yz', 0)], fov: 40, zoom: 8 },
  { name: 'arm low from within', model: 'six-axis-arm', cuts: [plane('yz', 0)], fov: 40, zoom: 5, target: [0, 0, 60] },
  {
    name: 'arm high from within',
    model: 'six-axis-arm',
    cuts: [plane('yz', 0)],
    fov: 40,
    zoom: 5,
    target: [0, 0, 300],
  },
  { name: 'gear from within', model: 'helical-gear', cuts: [plane('xy', 0.013)], fov: 40, zoom: 4 },
  { name: 'glass from within', model: 'drinking-glass', cuts: [plane('yz', 0)], fov: 40, zoom: 4, target: [0, 20, 10] },
];

describe('a section of the table view', () => {
  it.runIf(isEvidenceKept).each(['gridfinity-box', 'six-axis-arm', 'drinking-glass', 'helical-gear'])(
    'should cap %s as the mesh view does (A6)',
    async (model) => {
      const build = await closedBuild(model);
      const cases = sectionCases.filter((one) => one.model === model);
      // The size of S7's comparison, which the bound is from.
      [width, height] = [1024, 768];
      const viewer = await mountViewer(build, cases[0]!);
      const meshCaps = new Map<string, Uint8Array<ArrayBuffer>>();
      const failed: string[] = [];
      for (const kind of ['mesh', 'table'] as const) {
        // oxlint-disable no-await-in-loop -- One view after the other.
        cutBy(viewer, []);
        // Without the edge lines, which cross the caps and tint them.
        await viewer.show({ kind, enableLines: false });
        for (const { name, cuts, wall = 'thick', ...look } of cases) {
          await viewer.look(look);
          cutBy(viewer, cuts);
          const caps = await drawCaps(`${name.replaceAll(/[ ,]+/g, '-')}-${kind}`);
          if (kind === 'mesh') {
            meshCaps.set(name, caps);
            continue;
          }
          const mesh = meshCaps.get(name)!;
          const result = {
            wall,
            ...compareCaps(mesh, caps),
            ...judge({ mesh, table: caps }, tableOf(build.table), piecesOf(cuts)),
          };
          evidence[`section caps ${name}`] = result;
          console.info(`W42-3 ${name} ${JSON.stringify(result)}`);
          // The reference says which view is wrong: the table's in at most one pixel of a thousand, at any wall. `share`
          // counts what the mesh's facets have wrong, too, so over a hundredth of it needs a cause and is no failure.
          if (result.mesh < 500 || result.holes > 0 || result.tableWrong / result.mesh > 0.001) {
            failed.push(name);
          }
        }
        // oxlint-enable no-await-in-loop
      }
      [width, height] = [512, 384];
      viewer.stop();
      expect(failed).toEqual([]);
    },
    // The glass near takes the software adapter most of an hour.
    5_400_000,
  );

  it('should cut, cap and pick as the section moves, and compile nothing for it (A3, A6)', async () => {
    const build = await closedBuild('gridfinity-box');
    // Small, for the software adapter; the walls of the corner in the middle are over 8 pixels.
    [width, height] = [128, 128];
    const near = { fov: 10, zoom: 10, target: [0, 18, 6] } satisfies Look;
    const cuts = [plane('yz', 0)];
    const viewer = await mountViewer(build, near);
    await viewer.show({ kind: 'mesh' });
    cutBy(viewer, cuts);
    const mesh = await drawCaps();
    cutBy(viewer, []);

    await viewer.show({ kind: 'table' });
    const errors: string[] = [];
    (deviceOf() as unknown as EventTarget).addEventListener('uncapturederror', (event) => {
      errors.push((event as unknown as Readonly<{ error: Error }>).error.message);
    });
    const uncut = await capture();
    cutBy(viewer, cuts);
    const table = await drawCaps();
    const caps = { ...compareCaps(mesh, table), ...judge({ mesh, table }, tableOf(build.table), piecesOf(cuts)) };
    const compiled = countDevice();
    const picks = await comparePicks(tableOf(build.table), undefined, piecesOf(cuts));
    // As the handle of a cut moves it, and is pointed at.
    const moved = [plane('yz', 5)];
    const [cut] = viewer.actor.getSnapshot().context.sectionCuts;
    viewer.actor.send({ type: 'hoverSectionCut', payload: cut!.id });
    await drawFrame();
    viewer.actor.send({ type: 'updateSectionCut', payload: { id: cut!.id, patch: { offset: 0.005 } } });
    const movedCaps = capped(await drawCaps());
    const movedPicks = await comparePicks(tableOf(build.table), undefined, piecesOf(moved));
    const compiledMoving = { ...compiled };
    cutBy(viewer, []);
    await drawFrame();
    const uncutAgain = await capture();
    const results = {
      caps,
      movedCaps,
      picked: [picks, movedPicks].map(({ interior, wrong }) => [interior, wrong.length]),
      compiled: compiledMoving,
    };
    evidence['section moves'] = results;
    console.info(`W42-3 moves ${JSON.stringify(results)}`);

    // Boxes in and through each other, some of them faded: each its own cap, and a mark where two overlap.
    const middle = { fov: 0 } satisfies Look;
    const through = [plane('xz', 20, true)];
    const model = boxesModel(boxes);
    await viewer.load(model, { kind: 'table' });
    await viewer.look(middle);
    cutBy(viewer, through);
    const faded = await drawCaps('boxes-table');
    await viewer.load(model, { kind: 'mesh' });
    await viewer.look(middle);
    cutBy(viewer, through);
    const boxCaps = compareCaps(await drawCaps('boxes-mesh'), faded);
    evidence['section boxes'] = boxCaps;
    console.info(`W42-3 boxes ${JSON.stringify(boxCaps)}`);
    viewer.stop();
    [width, height] = [512, 384];

    expect(caps.mesh).toBeGreaterThan(500);
    // The mesh's edges are the rasteriser's, a sixteenth of a pixel coarse here: the reference says who is right.
    expect(caps.share).toBeLessThan(0.03);
    expect(caps.tableWrong / caps.mesh).toBeLessThan(0.005);
    expect(caps.holes).toBe(0);
    expect(movedCaps).toBeGreaterThan(100);
    for (const { interior, wrong } of [picks, movedPicks]) {
      expect(interior).toBeGreaterThan(50);
      expect(wrong).toEqual([]);
    }
    expect(compiledMoving).toEqual({ shaderModules: 0, pipelines: 0 });
    expect(uncutAgain).toEqual(uncut);
    expect(boxCaps.mesh).toBeGreaterThan(500);
    expect(boxCaps.share).toBeLessThan(0.02);
    expect(boxCaps.holes).toBe(0);
    // Two models one after the other in one renderer: no pass was dropped for a buffer of the one before.
    expect(errors).toEqual([]);
  }, 300_000);

  it('should cap every part when the eye is within the bounds of one, in what the section opened (A6)', async () => {
    [width, height] = [256, 192];
    // A millimetre apart, so they share a round of the caps; the wedge's planes run on through both.
    const apart = [
      { name: 'over', min: [-100, 21, -30], max: [120, 100, 30], colour: [0.7, 0.4, 0.2], opacity: 1 },
      { name: 'under', min: [-60, -60, -30], max: [60, 20, 30], colour: [0.2, 0.4, 0.7], opacity: 1 },
    ] satisfies readonly ModelBox[];
    const corner = { fov: 70, target: [0, 30, 0], direction: [0.8, 0.55, 0.25], zoom: 2.4 } satisfies Look;
    const wedge = [cutaway(0, 90)];
    const model = boxesModel(apart);
    const viewer = await mountViewer(model, corner);
    const caps: Partial<Record<ViewKind, Uint8Array<ArrayBuffer>>> = {};
    for (const kind of ['mesh', 'table'] as const) {
      // oxlint-disable no-await-in-loop -- One view after the other.
      cutBy(viewer, []);
      await viewer.show({ kind, enableLines: false });
      await viewer.look(corner);
      cutBy(viewer, wedge);
      caps[kind] = await drawCaps(`wedge-from-within-${kind}`);
      // oxlint-enable no-await-in-loop
    }
    const [mesh, table] = [caps.mesh!, caps.table!];
    const boxCaps = { ...compareCaps(mesh, table), ...judge({ mesh, table }, tableOf(model.table), piecesOf(wedge)) };

    // The gear's flanks meet along many joints, which one ray in some hundreds slips through. Without its lines, which
    // cross the caps.
    const gear = await closedBuild('helical-gear');
    const across = [plane('xy', 0.013)];
    cutBy(viewer, []);
    await viewer.load(gear, { kind: 'table', enableLines: false });
    await viewer.look({ fov: 60, zoom: 5, target: [10, -8, 0] });
    cutBy(viewer, across);
    const gearCaps = judgeAll(await drawCaps('gear-from-within'), tableOf(gear.table), piecesOf(across));
    const results = { boxCaps, gearCaps };
    evidence['section from within'] = results;
    console.info(`W42-3 from within ${JSON.stringify(results)}`);
    viewer.stop();
    [width, height] = [512, 384];

    expect(boxCaps.mesh).toBeGreaterThan(10_000);
    expect(boxCaps.holes).toBe(0);
    expect(boxCaps.tableWrong / boxCaps.mesh).toBeLessThan(0.001);
    expect(gearCaps.table).toBeGreaterThan(10_000);
    expect(gearCaps.tableWrong / gearCaps.table).toBeLessThan(0.0003);
  }, 300_000);

  it('should leave no hole where two rays of a pixel both slip through a joint (A6)', async () => {
    [width, height] = [32, 24];
    const gear = await closedBuild('helical-gear');
    const { cuts, ...look } = sectionCases.find(({ name }) => name === 'gear from within')!;
    const viewer = await mountViewer(gear, look);
    await viewer.show({ kind: 'table', enableLines: false });
    await viewer.look(look);
    const results: Record<string, unknown> = {};
    const camera = requireState().camera as PerspectiveCamera;
    // The two holes that two rays left in the 1024 x 768 picture: each is drawn in a window of that picture, by its rays.
    for (const [x, y] of [
      [144, 378],
      [1007, 454],
    ] as const) {
      // oxlint-disable no-await-in-loop -- One window after the other.
      cutBy(viewer, []);
      camera.setViewOffset(1024, 768, x - width / 2, y - height / 2, width, height);
      await drawFrame();
      cutBy(viewer, cuts);
      const caps = await drawCaps();
      // oxlint-enable no-await-in-loop
      results[`${x}, ${y}`] = judgeAll(caps, tableOf(gear.table), piecesOf(cuts));
    }
    camera.clearViewOffset();
    viewer.stop();
    [width, height] = [512, 384];
    evidence['section where two rays slip'] = results;
    console.info(`W42-3 slips ${JSON.stringify(results)}`);
    expect(Object.values(results)).toEqual([
      { table: 32 * 24, tableWrong: 0, at: [] },
      { table: 32 * 24, tableWrong: 0, at: [] },
    ]);
  }, 300_000);

  it('should compile nothing and name no part as the plane leaves the model and comes back', async () => {
    [width, height] = [128, 128];
    const viewer = await mountViewer(await closedBuild('gridfinity-box'), { fov: 40 });
    await viewer.show({ kind: 'table' });
    cutBy(viewer, [plane('yz', 5)]);
    await drawCaps();
    const compiled = countDevice();
    const [cut] = viewer.actor.getSnapshot().context.sectionCuts;
    const move = async (offset: number): Promise<void> => {
      viewer.actor.send({ type: 'updateSectionCut', payload: { id: cut!.id, patch: { offset: offset / 1000 } } });
      await drawCaps();
    };
    await move(5000);
    await move(5);
    const compiledMoving = { ...compiled };

    cutBy(viewer, []);
    await viewer.load(await benchModel('gridfinity-box'), { kind: 'table' });
    const noticeAt = async (offset: number): Promise<string | undefined> => {
      cutBy(viewer, [plane('yz', offset)]);
      await drawCaps();
      return document.querySelector('[role="status"]')?.textContent ?? undefined;
    };
    const [through, past] = [await noticeAt(5), await noticeAt(5000)];
    console.info(`W42-3 leaves ${JSON.stringify({ compiledMoving, through, past })}`);
    viewer.stop();
    [width, height] = [512, 384];

    expect(compiledMoving).toEqual({ shaderModules: 0, pipelines: 0 });
    expect(through).toContain('TABLE_PART_NOT_CLOSED');
    expect(past ?? '').not.toContain('TABLE_PART_NOT_CLOSED');
  }, 300_000);

  it('should give a plane that lies on a face to the solid it keeps, in both views', async () => {
    [width, height] = [256, 192];
    const model = boxesModel([
      { name: 'low', min: [0, 0, 0], max: [60, 50, 20], colour: [0.7, 0.4, 0.2], opacity: 1 },
      { name: 'high', min: [0, 0, 20], max: [60, 50, 40], colour: [0.2, 0.4, 0.7], opacity: 1 },
    ]);
    const below = { fov: 40, direction: [0.5, -0.6, -0.6] } satisfies Look;
    const cases = [
      { name: 'between', cuts: [plane('xy', 20)], look: { fov: 40 } satisfies Look },
      { name: 'between, from below', cuts: [plane('xy', 20, true)], look: below },
      { name: 'on the top', cuts: [plane('xy', 40)], look: { fov: 40 } satisfies Look },
      { name: 'on a side', cuts: [plane('yz', 60)], look: { fov: 40 } satisfies Look },
    ];
    const viewer = await mountViewer(model, { fov: 40 });
    const caps = new Map<string, Uint8Array<ArrayBuffer>>();
    for (const kind of ['mesh', 'table'] as const) {
      // oxlint-disable no-await-in-loop -- One view after the other.
      cutBy(viewer, []);
      await viewer.show({ kind, enableLines: false });
      for (const { name, cuts, look } of cases) {
        await viewer.look(look);
        cutBy(viewer, cuts);
        caps.set(`${kind} ${name}`, await drawCaps(`${name.replaceAll(/[ ,]+/g, '-')}-${kind}`));
      }
      // oxlint-enable no-await-in-loop
    }
    viewer.stop();
    const results = Object.fromEntries(
      cases.map(({ name }) => {
        const [mesh, table] = [caps.get(`mesh ${name}`)!, caps.get(`table ${name}`)!];
        const parts = [...new Set([...mesh, ...table])].filter((part) => part > 0).sort((a, b) => a - b);
        return [name, { parts, ...compareCaps(mesh, table) }];
      }),
    );
    evidence['section on a face'] = results;
    console.info(`W42-3 on a face ${JSON.stringify(results)}`);
    [width, height] = [512, 384];

    // A section keeps what is behind its plane: a solid that only touches the plane from the open side has no cap.
    expect(cases.map(({ name }) => results[name]!.parts)).toEqual([[1], [2], [2], [1, 2]]);
    for (const { name } of cases) {
      const { mesh, share, holes } = results[name]!;
      expect(mesh).toBeGreaterThan(1000);
      expect(share).toBeLessThan(0.01);
      expect(holes).toBe(0);
    }
  }, 300_000);

  it('should cap a small part of a large model as it does the part alone, on its faces and through it', async () => {
    [width, height] = [128, 96];
    const look = { colour: [0.7, 0.4, 0.2], opacity: 1 } as const;
    /** A part of `size` at `at` along every axis, and how far the model it is in goes on the other side. */
    const parts = [
      { size: 4, at: 0, far: 1500 },
      { size: 5, at: 1003.7, far: 12_000 },
      ...(isEvidenceKept
        ? [
            { size: 12, at: 1003.7, far: 1500 },
            { size: 5, at: 1003.7, far: 1500 },
            { size: 40, at: 0, far: 1500 },
          ]
        : []),
    ];
    const results: Record<string, unknown> = {};
    const failed: string[] = [];
    let viewer: Viewer | undefined;
    for (const { size, at, far } of parts) {
      const [top, middle] = [at + size, at + size / 2];
      const part = { name: 'part', min: [at, at, at], max: [top, top, top], ...look } satisfies ModelBox;
      const thin = { ...part, max: [top, top, at + 0.1] } satisfies ModelBox;
      // Two that touch, each half as high.
      const lower = { ...part, max: [top, top, middle] } satisfies ModelBox;
      const upper = { ...part, name: 'upper', min: [at, at, middle] } satisfies ModelBox;
      const large = {
        name: 'large',
        min: [-far, -far, -far],
        max: [-far / 3, -far / 3, -far / 3],
        ...look,
      } satisfies ModelBox;
      const above: Triple = [0.55, -0.65, 0.5];
      const behind: Triple = [0.55, 0.65, 0.5];
      const sets = [
        {
          solids: [part],
          cuts: [
            { name: 'x face', cut: plane('yz', top), direction: above },
            { name: 'y face', cut: plane('xz', top), direction: behind },
            { name: 'z face', cut: plane('xy', top), direction: above },
            // Further from the face than a small part's bounds are grown, and nearer than a large model's cut reaches.
            { name: 'over the z face', cut: plane('xy', top + 0.01), direction: above },
            { name: 'under the z face', cut: plane('xy', top - 0.01), direction: above },
            { name: 'through', cut: plane('xy', middle), direction: above },
          ],
        },
        { solids: [thin], cuts: [{ name: 'a thin wall', cut: plane('xy', at + 0.05), direction: above }] },
        { solids: [lower, upper], cuts: [{ name: 'two that touch', cut: plane('xy', middle), direction: above }] },
      ];
      for (const kind of ['mesh', 'table'] as const) {
        for (const { solids, cuts } of sets) {
          const shown = [solids, [...solids, large]].map((all) => boxesModel(all));
          const caps = new Map<string, Array<Uint8Array<ArrayBuffer>>>();
          for (const model of shown) {
            const { bounds } = tableOf(model.table).header;
            const span = Math.hypot(...bounds.slice(3).map((value, axis) => value - bounds[axis]!));
            const near = { fov: 40, target: [middle, middle, middle], zoom: span / (size * 2.2) } satisfies Look;
            // oxlint-disable no-await-in-loop -- One model after the other.
            viewer ??= await mountViewer(model, near);
            cutBy(viewer, []);
            await viewer.load(model, { kind, enableLines: false });
            for (const { name, cut, direction } of cuts) {
              await viewer.look({ ...near, direction });
              cutBy(viewer, [cut]);
              const drawn = caps.get(name) ?? [];
              drawn.push(
                await drawCaps(`small-${size}-of-${far}-${name.replaceAll(' ', '-')}-${kind}-${drawn.length}`),
              );
              caps.set(name, drawn);
            }
            // oxlint-enable no-await-in-loop
          }
          for (const [name, [alone, within]] of caps) {
            const { differing, holes } = compareCaps(alone!, within!);
            const key = `${size} mm of ${far}, ${kind}, ${name}`;
            const [wanted, got] = [capped(alone!), capped(within!)];
            results[key] = [wanted, got, differing, holes];
            // Alone the part ends under that plane; the cut of a large model may reach its face, and then caps all of it.
            const isRight =
              name === 'over the z face'
                ? got === 0 || got > 700
                : wanted > 700 && Math.abs(got - wanted) <= wanted * 0.02 && differing <= wanted * 0.1 && holes === 0;
            if (!isRight) {
              failed.push(key);
            }
          }
        }
      }
    }
    viewer?.stop();
    [width, height] = [512, 384];
    evidence['section of a small part'] = results;
    console.info(`W42-3 small ${JSON.stringify({ failed, results })}`);
    expect(failed).toEqual([]);
  }, 600_000);

  it('should leave the faces of open parts that lie on the plane, in both views', async () => {
    [width, height] = [256, 192];
    const grey = { colour: [0.7, 0.4, 0.2], opacity: 1 } as const;
    const [min, max]: [Triple, Triple] = [
      [0, 0, 0],
      [60, 50, 40],
    ];
    const models = [
      { name: 'a side missing', boxes: [{ name: 'box', min, max, ...grey, faces: [1, 2, 3, 4, 5] }] },
      { name: 'a sheet', boxes: [{ name: 'sheet', min, max, ...grey, faces: [4] }] },
    ] satisfies ReadonlyArray<Readonly<{ name: string; boxes: readonly ModelBox[] }>>;
    const results: Record<string, number> = {};
    let viewer: Viewer | undefined;
    for (const { name, boxes: open } of models) {
      const model = boxesModel(open);
      // oxlint-disable-next-line no-await-in-loop -- One viewer for all.
      viewer ??= await mountViewer(model, { fov: 40 });
      for (const kind of ['mesh', 'table'] as const) {
        // oxlint-disable no-await-in-loop -- One view after the other.
        cutBy(viewer, []);
        await viewer.load(model, { kind, enableLines: false });
        await viewer.look({ fov: 40 });
        // A micrometre over the top face and on it: neither has anything past it to remove.
        const pictures: Uint8ClampedArray[] = [];
        for (const top of [40.001, 40]) {
          cutBy(viewer, [plane('xy', top)]);
          await drawCaps();
          await drawFrame();
          pictures.push(await capture());
        }
        const key = `${name}, ${kind}`;
        if (isEvidenceKept) {
          await saveCapture(`open-${key.replaceAll(/[ ,]+/g, '-')}`, pictures[1]!);
        }
        results[key] = linePixels(pictures[0]!, pictures[1]!, 8).reduce((sum, pixel) => sum + pixel, 0);
        // oxlint-enable no-await-in-loop
      }
    }
    // A kernel's table that does not say its part is closed, with its edge lines.
    const box = await benchModel('gridfinity-box');
    const end = tableOf(box.table).header.bounds[3];
    cutBy(viewer!, []);
    await viewer!.load(box, { kind: 'table' });
    const ends: Uint8ClampedArray[] = [];
    for (const at of [end + 0.001, end]) {
      // oxlint-disable no-await-in-loop -- One cut after the other.
      cutBy(viewer!, [plane('yz', at)]);
      await drawCaps();
      await drawFrame();
      ends.push(await capture());
      // oxlint-enable no-await-in-loop
    }
    if (isEvidenceKept) {
      await saveCapture('open-gridfinity-box', ends[1]!);
    }
    results['a kernel box, lines'] = linePixels(ends[0]!, ends[1]!, 8).reduce((sum, pixel) => sum + pixel, 0);
    viewer?.stop();
    [width, height] = [512, 384];
    evidence['section on an open face'] = results;
    console.info(`W42-3 open ${JSON.stringify(results)}`);
    for (const [name, differing] of Object.entries(results)) {
      expect(differing, name).toBeLessThan(20);
    }
  }, 300_000);

  it.runIf(isEvidenceKept)(
    'should cut and cap instances, an open part and a parameter preview, in both themes',
    async () => {
      [width, height] = [512, 384];
      const { content, plan, fresh } = await hollowBoxStep();
      const viewer = await mountViewer({ table: content }, { fov: 40 });
      await viewer.show({ kind: 'table' });
      const { bounds: box } = tableOf(content).header;
      const [x, y] = [(box[0] + box[3]) / 2, (box[1] + box[4]) / 2];
      const across = [plane('xz', y + 0.3, true), cutaway(100, 60, [x, y, 0])];
      cutBy(viewer, across);
      const results: Record<string, unknown> = {};
      results['hollow box'] = judgeAll(await drawCaps('preview-before'), tableOf(content), piecesOf(across));
      const compiled = countDevice();
      expect(preview.show({ content, plan })).toBe('drawn');
      results['preview'] = judgeAll(await drawCaps('preview-step'), fresh, piecesOf(across));
      const previewed = { ...compiled };
      preview.clear();

      const posed = await readFixture(`${coreFixtures}corpus/positive/posed-instance.tft1.gz`);
      cutBy(viewer, []);
      await viewer.load({ table: posed }, { kind: 'table' });
      for (const { camera, fov } of cameras) {
        // oxlint-disable no-await-in-loop -- One camera after the other.
        await viewer.look({ fov });
        const { bounds } = tableOf(posed).header;
        const through = [plane('xz', (bounds[1] + bounds[4]) / 2, true)];
        cutBy(viewer, through);
        results[`instances ${camera}`] = judgeAll(
          await drawCaps(`instances-${camera}`),
          tableOf(posed),
          piecesOf(through),
        );
        // oxlint-enable no-await-in-loop
      }

      // A part not said to be closed: cut, not capped, and named.
      cutBy(viewer, []);
      await viewer.load(await benchModel('gridfinity-box'), { kind: 'table' });
      await viewer.look({ fov: 40 });
      cutBy(viewer, [plane('yz', 0)]);
      const open = capped(await drawCaps('open-part'));
      const status = document.querySelector('[role="status"]')?.textContent;
      viewer.stop();
      cleanup();

      const arm = await closedBuild('six-axis-arm');
      const quarter = [cutaway(-90, 90, [0.4, 0.3, 0])];
      for (const colorScheme of ['light', 'dark'] as const) {
        // oxlint-disable no-await-in-loop -- One theme after the other.
        const themed = await mountViewer(arm, { fov: 40, colorScheme });
        const { componentIds } = createBrepTableComponents(tableOf(arm.table), { sourceFile });
        const caps: Partial<Record<ViewKind, Uint8Array<ArrayBuffer>>> = {};
        for (const kind of ['mesh', 'table'] as const) {
          await themed.show({ kind, enableLines: false });
          for (const instance of [1, 3]) {
            const componentId = componentIds.get(instance)!;
            themed.actor.send({
              type: 'setModelComponentOpacity',
              unitId,
              componentId,
              opacity: 0.4,
              source: 'viewer',
            });
          }
          cutBy(themed, quarter);
          caps[kind] = await drawCaps(`faded-${colorScheme}-${kind}`);
        }
        const views = { mesh: caps.mesh!, table: caps.table! };
        results[`faded ${colorScheme}`] = {
          ...compareCaps(views.mesh, views.table),
          ...judge(views, tableOf(arm.table), piecesOf(quarter)),
        };
        themed.stop();
        cleanup();
        // oxlint-enable no-await-in-loop
      }
      evidence['section variants'] = { ...results, previewed, open, status };
      console.info(`W42-3 variants ${JSON.stringify(evidence['section variants'])}`);
      expect(previewed).toEqual({ shaderModules: 0, pipelines: 0 });
      expect(open).toBe(0);
      expect(status).toContain('TABLE_PART_NOT_CLOSED');
    },
    1_800_000,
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
      viewer.actor
        .getSnapshot()
        .context.cameraRef.send({ type: 'poseObserved', source: 'input', ...poseOf({ table: to }, { fov: 40 }) });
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
