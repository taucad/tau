// @vitest-environment node
import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { escapeNonAscii } from '#scripts/escape-worker-bundle.mts';

// The bundle's own shapes: a `u`-flag class, a plain class with a range, a string with an astral character, a comment.
const source = [
  'const a = /^[μµ°]/u;',
  'const b = /[\u0000-\u0008‎‪-‮]/g;',
  "const c = 'Rüschen 😀 —';",
  '/* Copyright Raoul van Rüschen */',
].join('\n');

const evaluate = (code: string): { a: RegExp; b: RegExp; c: string } =>
  runInNewContext(`(() => { ${code}\n return { a, b, c }; })()`) as {
    a: RegExp;
    b: RegExp;
    c: string;
  };

it('should leave only ASCII', () => {
  const { source: escaped, escaped: count } = escapeNonAscii(source);
  expect(escaped).toMatch(/^\p{ASCII}*$/u);
  expect(count).toBe(10);
});

it('should keep what every literal means', () => {
  const before = evaluate(source);
  const after = evaluate(escapeNonAscii(source).source);
  expect(after.c).toBe(before.c);
  expect(after.a.source).not.toBe(before.a.source);
  for (const sample of ['μm', 'µm', '°C', 'um']) {
    expect(after.a.test(sample)).toBe(before.a.test(sample));
  }
  for (const sample of ['‎', '‬', 'x', '\u0007']) {
    expect(after.b.test(sample)).toBe(before.b.test(sample));
  }
});

it('should leave ASCII source untouched', () => {
  expect(escapeNonAscii('const x = /[a-z]/u;')).toEqual({
    source: 'const x = /[a-z]/u;',
    escaped: 0,
  });
});
