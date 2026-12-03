import { useState } from 'react';
import { WifiOff } from 'lucide-react';
import { useNetworkConnectivity } from '#hooks/use-network-connectivity.js';
import { settingsNeedConnectionCopy } from '#lib/offline-copy.js';

/**
 * In place of settings that read or write the server, while the page reads offline. The rest of the dialog stays
 * usable, and the controls come back when the browser reports the network again.
 */
function SettingsOfflineNotice(): React.JSX.Element {
  const [title, description] = settingsNeedConnectionCopy;
  return (
    <div className='flex flex-col items-center justify-center gap-4 rounded-xl border bg-card px-4 py-16 text-center'>
      <div className='flex size-12 items-center justify-center rounded-full bg-muted'>
        <WifiOff aria-hidden='true' className='size-6 text-muted-foreground' />
      </div>
      <div className='flex flex-col gap-1'>
        <p className='font-medium'>{title}</p>
        <p className='text-sm text-muted-foreground'>{description}</p>
      </div>
    </div>
  );
}

/**
 * Settings whose controls give way to {@link SettingsOfflineNotice} while `isOffline`.
 *
 * The notice goes into a status region rendered online too, so the region exists before the text arrives and going
 * offline with Settings open is announced (a live region inserted with its text is not reliably read). Empty, the
 * region is out of the layout.
 *
 * @param props - Whether to show the notice, and the settings it stands in for.
 * @returns The status region, then the settings unless offline.
 */
export function SettingsOfflineRegion({
  isOffline,
  children,
}: {
  readonly isOffline: boolean;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  return (
    <>
      <div role='status' className='empty:sr-only'>
        {isOffline ? <SettingsOfflineNotice /> : null}
      </div>
      {isOffline ? null : children}
    </>
  );
}

/**
 * Settings that need the server: their controls online, the offline notice in their place offline.
 *
 * @param props - The settings that need the server.
 * @returns The settings, or the offline notice.
 */
export function SettingsNeedConnection({ children }: { readonly children: React.ReactNode }): React.JSX.Element {
  const isOnline = useNetworkConnectivity();
  return <SettingsOfflineRegion isOffline={!isOnline}>{children}</SettingsOfflineRegion>;
}

/**
 * The sections the Settings dialog has shown while the page read online, for this dialog session (the content stays
 * mounted while the dialog is open and switches sections by prop). A section in it that needs the server to open stays
 * open offline ({@link SettingsNeedConnectionToOpen}).
 *
 * @param section - The section on screen now.
 * @returns The sections shown online so far in this dialog session.
 */
export function useSectionsOpenedOnline<Section extends string>(section: Section): ReadonlySet<Section> {
  const isOnline = useNetworkConnectivity();
  const [openedOnline, setOpenedOnline] = useState<ReadonlySet<Section>>(() => new Set(isOnline ? [section] : []));
  if (isOnline && !openedOnline.has(section)) {
    // Adjusting state during render: it only grows, and only from the section and network read now.
    setOpenedOnline(new Set([...openedOnline, section]));
  }
  return openedOnline;
}

/**
 * Settings that need the server to open, which stay mounted once open: the offline notice only while they have not
 * been shown online in this Settings dialog session (a cold offline open, with no session to render them for); once
 * shown online, going offline keeps them mounted, so a request they sent still lands and its request id is kept, and
 * they disable only what would send a new request, saying so in place.
 *
 * @param props - Whether the section was shown online in this dialog session ({@link useSectionsOpenedOnline}), and
 *   the settings that need the server to open.
 * @returns The settings, or the offline notice until they are first shown online.
 */
export function SettingsNeedConnectionToOpen({
  hasOpenedOnline,
  children,
}: {
  readonly hasOpenedOnline: boolean;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const isOnline = useNetworkConnectivity();
  return <SettingsOfflineRegion isOffline={!hasOpenedOnline && !isOnline}>{children}</SettingsOfflineRegion>;
}
