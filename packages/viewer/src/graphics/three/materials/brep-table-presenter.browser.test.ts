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
 * bench tables (`hollow-box`, L1; `drinking-glass`, L6, planes, cones and tori) and the positive corpus; and the
 * hardware bench's `six-axis-arm` (#3841: multi-part, Bézier trims on planes, cylinders and cones, a negative cone
 * semi-angle), and a hemisphere derived from the untrimmed sphere (a sphere trimmed in `v`). Each view is framed to the table's projected bounds, and each row requires a minimum count of interior
 * pixels that show a face, so a row cannot pass on background alone. A wrong trim test (Bézier crossings forced to 0)
 * or a wrong sphere map (`v` sign flipped) fails these rows.
 */
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { commands } from 'vitest/browser';
import {
  AmbientLight,
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  FloatType,
  Mesh,
  NoColorSpace,
  NoToneMapping,
  OrthographicCamera,
  PerspectiveCamera,
  PlaneGeometry,
  RGBAFormat,
  RenderTarget,
  Scene,
  Vector3,
} from 'three';
import type { Camera } from 'three';
import { MeshBasicNodeMaterial, StorageBufferAttribute, WebGPURenderer } from 'three/webgpu';
import type { Node } from 'three/webgpu';
import {
  attribute,
  cameraWorldMatrix,
  float,
  positionWorld,
  screenCoordinate,
  storage,
  vec3,
  vec4,
  wgsl,
  wgslFn,
} from 'three/tsl';
import { viewerRenderProfile } from '@taucad/types/constants/viewer-render-profile';
import { intersectRay, readFaceTable, recomputeDerived } from '@taucad/brep-table-core';
import type { FaceTable } from '@taucad/brep-table-core';
import { GroundOcclusionLight, registerGroundOcclusion } from '#graphics/three/ground/ground-occlusion.js';
import { loadBrepTable, packBrepTable } from '#graphics/three/materials/brep-table-pack.js';
import type { BrepTablePack } from '#graphics/three/materials/brep-table-pack.js';
import { createBrepTablePresenter } from '#graphics/three/materials/brep-table-presenter.node.js';
import type { BrepTablePresenter } from '#graphics/three/materials/brep-table-presenter.node.js';
import {
  brepHostDrawWords,
  brepHostTransformWords,
  brepTableHitEntry,
  brepTableLibrary,
} from '#graphics/three/materials/brep-table-wgsl.js';

declare module 'vitest' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Vitest's ProvidedContext is augmented through interface merging.
  interface ProvidedContext {
    /** Whether the rows write their counts and generated WGSL (BREP_PRESENTER_EVIDENCE=1). */
    brepPresenterEvidence?: boolean;
  }
}

type WebGpuRendererParameters = NonNullable<ConstructorParameters<typeof WebGPURenderer>[0]>;

/** The id target: 128 × 128 pixels, RGBA32F, one row 2,048 bytes. */
const size = 128;

/**
 * The fewest interior pixels showing a face a view must judge: 4 % of the target (655 pixels). Framed to the projected
 * bounds, every fixture's views show more, the thin `ibeam` and `six-axis-arm` least (the counts are in the evidence).
 */
const minimumInteriorHits = Math.round(size * size * 0.04);
const fixtureRoot = '../core/brep-table/src/fixtures';

/** A committed table, optionally edited after reading (a derived fixture). */
type Fixture = Readonly<{ name: string; path: string; edit?: (table: FaceTable) => void }>;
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
const benchRoot = 'src/bench/brep-gh/fixtures';

/**
 * The upper hemisphere: the untrimmed sphere with its parameter box cut to `v` in [0, π/2] and its derived box
 * recomputed. A sphere whose `v` is read with the wrong sign draws the other half.
 */
const hemisphere: Fixture = {
  name: 'hemisphere',
  path: `${fixtureRoot}/corpus/positive/untrimmed-sphere.tft1.gz`,
  edit: (table) => {
    table.floats(0, 'faces')[9] = 0;
    recomputeDerived(table, [[0, 0]]);
  },
};
/** Hardware bench tables (#3841) judged against the CPU reference: `six-axis-arm` has eight parts and Bézier trims. */
const referenceBenchTables: readonly Fixture[] = [
  { name: 'six-axis-arm', path: `${benchRoot}/six-axis-arm.table.bin.gz` },
];

/**
 * The hardware bench fixtures (#3841) with the GLB of the same kernel build, as Tau's mesh path wrote it at the high
 * preset with `TAU_cad_topology` face groups (face ids equal the table's ordinals): the analytic rungs, and the freeform
 * rungs L5 (`gridfinity-box`, four Bézier-set faces), L7 (`bottle`, two, beside trimmed spheres and tori), L8
 * (`wavy-vase`, degree up to 13) and L9 (`helical-gear`), whose Bézier sets the evaluated grids draw (W41).
 */
const benchRungs = [
  'hollow-box',
  'ibeam',
  'lego',
  'gridfinity-box',
  'drinking-glass',
  'bottle',
  'wavy-vase',
  'helical-gear',
] as const;

/**
 * The freeform rungs judged against the CPU reference (A1, and A2 as a percentile: the grid's depth is its chord's).
 * `gridfinity-box`'s and `bottle`'s Bézier sets are fillet and thread ribbons a pixel or two wide at this size, so they
 * show no interior pixel; `wavy-vase` and `helical-gear` are mostly Bézier sets.
 */
const freeformBenchTables: ReadonlyArray<Fixture & Readonly<{ interiorBezier: boolean }>> = [
  { name: 'gridfinity-box', interiorBezier: false },
  { name: 'bottle', interiorBezier: false },
  { name: 'wavy-vase', interiorBezier: true },
  { name: 'helical-gear', interiorBezier: true },
].map((row) => ({ ...row, path: `${benchRoot}/${row.name}.table.bin.gz` }));

/** Reads a gzipped fixture through the browser server. */
const readTable = async (path: string): Promise<Uint8Array<ArrayBuffer>> => {
  const hex = await commands.readFile(path, 'hex');
  const gz = Uint8Array.from({ length: hex.length / 2 }, (_, index) =>
    Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16),
  );
  const stream = new Blob([gz]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
};

/** A fixture's bytes, after its edit. */
const fixtureBytes = async (fixture: Fixture): Promise<Uint8Array<ArrayBuffer>> => {
  const bytes = await readTable(fixture.path);
  if (!fixture.edit) {
    return bytes;
  }
  const read = readFaceTable(bytes);
  if (!read.ok) {
    throw new Error(`${fixture.name}: ${read.issues[0].code}`);
  }
  fixture.edit(read.value);
  return new Uint8Array(read.value.bytes);
};

const loadPack = async (fixture: Fixture): Promise<BrepTablePack> => {
  const load = loadBrepTable(await fixtureBytes(fixture));
  if (!load.ok) {
    throw new Error(`${fixture.name}: ${load.refusal.detail} ${load.refusal.message}`);
  }
  return load.pack;
};

/** Validates and packs without the loader's coverage refusal: the drawn faces of a table with deferred kinds. */
const packAnalytic = async (fixture: Fixture): Promise<BrepTablePack> => {
  const read = readFaceTable(await readTable(fixture.path));
  if (!read.ok) {
    throw new Error(`${fixture.name}: ${read.issues[0].code}`);
  }
  return packBrepTable(read.value);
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
  /** Storage buffers destroyed (`GPUBuffer.destroy`). */
  destroyed: number;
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
    destroyed: 0,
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
  // Count the storage buffers destroyed (GPUBufferUsage.STORAGE, 0x80): a grow and a dispose free theirs.
  const createBuffer = device.createBuffer.bind(device) as (descriptor: { usage: number }) => any;
  device.createBuffer = (descriptor: { usage: number }): any => {
    const buffer = createBuffer(descriptor);
    // oxlint-disable-next-line no-bitwise -- GPUBufferUsage is a bit field.
    if ((descriptor.usage & 0x80) !== 0) {
      const destroy = buffer.destroy.bind(buffer) as () => void;
      buffer.destroy = (): void => {
        counts.destroyed += 1;
        destroy();
      };
    }
    return buffer;
  };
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

/**
 * A camera around a table's bounds, zoomed so the projected corners of the bounds fill 90 % of the target's larger
 * extent: every view of a long or flat part shows it at pixel scale, not a sliver in a bounding sphere's frame.
 */
const cameraFor = (table: FaceTable, view: View): Camera => {
  const distance = 3;
  const [x0, y0, z0, x1, y1, z1] = table.header.bounds;
  const center = new Vector3((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
  const radius = 0.5 * Math.hypot(x1 - x0, y1 - y0, z1 - z0);
  const direction = new Vector3(...view.direction).normalize();
  const camera = view.orthographic
    ? new OrthographicCamera(-radius, radius, radius, -radius, radius * 0.1, radius * (distance + 3))
    : new PerspectiveCamera(40, 1, radius * 0.1, radius * (distance + 7));
  camera.position.copy(center).addScaledVector(direction, radius * distance);
  camera.up.set(0, 0, 1);
  camera.lookAt(center);
  camera.updateMatrixWorld(true);
  (camera as PerspectiveCamera).updateProjectionMatrix();
  // Re-centre on the projected corners, then zoom until they fill the target.
  const corners = [x0, x1].flatMap((x) => [y0, y1].flatMap((y) => [z0, z1].map((z) => new Vector3(x, y, z))));
  const extent = (): { middle: Vector3; half: number } => {
    const ndc = corners.map((corner) => corner.clone().project(camera));
    const xs = ndc.map((point) => point.x);
    const ys = ndc.map((point) => point.y);
    const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    return {
      middle: new Vector3((minX + maxX) / 2, (minY + maxY) / 2, 0),
      half: Math.max(maxX - minX, maxY - minY) / 2,
    };
  };
  const { middle } = extent();
  const aim = new Vector3(middle.x, middle.y, 0.5).unproject(camera).sub(camera.position).normalize();
  const target = camera.position.clone().addScaledVector(aim, camera.position.distanceTo(center));
  camera.lookAt(target);
  camera.updateMatrixWorld(true);
  const { half } = extent();
  (camera as PerspectiveCamera).zoom = 0.9 / half;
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

/**
 * Where a ray through the eye's position (perspective) or the eye's plane (orthographic) crosses the near plane, as
 * the presenter starts it: a mesh is clipped there, so nothing in front of it is drawn.
 */
// oxlint-disable-next-line max-params -- A ray and the plane it starts at.
const nearStart = (camera: Camera, origin: Vector3, direction: Vector3, near: number): Vector3 => {
  const forward = new Vector3(0, 0, -1).transformDirection(camera.matrixWorld);
  return origin.clone().addScaledVector(direction, near / direction.dot(forward));
};

/** The near distance of a camera. */
const nearOf = (camera: Camera): number => (camera as PerspectiveCamera).near;

/** The id each pixel shows (`instance * 65536 + global face`, or -1) and its hit in world space (three numbers a pixel). */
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

const cpuPicture = (table: FaceTable, camera: Camera, near = nearOf(camera)): Picture => {
  const ids = new Int32Array(size * size).fill(-1);
  const points = new Float64Array(size * size * 3);
  const bases = faceBases(table);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const ray = pixelRay(camera, x, y);
      const { direction } = ray;
      const origin = nearStart(camera, ray.origin, direction, near);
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
  /** Interior pixels where the reference shows a face: what A1 judges beyond background. */
  interiorHits: number;
  interiorMismatches: number;
  /** Interior pixels whose face differs from the pixel-centre reference but not near it (`isNearBoundary`): reported. */
  nearBoundary: number;
  boundaryMismatches: number;
  /**
   * Distance from the GPU's hit to the reference's hit on the GPU's own ray (recovered from the eye and the GPU's
   * point), so it measures the intersector, not the f32 interpolation of the ray across the proxy box. Analytic faces
   * only; a Bézier set's is in the `freeform` fields.
   */
  maxDepthErrorMm: number;
  /** The same distance between hits on the pixel-centre ray and the GPU's ray: what a ray's own f32 error adds. */
  maxPixelRayErrorMm: number;
  /** Interior pixels that agree on a Bézier-set face (kind 7, drawn by the evaluated grids). */
  freeformInteriorHits: number;
  /** The depth error over those pixels: largest, 99th percentile, and the count over A2's 0.05 mm. */
  freeformMaxDepthErrorMm: number;
  freeformP99DepthErrorMm: number;
  freeformDepthOverLine: number;
}>;

/**
 * The reference's hit on the GPU's own ray: from the eye through the GPU's point (or along the view direction onto
 * it), from the near plane. The GPU's ray differs from the pixel-centre ray by the f32 interpolation of the proxy
 * box's position (up to a few tenths of a millimetre), so near a trim that runs almost along the pixel grid the two
 * rays can fall on either side of it.
 */
const referenceOnGpuRay = (table: FaceTable, camera: Camera, point: Vector3): ReturnType<typeof intersectRay> => {
  const forward = new Vector3(0, 0, -1).transformDirection(camera.matrixWorld);
  const direction = 'isOrthographicCamera' in camera ? forward : point.clone().sub(camera.position).normalize();
  const eye =
    'isOrthographicCamera' in camera
      ? point.clone().addScaledVector(direction, -point.clone().sub(camera.position).dot(direction))
      : camera.position.clone();
  const origin = nearStart(camera, eye, direction, nearOf(camera));
  return intersectRay(table, origin.toArray(), direction.toArray());
};

/**
 * Whether the GPU's face at a pixel is within a quarter pixel of where the reference shows it, or of a face this
 * program set does not draw (kinds 8 and 9, whose pixels A1 leaves out): the reference on the GPU's own ray, or on a
 * ray a quarter pixel off the centre in any of eight directions. Such a pixel is at a boundary narrower than the
 * one-pixel neighbourhood can see (a sliver of `bottle`'s thread run-out), not an interior disagreement. A wrong
 * intersector or trim test disagrees over whole regions, where none of these rays rescues a pixel.
 */
// oxlint-disable-next-line max-params -- The pixel, the GPU's answer and the scene it was drawn from.
const isNearBoundary = (table: FaceTable, camera: Camera, gpu: Picture, x: number, y: number): boolean => {
  const index = y * size + x;
  const drawn = gpu.ids[index]!;
  const bases = faceBases(table);
  const rescues = (hit: ReturnType<typeof intersectRay>): boolean =>
    hit
      ? hit.instance * 65_536 + bases[hit.part]! + hit.face === drawn ||
        table.words(hit.part, 'faces')[hit.face * 16]! > 7
      : drawn < 0;
  if (drawn >= 0 && rescues(referenceOnGpuRay(table, camera, new Vector3().fromArray(gpu.points, index * 3)))) {
    return true;
  }
  return neighbours.some(([dx, dy]) => {
    const ray = pixelRay(camera, x + dx / 4, y + dy / 4);
    const origin = nearStart(camera, ray.origin, ray.direction, nearOf(camera));
    return rescues(intersectRay(table, origin.toArray(), ray.direction.toArray()));
  });
};

// oxlint-disable-next-line max-params -- Two pictures and the ray they share.
const compare = (view: string, gpu: Picture, cpu: Picture, table: FaceTable, camera: Camera): Agreement => {
  let nearBoundary = 0;
  let hitPixels = 0;
  let interior = 0;
  let interiorHits = 0;
  let interiorMismatches = 0;
  let boundaryMismatches = 0;
  let maxDepthErrorMm = 0;
  let maxPixelRayErrorMm = 0;
  const freeformErrors: number[] = [];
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
      interiorHits += id >= 0 ? 1 : 0;
      const point = new Vector3().fromArray(gpu.points, index * 3);
      if (!agrees) {
        if (isNearBoundary(table, camera, gpu, x, y)) {
          nearBoundary += 1;
        } else {
          interiorMismatches += 1;
        }
      } else if (id >= 0) {
        const reference = new Vector3().fromArray(cpu.points, index * 3);
        maxPixelRayErrorMm = Math.max(maxPixelRayErrorMm, point.distanceTo(reference));
        const hit = referenceOnGpuRay(table, camera, point);
        const error = hit ? point.distanceTo(new Vector3(...hit.point)) : Number.POSITIVE_INFINITY;
        if (hit && table.words(hit.part, 'faces')[hit.face * 16] === 7) {
          freeformErrors.push(error);
        } else {
          maxDepthErrorMm = Math.max(maxDepthErrorMm, error);
        }
      }
    }
  }
  return {
    view,
    hitPixels,
    interior,
    interiorHits,
    interiorMismatches,
    nearBoundary,
    boundaryMismatches,
    maxDepthErrorMm,
    maxPixelRayErrorMm,
    freeformInteriorHits: freeformErrors.length,
    freeformMaxDepthErrorMm: Math.max(0, ...freeformErrors),
    freeformP99DepthErrorMm:
      freeformErrors.sort((a, b) => a - b)[Math.floor(0.99 * Math.max(0, freeformErrors.length - 1))] ?? 0,
    freeformDepthOverLine: freeformErrors.filter((error) => error > 0.05).length,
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
  const { hit, freeformHit } = presenter;
  presenter.mesh.material = presenter.createHitMaterial(
    vec4((hit.draw as any).toFloat().add(1), hit.world) as unknown as Node<'vec4'>,
    'TauBrepTableIds',
  );
  const gridIds = presenter.createFreeformHitMaterial(
    vec4((freeformHit.draw as any).toFloat().add(1), freeformHit.world) as unknown as Node<'vec4'>,
    'TauBrepTableGridIds',
  );
  for (const levelMesh of presenter.freeformMeshes) {
    levelMesh.material = gridIds;
  }
  rig.scene.clear();
  rig.scene.add(presenter.mesh);
};

/**
 * Runs the presenter's static hit function (`tau_brep_hit`, the fragment entry) on one table-space ray for every draw
 * of a pack: a probe pass whose pixel `i` is draw `i`, over the same library and blocks bound by the same names.
 * Returns `(t, normal)` four floats a draw; `t` is -1 for a miss.
 */
// oxlint-disable-next-line max-params -- The rig, the table and the ray.
const probeHits = async (
  rig: Rig,
  pack: BrepTablePack,
  origin: readonly number[],
  direction: readonly number[],
): Promise<Float32Array> => {
  const words = new StorageBufferAttribute(new Uint32Array(pack.words), 1);
  const host = new StorageBufferAttribute(new Uint32Array(pack.host), 1);
  const library = wgsl(brepTableLibrary, [
    storage(words, 'uint', words.count).toReadOnly().setName('tau_brep_words'),
    storage(host, 'uint', host.count).toReadOnly().setName('tau_brep_host'),
  ]);
  const trace = wgslFn(brepTableHitEntry, [library]);
  const material = new MeshBasicNodeMaterial({ toneMapped: false, fog: false });
  material.lights = false;
  const pixel = screenCoordinate.xy.floor();
  material.outputNode = trace({
    draw: pixel.x.add(pixel.y.mul(size)).toUint(),
    ro: vec3(...(origin as [number, number, number])),
    rd: vec3(...(direction as [number, number, number])),
    near: float(0),
  }) as unknown as Node<'vec4'>;
  const quad = new Mesh(new PlaneGeometry(2, 2), material);
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 1;
  camera.updateMatrixWorld(true);
  const scene = new Scene();
  scene.add(quad);
  expect(pack.counts.draws).toBeLessThanOrEqual(size * size);
  rig.renderer.setRenderTarget(rig.target);
  rig.renderer.render(scene, camera);
  rig.renderer.setRenderTarget(null);
  const pixels = (await rig.renderer.readRenderTargetPixelsAsync(rig.target, 0, 0, size, size)) as Float32Array;
  quad.geometry.dispose();
  material.dispose();
  // The read-back's row 0 is the top of the target; the probe's pixel row 0 is the top too (screen coordinates).
  return pixels;
};

/**
 * The hardware bench's pixel ray in f64 (`cameraOf` and `pixelRay` of `src/bench/brep-gh/brep-gh-host.browser.test.ts`,
 * restated so these rows do not load the bench): a 30° vertical field of view around the bounds' sphere, the eye at
 * azimuth and elevation, `z` up.
 */
const benchPixelRay = (
  view: Readonly<{ azimuth: number; elevation: number; width: number; height: number; bounds: readonly number[] }>,
  x: number,
  y: number,
): { eye: number[]; direction: number[] } => {
  const { bounds } = view;
  const centre = [0, 1, 2].map((axis) => (bounds[axis]! + bounds[axis + 3]!) / 2);
  const radius = 0.5 * Math.hypot(bounds[3]! - bounds[0]!, bounds[4]! - bounds[1]!, bounds[5]! - bounds[2]!);
  const tanY = Math.tan((30 * Math.PI) / 180 / 2);
  const tanX = tanY * (view.width / view.height);
  const distance = (radius / Math.sin(Math.atan(Math.min(tanX, tanY)))) * 1.02;
  const [azimuth, elevation] = [(view.azimuth * Math.PI) / 180, (view.elevation * Math.PI) / 180];
  const toward = [
    Math.cos(elevation) * Math.cos(azimuth),
    Math.cos(elevation) * Math.sin(azimuth),
    Math.sin(elevation),
  ];
  const eye = centre.map((value, axis) => value + toward[axis]! * distance);
  const forward = new Vector3(...toward).negate();
  const right = forward
    .clone()
    .cross(new Vector3(0, 0, 1))
    .normalize();
  const up = right.clone().cross(forward);
  const nx = ((x + 0.5) / view.width) * 2 - 1;
  const ny = 1 - ((y + 0.5) / view.height) * 2;
  const direction = forward
    .addScaledVector(right, nx * tanX)
    .addScaledVector(up, ny * tanY)
    .normalize();
  return { eye, direction: direction.toArray() };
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

  it('should darken near the ground by the height and normal of the hit, not of the proxy box', async () => {
    const pack = await loadPack({ name: 'drinking-glass', path: `${fixtureRoot}/tables/drinking-glass.tft1.gz` });
    const presenter = createBrepTablePresenter(pack);
    const camera = cameraFor(pack.table, views[0]!);
    const draw = async (): Promise<Float32Array> => {
      rig.renderer.setRenderTarget(rig.target);
      rig.renderer.render(rig.scene, camera);
      rig.renderer.setRenderTarget(null);
      return (await rig.renderer.readRenderTargetPixelsAsync(rig.target, 0, 0, size, size)) as Float32Array;
    };
    // The oracle's inputs: the height and the up component of the normal of the hit itself.
    const { hit } = presenter;
    const { material } = presenter.mesh;
    const normalUp = cameraWorldMatrix.mul(vec4(hit.normalView, 0)).z;
    const hits = presenter.createHitMaterial(vec4(1, hit.world.z, normalUp, 1) as unknown as Node<'vec4'>, 'TauHits');
    presenter.mesh.material = hits;
    rig.scene.clear();
    rig.scene.add(presenter.mesh);
    const surface = await draw();
    // Under ambient light alone, the occlusion is the ratio of the frames with and without it.
    registerGroundOcclusion(rig.renderer);
    const floor = pack.table.header.bounds[2];
    const top = pack.table.header.bounds[5];
    const occlusion = new GroundOcclusionLight();
    occlusion.floor.value = floor;
    occlusion.falloff.value = (top - floor) / 3;
    presenter.mesh.material = material;
    rig.scene.add(new AmbientLight(0xff_ff_ff, 3), occlusion);
    const open = await draw();
    occlusion.strength.value = 0.5;
    const shaded = await draw();
    let judged = 0;
    let worst = 0;
    let darkest = 1;
    for (let index = 0; index < size * size; index++) {
      if (surface[index * 4] !== 1 || !(open[index * 4]! > 0.01)) {
        continue;
      }
      const near = Math.exp(-Math.max(surface[index * 4 + 1]! - floor, 0) / occlusion.falloff.value);
      const downward = 0.5 - surface[index * 4 + 2]! / 2;
      const { upward } = viewerRenderProfile.ground.occlusion;
      const expected = 1 - 0.5 * near * (upward + (1 - upward) * downward);
      judged += 1;
      worst = Math.max(worst, Math.abs(shaded[index * 4]! / open[index * 4]! - expected));
      darkest = Math.min(darkest, expected);
    }
    hits.dispose();
    presenter.dispose();
    rig.scene.clear();

    expect(rig.instrumented.errors).toEqual([]);
    expect(judged).toBeGreaterThanOrEqual(minimumInteriorHits);
    expect(darkest).toBeLessThan(0.75);
    expect(worst).toBeLessThan(0.01);
  });

  describe.each([...benchTables, ...corpusTables, hemisphere, ...referenceBenchTables])(
    'A1 and A2 on $name',
    (fixture) => {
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
          expect(agreement.interiorHits).toBeGreaterThanOrEqual(minimumInteriorHits);
          expect(agreement.interiorMismatches).toBe(0);
          expect(agreement.maxDepthErrorMm).toBeLessThanOrEqual(0.05);
        },
      );
    },
  );

  describe.each(freeformBenchTables)('A1 and A2 on the evaluated grids of $name', (fixture) => {
    it.each(views)(
      'should draw the reference face in every interior pixel of a Bézier set, within the grid chord, $name',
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
        evidence[`grids/${fixture.name}/${view.name}`] = { ...agreement, counts: pack.counts };
        presenter.dispose();

        expect(rig.instrumented.errors).toEqual([]);
        expect(pack.counts.grids).toBeGreaterThan(0);
        expect(agreement.interiorHits).toBeGreaterThanOrEqual(minimumInteriorHits);
        expect(agreement.interiorMismatches).toBe(0);
        expect(agreement.freeformInteriorHits > 0).toBe(fixture.interiorBezier);
        // The analytic faces beside the grids keep A2.
        expect(agreement.maxDepthErrorMm).toBeLessThanOrEqual(0.05);
        // A2 on the grids holds at the 99th percentile; its maximum is reported, not held: a grid's depth is its
        // chord's, which grows as 1/cos along a grazing ray (S4: grids fail A2's maximum, D22).
        expect(agreement.freeformP99DepthErrorMm).toBeLessThanOrEqual(0.05);
      },
    );
  });

  describe.each(benchRungs)('A1 against the kernel mesh on %s', (name) => {
    it.each(views)(
      'should draw the mesh face in every interior pixel the mesh shows an analytic face, $name',
      async (view) => {
        const pack = await packAnalytic({ name, path: `${benchRoot}/${name}.table.bin.gz` });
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
        let interiorHits = 0;
        let mismatches = 0;
        let nearBoundary = 0;
        let deferred = 0;
        const samples: Array<{ x: number; y: number; mesh: number; drawn: number }> = [];
        for (let y = 1; y < size - 1; y++) {
          for (let x = 1; x < size - 1; x++) {
            const index = y * size + x;
            const id = meshIds[index]!;
            if (!neighbours.every(([dx, dy]) => meshIds[(y + dy) * size + x + dx] === id)) {
              continue;
            }
            if (id >= 0 && faces[id * 16]! > 7) {
              deferred += 1;
              continue;
            }
            interior += 1;
            interiorHits += id >= 0 ? 1 : 0;
            if (drawn.ids[index] !== id && isNearBoundary(pack.table, camera, drawn, x, y)) {
              nearBoundary += 1;
            } else if (drawn.ids[index] !== id) {
              mismatches += 1;
              samples.push({ x, y, mesh: id, drawn: drawn.ids[index]! });
            }
          }
        }
        evidence[`mesh/${name}/${view.name}`] = {
          interior,
          interiorHits,
          mismatches,
          nearBoundary,
          deferred,
          samples: samples.slice(0, 8),
          counts: pack.counts,
        };
        mesh.removeFromParent();
        geometry.dispose();
        meshMaterial.dispose();
        presenter.dispose();

        expect(rig.instrumented.errors).toEqual([]);
        expect(interiorHits).toBeGreaterThanOrEqual(minimumInteriorHits);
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
    // The grow freed the two buffers it dropped at once, before the next frame.
    const freedOnGrow = rig.instrumented.counts.destroyed - before.destroyed;
    const agreement = compare(
      'grown',
      await gpuPicture(rig, presenter, camera),
      cpuPicture(large.table, camera),
      large.table,
      camera,
    );
    const counts = countsSince(before, rig.instrumented.counts);
    const beforeDispose = rig.instrumented.counts.destroyed;
    presenter.dispose();
    const freedOnDispose = rig.instrumented.counts.destroyed - beforeDispose;
    evidence['grow'] = {
      counts,
      agreement,
      words: [small.words.length, large.words.length],
      freedOnGrow,
      freedOnDispose,
    };

    expect(large.wordCount).toBeGreaterThan(small.words.length);
    expect(agreement.interiorMismatches).toBe(0);
    expect(counts).toMatchObject({
      shaderModules: 0,
      renderPipelines: 0,
      computePipelines: 0,
    });
    expect(counts.buffers).toBe(2);
    expect(counts.bindGroups).toBeGreaterThan(0);
    expect(freedOnGrow).toBe(2);
    expect(freedOnDispose).toBe(2);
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
      expect(counts).toMatchObject({ bindGroups: 0, buffers: 0, writes: 2, bytes: 9 * 4 });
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

    // A table swap (equal structure) and topology changes (other tables, grown and shrunk; the first Bézier sets, whose
    // grids the warm-up drew none of, and back).
    for (const fixture of [
      corpusTables[0]!,
      benchTables[1]!,
      freeformBenchTables[2]!,
      freeformBenchTables[3]!,
      corpusTables[1]!,
      corpusTables[2]!,
      benchTables[0]!,
    ]) {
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

  it.each([views[0]!, views[2]!])(
    'should draw nothing in front of the near plane, as a mesh is clipped there, $name',
    async (view) => {
      const pack = await loadPack(benchTables[0]!);
      const presenter = createBrepTablePresenter(pack);
      showIds(rig, presenter);
      const camera = cameraFor(pack.table, view);
      // The near plane through the middle of the bounds: the near half of the box is cut away.
      const [x0, y0, z0, x1, y1, z1] = pack.table.header.bounds;
      const center = new Vector3((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
      const forward = new Vector3(0, 0, -1).transformDirection(camera.matrixWorld);
      (camera as PerspectiveCamera).near = center.clone().sub(camera.position).dot(forward);
      (camera as PerspectiveCamera).updateProjectionMatrix();
      const clipped = cpuPicture(pack.table, camera);
      const drawn = await gpuPicture(rig, presenter, camera);
      const agreement = compare(view.name, drawn, clipped, pack.table, camera);
      // Hits the GPU drew in front of the near plane, by their own points (a relative f32 margin of 1e-5).
      const near = nearOf(camera);
      let inFront = 0;
      for (let index = 0; index < size * size; index++) {
        const point = new Vector3().fromArray(drawn.points, index * 3).sub(camera.position);
        inFront += drawn.ids[index]! >= 0 && point.dot(forward) < near * (1 - 1e-5) ? 1 : 0;
      }
      // Pixels whose face the cut changes: what a presenter that drew hits in front of the near plane would get wrong.
      const unclipped = cpuPicture(pack.table, camera, 0);
      const cut = clipped.ids.reduce((sum, id, index) => sum + (id === unclipped.ids[index] ? 0 : 1), 0);
      evidence[`near/${view.name}`] = { ...agreement, cut, inFront };
      presenter.dispose();

      expect(rig.instrumented.errors).toEqual([]);
      expect(cut).toBeGreaterThanOrEqual(minimumInteriorHits);
      expect(inFront).toBe(0);
      expect(agreement.interiorHits).toBeGreaterThanOrEqual(minimumInteriorHits);
      expect(agreement.interiorMismatches).toBe(0);
      expect(agreement.maxDepthErrorMm).toBeLessThanOrEqual(0.05);
    },
  );

  /**
   * The two pixels the hardware bench (#3841, W20-3) lists as known A1 defects of its f32 trim test (PA-2, question 7):
   * a ray whose `v` on a plane face is within one f32 step of an arc/line joint, where the arc's f32 end misses the
   * line's end by 3e-7 to 4e-7, and the bench's trim test let the ray through that face. The rays are the bench's own
   * (`pixelRay` of `brep-gh-host.browser.test.ts`: its camera at 1,024 × 768), rounded to f32, and the presenter's
   * static hit function is run on them for every draw in a probe pass over the presenter's own library and blocks: the
   * nearest hit must be the reference's face on the same f32 ray (hollow-box: the face behind; spur-gearbox: none), and
   * the face the bench drew must be missed. The presenter counts each joint from one value (`tb_inside_loops`).
   */
  it.each([
    { fixture: 'hollow-box', view: 'v1', azimuth: 35, elevation: 28, pixel: [234, 265] as const, benchFace: 9 },
    { fixture: 'spur-gearbox', view: 'v2', azimuth: 215, elevation: -24, pixel: [392, 502] as const, benchFace: 3 },
  ])("should find the reference face on the bench's known joint ray of $fixture $view", async (row) => {
    const pack = await packAnalytic({ name: row.fixture, path: `${benchRoot}/${row.fixture}.table.bin.gz` });
    const view = {
      azimuth: row.azimuth,
      elevation: row.elevation,
      width: 1024,
      height: 768,
      bounds: [...pack.table.header.bounds],
    };
    const ray = benchPixelRay(view, row.pixel[0], row.pixel[1]);
    const toF32 = (vector: number[]): [number, number, number] => [
      Math.fround(vector[0]!),
      Math.fround(vector[1]!),
      Math.fround(vector[2]!),
    ];
    const origin = toF32(ray.eye);
    const direction = toF32(ray.direction);
    const reference = intersectRay(pack.table, origin, direction);
    const hits = await probeHits(rig, pack, origin, direction);
    const { host } = pack;
    let nearest = { t: Number.POSITIVE_INFINITY, face: -1 };
    let benchFaceHit = Number.NaN;
    for (let draw = 0; draw < pack.counts.draws; draw++) {
      const at = host[2]! + draw * brepHostDrawWords;
      const t = hits[draw * 4]!;
      if (host[at + 2] === row.benchFace) {
        benchFaceHit = t;
      }
      if (t >= 0 && t < nearest.t) {
        nearest = { t, face: host[at + 2]! };
      }
    }
    evidence[`joint/${row.fixture}/${row.view}`] = { reference: reference?.face ?? -1, nearest, benchFaceHit };

    expect(rig.instrumented.errors).toEqual([]);
    expect(nearest.face).toBe(reference?.face ?? -1);
    expect(benchFaceHit).toBe(-1);
  });

  it('should bind a 16 MiB word block, read its tail exactly, and upload a sub-range write as exactly its words in one write', async () => {
    // The hollow box's sections moved to the end of a 4 Mi-word (16 MiB) block, the gap left after the directory and
    // the directory's offsets moved with them: every face is read from beyond 16 MiB minus the table (tau #3857's row).
    const blockWords = 4 * 1024 * 1024;
    const stepWords = 300;
    const hollow = await loadPack(benchTables[0]!);
    const { table } = hollow;
    const block = table.surfaceBlock;
    const head = block[1]!;
    const gap = blockWords - block.length;
    const words = new Uint32Array(blockWords);
    words.set(block.subarray(0, head));
    words.set(block.subarray(head), head + gap);
    words[5]! += gap;
    words[6]! += gap;
    words[7]! += words[7] === 0 ? 0 : gap;
    for (let part = 0; part < block[2]!; part++) {
      for (let word = 1; word <= 7; word++) {
        words[16 + 16 * part + word]! += gap;
      }
    }
    const presenter = createBrepTablePresenter({ ...hollow, words, wordCount: blockWords });
    showIds(rig, presenter);
    const camera = cameraFor(table, views[0]!);
    const original = cpuPicture(table, camera);
    const bound = compare('16-mib', await gpuPicture(rig, presenter, camera), original, table, camera);

    // An edit at the tail: a plane face of the box moves 3 mm out along its frame's -z with its derived box, and one
    // write of `stepWords` words covering both lands it.
    const facesAt = block[16 + 1]!;
    const boxesAt = block[16 + 2]!;
    const surfacesAt = block[16 + 4]!;
    let plane = -1;
    for (let face = 0; face < block[16]! && plane < 0; face++) {
      if (block[facesAt + face * 16] === 0 && (block[facesAt + face * 16 + 3] ?? 0) > 0) {
        plane = face;
      }
    }
    const origin = surfacesAt + block[facesAt + plane * 16 + 1]!;
    const floats = new Float32Array(block.buffer, block.byteOffset, block.length);
    for (let axis = 0; axis < 3; axis++) {
      floats[origin + axis]! -= 3 * floats[origin + 9 + axis]!;
    }
    recomputeDerived(table, [[0, plane]]);
    const box = boxesAt + plane * 6;
    const start = Math.min(Math.min(origin, box), block.length - stepWords);
    expect(Math.max(origin + 3, box + 6) - start).toBeLessThanOrEqual(stepWords);
    const before = { ...rig.instrumented.counts };
    presenter.writeWords(gap + start, block.slice(start, start + stepWords));
    const fresh = readFaceTable(new Uint8Array(table.bytes));
    if (!fresh.ok) {
      throw new Error(fresh.issues[0].code);
    }
    const edited = compare(
      '16-mib-write',
      await gpuPicture(rig, presenter, camera),
      cpuPicture(fresh.value, camera),
      fresh.value,
      camera,
    );
    const counts = countsSince(before, rig.instrumented.counts);
    // Pixels the edit changes in the reference: the write is seen, not only counted.
    const changed = cpuPicture(fresh.value, camera).ids.reduce(
      (sum, id, index) => sum + (id === original.ids[index] ? 0 : 1),
      0,
    );
    evidence['16-mib'] = { bound, edited, changed, counts, blockBytes: blockWords * 4, stepWords };
    presenter.dispose();

    expect(rig.instrumented.errors).toEqual([]);
    expect(bound.interiorHits).toBeGreaterThanOrEqual(minimumInteriorHits);
    expect(bound.interiorMismatches).toBe(0);
    expect(edited.interiorMismatches).toBe(0);
    expect(changed).toBeGreaterThan(0);
    expect(counts).toMatchObject({
      shaderModules: 0,
      renderPipelines: 0,
      computePipelines: 0,
      buffers: 0,
      bindGroups: 0,
      writes: 1,
      bytes: stepWords * 4,
    });
  });
});
