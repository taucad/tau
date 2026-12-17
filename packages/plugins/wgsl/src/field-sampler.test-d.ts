import type { FieldGpuSampler } from '@taucad/field-core/gpu';
import type { FieldSampler } from '@taucad/field-core/mesh';
import { expectTypeOf, test } from 'vitest';

import { createWgslKernel } from '#index.js';
import type { WgslFieldSamplerOpener, WgslMeshJob, WgslMeshSampler } from '#index.js';

declare const oneSampler: FieldGpuSampler;
declare const bareSampler: FieldSampler;
const compileShader = async () => [];

test('openFieldSampler is a per-job opener', () => {
  expectTypeOf<Parameters<WgslFieldSamplerOpener>[1]>().toEqualTypeOf<WgslMeshJob>();
  expectTypeOf<ReturnType<WgslFieldSamplerOpener>>().toEqualTypeOf<Promise<WgslMeshSampler>>();

  createWgslKernel({
    compileShader,
    openFieldSampler: async () => ({ api: 'webgpu', sampler: oneSampler }),
  });

  createWgslKernel({
    compileShader,
    // @ts-expect-error -- a sampler object is one job's grid, not an opener
    openFieldSampler: oneSampler,
  });
  createWgslKernel({
    compileShader,
    // @ts-expect-error -- the signal is a job field, not a third parameter
    openFieldSampler: async (_program: unknown, _job: WgslMeshJob, _signal: AbortSignal) => ({
      api: 'webgpu',
      sampler: oneSampler,
    }),
  });
  createWgslKernel({
    compileShader,
    // @ts-expect-error -- the result needs `destroy`, `adapter` and `time`
    openFieldSampler: async () => ({ api: 'webgpu', sampler: bareSampler }),
  });
  createWgslKernel({
    compileShader,
    // @ts-expect-error -- `api` is `'webgpu' | 'webgl2'`
    openFieldSampler: async () => ({ api: 'remote', sampler: oneSampler }),
  });
  createWgslKernel({
    compileShader,
    // @ts-expect-error -- the opener resolves asynchronously
    openFieldSampler: () => ({ api: 'webgpu', sampler: oneSampler }),
  });
  // @ts-expect-error -- sampling does not replace validation
  createWgslKernel({
    openFieldSampler: async () => ({ api: 'webgpu', sampler: oneSampler }),
  });
});
