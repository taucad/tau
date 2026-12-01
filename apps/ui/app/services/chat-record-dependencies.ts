/**
 * The chat session store's chat-record ports over the library's (project identity blueprint, audit row 24).
 *
 * The store keys its sessions by the project route they were opened under, a string; the chat store addresses a chat
 * by the working copy that holds it and its id. These ports turn the one into the other at this boundary, and a read
 * that names no project reads nothing: no chat is found by its id alone.
 */
import type { ProjectLibraryChatPorts } from '@taucad/project-library/runtime/project-library';
import { routeKeysOf } from '@taucad/project-library/types/project-library.types';
import type { WorkingCopyId } from '@taucad/project-core/project-id';
import type { ChatSessionDeps } from '#services/chat-session-store.js';

/** The ports a chat-record binding reads: the library's, or the project manager's, which has the same. */
type ChatRecordPorts = Pick<
  ProjectLibraryChatPorts,
  | 'getChat'
  | 'patchChat'
  | 'adoptLegacyChatPlacement'
  | 'touchChatRecency'
  | 'consumeChatStartupRequest'
  | 'commitCancelledDraftRestore'
>;

/* The ports every binding needs. Adopting a legacy placement is optional, as the chat store's contract declares it. */
const chatRecordPortNames = [
  'getChat',
  'patchChat',
  'touchChatRecency',
  'consumeChatStartupRequest',
  'commitCancelledDraftRestore',
] as const satisfies ReadonlyArray<keyof ChatRecordPorts>;

/** The store's dependencies that read or write a chat record. */
export type ChatRecordDependencies = Pick<ChatSessionDeps, 'getChat' | 'adoptLegacyChatPlacement' | 'chatRecordsOf'>;

/** The working copy a project route's key names. */
export type RouteWorkingCopy = (route: string) => WorkingCopyId;

/*
 * A session's project key is its route's: the working copy's key. Every key is still its project id's migrated key,
 * which `routeKeysOf` parses; W5 keys the sessions by working copy and this parse goes (W5/W7 obligation).
 */
const routeWorkingCopy: RouteWorkingCopy = (route) => routeKeysOf(route).routeId;

/**
 * Bind the chat session store's chat-record dependencies to the chat ports.
 *
 * @param ports - The library's chat ports, or the project manager's.
 * @param workingCopyOf - The working copy a session's project route names; its migrated key by default.
 * @returns The dependencies, each naming the chat's working copy.
 */
export const chatRecordDependencies = (
  ports: ChatRecordPorts,
  workingCopyOf: RouteWorkingCopy = routeWorkingCopy,
): ChatRecordDependencies => {
  /* Every port is bound now: one a stand-in lacks fails here, named, not as an unhandled rejection of a later call. */
  const missing = chatRecordPortNames.find((name) => typeof ports[name] !== 'function');
  if (missing !== undefined) {
    throw new TypeError(`The chat ports lack ${missing}.`);
  }
  return bind(ports, workingCopyOf);
};

const bind = (ports: ChatRecordPorts, workingCopyOf: RouteWorkingCopy): ChatRecordDependencies => ({
  getChat: async (chatId, projectId) =>
    projectId === undefined ? undefined : ports.getChat(workingCopyOf(projectId), chatId),
  adoptLegacyChatPlacement: async (chatId, projectId, accept) =>
    projectId === undefined || typeof ports.adoptLegacyChatPlacement !== 'function'
      ? undefined
      : ports.adoptLegacyChatPlacement(workingCopyOf(projectId), chatId, accept),
  chatRecordsOf: (projectId) => {
    const workingCopyId = workingCopyOf(projectId);
    return {
      patchChat: async (chatId, key, value) => ports.patchChat(workingCopyId, chatId, key, value),
      touchChatRecency: async (chatId, requestedAt) => ports.touchChatRecency(workingCopyId, chatId, requestedAt),
      consumeChatStartupRequest: async (chatId, requestId) =>
        ports.consumeChatStartupRequest(workingCopyId, chatId, requestId),
      commitCancelledDraftRestore: async (chatId, input) =>
        ports.commitCancelledDraftRestore(workingCopyId, chatId, input),
    };
  },
});
