/**
 * The services host's half of the permission bridge (W9): applies each operation main forwards to the permission
 * store and answers it. The utility re-checks every frame itself, as it does for an agent-host port, because it is the
 * process that writes the file.
 */

import type { PermissionMode } from '@taucad/host';

import { permissionOperationOf } from '@taucad/types/desktop';
import type { PermissionAnswerFrame, PermissionOperation } from '@taucad/types/desktop';
import type { PermissionStore } from '#permission-store.js';
import { permissionRequestIdSchema } from '@taucad/types/desktop-ids';
import { readStored } from '@taucad/ids';

/** @public */
export type PermissionHostOptions = Readonly<{
  store: PermissionStore;
  /**
   * The utility's own admitted-root check. It may wait, bounded, for a root main has just published to settle: a new
   * chat's seed can arrive right after the grant that admits its folder, and refusing it then left the chat in Ask with
   * no word (R12).
   */
  isTrustedRoot: (root: string) => boolean | Promise<boolean>;
  /** Post one answer back to main. */
  answer: (frame: PermissionAnswerFrame) => void;
  log?: ((event: string, detail?: unknown, level?: 'info' | 'warn') => void) | undefined;
}>;

/**
 * What a refused root answers. Distinct from a malformed frame's refusal, so the renderer can say the folder is not
 * trusted rather than show Ask as if nothing were wrong (R12).
 *
 * @public
 */
export const untrustedRootMessage =
  'This project’s folder is not trusted on this computer, so its permissions cannot be read or saved.';

/** @public */
export type PermissionHost = Readonly<{
  /** Apply one `permissions-request` frame; always answers, once. */
  handle: (frame: Readonly<Record<string, unknown>>) => Promise<void>;
}>;

const apply = async (store: PermissionStore, operation: PermissionOperation): Promise<PermissionMode> => {
  switch (operation.operation) {
    case 'chat-mode': {
      return store.modeOf(operation.projectRoot, operation.chatId);
    }
    case 'set-chat-mode': {
      return store.setChatMode(operation.projectRoot, operation.chatId, operation.mode);
    }
    case 'seed-chat': {
      return store.seed(operation.projectRoot, operation.chatId);
    }
    case 'remove-chat': {
      return store.remove(operation.projectRoot, operation.chatId);
    }
    case 'default-mode': {
      return store.defaultMode();
    }
    case 'set-default-mode': {
      return store.setDefaultMode(operation.mode);
    }
  }
};

/**
 * Serve the permission store to main's forwarded requests.
 *
 * @public
 * @param options - The store, the root check and the answer sink.
 * @returns The frame handler.
 */
export const createPermissionHost = (options: PermissionHostOptions): PermissionHost => ({
  handle: async (frame) => {
    const requestId = readStored(permissionRequestIdSchema, frame['requestId']);
    if (requestId === undefined) {
      return;
    }
    /* The chat id enters the process that writes the store here, parsed to its kind. */
    const operation = permissionOperationOf(frame);
    if (operation === undefined) {
      options.log?.('permissions.refused', { operation: frame['operation'] }, 'warn');
      options.answer({ type: 'permissions-failed', requestId, message: 'The permission request was refused.' });
      return;
    }
    /* Removing only ever lowers a chat to Ask, so a chat whose folder was disconnected can still drop its entry. */
    if (
      'projectRoot' in operation &&
      operation.operation !== 'remove-chat' &&
      !(await options.isTrustedRoot(operation.projectRoot))
    ) {
      options.log?.('permissions.untrusted-root', { operation: operation.operation }, 'warn');
      options.answer({ type: 'permissions-failed', requestId, message: untrustedRootMessage });
      return;
    }
    try {
      const mode = await apply(options.store, operation);
      if (operation.operation.startsWith('set-')) {
        options.log?.('permissions.mode-changed', { operation: operation.operation, mode });
      }
      options.answer({ type: 'permissions-answered', requestId, mode });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      options.log?.('permissions.failed', { operation: operation.operation, message }, 'warn');
      options.answer({ type: 'permissions-failed', requestId, message: 'Tau could not save the permission setting.' });
    }
  },
});
