import { useCallback, useEffect, useId, useState } from 'react';
import { SettingsRow } from '@taucad/settings-ui/components/settings/settings-item';
import { Progress } from '@taucad/ui/components/progress';
import { Switch } from '@taucad/ui/components/switch';
import { formatBytes } from '@taucad/ui-core/lib/format-bytes';
import {
  offlineAutomaticCopy,
  offlineAvailabilityDescription,
  offlineAvailabilityTitle,
  offlineAvailableCopy,
  offlineBytesLeftCopy,
  offlineNotYetCopy,
  offlineProgressLabel,
  offlineUnsupportedCopy,
} from '#lib/offline-copy.js';
import { readOfflineAvailability } from '#offline/offline-availability.js';
import type { OfflineAvailability } from '#offline/offline-availability.js';
import {
  announceOfflineRequest,
  pageOfflineRequestStore,
  readOfflineRequest,
  saveDataOn,
  writeOfflineRequest,
} from '#offline/offline-request.js';
import { isDesktopTarget } from '#lib/build-target.js';

/** How often the row reads the worker's whole record and bytes again while it is shown. Milliseconds. */
export const offlineAvailabilityRefresh = 2000;

/** What the row shows: the reading, the person's request and `Save-Data`. */
type RowState = Readonly<{
  supported: boolean;
  saveData: boolean;
  requested: boolean;
  availability: OfflineAvailability | undefined;
}>;

/**
 * Whether this page can keep Tau offline at all: a production web build (the gates of `use-pwa.ts`'s
 * `isServiceWorkerBuild`, read here, not imported: importing that module into Settings' chunk splits the interactive
 * tier's route-class registry into a request of its own) in a browser with service workers and Cache Storage.
 *
 * @returns Whether a worker can keep Tau offline here.
 */
const isSupported = (): boolean =>
  import.meta.env.PROD &&
  import.meta.env.TAU_SERVICE_WORKER === 'enabled' &&
  !isDesktopTarget() &&
  'serviceWorker' in globalThis.navigator &&
  'caches' in globalThis;

/** Read the row's state now: the request, `Save-Data`, and the worker's whole record and bytes (none while one waits). */
const readRowState = async (): Promise<RowState> => {
  const supported = isSupported();
  const saveData = saveDataOn(globalThis.navigator);
  if (!supported) {
    return { supported, saveData, requested: false, availability: undefined };
  }
  const { serviceWorker } = globalThis.navigator;
  const [requested, availability] = await Promise.all([
    readOfflineRequest(pageOfflineRequestStore()),
    serviceWorker
      .getRegistration()
      .catch(() => undefined)
      .then(async (registration) =>
        readOfflineAvailability({
          caches: globalThis.caches,
          origin: globalThis.location.origin,
          controller: serviceWorker.controller,
          // With a waiting worker the reading asks the active one nothing (K1).
          registration,
        }),
      ),
  ]);
  return { supported, saveData, requested, availability };
};

/**
 * The row's status line: whole or not, from the worker's whole record, and while not whole the bytes left with a
 * progress bar, when the worker gave them.
 *
 * @param props - Whether a worker can run, and the reading.
 * @returns The line.
 */
function OfflineStatus({
  isSupported: supported,
  availability,
}: {
  readonly isSupported: boolean;
  readonly availability: OfflineAvailability | undefined;
}): React.JSX.Element {
  const whole = availability?.whole ?? false;
  const { bytesLeft, bytesTotal } = availability ?? {};
  const progress =
    supported && !whole && bytesLeft !== undefined && bytesTotal !== undefined && bytesTotal > 0
      ? { left: bytesLeft, percent: Math.min(100, Math.max(0, ((bytesTotal - bytesLeft) / bytesTotal) * 100)) }
      : undefined;
  return (
    <div role='status' className='flex flex-col gap-1.5 text-xs text-muted-foreground'>
      <span>{supported ? (whole ? offlineAvailableCopy : offlineNotYetCopy) : offlineUnsupportedCopy}</span>
      {progress === undefined ? undefined : (
        <>
          <Progress aria-label={offlineProgressLabel} value={progress.percent} className='h-1.5' />
          <span>{offlineBytesLeftCopy(formatBytes(progress.left))}</span>
        </>
      )}
    </div>
  );
}

/**
 * Settings → Filesystem's "Make Tau available offline" row (offline PWA blueprint revision 6, OW4). Under `Save-Data`
 * the page asks for no fill until the person turns the switch on; the switch stores their standing request
 * (`offline-request.ts`) and tells every page to ask, and turning it off removes it. Without `Save-Data` the page fills
 * anyway, so the switch reads on and cannot be turned off. The status line reads the worker's whole record and the
 * bytes still to download every time it refreshes, never a remembered value.
 *
 * @returns The row.
 */
export function OfflineAvailabilitySetting(): React.JSX.Element | undefined {
  const id = useId();
  const [state, setState] = useState<RowState | undefined>(undefined);

  const refresh = useCallback(async (): Promise<void> => {
    setState(await readRowState());
  }, []);

  useEffect(() => {
    let isCurrent = true;
    const read = async (): Promise<void> => {
      const next = await readRowState();
      if (isCurrent) {
        setState(next);
      }
    };
    // async-iife: bootstrap -- an effect cannot await; each reading replaces the last.
    void read();
    const timer = setInterval(() => {
      void read();
    }, offlineAvailabilityRefresh);
    return () => {
      isCurrent = false;
      clearInterval(timer);
    };
  }, []);

  const setRequested = useCallback(
    async (requested: boolean): Promise<void> => {
      const factory = pageOfflineRequestStore();
      if (factory === undefined) {
        return;
      }
      setState((previous) => (previous === undefined ? previous : { ...previous, requested }));
      try {
        await writeOfflineRequest(factory, requested);
      } finally {
        announceOfflineRequest();
        await refresh();
      }
    },
    [refresh],
  );

  const supported = state?.supported ?? true;
  const automatic = state !== undefined && supported && !state.saveData;
  const checked = automatic || (state?.requested ?? false);

  return (
    <SettingsRow
      settingId='offline-availability'
      htmlFor={id}
      title={offlineAvailabilityTitle}
      description={offlineAvailabilityDescription}
      {...(automatic ? { info: offlineAutomaticCopy } : {})}
      control={
        <Switch
          id={id}
          aria-label={offlineAvailabilityTitle}
          checked={checked}
          disabled={state === undefined || !supported || automatic}
          onCheckedChange={(next) => {
            // async-iife: bootstrap -- a switch's change handler cannot await; the row re-reads when it settles.
            void setRequested(next);
          }}
        />
      }
    >
      {state === undefined ? undefined : <OfflineStatus isSupported={supported} availability={state.availability} />}
    </SettingsRow>
  );
}
