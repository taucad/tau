import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { blend, wcagContrast } from 'culori';
import type { Color } from 'culori';
import { describe, expect, it } from 'vitest';

/*
 * The phone tokens of the Mobile UI Policy, read from the declarations in `tokens.css` (jsdom neither compiles
 * Tailwind nor resolves `var()`), cascaded the way the theme script applies them: `black` and `high-contrast` also
 * carry `dark`, and `prefers-contrast: more` layers over the theme it contrasts.
 */
const tokenStyles = readFileSync(join(import.meta.dirname, 'tokens.css'), 'utf8').replaceAll(/\/\*[\S\s]*?\*\//g, '');

type Declarations = Record<string, string>;

/** The declarations of the block whose opening text (ending in `{`) is `opening`, up to its first nested block. */
const block = (opening: string): Declarations => {
  const start = tokenStyles.indexOf(opening);
  expect(start, opening).toBeGreaterThan(-1);
  const open = start + opening.length;
  const body = tokenStyles.slice(open, tokenStyles.slice(open).search(/[{}]/) + open);

  return Object.fromEntries(
    [...body.matchAll(/([\w-]+):\s*([^;]+);/g)].map(([, name, value]): [string, string] => [name!, value!.trim()]),
  );
};

const light = block(':root {');
const dark = { ...light, ...block(":root[class~='dark'] {") };
const black = { ...dark, ...block(":root[class~='black'] {") };
const moreContrast = block('@media (prefers-contrast: more) {\n  :root {');
const moreContrastLight = { ...light, ...moreContrast };
/* The nested dark block is the only one indented: the top-level theme blocks start their line. */
const moreContrastDark = { ...light, ...moreContrast, ...dark, ...block("  :root[class~='dark'] {") };

const themes: Record<string, Declarations> = {
  light,
  dark,
  black,
  'high contrast': { ...dark, ...block(":root[class~='high-contrast'] {") },
  'more contrast, light': moreContrastLight,
  'more contrast, dark': moreContrastDark,
};

const resolve = (value: string, tokens: Declarations): string =>
  value
    .replaceAll(/var\((--[\w-]+)\)/g, (_match, name: string) => {
      const reference = tokens[name];
      if (reference === undefined) {
        throw new Error(`Unknown token ${name}`);
      }
      return resolve(reference, tokens);
    })
    .replaceAll(' none', ' 0');

/** A token as a colour, with an alpha in its `oklch(l c h / a)` kept. */
const colour = (name: string, tokens: Declarations): string => {
  const value = tokens[name];
  if (value === undefined) {
    throw new Error(`Unknown token ${name}`);
  }
  return resolve(value, tokens);
};

const over = (top: string, bottom: string): Color => blend([bottom, top]);

describe('phone sizes', () => {
  it.each([
    ['--touch-target', '2.75rem'],
    ['--chrome-size', '2.75rem'],
    ['--control-size', '2.25rem'],
  ])('defines %s once, as %s', (name, value) => {
    expect([...tokenStyles.matchAll(new RegExp(`${name}:\\s*([^;]+);`, 'g'))].map(([, found]) => found)).toEqual([
      value,
    ]);
  });

  it('sets the sheet row text to 17/24 at phone width and leaves it at 14/20 from md up', () => {
    expect(light['--text-row']).toBe('0.875rem');
    expect(light['--text-row--line-height']).toBe('1.25rem');
    expect(block('@media (width < 48rem) {\n  :root {')).toEqual({
      '--text-row': '1.0625rem',
      '--text-row--line-height': '1.5rem',
    });
  });

  it('sets the badge text to 11/16 at weight 500', () => {
    expect(light['--text-badge']).toBe('0.6875rem');
    expect(light['--text-badge--line-height']).toBe('1rem');
    expect(light['--text-badge--font-weight']).toBe('500');
  });
});

describe.each(Object.entries(themes))('%s theme', (_theme, tokens) => {
  it.each(['--background', '--muted', '--accent', '--card'])(
    'draws the control edge at least 3.3:1 against %s',
    (surface) => {
      expect(wcagContrast(colour('--control-edge', tokens), colour(surface, tokens))).toBeGreaterThanOrEqual(3.3);
    },
  );

  it.each(['--accent', '--muted', '--background', '--sidebar-background', '--sidebar-accent'])(
    'draws the open ring at least 3:1 against %s',
    (surface) => {
      const fill = colour(surface, tokens);

      expect(wcagContrast(over(colour('--trigger-open-ring', tokens), fill), fill)).toBeGreaterThanOrEqual(3);
    },
  );
});

describe('forced colours', () => {
  it('draws the control edge in CanvasText', () => {
    expect(block('@media (forced-colors: active) {\n  :root {')['--control-edge']).toBe('CanvasText');
  });
});

describe('touch target utility', () => {
  const utility = (name: string): string => {
    const start = tokenStyles.indexOf(`@utility ${name} {`);
    expect(start, name).toBeGreaterThan(-1);
    return tokenStyles.slice(start, tokenStyles.indexOf('\n}\n', start));
  };

  it('grows the hit area only under a coarse pointer, at zero specificity', () => {
    const body = utility('touch-target');

    expect(body).toMatch(/^@utility touch-target {\s*@media \(pointer: coarse\) {\s*:where\(&\) {/);
    expect(body).toContain(':where(&)::after {');
    expect(body).toContain('var(--touch-target)');
  });

  it.each(['--touch-reach-inline', '--touch-reach-block'])('registers %s as a non-inheriting length', (name) => {
    const start = tokenStyles.indexOf(`@property ${name} {`);
    expect(start).toBeGreaterThan(-1);

    expect(tokenStyles.slice(start, tokenStyles.indexOf('}', start))).toMatch(
      /syntax: '<length>';\s*inherits: false;\s*initial-value: 0px;/,
    );
  });

  it('gives each direct child of a touch-gap bar half the gap as its inline reach', () => {
    expect(utility('touch-gap-*')).toContain('--touch-reach-inline: calc(var(--spacing) * --value(number) / 2);');
  });
});
