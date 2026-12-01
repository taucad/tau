/**
 * The working copy a chat surface names (project identity blueprint, audit row 24): a listed row's keys, or a project
 * route's string key. The route's key is still its project id's migrated key; it is parsed only when a chat call is
 * made, and W5 keys the route by working copy, when this parse goes.
 */
import { routeChatWorkingCopy } from '@taucad/project-library/types/project-library.types';
import type { ChatWorkingCopy } from '@taucad/project-library/types/chat-storage.types';

/**
 * The working copy a chat surface names: a listed row's keys, or a project route's string key, which is still its
 * project id's migrated key and is parsed only when a chat call is made (W5 keys the route by working copy).
 *
 * @param copy - The row's keys, or the route's key.
 * @returns The working copy's key and the project it holds.
 */
export const chatWorkingCopyOf = (copy: string | ChatWorkingCopy): ChatWorkingCopy =>
  typeof copy === 'string' ? routeChatWorkingCopy(copy) : copy;

/** The key a working copy's chat queries are listed under, which the library invalidates by the copy's key. */
export const chatQueryKeyOf = (copy: string | ChatWorkingCopy): string =>
  typeof copy === 'string' ? copy : copy.workingCopyId;
