import { useId } from 'react';
import { useActorRef, useSelector } from '@xstate/react';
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
import type { OfflineAvailability } from '#offline/offline-availability.js';
import { pageOfflineRequestStore } from '#offline/offline-request.js';
import { offlineAvailabilityRowMachine } from '#offline/offline-availability-row.machine.js';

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
 * bytes still to download every time its actor (`offline-availability-row.machine.ts`) refreshes, never a remembered
 * value.
 *
 * @returns The row.
 */
export function OfflineAvailabilitySetting(): React.JSX.Element | undefined {
  const id = useId();
  // The row's actor reads, refreshes every `offlineAvailabilityRefresh` and stores the request; unmounting stops it.
  const rowRef = useActorRef(offlineAvailabilityRowMachine);
  const state = useSelector(rowRef, (snapshot) => snapshot.context.row);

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
            // Without IndexedDB there is no request to store, so the switch does not move.
            if (pageOfflineRequestStore() !== undefined) {
              rowRef.send({ type: 'requestChanged', requested: next });
            }
          }}
        />
      }
    >
      {state === undefined ? undefined : <OfflineStatus isSupported={supported} availability={state.availability} />}
    </SettingsRow>
  );
}
