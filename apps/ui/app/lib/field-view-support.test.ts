import { describe, expect, it, vi } from 'vitest';
import type * as GraphicsBackend from '@taucad/viewer/graphics/graphics-backend';

// The store is module state, so each row imports a fresh copy with the viewer's probe stubbed.
const load = async (adapter: boolean) => {
  vi.resetModules();
  vi.doMock('@taucad/viewer/graphics/graphics-backend', async (importOriginal) => ({
    ...(await importOriginal<typeof GraphicsBackend>()),
    probeWebGpuSupportWithin: async () => adapter,
  }));
  return import('#lib/field-view-support.js');
};

const settled = async (): Promise<void> => {
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
};

describe('field view support', () => {
  it('draws fields where the adapter probe answers and the viewer prefers WebGPU', async () => {
    const support = await load(true);
    support.canDrawFieldView();
    await settled();
    expect(support.canDrawFieldView()).toBe(true);
  });

  it('draws no field where the probe finds no adapter', async () => {
    const support = await load(false);
    const stop = support.subscribeFieldViewSupport(() => undefined);
    support.setFieldViewBackendPreference('webgpu');
    await settled();
    expect(support.canDrawFieldView()).toBe(false);
    stop();
  });

  it('draws no field under the WebGL preference whatever the adapter says', async () => {
    const support = await load(true);
    support.canDrawFieldView();
    await settled();
    const changed = vi.fn();
    const stop = support.subscribeFieldViewSupport(changed);
    support.setFieldViewBackendPreference('webgl');
    expect(support.canDrawFieldView()).toBe(false);
    expect(changed).toHaveBeenCalledTimes(1);
    support.setFieldViewBackendPreference('webgpu');
    expect(support.canDrawFieldView()).toBe(true);
    stop();
  });
});
