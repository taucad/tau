import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  offlineAutomaticCopy,
  offlineAvailabilityTitle,
  offlineAvailableCopy,
  offlineBytesLeftCopy,
  offlineCannotOpenCopy,
  offlineCannotOpenDetailCopy,
  offlineNoHeadroomCopy,
  offlineNotYetCopy,
  offlineSettledCopy,
  offlineUnsupportedCopy,
} from '#lib/offline-copy.js';
import type { OfflineAvailability } from '#offline/offline-availability.js';

const state = vi.hoisted(() => {
  const availability: OfflineAvailability = {
    whole: false,
    bytesLeft: undefined,
    bytesTotal: undefined,
    settled: undefined,
    cause: undefined,
  };
  return {
    saveData: true,
    requested: false,
    availability,
    reads: 0,
    write: vi.fn(async (_factory: unknown, _requested: boolean): Promise<void> => undefined),
    announce: vi.fn(),
  };
});

vi.mock('#offline/offline-availability.js', () => ({
  readOfflineAvailability: async () => {
    state.reads += 1;
    return state.availability;
  },
}));
vi.mock('#offline/offline-request.js', () => ({
  pageOfflineRequestStore: () => ({}),
  readOfflineRequest: async () => state.requested,
  saveDataOn: () => state.saveData,
  writeOfflineRequest: async (factory: unknown, requested: boolean) => {
    await state.write(factory, requested);
    state.requested = requested;
  },
  announceOfflineRequest: state.announce,
}));

const { OfflineAvailabilitySetting } = await import('./offline-availability-setting.js');
const { offlineAvailabilityRefresh } = await import('#offline/offline-availability-row.machine.js');

const renderRow = (): ReturnType<typeof render> =>
  render(
    <TooltipProvider>
      <OfflineAvailabilitySetting />
    </TooltipProvider>,
  );

const row = (): HTMLElement => screen.getByRole('group', { name: offlineAvailabilityTitle });
const toggle = (): HTMLElement => screen.getByRole('switch', { name: offlineAvailabilityTitle });
const status = (): HTMLElement => screen.getByRole('status');

beforeEach(() => {
  state.saveData = true;
  state.requested = false;
  state.availability = {
    whole: false,
    bytesLeft: undefined,
    bytesTotal: undefined,
    settled: undefined,
    cause: undefined,
  };
  state.reads = 0;
  state.write.mockClear();
  state.announce.mockClear();
  vi.stubEnv('PROD', true);
  vi.stubEnv('TAU_SERVICE_WORKER', 'enabled');
  Object.defineProperty(globalThis.navigator, 'serviceWorker', {
    configurable: true,
    value: { controller: null, getRegistration: async () => undefined },
  });
  Object.defineProperty(globalThis, 'caches', { configurable: true, value: {} });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  // oxlint-disable-next-line @typescript-eslint/no-dynamic-delete -- removing the jsdom test double.
  delete (globalThis.navigator as { serviceWorker?: unknown }).serviceWorker;
  // oxlint-disable-next-line @typescript-eslint/no-dynamic-delete -- removing the jsdom test double.
  delete (globalThis as { caches?: unknown }).caches;
});

describe('OfflineAvailabilitySetting (OW4)', () => {
  it('should read not whole with its switch off under Save-Data with no stored request', async () => {
    renderRow();
    await waitFor(() => {
      expect(toggle()).toBeEnabled();
    });
    expect(row()).toContainElement(toggle());
    expect(toggle()).not.toBeChecked();
    expect(status()).toHaveTextContent(offlineNotYetCopy);
  });

  it('should store the request and tell the pages to ask when turned on, and remove it when turned off', async () => {
    const user = userEvent.setup();
    renderRow();
    await waitFor(() => {
      expect(toggle()).toBeEnabled();
    });

    await user.click(toggle());
    await waitFor(() => {
      expect(toggle()).toBeChecked();
    });
    expect(state.write).toHaveBeenLastCalledWith(expect.anything(), true);
    expect(state.announce).toHaveBeenCalledOnce();

    await user.click(toggle());
    await waitFor(() => {
      expect(toggle()).not.toBeChecked();
    });
    expect(state.write).toHaveBeenLastCalledWith(expect.anything(), false);
    expect(state.announce).toHaveBeenCalledTimes(2);
  });

  it('should show progress and the bytes left while not whole, and read whole from each new reading', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    state.requested = true;
    state.availability = {
      whole: false,
      bytesLeft: 3 * 1024 * 1024,
      bytesTotal: 4 * 1024 * 1024,
      settled: undefined,
      cause: undefined,
    };
    renderRow();
    await waitFor(() => {
      expect(status()).toHaveTextContent(offlineBytesLeftCopy('3.0 MB'));
    });
    expect(toggle()).toBeChecked();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '25');

    state.availability = {
      whole: true,
      bytesLeft: 0,
      bytesTotal: 4 * 1024 * 1024,
      settled: undefined,
      cause: undefined,
    };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(offlineAvailabilityRefresh);
    });
    await waitFor(() => {
      expect(status()).toHaveTextContent(offlineAvailableCopy);
    });
    expect(screen.queryByRole('progressbar')).toBeNull();

    // An update replaced the whole version: the next reading says so, the request still stands.
    state.availability = {
      whole: false,
      bytesLeft: 1024 * 1024,
      bytesTotal: 4 * 1024 * 1024,
      settled: undefined,
      cause: undefined,
    };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(offlineAvailabilityRefresh);
    });
    await waitFor(() => {
      expect(status()).toHaveTextContent(offlineNotYetCopy);
    });
    expect(toggle()).toBeChecked();
  });

  it('should stop reading once the row unmounts', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { unmount } = renderRow();
    await waitFor(() => {
      expect(state.reads).toBe(1);
    });
    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(offlineAvailabilityRefresh * 3);
    });
    expect(state.reads).toBe(1);
  });

  it('should read on and stay on without Save-Data, where the page fills anyway', async () => {
    state.saveData = false;
    renderRow();
    await waitFor(() => {
      expect(toggle()).toBeChecked();
    });
    expect(toggle()).toBeDisabled();
    expect(state.write).not.toHaveBeenCalled();
    expect(offlineAutomaticCopy.length).toBeGreaterThan(0);
  });

  it('should say the browser cannot keep Tau offline where no worker can run', async () => {
    vi.stubEnv('TAU_SERVICE_WORKER', 'retired');
    renderRow();
    await waitFor(() => {
      expect(status()).toHaveTextContent(offlineUnsupportedCopy);
    });
    expect(toggle()).toBeDisabled();
    expect(state.reads).toBe(0);
  });
});

describe('OfflineAvailabilitySetting’s causes (OW7)', () => {
  it('should say a settled version is available offline except the files this browser blocked, with no progress', async () => {
    state.requested = true;
    state.availability = {
      whole: false,
      bytesLeft: 1024,
      bytesTotal: 4096,
      settled: { count: 1, paths: ['/assets/use-cookie-consent-aaaaaaaa.js'], shells: true },
      cause: undefined,
    };
    renderRow();
    await waitFor(() => {
      expect(status()).toHaveTextContent(offlineSettledCopy(1));
    });
    expect(offlineSettledCopy(1)).toBe('Available offline, except 1 file this browser blocked');
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  it('should say Tau cannot open offline in this browser when a shell’s file is among the blocked ones', async () => {
    state.requested = true;
    state.availability = {
      whole: false,
      bytesLeft: 1024,
      bytesTotal: 4096,
      settled: { count: 2, paths: ['/assets/root-aaaaaaaa.js'], shells: false },
      cause: undefined,
    };
    renderRow();
    await waitFor(() => {
      expect(status()).toHaveTextContent(offlineCannotOpenCopy);
    });
    expect(status()).toHaveTextContent(offlineCannotOpenDetailCopy);
  });

  it('should say why the download is paused when the next files do not fit the free storage', async () => {
    state.requested = true;
    state.availability = { whole: false, bytesLeft: 1024, bytesTotal: 4096, settled: undefined, cause: 'no-headroom' };
    renderRow();
    await waitFor(() => {
      expect(status()).toHaveTextContent(offlineNoHeadroomCopy);
    });
    expect(status()).toHaveTextContent(offlineNotYetCopy);
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '75');
  });
});
