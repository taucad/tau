/**
 * How a desktop process contains its native kernels' workers on Windows: through the sandbox launcher the Terminal's
 * shell uses, one AppContainer per launch (`libs/sandbox/src/native-sandbox-windows.ts`).
 *
 * Main resolves the launcher once ({@link resolveDesktopWindowsNativeSandbox}, in `windows-native-sandbox-main.ts`),
 * installs it for its own seal step and names it in the native-kernels frame, so every kernel utility installs the
 * same launcher and journal directory. No process here starts setup (Windows sandbox target state, D3): a launch reads
 * the sandbox's state on every attempt and is refused in any state but `ready`, and only main's "Set up Tau's sandbox"
 * action, on the person's click, raises the elevation prompt.
 *
 * @module
 */
import { configureWindowsNativeSandbox } from '@taucad/native-process-core';

import type { DesktopWindowsNativeSandbox } from '#native-kernels-frame.js';

/**
 * Contain this process's native launches on Windows through the launcher main resolved.
 *
 * @param sandbox - The launcher and journal directory, from main.
 */
export const installDesktopWindowsNativeSandbox = (sandbox: DesktopWindowsNativeSandbox): void => {
  configureWindowsNativeSandbox({
    helperPath: sandbox.helperPath,
    journalDirectory: sandbox.journalDirectory,
  });
};
