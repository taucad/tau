// @vitest-environment jsdom

// oxlint-disable-next-line import/no-unassigned-import -- registers DOM matchers for this test module
import '@testing-library/jest-dom/vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { codeNotOnDeviceCopy } from '#lib/offline-copy.js';

type SettingsModule = { SettingsContent: () => React.JSX.Element };

/** The settings chunk's import, settled by each test: armed afresh per test, since the module registry is reset. */
const pending = vi.hoisted(() => {
  const never = async (): Promise<SettingsModule> =>
    new Promise<SettingsModule>(() => {
      // Settled by no test until armed.
    });
  let current = never();
  let rejectCurrent: (error: Error) => void = () => undefined;
  return {
    arm: (): void => {
      current = new Promise<SettingsModule>((_resolve, reject) => {
        rejectCurrent = reject;
      });
    },
    read: async (): Promise<SettingsModule> => current,
    reject: (error: Error): void => {
      rejectCurrent(error);
    },
  };
});
vi.mock('#components/settings/settings-content.js', async () => pending.read());

/** The component under a fresh module registry, so the settings chunk is imported again. */
const renderDeferred = async (): Promise<void> => {
  const { DeferredSettingsContent } = await import('#components/settings/deferred-settings-content.js');
  render(<DeferredSettingsContent section='general' />);
};

describe('deferred settings controls', () => {
  const reload = vi.fn();

  beforeEach(() => {
    vi.resetModules();
    pending.arm();
    reload.mockReset();
    vi.stubGlobal('location', { ...globalThis.location, reload });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('should expose loading, then offer Reload and never an in-place retry when the module fails', async () => {
    vi.stubGlobal('navigator', { ...globalThis.navigator, onLine: true });
    await renderDeferred();
    expect(screen.getByRole('status', { name: 'Loading settings' })).toHaveAttribute('aria-busy', 'true');
    await act(async () => {
      pending.reject(new TypeError('Failed to fetch dynamically imported module'));
    });
    expect(await screen.findByRole('alert', { name: 'Settings unavailable' })).toBeInTheDocument();
    // The page keeps the failed module: asking again would fail the same way (PL7 staging defects FP9).
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(reload).toHaveBeenCalledOnce();
  });

  it('should say the code is not on this device, not "Reload to continue", when it fails offline (WP4)', async () => {
    vi.stubGlobal('navigator', { ...globalThis.navigator, onLine: false });
    await renderDeferred();
    await act(async () => {
      pending.reject(new TypeError('Failed to fetch dynamically imported module'));
    });
    const notice = await screen.findByRole('alert', { name: 'Settings unavailable' });
    expect(notice).toHaveTextContent(codeNotOnDeviceCopy.join(''));
    expect(notice).not.toHaveTextContent('Reload to continue');
    expect(screen.queryByRole('button', { name: 'Reload' })).not.toBeInTheDocument();
  });

  it('should disable Try again offline, then offer an enabled Reload with the online copy once online (WP4, O4)', async () => {
    vi.stubGlobal('navigator', { ...globalThis.navigator, onLine: false });
    await renderDeferred();
    await act(async () => {
      pending.reject(new TypeError('Failed to fetch dynamically imported module'));
    });
    const notice = await screen.findByRole('alert', { name: 'Settings unavailable' });
    const tryAgain = screen.getByRole('button', { name: 'Try again' });
    // Offline a new realm would load nothing new, so the button waits for the network.
    expect(tryAgain).toBeDisabled();
    await userEvent.click(tryAgain);
    expect(reload).not.toHaveBeenCalled();

    vi.stubGlobal('navigator', { ...globalThis.navigator, onLine: true });
    act(() => {
      globalThis.dispatchEvent(new Event('online'));
    });
    // Online again, "You're offline" would be false: copy, label and state all say what is true now.
    expect(notice).toHaveTextContent('Settings did not finish loading. Reload to continue.');
    expect(notice).not.toHaveTextContent(codeNotOnDeviceCopy[0]);
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    // Still a new realm, never an in-place retry (FP9).
    const reloadButton = screen.getByRole('button', { name: 'Reload' });
    expect(reloadButton).toBeEnabled();
    await userEvent.click(reloadButton);
    expect(reload).toHaveBeenCalledOnce();
  });

  it('should give the offline copy and a disabled Try again when a load that failed online then reads offline', async () => {
    vi.stubGlobal('navigator', { ...globalThis.navigator, onLine: true });
    await renderDeferred();
    await act(async () => {
      pending.reject(new TypeError('Failed to fetch dynamically imported module'));
    });
    const notice = await screen.findByRole('alert', { name: 'Settings unavailable' });
    expect(screen.getByRole('button', { name: 'Reload' })).toBeEnabled();

    vi.stubGlobal('navigator', { ...globalThis.navigator, onLine: false });
    act(() => {
      globalThis.dispatchEvent(new Event('offline'));
    });
    // A reload now would fetch nothing: the code-load failure reads as offline at render time, not at failure time.
    expect(notice).toHaveTextContent(codeNotOnDeviceCopy.join(''));
    expect(notice).not.toHaveTextContent('Reload to continue');
    expect(screen.queryByRole('button', { name: 'Reload' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeDisabled();
  });

  it('should give the offline words and a disabled Try again offline whatever the failure, never Reload to continue', async () => {
    vi.stubGlobal('navigator', { ...globalThis.navigator, onLine: false });
    await renderDeferred();
    await act(async () => {
      pending.reject(new Error('settings exploded'));
    });
    const notice = await screen.findByRole('alert', { name: 'Settings unavailable' });
    // Offline a reload loads nothing new, so no surface asks for one (operator ruling, O4).
    expect(notice).toHaveTextContent(codeNotOnDeviceCopy.join(''));
    expect(notice).not.toHaveTextContent('Reload to continue');
    expect(screen.queryByRole('button', { name: 'Reload' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeDisabled();

    vi.stubGlobal('navigator', { ...globalThis.navigator, onLine: true });
    act(() => {
      globalThis.dispatchEvent(new Event('online'));
    });
    expect(notice).toHaveTextContent('Settings did not finish loading. Reload to continue.');
    expect(screen.getByRole('button', { name: 'Reload' })).toBeEnabled();
  });
});
