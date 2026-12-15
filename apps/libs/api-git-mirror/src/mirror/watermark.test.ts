import { describe, expect, it } from 'vitest';
import { toCandidate, toCandidatePage, toCandidateRows } from '#mirror/watermark.js';
import type { CandidateRow } from '#mirror/watermark.js';

/** A `project_git` row as Postgres returns it; `projectId` is whatever an earlier build stored. */
const row = (projectId: string, pending = true): CandidateRow => ({
  projectId,
  ownerId: 'user_alice',
  generation: 2,
  copiedGeneration: 1,
  copyPendingSince: pending ? new Date('2026-12-01T00:00:00Z') : null,
  copyLockedUntil: null,
  copiedManifestSha256: null,
});

describe('toCandidate', () => {
  it('should parse a stored project repository id into a candidate', () => {
    expect(toCandidate(row('proj_one'))).toStrictEqual({
      projectId: 'proj_one',
      ownerId: 'user_alice',
      generation: 2,
      copiedGeneration: 1,
      copyPendingSince: new Date('2026-12-01T00:00:00Z'),
      copyLockedUntil: undefined,
      copiedManifestSha256: undefined,
      phase: 'steady',
    });
  });

  it.each(['../other', 'proj/one', '_proj', 'proj.one', `p${'x'.repeat(64)}`, ''])(
    'should return undefined for a row whose project %j is not a project repository id',
    (projectId) => {
      expect(toCandidate(row(projectId))).toBeUndefined();
    },
  );
});

describe('toCandidateRows', () => {
  it('should set aside only the rows that do not parse, keeping their stored text and the row order', () => {
    expect(toCandidateRows([row('bad/a'), row('proj_one', false), row('bad.b')])).toStrictEqual({
      candidates: [expect.objectContaining({ projectId: 'proj_one', phase: 'backfill' })],
      setAside: ['bad/a', 'bad.b'],
    });
  });
});

describe('toCandidatePage', () => {
  it('should move the cursor past a page whose rows were all set aside', () => {
    expect(toCandidatePage([row('bad/a'), row('bad/b')])).toStrictEqual({
      candidates: [],
      setAside: ['bad/a', 'bad/b'],
      after: 'bad/b',
    });
  });

  it('should end the listing only on an empty page', () => {
    expect(toCandidatePage([])).toStrictEqual({ candidates: [], setAside: [], after: undefined });
  });
});
