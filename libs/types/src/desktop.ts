/**
 * The desktop app's IPC contracts that its main process, preload and services host share (desktop split blueprint
 * D-DS5): the permission selector's wire and the streaming-machines quit hold.
 *
 * The desktop permission selector's wire (blueprint D19, D25, W9): the preload channels the renderer invokes, the frames
 * main forwards to the services host, and the one validator both ends of the forward apply.
 *
 * The services host is the store's only reader and writer; main validates the sender window and the project and
 * forwards. Nothing here carries a mode the model or a project file could have written: a chat's entry is keyed by the
 * host-admitted project root main canonicalised, plus the chat id.
 */

import { chatIdSchema } from '@taucad/project-core/chat-id';
import type { ChatId } from '@taucad/project-core/chat-id';

/** Who approves widening for one chat: Ask puts each widening in front of the person, Bypass grants it. */
export type DesktopPermissionMode = 'ask' | 'bypass';

/** The preload channels, one per operation. */
export const permissionChannels = {
  chatMode: 'tau:permissions:chat-mode',
  setChatMode: 'tau:permissions:set-chat-mode',
  seedChat: 'tau:permissions:seed-chat',
  removeChat: 'tau:permissions:remove-chat',
  defaultMode: 'tau:permissions:default-mode',
  setDefaultMode: 'tau:permissions:set-default-mode',
} as const;

/** One store operation as main forwards it, after validation. `projectRoot` is main's canonical spelling. */
export type PermissionOperation =
  | Readonly<{ operation: 'chat-mode'; projectRoot: string; chatId: ChatId }>
  | Readonly<{ operation: 'set-chat-mode'; projectRoot: string; chatId: ChatId; mode: DesktopPermissionMode }>
  | Readonly<{ operation: 'seed-chat'; projectRoot: string; chatId: ChatId }>
  | Readonly<{ operation: 'remove-chat'; projectRoot: string; chatId: ChatId }>
  | Readonly<{ operation: 'default-mode' }>
  | Readonly<{ operation: 'set-default-mode'; mode: DesktopPermissionMode }>;

/** Main → services host. */
export type PermissionRequestFrame = Readonly<{ type: 'permissions-request'; requestId: string }> & PermissionOperation;

/** Services host → main: the mode now in force for what was asked, or why the store could not answer. */
export type PermissionAnswerFrame =
  | Readonly<{ type: 'permissions-answered'; requestId: string; mode: DesktopPermissionMode }>
  | Readonly<{ type: 'permissions-failed'; requestId: string; message: string }>;

/**
 * The chat ids an entry is stored under: a UUID or a prefixed id, never a path. Every one is a chat id; the store keys
 * by no other, so an entry an earlier build wrote is always one a chat id names.
 */
const chatIdPattern = /^[\w-]{1,128}$/u;

/**
 * Whether a value is a mode.
 *
 * @param value - Anything off the wire.
 * @returns Whether it is `ask` or `bypass`.
 */
export const isPermissionMode = (value: unknown): value is DesktopPermissionMode =>
  value === 'ask' || value === 'bypass';

/**
 * The chat id the store keys by, read off the wire.
 *
 * @param value - Anything off the wire.
 * @returns The chat id, or undefined for anything but a bounded id with no path characters.
 */
export const permissionChatIdOf = (value: unknown): ChatId | undefined =>
  typeof value === 'string' && chatIdPattern.test(value) ? chatIdSchema.safeParse(value).data : undefined;

/**
 * Read a forwarded operation back out of a frame, refusing anything malformed. The services host applies it to every
 * frame, so a frame that skipped main's validation still cannot name a bad chat or mode.
 *
 * @param frame - The frame as received.
 * @returns The operation, or undefined.
 */
export const permissionOperationOf = (frame: Readonly<Record<string, unknown>>): PermissionOperation | undefined => {
  const { operation, projectRoot, mode } = frame;
  if (operation === 'default-mode') {
    return { operation };
  }
  if (operation === 'set-default-mode') {
    return isPermissionMode(mode) ? { operation, mode } : undefined;
  }
  if (typeof projectRoot !== 'string' || projectRoot === '' || projectRoot.includes('\0')) {
    return undefined;
  }
  const chatId = permissionChatIdOf(frame['chatId']);
  if (chatId === undefined) {
    return undefined;
  }
  switch (operation) {
    case 'chat-mode':
    case 'seed-chat':
    case 'remove-chat': {
      return { operation, projectRoot, chatId };
    }
    case 'set-chat-mode': {
      return isPermissionMode(mode) ? { operation, projectRoot, chatId, mode } : undefined;
    }
    default: {
      return undefined;
    }
  }
};

/* The streaming-machines quit hold: what the services host reports and the decision main sends back. */

/** Public identity and display name only; never connection addresses or credentials. */
export type StreamingMachine = { readonly hostId: string; readonly machineId: string; readonly name: string };
/** A force decision belongs to one assessment on one utility lifetime. */
export type MachineQuitDecision = { readonly attemptId: string; readonly forceMachines: boolean };
/** Validate the utility boundary without turning malformed evidence into an empty set. */
export const isStreamingMachines = (value: unknown): value is readonly StreamingMachine[] =>
  Array.isArray(value) &&
  value.every(
    (item: unknown) =>
      typeof item === 'object' &&
      item !== null &&
      'hostId' in item &&
      typeof item.hostId === 'string' &&
      item.hostId.length > 0 &&
      'machineId' in item &&
      typeof item.machineId === 'string' &&
      item.machineId.length > 0 &&
      'name' in item &&
      typeof item.name === 'string',
  );
