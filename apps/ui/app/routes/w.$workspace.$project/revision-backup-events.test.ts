/**
 * Cloud backup admission WP10 and M5 review MJ1: the backup product events a run of Sync facets is, once per backup
 * cycle, with bounded properties only.
 */
import { describe, expect, it } from 'vitest';
import type { RemoteFacet } from '@taucad/revisions';
import { backupEventOf, initialBackupCycle } from '#routes/w.$workspace.$project/revision-backup-events.js';
import type { BackupEvent, BackupFacet } from '#routes/w.$workspace.$project/revision-backup-events.js';

const facet = (state: BackupFacet['state'], pendingCount = 0, reason?: BackupFacet['reason']): BackupFacet => ({
  state,
  reason,
  pendingCount,
});

/* The events a run of facets sends, from a fresh project view. */
const eventsOf = (facets: readonly BackupFacet[], remote: RemoteFacet['kind'] = 'tau'): BackupEvent[] => {
  let position = initialBackupCycle;
  const events: BackupEvent[] = [];
  for (const next of facets) {
    const found = backupEventOf(position, next, remote);
    position = found.position;
    if (found.event !== undefined) {
      events.push(found.event);
    }
  }
  return events;
};

const started = (remote: RemoteFacet['kind'] = 'tau'): BackupEvent => ({
  event: 'backup_started',
  properties: { remote },
});
const succeeded = (remote: RemoteFacet['kind'] = 'tau'): BackupEvent => ({
  event: 'backup_succeeded',
  properties: { remote },
});

describe('backupEventOf', () => {
  it('should start once when a push begins and succeed when that push is acknowledged', () => {
    expect(eventsOf([facet('backedUp'), facet('pending', 1), facet('pending', 2), facet('backedUp')])).toEqual([
      started(),
      succeeded(),
    ]);
  });

  it('should start a first backup from the open check or the first facet seen', () => {
    expect(eventsOf([facet('checking'), facet('pending', 3), facet('backedUp')], 'git')).toEqual([
      started('git'),
      succeeded('git'),
    ]);
    expect(eventsOf([facet('pending', 1)])).toEqual([started()]);
  });

  it('should send nothing for an open whose pull outlasts its window with nothing to push', () => {
    expect(eventsOf([facet('checking'), facet('pending', 0), facet('backedUp')])).toEqual([]);
    expect(eventsOf([facet('backedUp'), facet('checking'), facet('backedUp')])).toEqual([]);
  });

  it('should not start again on retry ticks, and block once on entering queued with its class', () => {
    expect(
      eventsOf([
        facet('backedUp'),
        facet('pending', 1),
        facet('queued', 1, 'offline'),
        facet('pending', 1),
        facet('queued', 1, 'engineWaiting'),
        facet('pending', 1),
        facet('queued', 1, 'unknown'),
        facet('pending', 1),
        facet('backedUp'),
      ]),
    ).toEqual([started(), { event: 'backup_blocked', properties: { remote: 'tau', code: 'offline' } }, succeeded()]);
  });

  it('should block once per cycle on a failure, carrying its class or unknown', () => {
    expect(
      eventsOf(
        [facet('noRemote'), facet('pending', 1), facet('failed', 1, 'rejected'), facet('failed', 1, 'forbidden')],
        'git',
      ),
    ).toEqual([started('git'), { event: 'backup_blocked', properties: { remote: 'git', code: 'rejected' } }]);
    expect(eventsOf([facet('pending', 1), facet('failed', 1)])).toEqual([
      started(),
      { event: 'backup_blocked', properties: { remote: 'tau', code: 'unknown' } },
    ]);
  });

  it('should treat a push from a host that opens queued or failed as a retry, not a new cycle', () => {
    expect(eventsOf([facet('queued', 1, 'offline'), facet('pending', 1), facet('backedUp')])).toEqual([]);
    expect(eventsOf([facet('failed', 1, 'rejected'), facet('pending', 1), facet('backedUp')])).toEqual([]);
  });

  it('should start a new cycle after one ends, and end a cycle whose remote goes away', () => {
    expect(
      eventsOf([facet('backedUp'), facet('pending', 1), facet('backedUp'), facet('pending', 1), facet('backedUp')]),
    ).toEqual([started(), succeeded(), started(), succeeded()]);
    expect(eventsOf([facet('backedUp'), facet('pending', 1), facet('noRemote'), facet('backedUp')])).toEqual([
      started(),
    ]);
  });
});
