import { desktopWgslValidation } from '@taucad/files-ui/filesystem/desktop-bridge';
import type { DesktopWgslValidationAnswer } from '@taucad/types/desktop-wgsl-validation';
import type { WgslCompilationMessage, WgslGpu } from '@taucad/wgsl/webgpu';
import { describe, expect, it, vi } from 'vitest';

import { serveDesktopWgslValidation } from '#lib/desktop-wgsl-validation.js';

vi.mock('@taucad/files-ui/filesystem/desktop-bridge', () => ({ desktopWgslValidation: vi.fn() }));

const served = () => {
  let compile: ((code: string) => Promise<DesktopWgslValidationAnswer>) | undefined;
  const stop = vi.fn();
  vi.mocked(desktopWgslValidation).mockReturnValue({
    serve: (handler) => {
      compile = handler;
      return stop;
    },
  });
  return { compile: async (code: string) => compile!(code), stop };
};

describe('serveDesktopWgslValidation', () => {
  it('serves nothing off the desktop build', () => {
    vi.mocked(desktopWgslValidation).mockReturnValue(undefined);

    const stop = serveDesktopWgslValidation(undefined);

    expect(stop).toBeTypeOf('function');
    expect(() => {
      stop();
    }).not.toThrow();
  });

  it("answers each module with this window's WebGPU compiler messages", async () => {
    const { compile, stop } = served();
    const messages: WgslCompilationMessage[] = [{ type: 'error', message: 'bad', lineNum: 2, linePos: 5 }];
    const createShaderModule = vi.fn(() => ({ getCompilationInfo: async () => ({ messages }) }));
    const gpu: WgslGpu = {
      requestAdapter: async () => ({
        requestDevice: async () => ({
          createShaderModule,
          lost: new Promise<unknown>(() => {
            /* Never lost. */
          }),
        }),
      }),
    };
    const unsubscribe = serveDesktopWgslValidation(gpu);

    await expect(compile('fn f() {}')).resolves.toEqual({ messages });
    expect(createShaderModule).toHaveBeenCalledWith({ code: 'fn f() {}', label: 'tau-wgsl-validate' });
    unsubscribe();
    expect(stop).toHaveBeenCalledOnce();
  });

  it('answers unavailable, with the reason, where the window has no WebGPU or no adapter', async () => {
    const withoutGpu = served();
    serveDesktopWgslValidation(undefined);
    await expect(withoutGpu.compile('x')).resolves.toEqual({ unavailable: 'WebGPU is not available in this window.' });

    const withoutAdapter = served();
    serveDesktopWgslValidation({ requestAdapter: async () => null });
    const answer = await withoutAdapter.compile('x');
    expect('unavailable' in answer && answer.unavailable).toContain('no WebGPU adapter is available');
  });
});
