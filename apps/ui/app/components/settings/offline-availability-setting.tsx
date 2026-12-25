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
  offlineCannotOpenCopy,
  offlineCannotOpenDetailCopy,
  offlineNoHeadroomCopy,
  offlineNotYetCopy,
  offlineProgressLabel,
  offlineQuotaCopy,
  offlineSaveDataCopy,
  offlineSettledCopy,
  offlineUnsupportedCopy,
} from '#lib/offline-copy.js';
import { pageOfflineRequestStore } from '#offline/offline-request.js';
import { offlineAvailabilityRowMachine, offlineRowStatus } from '#offline/offline-availability-row.machine.js';
import type { OfflineAvailabilityRow, OfflineRowStatus } from '#offline/offline-availability-row.machine.js';

/**
 * The status line's words for a status (OW7): the headline, and a second line that says why, when there is one.
 *
 * @param status - The row's status.
 * @returns The headline and the reason.
 */
const statusWords = (status: OfflineRowStatus): Readonly<{ headline: string; reason?: string }> => {
  switch (status.kind) {
    case 'unsupported': {
      return { headline: offlineUnsupportedCopy };
    }
    case 'whole': {
      return { headline: offlineAvailableCopy };
    }
    case 'settled': {
      return { headline: offlineSettledCopy(status.missing) };
    }
    case 'cannot-open': {
      return { headline: offlineCannotOpenCopy, reason: offlineCannotOpenDetailCopy };
    }
    case 'save-data': {
      return { headline: offlineNotYetCopy, reason: offlineSaveDataCopy };
    }
    case 'quota': {
      return { headline: offlineNotYetCopy, reason: offlineQuotaCopy };
    }
    case 'no-headroom': {
      return { headline: offlineNotYetCopy, reason: offlineNoHeadroomCopy };
    }
    case 'filling': {
      return { headline: offlineNotYetCopy };
    }
  }
};

/** The statuses that still have bytes to download, which show the progress bar. */
const downloading = new Set<OfflineRowStatus['kind']>(['filling', 'save-data', 'quota', 'no-headroom']);

/**
 * The row's status line: whole, settled or not, from the worker's records, and why the download is not going on when
 * the worker or the browser says; while bytes remain, the bytes left with a progress bar, when the worker gave them.
 *
 * @param props - The reading.
 * @returns The line.
 */
function OfflineStatus({ row }: { readonly row: OfflineAvailabilityRow }): React.JSX.Element {
  const status = offlineRowStatus(row);
  const { headline, reason } = statusWords(status);
  const { bytesLeft, bytesTotal } = row.availability ?? {};
  const progress =
    downloading.has(status.kind) && bytesLeft !== undefined && bytesTotal !== undefined && bytesTotal > 0
      ? { left: bytesLeft, percent: Math.min(100, Math.max(0, ((bytesTotal - bytesLeft) / bytesTotal) * 100)) }
      : undefined;
  return (
    <div role='status' className='flex flex-col gap-1.5 text-xs text-muted-foreground'>
      <span>{headline}</span>
      {reason === undefined ? undefined : <span>{reason}</span>}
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
      {state === undefined ? undefined : <OfflineStatus row={state} />}
    </SettingsRow>
  );
}
