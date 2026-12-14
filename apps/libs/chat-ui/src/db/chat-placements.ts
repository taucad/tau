/**
 * This device's placement for each chat, by working copy (cross-device chat handoff, XD2). The record is filed under the
 * copy's route key (`composerRecordPaths.placements`): its path carries the key, and no field in it names a project, so
 * two copies of one project keep their placements apart. The key is a string here because the chat session store, which
 * reads and writes most placements, still holds its route keys as strings (branded ids ID1c).
 *
 * A chat record keeps intent and never a device-relative host; a device's non-default choice for a chat — `origin` on
 * a daemon-served page, or a `loopback:` daemon — is its entry in the project's placements record
 * (`composerRecordPaths.placements`). Every reader and writer goes through here.
 */

import type { ChatId } from '@taucad/project-core/chat-id';
import type { AgentHostId } from '@taucad/project-core/agent-host-id';

import { composerRecordPaths, createComposerRecordStore } from '#db/composer-record-store.js';
import type { ComposerRecordClient } from '#db/composer-record-store.js';

/**
 * Every chat's placement in one project. An absent, unreadable or failing record reads as none, so each chat takes
 * this device's default placement.
 *
 * @param client - The worker filesystem client.
 * @param routeKey - The working copy's route key.
 * @returns Each chat id → its placement.
 * @public
 */
export const readChatPlacements = async (
  client: ComposerRecordClient,
  routeKey: string,
): Promise<Readonly<Record<string, AgentHostId>>> => {
  try {
    const result = await createComposerRecordStore(client, composerRecordPaths.placements(routeKey)).read();
    return result.status === 'valid' ? (result.record.placements ?? {}) : {};
  } catch {
    return {};
  }
};

/** How long one read of a project's placements serves every chat that asks, in milliseconds. */
const placementReadReuse = 1000;

/*
 * Each working copy's placements as last read, by client and route key, so one pass over a copy's chats reads its
 * record once. Every write here forgets the copy's read, whichever caller wrote: this module is the one write path.
 */
const placementReads = new WeakMap<
  ComposerRecordClient,
  Map<string, Readonly<{ at: number; read: Promise<Readonly<Record<string, AgentHostId>>> }>>
>();

/**
 * {@link readChatPlacements}, shared by every chat a pass asks about for `placementReadReuse`, and read again after
 * any placement write.
 *
 * @param client - The worker filesystem client.
 * @param routeKey - The working copy's route key.
 * @returns Each chat id → its placement.
 * @public
 */
export const readChatPlacementsShared = async (
  client: ComposerRecordClient,
  routeKey: string,
): Promise<Readonly<Record<string, AgentHostId>>> => {
  let reads = placementReads.get(client);
  if (reads === undefined) {
    reads = new Map();
    placementReads.set(client, reads);
  }
  const cached = reads.get(routeKey);
  if (cached !== undefined && Date.now() - cached.at < placementReadReuse) {
    return cached.read;
  }
  const read = readChatPlacements(client, routeKey);
  reads.set(routeKey, { at: Date.now(), read });
  return read;
};

/**
 * Keep, or clear, one chat's placement on this device: one field-scoped read-modify-write of its project's
 * placements record, skipped when the record already says the same or there is no record to clear. Never throws.
 *
 * @param input - The client, the chat, and its placement (`undefined` clears it).
 * @returns `true` once the record holds the placement, `false` when it could not be written.
 * @public
 */
export const writeChatPlacement = async ({
  client,
  routeKey,
  chatId,
  placement,
}: Readonly<{
  client: ComposerRecordClient;
  routeKey: string;
  chatId: ChatId;
  placement: AgentHostId | undefined;
}>): Promise<boolean> => {
  const store = createComposerRecordStore(client, composerRecordPaths.placements(routeKey));
  try {
    const current = await store.read();
    if (current.status === 'valid' && current.record.placements?.[chatId] === placement) {
      return true;
    }
    /* Nothing to clear where no record exists: no empty record is written. */
    if (current.status === 'absent' && placement === undefined) {
      return true;
    }
    await store.patch({ placements: { [chatId]: placement ?? false } });
    return true;
  } catch {
    return false;
  } finally {
    /* Whatever this write did, a read that overlapped it or follows it reads the record again. */
    placementReads.get(client)?.delete(routeKey);
  }
};
