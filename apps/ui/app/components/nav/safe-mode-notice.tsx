/**
 * The safe-mode notice (desktop resilient startup blueprint, D0; R12). Shown in the sidebar's notice band for the whole
 * page load that started in safe mode, on the web (`?safe=1`) and on desktop, and says why it started. Safe mode is
 * never stored: the next normal start drops the notice. It is the same notice as the update control, so it covers
 * nothing: the sidebar's account footer and the page stay reachable.
 */
import { ShieldAlert } from 'lucide-react';
import { Button } from '@taucad/ui/components/button';
import { useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { desktopSafeMode, desktopTroubleshooting } from '#lib/desktop-safe-mode.js';
import type { SafeModeReason } from '#lib/desktop-safe-mode.js';
import { SidebarNoticeActions, SidebarNoticeDisclosure } from '#components/nav/sidebar-notices.js';

const reasonCopy: Record<SafeModeReason, string> = {
  requested: 'You started Tau in safe mode. Only Home is open; other folders are not connected.',
  'unhealthy-launches': 'Tau did not start properly last time, so it started in safe mode. Only Home is open.',
};

/**
 * The safe-mode notice. Its details start open, so the reason and the way out are seen without a click.
 *
 * @param props - Why safe mode started, and optional actions (desktop: the recovery panel and a normal restart).
 * @returns The notice.
 * @public
 */
export function SafeModeCard({
  reason,
  children,
}: {
  readonly reason: SafeModeReason;
  readonly children?: ReactNode;
}): React.JSX.Element {
  const [isOpen, setIsOpen] = useState(true);
  return (
    <SidebarNoticeDisclosure
      title='Safe mode'
      icon={ShieldAlert}
      detailsLabel='Safe mode'
      slot='safe-mode-bar'
      isOpen={isOpen}
      onOpenChange={setIsOpen}
    >
      <p className='px-1 text-xs leading-4 text-muted-foreground'>{reasonCopy[reason]}</p>
      <SidebarNoticeActions className='mt-3'>
        {children ?? (
          /* A document load without the parameter is a normal start. */
          <Button asChild size='xs' glyph='xs' variant='outline'>
            <a href='/'>Restart normally</a>
          </Button>
        )}
      </SidebarNoticeActions>
    </SidebarNoticeDisclosure>
  );
}

/**
 * The desktop notice's exits: the recovery panel (main's recovery window) and a normal restart. A shell whose preload
 * lacks a call shows no button for it.
 *
 * @returns The actions.
 * @public
 */
export function DesktopSafeModeActions(): React.JSX.Element {
  const troubleshooting = desktopTroubleshooting();
  const open = troubleshooting?.open;
  const restartNormally = troubleshooting?.restartNormally;
  return (
    <>
      {open === undefined ? undefined : (
        /* The secondary exit sits on the shell's inner edge, as the update's "What's new" does. */
        <Button
          variant='ghost'
          size='xs'
          glyph='xs'
          className='mr-auto'
          onClick={() => {
            void open();
          }}
        >
          Open Recovery…
        </Button>
      )}
      {restartNormally === undefined ? undefined : (
        <Button
          variant='outline'
          size='xs'
          glyph='xs'
          onClick={() => {
            void restartNormally();
          }}
        >
          Restart normally
        </Button>
      )}
    </>
  );
}

/* Safe mode is fixed for the page load, so there is nothing to subscribe to. */
const subscribeNever = (): (() => void) => () => undefined;

/**
 * The notice for this page load, when it started in safe mode: desktop's reason from the preload, else `requested` for
 * `?safe=1`. Both are read in the browser only, so the server document and the hydrating render carry no notice and
 * hydration agrees; React renders the notice right after (the `useClientFact` pattern of `#lib/client-facts`).
 *
 * @param props - Whether this runtime was started with `?safe=1`.
 * @returns The notice, or nothing for a normal load and before hydration.
 * @public
 */
export function SafeModeNotice({ isRequested }: { readonly isRequested: boolean }): React.JSX.Element | undefined {
  const reason = useSyncExternalStore(
    subscribeNever,
    (): SafeModeReason | undefined => desktopSafeMode()?.reason ?? (isRequested ? 'requested' : undefined),
    () => undefined,
  );
  if (reason === undefined) {
    return undefined;
  }
  return (
    <SafeModeCard reason={reason}>
      {desktopSafeMode() === undefined ? undefined : <DesktopSafeModeActions />}
    </SafeModeCard>
  );
}
