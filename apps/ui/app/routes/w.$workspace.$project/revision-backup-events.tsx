import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import type { RemoteFacet, SyncFacet, SyncFailureReason } from '@taucad/revisions';
import { useAnalytics } from '#hooks/use-analytics.js';
import { useRevisionStatus } from '#hooks/use-revision-status.js';

/** One backup product event (operator ruling A4): a funnel step, never an alert. @public */
export type BackupEvent =
  | Readonly<{ event: 'backup_started'; properties: Readonly<{ remote: RemoteFacet['kind'] }> }>
  | Readonly<{ event: 'backup_succeeded'; properties: Readonly<{ remote: RemoteFacet['kind'] }> }>
  | Readonly<{
      event: 'backup_blocked';
      properties: Readonly<{ remote: RemoteFacet['kind']; code: SyncFailureReason | 'unknown' }>;
    }>;

/** The part of the Sync facet the backup events read. @public */
export type BackupFacet = Pick<SyncFacet, 'state' | 'reason' | 'pendingCount'>;

/**
 * Where the backup funnel stands for one project view: the last facet seen, and the backup cycle it is in.
 *
 * A cycle is `open` from its `backup_started` until its `backup_succeeded`, and `blocked` once it has sent its one
 * `backup_blocked`. @public
 */
export type BackupCycle = Readonly<{ last: BackupFacet | undefined; cycle: 'none' | 'open' | 'blocked' }>;

/** No facet seen yet, and no backup running. @public */
export const initialBackupCycle: BackupCycle = { last: undefined, cycle: 'none' };

/* The states a retry tick starts from: a push from either is the same cycle trying again (M5 review MJ1). */
const retryingStates: ReadonlySet<SyncFacet['state']> = new Set(['queued', 'failed']);
/* The states a cycle cannot outlive: the remote went away or sync was turned off, so nothing is backing up. */
const cycleEndingStates: ReadonlySet<SyncFacet['state']> = new Set(['noRemote', 'manual']);

/**
 * The backup event one move of the Sync facet is, if any, and the funnel's next position (cloud backup admission WP10,
 * M5 review MJ1).
 *
 * - `backup_started` once per backup cycle: when the facet enters `pending` with refs to push (`pendingCount > 0`)
 *   while no cycle is running, from anything but `queued` or `failed`. A `queued → pending` retry tick (including every
 *   tick while git cannot start) and an open whose pull outlasts its window with nothing to push send nothing.
 * - `backup_succeeded` when a running cycle's push is acknowledged (`backedUp`); the cycle ends.
 * - `backup_blocked` at most once per cycle, on entering `queued` (a class this host retries on its own, such as
 *   offline or engine waiting) or `failed`, carrying the class (`SyncFailureReason`) as `code`.
 *
 * Properties are the remote's kind and that class: never a name, address, handle, path or title. The approved fourth
 * event, `backup_identity_adopted`, belongs to the deferred identity claims (WP4) and is not sent.
 *
 * @param position - The funnel's position before the move.
 * @param next - The facet after it.
 * @param remote - The remote's kind.
 * @returns The event, if the move is one, and the funnel's next position.
 * @public
 */
export const backupEventOf = (
  position: BackupCycle,
  next: BackupFacet,
  remote: RemoteFacet['kind'],
): Readonly<{ event: BackupEvent | undefined; position: BackupCycle }> => {
  const { last, cycle } = position;
  const moved = (
    event: BackupEvent | undefined,
    nextCycle: BackupCycle['cycle'],
  ): Readonly<{ event: BackupEvent | undefined; position: BackupCycle }> => ({
    event,
    position: { last: next, cycle: nextCycle },
  });
  if (cycleEndingStates.has(next.state)) {
    return moved(undefined, 'none');
  }
  if (cycle === 'none') {
    const begins =
      next.state === 'pending' && next.pendingCount > 0 && (last === undefined || !retryingStates.has(last.state));
    return begins ? moved({ event: 'backup_started', properties: { remote } }, 'open') : moved(undefined, 'none');
  }
  if (next.state === 'backedUp') {
    return moved({ event: 'backup_succeeded', properties: { remote } }, 'none');
  }
  if (cycle === 'open' && retryingStates.has(next.state)) {
    return moved({ event: 'backup_blocked', properties: { remote, code: next.reason ?? 'unknown' } }, 'blocked');
  }
  return moved(undefined, cycle);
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
  const position = useRef<BackupCycle>(initialBackupCycle);
  const state = status?.sync.state;
  const reason = status?.sync.reason;
  const pendingCount = status?.sync.pendingCount;
  const remote = status?.remote.kind;
  useEffect(() => {
    if (state === undefined || pendingCount === undefined || remote === undefined) {
      return;
    }
    const found = backupEventOf(position.current, { state, reason, pendingCount }, remote);
    position.current = found.position;
    if (found.event !== undefined) {
      analytics.capture(found.event.event, found.event.properties);
    }
  }, [analytics, state, reason, pendingCount, remote]);
  return null;
}
