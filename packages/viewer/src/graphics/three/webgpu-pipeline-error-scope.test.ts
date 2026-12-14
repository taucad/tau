// @vitest-environment node
import { afterEach, beforeEach, expect, it } from 'vitest';
import { BufferGeometry, Mesh, MeshBasicMaterial } from 'three';
// @ts-expect-error -- three ships no declaration for this internal WebGPU module.
import UntypedPipelineUtils from 'three/src/renderers/webgpu/utils/WebGPUPipelineUtils.js';

/** The slice of three's internal pipeline utilities these tests drive. */
type PipelineUtils = {
  // oxlint-disable-next-line typescript/no-restricted-types -- three selects the synchronous path with `promises === null`.
  createRenderPipeline: (renderObject: unknown, promises: Array<Promise<void>> | null) => void;
};
type PipelineUtilsConstructor = new (backend: unknown) => PipelineUtils;

/**
 * A device dropped before a pipeline's validation scope settles (a renderer disposed while pipelines compile, or a GPU
 * instance torn down after a timed-out capture) rejects `popErrorScope()` with an OperationError. Upstream three leaves
 * that rejection unhandled, and the async path never resolves its compile promise. The workspace three patch handles
 * both; these tests fail without it.
 */
const instanceDropped = async (): Promise<never> => {
  throw Object.assign(new Error('Instance dropped in popErrorScope'), { name: 'OperationError' });
};

const unhandled: unknown[] = [];
const recordUnhandled = (reason: unknown): void => {
  unhandled.push(reason);
};

beforeEach(() => {
  unhandled.length = 0;
  process.on('unhandledRejection', recordUnhandled);
});

afterEach(() => {
  process.off('unhandledRejection', recordUnhandled);
});

const createPipelineUtils = (createRenderPipelineAsync: () => Promise<unknown>) => {
  const data = new WeakMap<Record<string, unknown>, Record<string, unknown>>();
  const backend = {
    device: {
      pushErrorScope: () => undefined,
      popErrorScope: instanceDropped,
      createPipelineLayout: () => ({}),
      createRenderPipeline: () => ({}),
      createRenderPipelineAsync,
    },
    utils: {
      getCurrentColorFormat: () => 'bgra8unorm',
      getCurrentDepthStencilFormat: () => 'depth24plus',
      getSampleCountRenderContext: () => 1,
      getPrimitiveTopology: () => 'triangle-list',
    },
    parameters: { reversedDepthBuffer: false },
    attributeUtils: { createShaderVertexBuffers: () => [] },
    get(object: Record<string, unknown>): Record<string, unknown> {
      let entry = data.get(object);
      if (entry === undefined) {
        entry = { module: {} };
        data.set(object, entry);
      }
      return entry;
    },
  };
  const material = new MeshBasicMaterial();
  const geometry = new BufferGeometry();
  const renderObject = {
    object: new Mesh(geometry, material),
    material,
    geometry,
    pipeline: { vertexProgram: {}, fragmentProgram: {} },
    context: { textures: null, depth: false, stencil: false, sampleCount: 1 },
    getBindings: () => [],
  };
  return { utils: new (UntypedPipelineUtils as PipelineUtilsConstructor)(backend), renderObject };
};

const settle = async (): Promise<void> => {
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
};

it('leaves no unhandled rejection when a dropped device rejects a synchronous pipeline scope', async () => {
  const { utils, renderObject } = createPipelineUtils(async () => ({}));

  utils.createRenderPipeline(renderObject, null);
  await settle();

  expect(unhandled).toEqual([]);
});

it('resolves the compile and leaves no unhandled rejection when a dropped device rejects an async pipeline scope', async () => {
  const { utils, renderObject } = createPipelineUtils(async () => {
    throw new Error('device lost');
  });
  const promises: Array<Promise<void>> = [];

  utils.createRenderPipeline(renderObject, promises);
  await Promise.all(promises);
  await settle();

  expect(promises).toHaveLength(1);
  expect(unhandled).toEqual([]);
});
