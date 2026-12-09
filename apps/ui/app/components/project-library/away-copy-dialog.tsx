/**
 * The open's question when every copy of a project on this device is in a folder that is not connected (project
 * identity blueprint OQ5): it says where each copy is and offers **Reconnect**, the default, and **Download another
 * copy**, which clones into the creation location. Nothing is created until the person chooses.
 *
 * Asked about copies whose directories hold an invalid project (`reason: 'unreadable'`, re-review N2), it says where each
 * is and offers **Show in library**, the default, where each copy's problem is listed, and **Download another copy**.
 */

import { useCallback, useRef, useState } from 'react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@taucad/ui/components/alert-dialog';
import { Button } from '@taucad/ui/components/button';
import type { AskAwayCopy, AwayCopyChoice, AwayCopyPrompt } from '#hooks/use-open-cloud-project.js';

/**
 * The prompt's dialog and the `ask` the open verb takes. Each ask answers once: a choice, or `undefined` when the
 * dialog is dismissed or another ask replaces it.
 *
 * @returns The dialog to render and the ask.
 * @public
 */
export const useAwayCopyPrompt = (): Readonly<{ ask: AskAwayCopy; dialog: React.JSX.Element }> => {
  const [prompt, setPrompt] = useState<AwayCopyPrompt | undefined>();
  const answer = useRef<((choice: AwayCopyChoice) => void) | undefined>(undefined);

  const settle = useCallback((choice: AwayCopyChoice): void => {
    const resolve = answer.current;
    answer.current = undefined;
    setPrompt(undefined);
    resolve?.(choice);
  }, []);

  const ask = useCallback<AskAwayCopy>(
    async (next) =>
      new Promise<AwayCopyChoice>((resolve) => {
        answer.current?.(undefined);
        answer.current = resolve;
        setPrompt(next);
      }),
    [],
  );

  const unsynced = prompt?.copies.some((copy) => copy.unsyncedAtClose) === true;
  const unreadable = prompt?.reason === 'unreadable';
  const places = prompt?.copies.map((copy) => copy.place).join(', ');
  const where = prompt?.copies.length === 1 ? 'The copy on this device is in ' : 'The copies on this device are in ';
  const dialog = (
    <AlertDialog
      open={prompt !== undefined}
      onOpenChange={(open) => {
        if (!open) {
          settle(undefined);
        }
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {prompt?.name} {unreadable ? 'can’t be opened from this device' : 'is in a folder that isn’t connected'}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {where}
            {places}.{' '}
            {unreadable
              ? 'Tau can’t read it as a project. See what’s wrong in the project library, or download another copy from Tau Cloud.'
              : 'Reconnect the folder to open it, or download another copy from Tau Cloud.'}
            {unsynced ? ' That copy may hold changes that aren’t backed up.' : ''}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <Button
            variant='outline'
            onClick={() => {
              settle('download');
            }}
          >
            Download another copy
          </Button>
          <AlertDialogAction
            autoFocus
            onClick={() => {
              settle(unreadable ? 'library' : 'reconnect');
            }}
          >
            {unreadable ? 'Show in library' : 'Reconnect'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );

  return { ask, dialog };
};
