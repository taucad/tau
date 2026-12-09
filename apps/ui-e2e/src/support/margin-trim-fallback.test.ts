// @vitest-environment node
/**
 * R7's rule matching on a real stylesheet: the CSS the installed Tailwind emits for a utility with `@property`
 * initial values, which carries the `@supports (… not (margin-trim: inline))` fallback inside `@layer properties`,
 * parsed into a CSSOM by jsdom. Only the fallback goes; every other rule, other `@supports` rules included, stays.
 */

import { JSDOM } from 'jsdom';
import { compile } from 'tailwindcss';
import { describe, expect, it } from 'vitest';
import { removeMarginTrimFallback } from '#support/margin-trim-fallback.js';

/** Tailwind's output for `translate-x-1` and `flex`, plus rules the helper must keep. */
const fixtureCss = async (): Promise<string> => {
  const compiler = await compile('@theme { --spacing: 0.25rem; } @tailwind utilities;', { base: import.meta.dirname });
  return [
    compiler.build(['translate-x-1', 'flex']),
    '@supports (display: grid) { .grid-only { display: grid; } }',
    '@supports (margin-trim: inline) { .trimmed { margin-trim: inline; } }',
    '@media (width > 1px) { @supports not (margin-trim: inline) { .nested { color: red; } } }',
  ].join('\n');
};

/** The rules of a stylesheet as an outline: each rule's kind and its selector or condition, nested rules indented. */
const outline = (owner: Readonly<{ cssRules: CSSRuleList }>, depth = 0): string[] =>
  [...owner.cssRules].flatMap((rule) => {
    const label =
      (rule as Partial<CSSStyleRule>).selectorText ??
      (rule as Partial<CSSSupportsRule>).conditionText ??
      (rule as Partial<CSSLayerBlockRule>).name ??
      '';
    const line = `${'  '.repeat(depth)}${rule.constructor.name} ${label}`.trimEnd();
    return 'cssRules' in rule ? [line, ...outline(rule as CSSGroupingRule, depth + 1)] : [line];
  });

const parse = async (): Promise<JSDOM> => new JSDOM(`<style>${await fixtureCss()}</style>`);

describe('removeMarginTrimFallback', () => {
  it("should delete Tailwind's margin-trim fallback, at any depth, and keep every other rule", async () => {
    const { window } = await parse();
    const before = outline(window.document.styleSheets[0]!);
    expect(before.filter((line) => line.includes('not (margin-trim: inline)'))).toHaveLength(2);

    const deleted = removeMarginTrimFallback({ styleSheets: window.document.styleSheets, supports: () => false });

    expect(deleted).toBe(2);
    const after = outline(window.document.styleSheets[0]!);
    expect(after.filter((line) => line.includes('margin-trim') && line.includes('not'))).toEqual([]);
    /* The fallback's own `--tw-*` rule went with it; the layer that held it, the utilities and the other conditions
       stay. */
    expect(after.some((line) => line.includes('::backdrop'))).toBe(false);
    expect(after).toEqual(
      expect.arrayContaining([
        'CSSStyleRule .flex',
        'CSSStyleRule .translate-x-1',
        'CSSLayerBlockRule',
        'CSSSupportsRule (display: grid)',
        'CSSSupportsRule (margin-trim: inline)',
        '  CSSStyleRule .trimmed',
      ]),
    );
    expect(after).toHaveLength(before.length - 4);
  });

  it('should delete nothing where the browser supports margin-trim, as Safari 16.4 and later do', async () => {
    const { window } = await parse();
    const before = outline(window.document.styleSheets[0]!);

    expect(
      removeMarginTrimFallback({
        styleSheets: window.document.styleSheets,
        supports: (condition) => condition === 'margin-trim: inline',
      }),
    ).toBe(0);
    expect(outline(window.document.styleSheets[0]!)).toEqual(before);
  });
});
