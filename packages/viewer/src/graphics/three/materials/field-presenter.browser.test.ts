/* eslint-disable @typescript-eslint/naming-convention -- WGSL slot names (`m_width`, `boss_height`) are snake_case. */
/* oxlint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-explicit-any -- the scene pass and its texture nodes are untyped TSL. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AmbientLight,
  BoxGeometry,
  Color,
  DirectionalLight,
  FloatType,
  Group,
  Mesh,
  MeshBasicMaterial,
  NoColorSpace,
  NoToneMapping,
  OrthographicCamera,
  PerspectiveCamera,
  RGFormat,
  Raycaster,
  RenderTarget,
  Scene,
  UnsignedByteType,
  Vector2,
  Vector3,
  Vector4,
  WebGPUCoordinateSystem,
} from 'three';
import type { Camera } from 'three';
import {
  MeshStandardNodeMaterial,
  NodeMaterial,
  QuadMesh,
  RenderPipeline,
  WebGPUBackend,
  WebGPURenderer,
} from 'three/webgpu';
import { mrt, normalView, output, pass, screenUV, vec4 } from 'three/tsl';
import { createFieldProgram, planFieldPreview } from '@taucad/field-core';
import type { FieldProgram } from '@taucad/field-core';
import { installWebGpuDepthSampling } from '#graphics/three/webgpu-depth-sampling.js';
import { installWebGpuStencilState } from '#graphics/three/webgpu-stencil-state.js';
import { encodeAoNormal } from '#graphics/three/ao-normal.js';
import {
  FieldTextureBudgetError,
  countFieldTextures,
  createFieldPresenter,
  measureFieldTextures,
  setFieldTextureBudget,
} from '#graphics/three/materials/field-presenter.node.js';
import type { FieldPresenter } from '#graphics/three/materials/field-presenter.node.js';
import { createFieldTraceSource } from '#graphics/three/materials/field-trace.js';
import { checkFieldShader } from '#graphics/three/materials/field-shader-check.js';
import { createModelGpuPicker } from '#graphics/three/utils/model-gpu-pick.js';
import { getModelOwnMaterials } from '#graphics/three/materials/model-own-materials.js';
import type { ModelPickResult } from '#graphics/three/utils/model-gpu-pick.js';
import { createFieldComponentManifest } from '#graphics/metadata/field-component-manifest.js';
import { resolveSectionPieces } from '#graphics/section-cuts.js';
import { createSectionClip, writeSectionClip } from '#graphics/three/materials/section-clip.js';
import { createSectionStencilCaps } from '#graphics/three/utils/section-stencil-caps.js';
import type { FieldShaderDevice } from '#graphics/three/materials/field-shader-check.js';
// Read as text: the spec tsconfig lists no WGSL files.
import bracketCode from '#graphics/three/fixtures/field-bracket.module.wgsl?raw';
import texturedCode from '#graphics/three/fixtures/field-textured-clock.module.wgsl?raw';

// A row of RGBA8 texels must be a multiple of 256 bytes for an unpadded WebGPU readback: 64 texels.
const width = 192;
const height = 144;

type Values = { width: number; boss_height: number; hole_diameter: number; blend: number };
const values: Values = { width: 60, boss_height: 12, hole_diameter: 10, blend: 4 };

const bracketProgram = (overrides: Partial<Values> = {}): FieldProgram => {
  const v = { ...values, ...overrides };
  return createFieldProgram({
    code: bracketCode,
    entries: { field: 'm_field', material: 'm_material' },
    uniforms: [
      { name: 'm_width', type: 'f32', pointer: '/width', value: v.width },
      { name: 'm_boss_height', type: 'f32', pointer: '/boss_height', value: v.boss_height },
      { name: 'm_hole_diameter', type: 'f32', pointer: '/hole_diameter', value: v.hole_diameter },
      { name: 'm_blend', type: 'f32', pointer: '/blend', value: v.blend },
    ],
    bounds: { min: [-46, -21, -9], max: [46, 21, 39], quality: 'declared' },
    part: { id: 'bracket', name: 'Bracket' },
  });
};

const texturedProgram = (seed: number, { side = 8, width: slabWidth = 60 } = {}): FieldProgram =>
  createFieldProgram({
    code: texturedCode,
    entries: { field: 'm_field', material: 'm_material' },
    uniforms: [{ name: 'm_width', type: 'f32', pointer: '/width', value: slabWidth }],
    bounds: { min: [-34, -24, -12], max: [34, 24, 12] },
    distance: { quality: 'unknown', stepScale: 0.7 },
    part: { id: 'slab', name: 'Slab' },
    textures: [
      {
        name: 'noise',
        dimension: '3d',
        format: 'rgba8unorm',
        size: [4, 4, 4],
        filter: 'linear',
        address: 'repeat',
        texels: Uint8Array.from({ length: 4 * 4 * 4 * 4 }, (_, index) => (index * seed) % 256),
      },
      {
        name: 'height',
        dimension: '2d',
        format: 'r8unorm',
        size: [side, side, 1],
        filter: 'linear',
        address: 'mirror',
        texels: Uint8Array.from({ length: side * side }, (_, index) => (index * 4) % 256),
      },
    ],
    time: { name: 'm_time', default: 0, loop: 8 },
  });

// ---- CPU port of the bracket (millimetres, Z up), the reference the depth and normal rows compare against ----
const roundBox = (p: number[], half: number[], r: number): number => {
  const q = [0, 1, 2].map((axis) => Math.abs(p[axis]!) - half[axis]! + r);
  return Math.hypot(...q.map((value) => Math.max(value, 0))) + Math.min(Math.max(q[0]!, q[1]!, q[2]!), 0) - r;
};
const cappedCylinderZ = (p: number[], r: number, [z0, z1]: readonly [number, number]): number => {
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
const fieldCpu = (p: number[], v: Values): number => {
  const plate = roundBox(p, [0.5 * v.width, 20, 8], 3);
  const boss = cappedCylinderZ(p, 14, [0, 8 + v.boss_height]);
  return Math.max(unionRound(plate, boss, v.blend), -(Math.hypot(p[0]!, p[1]!) - 0.5 * v.hole_diameter));
};
const normalCpu = (p: number[], v: Values, offset = 0.01): number[] => {
  const n = [0, 1, 2].map((axis) => {
    const a = [...p];
    const b = [...p];
    a[axis]! += offset;
    b[axis]! -= offset;
    return fieldCpu(a, v) - fieldCpu(b, v);
  });
  const length = Math.hypot(...n) || 1;
  return n.map((value) => value / length);
};

type Ray = { origin: number[]; direction: number[] };

/** World-space ray (metres) through the centre of pixel (x, y), y down, for either camera. */
const pixelRay = (camera: Camera, x: number, y: number): Ray => {
  const ndcX = ((x + 0.5) / width) * 2 - 1;
  const ndcY = 1 - ((y + 0.5) / height) * 2;
  if ((camera as OrthographicCamera).isOrthographicCamera) {
    const ortho = camera as OrthographicCamera;
    const origin = new Vector3(
      (ndcX * (ortho.right - ortho.left)) / 2 / ortho.zoom,
      (ndcY * (ortho.top - ortho.bottom)) / 2 / ortho.zoom,
      0,
    ).applyMatrix4(camera.matrixWorld);
    return {
      origin: origin.toArray(),
      direction: new Vector3(0, 0, -1).transformDirection(camera.matrixWorld).toArray(),
    };
  }
  const perspective = camera as PerspectiveCamera;
  const tan = Math.tan((perspective.fov * Math.PI) / 360);
  const direction = new Vector3(ndcX * tan * perspective.aspect, ndcY * tan, -1)
    .normalize()
    .transformDirection(camera.matrixWorld);
  return { origin: camera.getWorldPosition(new Vector3()).toArray(), direction: direction.toArray() };
};

/** CPU sphere trace in module millimetres; `t` in metres. The module sits at the world origin, 1 mm = 0.001 m. */
const traceCpu = (ray: Ray, v: Values): { t: number; point: number[] } | undefined => {
  const ro = ray.origin.map((value) => value * 1000);
  const rd = ray.direction;
  const min = [-46, -21, -9];
  const max = [46, 21, 39];
  let t0 = 0;
  let t1 = Infinity;
  for (let axis = 0; axis < 3; axis++) {
    const inverse = 1 / (Math.abs(rd[axis]!) < 1e-20 ? 1e-20 : rd[axis]!);
    const a = (min[axis]! - ro[axis]!) * inverse;
    const b = (max[axis]! - ro[axis]!) * inverse;
    t0 = Math.max(t0, Math.min(a, b));
    t1 = Math.min(t1, Math.max(a, b));
  }
  const at = (distance: number): number[] => [0, 1, 2].map((i) => ro[i]! + rd[i]! * distance);
  let t = t0;
  for (let step = 0; step < 2000 && t <= t1; step++) {
    const point = at(t);
    const d = fieldCpu(point, v);
    if (d < 1e-4) {
      return { t: t / 1000, point };
    }
    t += d;
  }
  return undefined;
};

/** The slab neighbour, an axis-aligned box in world metres that passes through the plate; returns t in metres. */
const slabMin = [0.022, -0.035, -0.003];
const slabMax = [0.026, 0.035, 0.027];
const traceSlab = (ray: Ray): number | undefined => {
  let t0 = 0;
  let t1 = Infinity;
  for (let axis = 0; axis < 3; axis++) {
    const inverse = 1 / (Math.abs(ray.direction[axis]!) < 1e-20 ? 1e-20 : ray.direction[axis]!);
    const a = (slabMin[axis]! - ray.origin[axis]!) * inverse;
    const b = (slabMax[axis]! - ray.origin[axis]!) * inverse;
    t0 = Math.max(t0, Math.min(a, b));
    t1 = Math.min(t1, Math.max(a, b));
  }
  return t0 <= t1 ? t0 : undefined;
};

const depthToViewZ = (camera: Camera, depth: number): number => {
  const m = camera.projectionMatrixInverse.elements;
  return (m[10] * depth + m[14]) / (m[11] * depth + m[15]);
};

/** Decode the compact AO normal (port of `decodeAoNormal`). */
const decodeNormal = (r: number, g: number): number[] => {
  const x = ((r - 1) / 254) * 2 - 1;
  const y = ((g - 1) / 254) * 2 - 1;
  const z = 1 - Math.abs(x) - Math.abs(y);
  const fold = Math.max(-z, 0);
  const n = [x + (x >= 0 ? -fold : fold), y + (y >= 0 ? -fold : fold), z];
  const length = Math.hypot(...n);
  return n.map((value) => value / length);
};

const createPerspective = (): PerspectiveCamera => {
  const camera = new PerspectiveCamera(32, width / height, 0.01, 10);
  camera.up.set(0, 0, 1);
  camera.position.set(0.085, -0.115, 0.08);
  camera.lookAt(0, 0, 0.006);
  camera.updateMatrixWorld(true);
  return camera;
};

const createOrthographic = (): OrthographicCamera => {
  const half = 0.036;
  const camera = new OrthographicCamera((-half * width) / height, (half * width) / height, half, -half, 0.01, 10);
  camera.up.set(0, 0, 1);
  camera.position.set(0.085, -0.115, 0.08);
  camera.lookAt(0, 0, 0.006);
  camera.updateMatrixWorld(true);
  return camera;
};

type Stage = {
  renderer: WebGPURenderer;
  scene: Scene;
  errors: string[];
  modules: Array<{ code: string; messages: Promise<Array<{ type: string; message: string }>> }>;
  counts: { shaderModules: number; renderPipelines: number; textures: number };
  render: (camera: Camera) => void;
  readLinear: () => Promise<Float32Array>;
  readDepth: () => Promise<Float32Array>;
  readNormal: () => Promise<Uint8Array<ArrayBuffer>>;
  dispose: () => void;
};

/**
 * Waits for the GPU work submitted so far. Three's published `Backend` declaration omits `device`, so the queue is
 * checked here rather than asserted.
 */
const settle = async (renderer: WebGPURenderer): Promise<void> => {
  const device: unknown = Reflect.get(renderer.backend, 'device');
  const queue: unknown = typeof device === 'object' && device !== null ? Reflect.get(device, 'queue') : undefined;
  if (
    typeof queue !== 'object' ||
    queue === null ||
    !('onSubmittedWorkDone' in queue) ||
    typeof queue.onSubmittedWorkDone !== 'function'
  ) {
    throw new TypeError('The renderer has no WebGPU queue.');
  }
  await queue.onSubmittedWorkDone();
};

const readMessages = async (module: any): Promise<Array<{ type: string; message: string }>> => {
  const info = await module.getCompilationInfo();
  return info.messages.map((message: any) => ({ type: message.type, message: message.message }));
};

/** Tau's viewport preset on native WebGPU, offscreen: the scene pass with the production MRT normal target. */
const createStage = async (): Promise<Stage> => {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const renderer = new WebGPURenderer({
    canvas,
    alpha: true,
    antialias: false,
    samples: 0,
    reversedDepthBuffer: true,
    stencil: true,
  });
  await renderer.init();
  installWebGpuDepthSampling(renderer as unknown as Parameters<typeof installWebGpuDepthSampling>[0]);
  installWebGpuStencilState(renderer as unknown as Parameters<typeof installWebGpuStencilState>[0]);
  if (renderer.coordinateSystem !== WebGPUCoordinateSystem || !(renderer.backend instanceof WebGPUBackend)) {
    throw new Error('The field presenter needs the native WebGPU backend');
  }
  const { device } = renderer.backend as any;
  const errors: string[] = [];
  const modules: Stage['modules'] = [];
  const counts = { shaderModules: 0, renderPipelines: 0, textures: 0 };
  const createTexture = device.createTexture.bind(device);
  device.createTexture = (descriptor: unknown) => {
    counts.textures++;
    return createTexture(descriptor);
  };
  device.addEventListener('uncapturederror', (event: any) => errors.push(String(event.error.message)));
  const createModule = device.createShaderModule.bind(device);
  device.createShaderModule = (descriptor: { code: string }) => {
    counts.shaderModules++;
    const module = createModule(descriptor);
    modules.push({
      code: descriptor.code,
      messages: readMessages(module),
    });
    return module;
  };
  for (const name of ['createRenderPipeline', 'createRenderPipelineAsync'] as const) {
    const create = device[name].bind(device);
    device[name] = (descriptor: unknown) => {
      counts.renderPipelines++;
      return create(descriptor);
    };
  }
  renderer.setPixelRatio(1);
  renderer.setSize(width, height, false);
  renderer.toneMapping = NoToneMapping;
  const scene = new Scene();
  scene.add(new AmbientLight(0xff_ff_ff, 0.6));
  const headlamp = new DirectionalLight(0xff_ff_ff, 2.5);
  scene.add(headlamp, headlamp.target);
  const slab = new Mesh(
    new BoxGeometry(slabMax[0]! - slabMin[0]!, slabMax[1]! - slabMin[1]!, slabMax[2]! - slabMin[2]!),
    new MeshStandardNodeMaterial({ color: new Color(0.8, 0.1, 0.1), roughness: 0.7 }),
  );
  slab.position.set(0.024, 0, 0.012);
  slab.updateMatrixWorld(true);
  scene.add(slab);

  const scenePass = pass(scene, undefined as unknown as Camera, { samples: 0 });
  const outputs = new Map<boolean, ReturnType<typeof mrt>>();
  scenePass.getTexture('normal').type = UnsignedByteType;
  scenePass.getTexture('normal').format = RGFormat;
  const target = (type: typeof FloatType | typeof UnsignedByteType): RenderTarget => {
    const created = new RenderTarget(width, height, { type, depthBuffer: false });
    created.texture.colorSpace = NoColorSpace;
    return created;
  };
  const linearTarget = target(FloatType);
  const depthTarget = target(FloatType);
  const normalTarget = target(UnsignedByteType);
  const linearPipeline = new RenderPipeline(renderer, scenePass.getTextureNode('output'));
  linearPipeline.outputColorTransform = false;
  const copy = (node: any): QuadMesh => {
    const material = new NodeMaterial();
    material.fragmentNode = node;
    material.depthTest = false;
    material.depthWrite = false;
    return new QuadMesh(material);
  };
  const depthQuad = copy(vec4((scenePass.getTextureNode('depth') as any).sample(screenUV).r, 0, 0, 1));
  const normalQuad = copy((scenePass.getTextureNode('normal') as any).sample(screenUV));
  const read = async <T>(from: RenderTarget): Promise<T> =>
    (await renderer.readRenderTargetPixelsAsync(from, 0, 0, width, height)) as unknown as T;
  return {
    renderer,
    scene,
    errors,
    modules,
    counts,
    render(camera) {
      // The scene pass draws once per node frame, and Three's idle animation loop advances the frame only on its own
      // animation frames: two renders inside one of them would read the first's targets. Each render is a frame.
      (renderer as any)._nodes.nodeFrame.update();
      camera.updateMatrixWorld(true);
      headlamp.position.copy(camera.getWorldPosition(new Vector3()));
      headlamp.target.position.set(0, 0, 0.008);
      headlamp.target.updateMatrixWorld(true);
      headlamp.updateMatrixWorld(true);
      const orthographic = Boolean((camera as Partial<OrthographicCamera>).isOrthographicCamera);
      let projection = outputs.get(orthographic);
      if (!projection) {
        projection = mrt({ output, normal: vec4((encodeAoNormal as any)(normalView), 0, 1) });
        outputs.set(orthographic, projection);
      }
      scenePass.camera = camera;
      scenePass.setMRT(projection);
      renderer.setRenderTarget(linearTarget);
      linearPipeline.render();
      renderer.setRenderTarget(depthTarget);
      depthQuad.render(renderer);
      renderer.setRenderTarget(normalTarget);
      normalQuad.render(renderer);
      renderer.setRenderTarget(null);
    },
    readLinear: async () => read<Float32Array>(linearTarget),
    readDepth: async () => {
      const rgba = await read<Float32Array>(depthTarget);
      return Float32Array.from({ length: width * height }, (_, index) => rgba[index * 4]!);
    },
    readNormal: async () => read<Uint8Array<ArrayBuffer>>(normalTarget),
    dispose() {
      for (const each of [linearTarget, depthTarget, normalTarget]) {
        each.dispose();
      }
      linearPipeline.dispose();
      renderer.dispose();
    },
  };
};

/** The presenter placed as the viewer places it: inside a group that scales module millimetres to metres. */
const place = (stage: Stage, presenter: FieldPresenter): Group => {
  const group = new Group();
  group.scale.setScalar(0.001);
  group.add(presenter.mesh);
  stage.scene.add(group);
  group.updateMatrixWorld(true);
  presenter.setModuleToWorld(group.matrixWorld);
  return group;
};

const compileErrors = async (stage: Stage): Promise<string[]> => {
  const messages = await Promise.all(stage.modules.map(async (module) => module.messages));
  return messages
    .flat()
    .filter((message) => message.type === 'error')
    .map((message) => message.message);
};

let stage: Stage;
let presenter: FieldPresenter;
let group: Group;

beforeAll(async () => {
  stage = await createStage();
  presenter = createFieldPresenter(bracketProgram());
  group = place(stage, presenter);
});

afterAll(() => {
  presenter.dispose();
  stage.dispose();
});

describe.each([
  ['perspective', createPerspective],
  ['orthographic', createOrthographic],
] as const)('the field presenter in the scene pass, %s camera', (_name, createCamera) => {
  it('should write depth and normals that match the CPU sphere trace, behind and in front of a mesh', async () => {
    const camera = createCamera();
    stage.render(camera);
    const linear = await stage.readLinear();
    const depth = await stage.readDepth();
    const normal = await stage.readNormal();
    const clearDepth = depth[0]!;

    let interior = 0;
    let wrongObject = 0;
    const depthErrors: number[] = [];
    const plateTop: number[] = [];
    const bossSide: number[] = [];
    const toView = (n: number[]): number[] => new Vector3(...n).transformDirection(camera.matrixWorldInverse).toArray();
    const angle = (a: number[], b: number[]): number =>
      (Math.acos(Math.min(1, a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!)) * 180) / Math.PI;
    // The CPU expectation per pixel, then S-02's edge rule: an edge pixel's 3x3 neighbourhood changes object, jumps in
    // depth by more than 2.5 mm or turns its normal by more than 20 degrees. Rows compare interior pixels only.
    type Expected = { kind: 'field' | 'slab' | 'none'; viewZ: number; point?: number[]; normal?: number[] };
    const expected: Expected[] = [];
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const ray = pixelRay(camera, x, y);
        const hit = traceCpu(ray, values);
        const slab = traceSlab(ray);
        const viewZ = (t: number): number =>
          new Vector3(...ray.origin)
            .addScaledVector(new Vector3(...ray.direction), t)
            .applyMatrix4(camera.matrixWorldInverse).z;
        if (hit && (slab === undefined || hit.t <= slab)) {
          expected.push({ kind: 'field', viewZ: viewZ(hit.t), point: hit.point, normal: normalCpu(hit.point, values) });
        } else {
          expected.push(slab === undefined ? { kind: 'none', viewZ: 0 } : { kind: 'slab', viewZ: viewZ(slab) });
        }
      }
    }
    const isEdge = (x: number, y: number): boolean => {
      const self = expected[y * width + x]!;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const other = expected[(y + dy) * width + x + dx]!;
          const turned =
            self.normal && other.normal
              ? self.normal[0]! * other.normal[0]! +
                  self.normal[1]! * other.normal[1]! +
                  self.normal[2]! * other.normal[2]! <
                Math.cos((20 * Math.PI) / 180)
              : false;
          if (other.kind !== self.kind || Math.abs(other.viewZ - self.viewZ) > 0.0025 || turned) {
            return true;
          }
        }
      }
      return false;
    };
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        if (isEdge(x, y)) {
          continue;
        }
        interior++;
        const index = y * width + x;
        const pixel = expected[index]!;
        const r = linear[index * 4]!;
        const g = linear[index * 4 + 1]!;
        const b = linear[index * 4 + 2]!;
        const seen = depth[index] === clearDepth ? 'none' : r > 2.5 * g && r > 2.5 * b ? 'slab' : 'field';
        if (seen !== pixel.kind) {
          wrongObject++;
          continue;
        }
        if (pixel.kind !== 'field') {
          continue;
        }
        depthErrors.push(Math.abs(depthToViewZ(camera, depth[index]!) - pixel.viewZ) * 1000);
        const [px, py, pz] = pixel.point as [number, number, number];
        const radius = Math.hypot(px, py);
        const decoded = decodeNormal(normal[index * 4]!, normal[index * 4 + 1]!);
        if (Math.abs(pz - 8) < 0.01 && radius > 20 && Math.abs(px) < 26 && Math.abs(py) < 16) {
          plateTop.push(angle(decoded, toView([0, 0, 1])));
        }
        if (Math.abs(radius - 14) < 0.01 && pz > 13 && pz < 19) {
          bossSide.push(angle(decoded, toView(pixel.normal!)));
        }
      }
    }
    expect(stage.errors).toEqual([]);
    expect(await compileErrors(stage)).toEqual([]);
    expect(depthErrors.length).toBeGreaterThan(1500);
    // Tolerances of S-02, declared before it measured: no wrong object in front, 0.05 mm depth, 2 degrees normal.
    expect(wrongObject / interior).toBe(0);
    expect(Math.max(...depthErrors)).toBeLessThanOrEqual(0.05);
    expect(plateTop.length).toBeGreaterThan(20);
    expect(bossSide.length).toBeGreaterThan(20);
    expect(Math.max(...plateTop)).toBeLessThanOrEqual(2);
    expect(Math.max(...bossSide)).toBeLessThanOrEqual(2);
  });
});

describe('the field presenter generated shader', () => {
  it('should call tau_trace once and the field from two call sites, with hits assigned at function scope', () => {
    // Its own frame: the modules this row reads must not depend on which rows ran before it.
    stage.render(createPerspective());
    const fragment = stage.modules.find(
      (module) => module.code.includes('fn tau_trace') && module.code.includes('@fragment'),
    );
    expect(fragment).toBeDefined();
    const code = fragment!.code.replaceAll(/\/\/.*$/gm, '');
    const callSites = (name: string): number => [...code.matchAll(new RegExp(`(?<!fn )\\b${name}\\s*\\(`, 'g'))].length;
    expect(callSites('tau_trace')).toBe(1);
    expect(callSites('m_field')).toBe(2);
    expect(callSites('m_material')).toBe(1);
    // The hit is assigned once, outside any branch of the fragment's main function.
    const main = code.slice(code.indexOf('@fragment'));
    const assignment = main.search(/tauHit\s*=\s*tau_trace\s*\(/);
    expect(assignment).toBeGreaterThan(-1);
    const before = main.slice(0, assignment);
    expect([...before.matchAll(/{/g)].length - [...before.matchAll(/}/g)].length).toBe(1);
  });
});

describe('the field presenter trace pass (FP-1)', () => {
  it('should trace once per camera or slot change and not for 100 frames that change nothing it reads', async () => {
    const camera = createPerspective();
    stage.render(camera);
    const start = presenter.countTraces();
    // Hover, selection and gizmo highlights ask for frames that change no trace input: each reads the G-buffer.
    for (let frame = 0; frame < 100; frame++) {
      stage.render(camera);
    }
    expect(presenter.countTraces() - start).toBe(0);

    camera.position.x += 0.002;
    camera.updateMatrixWorld(true);
    stage.render(camera);
    stage.render(camera);
    expect(presenter.countTraces() - start).toBe(1);

    presenter.writeValues({ m_width: 62 });
    stage.render(camera);
    stage.render(camera);
    expect(presenter.countTraces() - start).toBe(2);

    const orthographic = createOrthographic();
    stage.render(orthographic);
    stage.render(orthographic);
    expect(presenter.countTraces() - start).toBe(3);
    presenter.writeValues(bracketProgram().uniforms.values);
    stage.render(camera);
    await settle(stage.renderer);
    expect(stage.errors).toEqual([]);
  });

  it('should create no module, pipeline, texture or target across 600 slot writes (P-6)', async () => {
    const camera = createPerspective();
    presenter.writeValues({ m_width: 61 });
    stage.render(camera);
    await settle(stage.renderer);
    const before = { ...stage.counts };
    const traces = presenter.countTraces();
    for (let write = 0; write < 600; write++) {
      presenter.writeValues({ m_width: 60 + (write % 20), m_blend: 2 + (write % 5) });
      stage.render(camera);
    }
    await settle(stage.renderer);

    expect(presenter.countTraces() - traces).toBe(600);
    expect(stage.counts).toEqual(before);
    expect(stage.errors).toEqual([]);
    presenter.writeValues(bracketProgram().uniforms.values);
    // 600 traced frames on SwiftShader: about 35 s on a workstation.
  }, 240_000);

  it('should trace the field in its own fragment pass, and resolve the scene from the G-buffer with no module code', () => {
    stage.render(createPerspective());
    const resolve = stage.modules.filter(
      (module) =>
        module.code.includes('@fragment') &&
        module.code.includes('tauResolvedPoint') &&
        !module.code.includes('fn tau_trace'),
    );
    expect(resolve.length).toBeGreaterThan(0);
    for (const module of resolve) {
      expect(module.code).not.toContain('m_field');
    }
  });
});

describe('the field presenter cone prepass (FP-4)', () => {
  /** The camera inside the bracket's bounds box, above the boss and outside the solid, looking down at it. */
  const createInsideBox = (): PerspectiveCamera => {
    const camera = new PerspectiveCamera(70, width / height, 0.001, 10);
    camera.up.set(0, 0, 1);
    camera.position.set(0.035, 0.015, 0.03);
    camera.lookAt(0, 0, 0.004);
    camera.updateMatrixWorld(true);
    return camera;
  };
  // The bracket cut down its middle: x > 0 removed, the cap on the plane x = 0 facing the cameras.
  const cut = sectionOf([[[1, 0, 0, 0]]]);
  const cases = [
    ['perspective', createPerspective, false],
    ['orthographic', createOrthographic, false],
    ['perspective through a section cut', createPerspective, true],
    ['orthographic through a section cut', createOrthographic, true],
    ['from inside the bounds box', createInsideBox, false],
  ] as const;

  it.each(cases)('should draw what the plain march draws, %s', async (_name, createCamera, isCut) => {
    const plain = createFieldPresenter(bracketProgram(), { conePrepass: false });
    const plainGroup = place(stage, plain);
    const camera = createCamera();
    const draw = async (shown: Group): Promise<Float32Array> => {
      group.visible = shown === group;
      plainGroup.visible = shown === plainGroup;
      stage.render(camera);
      return stage.readDepth();
    };
    let withCone: Float32Array;
    let withoutCone: Float32Array;
    try {
      for (const each of [presenter, plain]) {
        each.writeSection(isCut ? cut : sectionOf([]));
        // A new state: the earlier rows may have traced this camera already.
        each.writeValues(bracketProgram().uniforms.values);
      }
      const conePasses = presenter.countConePasses();
      withCone = await draw(group);
      withoutCone = await draw(plainGroup);
      expect(presenter.countConePasses() - conePasses).toBe(2);
      expect(plain.countConePasses()).toBe(0);
    } finally {
      group.visible = true;
      stage.scene.remove(plainGroup);
      plain.dispose();
      presenter.writeSection(sectionOf([]));
    }

    const clearDepth = withoutCone[0]!;
    let drawn = 0;
    let differentCoverage = 0;
    let deepest = 0;
    for (const [index, depth] of withoutCone.entries()) {
      const isPlainDrawn = depth !== clearDepth;
      const isConeDrawn = withCone[index] !== clearDepth;
      drawn += isPlainDrawn ? 1 : 0;
      if (isPlainDrawn !== isConeDrawn) {
        differentCoverage++;
      } else if (isPlainDrawn) {
        const coneZ = depthToViewZ(camera, withCone[index]!);
        let apart = Math.abs(coneZ - depthToViewZ(camera, depth)) * 1000;
        if (apart > 0.05 && !isCut) {
          // Where the two marches part, the CPU sphere trace decides: the cone's start must not be what is off. (One
          // grazing pixel from inside the box, measured: the plain march 0.59 mm short, the cone within 1 um.)
          const ray = pixelRay(camera, index % width, Math.floor(index / width));
          const hit = traceCpu(ray, values);
          const slab = traceSlab(ray);
          const t = Math.min(hit?.t ?? Infinity, slab ?? Infinity);
          const cpuZ = new Vector3(...ray.origin)
            .addScaledVector(new Vector3(...ray.direction), t)
            .applyMatrix4(camera.matrixWorldInverse).z;
          apart = Math.abs(coneZ - cpuZ) * 1000;
        }
        deepest = Math.max(deepest, apart);
      }
    }
    expect(stage.errors).toEqual([]);
    expect(drawn).toBeGreaterThan(2000);
    // A start moves only where the march begins (P-2): the same pixels, at the same depth as S-02 holds it.
    expect(differentCoverage).toBe(0);
    expect(deepest).toBeLessThanOrEqual(0.05);
  });

  it('should run only for a field that bounds its distance, and stop when an adopted program has no bound', async () => {
    const camera = createPerspective();
    const textured = createFieldPresenter(texturedProgram(3));
    group.visible = false;
    const texturedGroup = place(stage, textured);
    stage.render(camera);
    expect(textured.countTraces()).toBe(1);
    expect(textured.countConePasses()).toBe(0);
    stage.scene.remove(texturedGroup);
    textured.dispose();
    group.visible = true;

    // The same module adopted with no distance bound: its traces start every ray at 0, with no shader created.
    stage.render(camera);
    const before = { ...stage.counts };
    const passes = presenter.countConePasses();
    presenter.adopt({ ...bracketProgram({ width: 61 }), distance: { quality: 'unknown', stepScale: 1 } });
    stage.render(camera);
    expect(presenter.countConePasses()).toBe(passes);
    presenter.adopt(bracketProgram());
    stage.render(camera);
    expect(presenter.countConePasses()).toBe(passes + 2);
    expect(stage.counts).toEqual(before);
    expect(stage.errors).toEqual([]);
  });
});

describe('the field presenter lifecycle', () => {
  it('should adopt an equal module hash and write new values without a shader module or pipeline', async () => {
    const camera = createPerspective();
    stage.render(camera);
    const before = { ...stage.counts };
    const wider = bracketProgram({ width: 80, blend: 0 });
    expect(wider.module.hash).toBe(presenter.moduleHash);
    presenter.adopt(wider);
    stage.render(camera);
    presenter.writeValues({ m_width: 40 });
    stage.render(camera);
    await settle(stage.renderer);

    expect(stage.counts).toEqual(before);
    expect(stage.errors).toEqual([]);
  });

  it('should preview a drag on uniforms with no module or pipeline, and commit to the same pixels', async () => {
    const camera = createPerspective();
    const committed = bracketProgram();
    presenter.adopt(committed);
    stage.render(camera);
    const atRest = await stage.readLinear();
    const before = { ...stage.counts };

    // A drag of Width from 60 to 80 mm: one planned sample per frame, each a uniform write.
    let last: Readonly<Record<string, unknown>> = {};
    for (let width = 62; width <= 80; width += 2) {
      const plan = planFieldPreview(committed, { '/width': width });
      if (plan.lane !== 'uniforms') {
        throw new Error(`Width took the ${plan.lane} lane`);
      }
      presenter.writeValues(plan.values);
      stage.render(camera);
      last = plan.values;
    }
    expect(last).toMatchObject({ m_width: 80 });
    const preview = {
      linear: await stage.readLinear(),
      depth: await stage.readDepth(),
      normal: await stage.readNormal(),
    };

    // The release commits; the committed artifact returns with the same module hash and is adopted in place.
    presenter.adopt(bracketProgram({ width: 80 }));
    stage.render(camera);
    expect(countDifferent(await stage.readLinear(), preview.linear)).toBe(0);
    expect(countDifferent(await stage.readDepth(), preview.depth)).toBe(0);
    expect([...(await stage.readNormal())]).toEqual([...preview.normal]);

    // A drag that is not committed writes the committed values back.
    presenter.writeValues(committed.uniforms.values);
    stage.render(camera);
    expect(countDifferent(await stage.readLinear(), atRest)).toBe(0);
    await settle(stage.renderer);
    expect(stage.counts).toEqual(before);
    expect(stage.errors).toEqual([]);
    presenter.adopt(committed);
  });

  it('should refuse a program with another module hash', () => {
    const other = createFieldProgram({
      code: `${bracketCode}\nfn m_unused() {}\n`,
      entries: { field: 'm_field', material: 'm_material' },
      uniforms: bracketProgram().uniforms.members.map(({ name, type, pointer }) => ({
        name,
        type,
        pointer,
        value: 1,
      })),
      bounds: { min: [-46, -21, -9], max: [46, 21, 39] },
      part: { id: 'bracket', name: 'Bracket' },
    });

    expect(() => {
      presenter.adopt(other);
    }).toThrow('another module.hash');
  });

  it('should draw a textured, clocked module and share each texture until its last user goes', async () => {
    presenter.writeValues(bracketProgram().uniforms.values);
    group.visible = false;
    // The frame without the field: the slab neighbour alone. Field pixels are those whose depth the field changes.
    stage.render(createPerspective());
    const without = await stage.readDepth();
    const textured = createFieldPresenter(texturedProgram(37));
    const second = createFieldPresenter(texturedProgram(37));
    expect(countFieldTextures()).toBe(2);
    const texturedGroup = place(stage, textured);
    textured.setTime(1.5);
    stage.render(createPerspective());
    const depth = await stage.readDepth();
    const drawn = depth.filter((value, index) => value !== without[index]).length;

    textured.adopt(texturedProgram(53));
    expect(countFieldTextures()).toBe(3);
    second.dispose();
    textured.dispose();
    stage.scene.remove(texturedGroup);
    group.visible = true;

    expect(stage.errors).toEqual([]);
    expect(await compileErrors(stage)).toEqual([]);
    expect(drawn).toBeGreaterThan(1000);
    expect(countFieldTextures()).toBe(0);
  });
});

// ---- Rows for the post-merge review of the presenter (#3723) ----

/** Draw one presenter alone, the bracket hidden, and read its depth and normal targets. */
const drawAlone = async (
  drawn: FieldPresenter,
  camera: Camera = createPerspective(),
): Promise<{ depth: Float32Array; normal: Uint8Array<ArrayBuffer> }> => {
  group.visible = false;
  const holder = place(stage, drawn);
  stage.render(camera);
  const depth = await stage.readDepth();
  const normal = await stage.readNormal();
  stage.scene.remove(holder);
  holder.remove(drawn.mesh);
  group.visible = true;
  return { depth, normal };
};

const depthAlone = async (drawn: FieldPresenter): Promise<Float32Array> => {
  const { depth } = await drawAlone(drawn);
  return depth;
};

const countDifferent = (a: Float32Array, b: Float32Array): number =>
  a.reduce((count, value, index) => count + (value === b[index] ? 0 : 1), 0);

const r8 = (name: string, dimension: '2d' | '3d', texels: number[]) =>
  ({
    name,
    dimension,
    format: 'r8unorm',
    size: [2, 2, 1],
    filter: 'nearest',
    address: 'clamp',
    texels: Uint8Array.from(texels),
  }) as const;

/** A box whose top rises with texture `b` only; `a` is bound and never read. */
const twoSlotProgram = (a: number[], b: number[]): FieldProgram =>
  createFieldProgram({
    code: [
      'fn m_field(p: vec3f, a: texture_2d<f32>, a_sampler: sampler, b: texture_2d<f32>, b_sampler: sampler) -> f32 {',
      '  let lift = textureSampleLevel(b, b_sampler, p.xy / 40.0 + 0.5, 0.0).r * 6.0;',
      '  return max(abs(p.x) - 15.0, max(abs(p.y) - 15.0, abs(p.z) - 4.0 - lift));',
      '}',
    ].join('\n'),
    entries: { field: 'm_field' },
    uniforms: [],
    bounds: { min: [-17, -17, -12], max: [17, 17, 12] },
    part: { id: 'box', name: 'Box' },
    textures: [r8('a', '2d', a), r8('b', '2d', b)],
  });

/** A ball that moves along x with the clock: 5 mm a second. */
const clockedProgram = (initial: number): FieldProgram =>
  createFieldProgram({
    code: 'var<private> m_time: f32;\nfn m_field(p: vec3f) -> f32 { return length(p - vec3f(m_time * 5.0, 0.0, 0.0)) - 8.0; }',
    entries: { field: 'm_field' },
    uniforms: [],
    bounds: { min: [-10, -10, -10], max: [30, 10, 10] },
    part: { id: 'ball', name: 'Ball' },
    time: { name: 'm_time', default: initial },
  });

describe('the field presenter after review', () => {
  it('should keep a 2D and a 3D texture with the same bytes apart', async () => {
    const flat = createFieldPresenter(
      createFieldProgram({
        code: 'fn m_field(p: vec3f, t: texture_2d<f32>, s: sampler) -> f32 { return length(p) - 10.0 - textureSampleLevel(t, s, p.xy / 20.0, 0.0).r; }',
        entries: { field: 'm_field' },
        uniforms: [],
        bounds: { min: [-12, -12, -12], max: [12, 12, 12] },
        part: { id: 'ball', name: 'Ball' },
        textures: [r8('t', '2d', [0, 64, 128, 255])],
      }),
    );
    const solid = createFieldPresenter(
      createFieldProgram({
        code: 'fn m_field(p: vec3f, t: texture_3d<f32>, s: sampler) -> f32 { return length(p) - 10.0 - textureSampleLevel(t, s, p / 20.0, 0.0).r; }',
        entries: { field: 'm_field' },
        uniforms: [],
        bounds: { min: [-12, -12, -12], max: [12, 12, 12] },
        part: { id: 'ball', name: 'Ball' },
        textures: [r8('t', '3d', [0, 64, 128, 255])],
      }),
    );
    expect(countFieldTextures()).toBe(2);
    const away = createFieldPresenter(clockedProgram(100));
    const empty = await drawAlone(away);
    away.dispose();
    const flatDepth = await depthAlone(flat);
    const solidDepth = await depthAlone(solid);
    flat.dispose();
    solid.dispose();

    expect(stage.errors).toEqual([]);
    expect(await compileErrors(stage)).toEqual([]);
    expect(countDifferent(flatDepth, empty.depth)).toBeGreaterThan(100);
    expect(countDifferent(solidDepth, empty.depth)).toBeGreaterThan(100);
    expect(countFieldTextures()).toBe(0);
  });

  it('should let an adopt change one of two slots that started with the same texture', async () => {
    const zero = [0, 0, 0, 0];
    const full = [255, 255, 255, 255];
    const adopted = createFieldPresenter(twoSlotProgram(zero, zero));
    // Three gives two nodes with one texture object one binding; the second slot holds its own copy.
    expect(countFieldTextures()).toBe(1);
    const before = await depthAlone(adopted);
    adopted.adopt(twoSlotProgram(zero, full));
    const after = await depthAlone(adopted);
    const fresh = createFieldPresenter(twoSlotProgram(zero, full));
    const reference = await depthAlone(fresh);
    adopted.dispose();
    fresh.dispose();

    expect(stage.errors).toEqual([]);
    expect(countDifferent(before, reference)).toBeGreaterThan(100);
    expect(countDifferent(after, reference)).toBe(0);
    expect(countFieldTextures()).toBe(0);
  });

  it('should rest an adopted clock at the new default, and keep a clock the host drives', async () => {
    const resting = createFieldPresenter(clockedProgram(0));
    resting.adopt(clockedProgram(2));
    const adopted = await depthAlone(resting);
    const fresh = createFieldPresenter(clockedProgram(2));
    const reference = await depthAlone(fresh);
    const original = createFieldPresenter(clockedProgram(0));
    const atZero = await depthAlone(original);

    resting.setTime(0);
    resting.adopt(clockedProgram(3));
    const driven = await depthAlone(resting);
    resting.setTime(undefined);
    const released = await depthAlone(resting);
    const atThree = createFieldPresenter(clockedProgram(3));
    const threeReference = await depthAlone(atThree);
    for (const each of [resting, fresh, original, atThree]) {
      each.dispose();
    }

    expect(countDifferent(adopted, reference)).toBe(0);
    expect(countDifferent(atZero, reference)).toBeGreaterThan(40);
    expect(countDifferent(driven, atZero)).toBe(0);
    expect(countDifferent(released, threeReference)).toBe(0);
  });

  it('should show the surface where a ray that starts inside the solid leaves it', async () => {
    // The eye at (20, -10, 0) mm is inside the bracket's plate; looking along +y it sees the plate's far face.
    const camera = new PerspectiveCamera(40, width / height, 0.001, 10);
    camera.up.set(0, 0, 1);
    camera.position.set(0.02, -0.01, 0);
    camera.lookAt(0.02, 1, 0);
    camera.updateMatrixWorld(true);
    group.visible = true;
    stage.render(camera);
    const depth = await stage.readDepth();
    const normal = await stage.readNormal();
    const index = Math.floor(height / 2) * width + Math.floor(width / 2);
    const viewZ = depthToViewZ(camera, depth[index]!);
    const decoded = decodeNormal(normal[index * 4]!, normal[index * 4 + 1]!);

    expect(stage.errors).toEqual([]);
    // The plate's face y = 20 mm is 30 mm ahead.
    expect(Math.abs(-viewZ - 0.03) * 1000).toBeLessThanOrEqual(0.05);
    // Shaded as the face it shows: towards the eye.
    expect(decoded[2]).toBeGreaterThan(0.95);
  });

  it('should find the exit of a field with no distance bound when its first inside step passes it', async () => {
    // The quadric dot(p, p) - 100 grows faster than distance: from the eye at (5, 0, 0) mm the first step, 75 / |grad| = 7.5 mm,
    // passes the exit 5 mm ahead and the end of the box. The march bisects back to the surface.
    const quadric = createFieldPresenter(
      createFieldProgram({
        code: 'fn m_field(p: vec3f) -> f32 { return dot(p, p) - 100.0; }',
        entries: { field: 'm_field' },
        uniforms: [],
        bounds: { min: [-12, -12, -12], max: [12, 12, 12] },
        distance: { quality: 'unknown', stepScale: 1 },
        part: { id: 'ball', name: 'Ball' },
      }),
    );
    const camera = new PerspectiveCamera(40, width / height, 0.001, 10);
    camera.up.set(0, 0, 1);
    camera.position.set(0.005, 0, 0);
    camera.lookAt(1, 0, 0);
    camera.updateMatrixWorld(true);
    const { depth, normal } = await drawAlone(quadric, camera);
    quadric.dispose();
    const index = Math.floor(height / 2) * width + Math.floor(width / 2);

    expect(stage.errors).toEqual([]);
    expect(Math.abs(-depthToViewZ(camera, depth[index]!) - 0.005) * 1000).toBeLessThanOrEqual(0.05);
    expect(decodeNormal(normal[index * 4]!, normal[index * 4 + 1]!)[2]).toBeGreaterThan(0.95);
  });

  it('should keep a ray parallel to a box face, starting on it or a rounding step outside, inside the box', async () => {
    const { glue } = createFieldTraceSource(bracketProgram());
    const clip = glue.slice(glue.indexOf('fn tau_clip_box'), glue.indexOf('fn tau_hit_normal_of'));
    const rays: Array<[number[], number[]]> = [
      [
        [10, 0, 20],
        [0, 0, -1],
      ],
      [
        [10.0001, 0, 20],
        [0, 0, -1],
      ],
      [
        [11, 0, 20],
        [0, 0, -1],
      ],
      [
        [10, 0, 20],
        [1e-9, 0, -1],
      ],
      [
        [-10, -10, 20],
        [0, 0, -1],
      ],
      [
        [0, 0, 0],
        [1, 0, 0],
      ],
    ];
    const { device } = stage.renderer.backend as any;
    const module = device.createShaderModule({
      code: `${clip}
struct Ray { ro: vec4f, rd: vec4f }
@group(0) @binding(0) var<storage, read> rays: array<Ray>;
@group(0) @binding(1) var<storage, read_write> spans: array<vec2f>;
@compute @workgroup_size(1) fn main(@builtin(global_invocation_id) id: vec3u) {
  spans[id.x] = tau_clip_box(rays[id.x].ro.xyz, rays[id.x].rd.xyz, vec3f(-10.0), vec3f(10.0), 0.002);
}`,
    });
    const usage = (globalThis as any).GPUBufferUsage;
    /* oxlint-disable no-bitwise -- GPU buffer usage flags. */
    const input = device.createBuffer({ size: rays.length * 32, usage: usage.STORAGE | usage.COPY_DST });
    device.queue.writeBuffer(input, 0, Float32Array.from(rays.flatMap(([ro, rd]) => [...ro, 0, ...rd, 0])));
    const output = device.createBuffer({ size: rays.length * 8, usage: usage.STORAGE | usage.COPY_SRC });
    const readback = device.createBuffer({ size: rays.length * 8, usage: usage.MAP_READ | usage.COPY_DST });
    /* oxlint-enable no-bitwise */
    const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'main' } });
    const bindGroup = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: input } },
        { binding: 1, resource: { buffer: output } },
      ],
    });
    const encoder = device.createCommandEncoder();
    const passEncoder = encoder.beginComputePass();
    passEncoder.setPipeline(pipeline);
    passEncoder.setBindGroup(0, bindGroup);
    passEncoder.dispatchWorkgroups(rays.length);
    passEncoder.end();
    encoder.copyBufferToBuffer(output, 0, readback, 0, rays.length * 8);
    device.queue.submit([encoder.finish()]);
    await readback.mapAsync((globalThis as any).GPUMapMode.READ);
    const spans = Float32Array.from(new Float32Array(readback.getMappedRange()));
    readback.unmap();
    const span = (index: number): [number, number] => [spans[index * 2]!, spans[index * 2 + 1]!];

    // On the face x = 10, and a rounding step past it: the ray runs down through the box from z = 10 to z = -10.
    for (const index of [0, 1, 3, 4]) {
      const [t0, t1] = span(index);
      expect(t0, String(index)).toBeCloseTo(10, 2);
      expect(t1, String(index)).toBeCloseTo(30, 2);
    }
    // A millimetre outside the face: a miss.
    expect(span(2)[0]).toBeGreaterThan(span(2)[1]);
    expect(span(5)[0]).toBeLessThan(0);
    expect(span(5)[1]).toBeCloseTo(10, 2);
  });

  it('should refuse a module the GPU does not accept and name its line', async () => {
    const { device } = stage.renderer.backend as unknown as { device: FieldShaderDevice };
    const accepted = await checkFieldShader(device, bracketProgram());
    const refused = await checkFieldShader(
      device,
      createFieldProgram({
        code: 'fn m_field(p: vec3f) -> f32 {\n  return length(p) - m_missing;\n}',
        entries: { field: 'm_field' },
        uniforms: [],
        bounds: { min: [-1, -1, -1], max: [1, 1, 1] },
        part: { id: 'ball', name: 'Ball' },
      }),
    );

    expect(accepted.ok).toBe(true);
    expect(refused.ok).toBe(false);
    expect(refused.messages.find((message) => message.type === 'error')).toMatchObject({ line: 2, inModule: true });
    // The refusal is the check's own: nothing reaches the device's uncaptured errors.
    expect(stage.errors).toEqual([]);
  });
});

describe('the field presenter guards', () => {
  it('should keep released textures within the budget, least recently used first, and refuse past it', () => {
    // Each textured program holds 320 bytes: a 256-byte noise tile that varies by seed and a 64-byte height map.
    // Earlier rows left released textures kept for reuse: start from an empty cache.
    setFieldTextureBudget(0);
    setFieldTextureBudget(400);
    try {
      const first = createFieldPresenter(texturedProgram(1));
      expect(() => createFieldPresenter(texturedProgram(3))).toThrow(FieldTextureBudgetError);
      expect(countFieldTextures()).toBe(2);

      first.dispose();
      // Released, and kept for reuse while the cache fits.
      expect(countFieldTextures()).toBe(0);
      expect(measureFieldTextures()).toEqual({ count: 2, bytes: 320 });

      const second = createFieldPresenter(texturedProgram(3));
      // The height map came back from the cache; the first noise tile went to make room.
      expect(countFieldTextures()).toBe(2);
      expect(measureFieldTextures()).toEqual({ count: 2, bytes: 320 });
      second.dispose();
    } finally {
      setFieldTextureBudget(0);
      setFieldTextureBudget(undefined);
    }
    expect(measureFieldTextures()).toEqual({ count: 0, bytes: 0 });
  });

  it('should allow an adopt that swaps textures of equal size at the budget (stage-1 review, bug B5)', () => {
    setFieldTextureBudget(0);
    setFieldTextureBudget(320);
    try {
      const presenter = createFieldPresenter(texturedProgram(1));
      // A new noise tile of 256 bytes in place of the old: the outgoing tile's bytes are counted as given back.
      expect(() => {
        presenter.adopt(texturedProgram(2));
      }).not.toThrow();
      expect(countFieldTextures()).toBe(2);
      presenter.dispose();
    } finally {
      setFieldTextureBudget(0);
      setFieldTextureBudget(undefined);
    }
  });

  it('should charge a private copy to the budget (stage-1 review, bug B5)', () => {
    // Two slots with the same 4-byte texture: one shared entry and one private copy, 8 bytes in all.
    setFieldTextureBudget(0);
    setFieldTextureBudget(7);
    try {
      expect(() => createFieldPresenter(twoSlotProgram([0, 0, 0, 0], [0, 0, 0, 0]))).toThrow(FieldTextureBudgetError);
      setFieldTextureBudget(8);
      const presenter = createFieldPresenter(twoSlotProgram([0, 0, 0, 0], [0, 0, 0, 0]));
      presenter.dispose();
    } finally {
      setFieldTextureBudget(0);
      setFieldTextureBudget(undefined);
    }
  });

  it('should leave the previous program whole when an adopt is refused over the budget (stage-1 review, bug B4)', async () => {
    setFieldTextureBudget(0);
    setFieldTextureBudget(400);
    const presenter = createFieldPresenter(texturedProgram(1));
    const before = await depthAlone(presenter);
    try {
      // The noise swap fits; the 16 x 16 height map does not (256 + 256 bytes), and the wider slab must not stay.
      expect(() => {
        presenter.adopt(texturedProgram(2, { side: 16, width: 30 }));
      }).toThrow(FieldTextureBudgetError);
      expect(countFieldTextures()).toBe(2);
      expect(measureFieldTextures().bytes).toBeLessThanOrEqual(400);
      const after = await depthAlone(presenter);

      expect(stage.errors).toEqual([]);
      expect(countDifferent(before, after)).toBe(0);
    } finally {
      presenter.dispose();
      setFieldTextureBudget(0);
      setFieldTextureBudget(undefined);
    }
  });

  it('should lower the step cap with a uniform write, and draw the full march again after', async () => {
    const camera = createPerspective();
    stage.render(camera);
    const full = await stage.readDepth();
    const before = { ...stage.counts };

    presenter.setStepShare(0.01);
    stage.render(camera);
    const starved = await stage.readDepth();
    presenter.setStepShare(1);
    stage.render(camera);
    const restored = await stage.readDepth();
    await settle(stage.renderer);

    expect(countDifferent(starved, full)).toBeGreaterThan(100);
    expect(countDifferent(restored, full)).toBe(0);
    expect(stage.counts).toEqual(before);
    expect(stage.errors).toEqual([]);
  });
});

// ---- WP-07: the section clip over the field ----

/** A 10 mm ball at the origin; its distance is exact, so a bound. */
const ballProgram = (): FieldProgram =>
  createFieldProgram({
    code: 'fn m_field(p: vec3f) -> f32 { return length(p) - 10.0; }',
    entries: { field: 'm_field' },
    uniforms: [],
    bounds: { min: [-12, -12, -12], max: [12, 12, 12] },
    distance: { quality: 'bound', stepScale: 1 },
    part: { id: 'ball', name: 'Ball' },
  });

/** The viewer's clip storage, as `section-clip.ts` lays it out, holding `pieces` in the render frame. */
const sectionOf = (
  pieces: ReadonlyArray<
    readonly [readonly [number, number, number, number], (readonly [number, number, number, number])?]
  >,
) => {
  const first = Array.from({ length: 8 }, () => new Vector4());
  const second = Array.from({ length: 8 }, () => new Vector4());
  for (const [index, [a, b = a]] of pieces.entries()) {
    first[index]!.set(...a);
    second[index]!.set(...b);
  }
  return { settings: new Vector2(pieces.length, 0), first, second };
};

describe('the field presenter section', () => {
  // From (-50, 0, 0) mm looking along +x, with +z up: screen right is -y. The stage's slab lies beyond the ball.
  const sideCamera = (): PerspectiveCamera => {
    const camera = new PerspectiveCamera(40, width / height, 0.001, 10);
    camera.up.set(0, 0, 1);
    camera.position.set(-0.05, 0, 0);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld(true);
    return camera;
  };
  const row = Math.floor(height / 2);
  const centre = row * width + Math.floor(width / 2);
  // 20 pixels either side of the centre are about 5 mm off the axis, inside the ball's 10 mm section.
  const left = row * width + Math.floor(width / 2) - 20;
  const right = row * width + Math.floor(width / 2) + 20;

  it('should cut the ball where the clip removes x < 0 and show the cap facing the eye at the plane', async () => {
    const ball = createFieldPresenter(ballProgram());
    const camera = sideCamera();
    const whole = await drawAlone(ball, camera);
    ball.writeSection(sectionOf([[[-1, 0, 0, 0]]]));
    const cut = await drawAlone(ball, camera);
    ball.dispose();

    expect(stage.errors).toEqual([]);
    // Whole, the ball's surface is 40 mm away; cut, every cap pixel lies on the plane x = 0, 50 mm away.
    expect(Math.abs(-depthToViewZ(camera, whole.depth[centre]!) - 0.04) * 1000).toBeLessThanOrEqual(0.05);
    for (const index of [centre, left, right]) {
      expect(Math.abs(-depthToViewZ(camera, cut.depth[index]!) - 0.05) * 1000).toBeLessThanOrEqual(0.05);
      expect(decodeNormal(cut.normal[index * 4]!, cut.normal[index * 4 + 1]!)[2]).toBeGreaterThan(0.95);
    }
  });

  it('should remove a two-plane piece beside a one-plane piece, as the mesh clip does', async () => {
    const ball = createFieldPresenter(ballProgram());
    const camera = sideCamera();
    // Piece 1 removes x < 0; piece 2 the quarter x > 0, y > 0. Rays at y > 0 (left) leave nothing; rays at y < 0
    // (right) meet the cap.
    ball.writeSection(
      sectionOf([
        [[-1, 0, 0, 0]],
        [
          [1, 0, 0, 0],
          [0, 1, 0, 0],
        ],
      ]),
    );
    const cut = await drawAlone(ball, camera);
    ball.dispose();
    const [removed, kept] = [left, right].map((index) => cut.depth[index]!);

    expect(stage.errors).toEqual([]);
    expect(Math.abs(-depthToViewZ(camera, kept!) - 0.05) * 1000).toBeLessThanOrEqual(0.05);
    // Through the removed quarter the ray reaches the stage's slab, whose face x = 22 mm is 72 mm away.
    expect(Math.abs(-depthToViewZ(camera, removed!) - 0.072) * 1000).toBeLessThanOrEqual(0.05);
  });

  it('should not take the exit of a solid hidden inside a removed span for a surface (review of #3736)', async () => {
    // The eye at (0, 1, 0) mm is inside the ball; the wedge x - 2y > 0, -x + 12y > 0 removes x from 2 to 12 mm along
    // the centre ray, and the ball's exit near x = 9.95 mm lies inside it. Past the wedge the ray is outside the solid,
    // so it reaches the stage's slab, whose face x = 22 mm is 22 mm away.
    const ball = createFieldPresenter(ballProgram());
    const camera = new PerspectiveCamera(40, width / height, 0.0001, 10);
    camera.up.set(0, 0, 1);
    camera.position.set(0, 0.001, 0);
    camera.lookAt(1, 0.001, 0);
    camera.updateMatrixWorld(true);
    ball.writeSection(
      sectionOf([
        [
          [1 / Math.sqrt(5), -2 / Math.sqrt(5), 0, 0],
          [-1 / Math.sqrt(145), 12 / Math.sqrt(145), 0, 0],
        ],
      ]),
    );
    const { depth } = await drawAlone(ball, camera);
    ball.dispose();

    expect(stage.errors).toEqual([]);
    expect(Math.abs(-depthToViewZ(camera, depth[centre]!) - 0.022) * 1000).toBeLessThanOrEqual(0.05);
  });

  it('should not step from the start of a removed span past its end (review of #3736)', async () => {
    // The quadric dot(p, p) - 100 grows faster than distance. From the eye at (5, 0, 0) mm, the first step stops at
    // the start of the removed span x = 6 to 11 mm; the next field step from there, 64 / 12 mm, would pass the whole
    // span and bracket the exit at x = 10 mm inside it. The march leaves the span at 11 mm instead, outside the
    // solid, and reaches the slab 17 mm away.
    const quadric = createFieldPresenter(
      createFieldProgram({
        code: 'fn m_field(p: vec3f) -> f32 { return dot(p, p) - 100.0; }',
        entries: { field: 'm_field' },
        uniforms: [],
        bounds: { min: [-12, -12, -12], max: [12, 12, 12] },
        distance: { quality: 'unknown', stepScale: 1 },
        part: { id: 'ball', name: 'Ball' },
      }),
    );
    const camera = new PerspectiveCamera(40, width / height, 0.0001, 10);
    camera.up.set(0, 0, 1);
    camera.position.set(0.005, 0, 0);
    camera.lookAt(1, 0, 0);
    camera.updateMatrixWorld(true);
    quadric.writeSection(
      sectionOf([
        [
          [1, 0, 0, 0.006],
          [-1, 0, 0, -0.011],
        ],
      ]),
    );
    const { depth } = await drawAlone(quadric, camera);
    quadric.dispose();

    expect(stage.errors).toEqual([]);
    expect(Math.abs(-depthToViewZ(camera, depth[centre]!) - 0.017) * 1000).toBeLessThanOrEqual(0.05);
  });

  it('should move and clear the cut with uniform writes and no shader module or pipeline', async () => {
    const camera = sideCamera();
    const ball = createFieldPresenter(ballProgram());
    const whole = await drawAlone(ball, camera);
    const before = { ...stage.counts };
    ball.writeSection(sectionOf([[[-1, 0, 0, 0.005]]]));
    const moved = await drawAlone(ball, camera);
    ball.writeSection(sectionOf([]));
    const cleared = await drawAlone(ball, camera);
    await settle(stage.renderer);
    const after = { ...stage.counts };
    ball.dispose();

    expect(stage.errors).toEqual([]);
    // The plane x = -5 mm is 45 mm away.
    expect(Math.abs(-depthToViewZ(camera, moved.depth[centre]!) - 0.045) * 1000).toBeLessThanOrEqual(0.05);
    expect(countDifferent(cleared.depth, whole.depth)).toBe(0);
    expect(after).toEqual(before);
  });
});

// ---- WP-07: pick (T-07b) ----

/** Picks one pixel through the viewer's GPU picker, drawing its pass when the answer is pending. */
/** The 10 mm ball at the module origin along a world ray, in module millimetres. */
const traceBall = (ray: Ray): number[] | undefined => {
  const ro = ray.origin.map((value) => value * 1000);
  const rd = ray.direction;
  const b = ro[0]! * rd[0]! + ro[1]! * rd[1]! + ro[2]! * rd[2]!;
  const c = ro[0]! ** 2 + ro[1]! ** 2 + ro[2]! ** 2 - 100;
  const discriminant = b * b - c;
  if (discriminant < 0) {
    return undefined;
  }
  const t = -b - Math.sqrt(discriminant);
  return ro.map((value, axis) => value + rd[axis]! * t);
};

const pickPixel = async (
  picker: ReturnType<typeof createModelGpuPicker>,
  { camera, meshes, ray }: Readonly<{ camera: Camera; meshes: readonly Mesh[]; ray: Ray }>,
): Promise<ModelPickResult> => {
  const raycaster = new Raycaster(new Vector3(...ray.origin), new Vector3(...ray.direction));
  picker.frame({ camera, width, height, meshes });
  let result = picker.pick(raycaster);
  for (let attempt = 0; attempt < 3 && result.status === 'pending'; attempt++) {
    // oxlint-disable-next-line no-await-in-loop -- a pending answer waits for its own pass.
    await picker.refresh();
    picker.frame({ camera, width, height, meshes });
    result = picker.pick(raycaster);
  }
  return result;
};

describe.each([
  ['perspective', createPerspective],
  ['orthographic', createOrthographic],
] as const)('the field presenter pick, %s camera', (_name, createCamera) => {
  it('should pick the part at the marched surface within 0.05 mm, through the viewer GPU picker', async () => {
    const camera = createCamera();
    const picker = createModelGpuPicker({ renderer: stage.renderer, sectionClip: undefined });
    const meshes = [presenter.mesh];
    const errors: number[] = [];
    let misses = 0;
    let wrongObject = 0;
    // Interior pixels only: the eight neighbours one pixel away hit the field too, within 2.5 mm of depth.
    const hitAt = (x: number, y: number) => traceCpu(pixelRay(camera, x, y), values);
    for (let y = 4; y < height - 4; y += 7) {
      for (let x = 4; x < width - 4; x += 7) {
        const ray = pixelRay(camera, x, y);
        const hit = traceCpu(ray, values);
        // oxlint-disable-next-line no-await-in-loop -- one picker answers one pixel at a time, as the pointer asks.
        const result = await pickPixel(picker, { camera, meshes, ray });
        if (hit === undefined) {
          const isOpen = [-1, 0, 1].every((dy) => [-1, 0, 1].every((dx) => hitAt(x + dx, y + dy) === undefined));
          if (isOpen && result.status !== 'miss') {
            misses++;
          }
          continue;
        }
        const isInterior = [-1, 0, 1].every((dy) =>
          [-1, 0, 1].every((dx) => {
            const other = hitAt(x + dx, y + dy);
            return other !== undefined && Math.abs(other.t - hit.t) < 0.0025;
          }),
        );
        if (!isInterior) {
          continue;
        }
        if (result.status !== 'hit' || result.intersection.object !== presenter.mesh) {
          wrongObject++;
          continue;
        }
        const point = result.intersection.point.toArray().map((value) => value * 1000);
        errors.push(Math.hypot(...point.map((value, axis) => value - hit.point[axis]!)));
      }
    }
    picker.dispose();

    expect(stage.errors).toEqual([]);
    expect(errors.length).toBeGreaterThan(60);
    expect(wrongObject).toBe(0);
    expect(misses).toBe(0);
    // S-08's tolerance, declared before it measured: the picked point within 0.05 mm of the visible surface.
    expect(Math.max(...errors)).toBeLessThanOrEqual(0.05);
  });
});

describe('the field presenter pick and emphasis on the G-buffer (FP-2)', () => {
  it('should pick and outline a hovered, selected field from the trace, with the module in the trace pipeline only', async () => {
    const ball = createFieldPresenter(
      createFieldProgram({
        code: 'fn m_fp2_ball(p: vec3f) -> f32 { return length(p) - 10.0; }',
        entries: { field: 'm_fp2_ball' },
        uniforms: [],
        bounds: { min: [-12, -12, -12], max: [12, 12, 12] },
        distance: { quality: 'bound', stepScale: 1 },
        part: { id: 'ball', name: 'Ball' },
      }),
    );
    group.visible = false;
    const ballGroup = place(stage, ball);
    const camera = createPerspective();
    const firstModule = stage.modules.length;
    stage.render(camera);
    const traces = ball.countTraces();
    expect(traces).toBe(1);

    // Hover and selection draw the emphasis coverage, visibility, wash and the wash's depth prepass on the box, each
    // through the field's own variant of the pass material.
    const own = getModelOwnMaterials(ball.mesh)!;
    const overlayScene = new Scene();
    const bases = ['coverage', 'visibility', 'wash', 'wash-depth'].map((name) => {
      const base = new MeshBasicMaterial({ color: 0xff_ff_ff });
      base.name = name;
      const proxy = new Mesh(ball.mesh.geometry, own.basic(base));
      proxy.matrixAutoUpdate = false;
      proxy.matrix.copy(ball.mesh.matrixWorld);
      proxy.matrixWorld.copy(ball.mesh.matrixWorld);
      overlayScene.add(proxy);
      return base;
    });
    const overlayTarget = new RenderTarget(width, height, { type: FloatType });
    stage.renderer.setRenderTarget(overlayTarget);
    stage.renderer.render(overlayScene, camera);
    stage.renderer.setRenderTarget(null);
    const overlay = (await stage.renderer.readRenderTargetPixelsAsync(
      overlayTarget,
      0,
      0,
      width,
      height,
    )) as Float32Array;
    const picker = createModelGpuPicker({ renderer: stage.renderer, sectionClip: undefined });
    const centre = pixelRay(camera, width / 2, height / 2);
    const expected = traceBall(centre);
    const result = await pickPixel(picker, { camera, meshes: [ball.mesh], ray: centre });
    picker.dispose();

    // Both read the scene's trace: no further trace pass.
    expect(ball.countTraces()).toBe(traces);
    expect(result.status).toBe('hit');
    if (result.status === 'hit' && expected !== undefined) {
      const point = result.intersection.point.toArray().map((value) => value * 1000);
      expect(Math.hypot(...point.map((value, axis) => value - expected[axis]!))).toBeLessThanOrEqual(0.05);
    }
    // The overlay covers the ball and nothing else: the ball's silhouette is about 2 x 10 mm across.
    const covered = Array.from({ length: width * height }, (_, index) => overlay[index * 4 + 3]!).filter(
      (alpha) => alpha > 0.5,
    ).length;
    expect(covered).toBeGreaterThan(500);
    expect(covered).toBeLessThan(width * height * 0.5);

    const created = stage.modules.slice(firstModule);
    const withModule = new Set(created.filter((module) => module.code.includes('m_fp2_ball')).map(({ code }) => code));
    // The trace pass and the cone prepass, one module for both of its levels (FP-4); the section caps pass adds the
    // two cap probes when a cut meets the field: at most 4 in all.
    expect(withModule.size).toBe(2);
    const traceModules = [...withModule].filter((code) => code.includes('tauHit = tau_trace('));
    const coneModules = [...withModule].filter((code) => /(?<!fn )\btau_cone\s*\(/.test(code));
    expect(traceModules).toHaveLength(1);
    expect(coneModules).toHaveLength(1);
    expect(coneModules[0]).not.toContain('tau_trace(');
    expect(ball.countConePasses()).toBe(2);
    // No resolve shader (scene, pick, emphasis) holds the march.
    for (const module of created.filter(({ code }) => code.includes('tauResolvedPoint'))) {
      expect(module.code).not.toContain('tau_trace');
      expect(module.code).not.toContain('m_fp2_ball');
    }
    expect(stage.errors).toEqual([]);

    for (const base of bases) {
      base.dispose();
    }
    overlayTarget.dispose();
    stage.scene.remove(ballGroup);
    ball.dispose();
    group.visible = true;
  });
});

describe('the field presenter pick of an unresolved ray (O7)', () => {
  it('should pick the point the scene drew for a ray that ran out of steps, and draw it as surface', async () => {
    // Five steps a ray: nearly every ray that sees the bracket runs out of them and is unresolved, drawn as surface
    // where its sign search or closest approach placed it (owner ruling 2026-12-16). The pick variant marches the same
    // entry with the same uniforms, so it must report that point.
    const camera = createPerspective();
    stage.render(camera);
    const full = await stage.readDepth();
    presenter.setStepShare(5 / 256);
    stage.render(camera);
    const starved = await stage.readDepth();
    const linear = await stage.readLinear();
    const clearDepth = starved[0]!;
    const picker = createModelGpuPicker({ renderer: stage.renderer, sectionClip: undefined });
    const errors: number[] = [];
    let unresolved = 0;
    let wrongObject = 0;
    try {
      for (let y = 4; y < height - 4; y += 7) {
        for (let x = 4; x < width - 4; x += 7) {
          const index = y * width + x;
          const isSlab =
            linear[index * 4]! > 2.5 * linear[index * 4 + 1]! && linear[index * 4]! > 2.5 * linear[index * 4 + 2]!;
          // Only pixels where the scene drew the field, and drew it elsewhere than the full march does: unresolved.
          if (starved[index] === clearDepth || isSlab || starved[index] === full[index]) {
            continue;
          }
          unresolved++;
          const ray = pixelRay(camera, x, y);
          // oxlint-disable-next-line no-await-in-loop -- one picker answers one pixel at a time, as the pointer asks.
          const result = await pickPixel(picker, { camera, meshes: [presenter.mesh], ray });
          if (result.status !== 'hit' || result.intersection.object !== presenter.mesh) {
            wrongObject++;
            continue;
          }
          // The point the scene drew: on the pixel's ray at the view depth it wrote.
          const viewZ = depthToViewZ(camera, starved[index]!);
          const along = new Vector3(...ray.direction).transformDirection(camera.matrixWorldInverse).z;
          const drawn = new Vector3(...ray.origin).addScaledVector(new Vector3(...ray.direction), viewZ / along);
          errors.push(result.intersection.point.distanceTo(drawn) * 1000);
        }
      }
    } finally {
      picker.dispose();
      presenter.setStepShare(1);
    }

    expect(stage.errors).toEqual([]);
    expect(unresolved).toBeGreaterThan(60);
    expect(wrongObject).toBe(0);
    // S-08's tolerance: the picked point within 0.05 mm of the point the scene drew.
    expect(Math.max(...errors)).toBeLessThanOrEqual(0.05);
  });
});

describe('the field presenter pick through a cut', () => {
  it('should pick the cap on the plane, and pick again after the cut moves with no new presenter', async () => {
    const camera = new PerspectiveCamera(40, width / height, 0.001, 10);
    camera.up.set(0, 0, 1);
    camera.position.set(-0.05, 0, 0);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld(true);
    const ball = createFieldPresenter(ballProgram());
    group.visible = false;
    const holder = place(stage, ball);
    const picker = createModelGpuPicker({ renderer: stage.renderer, sectionClip: undefined });
    const ray = pixelRay(camera, Math.floor(width / 2) + 12, Math.floor(height / 2) - 9);
    const capAt = async (planeX: number): Promise<number[]> => {
      ball.writeSection(sectionOf([[[-1, 0, 0, -planeX / 1000]]]));
      const result = await pickPixel(picker, { camera, meshes: [ball.mesh], ray });
      expect(result.status).toBe('hit');
      return result.status === 'hit' ? result.intersection.point.toArray().map((value) => value * 1000) : [];
    };
    const atZero = await capAt(0);
    const atMinusFive = await capAt(-5);
    picker.dispose();
    stage.scene.remove(holder);
    holder.remove(ball.mesh);
    group.visible = true;
    ball.dispose();

    // The ray meets each plane inside the ball; the picked point is that plane point.
    const onPlane = (planeX: number): number[] => {
      const t = (planeX / 1000 - ray.origin[0]!) / ray.direction[0]!;
      return [0, 1, 2].map((axis) => (ray.origin[axis]! + ray.direction[axis]! * t) * 1000);
    };
    expect(stage.errors).toEqual([]);
    for (const [picked, planeX] of [
      [atZero, 0],
      [atMinusFive, -5],
    ] as const) {
      expect(Math.hypot(...picked.map((value, axis) => value - onPlane(planeX)[axis]!))).toBeLessThanOrEqual(0.05);
    }
  });
});

describe('the field component manifest', () => {
  it('should name one model with the field part as its only child', () => {
    const manifest = createFieldComponentManifest({ id: 'bracket', name: 'Bracket' }, { sourceFile: 'main.wgsl' });

    expect(manifest.nodeOrder).toEqual(['root', 'bracket']);
    expect(manifest.nodesById['root']?.childIds).toEqual(['bracket']);
    expect(manifest.nodesById['bracket']).toMatchObject({ kind: 'part', name: 'Bracket', parentId: 'root' });
    expect(manifest.nodesById['bracket']?.reference?.filePath).toBe('main.wgsl');
  });
});

// ---- WP-07: the overlay-phase section cap (T-07b) ----

/** A ball of radius 10 mm in a module colour: `color` is WGSL for its linear colour, and may read the slot `m_red`. */
const colouredBallProgram = (color: string, red = 0.8): FieldProgram =>
  createFieldProgram({
    code: `
var<private> m_red: f32;
struct m_Material { color: vec3f, roughness: f32, metallic: f32, }
fn m_field(p: vec3f) -> f32 { return length(p) - 10.0; }
fn m_material(p: vec3f) -> m_Material { return m_Material(${color}, 0.5, 0.0); }
`,
    entries: { field: 'm_field', material: 'm_material' },
    uniforms: [{ name: 'm_red', type: 'f32', pointer: '/red', value: red }],
    bounds: { min: [-12, -12, -12], max: [12, 12, 12] },
    distance: { quality: 'bound', stepScale: 1 },
    part: { id: 'ball', name: 'Ball' },
  });

describe('the field section cap in the overlay phase', () => {
  const capRow = Math.floor(height / 2);
  const capCentre = Math.floor(width / 2);
  type CapSource = Readonly<{ tintHex?: number; tintMix?: number; edgeHex?: number }>;
  type CapStage = Readonly<{
    draw: (withCaps: boolean, source?: CapSource, outlineWidthPixels?: number) => Promise<Uint8Array<ArrayBuffer>>;
    dispose: () => Promise<void>;
  }>;
  /** The viewer's overlay phase on one field: the scene pass, then the section caps pass over it. */
  const createCapStage = (field: FieldPresenter): CapStage => {
    const camera = new PerspectiveCamera(40, width / height, 0.001, 10);
    camera.up.set(0, 0, 1);
    camera.position.set(-0.05, 0, 0);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld(true);
    // The yz plane through the origin, flipped: it removes x < 0, the half facing the camera.
    const pieces = resolveSectionPieces([{ id: 'cut', kind: 'plane', plane: 'yz', offset: 0, isFlipped: true }]);
    const clip = createSectionClip('webgpu');
    writeSectionClip(clip, pieces);
    field.writeSection(clip);
    group.visible = false;
    const holder = place(stage, field);
    const caps = createSectionStencilCaps('webgpu');
    const target = new RenderTarget(width, height, { depthBuffer: true, stencilBuffer: true });
    const { renderer } = stage;
    return {
      async draw(withCaps, source = {}, outlineWidthPixels = 2) {
        renderer.setRenderTarget(target);
        renderer.render(stage.scene, camera);
        if (withCaps) {
          caps.render(renderer, {
            camera,
            pieces,
            sources: [
              {
                key: 'ball',
                ownerKey: 'ball',
                meshes: [field.mesh],
                tintHex: source.tintHex ?? 0,
                ...(source.tintMix === undefined ? {} : { tintMix: source.tintMix }),
                edgeHex: source.edgeHex ?? 0x00_00_ff,
                field: field.sectionCap,
              },
            ],
            stripes: { stripeFrequency: 1e6, stripeWidth: 0 },
            outlineWidthPixels,
            viewportHeightPixels: height,
          });
        }
        renderer.setRenderTarget(null);
        const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height);
        return new Uint8Array(pixels.buffer as ArrayBuffer);
      },
      async dispose() {
        await settle(renderer);
        stage.scene.remove(holder);
        holder.remove(field.mesh);
        group.visible = true;
        caps.dispose();
        target.dispose();
      },
    };
  };
  const rgb = (pixels: Uint8Array<ArrayBuffer>, x: number): number[] => [
    ...pixels.subarray((capRow * width + x) * 4, (capRow * width + x) * 4 + 3),
  ];
  /** The cap pixels 15 pixels either side of the centre and at it, well inside the 10 mm disk. */
  const capPixels = (pixels: Uint8Array<ArrayBuffer>): number[][] =>
    [capCentre - 15, capCentre, capCentre + 15].map((x) => rgb(pixels, x));
  /** A pixel within 3 levels per channel of `expected`, linear RGB as the half-float-free target stores it. */
  const isNear = (pixel: number[], expected: readonly number[]): boolean =>
    pixel.every((value, channel) => Math.abs(value - Math.round(expected[channel]! * 255)) <= 3);
  // Tau's default 0.6 linear grey.
  const isDefaultGrey = (pixel: number[]): boolean => isNear(pixel, [0.6, 0.6, 0.6]);

  it('should cap the field where the cut meets it, in the cap tint, with the outline on its rim', async () => {
    const ball = createFieldPresenter(ballProgram(), { sceneCap: false });
    const capStage = createCapStage(ball);
    const bare = await capStage.draw(false);
    const capped = await capStage.draw(true);
    const unlined = await capStage.draw(true, {}, 0);
    await capStage.dispose();
    ball.dispose();

    const isCap = isDefaultGrey;
    // The outline is blue, filtered over half a pixel into the grey cap at its inner edge.
    const isEdge = ([r, g, b]: number[]): boolean => b! > 120 && b! > g! + 40 && b! > r! + 40;
    expect(stage.errors).toEqual([]);
    // With the cap left to the overlay, the scene pass shows nothing of the field on the plane.
    expect(isCap(rgb(bare, capCentre))).toBe(false);
    // The cap: the 10 mm disk, 50 mm away, about 39.6 pixels in radius at this camera (72 pixels for 18.2 mm).
    for (const pixel of capPixels(capped)) {
      expect(pixel).toSatisfy(isCap);
    }
    // Walking out from the centre, the last pixels of the disk are the outline, and past the rim nothing is capped.
    for (const direction of [-1, 1]) {
      let x = capCentre;
      while (isCap(rgb(capped, x))) {
        x += direction;
      }
      expect(isEdge(rgb(capped, x))).toBe(true);
      expect(Math.abs(x - capCentre)).toBeGreaterThan(35);
      expect(Math.abs(x - capCentre)).toBeLessThan(41);
      expect(isCap(rgb(capped, x + direction * 4)) || isEdge(rgb(capped, x + direction * 4))).toBe(false);
    }
    // A zero outline width hides the outline, as it does for meshes: each pixel is the cap or the frame without it.
    const tinted = Array.from({ length: width }, (_, x) => x).filter((x) => {
      const pixel = rgb(unlined, x);
      return !isCap(pixel) && pixel.some((value, channel) => Math.abs(value - rgb(bare, x)[channel]!) > 8);
    });
    expect(tinted).toEqual([]);
  });

  it("should tint the cap with the module's material(p), Tau's default without one, and mix in the emphasis", async () => {
    const red = createFieldPresenter(colouredBallProgram('vec3f(0.8, 0.02, 0.02)'), { sceneCap: false });
    const redStage = createCapStage(red);
    const redCap = await redStage.draw(true, { tintHex: 0x00_ff_00 });
    // Selected: 70 % of the way to blue in sRGB, as mixModelEmphasisTint mixes a part's tint.
    const selected = await redStage.draw(true, { tintHex: 0x00_00_ff, tintMix: 0.7 });
    await redStage.dispose();
    red.dispose();
    const plain = createFieldPresenter(ballProgram(), { sceneCap: false });
    const plainStage = createCapStage(plain);
    const plainCap = await plainStage.draw(true, { tintHex: 0x00_ff_00 });
    await plainStage.dispose();
    plain.dispose();

    expect(stage.errors).toEqual([]);
    // The tint the source names is only the emphasis target: with no mix, the cap is the field's own colour.
    for (const pixel of capPixels(redCap)) {
      expect(pixel).toSatisfy((value: number[]) => isNear(value, [0.8, 0.02, 0.02]));
    }
    for (const pixel of capPixels(plainCap)) {
      expect(pixel).toSatisfy(isDefaultGrey);
    }
    // Red mixed 70 % toward blue in sRGB, back in linear: the mesh caps' mix, on the field's own colour.
    const mixed = new Color()
      .setRGB(0.8, 0.02, 0.02)
      .convertLinearToSRGB()
      .lerp(new Color(0, 0, 1), 0.7)
      .convertSRGBToLinear();
    for (const pixel of capPixels(selected)) {
      expect(pixel).toSatisfy((value: number[]) => isNear(value, [mixed.r, mixed.g, mixed.b]));
    }
  });

  it('should follow a parameter that changes the colour with a uniform write and no shader module or pipeline', async () => {
    const ball = createFieldPresenter(colouredBallProgram('vec3f(m_red, 0.02, 0.8 - m_red)', 0.8), {
      sceneCap: false,
    });
    const capStage = createCapStage(ball);
    const before = await capStage.draw(true);
    await settle(stage.renderer);
    const counts = { ...stage.counts };
    ball.writeValues({ m_red: 0 });
    const after = await capStage.draw(true);
    await settle(stage.renderer);
    const countsAfter = { ...stage.counts };
    await capStage.dispose();
    ball.dispose();

    expect(stage.errors).toEqual([]);
    for (const [r, , b] of capPixels(before)) {
      expect(r).toBeGreaterThan(b! + 100);
    }
    for (const [r, , b] of capPixels(after)) {
      expect(b).toBeGreaterThan(r! + 100);
    }
    expect(countsAfter).toEqual(counts);
  });
});
