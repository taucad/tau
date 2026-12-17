/**
 * WGSL validation on Tau Desktop: the kernel utility has no WebGPU, so the WGSL kernel asks a window's renderer, whose
 * Chromium compiles the module with its own Tint (`GPUShaderModule.getCompilationInfo`). Main brokers the request: one
 * port per kernel utility, and IPC to a window that serves validation.
 *
 * @module
 */

/** One message of the renderer's shader compiler (`GPUCompilationMessage`): 1-based line and column, `0` for none. */
export type DesktopWgslCompilationMessage = {
  readonly type: 'error' | 'warning' | 'info';
  readonly message: string;
  readonly lineNum: number;
  readonly linePos: number;
};

/** A window's answer: the compiler's messages, or why it could not compile at all (no WebGPU, no adapter). */
export type DesktopWgslValidationAnswer =
  | { readonly messages: readonly DesktopWgslCompilationMessage[] }
  | { readonly unavailable: string };

/** The name of the kernel utility's validation port in its boot frame's `applicationPortIndices`. */
export const desktopWgslValidationPortName = 'wgslValidation';

/** What the kernel utility posts on its validation port. */
export type DesktopWgslValidationRequest = { readonly id: number; readonly code: string };

/** What main posts back on the port, for the request with the same `id`. */
export type DesktopWgslValidationResponse = DesktopWgslValidationAnswer & { readonly id: number };

/** Fixed IPC routes between main and a window that serves validation. */
export const desktopWgslValidationChannels = {
  /** Renderer to main: this window serves validation. */
  serve: 'tau:wgsl-validation:serve',
  /** Renderer to main: this window no longer serves validation. */
  stop: 'tau:wgsl-validation:stop',
  /** Main to renderer: `{ requestId, code }`. */
  request: 'tau:wgsl-validation:request',
  /** Renderer to main: `{ requestId, answer }`. */
  answer: 'tau:wgsl-validation:answer',
} as const;

/** Narrow capability exposed by Electron's preload. */
export type DesktopWgslValidationBridge = {
  /**
   * Serve WGSL validation from this window with `compile`, which answers each module the kernel utilities send.
   *
   * @returns Stop serving.
   */
  serve(compile: (code: string) => Promise<DesktopWgslValidationAnswer>): () => void;
};
