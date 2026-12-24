/**
 * Tau Cloud's push records, joined to the graph the page holds (blueprint A3,
 * client half): the read is incremental and cached per account and project,
 * and a non-member's `404` resolves nothing. The parse and the join are
 * `./revision-push-records`' own suite.
 */

import { waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { generateProjectId, generateWorkingCopyId } from '@taucad/project-core/project-id';
import { revisionId } from '@taucad/revisions/algorithms';
import { createRevisionPushStore } from '#lib/revision-pushes.js';
import { testUserId } from '@taucad/types/testing/user-id.fixture';
import { revisionIdSchema } from '@taucad/project-core/revision-id';

/* The store's key (`prj_1`) is the project's route key; the read names the cloud project the route's copy holds (D8). */
const cloudProjectId = generateProjectId();

/* The app's API origin, with the trailing `/` the store drops. */
const { getPushRecords, holdRevisionGraph, refreshPushRecords, resetPushRecords } = createRevisionPushStore({
  apiBaseUrl: () => 'https://api.test.local/',
});

/*
 * The fixture graph, oldest at the bottom:
 *
 *   m5        merge of f2 into main
 *   | \
 *   m4  f2    feature
 *   |   f1
 *   m3 /
 *   m2
 *   m1
 *
 * c1 is a chat's commit on top of m3; no branch holds it.
 */
const parents = new Map<string, readonly string[]>([
  ['m1', []],
  ['m2', ['m1']],
  ['m3', ['m2']],
  ['f1', ['m3']],
  ['f2', ['f1']],
  ['m4', ['m3']],
  ['m5', ['m4', 'f2']],
  ['c1', ['m3']],
]);

describe('the push store', () => {
  const fetchMock = vi.fn<typeof fetch>();
  const answer = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const members = [{ accountId: testUserId('user-a'), name: 'Ada', role: 'owner' }];
  const urls = (): string[] =>
    fetchMock.mock.calls.map(([url]) => (typeof url === 'string' ? url : url instanceof URL ? url.href : url.url));

  beforeEach(() => {
    resetPushRecords();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps a storage restore's push and its directory name, and gives its commits to no later push", async () => {
    fetchMock.mockResolvedValueOnce(
      answer({
        format: 1,
        pushes: [
          {
            generation: 2,
            pusher: { kind: 'account', accountId: 'restore:Jane Doe' },
            viaDevice: false,
            tips: [{ ref: 'refs/heads/main', tip: 'm3' }],
          },
          {
            generation: 3,
            pusher: { kind: 'account', accountId: testUserId('user-a') },
            viaDevice: false,
            tips: [{ ref: 'refs/heads/main', tip: 'm5' }],
          },
        ],
        members: [...members, { accountId: 'restore:Jane Doe', name: 'Jane Doe' }],
      }),
    );
    holdRevisionGraph(
      'prj_1',
      [...parents].map(([id, of]) => ({ revisionId: revisionId(id), parents: of.map((parent) => revisionId(parent)) })),
    );
    refreshPushRecords({ routeKey: 'prj_1', cloudProjectId, accountId: testUserId('user-a'), token: undefined });
    await waitFor(() => {
      expect(getPushRecords('prj_1', testUserId('user-a'))).toBeDefined();
    });
    const records = getPushRecords('prj_1', testUserId('user-a'));

    expect(records?.pushOf(revisionIdSchema.parse('m2'))?.pusher).toEqual({
      kind: 'recorded',
      label: 'restore:Jane Doe',
    });
    expect(records?.pushOf(revisionIdSchema.parse('m4'))?.generation).toBe(3);
    expect(records?.nameOf('restore:Jane Doe')).toBe('Jane Doe');
    expect(records?.memberCount).toBe(1);
  });

  it('reads from the start, then only what follows the generation it holds', async () => {
    fetchMock.mockResolvedValueOnce(
      answer({
        format: 1,
        pushes: [
          {
            generation: 4,
            pusher: { kind: 'account', accountId: testUserId('user-a') },
            viaDevice: false,
            tips: [{ ref: 'refs/heads/main', tip: 'm2' }],
          },
        ],
        members,
      }),
    );
    holdRevisionGraph(
      'prj_1',
      [...parents].map(([id, of]) => ({ revisionId: revisionId(id), parents: of.map((parent) => revisionId(parent)) })),
    );
    refreshPushRecords({ routeKey: 'prj_1', cloudProjectId, accountId: testUserId('user-a'), token: undefined });
    await waitFor(() => {
      expect(getPushRecords('prj_1', testUserId('user-a'))).toBeDefined();
    });
    expect(getPushRecords('prj_1', testUserId('user-a'))?.pushOf(revisionIdSchema.parse('m1'))?.generation).toBe(4);
    expect(getPushRecords('prj_1', testUserId('user-a'))?.pushOf(revisionIdSchema.parse('m3'))).toBeUndefined();
    expect(getPushRecords('prj_1', testUserId('user-a'))?.memberCount).toBe(1);

    /* A second open asks for nothing; a settled backup reads what follows generation 4. */
    refreshPushRecords({ routeKey: 'prj_1', cloudProjectId, accountId: testUserId('user-a'), token: undefined });
    fetchMock.mockResolvedValueOnce(
      answer({
        format: 1,
        pushes: [
          {
            generation: 5,
            pusher: { kind: 'account', accountId: testUserId('user-a') },
            viaDevice: false,
            tips: [{ ref: 'refs/heads/main', tip: 'm5' }],
          },
        ],
        members,
      }),
    );
    refreshPushRecords({ routeKey: 'prj_1', cloudProjectId, accountId: testUserId('user-a'), token: 'backedUp:m5' });
    refreshPushRecords({ routeKey: 'prj_1', cloudProjectId, accountId: testUserId('user-a'), token: 'backedUp:m5' });
    await waitFor(() => {
      expect(getPushRecords('prj_1', testUserId('user-a'))?.pushOf(revisionIdSchema.parse('m5'))?.generation).toBe(5);
    });
    expect(urls()).toEqual([
      `https://api.test.local/v1/projects/${cloudProjectId}/git/pushes?after=0`,
      `https://api.test.local/v1/projects/${cloudProjectId}/git/pushes?after=4`,
    ]);
  });

  it('follows next until the last page', async () => {
    const page = (generation: number, next?: number): Response =>
      answer({
        format: 1,
        pushes: [
          { generation, pusher: { kind: 'account', accountId: testUserId('user-a') }, viaDevice: false, tips: [] },
        ],
        members,
        ...(next === undefined ? {} : { next }),
      });
    fetchMock.mockResolvedValueOnce(page(1, 1)).mockResolvedValueOnce(page(2));
    refreshPushRecords({ routeKey: 'prj_1', cloudProjectId, accountId: testUserId('user-a'), token: undefined });
    await waitFor(() => {
      expect(getPushRecords('prj_1', testUserId('user-a'))).toBeDefined();
    });
    expect(urls()).toEqual([
      `https://api.test.local/v1/projects/${cloudProjectId}/git/pushes?after=0`,
      `https://api.test.local/v1/projects/${cloudProjectId}/git/pushes?after=1`,
    ]);
  });

  it('resolves nothing for an account that is not a member, and asks no more', async () => {
    fetchMock.mockResolvedValue(answer({ statusCode: 404 }, 404));
    refreshPushRecords({ routeKey: 'prj_1', cloudProjectId, accountId: testUserId('user-z'), token: undefined });
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
    await Promise.resolve();
    refreshPushRecords({ routeKey: 'prj_1', cloudProjectId, accountId: testUserId('user-z'), token: 'backedUp:m5' });
    expect(getPushRecords('prj_1', testUserId('user-z'))).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('keeps each account its own answer for the same project', async () => {
    fetchMock.mockResolvedValueOnce(answer({ format: 1, pushes: [], members }));
    refreshPushRecords({ routeKey: 'prj_1', cloudProjectId, accountId: testUserId('user-a'), token: undefined });
    await waitFor(() => {
      expect(getPushRecords('prj_1', testUserId('user-a'))).toBeDefined();
    });
    expect(getPushRecords('prj_1', testUserId('user-b'))).toBeUndefined();
    expect(getPushRecords(undefined, testUserId('user-a'))).toBeUndefined();
  });

  /* Route-key cloud identity S1, D8: a working copy's minted route key keys the store, and the read names its project. */
  it('reads a working copy under its cloud project and keeps its records under its route key', async () => {
    const copy = { routeKey: generateWorkingCopyId(), projectId: generateProjectId() };
    fetchMock.mockResolvedValueOnce(answer({ format: 1, pushes: [], members }));
    refreshPushRecords({
      routeKey: copy.routeKey,
      cloudProjectId: copy.projectId,
      accountId: testUserId('user-a'),
      token: undefined,
    });
    await waitFor(() => {
      expect(getPushRecords(copy.routeKey, testUserId('user-a'))).toBeDefined();
    });

    expect(urls()).toEqual([`https://api.test.local/v1/projects/${copy.projectId}/git/pushes?after=0`]);
    expect(urls().join(' ')).not.toContain(copy.routeKey);
    expect(getPushRecords(copy.projectId, testUserId('user-a'))).toBeUndefined();
  });
});
