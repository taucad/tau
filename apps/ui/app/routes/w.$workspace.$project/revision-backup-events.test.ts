/**
 * Cloud backup admission WP10: the backup product events one move of the Sync facet is, with bounded properties only.
 */
import { describe, expect, it } from 'vitest';
import { backupEventOf } from '#routes/w.$workspace.$project/revision-backup-events.js';

describe('backupEventOf', () => {
  it('should start when a push begins and succeed when that push is acknowledged', () => {
    expect(
      backupEventOf({ state: 'queued', reason: undefined }, { state: 'pending', reason: undefined }, 'tau'),
    ).toEqual({ event: 'backup_started', properties: { remote: 'tau' } });
    expect(
      backupEventOf({ state: 'pending', reason: undefined }, { state: 'backedUp', reason: undefined }, 'tau'),
    ).toEqual({ event: 'backup_succeeded', properties: { remote: 'tau' } });
  });

  it('should block with the failure class as its code, once per class', () => {
    const failed = { state: 'failed', reason: 'rejected' } as const;
    expect(backupEventOf({ state: 'pending', reason: undefined }, failed, 'git')).toEqual({
      event: 'backup_blocked',
      properties: { remote: 'git', code: 'rejected' },
    });
    expect(backupEventOf(failed, failed, 'git')).toBeUndefined();
    expect(backupEventOf(failed, { state: 'failed', reason: 'engineWaiting' }, 'git')).toEqual({
      event: 'backup_blocked',
      properties: { remote: 'git', code: 'engineWaiting' },
    });
    expect(backupEventOf(undefined, { state: 'failed', reason: undefined }, 'tau')).toEqual({
      event: 'backup_blocked',
      properties: { remote: 'tau', code: 'unknown' },
    });
  });

  it('should send nothing for a facet that settles without a push, or opens already backed up', () => {
    expect(backupEventOf(undefined, { state: 'backedUp', reason: undefined }, 'tau')).toBeUndefined();
    expect(
      backupEventOf({ state: 'checking', reason: undefined }, { state: 'backedUp', reason: undefined }, 'tau'),
    ).toBeUndefined();
    expect(
      backupEventOf({ state: 'pending', reason: undefined }, { state: 'pending', reason: undefined }, 'tau'),
    ).toBeUndefined();
  });
});
