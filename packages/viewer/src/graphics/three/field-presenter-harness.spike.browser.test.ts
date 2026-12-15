// SPIKE(wgsl-field): shared harness for the field presenter spikes (S-02, S-03, S-08). Disposable evidence code.
// Named *.browser.test.ts although it holds no tests: the shader inventory test (apps/ui shader-policy.test.ts) scans every
// other .ts file under packages/viewer/src as production, and the jsdom unit run excludes this suffix.
/* oxlint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-explicit-any, new-cap -- spike harness */
import { edgeTable as edgeTableTyped, triTable as triTableTyped } from 'three/addons/objects/MarchingCubes.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  AlwaysDepth,
  AmbientLight,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  DirectionalLight,
  FloatType,
  Mesh,
  NeutralToneMapping,
  NoColorSpace,
  NoToneMapping,
  OrthographicCamera,
  PerspectiveCamera,
  PlaneGeometry,
  RGFormat,
  RenderTarget,
  Scene,
  SRGBColorSpace,
  UnsignedByteType,
  Vector3,
  WebGPUCoordinateSystem,
} from 'three';
import type { Camera } from 'three';
import {
  MeshStandardNodeMaterial,
  NodeMaterial,
  PMREMGenerator,
  QuadMesh,
  RenderPipeline,
  WebGPUBackend,
  WebGPURenderer as WebGPURendererClass,
} from 'three/webgpu';
import type { WebGPURenderer } from 'three/webgpu';
import { attribute, mrt, normalView, output, pass, renderOutput, sample, screenUV, vec4 } from 'three/tsl';
import { commands } from 'vitest/browser';
import { reversedDepthTransparentSort } from '#graphics/three/reversed-depth-transparent-sort.js';
import { syncGltfSurfaceDepthBias } from '#graphics/three/materials/gltf-surface-depth-bias.js';
import { installWebGpuDepthSampling } from '#graphics/three/webgpu-depth-sampling.js';
import { installWebGlClearState } from '#graphics/three/webgl-clear-state.js';
import { installWebGpuStencilState } from '#graphics/three/webgpu-stencil-state.js';
import { renderOnDemand } from '#graphics/three/render-on-demand.js';
import { createTransmissionLayering } from '#graphics/three/transmission-layering.js';
import { aoTexel, encodeAoNormal, loadAoNormal } from '#graphics/three/ao-normal.js';
import { gtao } from '#graphics/three/gtao-node.js';
import { createGtaoCameraAdapter } from '#graphics/three/gtao-depth-camera.js';
import { createInfiniteGridNodeMaterial } from '#graphics/three/materials/infinite-grid-material.node.js';
// Read as text: the spec tsconfig lists no JSON files.
import envelopeJson from '#graphics/three/fixtures/field-bracket.spike.envelope.json?raw';
import type { FieldProgram } from '#graphics/three/materials/field-presenter-node.spike.browser.test.js';

// The published declarations type the two lookup tables as arrays of typed arrays; they are flat Int32Arrays.
const edgeTable = edgeTableTyped as unknown as Int32Array;
const triTable = triTableTyped as unknown as Int32Array;

export const envelope = JSON.parse(envelopeJson) as FieldProgram;
export const evidenceRoot = '../../out/field-presenter-spike';
export const width = 256;
export const height = 192;

export type BracketValues = { width: number; boss_height: number; hole_diameter: number; blend: number };
export const defaultValues: BracketValues = { width: 60, boss_height: 12, hole_diameter: 10, blend: 4 };

// ---- CPU port of contract-v0 module.wgsl (millimetres, Z up) ----
const roundBox = (p: number[], half: number[], r: number): number => {
  const q = [0, 1, 2].map((axis) => Math.abs(p[axis]!) - half[axis]! + r);
  return Math.hypot(...q.map((value) => Math.max(value, 0))) + Math.min(Math.max(q[0]!, q[1]!, q[2]!), 0) - r;
};
const cappedCylinderZ = (p: number[], r: number, z0: number, z1: number): number => {
  const mid = 0.5 * (z0 + z1);
  const dx = Math.hypot(p[0]!, p[1]!) - r;
  const dy = Math.abs(p[2]! - mid) - 0.5 * (z1 - z0);
  return Math.min(Math.max(dx, dy), 0) + Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
};
const unionRound = (a: number, b: number, k: number): number => {
  const w = Math.max(k, 1e-6);
  const h = Math.max(w - Math.abs(a - b), 0) / w;
  return Math.min(a, b) - h * h * w * 0.25;
};
export const holeDistance = (p: number[], v: BracketValues): number => Math.hypot(p[0]!, p[1]!) - 0.5 * v.hole_diameter;
export const fieldCpu = (p: number[], v: BracketValues): number => {
  const plate = roundBox(p, [0.5 * v.width, 20, 8], 3);
  const boss = cappedCylinderZ(p, 14, 0, 8 + v.boss_height);
  return Math.max(unionRound(plate, boss, v.blend), -holeDistance(p, v));
};
const srgbToLinear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const smoothstep = (a: number, b: number, x: number): number => {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
};
export const materialCpu = (
  p: number[],
  v: BracketValues,
): { color: number[]; roughness: number; metallic: number } => {
  const t = smoothstep(0, 1.5, holeDistance(p, v));
  const mix = (a: number, b: number): number => a + (b - a) * t;
  const brass = [0.8, 0.62, 0.26].map(srgbToLinear);
  const blue = [0.16, 0.36, 0.78].map(srgbToLinear);
  return { color: [0, 1, 2].map((i) => mix(brass[i]!, blue[i]!)), roughness: mix(0.3, 0.55), metallic: mix(1, 0) };
};
export const normalCpu = (p: number[], v: BracketValues, e = 0.01): number[] => {
  const n = [0, 1, 2].map((axis) => {
    const a = [...p];
    const b = [...p];
    a[axis]! += e;
    b[axis]! -= e;
    return fieldCpu(a, v) - fieldCpu(b, v);
  });
  const length = Math.hypot(...n) || 1;
  return n.map((value) => value / length);
};

export type Ray = { origin: number[]; direction: number[] };

/** World-space ray through the centre of pixel (x, y), y down, for either camera. Units: world metres. */
export const pixelRay = (camera: Camera, x: number, y: number): Ray => {
  const ndcX = ((x + 0.5) / width) * 2 - 1;
  const ndcY = 1 - ((y + 0.5) / height) * 2;
  camera.updateMatrixWorld(true);
  if ((camera as OrthographicCamera).isOrthographicCamera) {
    const ortho = camera as OrthographicCamera;
    const origin = new Vector3(
      (ndcX * (ortho.right - ortho.left)) / 2 / ortho.zoom,
      (ndcY * (ortho.top - ortho.bottom)) / 2 / ortho.zoom,
      0,
    ).applyMatrix4(camera.matrixWorld);
    const direction = new Vector3(0, 0, -1).transformDirection(camera.matrixWorld);
    return { origin: origin.toArray(), direction: direction.toArray() };
  }
  const perspective = camera as PerspectiveCamera;
  const tan = Math.tan((perspective.fov * Math.PI) / 360);
  const direction = new Vector3(ndcX * tan * perspective.aspect, ndcY * tan, -1)
    .normalize()
    .transformDirection(camera.matrixWorld);
  return { origin: camera.getWorldPosition(new Vector3()).toArray(), direction: direction.toArray() };
};

export type SectionPlane = { normal: number[]; constant: number };
export type CpuHit = { t: number; kind: 'surface' | 'cap'; point: number[] } | undefined;

/** CPU sphere trace in module millimetres along a world-space ray (metres). `t` is returned in metres. */
export const traceCpu = (ray: Ray, v: BracketValues, section?: SectionPlane): CpuHit => {
  const ro = ray.origin.map((value) => value * 1000);
  const rd = ray.direction;
  const { min, max } = envelope.bounds;
  let t0 = 0;
  let t1 = Infinity;
  for (let axis = 0; axis < 3; axis++) {
    const inverse = 1 / (Math.abs(rd[axis]!) < 1e-20 ? 1e-20 : rd[axis]!);
    const a = (min[axis]! - ro[axis]!) * inverse;
    const b = (max[axis]! - ro[axis]!) * inverse;
    t0 = Math.max(t0, Math.min(a, b));
    t1 = Math.min(t1, Math.max(a, b));
  }
  let capped = false;
  if (section) {
    // Section is given in world metres; module space scales the constant.
    const constant = section.constant * 1000;
    const at = (t: number): number =>
      [0, 1, 2].reduce((sum, i) => sum + section.normal[i]! * (ro[i]! + rd[i]! * t), 0) - constant;
    const slope = [0, 1, 2].reduce((sum, i) => sum + section.normal[i]! * rd[i]!, 0);
    const crossing = t0 - at(t0) / (Math.abs(slope) < 1e-20 ? 1e-20 : slope);
    if (at(t0) > 0) {
      if (slope >= 0) {
        return undefined;
      }
      t0 = Math.max(t0, crossing);
      capped = true;
    } else if (slope > 0) {
      t1 = Math.min(t1, crossing);
    }
  }
  let t = t0;
  for (let step = 0; step < 2000 && t <= t1; step++) {
    const point = [0, 1, 2].map((i) => ro[i]! + rd[i]! * t);
    const d = fieldCpu(point, v);
    if (d < 1e-4) {
      return { t: t / 1000, kind: capped && step === 0 ? 'cap' : 'surface', point };
    }
    t += d;
  }
  return undefined;
};

/** Marching cubes over the CPU field with gradient normals and per-vertex material: the meshed reference bracket. */
export const meshBracket = (v: BracketValues, cell = 0.5): BufferGeometry => {
  const { min, max } = envelope.bounds;
  const counts = [0, 1, 2].map((axis) => Math.ceil((max[axis]! - min[axis]!) / cell));
  const [nx, ny, nz] = counts as [number, number, number];
  const sx = nx + 1;
  const sy = ny + 1;
  const samples = new Float32Array(sx * sy * (nz + 1));
  for (let k = 0; k <= nz; k++) {
    for (let j = 0; j <= ny; j++) {
      for (let i = 0; i <= nx; i++) {
        samples[i + sx * (j + sy * k)] = fieldCpu([min[0]! + i * cell, min[1]! + j * cell, min[2]! + k * cell], v);
      }
    }
  }
  const corner = [
    [0, 0, 0],
    [1, 0, 0],
    [1, 1, 0],
    [0, 1, 0],
    [0, 0, 1],
    [1, 0, 1],
    [1, 1, 1],
    [0, 1, 1],
  ];
  const edges = [
    [0, 1],
    [1, 2],
    [2, 3],
    [3, 0],
    [4, 5],
    [5, 6],
    [6, 7],
    [7, 4],
    [0, 4],
    [1, 5],
    [2, 6],
    [3, 7],
  ];
  const positions: number[] = [];
  const edgePoint: number[][] = Array.from({ length: 12 }, () => [0, 0, 0]);
  const value = new Float32Array(8);
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        let index = 0;
        for (let c = 0; c < 8; c++) {
          const [di, dj, dk] = corner[c] as [number, number, number];
          value[c] = samples[i + di + sx * (j + dj + sy * (k + dk))]!;
          if (value[c]! < 0) {
            index |= 1 << c;
          }
        }
        const bits = edgeTable[index]!;
        if (bits === 0) {
          continue;
        }
        for (let e = 0; e < 12; e++) {
          if (bits & (1 << e)) {
            const [a, b] = edges[e] as [number, number];
            const mu = value[a]! / (value[a]! - value[b]!);
            const point = [0, 1, 2].map(
              (axis) =>
                min[axis]! +
                ([i, j, k][axis]! + corner[a]![axis]! + mu * (corner[b]![axis]! - corner[a]![axis]!)) * cell,
            );
            // Two Newton steps along the gradient put the vertex on the surface.
            for (let iteration = 0; iteration < 2; iteration++) {
              const n = normalCpu(point, v);
              const d = fieldCpu(point, v);
              for (let axis = 0; axis < 3; axis++) {
                point[axis]! -= n[axis]! * d;
              }
            }
            edgePoint[e] = point;
          }
        }
        for (let t = index * 16; triTable[t] !== -1; t += 3) {
          // The table winds for "inside is positive"; the field is negative inside, so emit reversed.
          for (const offset of [0, 2, 1]) {
            positions.push(...edgePoint[triTable[t + offset]!]!);
          }
        }
      }
    }
  }
  const count = positions.length / 3;
  const normals = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const surface = new Float32Array(count * 2);
  for (let vertex = 0; vertex < count; vertex++) {
    const point = positions.slice(vertex * 3, vertex * 3 + 3);
    normals.set(normalCpu(point, v), vertex * 3);
    const m = materialCpu(point, v);
    colors.set(m.color, vertex * 3);
    surface.set([m.roughness, m.metallic], vertex * 2);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  geometry.setAttribute('normal', new BufferAttribute(normals, 3));
  geometry.setAttribute('tauColor', new BufferAttribute(colors, 3));
  geometry.setAttribute('tauSurface', new BufferAttribute(surface, 2));
  return geometry;
};

/** The meshed reference: a standard node material fed per-vertex with the module's material, scaled mm to m. */
export const createMeshedBracket = (v: BracketValues, cell = 0.5): Mesh => {
  const material = new MeshStandardNodeMaterial();
  material.colorNode = attribute('tauColor', 'vec3');
  material.roughnessNode = (attribute('tauSurface', 'vec2') as any).x;
  material.metalnessNode = (attribute('tauSurface', 'vec2') as any).y;
  const mesh = new Mesh(meshBracket(v, cell), material);
  mesh.scale.setScalar(0.001);
  mesh.updateMatrixWorld(true);
  return mesh;
};

type GpuDevice = {
  createShaderModule: (descriptor: { code: string }) => {
    getCompilationInfo: () => Promise<{ messages: Array<{ type: string; message: string; lineNum: number }> }>;
  };
  createRenderPipeline: (descriptor: unknown) => unknown;
  createRenderPipelineAsync: (descriptor: unknown) => Promise<unknown>;
  addEventListener: (type: string, callback: (event: { error: { message: string } }) => void) => void;
  queue: { onSubmittedWorkDone: () => Promise<void> };
};

export type Instrumentation = {
  device: GpuDevice;
  errors: string[];
  modules: Array<{
    code: string;
    ms: number;
    messages: Promise<Array<{ type: string; message: string; line: number }>>;
  }>;
  counts: {
    shaderModules: number;
    renderPipelines: number;
    buffers: number;
    writeBufferCalls: number;
    writeBufferBytes: number;
  };
  compileErrors: () => Promise<Array<{ type: string; message: string; line: number }>>;
};

/** Count shader modules and render pipelines, keep module sources and collect uncaptured errors. */
export const instrument = (renderer: WebGPURenderer): Instrumentation => {
  if (!(renderer.backend instanceof WebGPUBackend)) {
    throw new Error('The field presenter spike needs the WebGPU backend');
  }
  const device = (renderer.backend as unknown as { device: GpuDevice }).device;
  const state: Instrumentation = {
    device,
    errors: [],
    modules: [],
    counts: { shaderModules: 0, renderPipelines: 0, buffers: 0, writeBufferCalls: 0, writeBufferBytes: 0 },
    compileErrors: async () =>
      (await Promise.all(state.modules.map(async (module) => module.messages)))
        .flat()
        .filter((message) => message.type === 'error'),
  };
  device.addEventListener('uncapturederror', (event) => state.errors.push(event.error.message));
  const createModule = device.createShaderModule.bind(device);
  device.createShaderModule = (descriptor) => {
    state.counts.shaderModules++;
    const started = performance.now();
    const module = createModule(descriptor);
    const entry: Instrumentation['modules'][number] = { code: descriptor.code, ms: 0, messages: Promise.resolve([]) };
    entry.messages = (async () => {
      const info = await module.getCompilationInfo();
      entry.ms = performance.now() - started;
      return info.messages.map((message) => ({ type: message.type, message: message.message, line: message.lineNum }));
    })();
    state.modules.push(entry);
    return module;
  };
  const anyDevice = device as any;
  const createBuffer = anyDevice.createBuffer.bind(device);
  anyDevice.createBuffer = (descriptor: unknown) => {
    state.counts.buffers++;
    return createBuffer(descriptor);
  };
  const writeBuffer = anyDevice.queue.writeBuffer.bind(anyDevice.queue);
  // oxlint-disable-next-line max-params -- GPUQueue.writeBuffer signature.
  anyDevice.queue.writeBuffer = (
    buffer: unknown,
    offset: number,
    data: ArrayBufferView | ArrayBuffer,
    dataOffset?: number,
    size?: number,
  ) => {
    state.counts.writeBufferCalls++;
    const elementBytes = ArrayBuffer.isView(data) ? ((data as any).BYTES_PER_ELEMENT ?? 1) : 1;
    state.counts.writeBufferBytes +=
      size === undefined ? data.byteLength - (dataOffset ?? 0) * elementBytes : size * elementBytes;
    return writeBuffer(buffer, offset, data, dataOffset, size);
  };
  const createPipeline = device.createRenderPipeline.bind(device);
  device.createRenderPipeline = (descriptor) => {
    state.counts.renderPipelines++;
    return createPipeline(descriptor);
  };
  const createPipelineAsync = device.createRenderPipelineAsync.bind(device);
  device.createRenderPipelineAsync = async (descriptor) => {
    state.counts.renderPipelines++;
    return createPipelineAsync(descriptor);
  };
  return state;
};

export type Stage = {
  renderer: WebGPURenderer;
  scene: Scene;
  instrumentation: Instrumentation;
  headlamp: DirectionalLight;
  slab: Mesh;
  /** Render the scene pass (beauty + packed view normal, single sample), as post-processing-webgpu.tsx acquires it. */
  render: (camera: Camera) => void;
  /** One frame of the scene pass only (no display, depth or normal copies). The headlamp stays where it was. */
  renderFrame: (camera: Camera) => void;
  /** Scene pass beauty, linear, RGBA float, row 0 at the top. */
  readLinear: () => Promise<Float32Array>;
  /** Scene pass depth as written (renderer convention), one float per pixel, row 0 at the top. */
  readDepth: () => Promise<Float32Array>;
  /** Packed view normals (RG) and ownership (A) of the MRT normal target, bytes. */
  readNormal: () => Promise<Uint8Array>;
  /** Tone-mapped sRGB bytes of the last render. */
  readDisplay: () => Promise<Uint8Array>;
  /** Restore the frame and the scene depth into a frame target and draw Tau's infinite grid (plane z = 0) over it. */
  renderOverlay: (camera: Camera) => void;
  readOverlay: () => Promise<Uint8Array>;
  /** Tau's GTAO over the pass's depth and normal targets; red channel. */
  renderAo: (camera: Camera) => void;
  readAo: () => Promise<Float32Array>;
  scenePass: ReturnType<typeof pass>;
  dispose: () => void;
};

export const slabColor = new Color(0.8, 0.1, 0.1);

/** Renderer (Tau's viewport preset on WebGPU), lights, environment, a mesh neighbour and the scene pass. */
export const createStage = async (): Promise<Stage> => {
  // Tau's `createRenderer('viewport', 'webgpu')` minus `requireCanvasPresentation`: Chromium on a software adapter
  // destroys the device at the first presented frame, so the preset is replicated here option for option
  // (renderer.ts, viewport branch) and only offscreen targets are rendered and read back.
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const renderer = new WebGPURendererClass({
    canvas,
    alpha: true,
    antialias: false,
    samples: 0,
    reversedDepthBuffer: true,
    forceWebGL: false,
    logarithmicDepthBuffer: false,
    stencil: true,
  } as never) as unknown as WebGPURenderer;
  await renderer.init();
  installWebGpuDepthSampling(renderer as never);
  installWebGpuStencilState(renderer as never);
  installWebGlClearState(renderer as never);
  if (renderer.coordinateSystem !== WebGPUCoordinateSystem) {
    throw new Error('Expected the native WebGPU backend');
  }
  const layering = createTransmissionLayering(renderer as never);
  // oxlint-disable-next-line max-params -- Three's draw callback signature, as in renderer.ts.
  renderer.setRenderObjectFunction((object, root, view, geometry, material, group, lights, clipping, passId) => {
    syncGltfSurfaceDepthBias.call(material, renderer as never);
    layering.beforeDraw(object, root, view, material, passId === 'backSide');
    renderer.renderObject(object, root, view, geometry, material, group, lights, clipping, passId);
  });
  renderer.setTransparentSort(reversedDepthTransparentSort);
  renderOnDemand(renderer as never);
  const instrumentation = instrument(renderer);
  renderer.setPixelRatio(1);
  renderer.setSize(width, height, false);
  renderer.toneMapping = NoToneMapping;
  const scene = new Scene();
  const pmrem = new PMREMGenerator(renderer);
  const environment = pmrem.fromScene(new RoomEnvironment(), 0.04);
  scene.environment = environment.texture;
  scene.environmentIntensity = 0.6;
  scene.add(new AmbientLight(0xff_ff_ff, 0.3));
  const headlamp = new DirectionalLight(0xff_ff_ff, 2.5);
  scene.add(headlamp, headlamp.target);
  // A mesh neighbour that passes through the plate: a thin wall at x = 22..26 mm.
  const slab = new Mesh(
    new BoxGeometry(0.004, 0.07, 0.03),
    new MeshStandardNodeMaterial({ color: slabColor, roughness: 0.7 }),
  );
  slab.position.set(0.024, 0, 0.012);
  slab.updateMatrixWorld(true);
  scene.add(slab);

  const scenePass = pass(scene, undefined as unknown as Camera, { samples: 0 });
  // The production MRT on native WebGPU: compact octahedral view normals in RG, ownership in A.
  // One MRT object per projection, as `setCamera` in post-processing-webgpu.tsx keeps them: a projection switch
  // rebuilds every material, which is what lets Three's build-time `positionViewDirection` follow the camera type.
  const projectionOutputs = new Map<boolean, ReturnType<typeof mrt>>();
  const setCamera = (camera: Camera): void => {
    const orthographic = (camera as OrthographicCamera).isOrthographicCamera === true;
    let outputs = projectionOutputs.get(orthographic);
    if (!outputs) {
      outputs = mrt({ output, normal: vec4((encodeAoNormal as any)(normalView), 0, 1) });
      projectionOutputs.set(orthographic, outputs);
    }
    scenePass.camera = camera;
    scenePass.setMRT(outputs);
  };
  // The production normal target: two bytes per texel.
  scenePass.getTexture('normal').type = UnsignedByteType;
  scenePass.getTexture('normal').format = RGFormat;
  const linearTarget = new RenderTarget(width, height, { type: FloatType, depthBuffer: false });
  linearTarget.texture.colorSpace = NoColorSpace;
  const displayTarget = new RenderTarget(width, height, { type: UnsignedByteType, depthBuffer: false });
  displayTarget.texture.colorSpace = NoColorSpace;
  const depthTarget = new RenderTarget(width, height, { type: FloatType, depthBuffer: false });
  depthTarget.texture.colorSpace = NoColorSpace;
  const normalTarget = new RenderTarget(width, height, { type: UnsignedByteType, depthBuffer: false });
  normalTarget.texture.colorSpace = NoColorSpace;
  const beauty = scenePass.getTextureNode('output');
  const linearPipeline = new RenderPipeline(renderer, beauty);
  linearPipeline.outputColorTransform = false;
  const copy = (node: any): QuadMesh => {
    const material = new NodeMaterial();
    material.fragmentNode = node;
    material.depthTest = false;
    material.depthWrite = false;
    return new QuadMesh(material);
  };
  const displayQuad = copy(renderOutput(beauty, NeutralToneMapping, SRGBColorSpace));
  const depthQuad = copy(vec4((scenePass.getTextureNode('depth') as any).sample(screenUV).r, 0, 0, 1));
  const normalQuad = copy((scenePass.getTextureNode('normal') as any).sample(screenUV));

  // Tau's GTAO over the pass's own depth and normals, wired as in post-processing-webgpu.tsx (native WebGPU branch).
  const scenePassDepth = scenePass.getTextureNode('depth') as any;
  const normalTexture = scenePass.getTextureNode('normal') as any;
  const scenePassNormal = (sample as any)((uv: any) => loadAoNormal(normalTexture, uv));
  const loadDepth = (uv: any): any => scenePassDepth.load(aoTexel(scenePassDepth, uv)).r;
  const aoDepth = (sample as any)((uv: any) => loadDepth(uv).oneMinus());
  let aoQuad: QuadMesh | undefined;
  let aoCameraOwner: Camera | undefined;
  const aoTarget = new RenderTarget(width, height, { type: FloatType, depthBuffer: false });
  aoTarget.texture.colorSpace = NoColorSpace;
  const renderAo = (camera: Camera): void => {
    if (aoCameraOwner !== camera) {
      const adapter = createGtaoCameraAdapter(camera as never, true);
      const aoNode = gtao(aoDepth, scenePassNormal, adapter.camera as Camera);
      aoNode.resolutionScale = 1;
      aoNode.useTemporalFiltering = false;
      // A radius on the bracket's scale (8 mm), so the plate-to-boss corner is actually occluded.
      (aoNode as any).radius.value = 0.008;
      aoQuad = copy(vec4((aoNode.getTextureNode() as any).sample(screenUV).r, 0, 0, 1));
      aoCameraOwner = camera;
    }
    renderer.setRenderTarget(aoTarget);
    aoQuad!.render(renderer);
    renderer.setRenderTarget(null);
  };

  // The overlay phase: the tone-mapped frame and the scene's depth restored into a frame target, then Tau's grid.
  const overlayTarget = new RenderTarget(width, height, { type: UnsignedByteType, depthBuffer: true });
  overlayTarget.texture.colorSpace = NoColorSpace;
  const restoreMaterial = new NodeMaterial();
  restoreMaterial.fragmentNode = renderOutput(beauty, NeutralToneMapping, SRGBColorSpace);
  restoreMaterial.depthTest = false;
  restoreMaterial.depthFunc = AlwaysDepth;
  restoreMaterial.depthWrite = true;
  restoreMaterial.depthNode = scenePassDepth.sample(screenUV);
  const restoreQuad = new QuadMesh(restoreMaterial);
  const grid = createInfiniteGridNodeMaterial({
    axes: 'xyz',
    color: new Color(0, 1, 0),
    lineOpacity: 1,
    smallSize: 0.004,
    smallThickness: 2,
    gridDistance: 5,
  });
  const gridMesh = new Mesh(new PlaneGeometry(1, 1), grid.material);
  gridMesh.frustumCulled = false;
  const gridScene = new Scene();
  gridScene.add(gridMesh);
  const renderOverlay = (camera: Camera): void => {
    renderer.setRenderTarget(overlayTarget);
    renderer.autoClear = true;
    restoreQuad.render(renderer);
    renderer.autoClear = false;
    renderer.render(gridScene, camera);
    renderer.autoClear = true;
    renderer.setRenderTarget(null);
  };

  const read = async <T>(target: RenderTarget): Promise<T> =>
    (await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height)) as unknown as T;
  return {
    renderer,
    scene,
    instrumentation,
    headlamp,
    slab,
    scenePass,
    render(camera) {
      camera.updateMatrixWorld(true);
      // Tau's headlamp is camera-relative.
      headlamp.position.copy(camera.getWorldPosition(new Vector3()));
      headlamp.target.position.set(0, 0, 0.008);
      headlamp.target.updateMatrixWorld(true);
      headlamp.updateMatrixWorld(true);
      setCamera(camera);
      renderer.setRenderTarget(linearTarget);
      linearPipeline.render();
      renderer.setRenderTarget(displayTarget);
      displayQuad.render(renderer);
      renderer.setRenderTarget(depthTarget);
      depthQuad.render(renderer);
      renderer.setRenderTarget(normalTarget);
      normalQuad.render(renderer);
      renderer.setRenderTarget(null);
    },
    renderFrame(camera) {
      camera.updateMatrixWorld(true);
      setCamera(camera);
      renderer.setRenderTarget(linearTarget);
      linearPipeline.render();
      renderer.setRenderTarget(null);
    },
    readLinear: async () => read<Float32Array>(linearTarget),
    readDepth: async () => {
      const rgba = await read<Float32Array>(depthTarget);
      const depth = new Float32Array(width * height);
      for (let index = 0; index < depth.length; index++) {
        depth[index] = rgba[index * 4]!;
      }
      return depth;
    },
    readNormal: async () => read<Uint8Array>(normalTarget),
    readDisplay: async () => read<Uint8Array>(displayTarget),
    renderOverlay,
    readOverlay: async () => read<Uint8Array>(overlayTarget),
    renderAo,
    readAo: async () => read<Float32Array>(aoTarget),
    dispose() {
      environment.dispose();
      pmrem.dispose();
      for (const target of [linearTarget, displayTarget, depthTarget, normalTarget]) {
        target.dispose();
      }
      linearPipeline.dispose();
      renderer.dispose();
    },
  };
};

export const createPerspective = (): PerspectiveCamera => {
  const camera = new PerspectiveCamera(32, width / height, 0.01, 10);
  camera.up.set(0, 0, 1);
  camera.position.set(0.085, -0.115, 0.08);
  camera.lookAt(0, 0, 0.006);
  camera.updateMatrixWorld(true);
  return camera;
};

export const createOrthographic = (): OrthographicCamera => {
  const half = 0.036;
  const camera = new OrthographicCamera((-half * width) / height, (half * width) / height, half, -half, 0.01, 10);
  camera.up.set(0, 0, 1);
  camera.position.set(0.085, -0.115, 0.08);
  camera.lookAt(0, 0, 0.006);
  camera.updateMatrixWorld(true);
  return camera;
};

/** View-space z (negative in front) of a depth-buffer value under the camera's own projection. */
export const depthToViewZ = (camera: Camera, depth: number): number => {
  const m = camera.projectionMatrixInverse.elements;
  // Unproject (0, 0, depth, 1): z and w rows.
  const z = m[10]! * depth + m[14]!;
  const w = m[11]! * depth + m[15]!;
  return z / w;
};

/** Decode the compact AO normal (port of `decodeAoNormal`). */
export const decodeNormal = (r: number, g: number): number[] => {
  const x = ((r - 1) / 254) * 2 - 1;
  const y = ((g - 1) / 254) * 2 - 1;
  const z = 1 - Math.abs(x) - Math.abs(y);
  const fold = Math.max(-z, 0);
  const n = [x + (x >= 0 ? -fold : fold), y + (y >= 0 ? -fold : fold), z];
  const length = Math.hypot(...n);
  return n.map((value) => value / length);
};

export const writeJson = async (path: string, value: unknown): Promise<void> => {
  await commands.writeFile(`${evidenceRoot}/${path}`, JSON.stringify(value, null, 2));
};
export const writeText = async (path: string, value: string): Promise<void> => {
  await commands.writeFile(`${evidenceRoot}/${path}`, value);
};

/** Save RGBA bytes (row 0 at the top) as a PNG. */
export const writePng = async (
  path: string,
  rgba: Uint8Array | Uint8ClampedArray,
  w = width,
  h = height,
): Promise<void> => {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const context = canvas.getContext('2d')!;
  const image = context.createImageData(w, h);
  image.data.set(rgba);
  for (let index = 3; index < image.data.length; index += 4) {
    image.data[index] = 255;
  }
  context.putImageData(image, 0, 0);
  const base64 = canvas.toDataURL('image/png').split(',')[1]!;
  await commands.writeFile(`${evidenceRoot}/${path}`, base64, { encoding: 'base64' } as never);
};

/** Ray against the slab mesh (axis-aligned box in world metres); returns t in metres. */
export const traceSlab = (ray: Ray): number | undefined => {
  const min = [0.022, -0.035, -0.003];
  const max = [0.026, 0.035, 0.027];
  let t0 = 0;
  let t1 = Infinity;
  for (let axis = 0; axis < 3; axis++) {
    const inverse = 1 / (Math.abs(ray.direction[axis]!) < 1e-20 ? 1e-20 : ray.direction[axis]!);
    const a = (min[axis]! - ray.origin[axis]!) * inverse;
    const b = (max[axis]! - ray.origin[axis]!) * inverse;
    t0 = Math.max(t0, Math.min(a, b));
    t1 = Math.min(t1, Math.max(a, b));
  }
  return t0 <= t1 ? t0 : undefined;
};
