import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { idPrefix } from '#id-prefix.js';
import { opaqueIdFormat, prefixedIdFormat, sha256DigestFormat } from '#id-formats.js';
import { gitObjectIdFormat } from '#git-object-id-format.js';

const issue = (result: {
  readonly error?: {
    readonly issues: ReadonlyArray<{ code: string; message: string }>;
  };
}) => result.error?.issues.map(({ code, message }) => ({ code, message }));

describe('prefixedIdFormat', () => {
  const format = prefixedIdFormat({
    prefix: idPrefix.workspace,
    noun: 'workspace id',
  });

  it('should accept the prefix and 21 letters or digits', () => {
    expect(format.parse('wsp_0123456789ABCDEFGHijk')).toBe('wsp_0123456789ABCDEFGHijk');
  });

  it.each([
    ['another prefix', 'proj_0123456789ABCDEFGHijk'],
    ['a short body', 'wsp_0123456789'],
    ['a long body', 'wsp_0123456789ABCDEFGHijkl'],
    ['a body with other characters', 'wsp_0123456789ABCDEFGH-jk'],
    ['no separator', 'wsp0123456789ABCDEFGHijkl'],
    ['surrounding text', ' wsp_0123456789ABCDEFGHijk'],
    ['an empty string', ''],
  ])('should refuse %s with a message naming the shape', (_case, value) => {
    expect(issue(format.safeParse(value))).toEqual([
      {
        code: 'invalid_format',
        message: 'Expected a workspace id: wsp_ followed by 21 letters or digits.',
      },
    ]);
  });
});

describe('gitObjectIdFormat', () => {
  const format = gitObjectIdFormat({ noun: 'tree id' });

  it.each([
    ['a SHA-1 object id', '0123456789abcdef0123456789abcdef01234567'],
    ['a SHA-256 object id', '0123456789abcdef'.repeat(4)],
  ])('should accept %s', (_case, value) => {
    expect(format.parse(value)).toBe(value);
  });

  it.each([
    ['uppercase hex', 'A'.repeat(40)],
    ['a short id', 'a'.repeat(39)],
    ['a length between the two formats', 'a'.repeat(41)],
    ['a long id', 'a'.repeat(65)],
    ['an abbreviated id', 'a1b2c3d'],
    ['a digest prefix', `sha256:${'a'.repeat(64)}`],
    ['a non-hex letter', `${'a'.repeat(39)}g`],
    ['an empty string', ''],
  ])('should refuse %s with a message naming the shape', (_case, value) => {
    expect(issue(format.safeParse(value))).toEqual([
      { code: 'invalid_format', message: 'Expected a tree id: 40 or 64 lowercase hex digits.' },
    ]);
  });
});

describe('sha256DigestFormat', () => {
  const format = sha256DigestFormat({ noun: 'content digest' });
  const hex = 'a'.repeat(64);

  it('should accept sha256: and 64 lowercase hex digits', () => {
    expect(format.parse(`sha256:${hex}`)).toBe(`sha256:${hex}`);
  });

  it.each([
    ['uppercase hex', `sha256:${'A'.repeat(64)}`],
    ['a short digest', `sha256:${'a'.repeat(63)}`],
    ['a long digest', `sha256:${'a'.repeat(65)}`],
    ['another algorithm', `sha1:${hex}`],
    ['a bare digest', hex],
    ['non-ASCII decimal digits', `sha256:${'\u0663'.repeat(64)}`],
  ])('should refuse %s with a message naming the shape', (_case, value) => {
    expect(issue(format.safeParse(value))).toEqual([
      {
        code: 'invalid_format',
        message: 'Expected a content digest: sha256: followed by 64 lowercase hex digits.',
      },
    ]);
  });

  /* The pattern is published in JSON Schema; `\d` reads as any Unicode decimal digit outside ECMAScript. */
  it('should publish a JSON Schema pattern with ASCII hex digits only', () => {
    expect(z.toJSONSchema(format)).toMatchObject({ type: 'string', pattern: '^sha256:[0-9a-f]{64}$' });
  });
});

describe('opaqueIdFormat', () => {
  const format = opaqueIdFormat({ noun: 'Stripe account id', maxLength: 12 });

  it('should accept letters, digits and . _ : - up to the bound', () => {
    expect(format.parse('acct_1A.b:c-')).toBe('acct_1A.b:c-');
    expect(format.parse('x')).toBe('x');
  });

  it('should refuse an empty value', () => {
    expect(issue(format.safeParse(''))).toEqual([
      { code: 'too_small', message: 'Expected a Stripe account id.' },
      {
        code: 'invalid_format',
        message: 'A Stripe account id holds letters, digits and . _ : - only.',
      },
    ]);
  });

  it('should refuse a value over the bound', () => {
    expect(issue(format.safeParse('a'.repeat(13)))).toEqual([
      {
        code: 'too_big',
        message: 'A Stripe account id has at most 12 characters.',
      },
    ]);
  });

  it.each([
    ['a lone dot', '.'],
    ['a parent directory', '..'],
  ])('should refuse %s, which names a directory in a path', (_case, value) => {
    expect(issue(format.safeParse(value))).toEqual([
      {
        code: 'invalid_format',
        message: 'A Stripe account id holds letters, digits and . _ : - only.',
      },
    ]);
  });

  it('should accept dots inside an id', () => {
    expect(format.parse('a.b..c')).toBe('a.b..c');
  });

  it.each([
    ['a path', '../acct'],
    ['a space', 'acct 1'],
    ['a slash', 'a/b'],
    ['a non-ASCII letter', 'acct_é'],
  ])('should refuse %s', (_case, value) => {
    expect(issue(format.safeParse(value))).toEqual([
      {
        code: 'invalid_format',
        message: 'A Stripe account id holds letters, digits and . _ : - only.',
      },
    ]);
  });
});

describe('opaqueIdFormat with any characters', () => {
  const format = opaqueIdFormat({
    noun: 'message id',
    maxLength: 64,
    alphabet: 'any',
  });

  it.each([
    ['a prefixed id', 'msg_0123456789ABCDEFGHijk'],
    ['a UUID', '0b6f1c1e-6a4e-4a4e-9d55-0c1f3c1e2a4b'],
    ['an id holding a path with a space', 'tau:safeguard:per_target_edit:src/my part.scad:5'],
    ['a non-ASCII letter', 'call_é'],
    ['a whole dot', '.'],
    ['a tab', 'msg\t1'],
    ['a line feed', 'msg\n1'],
    ['a null character', 'msg\u00001'],
    ['a line separator', `msg${String.fromCodePoint(0x20_28)}1`],
  ])('should accept %s', (_case, value) => {
    expect(format.parse(value)).toBe(value);
  });

  it('should refuse an empty value', () => {
    expect(issue(format.safeParse(''))).toEqual([{ code: 'too_small', message: 'Expected a message id.' }]);
  });

  it('should refuse a value over the bound', () => {
    expect(issue(format.safeParse('a'.repeat(65)))).toEqual([
      { code: 'too_big', message: 'A message id has at most 64 characters.' },
    ]);
  });
});
