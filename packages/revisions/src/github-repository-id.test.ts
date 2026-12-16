import { describe, expect, it } from 'vitest';
import { githubRepositoryIdSchema, readGithubRepositoryId } from '#github-repository-id.js';

describe('githubRepositoryIdSchema (ID9d)', () => {
  it.each([
    ['zero', '0'],
    ['a GitHub id', '123456789'],
    ['64 digits', '9'.repeat(64)],
  ])('accepts %s', (_label, value) => {
    expect(githubRepositoryIdSchema.parse(value)).toBe(value);
  });

  it.each([
    ['65 digits', '9'.repeat(65)],
    ['empty', ''],
    ['an exponent', '1e+21'],
    ['a leading space', ' 1'],
    ['a sign', '-1'],
    ['another forge', 'ghe-abc'],
  ])('refuses %s', (_label, value) => {
    expect(githubRepositoryIdSchema.safeParse(value).success).toBe(false);
  });
});

describe('readGithubRepositoryId', () => {
  it('reads a recorded decimal id', () => {
    expect(readGithubRepositoryId('42')).toBe('42');
  });

  it.each([undefined, '', '1e+21', ' 1', '-1', '9'.repeat(65)])('reads %j as no id, never a throw', (value) => {
    expect(readGithubRepositoryId(value)).toBeUndefined();
  });
});
