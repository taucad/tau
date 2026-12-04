import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from '@taucad/ui/components/sonner';
import { useWaitClockSource } from '@taucad/ui/hooks/use-wait-clock';

/** Where a confirmation dialog's command is: not run, running since `startedAt`, or failed with its words. */
export type DialogCommand = Readonly<
  | { status: 'idle' }
  | { status: 'pending'; startedAt: number }
  | { status: 'failed'; message: string; detail: string | undefined }
>;

/** One opening of a confirmation dialog: what it was opened for, and its command. A new opening is a new session. */
export type DialogSession<T> = Readonly<{ target: T; command: DialogCommand }>;

/** What a dialog says when its command fails: in the dialog while it is open, by toast once it was closed. */
export type DialogCommandFailure<T> = Readonly<{ message: string; toast: (target: T) => string; log: string }>;

export type DialogCommandControls<T> = Readonly<{
  /** The open session, or `undefined` while the dialog is closed. */
  session: DialogSession<T> | undefined;
  /** Opens the dialog for `target`: its running command if one still runs for it, otherwise a command not yet run. */
  open: (target: T) => void;
  /** Closes the dialog, also while its command runs: that command's outcome is then reported by toast. */
  close: () => void;
  /**
   * Runs `perform` for the open session's target. The dialog stays open while it runs and closes when it succeeds; a
   * failure stays in the dialog. Does nothing while a command of this session runs.
   */
  run: (perform: (target: T) => Promise<void>, failure: DialogCommandFailure<T>) => Promise<void>;
  /** Whether the open session's command is running, read at call time. */
  isBusy: () => boolean;
}>;

/**
 * A confirmation dialog's session and command (FW8): the dialog shows the true state of a command that takes a few
 * hundred milliseconds, and never traps the page on a command that does not settle.
 *
 * @param keyOf - What the target is, as a string: a listing rebuilds equal targets as new objects, so a running
 * command is found again by this key, never by identity. Pass a function defined outside render.
 */
export function useDialogCommand<T>(keyOf: (target: T) => string): DialogCommandControls<T> {
  const clock = useWaitClockSource();
  const [session, setSession] = useState<DialogSession<T>>();
  /* The session as last written, so a settling command can tell whether its own session is still the open one. */
  const current = useRef<DialogSession<T>>(undefined);
  /* Commands still running, by the key of their target: closing a dialog does not forget its command, so reopening that target shows
     the running command instead of offering to run it again. */
  const running = useRef(new Map<string, DialogSession<T>>());
  /* A command that settles after the library unmounted has no dialog to show its outcome, so it reports by toast. */
  const isMounted = useRef(false);
  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
    };
  }, []);
  const write = useCallback((next: DialogSession<T> | undefined): void => {
    current.current = next;
    setSession(next);
  }, []);
  /** Whether `session` is still the one the person sees. */
  const isShown = useCallback(
    (session: DialogSession<T>): boolean => isMounted.current && current.current === session,
    [],
  );

  const open = useCallback(
    (target: T): void => {
      write(running.current.get(keyOf(target)) ?? { target, command: { status: 'idle' } });
    },
    [keyOf, write],
  );
  const close = useCallback((): void => {
    write(undefined);
  }, [write]);
  const isBusy = useCallback((): boolean => current.current?.command.status === 'pending', []);

  const run = useCallback(
    async (perform: (target: T) => Promise<void>, failure: DialogCommandFailure<T>): Promise<void> => {
      const opened = current.current;
      if (opened === undefined || opened.command.status === 'pending') {
        return;
      }
      const { target } = opened;
      const key = keyOf(target);
      const pending: DialogSession<T> = { target, command: { status: 'pending', startedAt: clock.now() } };
      running.current.set(key, pending);
      write(pending);
      try {
        await perform(target);
        running.current.delete(key);
        if (isShown(pending)) {
          write(undefined);
        }
      } catch (error) {
        running.current.delete(key);
        const detail = error instanceof Error ? error.message : undefined;
        console.error(failure.log, error);
        if (isShown(pending)) {
          write({ target, command: { status: 'failed', message: failure.message, detail } });
        } else {
          toast.error(failure.toast(target), { description: detail });
        }
      }
    },
    [clock, isShown, keyOf, write],
  );

  return { session, open, close, run, isBusy };
}
