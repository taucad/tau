/**
 * What a working copy's revision status says about it for its row (project identity blueprint OQ5, OQ7): whether its
 * own git config names a cloud repository, and whether it holds changes the cloud has not taken. The row keeps both
 * current, written only when they change, so the last value is what the copy held when its session ended.
 */
import { describe, expect, it, vi } from 'vitest';
import type { RevisionStatusProjection, SyncFacet } from '@taucad/revisions';
import { workingCopyIdSchema } from '@taucad/project-core/project-id';
import { createWorkingCopyFactsRecorder, workingCopyFactsOf } from '#lib/working-copy-facts.js';
import { revisionId } from '@taucad/revisions/algorithms';

/* A copy with no remote whose work is all recorded; each case changes the facets it is about. */
const base = {
  projectId: 'p',
  projectDirty: false,
  remote: {
    kind: 'none',
    url: undefined,
    phase: 'none',
    storage: undefined,
    overQuota: [],
    quota: undefined,
    error: undefined,
    reason: undefined,
    fetchOnly: false,
    provider: undefined,
    repositoryId: undefined,
  },
  sync: {
    state: 'noRemote',
    pendingCount: 0,
    online: true,
    conflictRef: undefined,
    error: undefined,
    reason: undefined,
  },
} as unknown as RevisionStatusProjection;
const status = (
  remote: Partial<RevisionStatusProjection['remote']>,
  sync: Partial<SyncFacet> = {},
  rest: Partial<RevisionStatusProjection> = {},
): RevisionStatusProjection => ({
  ...base,
  ...rest,
  remote: { ...base.remote, ...remote },
  sync: { ...base.sync, ...sync },
});
const tau = { kind: 'tau', phase: 'connected', url: 'https://api.test/v1/git/proj_x.git' } as const;
const key = workingCopyIdSchema.parse(`wc_${'k'.repeat(21)}`);

describe('workingCopyFactsOf', () => {
  it('should know nothing from a host frame that carries no remote or sync facet', () => {
    expect(workingCopyFactsOf({ projectId: 'p' } as unknown as RevisionStatusProjection)).toEqual({});
  });

  it('should know nothing while the remotes are still read, or a connection is changing', () => {
    expect(workingCopyFactsOf(status({ reading: true }))).toEqual({});
    for (const phase of ['connecting', 'disconnecting', 'failed'] as const) {
      expect(workingCopyFactsOf(status({ ...tau, phase }))).toEqual({});
    }
  });

  it('should read an empty copy with no cloud remote as nothing untaken once its checkouts are read', () => {
    expect(workingCopyFactsOf(status({}, {}, { registrySettled: true }))).toEqual({
      cloudRemote: false,
      unsyncedAtClose: false,
    });
    /* Before the checkouts are read, no version is not yet "no version". */
    expect(workingCopyFactsOf(status({}))).toEqual({ cloudRemote: false });
  });

  /* A copy with no cloud remote has given the cloud nothing: whatever work it holds, the away prompt warns about. That
   * includes a held byte copy, whose remote was removed at its first open. */
  it('should say a copy with no cloud remote holds untaken changes when it is dirty or has any version', () => {
    expect(workingCopyFactsOf(status({}, {}, { registrySettled: true, projectDirty: true }))).toEqual({
      cloudRemote: false,
      unsyncedAtClose: true,
    });
    expect(workingCopyFactsOf(status({}, {}, { registrySettled: true, headRevisionId: revisionId('r1') }))).toEqual({
      cloudRemote: false,
      unsyncedAtClose: true,
    });
    expect(
      workingCopyFactsOf(status({ kind: 'git', phase: 'connected' }, { state: 'queued', pendingCount: 2 })),
    ).toEqual({ cloudRemote: false, unsyncedAtClose: true });
  });

  it('should say a copy with a cloud remote holds changes the cloud has not taken until they are taken', () => {
    expect(workingCopyFactsOf(status(tau, { state: 'pending', pendingCount: 1 }))).toEqual({
      cloudRemote: true,
      unsyncedAtClose: true,
    });
    expect(workingCopyFactsOf(status(tau, { state: 'queued', pendingCount: 3 })).unsyncedAtClose).toBe(true);
    expect(workingCopyFactsOf(status(tau, { state: 'conflicted' })).unsyncedAtClose).toBe(true);
    expect(workingCopyFactsOf(status(tau, { state: 'backedUp' }, { projectDirty: true })).unsyncedAtClose).toBe(true);
    expect(workingCopyFactsOf(status(tau, { state: 'backedUp', pendingCount: 0 }))).toEqual({
      cloudRemote: true,
      unsyncedAtClose: false,
    });
  });

  it('should read a refused credential with nothing waiting as taken, and a deleted repository as not (D68)', () => {
    expect(
      workingCopyFactsOf(status(tau, { state: 'failed', pendingCount: 0, reason: 'unauthorized' })).unsyncedAtClose,
    ).toBe(false);
    expect(
      workingCopyFactsOf(status(tau, { state: 'failed', pendingCount: 0, reason: 'notFound' })).unsyncedAtClose,
    ).toBe(true);
  });

  it('should know the cloud remote but not what the cloud took while the open still checks', () => {
    expect(workingCopyFactsOf(status(tau, { state: 'checking', pendingCount: 0 }))).toEqual({ cloudRemote: true });
  });
});

describe('createWorkingCopyFactsRecorder', () => {
  it('should write a copy’s facts once while a write of the same facts is in flight, then what changed', async () => {
    const write = vi.fn(async () => undefined);
    const record = createWorkingCopyFactsRecorder(write);

    record(key, status(tau, { state: 'pending', pendingCount: 1 }));
    record(key, status(tau, { state: 'pending', pendingCount: 2 }));
    record(key, status(tau, { state: 'backedUp' }));
    await vi.waitFor(() => {
      expect(write).toHaveBeenCalledTimes(2);
    });

    expect(write.mock.calls).toEqual([
      [[{ workingCopyId: key, cloudRemote: true, unsyncedAtClose: true }]],
      [[{ workingCopyId: key, cloudRemote: true, unsyncedAtClose: false }]],
    ]);
  });

  it('should write nothing for a status that says nothing', () => {
    const write = vi.fn(async () => undefined);
    const record = createWorkingCopyFactsRecorder(write);

    record(key, status({ reading: true }));

    expect(write).not.toHaveBeenCalled();
  });

  /* Two tabs write the same copy's row; the store keeps the last write. A tab's later frame that differs from what the
   * store holds is written, though it equals what that tab wrote before. */
  it('should write a frame that differs from the store although this tab wrote it before', async () => {
    const stored = new Map<string, { cloudRemote?: boolean; unsyncedAtClose?: boolean }>();
    /* `setWorkingCopyFacts`: each fact compared with the stored row, and only what differs put. */
    const store = async (
      facts: ReadonlyArray<{ workingCopyId: string; cloudRemote?: boolean; unsyncedAtClose?: boolean }>,
    ) => {
      for (const { workingCopyId, ...fact } of facts) {
        const row = stored.get(workingCopyId) ?? {};
        stored.set(workingCopyId, {
          ...row,
          ...(fact.cloudRemote === undefined ? {} : { cloudRemote: fact.cloudRemote }),
          ...(fact.unsyncedAtClose === undefined ? {} : { unsyncedAtClose: fact.unsyncedAtClose }),
        });
      }
    };
    const tabA = createWorkingCopyFactsRecorder(store);
    const tabB = createWorkingCopyFactsRecorder(store);

    tabA(key, status(tau, { state: 'pending', pendingCount: 1 }));
    await vi.waitFor(() => {
      expect(stored.get(key)?.unsyncedAtClose).toBe(true);
    });
    tabB(key, status(tau, { state: 'backedUp' }));
    await vi.waitFor(() => {
      expect(stored.get(key)?.unsyncedAtClose).toBe(false);
    });
    tabA(key, status(tau, { state: 'pending', pendingCount: 2 }));

    await vi.waitFor(() => {
      expect(stored.get(key)?.unsyncedAtClose).toBe(true);
    });
  });

  it('should drop the same frame recorded twice', async () => {
    const write = vi.fn(async () => undefined);
    const record = createWorkingCopyFactsRecorder(write);
    const frame = status(tau, { state: 'backedUp' });

    record(key, frame);
    await vi.waitFor(() => {
      expect(write).toHaveBeenCalledOnce();
    });
    record(key, frame);
    await Promise.resolve();

    expect(write).toHaveBeenCalledOnce();
  });

  it('should write the facts again after a write that failed', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const write = vi.fn(async () => undefined).mockRejectedValueOnce(new Error('quota'));
    const record = createWorkingCopyFactsRecorder(write);

    record(key, status(tau, { state: 'backedUp' }));
    await vi.waitFor(() => {
      expect(write).toHaveBeenCalledOnce();
    });
    await Promise.resolve();
    record(key, status(tau, { state: 'backedUp' }));

    await vi.waitFor(() => {
      expect(write).toHaveBeenCalledTimes(2);
    });
  });
});
