import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import type { RemoteFacet, SyncFacet } from '@taucad/revisions';
import { useAnalytics } from '#hooks/use-analytics.js';
import { useRevisionStatus } from '#hooks/use-revision-status.js';

/** One backup product event (operator ruling A4): a funnel step, never an alert. @public */
export type BackupEvent =
  | Readonly<{ event: 'backup_started'; properties: Readonly<{ remote: RemoteFacet['kind'] }> }>
  | Readonly<{ event: 'backup_succeeded'; properties: Readonly<{ remote: RemoteFacet['kind'] }> }>
  | Readonly<{ event: 'backup_blocked'; properties: Readonly<{ remote: RemoteFacet['kind']; code: string }> }>;

/**
 * The backup event one move of the Sync facet is, if any (cloud backup admission WP10).
 *
 * `backup_started` when a push begins, `backup_succeeded` when one that was running is acknowledged, and
 * `backup_blocked` when the backup fails or its failure class changes, carrying the class (`SyncFailureReason`) as
 * `code`. Properties are the remote's kind and that class: never a name, address, handle, path or title. The approved
 * fourth event, `backup_identity_adopted`, belongs to the deferred identity claims (WP4) and is not sent.
 *
 * @param previous - The facet before the move, or `undefined` on the first one seen.
 * @param next - The facet after it.
 * @param remote - The remote's kind.
 * @returns The event, or `undefined` for a move that is none.
 * @public
 */
export const backupEventOf = (
  previous: Pick<SyncFacet, 'state' | 'reason'> | undefined,
  next: Pick<SyncFacet, 'state' | 'reason'>,
  remote: RemoteFacet['kind'],
): BackupEvent | undefined => {
  if (next.state === 'pending' && previous?.state !== 'pending') {
    return { event: 'backup_started', properties: { remote } };
  }
  if (next.state === 'backedUp' && previous?.state === 'pending') {
    return { event: 'backup_succeeded', properties: { remote } };
  }
  if (next.state === 'failed' && (previous?.state !== 'failed' || previous.reason !== next.reason)) {
    return { event: 'backup_blocked', properties: { remote, code: next.reason ?? 'unknown' } };
  }
  return undefined;
};

/**
 * Sends the backup product events for the open project, through the host's analytics, which capture only under
 * product telemetry consent. Mounted once per project view.
 *
 * @returns Nothing: it renders no surface.
 */
export function RevisionBackupEvents(): ReactNode {
  const analytics = useAnalytics();
  const status = useRevisionStatus();
  const previous = useRef<Pick<SyncFacet, 'state' | 'reason'> | undefined>(undefined);
  const state = status?.sync.state;
  const reason = status?.sync.reason;
  const remote = status?.remote.kind;
  useEffect(() => {
    if (state === undefined || remote === undefined) {
      return;
    }
    const next = { state, reason };
    const found = backupEventOf(previous.current, next, remote);
    previous.current = next;
    if (found !== undefined) {
      analytics.capture(found.event, found.properties);
    }
  }, [analytics, state, reason, remote]);
  return null;
}
