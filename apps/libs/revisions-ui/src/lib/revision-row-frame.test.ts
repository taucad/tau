import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseRevisionRows } from '#lib/revision-row-frame.js';
import type { RevisionRowFrame } from '#lib/revision-row-frame.js';

const head = 'a'.repeat(40);
const parent = 'b'.repeat(40);
const other = 'c'.repeat(40);
const tree = 'd'.repeat(40);

/** A host's history row, ids as text, the way JSON carries them. */
const row = (over: Partial<RevisionRowFrame> = {}): RevisionRowFrame => ({
  revisionNumber: 2,
  revisionId: head,
  changeId: 'change-1',
  treeId: tree,
  who: { kind: 'unrecorded', authorName: 'Ada' },
  source: 'agent',
  createdAt: 1,
  summary: 'Widen the bracket',
  conflicted: false,
  turnId: 'msg_turn',
  tags: [],
  restoredFrom: other,
  parent,
  otherParents: [other],
  ...over,
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('parseRevisionRows (ID3)', () => {
  it('keeps every row and id its kind admits', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    expect(parseRevisionRows([row()])).toStrictEqual([row()]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('sets aside each refused field on its own, with a warning, and keeps the rest of the row', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { treeId: _tree, restoredFrom: _source, parent: _parent, ...kept } = row();

    const parsed = parseRevisionRows([
      row({ treeId: 'not a tree', turnId: '', restoredFrom: '../nope', parent: '-head', otherParents: [other, 'x/y'] }),
    ]);

    expect(parsed).toStrictEqual([{ ...kept, turnId: undefined, otherParents: [other] }]);
    expect(warn).toHaveBeenCalledTimes(5);
  });

  it('sets aside only a row whose own revision id is refused, or that is not a row, and keeps the others', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const rows: unknown[] = [row({ revisionId: '../nope' }), null, 7, row({ revisionId: parent })];

    const parsed = parseRevisionRows(rows as RevisionRowFrame[]);

    expect(parsed.map((entry) => entry.revisionId)).toStrictEqual([parent]);
    expect(warn).toHaveBeenCalledOnce();
  });

  it('reads other parents that are no list as none, warning once for the value, and keeps the row', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { otherParents: _others, ...kept } = row();
    const rows: unknown[] = [{ ...row(), otherParents: other }];

    expect(parseRevisionRows(rows as RevisionRowFrame[])).toStrictEqual([kept]);
    expect(parseRevisionRows(rows as RevisionRowFrame[])).toStrictEqual([kept]);
    expect(warn).toHaveBeenCalledOnce();
  });

  it('keeps the fields a graph row adds', () => {
    expect(parseRevisionRows([{ ...row(), line: 'main', branch: 'main' }])[0]).toMatchObject({
      line: 'main',
      branch: 'main',
      revisionId: head,
    });
  });
});
