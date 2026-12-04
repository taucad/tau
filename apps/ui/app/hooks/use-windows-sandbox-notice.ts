import { useCallback, useEffect, useRef, useState } from 'react';
import type { ViewerNotice } from '@taucad/workbench-panes/shell/viewer-issues';
import { desktopSandbox } from '@taucad/files-ui/filesystem/desktop-bridge';
import { windowsSandboxMessage, windowsSandboxSetupStateOf } from '@taucad/types/desktop-sandbox';
import type { DesktopSandboxBridge } from '@taucad/types/desktop-sandbox';

/** The way on that needs no sandbox (charter, No administrator available): kernels that run inside Tau itself. */
export const windowsSandboxKernelAlternative = 'Kernels that run inside Tau, such as Replicad and OpenSCAD, still work.';

/**
 * The in-place notice for a native kernel Tau's Windows sandbox refused (Windows sandbox target state, W3; I2, UX03).
 * When a refusal names a state setup repairs, the notice gives the charter's message, the kernel that needs no sandbox,
 * and Set up, which runs main's "Set up Tau's sandbox" once per click and, once the sandbox reads ready, renders again.
 * Nothing here runs on its own: no prompt on render, on retry, or after a cancel, which leaves the same notice.
 *
 * @param refusals - The messages a native kernel's build or download answered.
 * @param onReady - Renders the model again once the sandbox is set up.
 * @param sandbox - Main's action; defaults to the desktop preload's, absent in a browser.
 * @returns The notice, or `undefined` when no refusal names such a state.
 */
export const useWindowsSandboxNotice = (
  refusals: readonly string[],
  onReady: () => void,
  sandbox: DesktopSandboxBridge | undefined = desktopSandbox(),
): ViewerNotice | undefined => {
  const state = refusals.map((refusal) => windowsSandboxSetupStateOf(refusal)).find((found) => found !== undefined);
  const [isSettingUp, setIsSettingUp] = useState(false);
  const onReadyRef = useRef(onReady);
  useEffect(() => {
    onReadyRef.current = onReady;
  });
  const setUp = useCallback(() => {
    if (sandbox === undefined || isSettingUp) {
      return;
    }
    setIsSettingUp(true);
    // async-iife: bootstrap -- the outcome reports through state; nothing awaits the click.
    void (async () => {
      const outcome = await sandbox.setUp().catch(() => undefined);
      setIsSettingUp(false);
      if (outcome?.status === 'set-up') {
        onReadyRef.current();
      }
    })();
  }, [isSettingUp, sandbox]);

  if (state === undefined) {
    return undefined;
  }
  const message = `${windowsSandboxMessage(state)} ${windowsSandboxKernelAlternative}`;
  if (sandbox === undefined) {
    return { message };
  }
  return isSettingUp
    ? { message, actionLabel: 'Setting up…' }
    : { message, actionLabel: 'Set up', onAct: setUp };
};
