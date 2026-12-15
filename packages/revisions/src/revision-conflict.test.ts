import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { conflictLineOf, isReservedBranchName, parseConflictLine } from '#revision-conflict.js';
import { revisionBranchName } from '#revision-authority.js';

/** Whether stock git takes `refs/heads/<name>` as a valid ref name. */
const validRef = (name: string): boolean => {
  try {
    execFileSync('git', ['check-ref-format', `refs/heads/${name}`], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

describe('conflict lines (D14, RV-W6 F7, R1)', () => {
  const recorder = '8c2f4a1e-3b5d-4e6f-9a7b-0c1d2e3f4a5b';

  it('names the line by its record device and parses its own line back', () => {
    expect(conflictLineOf(revisionBranchName('main'), recorder)).toBe(`conflicts/main/${recorder}`);
    expect(parseConflictLine(`refs/heads/conflicts/main/${recorder}`, new Set([recorder]))).toStrictEqual({
      line: `conflicts/main/${recorder}`,
      into: 'main',
      foreign: false,
    });
    expect(parseConflictLine(`conflicts/feature/x/${recorder}`, new Set([recorder]))?.into).toBe('feature/x');
  });

  it('reads a line as foreign unless one of this host’s record devices recorded it', () => {
    expect(parseConflictLine(`conflicts/main/${recorder}`, new Set(['another']))?.foreign).toBe(true);
    expect(parseConflictLine(`conflicts/main/${recorder}`, undefined)?.foreign).toBe(true);
    expect(parseConflictLine('feature', new Set([recorder]))).toBeUndefined();
  });

  it('sets aside a line whose name git would refuse as a branch (ID3)', () => {
    expect(parseConflictLine(`conflicts/my branch/${recorder}`, new Set([recorder]))).toBeUndefined();
    expect(parseConflictLine(`conflicts/main..x/${recorder}`, undefined)).toBeUndefined();
  });

  it('reads a line on a branch git made but `git branch` would not (ID3)', () => {
    expect(parseConflictLine(`conflicts/-wip/${recorder}`, undefined)?.into).toBe('-wip');
    expect(conflictLineOf(revisionBranchName('-wip'), recorder)).toBe(`conflicts/-wip/${recorder}`);
  });

  it('refuses naming a line git would refuse with a coded refusal, never a bare parse error (ID3)', () => {
    expect(() => conflictLineOf(revisionBranchName('main'), 'my device')).toThrow(
      expect.objectContaining({ code: 'BRANCH_NAME_INVALID' }),
    );
    expect(() => conflictLineOf(revisionBranchName('a'.repeat(4096)), recorder)).toThrow(
      expect.objectContaining({ code: 'BRANCH_NAME_INVALID' }),
    );
  });

  it('yields a valid ref for a record device', () => {
    expect(validRef(conflictLineOf(revisionBranchName('main'), recorder))).toBe(true);
  });

  it('reserves conflicts and everything under it', () => {
    expect(isReservedBranchName('conflicts')).toBe(true);
    expect(isReservedBranchName('conflicts/x')).toBe(true);
    expect(isReservedBranchName('conflicts-x')).toBe(false);
  });
});
