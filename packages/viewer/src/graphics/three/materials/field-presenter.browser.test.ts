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
  NoColorSpace,
  NoToneMapping,
  OrthographicCamera,
  PerspectiveCamera,
  RGFormat,
  RenderTarget,
  Scene,
  UnsignedByteType,
  Vector3,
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
import { createFieldProgram } from '@taucad/field-core';
import type { FieldProgram } from '@taucad/field-core';
import { installWebGpuDepthSampling } from '#graphics/three/webgpu-depth-sampling.js';
import { installWebGpuStencilState } from '#graphics/three/webgpu-stencil-state.js';
import { encodeAoNormal } from '#graphics/three/ao-normal.js';
import { countFieldTextures, createFieldPresenter } from '#graphics/three/materials/field-presenter.node.js';
import type { FieldPresenter } from '#graphics/three/materials/field-presenter.node.js';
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

const texturedProgram = (seed: number): FieldProgram =>
  createFieldProgram({
    code: texturedCode,
    entries: { field: 'm_field', material: 'm_material' },
    uniforms: [{ name: 'm_width', type: 'f32', pointer: '/width', value: 60 }],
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
        size: [8, 8, 1],
        filter: 'linear',
        address: 'mirror',
        texels: Uint8Array.from({ length: 64 }, (_, index) => index * 4),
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
  counts: { shaderModules: number; renderPipelines: number };
  render: (camera: Camera) => void;
  readLinear: () => Promise<Float32Array>;
  readDepth: () => Promise<Float32Array>;
  readNormal: () => Promise<Uint8Array<ArrayBuffer>>;
  dispose: () => void;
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
  const counts = { shaderModules: 0, renderPipelines: 0 };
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
    await (
      stage.renderer.backend as unknown as { device: { queue: { onSubmittedWorkDone: () => Promise<void> } } }
    ).device.queue.onSubmittedWorkDone();

    expect(stage.counts).toEqual(before);
    expect(stage.errors).toEqual([]);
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
    const textured = createFieldPresenter(texturedProgram(37));
    const second = createFieldPresenter(texturedProgram(37));
    expect(countFieldTextures()).toBe(2);
    const texturedGroup = place(stage, textured);
    textured.setTime(1.5);
    stage.render(createPerspective());
    const depth = await stage.readDepth();
    const drawn = depth.filter((value) => value !== depth[0]).length;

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
