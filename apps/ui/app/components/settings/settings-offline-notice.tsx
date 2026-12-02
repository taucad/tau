import { WifiOff } from 'lucide-react';
import { useNetworkConnectivity } from '#hooks/use-network-connectivity.js';
import { settingsNeedConnectionCopy } from '#lib/offline-copy.js';

/**
 * In place of settings that read or write the server, while the page reads offline. The rest of the dialog stays
 * usable, and the controls come back when the browser reports the network again.
 */
export function SettingsOfflineNotice(): React.JSX.Element {
  const [title, description] = settingsNeedConnectionCopy;
  return (
    // A status, so going offline with Settings open is announced.
    <div
      role='status'
      className='flex flex-col items-center justify-center gap-4 rounded-xl border bg-card px-4 py-16 text-center'
    >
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
 * Settings that need the server: their controls online, {@link SettingsOfflineNotice} in their place offline.
 *
 * @param props - The settings that need the server.
 * @returns The settings, or the offline notice.
 */
export function SettingsNeedConnection({ children }: { readonly children: React.ReactNode }): React.JSX.Element {
  const isOnline = useNetworkConnectivity();
  // oxlint-disable-next-line react/jsx-no-useless-fragment -- needed for consistent return type
  return isOnline ? <>{children}</> : <SettingsOfflineNotice />;
}
