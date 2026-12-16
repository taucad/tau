import { desktopWgslValidation } from '@taucad/files-ui/filesystem/desktop-bridge';
import type { DesktopWgslValidationAnswer } from '@taucad/types/desktop-wgsl-validation';
import type { WgslGpu, WgslShaderCompiler } from '@taucad/wgsl';
import { loadCode } from '@taucad/ui-core/lib/code-loading';

/**
 * Serve WGSL validation from this window on Tau Desktop (go-live FLD-3): the kernel utilities have no WebGPU, so their
 * WGSL kernel sends each module here and this window's Chromium compiles it with its own Tint. The compiler loads, and
 * the GPU device opens, on the first module.
 *
 * @param gpu - This window's `navigator.gpu`; `undefined` where it has none, which answers every module unavailable.
 * @returns Stop serving; a no-op off the desktop build.
 */
export const serveDesktopWgslValidation = (
  gpu: WgslGpu | undefined = (globalThis.navigator as { gpu?: WgslGpu } | undefined)?.gpu,
): (() => void) => {
  const bridge = desktopWgslValidation();
  if (bridge === undefined) {
    return () => undefined;
  }
  const loadCompiler = async (): Promise<WgslShaderCompiler> => {
    const { createWebGpuShaderCompiler } = await loadCode(async () => import('@taucad/wgsl'));
    return createWebGpuShaderCompiler(gpu);
  };
  let compiler: Promise<WgslShaderCompiler> | undefined;
  return bridge.serve(async (code): Promise<DesktopWgslValidationAnswer> => {
    try {
      compiler ??= loadCompiler();
      return { messages: await (await compiler)(code) };
    } catch (error) {
      return { unavailable: error instanceof Error ? error.message : String(error) };
    }
  });
};
