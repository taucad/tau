/**
 * The sprite generator's split (app styling performance S5, step one): a symbol that needs a paint server stays where
 * it renders, every other symbol goes under a `display="none"` group so no style pass reaches it.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// oxlint-disable-next-line no-restricted-imports -- the generator script has no package import mapping.
import { groupSpriteSymbols, usesPaintServer } from './generate-svg-sprite.mts';

const generatedDirectory = join(import.meta.dirname, '..', 'src', 'icons', 'generated');
const symbolPattern = /<symbol\b[\s\S]*?<\/symbol>/gu;
const hiddenGroupPattern = /<g display="none">([\s\S]*?)<\/g>(?=<symbol|<\/svg>)/u;

/** The ids of the symbols in one stretch of sprite markup. */
const symbolIds = (markup: string): string[] =>
  (markup.match(symbolPattern) ?? []).map((symbol) => /\bid="([^"]+)"/u.exec(symbol)?.[1] ?? '');

describe('usesPaintServer', () => {
  it.each([
    ['a url() reference', '<symbol id="a"><path fill="url(#g)" d="M0 0"/></symbol>'],
    ['a linear gradient', '<symbol id="a"><linearGradient id="g"/></symbol>'],
    ['a radial gradient', '<symbol id="a"><radialGradient id="g"/></symbol>'],
    ['a mask', '<symbol id="a"><mask id="m"/></symbol>'],
    ['a clip path', '<symbol id="a"><clipPath id="c"/></symbol>'],
    ['a pattern', '<symbol id="a"><pattern id="p"/></symbol>'],
    ['a filter', '<symbol id="a"><filter id="f"/></symbol>'],
  ])('should classify a symbol with %s as needing a paint server', (_label, symbol) => {
    expect(usesPaintServer(symbol)).toBe(true);
  });

  it('should classify a single-colour symbol as needing no paint server', () => {
    expect(usesPaintServer('<symbol id="a"><path fill="currentColor" d="M0 0h1v1z"/></symbol>')).toBe(false);
  });
});

describe('groupSpriteSymbols', () => {
  it('should put every symbol without a paint server in one display="none" group ahead of the others', () => {
    const sprite =
      '<svg xmlns="http://www.w3.org/2000/svg">' +
      '<symbol id="logo"><linearGradient id="g"/><path fill="url(#g)"/></symbol>' +
      '<symbol id="mono-a"><path d="M0 0"/></symbol>' +
      '<symbol id="mono-b"><path d="M1 1"/></symbol>' +
      '</svg>';

    expect(groupSpriteSymbols(sprite)).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg">' +
        '<g display="none"><symbol id="mono-a"><path d="M0 0"/></symbol><symbol id="mono-b"><path d="M1 1"/></symbol></g>' +
        '<symbol id="logo"><linearGradient id="g"/><path fill="url(#g)"/></symbol>' +
        '</svg>',
    );
  });

  it('should fail on markup outside the symbols, which the split would drop', () => {
    const sprite =
      '<svg xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="g"/></defs><symbol id="a"/></svg>';

    expect(() => groupSpriteSymbols(sprite)).toThrow(/outside its symbols/u);
  });
});

/** The checked-in sprite's hidden group and the rest of its markup. */
const readSprite = (file: string): Readonly<{ hidden: string; rendered: string }> => {
  const sprite = readFileSync(join(generatedDirectory, file), 'utf8');

  return { hidden: hiddenGroupPattern.exec(sprite)?.[1] ?? '', rendered: sprite.replace(hiddenGroupPattern, '') };
};

describe.each(['sprite.svg', 'payment-sprite.svg'])('the checked-in %s', (file) => {
  const { hidden, rendered } = readSprite(file);

  it('should hide every symbol that needs no paint server and render every one that does', () => {
    const hiddenSymbols = hidden.match(symbolPattern) ?? [];
    const renderedSymbols = rendered.match(symbolPattern) ?? [];

    expect(hiddenSymbols.length).toBeGreaterThan(0);
    expect(hiddenSymbols.filter((symbol) => usesPaintServer(symbol))).toEqual([]);
    expect(renderedSymbols.filter((symbol) => !usesPaintServer(symbol))).toEqual([]);
  });
});

describe('the checked-in payment-sprite.svg', () => {
  it('should render jcb, the one payment brand with a gradient', () => {
    expect(symbolIds(readSprite('payment-sprite.svg').rendered)).toEqual(['jcb']);
  });
});
