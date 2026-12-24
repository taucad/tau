/**
 * Hardware bench kit (W20): the part of WebGPU the bench host calls, typed here. The viewer's programs carry no
 * WebGPU globals (`@webgpu/types`), and declaring them for the bench would reach every viewer test, so the bench
 * names its own module-scoped types: the objects are the browser's, and descriptors are checked by the device at
 * run time (uncaptured errors fail A3).
 */

/** A descriptor the device validates (`GPU*Descriptor`, `GPU*State`). */
export type GpuDescriptor = Readonly<Record<string, unknown>>;

/** `GPUBufferUsage` flags (WebGPU § 5.1.2). */
export const bufferUsage = {
  mapRead: 0x1,
  copySrc: 0x4,
  copyDst: 0x8,
  index: 0x10,
  vertex: 0x20,
  uniform: 0x40,
  storage: 0x80,
  queryResolve: 0x2_00,
} as const;

/** `GPUTextureUsage` flags (WebGPU § 6.1.2). */
export const textureUsage = { copySrc: 0x1, textureBinding: 0x4, renderAttachment: 0x10 } as const;

/** `GPUShaderStage` flags (WebGPU § 8.1.1). */
export const shaderStage = { vertex: 0x1, fragment: 0x2, compute: 0x4 } as const;

/** `GPUMapMode` flags (WebGPU § 5.2). */
export const mapMode = { read: 0x1 } as const;

/** `GPUBuffer`. */
export type GpuBuffer = {
  readonly size: number;
  readonly mapAsync: (mode: number) => Promise<undefined>;
  readonly getMappedRange: () => ArrayBuffer;
  readonly unmap: () => void;
  readonly destroy: () => void;
};

/** `GPUTextureView`. */
export type GpuTextureView = { readonly label: string };

/** `GPUTexture`. */
export type GpuTexture = {
  readonly width: number;
  readonly height: number;
  readonly createView: (descriptor?: GpuDescriptor) => GpuTextureView;
  readonly destroy: () => void;
};

/** `GPUBindGroupLayout`, `GPUBindGroup`, `GPUPipelineLayout` and `GPUQuerySet`: handles the bench only passes on. */
export type GpuBindGroupLayout = { readonly label: string };
/** `GPUBindGroup`. */
export type GpuBindGroup = { readonly label: string };
/** `GPUPipelineLayout`. */
export type GpuPipelineLayout = { readonly label: string };
/** `GPUQuerySet`. */
export type GpuQuerySet = { readonly label: string; readonly destroy: () => void };
/** `GPURenderPipeline`. */
export type GpuRenderPipeline = { readonly label: string };
/** `GPUComputePipeline`. */
export type GpuComputePipeline = { readonly label: string };
/** `GPUCommandBuffer`. */
export type GpuCommandBuffer = { readonly label: string };

/** `GPUCompilationMessage`. */
export type GpuCompilationMessage = {
  readonly type: 'error' | 'warning' | 'info';
  readonly lineNum: number;
  readonly linePos: number;
  readonly message: string;
};

/** `GPUShaderModule`. */
export type GpuShaderModule = {
  readonly getCompilationInfo: () => Promise<{ readonly messages: readonly GpuCompilationMessage[] }>;
};

/** `GPUCullMode`. */
export type GpuCullMode = 'none' | 'front' | 'back';

/** `GPUPowerPreference`. */
export type GpuPowerPreference = 'low-power' | 'high-performance';

/** `GPURenderPassEncoder`. */
export type GpuRenderPassEncoder = {
  readonly setPipeline: (pipeline: GpuRenderPipeline) => void;
  readonly setBindGroup: (index: number, group: GpuBindGroup | undefined) => void;
  readonly setVertexBuffer: (slot: number, buffer: GpuBuffer) => void;
  readonly setIndexBuffer: (buffer: GpuBuffer, format: 'uint16' | 'uint32') => void;
  readonly draw: (vertexCount: number, instanceCount?: number) => void;
  // The browser's positional signature: base vertex and first instance follow the first index.
  readonly drawIndexed: (
    indexCount: number,
    instanceCount?: number,
    ...first: [firstIndex?: number, baseVertex?: number, firstInstance?: number]
  ) => void;
  readonly setScissorRect: (...rectangle: [x: number, y: number, width: number, height: number]) => void;
  readonly end: () => void;
};

/** `GPUComputePassEncoder`. */
export type GpuComputePassEncoder = {
  readonly setPipeline: (pipeline: GpuComputePipeline) => void;
  readonly setBindGroup: (index: number, group: GpuBindGroup | undefined) => void;
  readonly dispatchWorkgroups: (x: number, y?: number, z?: number) => void;
  readonly end: () => void;
};

/** `GPUCommandEncoder`. */
export type GpuCommandEncoder = {
  readonly beginRenderPass: (descriptor: GpuDescriptor) => GpuRenderPassEncoder;
  readonly beginComputePass: (descriptor?: GpuDescriptor) => GpuComputePassEncoder;
  readonly copyTextureToBuffer: (source: GpuDescriptor, destination: GpuDescriptor, size: readonly number[]) => void;
  // The browser's positional signatures, as one tuple each.
  readonly copyBufferToBuffer: (
    ...copy: [source: GpuBuffer, sourceOffset: number, destination: GpuBuffer, destinationOffset: number, size: number]
  ) => void;
  readonly resolveQuerySet: (
    ...resolve: [
      querySet: GpuQuerySet,
      firstQuery: number,
      queryCount: number,
      destination: GpuBuffer,
      destinationOffset: number,
    ]
  ) => void;
  readonly clearBuffer: (buffer: GpuBuffer, offset?: number, size?: number) => void;
  readonly finish: () => GpuCommandBuffer;
};

/** `GPUQueue`. */
export type GpuQueue = {
  readonly submit: (buffers: readonly GpuCommandBuffer[]) => void;
  readonly writeBuffer: (buffer: GpuBuffer, offset: number, data: ArrayBufferView | ArrayBuffer) => void;
  readonly onSubmittedWorkDone: () => Promise<undefined>;
};

/** `GPUUncapturedErrorEvent`, as the bench reads it. */
export type GpuUncapturedErrorEvent = Event & { readonly error: { readonly message: string } };

/** `GPUDevice`. */
export type GpuDevice = {
  readonly queue: GpuQueue;
  readonly createBuffer: (descriptor: GpuDescriptor) => GpuBuffer;
  readonly createTexture: (descriptor: GpuDescriptor) => GpuTexture;
  readonly createShaderModule: (descriptor: { readonly code: string }) => GpuShaderModule;
  readonly createBindGroupLayout: (descriptor: GpuDescriptor) => GpuBindGroupLayout;
  readonly createPipelineLayout: (descriptor: GpuDescriptor) => GpuPipelineLayout;
  readonly createRenderPipelineAsync: (descriptor: GpuDescriptor) => Promise<GpuRenderPipeline>;
  readonly createComputePipelineAsync: (descriptor: GpuDescriptor) => Promise<GpuComputePipeline>;
  readonly createBindGroup: (descriptor: GpuDescriptor) => GpuBindGroup;
  readonly createCommandEncoder: (descriptor?: GpuDescriptor) => GpuCommandEncoder;
  readonly createQuerySet: (descriptor: GpuDescriptor) => GpuQuerySet;
  readonly lost: Promise<{ readonly reason: string; readonly message: string }>;
  readonly addEventListener: (type: 'uncapturederror', listener: (event: GpuUncapturedErrorEvent) => void) => void;
  readonly destroy: () => void;
};

/** `GPUAdapterInfo`. */
export type GpuAdapterInfo = {
  readonly vendor: string;
  readonly architecture: string;
  readonly device: string;
  readonly description: string;
};

/** The adapter limits the results file records. */
export const gpuLimitNames = [
  'maxTextureDimension2D',
  'maxBindGroups',
  'maxStorageBuffersPerShaderStage',
  'maxStorageBufferBindingSize',
  'maxBufferSize',
  'maxUniformBufferBindingSize',
  'maxComputeWorkgroupStorageSize',
  'maxColorAttachments',
  'maxColorAttachmentBytesPerSample',
  'maxInterStageShaderVariables',
  'maxSampledTexturesPerShaderStage',
  'maxStorageTexturesPerShaderStage',
] as const;

/** One of {@link gpuLimitNames}. */
export type GpuLimitName = (typeof gpuLimitNames)[number];

/** Limits the results file records where the adapter reports them (compatibility-mode adapters, for one). */
export const optionalGpuLimitNames = ['maxStorageBuffersInFragmentStage', 'maxStorageBuffersInVertexStage'] as const;

/** One of {@link optionalGpuLimitNames}. */
export type OptionalGpuLimitName = (typeof optionalGpuLimitNames)[number];

/** `GPUAdapter`. */
export type GpuAdapter = {
  readonly features: ReadonlySet<string>;
  readonly limits: Readonly<Record<GpuLimitName, number> & Partial<Record<OptionalGpuLimitName, number>>>;
  readonly info: GpuAdapterInfo;
  readonly requestDevice: (descriptor?: GpuDescriptor) => Promise<GpuDevice>;
};

/** `GPU`, the entry object. */
export type GpuEntry = {
  // oxlint-disable-next-line typescript/no-restricted-types -- The browser answers null when it has no adapter.
  readonly requestAdapter: (options?: { readonly powerPreference?: GpuPowerPreference }) => Promise<GpuAdapter | null>;
};

/**
 * This browser's `navigator.gpu`.
 *
 * @returns The entry object, or undefined where the browser has no WebGPU.
 */
export const navigatorGpu = (): GpuEntry | undefined =>
  // `lib.dom` baselines may predate `navigator.gpu`.
  (navigator as Navigator & { readonly gpu?: GpuEntry }).gpu;
