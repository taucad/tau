/**
 * Independent review of E1b-3's pure part (red tests, adopted with the fixes; rulings 25 and 26). Each case names what the review found: a tree id
 * from rows that a capture would not reach, or an answered row that holds when the checkout may have changed.
 */
import type { AnsweredRow, TrustAnswer, TrustedEntry } from '@taucad/filesystem';
import { checkoutIdSchema, treeIdSchema } from '@taucad/project-core/checkout-id';
import { revisionId } from '@taucad/project-core/revision-id';
import { assertRootedPath } from '@taucad/utils/path';
import { describe, expect, it } from 'vitest';

import { answeredEntriesDigest, answeredHolds, treeIdFromEntries } from '#compare-rows.js';
import type { AnsweredNow } from '#compare-rows.js';
import { blobOid } from '#tree-id-memo.js';

const textEncoder = new TextEncoder();

const entry = (path: string, content: string, version = 1): TrustedEntry => {
  const bytes = textEncoder.encode(content);
  return { path, size: bytes.byteLength, mtimeMs: 0, version, ids: { blobOid: blobOid(bytes, 'sha1') } };
};

const answerOf = (trusted: readonly TrustedEntry[], extra: Partial<TrustAnswer> = {}): TrustAnswer => ({
  epoch: 1,
  version: 1,
  trusted,
  untrusted: [],
  ...extra,
});

describe('review: treeIdFromEntries never answers a tree a capture cannot reach', () => {
  it('should not answer when the rows hold a file and a directory of one name', () => {
    /* No disk holds `a` as both; a capture never yields it. A tree id here is of an object git would reject. */
    const answer = treeIdFromEntries(
      { answer: answerOf([entry('a', 'x\n'), entry('a/b', 'y\n')]) },
      { format: 'sha1' },
    );

    expect(answer).toEqual({ mustMeasure: ['a', 'a/b'], mustRead: [] });
  });

  it.each(['notes:1.md', 'tab\there.md'])(
    'should measure %j, a path the capture\u2019s tree (assertRootedPath) refuses, never answer for it',
    (name) => {
      expect(() => assertRootedPath(name)).toThrow();
      expect(treeIdFromEntries({ answer: answerOf([entry(name, 'x\n')]) }, { format: 'sha1' })).toEqual({
        mustMeasure: [name],
        mustRead: [],
      });
    },
  );
});

describe('review: stock git over names that need quoting, Unicode and both normal forms', () => {
  it('should equal `git mktree` (git 2.x) over NFC and NFD spellings, a space, a quote and a non-ASCII directory', () => {
    const oid = '587be6b4c3f93f93c489c0111bba5596147a26cb';
    const rows: TrustedEntry[] = ['\u00E9.txt', 'e\u0301.txt', 'z y.txt', 'a"b', '\u20AC', 'd\u00E9/\u00E9', 'd'].map(
      (path) => ({ path, size: 2, mtimeMs: 0, version: 1, ids: { blobOid: oid } }),
    );

    expect(
      treeIdFromEntries(
        { answer: answerOf(rows) },
        { format: 'sha1', inheritedMode: (path) => (path === '\u20AC' ? '100755' : undefined) },
      ),
    ).toEqual({ treeId: '10aab0b7e129a00e6b08d13b8341d8b2920a056a' });
  });
});

describe('review: answeredHolds', () => {
  const checkoutId = checkoutIdSchema.parse('live');
  const head = revisionId('a'.repeat(40));
  const answeredOver = (trusted: readonly TrustedEntry[]): AnsweredRow => ({
    ...row,
    entries: answeredEntriesDigest({ trusted, untrusted: [] }),
  });
  const row: AnsweredRow = {
    checkoutId,
    treeId: treeIdSchema.parse('b'.repeat(40)),
    epoch: 3,
    version: 7,
    head,
    rules: 'rules-1',
    ignores: 'ignores-1',
    entries: '',
  };
  const now = (trusted: readonly TrustedEntry[], extra: Partial<AnsweredNow> = {}): AnsweredNow => ({
    checkoutId,
    head,
    rules: 'rules-1',
    ignores: 'ignores-1',
    answer: { epoch: 3, version: 7, trusted, untrusted: [] },
    ...extra,
  });

  it('should not hold once a measure recorded other content at the answered version (ruling 19)', () => {
    /*
     * The row was answered over `a.ts` = "old" at root version 7. A dead realm (or any stat mismatch) then left
     * "new" on disk without raising the version; the next comparison measured it, `recordMeasured` stamped the row
     * at the current version 7 with the new ids, and the tab closed before `keepAnswered`. Every path is trusted at
     * version <= 7 and the root is at 7: the row's old tree id must not answer.
     */
    const before = entry('a.ts', 'old\n', 7);
    const after = entry('a.ts', 'new\n', 7);
    expect(before.ids.blobOid).not.toBe(after.ids.blobOid);

    expect(answeredHolds(answeredOver([before]), now([before]))).toBe(true);
    expect(answeredHolds(answeredOver([before]), now([after]))).toBe(false);
  });

  it('should not hold where there is no ignore context to compare', () => {
    /*
     * A port with ignores but no context (an `info/exclude` or `core.ignoreCase` change names no file) cannot vouch,
     * as `recordedComparison` refuses today: `AnsweredNow.ignores` is `undefined` then, and never holds (ruling 26).
     */
    const trusted = [entry('a.ts', 'x\n', 5)];
    expect(answeredHolds(answeredOver(trusted), now(trusted))).toBe(true);
    expect(answeredHolds(answeredOver(trusted), now(trusted, { ignores: undefined }))).toBe(false);
    /* Nor a stored row that also has none: an absent context is never equal to one. */
    const noContext = undefined as unknown as string;
    expect(answeredHolds({ ...answeredOver(trusted), ignores: noContext }, now(trusted, { ignores: undefined }))).toBe(
      false,
    );
  });
});
