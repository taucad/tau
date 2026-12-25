import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseRevisionStatusFrame } from '#lib/revision-status-frame.js';
import type { RevisionStatusFrame } from '#lib/revision-status-frame.js';

const head = 'a'.repeat(40);

/** One undecided conflict row, its revision id as text. */
const conflict = (revisionId: string, branch: string | undefined): RevisionStatusFrame['conflicts'][number] => ({
  revisionId,
  branch,
  into: 'main',
  foreign: branch === undefined,
  labels: undefined,
  paths: [],
  busy: false,
  ready: false,
});

/** A host's frame, ids as text, the way JSON carries them. */
const frame = (over: Partial<RevisionStatusFrame> = {}): RevisionStatusFrame => ({
  projectId: 'proj_p00000000000000000001',
  checkoutId: 'live',
  checkoutRoot: '/projects/p',
  line: { kind: 'branch', name: 'main' },
  registrySettled: true,
  projectDirty: false,
  dirty: false,
  minting: false,
  headRevisionId: head,
  follow: 'chat',
  attention: 0,
  restore: { busy: false, revisionNumber: undefined },
  remote: {
    kind: 'none',
    url: undefined,
    phase: 'none',
    storage: undefined,
    overQuota: [],
    error: undefined,
    reason: undefined,
    fetchOnly: false,
    provider: undefined,
    repositoryId: undefined,
    quota: undefined,
  },
  branches: [
    {
      name: 'main',
      head,
      checkoutId: 'live',
      checkoutRoot: '/projects/p',
      leaseChatIds: [],
    },
    {
      name: '-wip',
      head,
      checkoutId: '0123456789abcdef',
      checkoutRoot: undefined,
      leaseChatIds: [],
    },
  ],
  branchVerb: { busy: false, operation: undefined, branch: undefined },
  publish: {
    phase: 'idle',
    tags: [],
    publicationId: undefined,
    shareUrl: undefined,
    error: undefined,
  },
  sync: {
    state: 'noRemote',
    pendingCount: 0,
    online: true,
    conflictRef: undefined,
    error: undefined,
    reason: undefined,
  },
  conflicts: [conflict(head, 'conflicts/main/d')],
  ...over,
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('parseRevisionStatusFrame (ID3)', () => {
  it('keeps every id its kind admits, a branch git made but `git branch` would not among them', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const parsed = parseRevisionStatusFrame(frame({ waiting: { kind: 'merge', branch: '-wip' } }));

    expect(parsed).toStrictEqual({
      ...frame(),
      waiting: { kind: 'merge', branch: '-wip' },
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it('refuses a frame whose project is not a project id, as no projection at all', () => {
    expect(() => parseRevisionStatusFrame(frame({ projectId: 'p' }))).toThrow(
      expect.objectContaining({ code: 'INVALID_REVISION_RESPONSE' }),
    );
  });

  it('sets aside each refused id on its own, with a warning, and keeps every other field and row', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const good = frame();
    const parsed = parseRevisionStatusFrame(
      frame({
        checkoutId: '../live',
        waiting: { kind: 'merge', branch: 'a b' },
        branches: [good.branches[0]!, { ...good.branches[1]!, checkoutId: 'not/one' }],
        conflicts: [...good.conflicts, conflict('-nope', undefined)],
      }),
    );

    expect(parsed.checkoutId).toBeUndefined();
    expect(parsed.waiting).toStrictEqual({ kind: 'merge' });
    expect(parsed.headRevisionId).toBe(head);
    expect(parsed.branches.map((branch) => [branch.name, branch.checkoutId])).toStrictEqual([
      ['main', 'live'],
      ['-wip', undefined],
    ]);
    expect(parsed.conflicts.map((conflict) => conflict.revisionId)).toStrictEqual([head]);
    expect(warn).toHaveBeenCalledTimes(4);
  });

  it('reads a line that names no branch as unknown, and sets aside a row that names none, with a warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const good = frame();
    const parsed = parseRevisionStatusFrame(
      frame({
        line: { kind: 'branch', name: 'a b' },
        branches: [good.branches[0]!, { ...good.branches[1]!, name: 'not..one' }],
      }),
    );

    expect(parsed.line).toStrictEqual({ kind: 'unknown' });
    expect(parsed.branches.map((branch) => branch.name)).toStrictEqual(['main']);
    expect(parsed.headRevisionId).toBe(head);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('sets aside a version whose id or revision id is not one, with a warning, and keeps the others', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const version = (
      name: string,
      revisionId: string,
      id = 'a'.repeat(32),
    ): RevisionStatusFrame['publish']['tags'][number] => ({
      id,
      number: 1,
      name,
      revisionId,
      note: undefined,
      actor: { kind: 'user', id: 'usr_me' },
      createdAt: 1,
    });
    const good = frame();
    const parsed = parseRevisionStatusFrame(
      frame({
        publish: {
          ...good.publish,
          tags: [version('v1', head), version('v2', '../nope'), version('v3', head, 'tag-v3')],
          publicationId: 'publication-1',
        },
      }),
    );

    expect(parsed.publish.tags.map((tag) => [tag.name, tag.revisionId])).toStrictEqual([['v1', head]]);
    expect(parsed.publish.publicationId).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(3);
  });

  /* A frame is validated only for the project it names: one with no publish facet reads as an idle one with no versions. */
  it('reads a frame with no publish facet, or one with no versions, as having none', () => {
    const { publish: _publish, ...withoutPublish } = frame();
    const good = frame();
    const { tags: _tags, ...withoutTags } = good.publish;

    expect(parseRevisionStatusFrame(withoutPublish as RevisionStatusFrame).publish).toStrictEqual({
      phase: 'idle',
      tags: [],
      publicationId: undefined,
      shareUrl: undefined,
      error: undefined,
    });
    expect(
      parseRevisionStatusFrame(frame({ publish: withoutTags as RevisionStatusFrame['publish'] })).publish.tags,
    ).toStrictEqual([]);
  });

  it('warns once for a refused value every frame repeats, and again for another', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    parseRevisionStatusFrame(frame({ checkoutId: '../repeated' }));
    parseRevisionStatusFrame(frame({ checkoutId: '../repeated' }));
    expect(warn).toHaveBeenCalledTimes(1);
    expect(parseRevisionStatusFrame(frame({ checkoutId: '../another' })).checkoutId).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(2);
  });
});
