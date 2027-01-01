/*
 * The production viewer with one build as its glTF and as its table, for the tests of the table view beside the mesh
 * view (BRep WGSL blueprint, W42): brep-table-interaction, brep-table-section and brep-table-replacement.
 *
 * A test file sets the mocks of brep-table-view-mocks.test-utils.tsx itself: a mock is set for the file that calls `vi.mock`,
 * before its imports.
 */
import { cleanup, render } from '@testing-library/react';
import type { RootState } from '@react-three/fiber';
import { DoubleSide, Raycaster, Vector2, Vector3 } from 'three';
import type { BufferGeometry, Intersection, Matrix4, Mesh, Object3D } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { createActor, createAsyncLogic } from 'xstate';
import type { ActorRefFrom } from 'xstate';
import { afterAll, afterEach, expect, inject, vi } from 'vitest';
import { commands } from 'vitest/browser';
import { planPreview } from '@taucad/scalar-core';
import {
  brepTableMediaType,
  intersectRay,
  mechanismReference,
  readFaceTable,
  readParametricArtifact,
  writeParametricArtifact,
} from '@taucad/brep-table-core';
import type { FaceTable } from '@taucad/brep-table-core';
import type { Mechanism } from '@taucad/kinematics';
import type { KnownArtifact } from '@taucad/runtime';
import { KeyboardProvider } from '@taucad/ui/components/keyboard';
import {
  captureRendererOutput,
  createRendererOutputCanvas,
  disposeRendererOutput,
} from '@taucad/runtime-testing/browser/three-renderer-output';
import { CadViewer } from '#cad/cad-viewer.jsx';
import { defaultViewerEnvironment, ViewerEnvironmentProvider } from '#environment/viewer-environment.jsx';
import { createBrepTableComponents } from '#graphics/metadata/brep-table-component-manifest.js';
import { ExactMeasurementProvider } from '#graphics/three/react/exact-measurement.jsx';
import type { ModelBox } from '#graphics/three/materials/brep-table.test-utils.js';
import type { ExactOccurrenceDistance } from '#graphics/three/react/exact-measurement.jsx';
import { getBrepTablePick } from '#graphics/three/react/use-brep-table-interaction.js';
import { isPendingModelPick } from '#graphics/three/react/gltf-mesh.jsx';
import { probe } from '#graphics/three/react/brep-table-view-mocks.test-utils.jsx';
import type { preview } from '#graphics/three/react/brep-table-view-mocks.test-utils.jsx';
import { getModelComponentIdInHierarchy } from '#graphics/three/utils/model-component-owner.js';
import { setRaycasterFromCamera } from '#graphics/three/utils/raycaster-from-camera.js';
import { GraphicsProvider } from '#hooks/use-graphics.jsx';
import { isSectionRemoved } from '#graphics/section-cuts.js';
import type { SectionPiece } from '#graphics/section-cuts.js';
import { graphicsMachine } from '#machines/graphics.machine.js';
import { deriveModelInteractionUnitId, getModelInteractionUnitState } from '#machines/model-interaction.machine.js';

/** The size the viewer is mounted at, in CSS pixels. */
export const canvasSize = { width: 512, height: 384 };
export const setCanvasSize = (width: number, height: number): void => {
  canvasSize.width = width;
  canvasSize.height = height;
};
export const sourceFile = 'main.ts';
export const unitId = deriveModelInteractionUnitId({ sourceFile });
export const isEvidenceKept = inject('brepPresenterEvidence') === true;

export type PreviewStep = Parameters<typeof preview.show>[0]['plan'];

const actors: Array<Readonly<{ stop: () => unknown }>> = [];

/** Takes the viewer off the page and gives its renderer's output back, so that the next one starts as the first did. */
export const unmountViewer = async (): Promise<void> => {
  if (probe.state) {
    await disposeRendererOutput(probe.state.gl);
  }
  cleanup();
  probe.state = undefined;
  probe.frames = 0;
};

afterEach(async () => {
  for (const actor of actors.splice(0)) {
    actor.stop();
  }
  await unmountViewer();
});

/** What a file's tests measured, by name; an evidence run writes it to `<file>.json` once they are done. */
export const keepEvidence = (file: string): Record<string, unknown> => {
  const evidence: Record<string, unknown> = {};
  afterAll(async () => {
    if (isEvidenceKept) {
      await commands.writeFile(
        `../../out/test-results/brep-table-interaction/${file}.json`,
        JSON.stringify(evidence, undefined, 2),
      );
    }
  });
  return evidence;
};

const benchFixtures = 'src/bench/brep-gh/fixtures/';
export const coreFixtures = '../core/brep-table/src/fixtures/';

const previewFixtures = 'src/graphics/three/materials/brep-table-fixtures/';

export const readFixture = async (path: string): Promise<Uint8Array<ArrayBuffer>> => {
  const hex = await commands.readFile(path, 'hex');
  const gz = Uint8Array.from({ length: hex.length / 2 }, (_, index) =>
    Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16),
  );
  const stream = new Blob([gz]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
};

/** One build for both views. */
export type Build = Readonly<{ mesh: Uint8Array<ArrayBuffer>; table: Uint8Array<ArrayBuffer> }>;

/** A GLB's JSON chunk. */
const jsonOf = (mesh: Uint8Array<ArrayBuffer>): unknown =>
  JSON.parse(
    new TextDecoder().decode(mesh.subarray(20, 20 + new DataView(mesh.buffer, mesh.byteOffset).getUint32(12, true))),
  );

/** The GLB with another JSON chunk. */
const withJson = (mesh: Uint8Array<ArrayBuffer>, json: unknown): Uint8Array<ArrayBuffer> => {
  const length = new DataView(mesh.buffer, mesh.byteOffset).getUint32(12, true);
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
  return glb;
};

/** A table with a mechanism in its header. */
const tableWithMechanism = (table: Uint8Array<ArrayBuffer>, mechanism: Mechanism): Uint8Array<ArrayBuffer> => {
  const prefix = new Uint32Array(table.slice(0, 16).buffer);
  const header = JSON.parse(new TextDecoder().decode(table.subarray(16, 16 + prefix[2]!))) as Record<string, unknown>;
  const text = new TextEncoder().encode(JSON.stringify({ ...header, mechanism: mechanismReference(mechanism) }));
  const size = Math.ceil(text.length / 16) * 16;
  const body = table.subarray(prefix[3]);
  const bytes = new Uint8Array(16 + size + body.length).fill(0x20, 16, 16 + size);
  prefix.set([size, 16 + size], 2);
  bytes.set(new Uint8Array(prefix.buffer));
  bytes.set(text, 16);
  bytes.set(body, 16 + size);
  return bytes;
};

/**
 * A build that carries a mechanism, as a producer writes one: the table in its own frame, the glTF in metres and y-up.
 * `mechanism` is the table's, with its links by component id.
 */
export const withMechanism = ({ mesh, table }: Build, mechanism: Mechanism): Build => {
  const json = jsonOf(mesh) as {
    nodes: ReadonlyArray<Readonly<{ name: string; extras?: Readonly<{ tauComponentId?: string }> }>>;
    extensions?: Record<string, unknown>;
  };
  const upright = ([x, y, z]: readonly number[], scale = 1): number[] => [x! * scale, z! * scale, -y! * scale];
  const authored = {
    ...mechanism,
    units: { ...mechanism.units, length: 'm' },
    joints: Object.fromEntries(
      Object.entries(mechanism.joints).map(([id, joint]) => {
        if (joint.type !== 'revolute' && joint.type !== 'prismatic') {
          throw new Error(`no ${joint.type} here`);
        }
        const scale = joint.type === 'prismatic' ? 0.001 : 1;
        const { lower, upper } = joint.limits!;
        return [
          id,
          {
            ...joint,
            origin: upright(joint.origin, 0.001),
            axis: upright(joint.axis),
            limits: { lower: lower! * scale, upper: upper! * scale },
          },
        ];
      }),
    ),
  };
  const extension = json.extensions?.['TAU_cad_topology'] as Readonly<{ topologyBufferView: number }> | undefined;
  const views = (json as { bufferViews?: ReadonlyArray<Readonly<{ byteOffset?: number; byteLength: number }>> })
    .bufferViews;
  const view = extension === undefined ? undefined : views![extension.topologyBufferView]!;
  const binary = 28 + new DataView(mesh.buffer, mesh.byteOffset).getUint32(12, true) + (view?.byteOffset ?? 0);
  const payload =
    view === undefined
      ? {
          components: json.nodes.map(({ name, extras }, index) => ({
            id: extras?.tauComponentId,
            name,
            kind: 'part',
            selector: `node/${index}`,
            nodeIndex: index,
          })),
        }
      : (JSON.parse(new TextDecoder().decode(mesh.subarray(binary, binary + view.byteLength))) as Record<
          string,
          unknown
        >);
  // oxlint-disable-next-line @typescript-eslint/naming-convention -- The extension's own name.
  // eslint-disable-next-line @typescript-eslint/naming-convention -- the glTF extension's registered name.
  json.extensions = { ...json.extensions, TAU_cad_topology: { schemaVersion: 1, ...payload, mechanism: authored } };
  return { mesh: withJson(mesh, json), table: tableWithMechanism(table, mechanism) };
};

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
  const json = jsonOf(mesh) as {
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
  return { mesh: withJson(mesh, json), table: value.bytes };
};

/** `other` is another build's table, for the same view to go on to. */
type Models = Readonly<{
  mesh?: Uint8Array<ArrayBuffer>;
  table: Uint8Array<ArrayBuffer>;
  other?: Uint8Array<ArrayBuffer>;
}>;

export const benchModel = async (
  model: string,
  opacities?: Readonly<Record<number, number>> | 'opaque',
): Promise<Build> =>
  agreed(
    {
      mesh: await readFixture(`${benchFixtures}${model}.glb.gz`),
      table: await readFixture(`${benchFixtures}${model}.table.bin.gz`),
    },
    opacities,
  );

export const tableOf = (bytes: Uint8Array<ArrayBuffer>): FaceTable => {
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

export type ViewKind = 'mesh' | 'table';
type ShownKind = ViewKind | 'other';
type Shown = Readonly<{ kind: ShownKind; enableLines?: boolean; enableMatcap?: boolean }>;
export type Triple = [number, number, number];
/** How a model is looked at: how much larger than framed, and what of it is in the middle, in table millimetres. */
export type Look = Readonly<{ fov: number; zoom?: number; target?: Triple; direction?: Triple }>;

/** The host's exact distance query, which runs the kernel. */
export const measureInKernel = vi.fn<ExactOccurrenceDistance>();

export const requireState = (): RootState => {
  if (!probe.state) {
    throw new Error('The viewer has not rendered a frame');
  }
  return probe.state;
};

type DeviceLike = Readonly<{ queue: Readonly<{ onSubmittedWorkDone: () => Promise<void> }> }>;

export const deviceOf = (): DeviceLike =>
  (requireState().gl as unknown as { backend: { device: DeviceLike } }).backend.device;

/** Draws one more frame and waits for the work it submitted. */
export const drawFrame = async (): Promise<void> => {
  const before = probe.frames;
  requireState().invalidate();
  await vi.waitFor(
    () => {
      expect(probe.frames).toBeGreaterThan(before);
    },
    { timeout: 60_000, interval: 4 },
  );
  await deviceOf().queue.onSubmittedWorkDone();
};
/**
 * Draws until a change is on screen: a frame, and for another model as many more as its warm-up and framing move the
 * camera. A frame takes a software adapter over a second, so none is drawn to be safe.
 */
export const settle = async (isNewModel: boolean): Promise<void> => {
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

type Pose = Readonly<{
  target: Triple;
  direction: Triple;
  up: Triple;
  verticalSpan: number;
  perspectiveZoom: number;
}>;

/** The pose a table is looked at from. */
export const poseOf = (bytes: Models, { zoom = 1, target, direction = [0.55, -0.65, 0.5] }: Look): Pose => {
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

/** A mounted viewer, and what a test does with it. */
export type Viewer = Readonly<{
  actor: ActorRefFrom<typeof graphicsMachine>;
  /** Shows another model, in the renderer and with the programs of the last one. */
  load: (next: Models, shown: Shown) => Promise<void>;
  look: (at: Look) => Promise<void>;
  unit: () => ReturnType<typeof getModelInteractionUnitState>;
  show: (next: Shown) => Promise<void>;
  stop: () => void;
}>;

export const mountViewer = async (
  bytes: Models,
  { colorScheme = 'light', ...look }: Look & Readonly<{ colorScheme?: 'light' | 'dark' }>,
): Promise<Viewer> => {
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
    <div style={{ ...canvasSize, position: 'relative' }}>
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
  const viewer: Viewer = {
    actor,
    async load(next: Models, shown: Shown): Promise<void> {
      models = next;
      artifacts = artifactsOf(next);
      loads += 1;
      kind = undefined;
      await viewer.show(shown);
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
          probe.state?.invalidate();
          expect(
            probe.state?.scene.getObjectByName(kind === 'mesh' ? 'TauBrepTable' : 'TauBrepTablePresenter') ===
              undefined,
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
  return viewer;
};

export const capture = async (): Promise<Uint8ClampedArray> => {
  const done = Promise.withResolvers<Uint8ClampedArray>();
  probe.captureFrame = async () => {
    try {
      done.resolve(await captureRendererOutput(requireState().gl));
    } catch (error) {
      done.reject(error);
    }
  };
  requireState().invalidate();
  return done.promise;
};

export const saveCapture = async (name: string, pixels: Uint8ClampedArray): Promise<void> => {
  const canvas = createRendererOutputCanvas({ renderer: requireState().gl, pixels });
  await commands.writeFile(
    `../../out/test-results/brep-table-interaction/${name}.png`,
    canvas.toDataURL('image/png').split(',')[1]!,
    'base64',
  );
};

export const pointerAt = (x: number, y: number): Vector2 =>
  new Vector2((x / canvasSize.width) * 2 - 1, 1 - (y / canvasSize.height) * 2);

/** The object whose rays the model answers from the GPU pick. */
export const pickRootOf = (kind: ViewKind): Object3D => {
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
export const gridOf = (step: number): ReadonlyArray<readonly [number, number]> => {
  const tile = 128;
  const pixels: Array<readonly [number, number]> = [];
  for (let top = 0; top < canvasSize.height; top += tile) {
    for (let left = 0; left < canvasSize.width; left += tile) {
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
export const viewerPick = async (kind: ViewKind, x: number, y: number): Promise<Intersection | undefined> => {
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

export type MeshFace = Readonly<{ componentId: string; faceId: number }>;

export const idOf = (face: MeshFace | undefined): string =>
  face === undefined ? '' : `${face.componentId}/face:${face.faceId}`;

/** Which pixels change when the lines are shown: the lines on screen. */
export const linePixels = (
  withLines: Uint8ClampedArray,
  without: Uint8ClampedArray,
  threshold: number,
): Uint8Array<ArrayBuffer> => {
  const lines = new Uint8Array(canvasSize.width * canvasSize.height);
  for (let index = 0; index < lines.length; index++) {
    const at = index * 4;
    lines[index] =
      Math.max(...[0, 1, 2].map((channel) => Math.abs(withLines[at + channel]! - without[at + channel]!))) > threshold
        ? 1
        : 0;
  }
  return lines;
};

/** What the device is asked to compile from now on, of the labels `isCounted` keeps. */
export const countDevice = (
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

/**
 * The table view's picks against `intersectRay` on a table, over the pixels inside a face. `named` has the components'
 * ids: a preview keeps those of the table it started from. Past `pieces`, what a section removes, the ray goes on.
 */
export const comparePicks = async (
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

/** The mesh view's component and face along a pixel's ray, from the triangles on screen and their face groups. */
export const createMeshReference = () => {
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
export const covered = (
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
export const point = (
  type: 'pointermove' | 'pointerdown' | 'pointerup' | 'click',
  [x, y]: readonly [number, number],
  { buttons = 0 }: Readonly<{ buttons?: number }> = {},
): void => {
  const canvas = requireState().gl.domElement;
  const { left, top } = canvas.getBoundingClientRect();
  const at = { clientX: left + x, clientY: top + y };
  const init = {
    ...at,
    bubbles: true,
    cancelable: true,
    button: 0,
    buttons,
    pointerId: 1,
    isPrimary: true,
    pointerType: 'mouse',
  };
  canvas.dispatchEvent(type === 'click' ? new MouseEvent(type, init) : new PointerEvent(type, init));
};

export type Difference = Readonly<{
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
export const difference = (a: Uint8ClampedArray, b: Uint8ClampedArray, page: Uint8ClampedArray): Difference => {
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

/** The page behind the table view, without the model. */
export const capturePage = async (): Promise<Uint8ClampedArray> => {
  const root = pickRootOf('table');
  root.visible = false;
  const page = await capture();
  root.visible = true;
  return page;
};

export const cameras = [
  { camera: 'perspective', fov: 40 },
  { camera: 'orthographic', fov: 0 },
] as const;

/** A parametric build of the hollow box, a step of its parameters, and the kernel's own table there. */
export const hollowBoxStep = async (
  mechanism?: Mechanism,
): Promise<Readonly<{ content: Uint8Array<ArrayBuffer>; plan: PreviewStep; fresh: FaceTable }>> => {
  const example = readParametricArtifact(await readFixture(`${previewFixtures}hollow-box.tpa0.gz`));
  if (!example.ok || example.value.capability !== 'traced') {
    throw new Error('no program');
  }
  // The example's program around the same build's table that carries edges.
  const { table: _table, structure: _structure, ...program } = example.value;
  const plain = await readFixture(`${coreFixtures}tables/hollow-box.tft1.gz`);
  const written = writeParametricArtifact({
    ...program,
    table: mechanism === undefined ? plain : tableWithMechanism(plain, mechanism),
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

/**
 * Three nested boxes and two that overlap, at two opacities, and an opaque box in the innermost. Their faces are flat, so
 * the opaque pictures agree and a wrong order of blending has nothing to hide behind.
 */
export const boxes: readonly ModelBox[] = [
  { name: 'outer', min: [0, 0, 0], max: [60, 50, 40], colour: [0.8, 0.1, 0.1], opacity: 0.35 },
  { name: 'middle', min: [8, 6, 6], max: [50, 42, 34], colour: [0.1, 0.7, 0.2], opacity: 0.6 },
  { name: 'inner', min: [14, 12, 10], max: [42, 36, 30], colour: [0.1, 0.2, 0.8], opacity: 0.35 },
  { name: 'solid', min: [20, 18, 14], max: [34, 30, 24], colour: [0.8, 0.7, 0.1], opacity: 1 },
  { name: 'left', min: [70, 0, 0], max: [100, 30, 30], colour: [0.7, 0.1, 0.6], opacity: 0.6 },
  { name: 'right', min: [86, 12, 8], max: [118, 44, 36], colour: [0.1, 0.6, 0.7], opacity: 0.35 },
];
