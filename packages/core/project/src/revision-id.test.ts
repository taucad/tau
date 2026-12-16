import { describe, expect, it } from 'vitest';
import { revisionId, revisionIdSchema } from '#revision-id.js';

describe('revision id kind', () => {
  it.each([
    ['a SHA-1 commit id', '0123456789abcdef0123456789abcdef01234567'],
    ['a SHA-256 commit id', '0123456789abcdef'.repeat(4)],
    ['an older adapter id', 'revision:project-1.2'],
    ['the longest id', 'A'.repeat(256)],
  ])('accepts %s', (_case, value) => {
    expect(revisionIdSchema.parse(value)).toBe(value);
    expect(revisionId(value)).toBe(value);
  });

  it.each([
    ['an empty value', ''],
    ['a value over 256 characters', 'a'.repeat(257)],
    ['a leading dash, which git would read as an option', '-delete'],
    ['a leading dot', '.hidden'],
    ['a path separator', 'a/b'],
    ['whitespace', 'a b'],
  ])('refuses %s', (_case, value) => {
    expect(revisionIdSchema.safeParse(value).success).toBe(false);
    expect(() => revisionId(value)).toThrow();
  });
});
