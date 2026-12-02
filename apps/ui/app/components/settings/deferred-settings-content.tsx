import { useEffect, useState } from 'react';
import { RefreshCcw } from 'lucide-react';
import { Button } from '@taucad/ui/components/button';
import type { SettingsSection } from '@taucad/settings-ui/components/settings/settings-section';
import { SettingsPageSkeleton } from '@taucad/settings-ui/components/settings/settings-item';
import type { SettingsContent } from '#components/settings/settings-content.js';
import { loadCode, readCodeLoadFailureOutcome } from '@taucad/ui-core/lib/code-loading';
import { codeNotOnDeviceCopy, offlineRetryLabel } from '#lib/offline-copy.js';
import { useNetworkConnectivity } from '#hooks/use-network-connectivity.js';

const loadSettingsContent = async (): Promise<{ SettingsContent: typeof SettingsContent }> =>
  loadCode(async () => import('#components/settings/settings-content.js'));

type ContentState =
  | { status: 'loading' }
  | { status: 'ready'; Content: typeof SettingsContent }
  | { status: 'failed'; failure: unknown };

/** Load settings controls only inside an open settings surface, keeping navigation available on failure. */
export function DeferredSettingsContent({ section }: { readonly section: SettingsSection }): React.JSX.Element {
  const [state, setState] = useState<ContentState>({ status: 'loading' });
  const isOnline = useNetworkConnectivity();
  useEffect(() => {
    const controller = new AbortController();
    // async-iife: bootstrap -- the effect owns cancellation and exposes a settled failure with Reload.
    void (async (): Promise<void> => {
      try {
        const { SettingsContent: Content } = await loadSettingsContent();
        if (!controller.signal.aborted) {
          setState({ status: 'ready', Content });
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          setState({ status: 'failed', failure: error });
        }
      }
    })();
    return () => {
      controller.abort();
    };
  }, []);

  if (state.status === 'ready') {
    return <state.Content section={section} />;
  }
  if (state.status === 'failed') {
    // Offline a reload fetches nothing new, so the owner reads `offline` and the panel says so (WP4, O4). The failure is
    // kept and the owner asked at render with the network read now, so copy, label and state agree either way.
    const codeNotOnDevice = readCodeLoadFailureOutcome(state.failure, isOnline) === 'offline';
    const [title, description] = codeNotOnDevice
      ? codeNotOnDeviceCopy
      : [undefined, 'Settings did not finish loading. Reload to continue.'];
    return (
      // This page keeps a module that failed to load failed, so only a reload can load it (FP9): no in-place retry.
      <div role='alert' aria-label='Settings unavailable' className='flex flex-col items-start gap-3'>
        {title === undefined ? null : <p className='font-medium'>{title}</p>}
        <p>{description}</p>
        <Button
          variant='outline'
          // Offline a new realm would load nothing new, so Try again waits; online it is Reload (WP4, O4).
          disabled={codeNotOnDevice}
          onClick={() => {
            globalThis.location.reload();
          }}
        >
          <RefreshCcw className='size-4' />
          {codeNotOnDevice ? offlineRetryLabel : 'Reload'}
        </Button>
      </div>
    );
  }
  return (
    // The controls' code is still arriving: draw the page's shape, not a line of text.
    <SettingsPageSkeleton label='Loading settings' />
  );
}
