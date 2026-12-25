import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { isProposableBranchName, revisionBranchName } from '#revision-authority.js';
import { revisionBranchNameSchema } from '#revision-branch-id.js';

/** Whether stock git takes `refs/heads/<name>` as a valid ref name. */
const validRef = (name: string): boolean => {
  try {
    execFileSync('git', ['check-ref-format', `refs/heads/${name}`], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

describe('revisionBranchName', () => {
  it('accepts GitHub branch names with slashes and Unicode', () => {
    expect(revisionBranchName('feature/設計-v2')).toBe('feature/設計-v2');
  });

  it.each(['.hidden', 'a..b', 'a@{b', 'a b', 'a.lock', 'a//b', String.raw`a\b`, 'a.', 'a~1', 'a:b', ''])(
    'refuses invalid Git branch name %s, as git does',
    (name) => {
      expect(() => revisionBranchName(name)).toThrow();
      if (name !== '') {
        expect(validRef(name)).toBe(false);
      }
    },
  );

  /* Every one is a branch git (`update-ref`, isomorphic-git `writeRef`) makes and an earlier build may hold: a reader
   * that refused one would read HEAD on it as detached and drop the branch from every listing. */
  it.each(['-wip', 'HEAD', '@', 'a'.repeat(300), `feature/${'b'.repeat(250)}/${'c'.repeat(250)}`])(
    'reads %s, a ref git admits',
    (name) => {
      expect(validRef(name)).toBe(true);
      expect(revisionBranchNameSchema.safeParse(name).success).toBe(true);
    },
  );
});

describe('isProposableBranchName', () => {
  it.each(['-wip', 'HEAD', '@', 'a'.repeat(257)])('refuses proposing %s, which `git branch` would not make', (name) => {
    expect(isProposableBranchName(revisionBranchName(name))).toBe(false);
  });

  it.each(['main', 'feature/設計-v2', 'wip-', 'a'.repeat(256), 'HEADS', '@x'])('takes %s', (name) => {
    expect(isProposableBranchName(revisionBranchName(name))).toBe(true);
  });
});
