import { useRef, useState } from 'react';
import { Hand, ShieldAlert } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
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
import {
  bypassConfirmation,
  permissionModeAnnouncement,
  permissionModeOptions,
} from '#components/chat/permission-mode-copy.js';
import { toast } from '@taucad/ui/components/sonner';
import { isDesktopTarget } from '@taucad/files-ui/filesystem/desktop-bridge';
import { desktopPermissions } from '@taucad/files-ui/filesystem/desktop-permissions';
import type { PermissionMode } from '@taucad/files-ui/filesystem/desktop-permissions';
import { useChatComposer } from '#hooks/active-chat-provider.js';
import { useChatPermissionMode } from '#hooks/use-permission-mode.js';
import { useProject } from '#hooks/use-project.js';
import { agentPlacementOf } from '#lib/agent-host-placement.js';

/** One choice of the + menu's Permission view: its name, what it does, and its glyph and tone in the list. */
export type ComposerPermissionOption = {
  readonly value: string;
  readonly name: string;
  readonly description?: string;
  readonly icon: LucideIcon;
  /** The glyph's tone; never the only signal, since the row names the mode. */
  readonly tone?: string;
};

/** The composer's permission mode, as the + menu's Permission row shows and sets it (OP5, OP38). */
export type ComposerPermission = {
  /** The current mode. */
  readonly current: ComposerPermissionOption;
  readonly options: readonly ComposerPermissionOption[];
  /**
   * Choose a mode. A mode that needs a confirmation opens it instead and applies on confirm.
   *
   * @returns `confirming` when a confirmation dialog took focus, else `applied`.
   */
  readonly select: (value: string) => 'applied' | 'confirming';
};

/** The mode and the confirmation dialog it may open, which the composer renders beside its bar. */
export type ComposerPermissionState = {
  readonly permission: ComposerPermission | undefined;
  readonly confirmation: React.ReactNode;
};

/* The glyph follows the mode, and its warning tone is never the only signal. */
const tauOptions: readonly ComposerPermissionOption[] = permissionModeOptions.map((option) => ({
  ...option,
  ...(option.value === 'bypass' ? { icon: ShieldAlert, tone: 'text-warning' } : { icon: Hand }),
}));

/**
 * The Tau agent's permission mode on a desktop chat (blueprint D19, W9): Ask or Bypass, from the services host's
 * store. Choosing Bypass opens a focus-trapped confirmation every time, Cancel focused (RQ2); closing it hands focus
 * to the editor. A change applies from the agent's next call. No mode off desktop, for an external agent, or before
 * the chat exists.
 *
 * @param focusEditor - Where focus goes when the confirmation closes.
 * @returns The mode, if this chat has one, and the confirmation to render.
 */
function useDesktopTauPermissionMode(focusEditor: () => void): ComposerPermissionState {
  const composer = useChatComposer();
  const project = useProject({ enableNoContext: true });
  const { execution } = composer.execution;
  const isEligible =
    desktopPermissions() !== undefined && execution.kind === 'tau' && agentPlacementOf(execution) === 'desktop';
  const projectId = isEligible ? project?.projectId : undefined;
  const chatId = isEligible ? composer.session?.activeChatId : undefined;
  const { mode, setMode } = useChatPermissionMode(projectId, chatId);
  /* The chat whose Bypass confirmation is open: the dialog shows only while that chat is still the composer's. */
  const [confirmingFor, setConfirmingFor] = useState<string | undefined>(undefined);
  /* An announcement belongs to the chat it was made for, so it is silent once the composer shows another chat. */
  const [announcement, setAnnouncement] = useState<Readonly<{ key: string; text: string }> | undefined>(undefined);
  const cancelRef = useRef<HTMLButtonElement>(null);
  /*
   * Per chat, the mode last asked for while a change is saving; and the chain that saves changes in the order they
   * were made. Keyed by project and chat, so one chat's pending change never stands in for another's mode.
   */
  const pendingRef = useRef(new Map<string, { readonly mode: PermissionMode; readonly request: number }>());
  const chatKey = `${projectId ?? ''}:${chatId ?? ''}`;
  const isConfirming = confirmingFor === chatKey;
  if (confirmingFor !== undefined && !isConfirming) {
    /* The composer moved to another chat: that confirmation is dismissed, not kept for when it comes back. */
    setConfirmingFor(undefined);
  }
  const requestRef = useRef(0);
  const queueRef = useRef<Promise<void>>(Promise.resolve());

  const apply = async (next: PermissionMode, confirmed: boolean): Promise<void> => {
    /* Each request has its own number, so a finished save clears only its own pending mode, never a later request's. */
    requestRef.current += 1;
    const request = requestRef.current;
    const key = chatKey;
    pendingRef.current.set(key, { mode: next, request });
    const run = async (): Promise<void> => {
      try {
        const applied = await setMode(next, confirmed);
        setAnnouncement({ key, text: permissionModeAnnouncement(applied, 'chat') });
      } catch {
        toast.error('Tau could not change this chat’s permissions.');
      } finally {
        if (pendingRef.current.get(key)?.request === request) {
          pendingRef.current.delete(key);
        }
      }
    };
    /* Serialized, so the last choice is the one that stands. */
    const previous = queueRef.current;
    const queued = (async (): Promise<void> => {
      await previous;
      await run();
    })();
    queueRef.current = queued;
    return queued;
  };

  const current = tauOptions.find((option) => option.value === mode);
  const permission: ComposerPermission | undefined =
    current === undefined
      ? undefined
      : {
          current,
          options: tauOptions,
          select: (value) => {
            /* Compared with this chat's change still saving, so Ask chosen while Bypass saves is not dropped. */
            if (value === (pendingRef.current.get(chatKey)?.mode ?? mode)) {
              return 'applied';
            }
            if (value === 'bypass') {
              setConfirmingFor(chatKey);
              return 'confirming';
            }
            void apply(value as PermissionMode, false);
            return 'applied';
          },
        };

  const confirmation = (
    <>
      <AlertDialog
        open={isConfirming}
        onOpenChange={(isOpen) => {
          setConfirmingFor(isOpen ? chatKey : undefined);
        }}
      >
        <AlertDialogContent
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            cancelRef.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            focusEditor();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{bypassConfirmation.title}</AlertDialogTitle>
            <AlertDialogDescription>{bypassConfirmation.body}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel ref={cancelRef} title={bypassConfirmation.cancelDescription}>
              {bypassConfirmation.cancel}
            </AlertDialogCancel>
            <AlertDialogAction
              title={bypassConfirmation.confirmChat}
              onClick={() => {
                /* Only for the chat that opened it: a dialog left from another chat is closed and applies nothing. */
                if (isConfirming) {
                  void apply('bypass', true);
                }
              }}
            >
              {bypassConfirmation.confirm}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <span role='status' aria-live='polite' className='sr-only'>
        {announcement?.key === chatKey ? announcement.text : ''}
      </span>
    </>
  );

  return { permission, confirmation };
}

const noPermissionMode: ComposerPermissionState = { permission: undefined, confirmation: null };

/**
 * The Tau agent's permission mode: on a desktop build the services host's (above); elsewhere none, without reading it.
 *
 * @public
 */
export const useTauPermissionMode: (focusEditor: () => void) => ComposerPermissionState = isDesktopTarget
  ? useDesktopTauPermissionMode
  : () => noPermissionMode;
