/**
 * Hardware bench kit (W20): the raw WebGPU host. Bench code only, never the presenter (charter W20, W40): it promotes
 * S6's and S7's `page.ts` (device, pipelines created once, counters on every `GpuDevice.create*`, G-buffer, shading,
 * caps, picks and comparisons) and adds GPU timestamp timing, the hierarchy trace (H2), evaluated grids (H3), the
 * program-lane upload (H6) and the `atan2` probe (H7).
 *
 * Every shader module and pipeline is created in {@link createBenchHost}; a frame, a table swap, a cut or a word
 * upload creates none (A3). The G-buffer is `rgba32float` (ray distance, world normal) and `r32uint` (id: ((part <<
 * 16) | ordinal) + 1; caps set bit 31), with one `depth32float` buffer.
 */

// oxlint-disable no-bitwise -- Ids and flags are bit fields shared with the WGSL.
// oxlint-disable no-await-in-loop -- The bench draws one frame after another; each waits for the GPU's last.

import { atan2ProbeWgsl, lineWgsl, renderWgsl, shadeWgsl, tileWgsl } from '#bench/brep-gh/brep-gh-wgsl.browser.test.js';
import { hardwareBounds, pause } from '#bench/brep-gh/brep-gh-rows.browser.test.js';
import { packTable, tableSceneData } from '#bench/brep-gh/brep-gh-table.browser.test.js';
import type { PackedTable } from '#bench/brep-gh/brep-gh-table.browser.test.js';
import { createShippedPrograms } from '#bench/brep-gh/brep-gh-shipped.browser.test.js';
import type { ShippedPrograms } from '#bench/brep-gh/brep-gh-shipped.browser.test.js';
import type { BrepTablePackCounts } from '#graphics/three/materials/brep-table-pack.js';
import type { MeshBaseline } from '#bench/brep-gh/brep-gh-glb.browser.test.js';
import {
  bufferUsage,
  gpuLimitNames,
  mapMode,
  optionalGpuLimitNames,
  navigatorGpu,
  shaderStage,
  textureUsage,
} from '#bench/brep-gh/brep-gh-webgpu.browser.test.js';
import type {
  GpuBindGroup,
  GpuBindGroupLayout,
  GpuBuffer,
  GpuCommandBuffer,
  GpuCommandEncoder,
  GpuComputePipeline,
  GpuCullMode,
  GpuDescriptor,
  GpuDevice,
  GpuPowerPreference,
  GpuRenderPassEncoder,
  GpuRenderPipeline,
  GpuTexture,
} from '#bench/brep-gh/brep-gh-webgpu.browser.test.js';

/** Creation calls the host counts (A3). */
export const countedCreations = [
  'createShaderModule',
  'createRenderPipeline',
  'createRenderPipelineAsync',
  'createComputePipeline',
  'createComputePipelineAsync',
  'createBindGroup',
  'createBuffer',
  'createTexture',
] as const;

/** A camera: azimuth and elevation in degrees around the model's bounds, and the drawing size. */
export type BenchView = {
  /** The eye's distance from the model's centre, as a share of the one that frames the whole model; 1 unless given. */
  distance?: number;
  azimuth: number;
  elevation: number;
  width: number;
  height: number;
  bounds: number[];
};

/** How the table frame draws analytic and freeform faces. */
export type TableTechnique = {
  /**
   * `tiles`: 16 px candidate lists binned by a compute pass in the same frame, walked front to back (D37). `shipped`:
   * the presenter's own programs (`brep-gh-shipped.browser.test.ts`), which draw the freeform faces too, as its grids.
   */
  analytic: 'proxy' | 'hierarchy' | 'tiles' | 'shipped';
  freeform: 'newton' | 'grid';
  /** Grid density for `grid`: one of {@link gridRungs}. */
  gridSize?: number;
};

/** The GPU device went away under an operation: nothing on this host works any more. */
export class DeviceLostError extends Error {
  public readonly reason: string;

  /**
   * @param reason - `GPUDeviceLostInfo.reason`.
   * @param message - `GPUDeviceLostInfo.message`.
   */
  public constructor(reason: string, message: string) {
    super(message || 'the GPU device was lost');
    this.reason = reason;
    this.name = 'DeviceLostError';
  }
}

/** The cap counters for a frame need more bytes than the adapter binds in one storage buffer (H4 skips the cut). */
export class CapsTooLargeError extends Error {
  /**
   * @param bytes - The counters' size.
   * @param limit - The adapter's `maxStorageBufferBindingSize`.
   */
  public constructor(bytes: number, limit: number) {
    super(`cap counters need ${bytes} bytes, over the adapter's storage binding limit of ${limit}`);
    this.name = 'CapsTooLargeError';
  }
}

/** Tile size in pixels and entries a tile list holds; a fuller tile walks the hierarchy instead (D37). */
export const tileLists = { size: 16, capacity: 128 } as const;

/** What one binning wrote: how full the lists are (adapter-independent) and what it cost. */
export type TileBinning = {
  timing: FrameTiming;
  tiles: number;
  capacity: number;
  /** Mean and largest list length over the tiles with any entry. */
  meanEntries: number;
  maxEntries: number;
  emptyTiles: number;
  /** Tiles whose count passed the capacity: the frame walks the hierarchy there. */
  overflowTiles: number;
};

/** The evaluated-grid densities, created as pipelines at start-up (the governor's freeform rungs). */
export const gridRungs = [8, 16, 32] as const;

/** One section piece: two world half-spaces (normal, constant); a point is cut away when both hold it. */
export type SectionPiece = {
  first: [number, number, number, number];
  second?: [number, number, number, number];
};

/** What drew a frame and how long it took. */
export type FrameTiming = {
  /** GPU time from the first pass's start to the last pass's end, when the adapter offers timestamp queries. */
  gpuMilliseconds: number | undefined;
  /** Submit to `onSubmittedWorkDone`; for a frame in bands, the sum over its submissions. */
  submittedMilliseconds: number;
  /** The longest single submission, submit to done. */
  longestSubmissionMilliseconds: number;
  submissions: number;
};

/** One read-back frame: distance, id and shaded bytes. */
export type Readback = {
  width: number;
  height: number;
  distance: Float32Array;
  /** The drawn normal; on a grid's pixels of a `check` frame without a cut, the drawn point from the eye. Three a pixel. */
  drawn: Float32Array;
  id: Uint32Array;
  rgba: Uint8ClampedArray;
};

/** Pipeline creation time and the adapter's description and limits (H5). */
export type HostStartup = {
  adapter: {
    vendor: string;
    architecture: string;
    device: string;
    description: string;
  };
  features: string[];
  limits: Record<string, number>;
  timestampQuery: boolean;
  compilationMessages: string[];
  modules: number;
  pipelines: number;
  /** Modules and pipelines on a fresh device: the driver's cold compile in this page. */
  coldMilliseconds: number;
  /** The same modules and pipelines on a second device: what the driver's cache leaves. 0 when not measured. */
  cachedMilliseconds: number;
  /** The shipped programs, created after the measured set. */
  shipped: Pick<ShippedPrograms, 'modules' | 'pipelines' | 'milliseconds'>;
  wgslBytes: Record<string, number>;
};

/** The host's operations. */
export type BenchHost = {
  readonly startup: HostStartup;
  readonly counts: () => Record<string, number>;
  readonly errors: () => string[];
  /** The device's loss, once it is known. */
  readonly loss: () => DeviceLostError | undefined;
  readonly loadTable: (bytes: Uint8Array<ArrayBuffer>) => Promise<{ packed: PackedTable; uploadMilliseconds: number }>;
  /** Pack and upload a table for the `shipped` technique, by the presenter's loader. The shaded view also needs {@link BenchHost.loadTable}. */
  readonly loadShipped: (bytes: Uint8Array<ArrayBuffer>) => Promise<BrepTablePackCounts>;
  readonly loadMesh: (mesh: MeshBaseline) => Promise<{ uploadMilliseconds: number }>;
  readonly setSection: (pieces: SectionPiece[]) => void;
  readonly frame: (
    which: 'table' | 'mesh',
    view: BenchView,
    options?: {
      technique?: TableTechnique;
      caps?: boolean;
      edges?: boolean;
      /**
       * Draw the frame as this many horizontal bands, each its own submission, one after another: no submission holds
       * the GPU for the whole frame. The time is then the sum over the bands, which repeats the vertex work and the
       * passes' load and store in each, so it is never less work than the frame in one submission.
       */
      bands?: number;
      /** For H7, on the `shipped` technique: the grids write {@link Readback.drawn} in place of the normal. */
      check?: boolean;
      /** Draw the frame's first row of pixels alone, unshaded: what any band costs before its fragments. */
      sliver?: boolean;
    },
  ) => Promise<FrameTiming>;
  readonly readback: (view: BenchView) => Promise<Readback>;
  /** Write words of the loaded table's block (H6): one `writeBuffer` over the changed range. */
  readonly writeWords: (first: number, words: Uint32Array) => Promise<number>;
  readonly probeAtan2: (pairs: Array<[number, number]>) => Promise<Array<[number, number]>>;
  /** Bin the loaded table's analytic faces into tile lists for a view alone (no frame), timed, with list statistics. */
  readonly binTiles: (view: BenchView) => Promise<TileBinning>;
  readonly destroy: () => void;
  /** Lose the device on purpose (the kit's own recovery check). */
  readonly loseDevice: () => void;
  /** Never answer the next wait for the GPU, as a hung submission does (the kit's own recovery check). */
  readonly hang: () => void;
  /** Make the device report an error nothing catches (the kit's own recovery check). */
  readonly raiseError: () => void;
};

const nextPowerOfTwo = (value: number): number => 2 ** Math.ceil(Math.log2(Math.max(value, 1)));

/** The camera of a view, in f64: eye, axes, tangents and clip planes (S6's `camOf`, 30° vertical field of view). */
export const cameraOf = (
  view: BenchView,
): {
  eye: number[];
  forward: number[];
  right: number[];
  up: number[];
  tanX: number;
  tanY: number;
  near: number;
  far: number;
} => {
  const { bounds } = view;
  const centre = [0, 1, 2].map((axis) => (bounds[axis]! + bounds[axis + 3]!) / 2);
  const radius = 0.5 * Math.hypot(bounds[3]! - bounds[0]!, bounds[4]! - bounds[1]!, bounds[5]! - bounds[2]!);
  const tanY = Math.tan((30 * Math.PI) / 180 / 2);
  const tanX = tanY * (view.width / view.height);
  const distance = (radius / Math.sin(Math.atan(Math.min(tanX, tanY)))) * 1.02 * (view.distance ?? 1);
  const azimuth = (view.azimuth * Math.PI) / 180;
  const elevation = (view.elevation * Math.PI) / 180;
  const direction = [
    Math.cos(elevation) * Math.cos(azimuth),
    Math.cos(elevation) * Math.sin(azimuth),
    Math.sin(elevation),
  ];
  const eye = centre.map((value, axis) => value + direction[axis]! * distance);
  const forward = direction.map((value) => -value);
  const cross = (a: number[], b: number[]): number[] => [
    a[1]! * b[2]! - a[2]! * b[1]!,
    a[2]! * b[0]! - a[0]! * b[2]!,
    a[0]! * b[1]! - a[1]! * b[0]!,
  ];
  const unit = (a: number[]): number[] => {
    const length = Math.hypot(a[0]!, a[1]!, a[2]!);
    return a.map((value) => value / length);
  };
  const right = unit(cross(forward, [0, 0, 1]));
  const up = cross(right, forward);
  return {
    eye,
    forward,
    right,
    up,
    tanX,
    tanY,
    near: Math.max(distance - radius * 1.1, distance * 0.002),
    far: distance + radius * 1.1,
  };
};

/** The WGSL's pixel ray (pixel centre) in f64. */
export const pixelRay = (view: BenchView, x: number, y: number): { eye: number[]; direction: number[] } => {
  const camera = cameraOf(view);
  const nx = ((x + 0.5) / view.width) * 2 - 1;
  const ny = 1 - ((y + 0.5) / view.height) * 2;
  const direction = [0, 1, 2].map(
    (axis) => camera.forward[axis]! + nx * camera.tanX * camera.right[axis]! + ny * camera.tanY * camera.up[axis]!,
  );
  const length = Math.hypot(direction[0]!, direction[1]!, direction[2]!);
  return {
    eye: camera.eye,
    direction: direction.map((value) => value / length),
  };
};

const cameraData = (view: BenchView): Float32Array<ArrayBuffer> => {
  const { eye, forward, right, up, tanX, tanY, near, far } = cameraOf(view);
  const dot = (a: number[], b: number[]): number => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
  const rows = [
    [...right.map((value) => value / tanX), -dot(eye, right) / tanX],
    [...up.map((value) => value / tanY), -dot(eye, up) / tanY],
    [...forward.map((value) => (value * far) / (far - near)), (-dot(eye, forward) * far - far * near) / (far - near)],
    [...forward, -dot(eye, forward)],
  ];
  const data = new Float32Array(64);
  for (let column = 0; column < 4; column += 1) {
    for (let row = 0; row < 4; row += 1) {
      data[column * 4 + row] = rows[row]![column]!;
    }
  }
  data.set([...eye, 0], 16);
  data.set([...right, tanX], 20);
  data.set([...up, tanY], 24);
  data.set([...forward, 0], 28);
  data.set([view.width, view.height, near, far], 32);
  return data;
};

type Targets = {
  width: number;
  height: number;
  gbuffer: GpuTexture;
  id: GpuTexture;
  depth: GpuTexture;
  shaded: GpuTexture;
  flags: GpuTexture;
};

type SceneBuffers = {
  palette: GpuBuffer;
  facePalette: GpuBuffer;
  segments: GpuBuffer;
  segmentCount: number;
};

type Pipelines = {
  analytic: GpuRenderPipeline;
  newton: GpuRenderPipeline;
  mesh: GpuRenderPipeline;
  analyticCount: GpuRenderPipeline;
  newtonCount: GpuRenderPipeline;
  meshCount: GpuRenderPipeline;
  cap: GpuRenderPipeline;
  hierarchy: GpuRenderPipeline;
  tiles: GpuRenderPipeline;
  binFaces: GpuComputePipeline;
  binSort: GpuComputePipeline;
  grids: Map<number, GpuRenderPipeline>;
  shade: GpuRenderPipeline;
  line: GpuRenderPipeline;
  probe: GpuComputePipeline;
  layouts: {
    main: GpuBindGroupLayout;
    count: GpuBindGroupLayout;
    shade: GpuBindGroupLayout;
    line: GpuBindGroupLayout;
    probe: GpuBindGroupLayout;
    tileBin: GpuBindGroupLayout;
    tileRead: GpuBindGroupLayout;
  };
};

const gbufferTargets: GpuDescriptor[] = [{ format: 'rgba32float' }, { format: 'r32uint' }];
const depthWrite: GpuDescriptor = {
  format: 'depth32float',
  depthWriteEnabled: true,
  depthCompare: 'less',
};
const depthAlways: GpuDescriptor = {
  format: 'depth32float',
  depthWriteEnabled: false,
  depthCompare: 'always',
};

/** Every module and pipeline of the bench, on one device. Returns the pipelines and the counts created. */
// oxlint-disable-next-line max-lines-per-function -- The fixed program set, declared in one place.
const createPipelines = async (
  device: GpuDevice,
): Promise<{
  pipelines: Pipelines;
  messages: string[];
  modules: number;
  pipelineCount: number;
}> => {
  const render = device.createShaderModule({ code: renderWgsl });
  const shade = device.createShaderModule({ code: shadeWgsl });
  const line = device.createShaderModule({ code: lineWgsl });
  const probe = device.createShaderModule({ code: atan2ProbeWgsl });
  const tile = device.createShaderModule({ code: tileWgsl });
  const info = await Promise.all([render, shade, line, probe, tile].map(async (module) => module.getCompilationInfo()));
  const messages = info.flatMap((entry) =>
    entry.messages.map((message) => `${message.type} ${message.lineNum}:${message.linePos} ${message.message}`),
  );
  if (info.some((entry) => entry.messages.some((message) => message.type === 'error'))) {
    throw new Error(`The bench WGSL does not compile:\n${messages.join('\n')}`);
  }
  const { fragment } = shaderStage;
  const vertexFragment = shaderStage.vertex | fragment;
  const main = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: vertexFragment, buffer: { type: 'uniform' } },
      {
        binding: 1,
        visibility: vertexFragment,
        buffer: { type: 'read-only-storage' },
      },
      {
        binding: 2,
        visibility: vertexFragment,
        buffer: { type: 'read-only-storage' },
      },
      { binding: 3, visibility: vertexFragment, buffer: { type: 'uniform' } },
    ],
  });
  const count = device.createBindGroupLayout({
    entries: [{ binding: 0, visibility: fragment, buffer: { type: 'storage' } }],
  });
  const shadeLayout = device.createBindGroupLayout({
    entries: [
      {
        binding: 0,
        visibility: fragment,
        texture: { sampleType: 'unfilterable-float' },
      },
      { binding: 1, visibility: fragment, texture: { sampleType: 'uint' } },
      {
        binding: 2,
        visibility: fragment,
        buffer: { type: 'read-only-storage' },
      },
      {
        binding: 3,
        visibility: fragment,
        buffer: { type: 'read-only-storage' },
      },
      { binding: 4, visibility: fragment, buffer: { type: 'uniform' } },
    ],
  });
  const lineLayout = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: vertexFragment, buffer: { type: 'uniform' } },
      {
        binding: 1,
        visibility: vertexFragment,
        buffer: { type: 'read-only-storage' },
      },
      {
        binding: 2,
        visibility: vertexFragment,
        buffer: { type: 'read-only-storage' },
      },
      {
        binding: 3,
        visibility: fragment,
        texture: { sampleType: 'unfilterable-float' },
      },
      { binding: 4, visibility: vertexFragment, buffer: { type: 'uniform' } },
      { binding: 5, visibility: vertexFragment, buffer: { type: 'uniform' } },
    ],
  });
  const probeLayout = device.createBindGroupLayout({
    entries: [
      {
        binding: 0,
        visibility: shaderStage.compute,
        buffer: { type: 'read-only-storage' },
      },
      {
        binding: 1,
        visibility: shaderStage.compute,
        buffer: { type: 'storage' },
      },
    ],
  });
  const { compute } = shaderStage;
  const tileBin = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: compute, buffer: { type: 'uniform' } },
      { binding: 1, visibility: compute, buffer: { type: 'read-only-storage' } },
      { binding: 2, visibility: compute, buffer: { type: 'read-only-storage' } },
      { binding: 3, visibility: compute, buffer: { type: 'storage' } },
    ],
  });
  const tileRead = device.createBindGroupLayout({
    entries: [{ binding: 1, visibility: fragment, buffer: { type: 'read-only-storage' } }],
  });
  const tileBinPipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [tileBin] });
  const mainPipelineLayout = device.createPipelineLayout({
    bindGroupLayouts: [main],
  });
  const countPipelineLayout = device.createPipelineLayout({
    bindGroupLayouts: [main, count],
  });
  const meshVertex: GpuDescriptor = {
    module: render,
    entryPoint: 'vsM',
    buffers: [
      {
        arrayStride: 32,
        attributes: [
          { shaderLocation: 0, offset: 0, format: 'float32x3' },
          { shaderLocation: 1, offset: 12, format: 'float32x3' },
          { shaderLocation: 2, offset: 24, format: 'uint32' },
          { shaderLocation: 3, offset: 28, format: 'uint32' },
        ],
      },
    ],
  };
  const make = async (
    vertexEntry: string,
    fragmentEntry: string,
    options: {
      vertex?: GpuDescriptor;
      cull?: GpuCullMode;
      count?: boolean;
      constants?: Record<string, number>;
    } = {},
  ): Promise<GpuRenderPipeline> =>
    device.createRenderPipelineAsync({
      layout: options.count ? countPipelineLayout : mainPipelineLayout,
      vertex: options.vertex ?? {
        module: render,
        entryPoint: vertexEntry,
        constants: options.constants,
      },
      fragment: {
        module: render,
        entryPoint: fragmentEntry,
        targets: options.count ? [] : gbufferTargets,
        constants: options.constants,
      },
      primitive: {
        topology: 'triangle-list',
        cullMode: options.cull ?? 'front',
      },
      depthStencil: options.count ? depthAlways : depthWrite,
    });
  const blend: GpuDescriptor = {
    color: {
      srcFactor: 'src-alpha',
      dstFactor: 'one-minus-src-alpha',
      operation: 'add',
    },
    alpha: {
      srcFactor: 'one',
      dstFactor: 'one-minus-src-alpha',
      operation: 'add',
    },
  };
  const [
    analytic,
    newton,
    mesh,
    analyticCount,
    newtonCount,
    meshCount,
    cap,
    hierarchy,
    shadePipeline,
    linePipeline,
    tilesPipeline,
    binFaces,
    binSort,
  ] = await Promise.all([
    make('vsA', 'fsA'),
    make('vsB', 'fsB'),
    make('vsM', 'fsM', { vertex: meshVertex, cull: 'none' }),
    make('vsA', 'fsAc', { count: true }),
    make('vsB', 'fsBc', { count: true }),
    make('vsM', 'fsMc', { vertex: meshVertex, cull: 'none', count: true }),
    device.createRenderPipelineAsync({
      layout: countPipelineLayout,
      vertex: { module: render, entryPoint: 'vsF' },
      fragment: {
        module: render,
        entryPoint: 'fsCap',
        targets: gbufferTargets,
      },
      primitive: { topology: 'triangle-list' },
      depthStencil: depthWrite,
    }),
    device.createRenderPipelineAsync({
      layout: mainPipelineLayout,
      vertex: { module: render, entryPoint: 'vsF' },
      fragment: { module: render, entryPoint: 'fsH', targets: gbufferTargets },
      primitive: { topology: 'triangle-list' },
      depthStencil: depthWrite,
    }),
    device.createRenderPipelineAsync({
      layout: device.createPipelineLayout({ bindGroupLayouts: [shadeLayout] }),
      vertex: { module: shade, entryPoint: 'vsS' },
      fragment: {
        module: shade,
        entryPoint: 'fsS',
        targets: [{ format: 'rgba8unorm' }, { format: 'r32uint' }],
      },
      primitive: { topology: 'triangle-list' },
    }),
    device.createRenderPipelineAsync({
      layout: device.createPipelineLayout({ bindGroupLayouts: [lineLayout] }),
      vertex: { module: line, entryPoint: 'vsL' },
      fragment: {
        module: line,
        entryPoint: 'fsL',
        targets: [{ format: 'rgba8unorm', blend }],
      },
      primitive: { topology: 'triangle-list' },
    }),
    device.createRenderPipelineAsync({
      layout: device.createPipelineLayout({ bindGroupLayouts: [main, tileRead] }),
      vertex: { module: render, entryPoint: 'vsF' },
      fragment: { module: render, entryPoint: 'fsT', targets: gbufferTargets },
      primitive: { topology: 'triangle-list' },
      depthStencil: depthWrite,
    }),
    device.createComputePipelineAsync({
      layout: tileBinPipelineLayout,
      compute: { module: tile, entryPoint: 'binFaces' },
    }),
    device.createComputePipelineAsync({
      layout: tileBinPipelineLayout,
      compute: { module: tile, entryPoint: 'binSort' },
    }),
  ]);
  const gridPipelines = await Promise.all(
    gridRungs.map(async (size) => make('vsG', 'fsG', { cull: 'none', constants: { gridN: size } })),
  );
  const probePipeline = await device.createComputePipelineAsync({
    layout: device.createPipelineLayout({ bindGroupLayouts: [probeLayout] }),
    compute: { module: probe, entryPoint: 'probe' },
  });
  return {
    pipelines: {
      analytic,
      newton,
      mesh,
      analyticCount,
      newtonCount,
      meshCount,
      cap,
      hierarchy,
      tiles: tilesPipeline,
      binFaces,
      binSort,
      grids: new Map(gridRungs.map((size, index) => [size, gridPipelines[index]!])),
      shade: shadePipeline,
      line: linePipeline,
      probe: probePipeline,
      layouts: {
        main,
        count,
        shade: shadeLayout,
        line: lineLayout,
        probe: probeLayout,
        tileBin,
        tileRead,
      },
    },
    messages,
    modules: 5,
    pipelineCount: 13 + gridRungs.length + 1,
  };
};

/**
 * Open the adapter, create every module and pipeline (twice, on two devices, for H5's cold and cached times), and
 * return the host.
 *
 * @param options - Adapter preference.
 * @returns The host.
 */
// oxlint-disable-next-line max-lines-per-function, max-statements -- The host's state lives in one closure, as S7's page.
export const createBenchHost = async (
  options: {
    powerPreference?: GpuPowerPreference;
    /** False on a host made after a device loss or on a resumed run, whose H5 is already measured: one device, not two. */
    measureCached?: boolean;
    /** How long a submission may take to answer before the device is given up as lost. */
    hungMilliseconds?: number;
  } = {},
): Promise<BenchHost> => {
  const gpu = navigatorGpu();
  if (!gpu) {
    throw new Error('This browser has no WebGPU');
  }
  const adapter = await gpu.requestAdapter({
    powerPreference: options.powerPreference ?? 'high-performance',
  });
  if (!adapter) {
    throw new Error('No WebGPU adapter');
  }
  const timestampQuery = adapter.features.has('timestamp-query');
  const requiredFeatures: string[] = timestampQuery ? ['timestamp-query'] : [];
  const requiredLimits = {
    maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
    maxBufferSize: adapter.limits.maxBufferSize,
  };

  // H5, cold: the first device in this page compiles every module and pipeline.
  const coldStart = performance.now();
  const device = await adapter.requestDevice({
    requiredFeatures,
    requiredLimits,
  });
  const counts: Record<string, number> = {};
  const errors: string[] = [];
  const target = device as unknown as Record<string, (...parameters: unknown[]) => unknown>;
  for (const name of countedCreations) {
    const original = target[name]!.bind(device);
    target[name] = (...parameters: unknown[]): unknown => {
      counts[name] = (counts[name] ?? 0) + 1;
      return original(...parameters);
    };
  }
  let lost: DeviceLostError | undefined;
  let isDestroyed = false;
  const watchLoss = async (): Promise<DeviceLostError> => {
    const { reason, message } = await device.lost;
    lost ??= new DeviceLostError(reason, message);
    return lost;
  };
  const loss = watchLoss();
  const hungMilliseconds = options.hungMilliseconds ?? hardwareBounds.hungMilliseconds;
  let isHanging = false;
  /**
   * Waits for the GPU to answer: work done, or a buffer mapped. A submission can hang with no device loss, and its
   * promise then never settles, so after a while the device is destroyed and the wait fails as a lost device does.
   */
  const answered = async (answer: Promise<undefined>): Promise<void> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const hung = new Promise<'hung'>((resolve) => {
      timer = setTimeout(resolve, hungMilliseconds, 'hung');
    });
    // A race of the timer alone is a wait nothing answers.
    const first = await Promise.race(isHanging ? [hung] : [answer, hung]).finally(() => {
      clearTimeout(timer);
    });
    if (first === 'hung') {
      lost ??= new DeviceLostError('hung', `the GPU did not answer a submission in ${hungMilliseconds / 1000} s`);
      device.destroy();
      throw lost;
    }
  };
  const idle = async (): Promise<void> => answered(device.queue.onSubmittedWorkDone());
  device.addEventListener('uncapturederror', (event) => {
    // What a lost device reports follows from the loss, which is recorded as itself.
    if (!lost) {
      errors.push(event.error.message);
    }
  });
  /** Runs one operation; a device lost during it rejects with {@link DeviceLostError}, whatever the operation does. */
  const guarded = async <T>(operation: () => Promise<T>): Promise<T> => {
    const settled = async (): Promise<{ value: T } | { error: unknown }> => {
      try {
        return { value: await operation() };
      } catch (error) {
        return { error };
      }
    };
    const givenUp = async (): Promise<{ error: unknown }> => ({ error: await loss });
    const first = await Promise.race([settled(), givenUp()]);
    if ('error' in first) {
      // A failed map is often the first sign: give the loss a moment to say so.
      await Promise.race([loss, pause(250)]);
      throw lost ?? first.error;
    }
    if (lost) {
      throw lost;
    }
    return first.value;
  };
  const created = await createPipelines(device);
  const coldMilliseconds = performance.now() - coldStart;
  let cachedMilliseconds = 0;
  if (options.measureCached ?? true) {
    // H5, cached: a second device compiles the same text; what the driver's caches keep shows as a shorter time.
    // An adapter gives one device; the second comes from a fresh adapter of the same request. Both times start after
    // their adapter is granted, so they measure the same work.
    const secondAdapter = await gpu.requestAdapter({
      powerPreference: options.powerPreference ?? 'high-performance',
    });
    if (!secondAdapter) {
      throw new Error('No second WebGPU adapter for the cached start-up time');
    }
    const cachedStart = performance.now();
    const second = await secondAdapter.requestDevice({
      requiredFeatures,
      requiredLimits,
    });
    await createPipelines(second);
    cachedMilliseconds = performance.now() - cachedStart;
    second.destroy();
  }
  const shipped = await createShippedPrograms(
    device,
    { color: gbufferTargets, depth: depthWrite, countDepth: depthAlways, count: created.pipelines.layouts.count },
    {
      maxStorageBufferBindingSize: requiredLimits.maxStorageBufferBindingSize,
      maxBufferSize: requiredLimits.maxBufferSize,
      maxStorageBuffersPerShaderStage: adapter.limits.maxStorageBuffersPerShaderStage,
      maxStorageBuffersInVertexStage: adapter.limits.maxStorageBuffersInVertexStage,
      maxStorageBuffersInFragmentStage: adapter.limits.maxStorageBuffersInFragmentStage,
    },
  );

  const { pipelines } = created;
  const uniform = bufferUsage.uniform | bufferUsage.copyDst;
  const storage = bufferUsage.storage | bufferUsage.copyDst;
  const cameraBuffer = device.createBuffer({ size: 256, usage: uniform });
  const sectionBuffer = device.createBuffer({
    size: 16 + 128 + 128,
    usage: uniform,
  });
  const shadeParameters = device.createBuffer({ size: 32, usage: uniform });
  const lineParameters = device.createBuffer({ size: 32, usage: uniform });
  device.queue.writeBuffer(lineParameters, 0, new Float32Array([1, 0, 2, 0, 0.13, 0.14, 0.17, 1]));
  const querySet = timestampQuery ? device.createQuerySet({ type: 'timestamp', count: 2 }) : undefined;
  const queryResolve = device.createBuffer({
    size: 16,
    usage: bufferUsage.queryResolve | bufferUsage.copySrc,
  });
  const queryRead = device.createBuffer({
    size: 16,
    usage: bufferUsage.mapRead | bufferUsage.copyDst,
  });

  let wordBuffer: GpuBuffer | undefined;
  let wordCapacity = 0;
  let transformBuffer: GpuBuffer | undefined;
  let transformCapacity = 0;
  let parts = 1;
  let mainBindGroup: GpuBindGroup | undefined;
  let countBuffer: GpuBuffer | undefined;
  let countBindGroup: GpuBindGroup | undefined;
  let tileBuffer: GpuBuffer | undefined;
  let tileBytes = 0;
  let tileReadGroup: GpuBindGroup | undefined;
  let section: SectionPiece[] = [];
  let table: { faces: number; proxies: number; patches: number } | undefined;
  let mesh:
    | {
        vertices: GpuBuffer;
        indices: GpuBuffer;
        indexCount: number;
        vertexBytes: number;
        indexBytes: number;
      }
    | undefined;
  const scenes = new Map<'table' | 'mesh', SceneBuffers>();
  const shadeBindGroups = new Map<string, GpuBindGroup>();
  let targets: Targets | undefined;

  const writeSection = (): void => {
    const data = new Float32Array(4 + 32 + 32);
    data.set([section.length, 1e-4, parts, section.length > 0 ? 1 : 0], 0);
    for (const [index, piece] of section.entries()) {
      data.set(piece.first, 4 + index * 4);
      data.set(piece.second ?? piece.first, 36 + index * 4);
    }
    device.queue.writeBuffer(sectionBuffer, 0, data);
  };

  const setParts = (count: number): void => {
    parts = count;
    if (!transformBuffer || count * 2 > transformCapacity) {
      transformCapacity = nextPowerOfTwo(Math.max(count * 2, 64));
      transformBuffer?.destroy();
      transformBuffer = device.createBuffer({
        size: transformCapacity * 64,
        usage: storage,
      });
      mainBindGroup = undefined;
      shadeBindGroups.clear();
    }
    // Identity model matrices and inverses: the fixtures carry no part transforms.
    const transforms = new Float32Array(count * 32);
    for (let matrix = 0; matrix < count * 2; matrix += 1) {
      for (let diagonal = 0; diagonal < 4; diagonal += 1) {
        transforms[matrix * 16 + diagonal * 5] = 1;
      }
    }
    device.queue.writeBuffer(transformBuffer, 0, transforms);
    writeSection();
  };
  setParts(1);

  const ensureWords = (count: number): void => {
    if (wordBuffer && count <= wordCapacity) {
      return;
    }
    wordCapacity = nextPowerOfTwo(Math.max(count, 1 << 16));
    wordBuffer?.destroy();
    wordBuffer = device.createBuffer({
      size: wordCapacity * 4,
      usage: storage,
    });
    mainBindGroup = undefined;
  };

  const bindGroup = (): GpuBindGroup => {
    mainBindGroup ??= device.createBindGroup({
      layout: pipelines.layouts.main,
      entries: [
        { binding: 0, resource: { buffer: cameraBuffer } },
        { binding: 1, resource: { buffer: wordBuffer! } },
        { binding: 2, resource: { buffer: transformBuffer! } },
        { binding: 3, resource: { buffer: sectionBuffer } },
      ],
    });
    return mainBindGroup;
  };

  const sceneBuffers = (
    {
      palette,
      facePalette,
      segments,
    }: {
      palette: Float32Array;
      facePalette: Uint32Array;
      segments: Float32Array;
    },
    previous: SceneBuffers | undefined,
  ): SceneBuffers => {
    for (const buffer of [previous?.palette, previous?.facePalette, previous?.segments]) {
      buffer?.destroy();
    }
    const make = (data: Float32Array | Uint32Array): GpuBuffer => {
      const buffer = device.createBuffer({
        size: nextPowerOfTwo(Math.max(data.byteLength, 256)),
        usage: storage,
      });
      if (data.byteLength > 0) {
        device.queue.writeBuffer(buffer, 0, data as Float32Array<ArrayBuffer>);
      }
      return buffer;
    };
    return {
      palette: make(palette),
      facePalette: make(facePalette),
      segments: make(segments),
      segmentCount: segments.length / 8,
    };
  };

  const getTargets = (width: number, height: number): Targets => {
    if (targets?.width === width && targets.height === height) {
      return targets;
    }
    for (const texture of [targets?.gbuffer, targets?.id, targets?.depth, targets?.shaded, targets?.flags]) {
      texture?.destroy();
    }
    const usage = textureUsage.renderAttachment | textureUsage.textureBinding | textureUsage.copySrc;
    targets = {
      width,
      height,
      gbuffer: device.createTexture({
        size: [width, height],
        format: 'rgba32float',
        usage,
      }),
      id: device.createTexture({
        size: [width, height],
        format: 'r32uint',
        usage,
      }),
      depth: device.createTexture({
        size: [width, height],
        format: 'depth32float',
        usage: textureUsage.renderAttachment,
      }),
      shaded: device.createTexture({
        size: [width, height],
        format: 'rgba8unorm',
        usage,
      }),
      flags: device.createTexture({
        size: [width, height],
        format: 'r32uint',
        usage,
      }),
    };
    shadeBindGroups.clear();
    return targets;
  };

  const shadeGroups = (which: 'table' | 'mesh', current: Targets): { shade: GpuBindGroup; line: GpuBindGroup } => {
    const key = `${which}|${current.width}x${current.height}`;
    const scene = scenes.get(which)!;
    let shade = shadeBindGroups.get(`${key}|shade`);
    let line = shadeBindGroups.get(`${key}|line`);
    if (!shade || !line) {
      shade = device.createBindGroup({
        layout: pipelines.layouts.shade,
        entries: [
          { binding: 0, resource: current.gbuffer.createView() },
          { binding: 1, resource: current.id.createView() },
          { binding: 2, resource: { buffer: scene.palette } },
          { binding: 3, resource: { buffer: scene.facePalette } },
          { binding: 4, resource: { buffer: shadeParameters } },
        ],
      });
      line = device.createBindGroup({
        layout: pipelines.layouts.line,
        entries: [
          { binding: 0, resource: { buffer: cameraBuffer } },
          { binding: 1, resource: { buffer: transformBuffer! } },
          { binding: 2, resource: { buffer: scene.segments } },
          { binding: 3, resource: current.gbuffer.createView() },
          { binding: 4, resource: { buffer: sectionBuffer } },
          { binding: 5, resource: { buffer: lineParameters } },
        ],
      });
      shadeBindGroups.set(`${key}|shade`, shade);
      shadeBindGroups.set(`${key}|line`, line);
    }
    return { shade, line };
  };

  const ensureCounts = (width: number, height: number): void => {
    const bytes = width * height * Math.max(parts, 1) * 4;
    if (countBuffer && countBuffer.size >= bytes) {
      return;
    }
    // The whole buffer is bound: refuse what the adapter cannot bind, and round up only within its limit.
    const limit = requiredLimits.maxStorageBufferBindingSize;
    if (bytes > limit) {
      throw new CapsTooLargeError(bytes, limit);
    }
    countBuffer?.destroy();
    countBuffer = device.createBuffer({
      size: Math.min(nextPowerOfTwo(bytes), Math.floor(limit / 4) * 4),
      usage: storage,
    });
    countBindGroup = device.createBindGroup({
      layout: pipelines.layouts.count,
      entries: [{ binding: 0, resource: { buffer: countBuffer } }],
    });
  };

  /** The tile-list buffer for a drawing size, its header written; returns the tile count. */
  const ensureTiles = (width: number, height: number): number => {
    const tilesX = Math.ceil(width / tileLists.size);
    const tilesY = Math.ceil(height / tileLists.size);
    const tiles = tilesX * tilesY;
    const bytes = (4 + tiles + 2 * tiles * tileLists.capacity) * 4;
    if (!tileBuffer || tileBytes < bytes) {
      tileBuffer?.destroy();
      tileBytes = nextPowerOfTwo(bytes);
      tileBuffer = device.createBuffer({ size: tileBytes, usage: storage | bufferUsage.copySrc });
      tileReadGroup = device.createBindGroup({
        layout: pipelines.layouts.tileRead,
        entries: [{ binding: 1, resource: { buffer: tileBuffer } }],
      });
    }
    device.queue.writeBuffer(tileBuffer, 0, new Uint32Array([tilesX, tilesY, tileLists.capacity, 0]));
    return tiles;
  };

  /** Clear the counts, bin every analytic face and sort each list: two compute passes. */
  const encodeBinning = (
    encoder: GpuCommandEncoder,
    tiles: number,
    { timed, endTimed }: { timed: boolean; endTimed: boolean },
  ): void => {
    if (!table) {
      throw new Error('No table loaded');
    }
    encoder.clearBuffer(tileBuffer!, 16, tiles * 4);
    const group = device.createBindGroup({
      layout: pipelines.layouts.tileBin,
      entries: [
        { binding: 0, resource: { buffer: cameraBuffer } },
        { binding: 1, resource: { buffer: wordBuffer! } },
        { binding: 2, resource: { buffer: transformBuffer! } },
        { binding: 3, resource: { buffer: tileBuffer! } },
      ],
    });
    const binPass = encoder.beginComputePass({
      timestampWrites: querySet && timed ? { querySet, beginningOfPassWriteIndex: 0 } : undefined,
    });
    binPass.setPipeline(pipelines.binFaces);
    binPass.setBindGroup(0, group);
    binPass.dispatchWorkgroups(Math.ceil(Math.max(table.faces, 1) / 64));
    binPass.end();
    const sortPass = encoder.beginComputePass({
      timestampWrites: querySet && endTimed ? { querySet, endOfPassWriteIndex: 1 } : undefined,
    });
    sortPass.setPipeline(pipelines.binSort);
    sortPass.setBindGroup(0, group);
    sortPass.dispatchWorkgroups(Math.ceil(tiles / 64));
    sortPass.end();
  };

  const drawTable = (
    pass: GpuRenderPassEncoder,
    technique: TableTechnique,
    which: 'draw' | 'check' | 'count',
  ): void => {
    if (!table) {
      throw new Error('No table loaded');
    }
    if (technique.analytic === 'shipped') {
      // Behind a cut a `check` frame is the cut's own: the drawn points are for A2, whose views have none.
      const whole = which === 'check' ? 'check' : 'plain';
      const nearest = section.length > 0 ? 'cut' : whole;
      shipped.draw(pass, which === 'count' ? 'count' : nearest);
      return;
    }
    if (which === 'count') {
      // Crossing counts of the bench's own programs always use the per-face proxies: the hierarchy trace keeps the nearest hit only.
      pass.setPipeline(pipelines.analyticCount);
      pass.draw(36, table.faces);
      if (table.proxies > 0) {
        pass.setPipeline(pipelines.newtonCount);
        pass.draw(36, table.proxies);
      }
      return;
    }
    if (technique.analytic === 'hierarchy') {
      pass.setPipeline(pipelines.hierarchy);
      pass.draw(3);
    } else if (technique.analytic === 'tiles') {
      pass.setPipeline(pipelines.tiles);
      pass.setBindGroup(1, tileReadGroup);
      pass.draw(3);
    } else {
      pass.setPipeline(pipelines.analytic);
      pass.draw(36, table.faces);
    }
    if (technique.freeform === 'grid' && table.patches > 0) {
      const size = technique.gridSize ?? 16;
      pass.setPipeline(pipelines.grids.get(size)!);
      pass.draw(6 * size * size, table.patches);
    } else if (table.proxies > 0) {
      pass.setPipeline(pipelines.newton);
      pass.draw(36, table.proxies);
    }
  };

  const drawMesh = (pass: GpuRenderPassEncoder, counting: boolean): void => {
    if (!mesh) {
      throw new Error('No mesh loaded');
    }
    pass.setPipeline(counting ? pipelines.meshCount : pipelines.mesh);
    pass.setVertexBuffer(0, mesh.vertices);
    pass.setIndexBuffer(mesh.indices, 'uint32');
    pass.drawIndexed(mesh.indexCount);
  };

  // oxlint-disable-next-line max-lines-per-function -- The frame's passes, in order.
  const encodeFrame = (
    which: 'table' | 'mesh',
    current: Targets,
    {
      technique,
      caps,
      edges,
      check,
      band,
      bands,
    }: {
      technique: TableTechnique;
      caps: boolean;
      edges: boolean;
      check: boolean;
      band: number;
      bands: number;
    },
  ): GpuCommandBuffer => {
    const encoder = device.createCommandEncoder();
    // Each submission of a frame in bands is timed from its first pass to its last; the last band also shades.
    const isFirst = band === 0;
    const isLast = band === bands - 1;
    const top = Math.floor((current.height * band) / bands);
    const bottom = Math.floor((current.height * (band + 1)) / bands);
    const clip = (pass: GpuRenderPassEncoder): void => {
      if (bands > 1) {
        pass.setScissorRect(0, top, current.width, bottom - top);
      }
    };
    const loadOp = isFirst ? 'clear' : 'load';
    const hasCaps = caps && section.length > 0;
    // The tile walk bins in the same frame (a camera move or an edit rebins), and the frame's time starts there.
    const binned = isFirst && which === 'table' && technique.analytic === 'tiles';
    if (binned) {
      encodeBinning(encoder, ensureTiles(current.width, current.height), { timed: true, endTimed: false });
    }
    const gbufferPass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: current.gbuffer.createView(),
          loadOp,
          storeOp: 'store',
          clearValue: [0, 0, 0, 0],
        },
        {
          view: current.id.createView(),
          loadOp,
          storeOp: 'store',
          clearValue: [0, 0, 0, 0],
        },
      ],
      depthStencilAttachment: {
        view: current.depth.createView(),
        depthLoadOp: loadOp,
        depthClearValue: 1,
        depthStoreOp: 'store',
      },
      timestampWrites:
        querySet && (!binned || (!isLast && !hasCaps))
          ? {
              querySet,
              ...(binned ? {} : { beginningOfPassWriteIndex: 0 }),
              ...(isLast || hasCaps ? {} : { endOfPassWriteIndex: 1 }),
            }
          : undefined,
    });
    clip(gbufferPass);
    gbufferPass.setBindGroup(0, bindGroup());
    if (which === 'table') {
      drawTable(gbufferPass, technique, check ? 'check' : 'draw');
    } else {
      drawMesh(gbufferPass, false);
    }
    gbufferPass.end();
    if (hasCaps) {
      if (isFirst) {
        encoder.clearBuffer(countBuffer!);
      }
      const countPass = encoder.beginRenderPass({
        colorAttachments: [],
        depthStencilAttachment: {
          view: current.depth.createView(),
          depthLoadOp: 'load',
          depthStoreOp: 'store',
        },
      });
      clip(countPass);
      countPass.setBindGroup(0, bindGroup());
      countPass.setBindGroup(1, countBindGroup);
      if (which === 'table') {
        drawTable(countPass, technique, 'count');
      } else {
        drawMesh(countPass, true);
      }
      countPass.end();
      const resolvePass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: current.gbuffer.createView(),
            loadOp: 'load',
            storeOp: 'store',
          },
          { view: current.id.createView(), loadOp: 'load', storeOp: 'store' },
        ],
        depthStencilAttachment: {
          view: current.depth.createView(),
          depthLoadOp: 'load',
          depthStoreOp: 'store',
        },
        timestampWrites: querySet && !isLast ? { querySet, endOfPassWriteIndex: 1 } : undefined,
      });
      clip(resolvePass);
      resolvePass.setBindGroup(0, bindGroup());
      resolvePass.setBindGroup(1, countBindGroup);
      resolvePass.setPipeline(pipelines.cap);
      resolvePass.draw(3);
      resolvePass.end();
    }
    const finish = (): GpuCommandBuffer => {
      if (querySet) {
        encoder.resolveQuerySet(querySet, 0, 2, queryResolve, 0);
        encoder.copyBufferToBuffer(queryResolve, 0, queryRead, 0, 16);
      }
      return encoder.finish();
    };
    if (!isLast) {
      return finish();
    }
    const groups = shadeGroups(which, current);
    const scene = scenes.get(which)!;
    const drawLines = edges && scene.segmentCount > 0;
    const shadePass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: current.shaded.createView(),
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: [1, 1, 1, 1],
        },
        {
          view: current.flags.createView(),
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: [0, 0, 0, 0],
        },
      ],
      timestampWrites: querySet && !drawLines ? { querySet, endOfPassWriteIndex: 1 } : undefined,
    });
    shadePass.setPipeline(pipelines.shade);
    shadePass.setBindGroup(0, groups.shade);
    shadePass.draw(3);
    shadePass.end();
    if (drawLines) {
      const linePass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: current.shaded.createView(),
            loadOp: 'load',
            storeOp: 'store',
          },
        ],
        timestampWrites: querySet ? { querySet, endOfPassWriteIndex: 1 } : undefined,
      });
      linePass.setPipeline(pipelines.line);
      linePass.setBindGroup(0, groups.line);
      linePass.draw(6, scene.segmentCount);
      linePass.end();
    }
    return finish();
  };

  /** Submits one command buffer and waits for it: its GPU time, where the adapter has timestamps, and submit to done. */
  const submitTimed = async (commands: GpuCommandBuffer): Promise<FrameTiming> => {
    const started = performance.now();
    device.queue.submit([commands]);
    await idle();
    const submittedMilliseconds = performance.now() - started;
    let gpuMilliseconds: number | undefined;
    if (querySet) {
      await answered(queryRead.mapAsync(mapMode.read));
      const [begin, end] = new BigUint64Array(queryRead.getMappedRange());
      queryRead.unmap();
      // A driver may report 0 or a reversed pair for a disjoint interval: that sample is not a time.
      gpuMilliseconds = begin !== undefined && end !== undefined && end > begin ? Number(end - begin) / 1e6 : undefined;
    }
    return {
      gpuMilliseconds,
      submittedMilliseconds,
      longestSubmissionMilliseconds: submittedMilliseconds,
      submissions: 1,
    };
  };

  const readBuffer = async (texture: GpuTexture, bytesPerPixel: number, current: Targets): Promise<ArrayBuffer> => {
    const bytesPerRow = Math.ceil((current.width * bytesPerPixel) / 256) * 256;
    const buffer = device.createBuffer({
      size: bytesPerRow * current.height,
      usage: bufferUsage.mapRead | bufferUsage.copyDst,
    });
    const encoder = device.createCommandEncoder();
    encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow }, [current.width, current.height]);
    device.queue.submit([encoder.finish()]);
    await answered(buffer.mapAsync(mapMode.read));
    const mapped = new Uint8Array(buffer.getMappedRange());
    const rowBytes = current.width * bytesPerPixel;
    const packed = new Uint8Array(rowBytes * current.height);
    for (let row = 0; row < current.height; row += 1) {
      packed.set(mapped.subarray(row * bytesPerRow, row * bytesPerRow + rowBytes), row * rowBytes);
    }
    buffer.unmap();
    buffer.destroy();
    return packed.buffer;
  };

  const startup: HostStartup = {
    adapter: {
      vendor: adapter.info.vendor,
      architecture: adapter.info.architecture,
      device: adapter.info.device,
      description: adapter.info.description,
    },
    features: [...adapter.features].map(String).toSorted(),
    limits: Object.fromEntries([
      ...gpuLimitNames.map((name) => [name, adapter.limits[name]] as const),
      ...optionalGpuLimitNames.flatMap((name) => {
        const value = adapter.limits[name];
        return typeof value === 'number' ? [[name, value] as const] : [];
      }),
    ]),
    timestampQuery,
    compilationMessages: created.messages,
    modules: created.modules,
    pipelines: created.pipelineCount,
    coldMilliseconds,
    cachedMilliseconds,
    shipped: { modules: shipped.modules, pipelines: shipped.pipelines, milliseconds: shipped.milliseconds },
    wgslBytes: {
      render: renderWgsl.length,
      shade: shadeWgsl.length,
      line: lineWgsl.length,
      probe: atan2ProbeWgsl.length,
      tile: tileWgsl.length,
    },
  };

  const host: BenchHost = {
    startup,
    counts: () => ({ ...counts }),
    errors: () => [...errors],
    loss: () => lost,
    async loadTable(bytes) {
      const packed = packTable(bytes);
      const started = performance.now();
      ensureWords(packed.words.length);
      device.queue.writeBuffer(wordBuffer!, 0, packed.words as Uint32Array<ArrayBuffer>);
      table = {
        faces: packed.info.faces,
        proxies: packed.info.proxies,
        patches: packed.info.patches,
      };
      if (packed.info.parts !== parts) {
        setParts(packed.info.parts);
      }
      const scene = tableSceneData(packed);
      scenes.set('table', sceneBuffers(scene, scenes.get('table')));
      shadeBindGroups.clear();
      await idle();
      return { packed, uploadMilliseconds: performance.now() - started };
    },
    async loadShipped(bytes) {
      const packed = shipped.load(bytes, cameraBuffer, sectionBuffer);
      await idle();
      return packed;
    },
    async loadMesh(baseline) {
      const started = performance.now();
      if (!mesh || mesh.vertexBytes < baseline.vertices.byteLength || mesh.indexBytes < baseline.indices.byteLength) {
        mesh?.vertices.destroy();
        mesh?.indices.destroy();
        const vertexBytes = nextPowerOfTwo(Math.max(baseline.vertices.byteLength, 1 << 16));
        const indexBytes = nextPowerOfTwo(Math.max(baseline.indices.byteLength, 1 << 16));
        mesh = {
          vertices: device.createBuffer({
            size: vertexBytes,
            usage: bufferUsage.vertex | bufferUsage.copyDst,
          }),
          indices: device.createBuffer({
            size: indexBytes,
            usage: bufferUsage.index | bufferUsage.copyDst,
          }),
          indexCount: 0,
          vertexBytes,
          indexBytes,
        };
      }
      device.queue.writeBuffer(mesh.vertices, 0, baseline.vertices);
      device.queue.writeBuffer(mesh.indices, 0, baseline.indices);
      mesh.indexCount = baseline.indices.length;
      if (baseline.parts > parts) {
        setParts(baseline.parts);
      }
      scenes.set('mesh', sceneBuffers(baseline, scenes.get('mesh')));
      shadeBindGroups.clear();
      await idle();
      return { uploadMilliseconds: performance.now() - started };
    },
    setSection(pieces) {
      section = pieces.slice(0, 8);
      writeSection();
    },
    async frame(which, view, frameOptions = {}) {
      const current = getTargets(view.width, view.height);
      device.queue.writeBuffer(cameraBuffer, 0, cameraData(view));
      const tanY = Math.tan((30 * Math.PI) / 180 / 2);
      const shadeData = new Uint32Array(8);
      // Mode: id-change lines (1) and palette colour (4), the S6 look.
      shadeData.set([1 | 4, parts, 0, 0]);
      shadeData.set(new Uint32Array(new Float32Array([view.width, view.height, tanY, 0]).buffer), 4);
      device.queue.writeBuffer(shadeParameters, 0, shadeData);
      const caps = frameOptions.caps ?? false;
      if (caps) {
        ensureCounts(view.width, view.height);
      }
      // A sliver is the first of as many bands as there are rows.
      const sliver = frameOptions.sliver ?? false;
      const bands = sliver ? view.height : Math.max(1, Math.min(frameOptions.bands ?? 1, view.height));
      const drawn = sliver ? 1 : bands;
      const total = {
        gpuMilliseconds: 0 as number | undefined,
        submittedMilliseconds: 0,
        longestSubmissionMilliseconds: 0,
        submissions: drawn,
      };
      for (let band = 0; band < drawn; band += 1) {
        const timed = await submitTimed(
          encodeFrame(which, current, {
            technique: frameOptions.technique ?? {
              analytic: 'proxy',
              freeform: 'newton',
            },
            caps,
            edges: frameOptions.edges ?? false,
            check: frameOptions.check ?? false,
            band,
            bands,
          }),
        );
        total.gpuMilliseconds =
          total.gpuMilliseconds === undefined || timed.gpuMilliseconds === undefined
            ? undefined
            : total.gpuMilliseconds + timed.gpuMilliseconds;
        total.submittedMilliseconds += timed.submittedMilliseconds;
        total.longestSubmissionMilliseconds = Math.max(
          total.longestSubmissionMilliseconds,
          timed.submittedMilliseconds,
        );
        if (band < drawn - 1) {
          // Another program's frame gets in between two bands; the wait is in no band's time.
          await pause(0);
        }
      }
      return total;
    },
    async readback(view) {
      const current = getTargets(view.width, view.height);
      const gbuffer = new Float32Array(await readBuffer(current.gbuffer, 16, current));
      const distance = new Float32Array(current.width * current.height);
      const drawn = new Float32Array(distance.length * 3);
      for (let index = 0; index < distance.length; index += 1) {
        distance[index] = gbuffer[index * 4]!;
        drawn.set(gbuffer.subarray(index * 4 + 1, index * 4 + 4), index * 3);
      }
      return {
        width: current.width,
        height: current.height,
        distance,
        drawn,
        id: new Uint32Array(await readBuffer(current.id, 4, current)),
        rgba: new Uint8ClampedArray(await readBuffer(current.shaded, 4, current)),
      };
    },
    async writeWords(first, words) {
      const started = performance.now();
      device.queue.writeBuffer(wordBuffer!, first * 4, words as Uint32Array<ArrayBuffer>);
      await idle();
      return performance.now() - started;
    },
    async probeAtan2(pairs) {
      const input = device.createBuffer({
        size: Math.max(pairs.length * 8, 16),
        usage: storage,
      });
      const output = device.createBuffer({
        size: Math.max(pairs.length * 8, 16),
        usage: bufferUsage.storage | bufferUsage.copySrc,
      });
      const read = device.createBuffer({
        size: Math.max(pairs.length * 8, 16),
        usage: bufferUsage.mapRead | bufferUsage.copyDst,
      });
      device.queue.writeBuffer(input, 0, Float32Array.from(pairs.flat()));
      const group = device.createBindGroup({
        layout: pipelines.layouts.probe,
        entries: [
          { binding: 0, resource: { buffer: input } },
          { binding: 1, resource: { buffer: output } },
        ],
      });
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipelines.probe);
      pass.setBindGroup(0, group);
      pass.dispatchWorkgroups(pairs.length);
      pass.end();
      encoder.copyBufferToBuffer(output, 0, read, 0, pairs.length * 8);
      device.queue.submit([encoder.finish()]);
      await answered(read.mapAsync(mapMode.read));
      const values = Float32Array.from(new Float32Array(read.getMappedRange()));
      read.unmap();
      for (const buffer of [input, output, read]) {
        buffer.destroy();
      }
      return pairs.map((_, index) => [values[index * 2]!, values[index * 2 + 1]!]);
    },
    async binTiles(view) {
      const current = getTargets(view.width, view.height);
      device.queue.writeBuffer(cameraBuffer, 0, cameraData(view));
      const tiles = ensureTiles(current.width, current.height);
      const countBytes = tiles * 4;
      const read = device.createBuffer({ size: countBytes, usage: bufferUsage.mapRead | bufferUsage.copyDst });
      const encoder = device.createCommandEncoder();
      encodeBinning(encoder, tiles, { timed: true, endTimed: true });
      if (querySet) {
        encoder.resolveQuerySet(querySet, 0, 2, queryResolve, 0);
        encoder.copyBufferToBuffer(queryResolve, 0, queryRead, 0, 16);
      }
      const timing = await submitTimed(encoder.finish());
      const copy = device.createCommandEncoder();
      copy.copyBufferToBuffer(tileBuffer!, 16, read, 0, countBytes);
      device.queue.submit([copy.finish()]);
      await answered(read.mapAsync(mapMode.read));
      const counts = Uint32Array.from(new Uint32Array(read.getMappedRange()));
      read.unmap();
      read.destroy();
      let filled = 0;
      let entries = 0;
      let maxEntries = 0;
      let overflowTiles = 0;
      for (const count of counts) {
        if (count > 0) {
          filled += 1;
          entries += count;
          maxEntries = Math.max(maxEntries, count);
        }
        overflowTiles += count > tileLists.capacity ? 1 : 0;
      }
      return {
        timing,
        tiles,
        capacity: tileLists.capacity,
        meanEntries: filled > 0 ? entries / filled : 0,
        maxEntries,
        emptyTiles: tiles - filled,
        overflowTiles,
      };
    },
    destroy() {
      if (!isDestroyed) {
        isDestroyed = true;
        device.destroy();
      }
    },
    loseDevice() {
      device.destroy();
    },
    hang() {
      isHanging = true;
    },
    raiseError() {
      // A buffer with no usage: a validation error, and no other effect.
      device.createBuffer({ size: 4, usage: 0 });
    },
  };
  return {
    ...host,
    loadTable: async (bytes) => guarded(async () => host.loadTable(bytes)),
    loadShipped: async (bytes) => guarded(async () => host.loadShipped(bytes)),
    loadMesh: async (baseline) => guarded(async () => host.loadMesh(baseline)),
    frame: async (...parameters) => guarded(async () => host.frame(...parameters)),
    readback: async (view) => guarded(async () => host.readback(view)),
    writeWords: async (first, words) => guarded(async () => host.writeWords(first, words)),
    probeAtan2: async (pairs) => guarded(async () => host.probeAtan2(pairs)),
    binTiles: async (view) => guarded(async () => host.binTiles(view)),
  };
};
