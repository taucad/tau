/* oxlint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-explicit-any -- the WebGPU device and Three's TSL nodes are untyped here. */
/**
 * Acceptance rows of the BRep table presenter (BRep WGSL blueprint, work package W40) on the software WebGPU adapter,
 * through Three's node renderer in a scene pass with Tau's reversed depth:
 *
 * - A1 (interior agreement): every pixel more than one pixel from a boundary draws the face the CPU reference
 *   intersector (`intersectRay` of `@taucad/brep-table-core`, 64-bit) finds for the same eye ray. Line 0.
 * - A2 (depth): the hit's distance along the eye ray against the CPU reference at those pixels. Line 0.05 mm, at the
 *   maximum. On the evaluated grids of Bézier sets a pixel within one pixel of a depth jump in the reference (a face's own
 *   silhouette, where the id does not change) is left out, because no fixed grid bounds the depth of a ray along the
 *   surface: the grids' chord guarantees the line for rays more than 5.7° off it. The second line covers every drawn pixel
 *   of a Bézier set, silhouettes included: the drawn point is within 0.01 mm of the surface (PA-4 § 3).
 * - W45a: the trim index against the full walk it replaces, on every committed table and every view these rows draw: the
 *   same face and the same hit, bit for bit, at every pixel.
 * - W43: a step of a parameter's program against a fresh table at the same values, bit for bit, and against the kernel's
 *   own table there (A1, A2); the committed picture back after it.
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
  MeshBasicMaterial,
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
import type { Camera, Material, Vector4 } from 'three';
import { MeshBasicNodeMaterial, StorageBufferAttribute, WebGPURenderer } from 'three/webgpu';
import type { Node } from 'three/webgpu';
import {
  attribute,
  cameraProjectionMatrix,
  cameraWorldMatrix,
  float,
  int,
  positionWorld,
  screenCoordinate,
  storage,
  uint,
  vec2,
  vec3,
  vec4,
  wgsl,
  wgslFn,
} from 'three/tsl';
import { viewerRenderProfile } from '@taucad/types/constants/viewer-render-profile';
import { intersectRay, readFaceTable, readParametricArtifact, recomputeDerived } from '@taucad/brep-table-core';
import type { FaceTable, TracedArtifact } from '@taucad/brep-table-core';
import { planPreview } from '@taucad/scalar-core';
import { GroundOcclusionLight, registerGroundOcclusion } from '#graphics/three/ground/ground-occlusion.js';
import { brepGridChordCeiling } from '#graphics/three/materials/brep-table-grids.js';
import { loadBrepTable, packBrepTable } from '#graphics/three/materials/brep-table-pack.js';
import type { BrepTableLoad, BrepTablePack } from '#graphics/three/materials/brep-table-pack.js';
import { checkArrivedBrepTable } from '#graphics/three/materials/brep-table-check.js';
import { startBrepTableLoad } from '#graphics/three/materials/brep-table-loader.js';
import type { BrepTableUpload, BrepTableUploadBackend } from '#graphics/three/materials/brep-table-upload.js';
import { brepTableWorkerClient } from '#graphics/three/materials/brep-table-worker-client.js';
import type { BrepTableWorkerClient } from '#graphics/three/materials/brep-table-worker-client.js';
import { gltfEdgeLineWidth } from '#graphics/three/materials/gltf-edges.js';
import { applyGltfSurfaceDepthBias } from '#graphics/three/materials/gltf-surface-depth-bias.js';
import { createBrepTablePresenter } from '#graphics/three/materials/brep-table-presenter.node.js';
import { createBrepTablePreview } from '#graphics/three/materials/brep-table-preview.js';
import type { BrepTablePreview } from '#graphics/three/materials/brep-table-preview.js';
import type { BrepTablePresenter } from '#graphics/three/materials/brep-table-presenter.node.js';
import { getModelOwnMaterials } from '#graphics/three/materials/model-own-materials.js';
import { namedUniformArray } from '#graphics/three/materials/named-uniform-array.js';
import { createSectionClip } from '#graphics/three/materials/section-clip.js';
import { setModelPickId } from '#graphics/three/materials/model-pick.material.js';
import {
  brepHostDrawWords,
  brepHostGridWords,
  brepHostTransformWords,
  brepTableGridVertexEntry,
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

/** The pixels a reference is computed for and judged on: columns `[x0, x1)`, rows `[y0, y1)`. */
type Window = Readonly<{
  x: readonly [number, number];
  y: readonly [number, number];
}>;
const wholeWindow: Window = { x: [0, size], y: [0, size] };
const middleWindow = (width: number): Window => {
  const range = [(size - width) / 2, (size + width) / 2] as const;
  return { x: range, y: range };
};

/**
 * The fewest interior pixels showing a face a view must judge: 4 % of the target (655 pixels). Framed to the projected
 * bounds, every fixture's views show more, the thin `ibeam` and `six-axis-arm` least (the counts are in the evidence).
 */
const minimumInteriorHits = Math.round(size * size * 0.04);
const fixtureRoot = '../core/brep-table/src/fixtures';

/** A committed table, optionally edited after reading (a derived fixture). */
type Fixture = Readonly<{
  name: string;
  path: string;
  edit?: (table: FaceTable) => void;
}>;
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
 * The freeform rungs judged against the CPU reference (A1, and A2 at the maximum). `gridfinity-box`'s and `bottle`'s
 * Bézier sets are fillet and thread ribbons a pixel or two wide in these views, so they show no interior pixel here;
 * {@link closeViews} frames them. `wavy-vase` and `helical-gear` are mostly Bézier sets.
 */
const freeformBenchTables: ReadonlyArray<Fixture & Readonly<{ interiorBezier: boolean }>> = [
  { name: 'gridfinity-box', interiorBezier: false },
  { name: 'bottle', interiorBezier: false },
  { name: 'wavy-vase', interiorBezier: true },
  { name: 'helical-gear', interiorBezier: true },
].map((row) => ({ ...row, path: `${benchRoot}/${row.name}.table.bin.gz` }));

/**
 * Views close to one Bézier-set face, each from straight ahead and from 63° off its normal: the target spans 6 % of the
 * table's diagonal, so ribbons fill it and a chord error is many times a pixel. `heat-exchanger` is 822 mm across. Only
 * a window of a view is judged: the reference's root search is complete, and takes milliseconds a ray on a face of many
 * patches.
 */
const closeViews: ReadonlyArray<Fixture & Readonly<{ faces: readonly number[]; window: Window }>> = [
  { name: 'gridfinity-box', faces: [0] },
  { name: 'bottle', faces: [0, 1] },
  // The foot of the view, where the eye rays graze the vase and a chord of 1e-4 of its size is over A2's line.
  {
    name: 'wavy-vase',
    faces: [0, 16],
    window: { x: [60, 90], y: [98, 128] } as const,
  },
  { name: 'helical-gear', faces: [0, 96] },
  { name: 'heat-exchanger', faces: [0, 3] },
].map((row) => ({
  window: middleWindow(40),
  ...row,
  path: `${benchRoot}/${row.name}.table.bin.gz`,
}));

/**
 * The most pixels that may see through a joint in one view (`cracks` of {@link Agreement}). The count is reported, and
 * bounded so that it cannot grow unseen: a joint is drawn by two faces, each to its own trim or chord, and nothing welds
 * them yet. The analytic tables show up to 2, and the freeform ones up to 11, along their grids' chords.
 */
const maximumCracks = 12;

/** Every committed table the presenter draws. */
const everyTable: readonly Fixture[] = [
  ...benchTables,
  ...['booleans-control', 'booleans-two-trees', 'cube', 'ids-incomplete', 'posed-instance', 'untrimmed-sphere'].map(
    (name) => ({ name, path: `${fixtureRoot}/corpus/positive/${name}.tft1.gz` }),
  ),
  ...[
    ...benchRungs,
    't-slot-rail',
    'six-axis-arm',
    'heat-exchanger',
    'spur-gearbox',
    'v8-engine',
    'step-planetary-gearbox',
  ].map((name) => ({ name: `bench ${name}`, path: `${benchRoot}/${name}.table.bin.gz` })),
];

/**
 * The example models whose every parameter the program lane drags, as traced artifacts, each with the kernel's own
 * tables at other values of every parameter (W43; the three of @taucad/brep-lift-core's lift fixtures).
 */
const exampleModels = ['hollow-box', 'ibeam', 'drinking-glass'] as const;
const exampleRoot = 'src/graphics/three/materials/brep-table-fixtures/';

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
    accessors: Array<{
      bufferView: number;
      byteOffset?: number;
      componentType: number;
      count: number;
      type: string;
    }>;
    bufferViews: Array<{ byteOffset?: number; byteLength: number }>;
    meshes: Array<{
      primitives: Array<{
        attributes: Record<string, number>;
        indices?: number;
        mode?: number;
        extras?: {
          faceGroups?: Array<{ faceId: number; start: number; count: number }>;
        };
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

/**
 * What a frame writes for the section: Three writes a uniform array of an object each time it draws it, changed or not, so
 * both half-spaces of its eight pieces go to each of a table's four draws.
 */
const sectionBytes = 4 * 2 * 8 * 16;

/** What the wrapped device counted, as running totals. */
type DeviceCounts = {
  shaderModules: number;
  renderPipelines: number;
  computePipelines: number;
  bindGroups: number;
  buffers: number;
  textures: number;
  /** Writes of what a table is in: every buffer but the uniform ones. */
  writes: number;
  bytes: number;
  /** Bytes written to uniform buffers. */
  uniformBytes: number;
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
    uniformBytes: 0,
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
    const bytes = (sizeArgument ?? length - dataOffset) * element;
    // oxlint-disable-next-line no-bitwise -- GPUBufferUsage.UNIFORM (0x40) of a bit field.
    if ((parameters[0].usage & 0x40) !== 0) {
      counts.uniformBytes += bytes;
      return;
    }
    counts.writes += 1;
    counts.bytes += bytes;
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
const cameraFor = (
  table: Readonly<{ header: Readonly<{ bounds: Readonly<FaceTable['header']['bounds']> }> }>,
  view: View,
): Camera => {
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

/** A Bézier-set face: its part, its ordinal there, and its record's offset in that part's `surfaces`. */
type BezierSet = Readonly<{ table: FaceTable; part: number; face: number; record: number }>;

/** A Bézier-set patch's surface point in part space at local `(s, r)`, in f64 from the record's poles. */
// oxlint-disable-next-line max-params -- A record, its patch and the local parameters.
const patchPoint = ({ table, part, record }: BezierSet, patch: number, s: number, r: number): Vector3 => {
  const [surfaces, floats] = [table.words(part, 'surfaces'), table.floats(part, 'surfaces')];
  const [degreeU, degreeV] = [surfaces[record + 12]!, surfaces[record + 13]!];
  const basis = (degree: number, t: number): number[] => {
    let choose = 1;
    return Array.from({ length: degree + 1 }, (_, index) => {
      const value = choose * t ** index * (1 - t) ** (degree - index);
      choose = (choose * (degree - index)) / (index + 1);
      return value;
    });
  };
  const poles = record + 20 + patch * (4 + 4 * (degreeU + 1) * (degreeV + 1));
  const sum = [0, 0, 0, 0];
  const across = basis(degreeU, s);
  for (const [j, along] of basis(degreeV, r).entries()) {
    for (const [i, weight] of across.entries()) {
      for (let axis = 0; axis < 4; axis++) {
        sum[axis]! += along * weight * floats[poles + (j * (degreeU + 1) + i) * 4 + axis]!;
      }
    }
  }
  return new Vector3(sum[0]! / sum[3]!, sum[1]! / sum[3]!, sum[2]! / sum[3]!);
};

/** The unoriented unit normal of a patch inside its parameter square, by central differences in f64. */
// oxlint-disable-next-line max-params -- A record, its patch and the local parameters.
const patchNormal = (set: BezierSet, patch: number, s: number, r: number): Vector3 => {
  const step = 1e-6;
  const along = (ds: number, dr: number): Vector3 =>
    patchPoint(set, patch, s + ds, r + dr).sub(patchPoint(set, patch, s - ds, r - dr));
  return along(step, 0).normalize().cross(along(0, step).normalize()).normalize();
};

/** A table's Bézier-set faces, part by part in face order: the order of their draws when each part is drawn once. */
const bezierSets = (table: FaceTable): BezierSet[] =>
  table.header.parts.flatMap((_, part) => {
    const faces = table.words(part, 'faces');
    return Array.from({ length: faces.length / 16 }, (_unused, face) => face).flatMap((face) =>
      faces[face * 16] === 7 ? [{ table, part, face, record: faces[face * 16 + 1]! }] : [],
    );
  });

/** A perspective camera on the middle of a Bézier-set face's first patch, `tilt` radians off its outward normal. */
const closeCamera = (table: FaceTable, nth: number, tilt: number): PerspectiveCamera => {
  // The bench's tables place each part where it is modelled: part space is world space.
  const set = bezierSets(table)[nth]!;
  const [x0, y0, z0, x1, y1, z1] = table.header.bounds;
  const diagonal = Math.hypot(x1 - x0, y1 - y0, z1 - z0);
  const point = patchPoint(set, 0, 0.5, 0.5);
  const normal = patchNormal(set, 0, 0.5, 0.5);
  if (normal.dot(point.clone().sub(new Vector3((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2))) < 0) {
    normal.negate();
  }
  const side = new Vector3(0, 0, 1).cross(normal);
  if (side.length() < 0.1) {
    side.set(1, 0, 0);
  }
  const toward = normal.multiplyScalar(Math.cos(tilt)).addScaledVector(side.normalize(), Math.sin(tilt)).normalize();
  const camera = new PerspectiveCamera(30, 1, diagonal * 0.01, diagonal * 10);
  camera.up.set(0.01, 0.02, 1).normalize();
  camera.position.copy(point).addScaledVector(toward, (0.03 * diagonal) / Math.tan(Math.PI / 12));
  camera.lookAt(point);
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();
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

// oxlint-disable-next-line max-params -- A table, the eye, its near plane and the pixels.
const cpuPicture = (table: FaceTable, camera: Camera, near = nearOf(camera), window: Window = wholeWindow): Picture => {
  const ids = new Int32Array(size * size).fill(-1);
  const points = new Float64Array(size * size * 3);
  const bases = faceBases(table);
  for (let y = window.y[0]; y < window.y[1]; y++) {
    for (let x = window.x[0]; x < window.x[1]; x++) {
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
  /** Disagreeing pixels at a boundary the neighbourhood cannot see (`isNearBoundary`): none. */
  nearBoundary: ReadonlyArray<readonly [x: number, y: number]>;
  boundaryMismatches: number;
  /**
   * Distance from the GPU's hit to the reference's hit on the GPU's own ray (recovered from the eye and the GPU's
   * point), so it measures the intersector, not the f32 interpolation of the ray across the proxy box. Analytic faces
   * only; a Bézier set's is in the `freeform` fields.
   */
  maxDepthErrorMm: number;
  /** The same distance between hits on the pixel-centre ray and the GPU's ray: what a ray's own f32 error adds. */
  maxPixelRayErrorMm: number;
  /** A2's pixels on Bézier-set faces (kind 7, drawn by the evaluated grids): interior, agreeing, and off a depth jump. */
  freeformInteriorHits: number;
  /** The depth error over those pixels: the largest (what A2 holds), the 99th percentile, and the count over 0.05 mm. */
  freeformMaxDepthErrorMm: number;
  freeformP99DepthErrorMm: number;
  freeformDepthOverLine: number;
  /** The interior pixels A2 leaves out beside a depth jump (`isAtDepthJump`), and the largest depth error among them. */
  silhouettePixels: number;
  silhouetteMaxDepthErrorMm: number;
  /**
   * Pixels that see through the surface: the reference shows a face at the pixel and at all eight neighbours, and the
   * presenter shows the background, or a face none of them shows more than 1 mm behind the reference.
   */
  cracks: number;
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
 * Whether a pixel the GPU and the reference disagree on is at a boundary the one-pixel neighbourhood cannot see, so it is
 * outside A1's pixels (more than one pixel from a boundary): the reference shows more than one face on the rays a quarter
 * pixel off the centre in eight directions, or the GPU's face on its own ray, or a face this program set does not draw
 * (kinds 8 and 9). `bottle`'s thread run-out is such a sliver: four faces meet inside one pixel of its first view, and
 * the presenter shows the fourth, 0.8 mm behind the others, through the joint. A wrong intersector or trim test
 * disagrees over whole regions, where every ray shows one face.
 */
// oxlint-disable-next-line max-params -- The pixel, the GPU's answer and the scene it was drawn from.
const isNearBoundary = (table: FaceTable, camera: Camera, gpu: Picture, x: number, y: number): boolean => {
  const index = y * size + x;
  const drawn = gpu.ids[index]!;
  const bases = faceBases(table);
  const idOf = (hit: ReturnType<typeof intersectRay>): number =>
    hit ? hit.instance * 65_536 + bases[hit.part]! + hit.face : -1;
  if (drawn >= 0 && idOf(referenceOnGpuRay(table, camera, new Vector3().fromArray(gpu.points, index * 3))) === drawn) {
    return true;
  }
  const around = neighbours.map(([dx, dy]) => {
    const ray = pixelRay(camera, x + dx / 4, y + dy / 4);
    const origin = nearStart(camera, ray.origin, ray.direction, nearOf(camera));
    return intersectRay(table, origin.toArray(), ray.direction.toArray());
  });
  return (
    new Set(around.map((hit) => idOf(hit))).size > 1 ||
    around.some((hit) => hit !== undefined && table.words(hit.part, 'faces')[hit.face * 16]! > 7)
  );
};

/** Whether the presenter shows what is behind the surface at a pixel with eight neighbours ({@link Agreement}'s `cracks`). */
// oxlint-disable-next-line max-params -- Two pictures, their camera and the pixel.
const isCrack = (gpu: Picture, cpu: Picture, camera: Camera, x: number, y: number): boolean => {
  const index = y * size + x;
  const around = neighbours.map(([dx, dy]) => cpu.ids[(y + dy) * size + x + dx]!);
  const drawn = gpu.ids[index]!;
  if (around.some((id) => id < 0) || around.includes(drawn)) {
    return false;
  }
  const depth = (picture: Picture): number =>
    new Vector3()
      .fromArray(picture.points, index * 3)
      .sub(camera.position)
      .dot(new Vector3(0, 0, -1).transformDirection(camera.matrixWorld));
  return drawn < 0 || depth(gpu) > depth(cpu) + 1;
};

/**
 * Whether the reference's depth jumps within one pixel of an interior pixel: the face's own silhouette, where one part of
 * the face hides another. Across a pixel a surface is flat to first order, so the depths either side of the pixel lie on a
 * line through its own; at a jump they miss it. The line is ten pixel widths: the step of a surface 5.7° off the ray.
 */
// oxlint-disable-next-line max-params -- The reference, its camera and the pixel.
const isAtDepthJump = (cpu: Picture, camera: Camera, x: number, y: number): boolean => {
  const forward = new Vector3(0, 0, -1).transformDirection(camera.matrixWorld);
  const depthAt = (dx: number, dy: number): number =>
    new Vector3()
      .fromArray(cpu.points, ((y + dy) * size + x + dx) * 3)
      .sub(camera.position)
      .dot(forward);
  const depth = depthAt(0, 0);
  const isPerspective = !('isOrthographicCamera' in camera);
  const pixel = ((2 / size) * (isPerspective ? depth : 1)) / camera.projectionMatrix.elements[5];
  return neighbours.some(([dx, dy]) => Math.abs(depthAt(dx, dy) + depthAt(-dx, -dy) - 2 * depth) > 10 * pixel);
};

// oxlint-disable-next-line max-params -- Two pictures, the ray they share and the pixels to judge.
const compare = (
  view: string,
  gpu: Picture,
  cpu: Picture,
  table: FaceTable,
  camera: Camera,
  window: Window = wholeWindow,
): Agreement => {
  const nearBoundary: Array<readonly [number, number]> = [];
  let hitPixels = 0;
  let interior = 0;
  let interiorHits = 0;
  let interiorMismatches = 0;
  let boundaryMismatches = 0;
  let maxDepthErrorMm = 0;
  let maxPixelRayErrorMm = 0;
  let cracks = 0;
  const freeformErrors: number[] = [];
  const silhouetteErrors: number[] = [];
  for (let y = window.y[0]; y < window.y[1]; y++) {
    for (let x = window.x[0]; x < window.x[1]; x++) {
      const index = y * size + x;
      const id = cpu.ids[index]!;
      if (gpu.ids[index]! >= 0) {
        hitPixels += 1;
      }
      const isEdge = x === window.x[0] || y === window.y[0] || x === window.x[1] - 1 || y === window.y[1] - 1;
      const isInterior = !isEdge && neighbours.every(([dx, dy]) => cpu.ids[(y + dy) * size + x + dx] === id);
      const agrees = gpu.ids[index] === id;
      cracks += !isEdge && isCrack(gpu, cpu, camera, x, y) ? 1 : 0;
      if (!isInterior) {
        boundaryMismatches += agrees ? 0 : 1;
        continue;
      }
      interior += 1;
      interiorHits += id >= 0 ? 1 : 0;
      const point = new Vector3().fromArray(gpu.points, index * 3);
      if (!agrees) {
        if (isNearBoundary(table, camera, gpu, x, y)) {
          nearBoundary.push([x, y]);
        } else {
          interiorMismatches += 1;
        }
      } else if (id >= 0) {
        const reference = new Vector3().fromArray(cpu.points, index * 3);
        maxPixelRayErrorMm = Math.max(maxPixelRayErrorMm, point.distanceTo(reference));
        const hit = referenceOnGpuRay(table, camera, point);
        const error = hit ? point.distanceTo(new Vector3(...hit.point)) : Number.POSITIVE_INFINITY;
        if (hit && table.words(hit.part, 'faces')[hit.face * 16] === 7) {
          (isAtDepthJump(cpu, camera, x, y) ? silhouetteErrors : freeformErrors).push(error);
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
    silhouettePixels: silhouetteErrors.length,
    silhouetteMaxDepthErrorMm: Math.max(0, ...silhouetteErrors),
    cracks,
  };
};

/** A2's second line: the farthest a drawn point of a Bézier set may be from its surface, in millimetres. */
const maximumSurfaceDistance = 0.01;

/**
 * The search for a point's distance to one Bézier set, in part space. A distance over the line is the smallest found over
 * every patch.
 */
const surfaceDistanceOf = ({ table, part, record }: BezierSet): ((point: Vector3) => number) => {
  const [surfaces, floats] = [table.words(part, 'surfaces'), table.floats(part, 'surfaces')];
  const [degreeU, degreeV, patches] = [surfaces[record + 12]!, surfaces[record + 13]!, surfaces[record + 15]!];
  const patchWords = 4 + 4 * (degreeU + 1) * (degreeV + 1);
  /** The Bernstein values and derivatives of a degree at `t`. */
  const bernstein = (degree: number, t: number): readonly [Float64Array, Float64Array] => {
    const values = new Float64Array(degree + 1);
    const slopes = new Float64Array(degree + 1);
    values[0] = 1;
    for (let level = 1; level <= degree; level++) {
      if (level === degree) {
        for (let index = 0; index <= degree; index++) {
          slopes[index] = degree * ((values[index - 1] ?? 0) - (index < degree ? values[index]! : 0));
        }
      }
      for (let index = level; index >= 0; index--) {
        values[index] = (values[index - 1] ?? 0) * t + (index < level ? values[index]! * (1 - t) : 0);
      }
    }
    return [values, slopes];
  };
  /** The point and the two derivatives of a patch. */
  const frame = (patch: number, s: number, r: number): readonly [Vector3, Vector3, Vector3] => {
    const [across, acrossSlopes] = bernstein(degreeU, s);
    const [along, alongSlopes] = bernstein(degreeV, r);
    const [h, hu, hv] = [new Float64Array(4), new Float64Array(4), new Float64Array(4)];
    let at = record + 20 + patch * patchWords;
    for (let j = 0; j <= degreeV; j++) {
      for (let i = 0; i <= degreeU; i++) {
        for (let axis = 0; axis < 4; axis++, at++) {
          const pole = floats[at]!;
          h[axis]! += across[i]! * along[j]! * pole;
          hu[axis]! += acrossSlopes[i]! * along[j]! * pole;
          hv[axis]! += across[i]! * alongSlopes[j]! * pole;
        }
      }
    }
    const weight = h[3]!;
    const point = new Vector3(h[0], h[1], h[2]).divideScalar(weight);
    const slope = (d: Float64Array): Vector3 =>
      new Vector3(d[0], d[1], d[2]).addScaledVector(point, -d[3]!).divideScalar(weight);
    return [point, slope(hu), slope(hv)];
  };
  // Starting points: the middles of eight by eight cells a patch, off its sides, where a derivative can vanish.
  const side = 8;
  const seeds = Array.from({ length: patches }, (_unused, patch) =>
    Array.from({ length: side ** 2 }, (_, index) => {
      const [s, r] = [((index % side) + 0.5) / side, (Math.floor(index / side) + 0.5) / side];
      return { s, r, at: frame(patch, s, r)[0] };
    }),
  );
  /**
   * Damped Gauss-Newton (Levenberg-Marquardt) in the parameter square: a step that does not come nearer is shortened. Any
   * point of the surface bounds the distance from above, wherever the search stops.
   */
  const descend = (point: Vector3, patch: number, start: Readonly<{ s: number; r: number }>): number => {
    let { s, r } = start;
    let [at, alongU, alongV] = frame(patch, s, r);
    let best = at.distanceTo(point);
    let damping = 1e-6;
    for (let step = 0; step < 40 && damping < 1e6; step++) {
      const away = point.clone().sub(at);
      const [towardU, towardV] = [away.dot(alongU), away.dot(alongV)];
      // On a side of the square with the surface nearer beyond it, the search goes along the side.
      const isHeldS = (s === 0 && towardU < 0) || (s === 1 && towardU > 0);
      const isHeldR = (r === 0 && towardV < 0) || (r === 1 && towardV > 0);
      const cross = isHeldS || isHeldR ? 0 : alongU.dot(alongV);
      const [a, c] = [alongU.lengthSq() * (1 + damping) + 1e-300, alongV.lengthSq() * (1 + damping) + 1e-300];
      const determinant = a * c - cross * cross;
      const nextS = isHeldS ? s : Math.min(1, Math.max(0, s + (c * towardU - cross * towardV) / determinant));
      const nextR = isHeldR ? r : Math.min(1, Math.max(0, r + (a * towardV - cross * towardU) / determinant));
      const next = frame(patch, nextS, nextR);
      const distance = next[0].distanceTo(point);
      if (distance >= best) {
        damping *= 10;
        continue;
      }
      const isSettled = best - distance < 1e-9;
      [s, r, best, damping] = [nextS, nextR, distance, damping / 10];
      [at, alongU, alongV] = next;
      if (isSettled) {
        break;
      }
    }
    return best;
  };
  return (point) => {
    // The patches by their nearest starting point, until one comes within the grids' chord.
    const starts = seeds
      .map((patchSeeds, patch) => {
        let start = patchSeeds[0]!;
        let square = Number.POSITIVE_INFINITY;
        for (const seed of patchSeeds) {
          const next = seed.at.distanceToSquared(point);
          if (next < square) {
            [start, square] = [seed, next];
          }
        }
        return { patch, start, square };
      })
      .sort((first, second) => first.square - second.square);
    let best = Number.POSITIVE_INFINITY;
    for (const { patch, start } of starts) {
      best = Math.min(best, descend(point, patch, start));
      if (best <= brepGridChordCeiling) {
        break;
      }
    }
    return best;
  };
};

/** A2's second line over a picture: every drawn pixel of a Bézier set, and the largest distance of its point to the surface. */
type SurfaceDistance = Readonly<{ pixels: number; maxDistanceMm: number; at: readonly number[] }>;

/** Measures {@link SurfaceDistance} on a table whose one instance a part is placed at the origin, at a scale. */
const surfaceDistance = (table: FaceTable, gpu: Picture, scale = 1): SurfaceDistance => {
  const bases = faceBases(table);
  const searches = new Map<number, (point: Vector3) => number>();
  for (const set of bezierSets(table)) {
    searches.set(bases[set.part]! + set.face, surfaceDistanceOf(set));
  }
  let pixels = 0;
  let maxDistanceMm = 0;
  let at: readonly number[] = [];
  for (const [index, id] of gpu.ids.entries()) {
    const search = id < 0 ? undefined : searches.get(id % 65_536);
    if (search !== undefined) {
      pixels += 1;
      const point = new Vector3().fromArray(gpu.points, index * 3).divideScalar(scale);
      const distance = scale * search(point);
      if (distance > maxDistanceMm) {
        maxDistanceMm = distance;
        at = [index % size, Math.floor(index / size), id, ...point.toArray()];
      }
    }
  }
  return { pixels, maxDistanceMm, at };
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

/** The CPU picture's id of a draw record: its instance and its face's place among all parts' faces. */
const idOfDraw = ({ host, table }: BrepTablePack): ((draw: number) => number) => {
  const bases = faceBases(table);
  return (draw) => {
    const at = host[2]! + draw * brepHostDrawWords;
    return host[at]! * 65_536 + bases[host[at + 1]!]! + host[at + 2]!;
  };
};

/** Draws the id material and reads it back: `(draw + 1, world hit)` where a face is hit. */
const gpuPicture = async (rig: Rig, presenter: BrepTablePresenter, camera: Camera): Promise<Picture> => {
  rig.renderer.setRenderTarget(rig.target);
  rig.renderer.render(rig.scene, camera);
  rig.renderer.setRenderTarget(null);
  const pixels = (await rig.renderer.readRenderTargetPixelsAsync(rig.target, 0, 0, size, size)) as Float32Array;
  const idOf = idOfDraw(presenter.pack());
  const ids = new Int32Array(size * size).fill(-1);
  const points = new Float64Array(size * size * 3);
  for (let index = 0; index < size * size; index++) {
    if (pixels[index * 4]! > 0.5) {
      ids[index] = idOf(Math.round(pixels[index * 4]!) - 1);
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
 * Draws one full-target pass whose output reads a pack's blocks through the presenter's static library, bound by the
 * same names, and reads it back. Row 0 of the read-back is pixel row 0 (screen coordinates).
 */
const probePass = async (
  rig: Rig,
  pack: BrepTablePack,
  outputOf: (library: ReturnType<typeof wgsl>, pixel: any) => Node<'vec4'>,
): Promise<Float32Array> => {
  const words = new StorageBufferAttribute(new Uint32Array(pack.words), 1);
  const host = new StorageBufferAttribute(new Uint32Array(pack.host), 1);
  const section = createSectionClip('webgpu');
  const library = wgsl(brepTableLibrary, [
    storage(words, 'uint', words.count).toReadOnly().setName('tau_brep_words'),
    storage(host, 'uint', host.count).toReadOnly().setName('tau_brep_host'),
    namedUniformArray(section.first as Vector4[], 'tauSectionFirst'),
    namedUniformArray(section.second as Vector4[], 'tauSectionSecond'),
  ]);
  const material = new MeshBasicNodeMaterial({ toneMapped: false, fog: false });
  material.lights = false;
  material.outputNode = outputOf(library, screenCoordinate.xy.floor());
  const quad = new Mesh(new PlaneGeometry(2, 2), material);
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 1;
  camera.updateMatrixWorld(true);
  const scene = new Scene();
  scene.add(quad);
  rig.renderer.setRenderTarget(rig.target);
  rig.renderer.render(scene, camera);
  rig.renderer.setRenderTarget(null);
  const pixels = (await rig.renderer.readRenderTargetPixelsAsync(rig.target, 0, 0, size, size)) as Float32Array;
  quad.geometry.dispose();
  material.dispose();
  return pixels;
};

/**
 * Runs the presenter's static hit function (`tau_brep_hit`, the fragment entry) on one table-space ray for every draw
 * of a pack: a probe pass whose pixel `i` is draw `i`. Returns `(t, normal)` four floats a draw; `t` is -1 for a miss.
 */
// oxlint-disable-next-line max-params -- The rig, the table and the ray.
const probeHits = async (
  rig: Rig,
  pack: BrepTablePack,
  origin: readonly number[],
  direction: readonly number[],
): Promise<Float32Array> => {
  expect(pack.counts.draws).toBeLessThanOrEqual(size * size);
  return probePass(
    rig,
    pack,
    (library, pixel) =>
      wgslFn(brepTableHitEntry, [library])({
        draw: pixel.x.add(pixel.y.mul(size)).toUint(),
        ro: vec3(...(origin as [number, number, number])),
        rd: vec3(...(direction as [number, number, number])),
        near: float(0),
        wo: vec3(0),
        wd: vec3(0),
        cut: vec2(0),
      }) as unknown as Node<'vec4'>,
  );
};

/**
 * Draws the presenter's visible meshes as the pick and emphasis passes do: in a scene of their own, through new meshes
 * that share only the geometry and take the mesh's own variant of the pass's material. Mesh `i` has pick id `i + 1`.
 */
// oxlint-disable-next-line max-params -- The rig, what is drawn, from where and with what.
const proxyPixels = async (
  rig: Rig,
  presenter: BrepTablePresenter,
  camera: Camera,
  materialOf: (mesh: Mesh) => Material,
): Promise<Float32Array> => {
  const scene = new Scene();
  for (const [index, mesh] of [presenter.mesh, ...presenter.freeformMeshes].entries()) {
    if (mesh.visible) {
      const proxy = new Mesh(mesh.geometry, materialOf(mesh));
      // A run of ids a mesh, as the picker gives them: one a draw.
      setModelPickId(proxy, index * presenter.pack().counts.draws + 1);
      scene.add(proxy);
    }
  }
  rig.renderer.setRenderTarget(rig.target);
  rig.renderer.render(scene, camera);
  rig.renderer.setRenderTarget(null);
  return (await rig.renderer.readRenderTargetPixelsAsync(rig.target, 0, 0, size, size)) as Float32Array;
};

/**
 * The hardware bench's pixel ray in f64 (`cameraOf` and `pixelRay` of `src/bench/brep-gh/brep-gh-host.browser.test.ts`,
 * restated so these rows do not load the bench): a 30° vertical field of view around the bounds' sphere, the eye at
 * azimuth and elevation, `z` up.
 */
const benchPixelRay = (
  view: Readonly<{
    azimuth: number;
    elevation: number;
    width: number;
    height: number;
    bounds: readonly number[];
  }>,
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

/**
 * A3 and I2 from cold: a device of its own for each row, so no earlier row's pipelines hide a compile. The first table
 * holds faces of one program only, and every pass that draws a table warms up on it: the scene, the pick and the
 * emphasis overlay.
 */
describe('the pixels A2 leaves out', () => {
  it.each([true, false])(
    'should be those beside a depth jump, not those of a slope (perspective: %s)',
    (isPerspective) => {
      const camera = isPerspective
        ? new PerspectiveCamera(40, 1, 1, 1000)
        : new OrthographicCamera(-36, 36, 36, -36, 1, 1000);
      camera.position.set(0, 0, 100);
      camera.updateMatrixWorld(true);
      /** The points a picture shows where the surface is `depthOf(x)` in front of the eye, in millimetres. */
      const pictureOf = (depthOf: (x: number) => number): Picture => {
        const points = new Float64Array(size * size * 3);
        for (let index = 0; index < size * size; index++) {
          const { origin, direction } = pixelRay(camera, index % size, Math.floor(index / size));
          points.set(origin.addScaledVector(direction, depthOf(index % size) / -direction.z).toArray(), index * 3);
        }
        return { ids: new Int32Array(size * size), points };
      };
      const left = (cpu: Picture): number[] =>
        Array.from({ length: size - 2 }, (_, index) => index + 1).filter((x) => isAtDepthJump(cpu, camera, x, 64));

      // A pixel is about 0.57 mm: a plane 8 degrees off the rays steps by 4 mm a pixel.
      expect(left(pictureOf((x) => 100 + (x - 64) * 0.5))).toEqual([]);
      expect(left(pictureOf((x) => 100 + (x > 60 && x < 70 ? (x - 65) * 4 : 0)))).toEqual([60, 61, 69, 70]);
      expect(left(pictureOf((x) => (x < 64 ? 100 : 110)))).toEqual([63, 64]);
    },
  );
});

describe('BRep table presenter from cold (A3, I2)', () => {
  it.each(['analytic faces', 'Bézier sets'])(
    'should compile every pass on a first table of only %s, and nothing for the tables after it',
    async (first) => {
      const rig = await createRig();
      const hollow = await loadPack(benchTables[0]!);
      const vase = await loadPack(freeformBenchTables[2]!);
      const presenter = createBrepTablePresenter(
        first === 'analytic faces' ? hollow : { ...vase, counts: { ...vase.counts, analyticDraws: 0 } },
      );
      const wash = new MeshBasicMaterial({ color: 0xff_80_00 });
      const passes = async (table: FaceTable): Promise<{ scene: number; pick: Set<number>; overlay: number }> => {
        const camera = cameraFor(table, views[0]!);
        rig.scene.clear();
        rig.scene.add(presenter.mesh);
        rig.renderer.setRenderTarget(rig.target);
        rig.renderer.render(rig.scene, camera);
        rig.renderer.setRenderTarget(null);
        const read = await rig.renderer.readRenderTargetPixelsAsync(rig.target, 0, 0, size, size);
        const scene = read as Float32Array;
        const pick = await proxyPixels(rig, presenter, camera, (mesh) => getModelOwnMaterials(mesh)!.pick());
        const overlay = await proxyPixels(rig, presenter, camera, (mesh) => getModelOwnMaterials(mesh)!.basic(wash));
        const covered = (pixels: Float32Array): number =>
          pixels.reduce((sum, value, index) => sum + (index % 4 === 3 && value > 0 ? 1 : 0), 0);
        return {
          scene: covered(scene),
          pick: new Set(pick.filter((value, index) => index % 4 === 0 && value > 0.5)),
          overlay: covered(overlay),
        };
      };
      await passes(presenter.pack().table);
      const warm = { ...rig.instrumented.counts };
      const steps: Array<Record<string, unknown>> = [];
      for (const fixture of [
        freeformBenchTables[2]!,
        freeformBenchTables[3]!,
        freeformBenchTables[1]!,
        benchTables[1]!,
        freeformBenchTables[0]!,
      ]) {
        const before = { ...rig.instrumented.counts };
        // oxlint-disable-next-line no-await-in-loop -- One table after another.
        const next = await loadPack(fixture);
        presenter.replace(next);
        // oxlint-disable-next-line no-await-in-loop -- One table after another.
        const drawn = await passes(next.table);
        const counts = countsSince(before, rig.instrumented.counts);
        steps.push({
          name: fixture.name,
          counts,
          ...drawn,
          pick: [...drawn.pick],
        });

        expect(drawn.scene, fixture.name).toBeGreaterThanOrEqual(minimumInteriorHits);
        expect(drawn.overlay, fixture.name).toBe(drawn.scene);
        expect(counts, fixture.name).toMatchObject({
          shaderModules: 0,
          renderPipelines: 0,
          computePipelines: 0,
        });
        // The mostly freeform tables are drawn, and picked, by the grids' meshes too (their ids are above 1).
        if (fixture === freeformBenchTables[2] || fixture === freeformBenchTables[3]) {
          expect(Math.max(...drawn.pick), fixture.name).toBeGreaterThan(1);
        }
      }
      evidence[`a3-cold/${first}`] = { warm, steps };

      expect(rig.instrumented.errors).toEqual([]);
      wash.dispose();
      presenter.dispose();
      rig.target.dispose();
      rig.renderer.dispose();
      rig.instrumented.device.destroy();
    },
  );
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
    const pack = await loadPack({
      name: 'drinking-glass',
      path: `${fixtureRoot}/tables/drinking-glass.tft1.gz`,
    });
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
    // At the lit pass's depth, which gives way to the edge lines: where two faces meet, both passes show the same one.
    hits.depthNode = (material as typeof hits).depthNode;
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

  /**
   * The scene material gives up depth to the edge lines and the pick does not, so beside a rim they can answer different
   * surfaces. A part's own back never comes forward of its front; what is left is another surface that starts within the
   * depth given up: another tooth or another body. The bench's exporter wrote every part as open; these are solids.
   */
  it.each([
    { name: 'hollow-box', share: 0.001 },
    { name: 'helical-gear', share: 0.01 },
    { name: 'six-axis-arm', share: 0.02 },
  ])('should light the face the pick answers, but for one within the depth given to the lines, $name', async (row) => {
    const pack = await loadPack({ name: row.name, path: `${benchRoot}/${row.name}.table.bin.gz` });
    for (const part of pack.table.header.parts.keys()) {
      // The part's `closed` word in the directory (face-table-v1.md § 4).
      pack.words[16 + 16 * part + 11] = 1;
    }
    const presenter = createBrepTablePresenter(pack);
    const lit = presenter.mesh.material as MeshBasicNodeMaterial;
    const litGrids = presenter.freeformMeshes[0]!.material as MeshBasicNodeMaterial;
    const idMaterials = (): readonly [MeshBasicNodeMaterial, MeshBasicNodeMaterial] => {
      showIds(rig, presenter);
      return [presenter.mesh.material, presenter.freeformMeshes[0]!.material] as [
        MeshBasicNodeMaterial,
        MeshBasicNodeMaterial,
      ];
    };
    const picture = async ([analytic, grids]: ReturnType<typeof idMaterials>, camera: Camera): Promise<Picture> => {
      presenter.mesh.material = analytic;
      for (const levelMesh of presenter.freeformMeshes) {
        levelMesh.material = grids;
      }
      return gpuPicture(rig, presenter, camera);
    };
    const atPickDepth = idMaterials();
    const atLitDepth = idMaterials();
    atLitDepth[0].depthNode = lit.depthNode;
    atLitDepth[1].positionNode = litGrids.positionNode;
    applyGltfSurfaceDepthBias(atLitDepth[1], 'webgpu');
    const rows: Array<Readonly<{ view: string; covered: number; other: number; deepest: number; most: number }>> = [];
    for (const view of [views[0]!, views[2]!]) {
      const camera = cameraFor(pack.table, view);
      // oxlint-disable-next-line no-await-in-loop -- One picture after another.
      const picked = await picture(atPickDepth, camera);
      // oxlint-disable-next-line no-await-in-loop -- One picture after another.
      const drawn = await picture(atLitDepth, camera);
      const forward = new Vector3(0, 0, -1).transformDirection(camera.matrixWorld);
      const depthAt = ({ points }: Picture, index: number): number =>
        new Vector3()
          .fromArray(points, index * 3)
          .sub(camera.position)
          .dot(forward);
      let [covered, other, deepest, most] = [0, 0, 0, 0];
      for (const [index, id] of picked.ids.entries()) {
        covered += id >= 0 ? 1 : 0;
        if (id === drawn.ids[index]) {
          continue;
        }
        other += 1;
        const front = depthAt(picked, index);
        const behind = depthAt(drawn, index) - front;
        const scale = camera.projectionMatrix.elements[5] * size;
        // Half a stroke and half a pixel, in millimetres there, and the chords' depth, over the least facing.
        const stroke = (2 * (gltfEdgeLineWidth / 2 + 0.5) * (view.orthographic ? 1 : front)) / scale;
        const given = ((pack.table.header.tolerance.edge?.linear ?? 0) + stroke) / 0.02;
        [deepest, most] = behind / given > deepest / (most || 1) ? [behind, given] : [deepest, most];
      }
      rows.push({ view: view.name, covered, other, deepest, most });
    }
    evidence[`lit/${row.name}`] = rows;
    presenter.dispose();
    rig.scene.clear();

    expect(rig.instrumented.errors).toEqual([]);
    for (const { covered, other, deepest, most } of rows) {
      expect(covered).toBeGreaterThanOrEqual(minimumInteriorHits);
      expect(other / covered).toBeLessThanOrEqual(row.share);
      expect(deepest).toBeLessThanOrEqual(most);
    }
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
          expect(agreement.nearBoundary).toEqual([]);
          expect(agreement.maxDepthErrorMm).toBeLessThanOrEqual(0.05);
        },
      );
    },
  );

  describe.each(freeformBenchTables)('A1 and A2 on the evaluated grids of $name', (fixture) => {
    it.each(views)(
      'should draw the reference face in every interior pixel of a Bézier set, at the reference depth, $name',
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
        evidence[`grids/${fixture.name}/${view.name}`] = {
          ...agreement,
          counts: pack.counts,
        };
        presenter.dispose();

        expect(rig.instrumented.errors).toEqual([]);
        expect(pack.counts.grids).toBeGreaterThan(0);
        expect(agreement.interiorHits).toBeGreaterThanOrEqual(minimumInteriorHits);
        expect(agreement.interiorMismatches).toBe(0);
        expect(agreement.freeformInteriorHits > 0).toBe(fixture.interiorBezier);
        // The analytic faces beside the grids keep A2.
        expect(agreement.maxDepthErrorMm).toBeLessThanOrEqual(0.05);
        // A2 is a maximum. A grid's depth error is its chord over the sine of the ray's angle to the surface.
        expect(agreement.freeformMaxDepthErrorMm).toBeLessThanOrEqual(0.05);
        expect(agreement.cracks).toBeLessThanOrEqual(maximumCracks);
        expect(agreement.nearBoundary).toEqual([]);
      },
    );
  });

  describe.each(closeViews)('A1 and A2 close to the Bézier sets of $name', ({ faces, window, ...fixture }) => {
    it.each(faces.flatMap((face) => [0, 1.1].map((tilt) => ({ face, tilt }))))(
      'should draw the reference face at the reference depth close to Bézier set $face, tilted $tilt',
      async ({ face, tilt }) => {
        const pack = await loadPack(fixture);
        const presenter = createBrepTablePresenter(pack);
        showIds(rig, presenter);
        const camera = closeCamera(pack.table, face, tilt);
        const agreement = compare(
          `close-${face}-${tilt}`,
          await gpuPicture(rig, presenter, camera),
          cpuPicture(pack.table, camera, nearOf(camera), window),
          pack.table,
          camera,
          window,
        );
        evidence[`close/${fixture.name}/${face}/${tilt}`] = {
          ...agreement,
          counts: pack.counts,
        };
        presenter.dispose();

        expect(rig.instrumented.errors).toEqual([]);
        expect(agreement.freeformInteriorHits).toBeGreaterThan(0);
        expect(agreement.interiorMismatches).toBe(0);
        expect(agreement.maxDepthErrorMm).toBeLessThanOrEqual(0.05);
        expect(agreement.freeformMaxDepthErrorMm).toBeLessThanOrEqual(0.05);
        expect(agreement.cracks).toBeLessThanOrEqual(maximumCracks);
        expect(agreement.nearBoundary).toEqual([]);
      },
    );
  });

  /** One view drawn with the trim indices and by the full walk: the same presenter, the trim directory hidden from it. */
  const bothWalks = async (
    presenter: BrepTablePresenter,
    camera: Camera,
  ): Promise<Readonly<{ indexed: Picture; whole: Picture }>> => {
    const directory = presenter.pack().host.slice(7, 8);
    const indexed = await gpuPicture(rig, presenter, camera);
    presenter.writeHost(7, new Uint32Array(1));
    const whole = await gpuPicture(rig, presenter, camera);
    presenter.writeHost(7, directory);
    return { indexed, whole };
  };
  /** Pixels where two pictures differ in the face or in any bit of the hit, and pixels that show a face. */
  const differences = (a: Picture, b: Picture): Readonly<{ different: number; drawn: number }> => {
    let [different, drawn] = [0, 0];
    for (let index = 0; index < size * size; index++) {
      drawn += b.ids[index]! >= 0 ? 1 : 0;
      const isSame = [0, 1, 2].every((axis) => Object.is(a.points[index * 3 + axis], b.points[index * 3 + axis]));
      different += a.ids[index] === b.ids[index] && isSame ? 0 : 1;
    }
    return { different, drawn };
  };

  it.each(everyTable)(
    'should draw $name with its trim index as with the full walk, in every pixel',
    // The densest grids are drawn fourteen times on a software adapter.
    { timeout: 180_000 },
    async (fixture) => {
      const pack = await loadPack(fixture);
      const presenter = createBrepTablePresenter(pack);
      showIds(rig, presenter);
      const close = closeViews
        .filter(({ path }) => path === fixture.path)
        .flatMap(({ faces }) => faces.flatMap((face) => [0, 1.1].map((tilt) => closeCamera(pack.table, face, tilt))));
      const rows: Array<Readonly<{ different: number; drawn: number }>> = [];
      for (const camera of [...views.map((view) => cameraFor(pack.table, view)), ...close]) {
        // oxlint-disable-next-line no-await-in-loop -- One view after another on one device.
        const { indexed, whole } = await bothWalks(presenter, camera);
        rows.push(differences(indexed, whole));
      }
      const { trimIndexFaces, trimIndexBytes, trimFullest } = pack.counts;
      evidence[`trim-index/${fixture.name}`] = { rows, trimIndexFaces, trimIndexBytes, trimFullest };
      presenter.dispose();

      expect(rig.instrumented.errors).toEqual([]);
      expect(rows.map(({ different }) => different)).toEqual(rows.map(() => 0));
      expect(Math.min(...rows.map(({ drawn }) => drawn))).toBeGreaterThan(0);
    },
  );

  /**
   * The trim test itself on the device, a pixel a point. x: on an edge of the face's parameter box and four steps past
   * it (bits 0 and 1), against 64 steps inside (bit 2), and just beyond the reach, where the face has ended (bit 3), for
   * the pixel's draw, side and place along the side. y: the crossings of a ray that starts left of a loop, at the v of one of its joints as the device evaluates it. z: 1, or 2
   * for a face with an arc: the line after it starts where the device's cosine puts the arc's end, up to r × 2⁻¹¹ off the
   * box's edge.
   */
  const trimProbe = /* wgsl */ `fn tau_probe_trims(pixel: vec2f, page: u32) -> vec4f {
    let index = u32(pixel.y) * ${size}u + u32(pixel.x);
    let draw = page * ${(size * size) / 32}u + index / 32u;
    if (draw >= tb_h(0u)) { return vec4f(0.0); }
    let f = tb_face(draw);
    let nth = index % 32u;
    let isUpper = (nth & 1u) != 0u;
    let isAlongU = (nth & 2u) != 0u;
    let along = (f32(nth >> 2u) + 0.5) / 8.0;
    let unit = max(abs(f.box.xz), abs(f.box.yw)) * ${2 ** -24};
    let edge = select(f.box.xz, f.box.yw, isUpper);
    let out = select(-unit, unit, isUpper);
    let middle = mix(f.box.xz, f.box.yw, along);
    let axis = vec2<bool>(!isAlongU, isAlongU);
    let reach = max(TB_TRIM_REACH * max(vec2f(1.0), f.box.yw - f.box.xz) * 1.01, 16.0 * unit) + 4.0 * unit;
    var bits = 0u;
    if (tb_trim(f, select(middle, edge, axis))) { bits |= 1u; }
    if (tb_trim(f, select(middle, edge + 4.0 * out, axis))) { bits |= 2u; }
    if (tb_trim(f, select(middle, edge - 64.0 * out, axis))) { bits |= 4u; }
    if (tb_trim(f, select(middle, edge + select(-reach, reach, isUpper), axis))) { bits |= 8u; }
    if (f.loopCount == 0u) { return vec4f(f32(bits), 0.0, 1.0, 0.0); }
    let lr = f.loops + f.firstLoop * 4u;
    let first = f.curves + tb_w(lr) * 8u;
    let count = tb_w(lr + 1u);
    let left = tb_f(f.loopBoxes + f.firstLoop * 4u) - 1.0;
    let height = tb_curve_end(first + (nth % count) * 8u, f.poles).y;
    var crossings = 0u;
    var judged = 1.0;
    for (var l = 0u; l < f.loopCount; l++) {
      let other = f.loops + (f.firstLoop + l) * 4u;
      for (var c = 0u; c < tb_w(other + 1u); c++) {
        if ((tb_w(f.curves + (tb_w(other) + c) * 8u) & 255u) == 1u) { judged = 2.0; }
      }
    }
    var start = tb_curve_end(first + (count - 1u) * 8u, f.poles);
    for (var c = 0u; c < count; c++) {
      let at = first + c * 8u;
      let end = tb_curve_end(at, f.poles);
      crossings += tb_cross_curve(at, f.poles, vec2f(left, height), start, end);
      start = end;
    }
    return vec4f(f32(bits), f32(crossings), judged, 0.0);
  }`;

  it.each(
    ['heat-exchanger', 'helical-gear', 'spur-gearbox'].map((name) => ({
      name,
      path: `${benchRoot}/${name}.table.bin.gz`,
    })),
  )(
    'should leave no hole on the edges of a parameter box, and cross every loop an even number of times at its joints, on $name',
    async (fixture) => {
      const pack = await loadPack(fixture);
      const counts = { judged: 0, withoutArc: 0, edge: 0, past: 0, beyond: 0, odd: 0 };
      for (let page = 0; page * ((size * size) / 32) < pack.counts.draws; page++) {
        // oxlint-disable-next-line no-await-in-loop -- One pass after another on one device.
        const pixels = await probePass(
          rig,
          pack,
          (library, pixel) => wgslFn(trimProbe, [library])({ pixel, page: uint(page) }) as unknown as Node<'vec4'>,
        );
        for (let at = 0; at < pixels.length; at += 4) {
          const [bits, crossings, isJudged] = [pixels[at]!, pixels[at + 1]!, pixels[at + 2]!];
          const isInside = Math.floor(bits / 4) % 2 === 1;
          counts.beyond += bits >= 8 ? 1 : 0;
          counts.judged += isJudged > 0 ? 1 : 0;
          counts.withoutArc += isJudged === 1 ? 1 : 0;
          counts.edge += isJudged === 1 && (bits % 2 === 1) !== isInside ? 1 : 0;
          counts.past += isJudged === 1 && (Math.floor(bits / 2) % 2 === 1) !== isInside ? 1 : 0;
          counts.odd += crossings % 2;
        }
      }
      evidence[`trim-probe/${fixture.name}`] = counts;

      expect(rig.instrumented.errors).toEqual([]);
      expect(counts.withoutArc).toBeGreaterThan(2000);
      expect(counts).toMatchObject({ judged: pack.counts.draws * 32, edge: 0, past: 0, beyond: 0, odd: 0 });
    },
  );

  /**
   * Joints pixel by pixel: where the reference shows a face, on the pixel's ray and on every ray a fiftieth of a pixel
   * off, and the presenter shows what is behind it. A face that ends sooner past its box than `brepTrimReach` opens more
   * (2 and 12 in these views with the reach at `brepTrimEdgeRounding`). `known` are open with either reach: each face is
   * traced along a ray interpolated from its own proxy box, about 0.02 pixel off the pixel's centre and differently for
   * each box, so both faces of a joint can miss. Lower it when they close.
   */
  it.each([
    {
      name: 'hollow-box',
      azimuth: 90,
      elevation: 10,
      near: 1,
      known: 0,
      tiles: [
        [256, 192],
        [640, 192],
        [256, 448],
      ],
    },
    {
      name: 'hollow-box',
      azimuth: 300,
      elevation: 20,
      near: 0.35,
      known: 9,
      tiles: [
        [576, 0],
        [768, 0],
        [448, 0],
      ],
    },
  ])('should open no more pixels along joints than are known, on $name from $azimuth°', async (view) => {
    const pack = await loadPack({ name: view.name, path: `${benchRoot}/${view.name}.table.bin.gz` });
    const presenter = createBrepTablePresenter(pack);
    showIds(rig, presenter);
    const [x0, y0, z0, x1, y1, z1] = pack.table.header.bounds;
    const center = new Vector3((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    const [azimuth, elevation] = [(view.azimuth * Math.PI) / 180, (view.elevation * Math.PI) / 180];
    const distance = ((0.5 * Math.hypot(x1 - x0, y1 - y0, z1 - z0)) / Math.sin(Math.PI / 12)) * 1.02 * view.near;
    const camera = new PerspectiveCamera(30, 1024 / 768, distance * 0.01, distance * 8);
    camera.up.set(0, 0, 1);
    camera.position
      .set(Math.cos(elevation) * Math.cos(azimuth), Math.cos(elevation) * Math.sin(azimuth), Math.sin(elevation))
      .multiplyScalar(distance)
      .add(center);
    camera.lookAt(center);
    camera.updateMatrixWorld(true);
    const forward = new Vector3(0, 0, -1).transformDirection(camera.matrixWorld);
    const depthOf = (points: Float64Array, index: number): number =>
      new Vector3()
        .fromArray(points, index * 3)
        .sub(camera.position)
        .dot(forward);
    const open: Array<readonly [number, number]> = [];
    let shown = 0;
    for (const [left, top] of view.tiles) {
      camera.setViewOffset(1024, 768, left!, top!, size, size);
      // oxlint-disable-next-line no-await-in-loop -- One tile after another on one device.
      const gpu = await gpuPicture(rig, presenter, camera);
      const reference = cpuPicture(pack.table, camera);
      for (const [index, id] of reference.ids.entries()) {
        shown += id >= 0 ? 1 : 0;
        const isBehind = (depth: number): boolean =>
          gpu.ids[index]! < 0 ? Number.isFinite(depth) : depthOf(gpu.points, index) > depth + 0.2;
        const [x, y] = [index % size, Math.floor(index / size)];
        const isOpen =
          id >= 0 &&
          isBehind(depthOf(reference.points, index)) &&
          neighbours.every(([dx, dy]) => {
            const { origin, direction } = pixelRay(camera, x + dx / 50, y + dy / 50);
            const hit = intersectRay(pack.table, origin.toArray(), direction.toArray());
            return isBehind(hit ? depthOf(Float64Array.from(hit.point), 0) : Number.POSITIVE_INFINITY);
          });
        if (isOpen) {
          open.push([left! + x, top! + y]);
        }
      }
    }
    evidence[`joints/${view.name}-${view.azimuth}`] = { open, shown };
    presenter.dispose();

    expect(rig.instrumented.errors).toEqual([]);
    expect(shown).toBeGreaterThan(5000);
    expect(open.length, JSON.stringify(open)).toBeLessThanOrEqual(view.known);
  });

  /** A traced artifact on a presenter that draws ids, its preview, and plans of it at a share of the way to some values. */
  const previewRig = async (name: string, root: string) => {
    const load = loadBrepTable(await readTable(`${root}${name}.tpa0.gz`));
    if (!load.ok || load.artifact?.capability !== 'traced') {
      throw new Error(`${name}: no traced artifact`);
    }
    const { artifact, pack } = load;
    const presenter = createBrepTablePresenter(pack);
    showIds(rig, presenter);
    const planAt = (values: Readonly<Record<string, number>>, share = 1): Parameters<BrepTablePreview['draw']>[0] => {
      const plan = planPreview(artifact, changedTo(artifact, values, share));
      if (plan.lane !== 'program') {
        throw new Error(`${name}: ${JSON.stringify(plan)}`);
      }
      return plan;
    };
    const manifest = JSON.parse(await commands.readFile(`${root}manifest.json`)) as Record<
      string,
      ReadonlyArray<Readonly<{ file: string; values: Readonly<Record<string, number>> }>>
    >;
    return {
      pack,
      presenter,
      preview: createBrepTablePreview(presenter, artifact.outputs),
      planAt,
      // Some of the bracket's parameters are not the program lane's.
      builds: manifest[name]!.filter(
        ({ values }) => planPreview(artifact, changedTo(artifact, values, 1)).lane === 'program',
      ),
    };
  };
  const changedTo = (
    { slots }: TracedArtifact,
    values: Readonly<Record<string, number>>,
    share: number,
  ): Record<string, number> =>
    Object.fromEntries(
      Object.entries(values).map(([name, value]) => {
        const { base } = slots.find(({ pointer }) => pointer === `/${name}`)!;
        return [`/${name}`, base + (value - base) * share];
      }),
    );
  /** The table a pack draws now, read afresh from a copy of its words. */
  const freshTable = ({ table, words }: BrepTablePack): FaceTable => {
    const bytes = new Uint8Array(table.bytes);
    const start = table.surfaceBlock.byteOffset - table.bytes.byteOffset;
    bytes.set(new Uint8Array(words.buffer, words.byteOffset, table.surfaceBlock.byteLength), start);
    const read = readParametricArtifact(bytes, { strict: true });
    if (!read.ok) {
      throw new Error(read.issues[0].code);
    }
    return read.value.table;
  };

  it.each([
    ...exampleModels.map((name) => ({ name, root: exampleRoot })),
    { name: 'posed-bracket', root: '../core/brep-lift/src/fixtures/check/' },
  ])(
    'should draw a step of a parameter as a fresh table at the same values, in every pixel, $name (W43)',
    { timeout: 180_000 },
    async ({ name, root }) => {
      const { pack, presenter, preview, planAt, builds } = await previewRig(name, root);
      const committed = await gpuPicture(rig, presenter, cameraFor(pack.table, views[0]!));
      const rows: Array<Record<string, unknown>> = [];
      for (const { file, values } of builds) {
        // Through other values first: a step stands on the base, not on the step before it.
        expect(preview.draw(planAt(values, 0.4))).toBe('drawn');
        expect(preview.draw(planAt(values))).toBe('drawn');
        // oxlint-disable-next-line no-await-in-loop -- One build after another on one device.
        const kernel = readFaceTable(await readTable(`${root}${file}`));
        if (!kernel.ok) {
          throw new Error(file);
        }
        const fresh = createBrepTablePresenter(packBrepTable(freshTable(pack)));
        for (const view of views) {
          const camera = cameraFor(kernel.value, view);
          showIds(rig, presenter);
          // oxlint-disable-next-line no-await-in-loop -- One view after another.
          const drawn = await gpuPicture(rig, presenter, camera);
          showIds(rig, fresh);
          // oxlint-disable-next-line no-await-in-loop -- One view after another.
          const { different, drawn: pixels } = differences(drawn, await gpuPicture(rig, fresh, camera));
          // The kernel's own table at these values, through the CPU reference (A1, A2).
          const { interiorMismatches, maxDepthErrorMm, nearBoundary } = compare(
            view.name,
            drawn,
            cpuPicture(kernel.value, camera),
            kernel.value,
            camera,
          );
          rows.push({
            file,
            view: view.name,
            different,
            pixels,
            interiorMismatches,
            maxDepthErrorMm,
            nearBoundary: nearBoundary.length,
          });
        }
        fresh.dispose();
      }
      // The committed picture comes back, bit for bit.
      preview.clear();
      showIds(rig, presenter);
      const cleared = await gpuPicture(rig, presenter, cameraFor(pack.table, views[0]!));
      evidence[`preview/${name}`] = rows;
      presenter.dispose();

      expect(rig.instrumented.errors).toEqual([]);
      expect(rows.map(({ different }) => different)).toEqual(rows.map(() => 0));
      expect(Math.min(...rows.map(({ pixels }) => pixels as number))).toBeGreaterThan(minimumInteriorHits);
      expect(rows.map((row) => [row['interiorMismatches'], row['nearBoundary']])).toEqual(rows.map(() => [0, 0]));
      expect(Math.max(...rows.map((row) => row['maxDepthErrorMm'] as number))).toBeLessThanOrEqual(0.05);
      expect(differences(cleared, committed).different).toBe(0);
    },
  );

  it.each(exampleModels)(
    'should compile, allocate and bind nothing in a drag of every parameter, %s (A3, W43)',
    { timeout: 180_000 },
    async (name) => {
      const { pack, presenter, preview, planAt, builds } = await previewRig(name, exampleRoot);
      const camera = cameraFor(pack.table, views[0]!);
      await gpuPicture(rig, presenter, camera);
      // The time a step's writes take of the queue, for the evidence: no row judges a clock.
      const { queue } = rig.instrumented.device;
      const writeBuffer = queue.writeBuffer.bind(queue);
      let uploading = 0;
      queue.writeBuffer = (...parameters: any[]): void => {
        const started = performance.now();
        writeBuffer(...parameters);
        uploading += performance.now() - started;
      };
      const warm = { ...rig.instrumented.counts };
      const steps: number[] = [];
      const parts = { plan: [] as number[], draw: [] as number[], upload: [] as number[] };
      const stepCount = inject('brepPresenterEvidence') ? 200 : 12;
      for (let nth = 0; nth < stepCount; nth++) {
        const { values } = builds[nth % builds.length]!;
        uploading = 0;
        const started = performance.now();
        const plan = planAt(values, ((nth * 7) % 40) / 40);
        const planned = performance.now();
        const outcome = preview.draw(plan);
        const drawn = performance.now();
        expect(outcome).toBe('drawn');
        // oxlint-disable-next-line no-await-in-loop -- One frame a step.
        await gpuPicture(rig, presenter, camera);
        // A frame writes its camera's uniforms too, so this is a little over the step's own.
        parts.plan.push(planned - started);
        parts.draw.push(drawn - planned);
        parts.upload.push(uploading);
        steps.push(drawn - started + uploading);
      }
      const counts = countsSince(warm, rig.instrumented.counts);
      queue.writeBuffer = writeBuffer;
      const at = (times: readonly number[], share: number): number =>
        times.toSorted((a, b) => a - b)[Math.floor(times.length * share)]!;
      evidence[`preview-drag/${name}`] = {
        counts,
        first: steps.slice(0, 10),
        p50: at(steps, 0.5),
        p95: at(steps, 0.95),
        warmP95: at(steps.slice(steps.length / 4), 0.95),
        parts: Object.fromEntries(
          Object.entries(parts).map(([part, times]) => [part, [at(times, 0.5), at(times, 0.95)]]),
        ),
        tableBytes: pack.wordCount * 4,
      };
      presenter.dispose();

      expect(rig.instrumented.errors).toEqual([]);
      expect(counts).toMatchObject({
        shaderModules: 0,
        renderPipelines: 0,
        computePipelines: 0,
        buffers: 0,
        bindGroups: 0,
      });
      expect(counts.writes).toBeGreaterThan(stepCount);
    },
  );

  it('should follow a drag of a trim with its index rebuilt, and compile, allocate and bind nothing (A3, W45a)', async () => {
    const pack = await loadPack(benchTables[0]!);
    const presenter = createBrepTablePresenter(pack);
    showIds(rig, presenter);
    const camera = cameraFor(pack.table, views[0]!);
    let before = await gpuPicture(rig, presenter, camera);
    const [slot] = pack.trims;
    const [curves, curvesEnd] = slot!.sources.curves;
    const [boxes, boxesEnd] = slot!.sources.loopBoxes;
    const directory = pack.host[7]!;
    const warm = { ...rig.instrumented.counts };
    const steps: Array<Record<string, unknown>> = [];
    for (let nth = 0; nth < 4; nth++) {
      // The rim's loops shrink toward the middle by 4 % a step: lines, arcs and their boxes.
      const shrink = (start: number, end: number, isMoved: (word: number) => boolean): Uint32Array => {
        const words = pack.words.slice(start, end);
        const floats = new Float32Array(words.buffer);
        for (let word = 0; word < words.length; word++) {
          floats[word]! *= isMoved(word) ? 0.96 : 1;
        }
        return words;
      };
      const kindOf = (word: number): number => pack.words[curves + word - (word % 8)]!;
      const moved = shrink(curves, curvesEnd, (word) => word % 8 > 0 && word % 8 <= (kindOf(word) === 1 ? 3 : 4));
      presenter.writeWords(
        boxes,
        shrink(boxes, boxesEnd, () => true),
      );
      presenter.writeWords(curves, moved);
      expect(pack.host[directory + slot!.globalFace]).toBe(0);
      presenter.indexTrims();
      expect(pack.host[directory + slot!.globalFace]).toBe(slot!.offset);

      // oxlint-disable-next-line no-await-in-loop -- One frame a step.
      const { indexed, whole } = await bothWalks(presenter, camera);
      steps.push({ ...differences(indexed, whole), changed: differences(indexed, before).different });
      before = indexed;
    }
    // Negative control: an index that puts every point in its first band is seen.
    presenter.writeHost(directory + slot!.offset + 2, new Uint32Array(1));
    const { indexed, whole } = await bothWalks(presenter, camera);
    const control = differences(indexed, whole).different;
    const counts = countsSince(warm, rig.instrumented.counts);
    evidence['trim-index/drag'] = { steps, control, counts };
    presenter.dispose();

    expect(rig.instrumented.errors).toEqual([]);
    expect(steps.map(({ different }) => different)).toEqual([0, 0, 0, 0]);
    expect(Math.min(...steps.map(({ changed }) => changed as number))).toBeGreaterThan(0);
    expect(control).toBeGreaterThan(0);
    expect(counts).toMatchObject({
      shaderModules: 0,
      renderPipelines: 0,
      computePipelines: 0,
      buffers: 0,
      bindGroups: 0,
    });
  });

  describe('A2 on every pixel of the evaluated grids', () => {
    /** Draws a pack and measures every pixel of its Bézier sets, by the row's name in the evidence. */
    // oxlint-disable-next-line max-params -- The row, what is drawn, from where and at what scale.
    const measure = async (row: string, pack: BrepTablePack, camera: Camera, scale = 1): Promise<SurfaceDistance> => {
      const presenter = createBrepTablePresenter(pack);
      showIds(rig, presenter);
      const distance = surfaceDistance(pack.table, await gpuPicture(rig, presenter, camera), scale);
      evidence[`surface/${row}`] = distance;
      presenter.dispose();
      expect(rig.instrumented.errors).toEqual([]);
      return distance;
    };

    it.each(
      freeformBenchTables
        .flatMap((fixture) => views.map((view) => ({ fixture, view })))
        // The Bézier faces of these two do not show from below.
        .filter(({ fixture, view }) => fixture.interiorBezier || view.name !== 'below'),
    )(
      'should draw every pixel of a Bézier set within 0.01 mm of its surface, $fixture.name $view.name',
      async ({ fixture, view }) => {
        const pack = await loadPack(fixture);
        const distance = await measure(`${fixture.name}/${view.name}`, pack, cameraFor(pack.table, view));

        // The ribbons of the first two are thin in a whole view; the close views show them.
        expect(distance.pixels).toBeGreaterThanOrEqual(fixture.interiorBezier ? minimumInteriorHits : 1);
        expect(distance.maxDistanceMm).toBeLessThanOrEqual(maximumSurfaceDistance);
      },
    );

    it.each(
      closeViews.flatMap(({ faces, ...fixture }) =>
        faces.flatMap((face) => [0, 1.1].map((tilt) => ({ fixture, face, tilt }))),
      ),
    )(
      'should draw every pixel close to a Bézier set within 0.01 mm of its surface, $fixture.name $face tilted $tilt',
      async ({ fixture, face, tilt }) => {
        const pack = await loadPack(fixture);
        const camera = closeCamera(pack.table, face, tilt);
        const distance = await measure(`${fixture.name}/close-${face}-${tilt}`, pack, camera);

        expect(distance.pixels).toBeGreaterThan(0);
        expect(distance.maxDistanceMm).toBeLessThanOrEqual(maximumSurfaceDistance);
      },
    );

    it('should hold the distance in the scene for a part its instance draws 20 times as large', async () => {
      const scale = 20;
      const read = readFaceTable(await fixtureBytes(freeformBenchTables[1]!));
      if (!read.ok) {
        throw new Error(read.issues[0].code);
      }
      const table = read.value;
      const transform = table.floats(-1, 'instances').subarray(4, 13);
      transform.set(transform.map((value) => value * scale));
      const [x0, y0, z0, x1, y1, z1] = table.header.bounds;
      const bounds = [x0 * scale, y0 * scale, z0 * scale, x1 * scale, y1 * scale, z1 * scale] as const;
      const camera = cameraFor({ header: { bounds } }, views[0]!);
      const distance = await measure('bottle/iso at 20 times', packBrepTable(table), camera, scale);

      expect(distance.pixels).toBeGreaterThan(0);
      expect(distance.maxDistanceMm).toBeLessThanOrEqual(maximumSurfaceDistance);
    });
  });

  it('should pick what the scene draws through proxies that share only the geometry, as the picker draws', async () => {
    const pack = await loadPack(freeformBenchTables[3]!);
    const presenter = createBrepTablePresenter(pack);
    showIds(rig, presenter);
    const camera = cameraFor(pack.table, views[0]!);
    const drawn = await gpuPicture(rig, presenter, camera);
    const pixels = await proxyPixels(rig, presenter, camera, (mesh) => getModelOwnMaterials(mesh)!.pick());
    const idOf = idOfDraw(pack);
    let picked = 0;
    let wrong = 0;
    let worst = 0;
    for (let index = 0; index < size * size; index++) {
      const isPicked = pixels[index * 4]! > 0.5;
      const id = pixels[index * 4]! - 1;
      picked += id >= pack.counts.draws ? 1 : 0;
      wrong += (isPicked ? idOf(id % pack.counts.draws) : -1) === drawn.ids[index]! ? 0 : 1;
      if (isPicked) {
        const point = new Vector3(...pixels.subarray(index * 4 + 1, index * 4 + 4));
        worst = Math.max(worst, point.distanceTo(new Vector3().fromArray(drawn.points, index * 3)));
      }
    }
    evidence['pick'] = { picked, wrong, worst, levels: pack.counts.gridLevels };
    presenter.dispose();

    expect(rig.instrumented.errors).toEqual([]);
    // More than one level is drawn, so a proxy that lost its level's first grid draws another level's grids.
    expect(pack.counts.gridLevels.filter((count) => count > 0).length).toBeGreaterThan(1);
    expect(picked).toBeGreaterThanOrEqual(minimumInteriorHits);
    expect(wrong).toBe(0);
    expect(worst).toBe(0);
  });

  /**
   * One ray a pixel: every analytic face is traced along the ray through the pixel's centre, not one interpolated from its
   * own proxy box, so two faces that meet are asked about the same point.
   */
  describe('one ray a pixel', () => {
    /**
     * Joints pixel by pixel, in tiles of a 1,024 × 768 view: where the reference shows a face, on the pixel's ray and on
     * every ray a fiftieth of a pixel off, and the presenter shows what is behind it. With a ray interpolated from each
     * box, about 0.02 pixel off the centre, 9 and 12 pixels were open here.
     *
     * In the `known` ones a Bézier set meets a plane: the centre is within 0.01 pixel of the set's edge, so its rasterised
     * grid does not cover it, and the plane ends at its own trim (O7).
     */
    it.each([
      {
        name: 'hollow-box',
        known: [],
        tiles: [
          [576, 0],
          [768, 0],
          [448, 0],
        ],
      },
      {
        name: 'spur-gearbox',
        known: [
          [88, 275],
          [60, 282],
          [65, 307],
        ],
        tiles: [
          [256, 0],
          [0, 192],
          [0, 384],
        ],
      },
    ])(
      'should leave no pixel open along the joints of $name but the known',
      async ({ name, known, tiles }) => {
        const pack = await loadPack({ name, path: `${benchRoot}/${name}.table.bin.gz` });
        const presenter = createBrepTablePresenter(pack);
        showIds(rig, presenter);
        const [x0, y0, z0, x1, y1, z1] = pack.table.header.bounds;
        const [azimuth, elevation] = [(300 * Math.PI) / 180, (20 * Math.PI) / 180];
        const distance = ((0.5 * Math.hypot(x1 - x0, y1 - y0, z1 - z0)) / Math.sin(Math.PI / 12)) * 1.02 * 0.35;
        const center = new Vector3((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
        const camera = new PerspectiveCamera(30, 1024 / 768, distance * 0.01, distance * 8);
        camera.up.set(0, 0, 1);
        camera.position
          .set(Math.cos(elevation) * Math.cos(azimuth), Math.cos(elevation) * Math.sin(azimuth), Math.sin(elevation))
          .multiplyScalar(distance)
          .add(center);
        camera.lookAt(center);
        camera.updateMatrixWorld(true);
        const forward = new Vector3(0, 0, -1).transformDirection(camera.matrixWorld);
        const depthOf = (point: Vector3): number => point.sub(camera.position).dot(forward);
        const open: Array<readonly number[]> = [];
        let shown = 0;
        for (const [left, top] of tiles) {
          camera.setViewOffset(1024, 768, left!, top!, size, size);
          // oxlint-disable-next-line no-await-in-loop -- One tile after another on one device.
          const gpu = await gpuPicture(rig, presenter, camera);
          const reference = cpuPicture(pack.table, camera);
          for (const [index, id] of reference.ids.entries()) {
            if (id < 0) {
              continue;
            }
            shown += 1;
            const drawn =
              gpu.ids[index]! < 0 ? Number.POSITIVE_INFINITY : depthOf(new Vector3().fromArray(gpu.points, index * 3));
            const [x, y] = [index % size, Math.floor(index / size)];
            const isOpen =
              drawn > depthOf(new Vector3().fromArray(reference.points, index * 3)) + 0.2 &&
              neighbours.every(([dx, dy]) => {
                const { origin, direction } = pixelRay(camera, x + dx / 50, y + dy / 50);
                const hit = intersectRay(pack.table, origin.toArray(), direction.toArray());
                return hit !== undefined && drawn > depthOf(new Vector3(...hit.point)) + 0.2;
              });
            if (isOpen) {
              open.push([left! + x, top! + y]);
            }
          }
        }
        evidence[`one-ray/joints/${name}`] = { open, shown };
        presenter.dispose();

        expect(rig.instrumented.errors).toEqual([]);
        expect(shown).toBeGreaterThan(30_000);
        expect(known).toEqual(expect.arrayContaining(open));
      },
      180_000,
    );

    /** Where the table is, in what part of which target it is drawn, and how far off its pixel's centre a hit may be. */
    type Placed = Readonly<{
      name: string;
      fixture?: string;
      /** The table's place in the world: a turn about `z`, a scale and an offset. */
      place?: Readonly<{ turn?: number; scale?: number; offset?: readonly [number, number, number] }>;
      viewport?: readonly [number, number, number, number];
      tile?: readonly [number, number, number, number];
    }>;
    const placed: readonly Placed[] = [
      { name: 'at the origin' },
      { name: 'under the stage’s metres', place: { scale: 0.001 } },
      { name: 'turned, enlarged and moved', place: { turn: 0.7, scale: 20, offset: [300, -200, 100] } },
      { name: 'of posed instances', fixture: 'corpus/positive/posed-instance' },
      { name: 'in a tile of a view', tile: [512, 512, 200, 150] },
      { name: 'in a part of its target', viewport: [24, 40, 96, 72] },
      { name: '100 m from the origin', place: { offset: [80_000.3, -60_000.7, 10_000.9] } },
    ];
    it.each(placed.flatMap((row) => [views[0]!, views[2]!].map((view) => ({ ...row, view }))))(
      'should trace a table $name along the ray through the centre of its pixel, $view.name',
      async (row) => {
        const pack = await loadPack({
          name: 'table',
          path: `${fixtureRoot}/${row.fixture ?? 'tables/hollow-box'}.tft1.gz`,
        });
        const presenter = createBrepTablePresenter(pack);
        const { turn = 0, scale = 1, offset = [0, 0, 0] } = row.place ?? {};
        const { mesh, hit } = presenter;
        mesh.rotation.z = turn;
        mesh.scale.setScalar(scale);
        mesh.position.set(...(offset as [number, number, number]));
        mesh.updateMatrixWorld(true);
        // The camera of the table where it is modelled, moved with it: the picture is the same in every place.
        const camera = cameraFor(pack.table, row.view) as PerspectiveCamera;
        const inTable = camera.clone();
        camera.position.applyMatrix4(mesh.matrixWorld);
        camera.quaternion.premultiply(mesh.quaternion);
        camera.near *= scale;
        camera.far *= scale;
        if (camera instanceof OrthographicCamera) {
          camera.zoom /= scale;
        }
        if (row.tile) {
          camera.setViewOffset(
            ...(row.tile.slice(0, 2) as [number, number]),
            ...(row.tile.slice(2) as [number, number]),
            size,
            size,
          );
          inTable.setViewOffset(
            ...(row.tile.slice(0, 2) as [number, number]),
            ...(row.tile.slice(2) as [number, number]),
            size,
            size,
          );
        }
        camera.updateProjectionMatrix();
        inTable.updateProjectionMatrix();
        camera.updateMatrixWorld(true);
        inTable.updateMatrixWorld(true);
        const [left, top, width, height] = row.viewport ?? [0, 0, size, size];
        // Relative to the eye, so a hit far from the origin is read as the depth is written.
        const seen = presenter.createHitMaterial(vec4(hit.view, hit.depth) as unknown as Node<'vec4'>, 'TauViewHits');
        mesh.material = seen;
        rig.scene.clear();
        rig.scene.add(mesh);
        rig.target.viewport.set(left, top, width, height);
        rig.renderer.setRenderTarget(rig.target);
        rig.renderer.render(rig.scene, camera);
        rig.renderer.setRenderTarget(null);
        rig.target.viewport.set(0, 0, size, size);
        const drawn = (await rig.renderer.readRenderTargetPixelsAsync(rig.target, 0, 0, size, size)) as Float32Array;

        const eyeward = inTable.matrixWorldInverse;
        let hits = 0;
        let offCentre = 0;
        let depthError = 0;
        let distanceMm = 0;
        for (let index = 0; index < size * size; index++) {
          const view = new Vector3().fromArray(drawn, index * 4);
          if (view.z === 0) {
            continue;
          }
          hits += 1;
          const [x, y] = [index % size, Math.floor(index / size)];
          const clip = view.clone().applyMatrix4(camera.projectionMatrix);
          offCentre = Math.max(
            offCentre,
            Math.hypot(left + ((clip.x + 1) / 2) * width - x - 0.5, top + ((1 - clip.y) / 2) * height - y - 0.5),
          );
          depthError = Math.max(depthError, Math.abs(clip.z - drawn[index * 4 + 3]!));
          // The reference on the pixel's ray, in the table's own space and 64 bits, away from edges by its neighbours.
          const [u, v] = [((x + 0.5 - left) / width) * size - 0.5, ((y + 0.5 - top) / height) * size - 0.5];
          const rays = [0, -0.05, 0.05].flatMap((dy) =>
            [0, -0.05, 0.05].map((dx) => pixelRay(inTable, u + dx, v + dy)),
          );
          const found = rays.map(({ origin, direction }) =>
            intersectRay(pack.table, origin.toArray(), direction.toArray()),
          );
          const [middle] = found;
          if (
            middle !== undefined &&
            found.every((other) => other?.face === middle.face && other.instance === middle.instance)
          ) {
            const reference = new Vector3(...middle.point).applyMatrix4(eyeward);
            distanceMm = Math.max(distanceMm, view.divideScalar(scale).distanceTo(reference));
          }
        }
        evidence[`one-ray/${row.name}/${row.view.name}`] = { hits, offCentre, depthError, distanceMm };
        seen.dispose();
        presenter.dispose();

        expect(rig.instrumented.errors).toEqual([]);
        expect(hits).toBeGreaterThan(500);
        expect(offCentre).toBeLessThan(0.001);
        expect(depthError).toBeLessThan(1e-6);
        expect(distanceMm).toBeLessThan(0.05);
      },
    );

    it.each([1, 1.5, 2])(
      'should trace the pixels of a canvas with %d device pixels a CSS pixel',
      async (pixelRatio) => {
        const { renderer } = rig;
        const pack = await loadPack(benchTables[0]!);
        const presenter = createBrepTablePresenter(pack);
        const { hit, mesh } = presenter;
        // Green where the hit projects to the middle of its pixel of the canvas, and red where it does not. At 1.5, 85 CSS
        // pixels are 127 device pixels and a half that is not drawn.
        const css = 85;
        const width = Math.floor(css * pixelRatio);
        const clip = cameraProjectionMatrix.mul(vec4(hit.view, 1)) as any;
        const at = vec2(
          clip.x
            .div(clip.w)
            .add(1)
            .mul(width / 2),
          float(1)
            .sub(clip.y.div(clip.w))
            .mul(width / 2),
        ) as any;
        const isCentred = at.sub(screenCoordinate.xy).length().lessThan(0.002);
        const judged = presenter.createHitMaterial(
          vec4(isCentred.select(0, 1), isCentred.select(1, 0), 0, 1) as unknown as Node<'vec4'>,
          'TauCentred',
        );
        mesh.material = judged;
        rig.scene.clear();
        rig.scene.add(mesh);
        renderer.setPixelRatio(pixelRatio);
        renderer.setSize(css, css, false);
        renderer.render(rig.scene, cameraFor(pack.table, views[0]!));
        const copy = new OffscreenCanvas(width, width).getContext('2d')!;
        copy.drawImage(renderer.domElement, 0, 0);
        const { data } = copy.getImageData(0, 0, width, width);
        renderer.setPixelRatio(1);
        renderer.setSize(size, size, false);
        judged.dispose();
        presenter.dispose();
        let [centred, off] = [0, 0];
        for (let index = 0; index < data.length; index += 4) {
          centred += data[index + 1]! > 200 ? 1 : 0;
          off += data[index]! > 200 ? 1 : 0;
        }
        evidence[`one-ray/canvas/${pixelRatio}`] = { width: renderer.domElement.width, centred, off };

        expect(rig.instrumented.errors).toEqual([]);
        expect(centred).toBeGreaterThan(500);
        expect(off).toBe(0);
      },
    );
  });

  it('should shade an edge collapsed to a point by the surface beside it, not by rounding noise', async () => {
    const pack = await loadPack({
      name: 'heat-exchanger',
      path: `${benchRoot}/heat-exchanger.table.bin.gz`,
    });
    const { table, host, counts } = pack;
    /** A collapsed edge: its patch, and the parameters along it at a fraction, `inside` from it. */
    type Edge = Readonly<{
      draw: number;
      set: BezierSet;
      patch: number;
      at: (t: number, inside: number) => number[];
    }>;
    const edges: Edge[] = [];
    for (const [nth, set] of bezierSets(table).entries()) {
      const { part, record } = set;
      const [surfaces, floats] = [table.words(part, 'surfaces'), table.floats(part, 'surfaces')];
      const [columns, rows] = [surfaces[record + 12]! + 1, surfaces[record + 13]! + 1];
      for (let patch = 0; patch < surfaces[record + 15]!; patch++) {
        const poles = record + 20 + patch * (4 + 4 * columns * rows);
        const pole = (i: number, j: number): Vector3 => {
          const at = poles + (j * columns + i) * 4;
          return new Vector3().fromArray(floats, at).divideScalar(floats[at + 3]!);
        };
        const isPoint = (points: readonly Vector3[]): boolean =>
          points.every((point) => point.distanceTo(points[0]!) < 1e-4);
        const row = (j: number): Vector3[] => Array.from({ length: columns }, (_, i) => pole(i, j));
        const column = (i: number): Vector3[] => Array.from({ length: rows }, (_, j) => pole(i, j));
        const draw = counts.analyticDraws + nth;
        const add = (points: readonly Vector3[], at: Edge['at']): void => {
          if (isPoint(points)) {
            edges.push({ draw, set, patch, at });
          }
        };
        add(row(0), (t, inside) => [t, inside]);
        add(row(rows - 1), (t, inside) => [t, 1 - inside]);
        add(column(0), (t, inside) => [inside, t]);
        add(column(columns - 1), (t, inside) => [1 - inside, t]);
      }
    }
    expect(edges.length).toBeGreaterThan(0);
    expect(edges.length).toBeLessThanOrEqual(size);
    // One grid an edge, unsplit, after the header, draws and transforms of the pack; one pixel row a grid, nine
    // fractions along its edge.
    const probed = new Uint32Array(host[6]! + edges.length * brepHostGridWords);
    probed.set(host.subarray(0, host[6]));
    const local = new Float32Array(size * edges.length * 2);
    for (const [index, { draw, patch, at }] of edges.entries()) {
      probed.set([draw, patch, 0, 1 + 65_536], host[6]! + index * brepHostGridWords);
      for (let k = 0; k <= 8; k++) {
        local.set(at(k / 8, 0), (index * size + k) * 2);
      }
    }
    const pixels = await probePass(rig, { ...pack, host: probed }, (library, pixel) => {
      const fractions = storage(new StorageBufferAttribute(local, 2), 'vec2', local.length / 2).toReadOnly();
      const grid = pixel.y.min(edges.length - 1).toUint();
      const xy = fractions.element(grid.mul(size).add(pixel.x.toUint()));
      const vertex = wgslFn(brepTableGridVertexEntry, [library])({
        instance: grid,
        xy,
      }) as any;
      return vec4(vertex.element(int(1)), 1) as unknown as Node<'vec4'>;
    });
    let worst = 0;
    for (const [index, { set, patch, at }] of edges.entries()) {
      for (let k = 0; k <= 8; k++) {
        const normal = new Vector3().fromArray(pixels, (index * size + k) * 4);
        // The surface's normal beside the edge, off the patch's own corners.
        const [s, r] = at(0.001 + (0.998 * k) / 8, 0.001);
        const cosine = Math.abs(normal.dot(patchNormal(set, patch, s!, r!)));
        worst = Math.max(worst, (Math.acos(Math.min(1, cosine)) * 180) / Math.PI);
      }
    }
    evidence['collapsed-edges'] = { edges: edges.length, worstDegrees: worst };

    expect(rig.instrumented.errors).toEqual([]);
    expect(worst).toBeLessThan(5);
  });

  describe.each(benchRungs)('A1 against the kernel mesh on %s', (name) => {
    it.each(views)(
      'should draw the mesh face in every interior pixel the mesh shows a face of a kind drawn here, $name',
      async (view) => {
        const pack = await packAnalytic({
          name,
          path: `${benchRoot}/${name}.table.bin.gz`,
        });
        const presenter = createBrepTablePresenter(pack);
        showIds(rig, presenter);
        const camera = cameraFor(pack.table, view);
        const drawn = await gpuPicture(rig, presenter, camera);
        // The mesh alone in the same pass and target: its face ordinal plus one and its point.
        const geometry = meshGeometryOf(await readTable(`${benchRoot}/${name}.glb.gz`));
        const meshMaterial = new MeshBasicNodeMaterial({
          side: DoubleSide,
          toneMapped: false,
          fog: false,
        });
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
        const nearBoundary: Array<readonly [number, number]> = [];
        let deferred = 0;
        const samples: Array<{
          x: number;
          y: number;
          mesh: number;
          drawn: number;
        }> = [];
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
              nearBoundary.push([x, y]);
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
        expect(nearBoundary).toEqual([]);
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
    expect(agreement.nearBoundary).toEqual([]);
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

  it('should draw a table a worker packed and steps uploaded as the page loader’s, and compile nothing for it (W41b)', async () => {
    const content = await readTable(`${benchRoot}/v8-engine.table.bin.gz`);
    const page = loadBrepTable(content);
    if (!page.ok) {
      throw new Error(page.refusal.message);
    }
    const camera = cameraFor(page.table, views[0]!);
    const presenter = createBrepTablePresenter(page.pack);
    showIds(rig, presenter);
    const expected = await gpuPicture(rig, presenter, camera);

    let isUnavailable = false;
    const client: BrepTableWorkerClient = {
      ...brepTableWorkerClient,
      load: (bytes, options, on) =>
        brepTableWorkerClient.load(bytes, options, {
          ...on,
          unavailable() {
            isUnavailable = true;
            on.unavailable();
          },
        }),
    };
    const before = { ...rig.instrumented.counts };
    const { load, upload } = await new Promise<Readonly<{ load: BrepTableLoad; upload?: BrepTableUpload }>>(
      (resolve) => {
        const backend = rig.renderer.backend as unknown as BrepTableUploadBackend;
        startBrepTableLoad({ content, options: {}, backend, client }, (settled, uploaded) => {
          resolve({ load: settled, upload: uploaded });
        });
      },
    );
    if (!load.ok || upload === undefined) {
      throw new Error('the table did not load in the worker and upload in steps');
    }
    // A worker of this browser, from its own script.
    expect(isUnavailable).toBe(false);
    expect(load.pack.words).toEqual(page.pack.words);
    expect(load.pack.host).toEqual(page.pack.host);
    expect(load.pack.counts).toEqual(page.pack.counts);
    presenter.replace(load.pack, upload);
    const drawn = await gpuPicture(rig, presenter, camera);
    const counts = countsSince(before, rig.instrumented.counts);

    expect(drawn).toEqual(expected);
    expect(expected.ids.filter((id) => id >= 0).length).toBeGreaterThan(minimumInteriorHits);
    expect(counts).toMatchObject({
      shaderModules: 0,
      renderPipelines: 0,
      computePipelines: 0,
      buffers: 2,
      destroyed: 2,
    });
    // An edit before the first draw of an upload, as a drag's first step is: Three finds the buffer there and writes nothing.
    const again = await new Promise<BrepTableUpload | undefined>((resolve) => {
      const backend = rig.renderer.backend as unknown as BrepTableUploadBackend;
      startBrepTableLoad({ content, options: {}, backend, client }, (_, uploaded) => {
        resolve(uploaded);
      });
    });
    if (again === undefined) {
      throw new Error('the table did not upload in steps');
    }
    presenter.replace(load.pack, again);
    const last = load.pack.wordCount - 1;
    const edit = Uint32Array.of(load.pack.words[last]! + 1);
    presenter.writeWords(last, edit);
    await gpuPicture(rig, presenter, camera);
    const onDevice = new Uint32Array(await rig.renderer.getArrayBufferAsync(again.words));
    expect(onDevice[last]).toBe(edit[0]);

    const freed = rig.instrumented.counts.destroyed;
    presenter.dispose();
    expect(rig.instrumented.counts.destroyed - freed).toBeGreaterThanOrEqual(2);
  });

  it('should check a program against the table that arrived in the worker (PA-5 § 1.2)', async () => {
    const previous = await readTable(`${exampleRoot}ibeam.tpa0.gz`);
    const arrived = await readTable(`${exampleRoot}ibeam.1.tft1.gz`);
    const manifest = JSON.parse(await commands.readFile(`${exampleRoot}manifest.json`)) as Record<
      string,
      ReadonlyArray<Readonly<{ file: string; values: Readonly<Record<string, number>> }>>
    >;
    const { values } = manifest['ibeam']!.find(({ file }) => file === 'ibeam.1.tft1.gz')!;
    const changed = Object.fromEntries(Object.entries(values).map(([name, value]) => [`/${name}`, value]));
    expect(await checkArrivedBrepTable({ previous, arrived, demotions: {}, changed })).toMatchObject({
      outcome: 'agrees',
      demoted: [],
    });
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
      expect(agreement.nearBoundary, name).toEqual([]);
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
      expect(counts).toMatchObject({
        bindGroups: 0,
        buffers: 0,
        writes: 2,
        bytes: 9 * 4,
        uniformBytes: sectionBytes,
      });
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
      expect(agreement.nearBoundary).toEqual([]);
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
    {
      fixture: 'hollow-box',
      view: 'v1',
      azimuth: 35,
      elevation: 28,
      pixel: [234, 265] as const,
      benchFace: 9,
    },
    {
      fixture: 'spur-gearbox',
      view: 'v2',
      azimuth: 215,
      elevation: -24,
      pixel: [392, 502] as const,
      benchFace: 3,
    },
  ])("should find the reference face on the bench's known joint ray of $fixture $view", async (row) => {
    const pack = await packAnalytic({
      name: row.fixture,
      path: `${benchRoot}/${row.fixture}.table.bin.gz`,
    });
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
    evidence[`joint/${row.fixture}/${row.view}`] = {
      reference: reference?.face ?? -1,
      nearest,
      benchFaceHit,
    };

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
    const presenter = createBrepTablePresenter({
      ...hollow,
      words,
      wordCount: blockWords,
    });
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
    evidence['16-mib'] = {
      bound,
      edited,
      changed,
      counts,
      blockBytes: blockWords * 4,
      stepWords,
    };
    presenter.dispose();

    expect(rig.instrumented.errors).toEqual([]);
    expect(bound.interiorHits).toBeGreaterThanOrEqual(minimumInteriorHits);
    expect(bound.interiorMismatches).toBe(0);
    expect(edited.interiorMismatches).toBe(0);
    expect([...bound.nearBoundary, ...edited.nearBoundary]).toEqual([]);
    expect(changed).toBeGreaterThan(0);
    expect(counts).toMatchObject({
      shaderModules: 0,
      renderPipelines: 0,
      computePipelines: 0,
      buffers: 0,
      bindGroups: 0,
      writes: 1,
      bytes: stepWords * 4,
      uniformBytes: sectionBytes,
    });
  });
});
