/**
 * The kernel utility's half of WGSL validation (go-live FLD-3). This process has no WebGPU, so the WGSL kernel compiles
 * each module through the port main puts in the boot frame (`applicationPortIndices.wgslValidation`); main hands the
 * module to a window, whose Chromium compiles it with Tint and answers with `getCompilationInfo`'s messages.
 *
 * @module
 */
import { desktopWgslValidationPortName } from '@taucad/types/desktop-wgsl-validation';
import type { DesktopWgslValidationResponse } from '@taucad/types/desktop-wgsl-validation';
import type { WgslCompilationMessage, WgslShaderCompiler } from '@taucad/wgsl/webgpu';

/** The part of a utility `MessagePortMain` the compiler uses. */
export type WgslValidationPort = {
  on(event: 'message', listener: (event: { readonly data: unknown }) => void): unknown;
  on(event: 'close', listener: () => void): unknown;
  postMessage(message: unknown): void;
  start(): void;
};

/** A compiler over one validation port, and the hook that hands it the port. */
export type PortShaderCompiler = Readonly<{
  compileShader: WgslShaderCompiler;
  /**
   * Hand this process the port the boot frame names. The first one wins.
   *
   * @param message - Any message from main, with the ports it carried; other frames are ignored.
   */
  receive: (message: Readonly<{ data: unknown; ports?: readonly unknown[] }>) => void;
}>;

const portIndexOf = (data: unknown): number | undefined => {
  const indices: unknown =
    typeof data === 'object' && data !== null ? Reflect.get(data, 'applicationPortIndices') : undefined;
  const index: unknown =
    typeof indices === 'object' && indices !== null ? Reflect.get(indices, desktopWgslValidationPortName) : undefined;
  return typeof index === 'number' && Number.isSafeInteger(index) ? index : undefined;
};

/**
 * Create the compiler this utility's WGSL kernel validates with.
 *
 * @returns The compiler and its port hook.
 */
export const createPortShaderCompiler = (): PortShaderCompiler => {
  let port: WgslValidationPort | undefined;
  let closed = false;
  let nextId = 0;
  const pending = new Map<
    number,
    { readonly resolve: (messages: readonly WgslCompilationMessage[]) => void; readonly reject: (error: Error) => void }
  >();

  const receive: PortShaderCompiler['receive'] = ({ data, ports }) => {
    const index = portIndexOf(data);
    const received = index === undefined ? undefined : (ports?.[index] as WgslValidationPort | undefined);
    if (port !== undefined || received === undefined) {
      return;
    }
    port = received;
    port.on('message', ({ data: answer }) => {
      const response = answer as Partial<DesktopWgslValidationResponse> | undefined;
      const request = typeof response?.id === 'number' ? pending.get(response.id) : undefined;
      if (request === undefined) {
        return;
      }
      pending.delete(response!.id!);
      if ('unavailable' in response! && typeof response.unavailable === 'string') {
        request.reject(new Error(response.unavailable));
      } else if ('messages' in response! && Array.isArray(response.messages)) {
        request.resolve(response.messages);
      } else {
        request.reject(new Error('Tau answered with no result.'));
      }
    });
    port.on('close', () => {
      closed = true;
      for (const request of pending.values()) {
        request.reject(new Error('Tau closed the validation channel.'));
      }
      pending.clear();
    });
    port.start();
  };

  const compileShader: WgslShaderCompiler = async (code) => {
    if (port === undefined || closed) {
      throw new Error('this Tau has no channel to a window that can validate WGSL.');
    }
    nextId += 1;
    const id = nextId;
    const answered = new Promise<readonly WgslCompilationMessage[]>((resolve, reject) => {
      pending.set(id, { resolve, reject });
    });
    port.postMessage({ id, code });
    return answered;
  };

  return { compileShader, receive };
};

/** This utility's compiler: the desktop runtime's WGSL kernel validates with it, and the kernel host feeds it. */
export const desktopWgslValidation: PortShaderCompiler = createPortShaderCompiler();
