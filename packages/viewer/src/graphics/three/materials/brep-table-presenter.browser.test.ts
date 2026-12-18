/* oxlint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-explicit-any -- the WebGPU device and Three's TSL nodes are untyped here. */
/**
 * Acceptance rows of the BRep table presenter (BRep WGSL blueprint, work package W40) on the software WebGPU adapter,
 * through Three's node renderer in a scene pass with Tau's reversed depth:
 *
 * - A1 (interior agreement): every pixel more than one pixel from a boundary draws the face the CPU reference
 *   intersector (`intersectRay` of `@taucad/brep-table-core`, 64-bit) finds for the same eye ray. Line 0.
 * - A2 (depth): the hit's distance along the eye ray against the CPU reference at those pixels. Line 0.05 mm.
 * - A3 and invariant I2 (no compile on an edit): shader modules and pipelines created after warm-up, across a drag of
 *   sub-range writes, a pose, a table swap and topology changes. Line 0. Counts come from the device, wrapped before
 *   Three sees it; no row reads a clock.
 *
 * Fixtures are the committed tables of `@taucad/brep-table-core` whose faces are all analytic: the two re-encoded
 * bench tables (`hollow-box`, L1; `drinking-glass`, L6, planes, cones and tori) and the positive corpus.
 */
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { commands } from 'vitest/browser';
import {
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  FloatType,
  Mesh,
  NoColorSpace,
  NoToneMapping,
  OrthographicCamera,
  PerspectiveCamera,
  RGBAFormat,
  RenderTarget,
  Scene,
  Vector3,
} from 'three';
import type { Camera } from 'three';
import { MeshBasicNodeMaterial, WebGPURenderer } from 'three/webgpu';
import type { Node } from 'three/webgpu';
import { attribute, positionWorld, vec4 } from 'three/tsl';
import { intersectRay, readFaceTable, recomputeDerived } from '@taucad/brep-table-core';
import type { FaceTable } from '@taucad/brep-table-core';
import { loadBrepTable } from '#graphics/three/materials/brep-table-pack.js';
import type { BrepTablePack } from '#graphics/three/materials/brep-table-pack.js';
import { createBrepTablePresenter } from '#graphics/three/materials/brep-table-presenter.node.js';
import type { BrepTablePresenter } from '#graphics/three/materials/brep-table-presenter.node.js';
import { brepHostDrawWords, brepHostTransformWords } from '#graphics/three/materials/brep-table-wgsl.js';

declare module 'vitest' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Vitest's ProvidedContext is augmented through interface merging.
  interface ProvidedContext {
    /** Whether the rows write their counts and generated WGSL (BREP_PRESENTER_EVIDENCE=1). */
    brepPresenterEvidence?: boolean;
  }
}

type WebGpuRendererParameters = NonNullable<ConstructorParameters<typeof WebGPURenderer>[0]>;

/** The id target: 96 × 96 pixels, RGBA32F, one row 1,536 bytes. */
const size = 96;
const fixtureRoot = '../core/brep-table/src/fixtures';

type Fixture = Readonly<{ name: string; path: string }>;
const benchTables: readonly Fixture[] = [
  { name: 'hollow-box', path: `${fixtureRoot}/tables/hollow-box.tft1.gz` },
  {
    name: 'drinking-glass',
    path: `${fixtureRoot}/tables/drinking-glass.tft1.gz`,
  },
];
const corpusTables: readonly Fixture[] = ['cube', 'untrimmed-sphere', 'posed-instance', 'booleans-control'].map(
  (name) => ({
    name,
    path: `${fixtureRoot}/corpus/positive/${name}.tft1.gz`,
  }),
);

/**
 * The analytic rungs of the hardware bench fixtures (#3841): each table with the GLB of the same kernel build, as Tau's
 * mesh path wrote it at the high preset with `TAU_cad_topology` face groups (face ids equal the table's ordinals). L5
 * has four Bézier faces, which this program set does not draw: their pixels are left out of A1.
 */
const benchRungs = ['hollow-box', 't-slot-rail', 'ibeam', 'lego', 'gridfinity-box', 'drinking-glass'] as const;
const benchRoot = 'src/bench/brep-gh/fixtures';

/** Reads a gzipped fixture through the browser server. */
const readTable = async (path: string): Promise<Uint8Array<ArrayBuffer>> => {
  const hex = await commands.readFile(path, 'hex');
  const gz = Uint8Array.from({ length: hex.length / 2 }, (_, index) =>
    Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16),
  );
  const stream = new Blob([gz]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
};

const loadPack = async (fixture: Fixture): Promise<BrepTablePack> => {
  const load = loadBrepTable(await readTable(fixture.path));
  if (!load.ok) {
    throw new Error(`${fixture.name}: ${load.refusal.detail} ${load.refusal.message}`);
  }
  return load.pack;
};

/**
 * The kernel's mesh of a GLB as one geometry in table millimetres (glTF's y-up metres to z-up millimetres), with each
 * vertex carrying its face's ordinal plus one (`TAU_cad_topology` face groups of the one part).
 */
const meshGeometryOf = (glb: Uint8Array<ArrayBuffer>): BufferGeometry => {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  const jsonLength = view.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLength))) as {
    accessors: Array<{ bufferView: number; byteOffset?: number; componentType: number; count: number; type: string }>;
    bufferViews: Array<{ byteOffset?: number; byteLength: number }>;
    meshes: Array<{
      primitives: Array<{
        attributes: Record<string, number>;
        indices?: number;
        mode?: number;
        extras?: { faceGroups?: Array<{ faceId: number; start: number; count: number }> };
      }>;
    }>;
  };
  const binaryStart = 20 + jsonLength + 8;
  const read = (index: number): Float32Array | Uint32Array | Uint16Array => {
    const accessor = json.accessors[index]!;
    const bufferView = json.bufferViews[accessor.bufferView]!;
    const offset = glb.byteOffset + binaryStart + (bufferView.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
    const components =
      new Map([
        ['SCALAR', 1],
        ['VEC2', 2],
        ['VEC3', 3],
        ['VEC4', 4],
      ]).get(accessor.type) ?? 1;
    const length = accessor.count * components;
    const buffer = glb.buffer.slice(offset, offset + length * (accessor.componentType === 5123 ? 2 : 4));
    if (accessor.componentType === 5126) {
      return new Float32Array(buffer);
    }
    return accessor.componentType === 5123 ? new Uint16Array(buffer) : new Uint32Array(buffer);
  };
  const positions: number[] = [];
  const faces: number[] = [];
  for (const mesh of json.meshes) {
    for (const primitive of mesh.primitives) {
      if ((primitive.mode ?? 4) !== 4 || primitive.indices === undefined) {
        continue;
      }
      const position = read(primitive.attributes['POSITION']!);
      const indices = read(primitive.indices);
      for (const group of primitive.extras?.faceGroups ?? []) {
        for (let index = group.start; index < group.start + group.count; index++) {
          const vertex = indices[index]!;
          positions.push(
            position[vertex * 3]! * 1000,
            -position[vertex * 3 + 2]! * 1000,
            position[vertex * 3 + 1]! * 1000,
          );
          faces.push(group.faceId + 1);
        }
      }
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(Float32Array.from(positions), 3));
  geometry.setAttribute('tauFace', new BufferAttribute(Float32Array.from(faces), 1));
  return geometry;
};

/** What the wrapped device counted, as running totals. */
type DeviceCounts = {
  shaderModules: number;
  renderPipelines: number;
  computePipelines: number;
  bindGroups: number;
  buffers: number;
  textures: number;
  writes: number;
  bytes: number;
};

type InstrumentedDevice = Readonly<{
  device: any;
  counts: DeviceCounts;
  modules: Array<{ code: string; module: any }>;
  errors: string[];
}>;

const createInstrumentedDevice = async (): Promise<InstrumentedDevice> => {
  const { gpu } = navigator as Navigator & {
    readonly gpu: { requestAdapter: () => Promise<any> };
  };
  const adapter = await gpu.requestAdapter();
  if (!adapter) {
    throw new Error('The presenter rows need a WebGPU adapter.');
  }
  const device = await adapter.requestDevice({
    requiredLimits: {
      maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
    },
  });
  const counts: DeviceCounts = {
    shaderModules: 0,
    renderPipelines: 0,
    computePipelines: 0,
    bindGroups: 0,
    buffers: 0,
    textures: 0,
    writes: 0,
    bytes: 0,
  };
  const modules: Array<{ code: string; module: any }> = [];
  const errors: string[] = [];
  device.addEventListener('uncapturederror', (event: any) => errors.push(String(event.error.message)));
  const wrap = (owner: any, method: string, count: (...parameters: any[]) => void): void => {
    const original = owner[method] as ((...parameters: any[]) => any) | undefined;
    if (typeof original !== 'function') {
      return;
    }
    owner[method] = (...parameters: any[]): any => {
      count(...parameters);
      return original.apply(owner, parameters);
    };
  };
  const originalModule = device.createShaderModule.bind(device);
  device.createShaderModule = (descriptor: { code: string }): any => {
    counts.shaderModules += 1;
    const module = originalModule(descriptor);
    modules.push({ code: descriptor.code, module });
    return module;
  };
  for (const method of ['createRenderPipeline', 'createRenderPipelineAsync']) {
    wrap(device, method, () => {
      counts.renderPipelines += 1;
    });
  }
  for (const method of ['createComputePipeline', 'createComputePipelineAsync']) {
    wrap(device, method, () => {
      counts.computePipelines += 1;
    });
  }
  wrap(device, 'createBindGroup', () => {
    counts.bindGroups += 1;
  });
  wrap(device, 'createBuffer', (descriptor: { usage: number }) => {
    // GPUBufferUsage.MAP_READ (bit 0): a read-back staging buffer, one per read.
    if (descriptor.usage % 2 === 0) {
      counts.buffers += 1;
    }
  });
  wrap(device, 'createTexture', () => {
    counts.textures += 1;
  });
  wrap(device.queue, 'writeBuffer', (...parameters: any[]) => {
    const data = parameters[2];
    const dataOffset = (parameters[3] as number | undefined) ?? 0;
    const sizeArgument = parameters[4] as number | undefined;
    const element = ArrayBuffer.isView(data) ? ((data as any).BYTES_PER_ELEMENT ?? 1) : 1;
    const length = ArrayBuffer.isView(data) ? data.byteLength / element : (data as ArrayBuffer).byteLength;
    counts.writes += 1;
    counts.bytes += (sizeArgument ?? length - dataOffset) * element;
  });
  return { device, counts, modules, errors };
};

const countsSince = (before: DeviceCounts, after: DeviceCounts): DeviceCounts =>
  Object.fromEntries(
    Object.entries(after).map(([key, value]) => [key, value - before[key as keyof DeviceCounts]]),
  ) as DeviceCounts;

/** A view of a table: a camera around its bounds. */
type View = Readonly<{
  name: string;
  direction: readonly [number, number, number];
  orthographic: boolean;
}>;
const views: readonly View[] = [
  { name: 'iso', direction: [1, -1.3, 0.9], orthographic: false },
  { name: 'below', direction: [-0.6, 0.8, -0.7], orthographic: false },
  { name: 'front-ortho', direction: [0.2, -1, 0.35], orthographic: true },
];

const cameraFor = (table: FaceTable, view: View): Camera => {
  const [x0, y0, z0, x1, y1, z1] = table.header.bounds;
  const center = new Vector3((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
  const radius = 0.5 * Math.hypot(x1 - x0, y1 - y0, z1 - z0);
  const direction = new Vector3(...view.direction).normalize();
  const camera = view.orthographic
    ? new OrthographicCamera(-radius * 1.1, radius * 1.1, radius * 1.1, -radius * 1.1, radius * 0.1, radius * 6)
    : new PerspectiveCamera(40, 1, radius * 0.1, radius * 10);
  camera.position.copy(center).addScaledVector(direction, radius * 3);
  camera.up.set(0, 0, 1);
  camera.lookAt(center);
  camera.updateMatrixWorld(true);
  (camera as PerspectiveCamera).updateProjectionMatrix();
  return camera;
};

/** The world ray through a pixel's centre (row 0 at the top, as the read-back returns it). */
const pixelRay = (camera: Camera, x: number, y: number): { origin: Vector3; direction: Vector3 } => {
  const ndcX = ((x + 0.5) / size) * 2 - 1;
  const ndcY = 1 - ((y + 0.5) / size) * 2;
  if ((camera as OrthographicCamera).isOrthographicCamera) {
    // On the eye's plane, as the presenter starts an orthographic ray.
    const direction = new Vector3(0, 0, -1).transformDirection(camera.matrixWorld);
    const point = new Vector3(ndcX, ndcY, 0.5).unproject(camera);
    const origin = point.addScaledVector(direction, camera.position.clone().sub(point).dot(direction));
    return { origin, direction };
  }
  const origin = camera.position.clone();
  const direction = new Vector3(ndcX, ndcY, 0.5).unproject(camera).sub(origin).normalize();
  return { origin, direction };
};

/** The id a pixel shows: `instance * 65536 + global face`, or -1. */
/** The id each pixel shows and its hit in world space (three numbers a pixel). */
type Picture = Readonly<{ ids: Int32Array; points: Float64Array }>;

const faceBases = (table: FaceTable): number[] => {
  const bases: number[] = [];
  let sum = 0;
  for (const part of table.header.parts) {
    bases.push(sum);
    sum += part.counts.faces;
  }
  return bases;
};

const cpuPicture = (table: FaceTable, camera: Camera): Picture => {
  const ids = new Int32Array(size * size).fill(-1);
  const points = new Float64Array(size * size * 3);
  const bases = faceBases(table);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const { origin, direction } = pixelRay(camera, x, y);
      const hit = intersectRay(table, [origin.x, origin.y, origin.z], [direction.x, direction.y, direction.z]);
      if (hit) {
        ids[y * size + x] = hit.instance * 65_536 + bases[hit.part]! + hit.face;
        points.set(hit.point, (y * size + x) * 3);
      }
    }
  }
  return { ids, points };
};

/** The eight neighbours of a pixel. */
const neighbours = [-1, 0, 1].flatMap((dy) => [-1, 0, 1].map((dx) => [dx, dy] as const));

/** A1 and A2 over one view: interior pixels (all eight neighbours show the same id in the reference). */
type Agreement = Readonly<{
  view: string;
  hitPixels: number;
  interior: number;
  interiorMismatches: number;
  boundaryMismatches: number;
  /**
   * Distance from the GPU's hit to the reference's hit on the GPU's own ray (recovered from the eye and the GPU's
   * point), so it measures the intersector, not the f32 interpolation of the ray across the proxy box.
   */
  maxDepthErrorMm: number;
  /** The same distance between hits on the pixel-centre ray and the GPU's ray: what a ray's own f32 error adds. */
  maxPixelRayErrorMm: number;
}>;

// oxlint-disable-next-line max-params -- Two pictures and the ray they share.
const compare = (view: string, gpu: Picture, cpu: Picture, table: FaceTable, camera: Camera): Agreement => {
  let hitPixels = 0;
  let interior = 0;
  let interiorMismatches = 0;
  let boundaryMismatches = 0;
  let maxDepthErrorMm = 0;
  let maxPixelRayErrorMm = 0;
  const isOrthographic = 'isOrthographicCamera' in camera;
  const forward = new Vector3(0, 0, -1).transformDirection(camera.matrixWorld);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const index = y * size + x;
      const id = cpu.ids[index]!;
      if (gpu.ids[index]! >= 0) {
        hitPixels += 1;
      }
      const isInterior =
        x > 0 &&
        y > 0 &&
        x < size - 1 &&
        y < size - 1 &&
        neighbours.every(([dx, dy]) => cpu.ids[(y + dy) * size + x + dx] === id);
      const agrees = gpu.ids[index] === id;
      if (!isInterior) {
        boundaryMismatches += agrees ? 0 : 1;
        continue;
      }
      interior += 1;
      if (!agrees) {
        interiorMismatches += 1;
      } else if (id >= 0) {
        const point = new Vector3().fromArray(gpu.points, index * 3);
        const reference = new Vector3().fromArray(cpu.points, index * 3);
        maxPixelRayErrorMm = Math.max(maxPixelRayErrorMm, point.distanceTo(reference));
        // The GPU's ray: from the eye through its point, or along the view direction onto it.
        const direction = isOrthographic ? forward.clone() : point.clone().sub(camera.position).normalize();
        const origin = isOrthographic
          ? point.clone().addScaledVector(direction, -2 * camera.position.distanceTo(point))
          : camera.position.clone();
        const hit = intersectRay(table, origin.toArray(), direction.toArray());
        maxDepthErrorMm = Math.max(
          maxDepthErrorMm,
          hit ? point.distanceTo(new Vector3(...hit.point)) : Number.POSITIVE_INFINITY,
        );
      }
    }
  }
  return {
    view,
    hitPixels,
    interior,
    interiorMismatches,
    boundaryMismatches,
    maxDepthErrorMm,
    maxPixelRayErrorMm,
  };
};

type Rig = {
  instrumented: InstrumentedDevice;
  renderer: WebGPURenderer;
  target: RenderTarget;
  scene: Scene;
};

const createRig = async (): Promise<Rig> => {
  const instrumented = await createInstrumentedDevice();
  const canvas = document.createElement('canvas');
  const renderer = new WebGPURenderer({
    canvas,
    device: instrumented.device as WebGpuRendererParameters['device'],
    antialias: false,
    samples: 0,
    alpha: true,
    reversedDepthBuffer: true,
  });
  await renderer.init();
  renderer.setPixelRatio(1);
  renderer.setSize(size, size, false);
  renderer.toneMapping = NoToneMapping;
  renderer.setClearColor(0x00_00_00, 0);
  const target = new RenderTarget(size, size, {
    type: FloatType,
    format: RGBAFormat,
    depthBuffer: true,
  });
  target.texture.colorSpace = NoColorSpace;
  return { instrumented, renderer, target, scene: new Scene() };
};

/** Draws the id material and reads it back: `(draw + 1, world hit)` where a face is hit. */
const gpuPicture = async (rig: Rig, presenter: BrepTablePresenter, camera: Camera): Promise<Picture> => {
  rig.renderer.setRenderTarget(rig.target);
  rig.renderer.render(rig.scene, camera);
  rig.renderer.setRenderTarget(null);
  const pixels = (await rig.renderer.readRenderTargetPixelsAsync(rig.target, 0, 0, size, size)) as Float32Array;
  const { host, table } = presenter.pack();
  const bases = faceBases(table);
  const ids = new Int32Array(size * size).fill(-1);
  const points = new Float64Array(size * size * 3);
  for (let index = 0; index < size * size; index++) {
    if (pixels[index * 4]! > 0.5) {
      const draw = Math.round(pixels[index * 4]!) - 1;
      const at = host[2]! + draw * brepHostDrawWords;
      ids[index] = host[at]! * 65_536 + bases[host[at + 1]!]! + host[at + 2]!;
      points.set(pixels.subarray(index * 4 + 1, index * 4 + 4), index * 3);
    }
  }
  return { ids, points };
};

/** The presenter's id variant: the draw index plus one (0 where nothing is hit) and the hit in world space, as the scene pass's depth chooses them. */
const showIds = (rig: Rig, presenter: BrepTablePresenter): void => {
  const { hit } = presenter;
  presenter.mesh.material = presenter.createHitMaterial(
    vec4((hit.draw as any).toFloat().add(1), hit.world) as unknown as Node<'vec4'>,
    'TauBrepTableIds',
  );
  rig.scene.clear();
  rig.scene.add(presenter.mesh);
};

const evidence: Record<string, unknown> = {};

afterAll(async () => {
  if (inject('brepPresenterEvidence')) {
    await commands.writeFile(
      '../../out/test-results/vitest-browser/brep-table-presenter/presenter.json',
      JSON.stringify(evidence, undefined, 2),
    );
  }
});

describe('BRep table presenter in the scene pass', () => {
  let rig: Rig;

  beforeAll(async () => {
    rig = await createRig();
  });

  afterAll(() => {
    rig.target.dispose();
    rig.renderer.dispose();
    rig.instrumented.device.destroy();
  });

  it('should compile the static programs with no compiler error, and draw the scene material', async () => {
    const pack = await loadPack(benchTables[0]!);
    const presenter = createBrepTablePresenter(pack);
    rig.scene.clear();
    rig.scene.add(presenter.mesh);
    const camera = cameraFor(pack.table, views[0]!);
    rig.renderer.setRenderTarget(rig.target);
    rig.renderer.render(rig.scene, camera);
    rig.renderer.setRenderTarget(null);
    const pixels = (await rig.renderer.readRenderTargetPixelsAsync(rig.target, 0, 0, size, size)) as Float32Array;
    let lit = 0;
    for (let index = 0; index < size * size; index++) {
      lit += pixels[index * 4 + 3]! > 0.5 ? 1 : 0;
    }
    const shader = await rig.renderer.debug.getShaderAsync(rig.scene, camera, presenter.mesh);
    const messages: Array<{ type: string; message: string }> = [];
    for (const { module } of rig.instrumented.modules) {
      // oxlint-disable-next-line no-await-in-loop -- Messages of every module the device created, in order.
      const info = await module.getCompilationInfo();
      messages.push(
        ...info.messages.map((message: any) => ({
          type: message.type,
          message: message.message,
        })),
      );
    }
    evidence['shader'] = {
      vertex: shader.vertexShader,
      fragment: shader.fragmentShader,
    };

    expect(rig.instrumented.errors).toEqual([]);
    expect(messages.filter((message) => message.type === 'error')).toEqual([]);
    expect(lit).toBeGreaterThan(size * size * 0.1);
    // The static text reached both stages unchanged, and the blocks are read-only storage bound by name.
    expect(shader.fragmentShader).toContain('fn tb_hit_local(');
    expect(shader.fragmentShader).toMatch(/var<storage, read> tau_brep_words : /);
    expect(shader.fragmentShader).toMatch(/var<storage, read> tau_brep_host : /);
    expect(shader.vertexShader).toContain('fn tau_brep_corner(');
    // Negative control: the device's compiler (Tint) refuses the same fragment with a block's name unbound.
    rig.instrumented.device.pushErrorScope('validation');
    const control = rig.instrumented.device.createShaderModule({
      code: shader.fragmentShader!.replace('return tau_brep_words.value[i];', 'return tau_brep_unbound.value[i];'),
    });
    const scoped = rig.instrumented.device.popErrorScope();
    const controlInfo = await control.getCompilationInfo();
    expect(controlInfo.messages.some((message: { type: string }) => message.type === 'error')).toBe(true);
    expect(await scoped).not.toBeNull();
    presenter.dispose();
  });

  describe.each([...benchTables, ...corpusTables])('A1 and A2 on $name', (fixture) => {
    it.each(views)(
      'should draw the reference face in every interior pixel, at the reference depth, $name',
      async (view) => {
        const pack = await loadPack(fixture);
        const presenter = createBrepTablePresenter(pack);
        showIds(rig, presenter);
        const camera = cameraFor(pack.table, view);
        const agreement = compare(
          view.name,
          await gpuPicture(rig, presenter, camera),
          cpuPicture(pack.table, camera),
          pack.table,
          camera,
        );
        evidence[`${fixture.name}/${view.name}`] = {
          ...agreement,
          counts: pack.counts,
        };
        presenter.dispose();

        expect(rig.instrumented.errors).toEqual([]);
        expect(agreement.interior).toBeGreaterThan(size * size * 0.5);
        expect(agreement.hitPixels).toBeGreaterThan(0);
        expect(agreement.interiorMismatches).toBe(0);
        expect(agreement.maxDepthErrorMm).toBeLessThanOrEqual(0.05);
      },
    );
  });

  describe.each(benchRungs)('A1 against the kernel mesh on %s', (name) => {
    it.each(views)(
      'should draw the mesh face in every interior pixel the mesh shows an analytic face, $name',
      async (view) => {
        const pack = await loadPack({ name, path: `${benchRoot}/${name}.table.bin.gz` });
        const presenter = createBrepTablePresenter(pack);
        showIds(rig, presenter);
        const camera = cameraFor(pack.table, view);
        const drawn = await gpuPicture(rig, presenter, camera);
        // The mesh alone in the same pass and target: its face ordinal plus one and its point.
        const geometry = meshGeometryOf(await readTable(`${benchRoot}/${name}.glb.gz`));
        const meshMaterial = new MeshBasicNodeMaterial({ side: DoubleSide, toneMapped: false, fog: false });
        meshMaterial.lights = false;
        meshMaterial.outputNode = vec4(attribute<'float'>('tauFace', 'float'), positionWorld);
        const mesh = new Mesh(geometry, meshMaterial);
        rig.scene.clear();
        rig.scene.add(mesh);
        rig.renderer.setRenderTarget(rig.target);
        rig.renderer.render(rig.scene, camera);
        rig.renderer.setRenderTarget(null);
        const pixels = (await rig.renderer.readRenderTargetPixelsAsync(rig.target, 0, 0, size, size)) as Float32Array;
        const meshIds = Int32Array.from({ length: size * size }, (_, index) => Math.round(pixels[index * 4]!) - 1);
        const faces = pack.table.words(0, 'faces');
        let interior = 0;
        let mismatches = 0;
        let deferred = 0;
        for (let y = 1; y < size - 1; y++) {
          for (let x = 1; x < size - 1; x++) {
            const index = y * size + x;
            const id = meshIds[index]!;
            if (!neighbours.every(([dx, dy]) => meshIds[(y + dy) * size + x + dx] === id)) {
              continue;
            }
            if (id >= 0 && faces[id * 16]! > 4) {
              deferred += 1;
              continue;
            }
            interior += 1;
            if (drawn.ids[index] !== id) {
              mismatches += 1;
            }
          }
        }
        evidence[`mesh/${name}/${view.name}`] = { interior, mismatches, deferred, counts: pack.counts };
        mesh.removeFromParent();
        geometry.dispose();
        meshMaterial.dispose();
        presenter.dispose();

        expect(rig.instrumented.errors).toEqual([]);
        expect(interior).toBeGreaterThan(size * size * 0.5);
        expect(mismatches).toBe(0);
      },
    );
  });

  it('should grow the blocks for a larger table with new buffers and bind groups, and no shader module or pipeline', async () => {
    const small = await loadPack(corpusTables[1]!);
    const presenter = createBrepTablePresenter(small);
    showIds(rig, presenter);
    const large = await loadPack(benchTables[0]!);
    const camera = cameraFor(large.table, views[0]!);
    await gpuPicture(rig, presenter, camera);
    const before = { ...rig.instrumented.counts };
    presenter.replace(large);
    const agreement = compare(
      'grown',
      await gpuPicture(rig, presenter, camera),
      cpuPicture(large.table, camera),
      large.table,
      camera,
    );
    const counts = countsSince(before, rig.instrumented.counts);
    evidence['grow'] = {
      counts,
      agreement,
      words: [small.words.length, large.words.length],
    };
    presenter.dispose();

    expect(large.wordCount).toBeGreaterThan(small.words.length);
    expect(agreement.interiorMismatches).toBe(0);
    expect(counts).toMatchObject({
      shaderModules: 0,
      renderPipelines: 0,
      computePipelines: 0,
    });
    expect(counts.buffers).toBeGreaterThan(0);
    expect(counts.bindGroups).toBeGreaterThan(0);
  });

  it('should create no shader module or pipeline across a drag, a pose, a table swap and topology changes (A3, I2)', async () => {
    const hollow = await loadPack(benchTables[0]!);
    const presenter = createBrepTablePresenter(hollow);
    showIds(rig, presenter);
    const camera = cameraFor(hollow.table, views[0]!);
    // Warm-up: the first frame builds the id variant's pipeline.
    await gpuPicture(rig, presenter, camera);
    const warm = { ...rig.instrumented.counts };
    const steps: Array<Record<string, unknown>> = [];
    const step = async (name: string, table: FaceTable): Promise<void> => {
      const before = { ...rig.instrumented.counts };
      const fresh = readFaceTable(new Uint8Array(table.bytes));
      if (!fresh.ok) {
        throw new Error(`${name}: ${fresh.issues[0].code}`);
      }
      const agreement = compare(
        name,
        await gpuPicture(rig, presenter, camera),
        cpuPicture(fresh.value, camera),
        fresh.value,
        camera,
      );
      const counts = countsSince(before, rig.instrumented.counts);
      steps.push({
        name,
        counts,
        interiorMismatches: agreement.interiorMismatches,
      });
      expect(agreement.interiorMismatches, name).toBe(0);
      expect(counts.shaderModules, name).toBe(0);
      expect(counts.renderPipelines, name).toBe(0);
      expect(counts.computePipelines, name).toBe(0);
    };

    // A drag: a plane face of the open box (its outer wall) moves out along its frame's -z in 12 steps, thickening the
    // wall (+z would reach the inner wall, 2 mm away, and draw two coplanar faces). Each step writes its frame's origin
    // (3 words) and its derived box (6 words), as a parameter step and T5 write them.
    const { table } = hollow;
    const directory = table.surfaceBlock;
    const facesAt = directory[16 + 1]!;
    const boxesAt = directory[16 + 2]!;
    const surfacesAt = directory[16 + 4]!;
    const faceCount = directory[16]!;
    let plane = -1;
    for (let face = 0; face < faceCount && plane < 0; face++) {
      if (directory[facesAt + face * 16] === 0 && (directory[facesAt + face * 16 + 3] ?? 0) > 0) {
        plane = face;
      }
    }
    expect(plane).toBeGreaterThanOrEqual(0);
    const origin = surfacesAt + directory[facesAt + plane * 16 + 1]!;
    const floats = new Float32Array(directory.buffer, directory.byteOffset, directory.length);
    for (let index = 0; index < 12; index++) {
      for (let axis = 0; axis < 3; axis++) {
        floats[origin + axis]! -= 0.25 * floats[origin + 9 + axis]!;
      }
      recomputeDerived(table, [[0, plane]]);
      const before = { ...rig.instrumented.counts };
      presenter.writeWords(origin, directory.subarray(origin, origin + 3));
      presenter.writeWords(boxesAt + plane * 6, directory.subarray(boxesAt + plane * 6, boxesAt + plane * 6 + 6));
      // oxlint-disable-next-line no-await-in-loop -- One frame a drag step.
      await step(`drag-${index}`, table);
      const counts = countsSince(before, rig.instrumented.counts);
      // Two update ranges of exactly the changed words, no buffer and no bind group.
      expect(counts.bindGroups).toBe(0);
      expect(counts.buffers).toBe(0);
      expect(counts.bytes).toBeGreaterThanOrEqual(9 * 4);
      expect(counts.bytes).toBeLessThan(9 * 4 + 1024);
    }

    // A pose: the instance moves 5 mm along x (its transform and inverse in the host block, and the table's words).
    const instances = table.floats(-1, 'instances');
    instances[4 + 9]! += 5;
    const { host } = presenter.pack();
    const hostFloats = new Float32Array(host.buffer);
    const transform = host[3]!;
    hostFloats[transform + 9]! += 5;
    hostFloats[transform + 12 + 9]! -= 5;
    presenter.writeHost(transform, host.slice(transform, transform + brepHostTransformWords));
    await step('pose', table);

    // A table swap (equal structure) and topology changes (other tables, grown and shrunk).
    for (const fixture of [corpusTables[0]!, benchTables[1]!, corpusTables[1]!, corpusTables[2]!, benchTables[0]!]) {
      // oxlint-disable-next-line no-await-in-loop -- One table after another.
      const next = await loadPack(fixture);
      presenter.replace(next);
      // oxlint-disable-next-line no-await-in-loop -- One frame a table.
      await step(`replace-${fixture.name}`, next.table);
    }
    evidence['a3'] = {
      warm,
      steps,
      total: countsSince(warm, rig.instrumented.counts),
    };
    const total = countsSince(warm, rig.instrumented.counts);

    expect(total.shaderModules).toBe(0);
    expect(total.renderPipelines).toBe(0);
    expect(total.computePipelines).toBe(0);
    expect(rig.instrumented.errors).toEqual([]);
    presenter.dispose();
  });
});
