/**
 * A native kernel refused because Tau's Windows sandbox is not set up (Windows sandbox target state, W3; UX03, the
 * native-kernel surface): the charter's message in place, with the kernel that needs no sandbox and Set up, which runs
 * main's action once per click and nothing on its own.
 */
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { windowsSandboxAdministratorMessage } from '@taucad/types/desktop-sandbox';
import type { DesktopSandboxBridge, WindowsSandboxSetUpOutcome } from '@taucad/types/desktop-sandbox';

import { useWindowsSandboxNotice, windowsSandboxKernelAlternative } from '#hooks/use-windows-sandbox-notice.js';

vi.mock('@taucad/files-ui/filesystem/desktop-bridge', () => ({ desktopSandbox: () => undefined }));

/* What a native launch refused in `not-provisioned` reports (`libs/sandbox/src/native-sandbox-windows.ts`). */
const refusal =
  'The native runtime is unavailable because its sandbox could not start: the Windows sandbox has not been set up on this computer (not-provisioned: the sandbox has not been set up on this computer)';

describe('useWindowsSandboxNotice', () => {
  it('says nothing for a refusal that names no state setup repairs', () => {
    const { result } = renderHook(() =>
      useWindowsSandboxNotice(
        ['this Tau is older than the Windows sandbox on this computer serves; update Tau (app-outdated: …)'],
        vi.fn(),
        { setUp: vi.fn() },
      ),
    );
    expect(result.current).toBeUndefined();
  });

  it('shows the administrator message and the alternative, and raises nothing until Set up is chosen', () => {
    const sandbox: DesktopSandboxBridge = { setUp: vi.fn() };
    const { result } = renderHook(() => useWindowsSandboxNotice([refusal], vi.fn(), sandbox));

    expect(result.current).toMatchObject({
      message: `${windowsSandboxAdministratorMessage} ${windowsSandboxKernelAlternative}`,
      actionLabel: 'Set up',
    });
    expect(sandbox.setUp).not.toHaveBeenCalled();
  });

  it('after a cancelled prompt shows the same message, renders nothing again and asks nothing more', async () => {
    const answer = Promise.withResolvers<WindowsSandboxSetUpOutcome>();
    const sandbox: DesktopSandboxBridge = { setUp: vi.fn(async () => answer.promise) };
    const onReady = vi.fn();
    const { result } = renderHook(() => useWindowsSandboxNotice([refusal], onReady, sandbox));
    const before = result.current?.message;

    act(() => {
      result.current?.onAct?.();
    });
    expect(result.current).toStrictEqual({ message: before, actionLabel: 'Setting up…' });
    await act(async () => {
      answer.resolve({ status: 'not-set-up', reason: 'cancelled', message: 'The operation was canceled by the user.' });
      await answer.promise;
    });

    expect(result.current).toMatchObject({ message: before, actionLabel: 'Set up' });
    expect(sandbox.setUp).toHaveBeenCalledOnce();
    expect(onReady).not.toHaveBeenCalled();
  });

  it('renders again once the action reports the sandbox set up', async () => {
    const sandbox: DesktopSandboxBridge = { setUp: vi.fn(async () => ({ status: 'set-up' }) as const) };
    const onReady = vi.fn();
    const { result } = renderHook(() => useWindowsSandboxNotice([refusal], onReady, sandbox));

    await act(async () => {
      result.current?.onAct?.();
    });

    expect(onReady).toHaveBeenCalledOnce();
  });

  it('offers no action where the desktop has no sandbox bridge', () => {
    const { result } = renderHook(() => useWindowsSandboxNotice([refusal], vi.fn()));
    expect(result.current).toStrictEqual({
      message: `${windowsSandboxAdministratorMessage} ${windowsSandboxKernelAlternative}`,
    });
  });
});
