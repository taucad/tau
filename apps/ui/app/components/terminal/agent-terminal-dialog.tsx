/**
 * An agent CLI's update where no workbench can hold its Terminal tab, such as Home (ACP agent policy rule 16): the same
 * tab body, in a dialog. Only its own Close ends it, so a stray click or Escape never stops an update half way.
 */

import { Suspense } from 'react';
import { lazyCode } from '@taucad/ui-core/lib/lazy-code';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@taucad/ui/components/dialog';
import {
  agentTerminalTaskOf,
  desktopAgentSignInBridge,
  dismissAgentSignIn,
  useDetachedAgentTerminal,
} from '#components/terminal/agent-sign-ins.js';
import { agentTerminalTitle } from '#components/terminal/agent-terminal-title.js';

const AgentSignInTab = lazyCode(async () => {
  const module = await import('#components/terminal/agent-sign-in-tab.js');
  return { default: module.AgentSignInTab };
});

const keepOpen = (event: Event): void => {
  event.preventDefault();
};

/**
 * The dialog, while an update asked for outside a workbench is open.
 *
 * @returns The dialog, or nothing.
 * @public
 */
export function AgentTerminalDialog(): React.JSX.Element | undefined {
  const key = useDetachedAgentTerminal();
  const task = key === undefined ? undefined : agentTerminalTaskOf(key);
  const bridge = task === undefined ? undefined : desktopAgentSignInBridge(task.kind);
  if (key === undefined || task === undefined || bridge === undefined) {
    return undefined;
  }
  const close = (): void => {
    dismissAgentSignIn(key);
  };
  return (
    <Dialog
      open
      onOpenChange={(isOpen) => {
        if (!isOpen) {
          close();
        }
      }}
    >
      <DialogContent
        className='flex h-[min(28rem,80dvh)] flex-col sm:max-w-3xl'
        onEscapeKeyDown={keepOpen}
        onInteractOutside={keepOpen}
      >
        <DialogHeader>
          <DialogTitle>{agentTerminalTitle(task)}</DialogTitle>
          <DialogDescription>Closing this window stops the update.</DialogDescription>
        </DialogHeader>
        <div className='min-h-0 flex-1 overflow-hidden rounded-md border'>
          <Suspense>
            <AgentSignInTab agentId={key} bridge={bridge} onClose={close} />
          </Suspense>
        </div>
      </DialogContent>
    </Dialog>
  );
}
