// @vitest-environment node
/*
 * The phone boundary gate (Mobile UI Policy, Rules 2, 10 and 14): one media condition decides "phone", and the
 * component tree and its CSS read the same one.
 *
 * `useIsMobile()` matches `phoneMediaQuery` (`@taucad/ui/utils/phone-viewport`); Tailwind's `max-md:` and `md:` are
 * redefined in `@taucad/ui/styles/tokens.css` to that condition and its complement. A phone held sideways (844×390) is
 * wider than `md`, so a width-only variant would draw the desktop while the hook mounts the phone shell. This file
 * reads both conditions over real phone, tablet and desktop viewports and holds them complementary, compiles the shared
 * stylesheet with the installed Tailwind and holds the variants to the hook's string, holds every
 * variant to its built-in cascade slot (a phone class must lose to `pointer-coarse:`, `dark:` or `sm:` exactly where it
 * did), and fails on any other width-only test of the phone boundary in the source: a raw `767px` or `48rem` media
 * query, a `max-[767px]:` or `min-[768px]:` variant, or a `matchMedia` of its own. The runtime half is the device
 * boundary probe in `apps/ui-e2e/src/mobile-ui-policy.test.ts`.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';
import { compile } from 'tailwindcss';
import { describe, expect, it } from 'vitest';
import { phoneMediaQuery } from '@taucad/ui/utils/phone-viewport';

const repoRoot = join(import.meta.dirname, '..', '..', '..');
const tokensPath = join(repoRoot, 'packages/ui/src/styles/tokens.css');
const tailwindIndexPath = createRequire(import.meta.url).resolve('tailwindcss/index.css');

/** Build the CSS Tailwind emits for `candidates` from its own sheet, with the shared tokens or without them. */
const build = async (candidates: readonly string[], withTokens: boolean): Promise<string> => {
  const sheet = `@import 'tailwindcss';${withTokens ? "\n@import 'tokens.css';" : ''}`;
  const compiler = await compile(sheet, {
    base: repoRoot,
    async loadStylesheet(id, base) {
      const path = id === 'tailwindcss' ? tailwindIndexPath : id === 'tokens.css' ? tokensPath : undefined;
      if (path === undefined) {
        throw new Error(`Unexpected stylesheet ${id}`);
      }
      return { path, base, content: readFileSync(path, 'utf8') };
    },
  });
  return compiler.build([...candidates]);
};

/** A string matched literally inside a pattern. */
const literal = (text: string): string => text.replaceAll(/[$()*+.?[\\\]^{|}]/gu, String.raw`\$&`);

/** The utilities' selectors, in the order the emitted CSS places them. */
const selectorOrder = (css: string, candidates: readonly string[]): string[] =>
  candidates
    .map((candidate) => ({
      candidate,
      at: css.search(
        new RegExp(String.raw`\.${literal(candidate.replaceAll(/[:[\]@()>.!/]/gu, String.raw`\$&`))}[\s:[{]`, 'u'),
      ),
    }))
    .filter(({ at }) => at > -1)
    .toSorted((a, b) => a.at - b.at)
    .map(({ candidate }) => candidate);

/** The complement `md:` draws from: every viewport that is not a phone. */
const desktopMediaQuery =
  '(width >= 48rem) and (not (pointer: coarse)), (pointer: coarse) and (width >= 744px) and (height >= 500px)';

type Viewport = Readonly<{ width: number; height: number; coarse: boolean }>;

/**
 * Evaluate a media query list of the form the two conditions use: comma-separated conjunctions of `(width|height op
 * length)`, `(pointer: coarse)` and `(not (pointer: coarse))`. Anything else throws, so the conditions stay in a form
 * this reads exactly.
 */
const matches = (query: string, { width, height, coarse }: Viewport): boolean =>
  query.split(', ').some((conjunction) =>
    conjunction.split(' and ').every((feature) => {
      if (feature === '(pointer: coarse)') {
        return coarse;
      }
      if (feature === '(not (pointer: coarse))') {
        return !coarse;
      }
      const range = /^\((width|height) (<|>=) (\d+(?:\.\d+)?)(px|rem)\)$/u.exec(feature);
      if (range === null) {
        throw new Error(`Unread media feature ${feature}`);
      }
      const [, axis, operator, amount, unit] = range;
      const length = Number(amount) * (unit === 'rem' ? 16 : 1);
      const value = axis === 'width' ? width : height;
      return operator === '<' ? value < length : value >= length;
    }),
  );

/** Real viewports (CSS px, the browser's bars subtracted where a page sees them) and what each must be. */
const devices: ReadonlyArray<Readonly<{ name: string; viewport: Viewport; phone: boolean }>> = [
  { name: 'iPhone SE, portrait', viewport: { width: 320, height: 568, coarse: true }, phone: true },
  { name: 'iPhone 15, portrait', viewport: { width: 390, height: 844, coarse: true }, phone: true },
  { name: 'iPhone 16 Pro Max, portrait', viewport: { width: 440, height: 956, coarse: true }, phone: true },
  { name: 'iPhone SE, sideways', viewport: { width: 667, height: 375, coarse: true }, phone: true },
  { name: 'iPhone 15, sideways', viewport: { width: 844, height: 390, coarse: true }, phone: true },
  { name: 'iPhone 15 Pro Max, sideways', viewport: { width: 932, height: 430, coarse: true }, phone: true },
  { name: 'iPhone 16 Pro Max, sideways', viewport: { width: 956, height: 440, coarse: true }, phone: true },
  { name: 'iPhone 15, sideways in Safari', viewport: { width: 750, height: 340, coarse: true }, phone: true },
  { name: 'Pixel 8, sideways', viewport: { width: 915, height: 412, coarse: true }, phone: true },
  { name: 'Galaxy S24 Ultra, sideways', viewport: { width: 915, height: 384, coarse: true }, phone: true },
  { name: 'iPad mini, portrait', viewport: { width: 744, height: 1133, coarse: true }, phone: false },
  { name: 'iPad mini, landscape in Safari', viewport: { width: 1133, height: 670, coarse: true }, phone: false },
  { name: 'iPad, portrait', viewport: { width: 768, height: 1024, coarse: true }, phone: false },
  { name: 'iPad, landscape', viewport: { width: 1024, height: 768, coarse: true }, phone: false },
  { name: 'iPad Air, landscape in Safari', viewport: { width: 1180, height: 740, coarse: true }, phone: false },
  { name: 'iPad Pro 13, portrait', viewport: { width: 1032, height: 1376, coarse: true }, phone: false },
  { name: 'iPad in Split View, narrow', viewport: { width: 320, height: 1024, coarse: true }, phone: true },
  { name: 'mouse, narrow window', viewport: { width: 600, height: 800, coarse: false }, phone: true },
  { name: 'mouse, 767 wide', viewport: { width: 767, height: 900, coarse: false }, phone: true },
  { name: 'mouse, 744 wide', viewport: { width: 744, height: 900, coarse: false }, phone: true },
  { name: 'mouse, 768 wide', viewport: { width: 768, height: 900, coarse: false }, phone: false },
  { name: 'mouse, short wide window', viewport: { width: 1024, height: 400, coarse: false }, phone: false },
  { name: 'mouse, 1440×900', viewport: { width: 1440, height: 900, coarse: false }, phone: false },
];

describe('the phone media condition', () => {
  it.each(devices)('should read $name as a phone: $phone', ({ viewport, phone }) => {
    expect(matches(phoneMediaQuery, viewport)).toBe(phone);
    expect(matches(desktopMediaQuery, viewport)).toBe(!phone);
  });

  it('should leave a fine pointer on width alone, as before: a phone under 768 px wide', () => {
    for (let width = 200; width <= 2000; width += 1) {
      for (const height of [200, 499, 500, 900]) {
        expect(matches(phoneMediaQuery, { width, height, coarse: false })).toBe(width < 768);
      }
    }
  });

  it('should make `md:` the exact complement of `max-md:` at every size and pointer', () => {
    for (let width = 200; width <= 1600; width += 1) {
      for (const height of [300, 499, 500, 501, 744, 1200]) {
        for (const coarse of [true, false]) {
          const viewport = { width, height, coarse };
          expect(matches(desktopMediaQuery, viewport)).toBe(!matches(phoneMediaQuery, viewport));
        }
      }
    }
  });

  it('should draw `max-md:` from the condition and `md:` from its complement', async () => {
    const css = await build(['max-md:p-1', 'md:p-2'], true);
    expect(css).toMatch(new RegExp(String.raw`@media ${literal(phoneMediaQuery)} \{\s*\.max-md\\:p-1 \{`, 'u'));
    expect(css).toMatch(new RegExp(String.raw`@media ${literal(desktopMediaQuery)} \{\s*\.md\\:p-2 \{`, 'u'));
  });

  it('should keep every breakpoint, pointer, theme and container class in its built-in cascade slot', async () => {
    const candidates = [
      'hover:p-1',
      'data-open:p-1',
      'contrast-more:p-1',
      'max-xl:p-1',
      'max-lg:p-1',
      'max-[329px]:p-1',
      'max-md:p-1',
      'max-sm:p-1',
      'min-[700px]:p-1',
      'sm:p-1',
      'md:p-1',
      'lg:p-1',
      'min-[70rem]:p-1',
      'xl:p-1',
      '@md:p-1',
      '@max-[768px]:p-1',
      'portrait:p-1',
      'landscape:p-1',
      'dark:p-1',
      'print:p-1',
      'forced-colors:p-1',
      'pointer-coarse:p-1',
      'pointer-fine:p-1',
      'noscript:p-1',
      'max-md:pointer-coarse:p-1',
      'md:pointer-coarse:p-1',
      'max-md:dark:p-1',
    ];
    const builtIn = selectorOrder(await build(candidates, false), candidates);
    const shared = selectorOrder(await build(candidates, true), candidates);
    expect(builtIn).toHaveLength(candidates.length);
    expect(shared).toEqual(builtIn);
  });

  it('should never emit `container`, whose steps the cascade slot keys would break', async () => {
    const css = await build(['container', '!container', 'container!'], true);
    expect(css).not.toMatch(/\.!?container|\.\\!container/u);
  });
});

const scannedRoots = ['apps/ui/app', 'apps/libs', 'packages'] as const;
const skippedDirectories: ReadonlySet<string> = new Set(['node_modules', 'dist', 'build', 'coverage', '.turbo']);
/** The two owners of the condition. */
const owners: ReadonlySet<string> = new Set([
  'packages/ui/src/styles/tokens.css',
  'packages/ui/src/utils/phone-viewport.ts',
]);

const isScanned = (name: string): boolean =>
  /\.(tsx?|css)$/u.test(name) && !/\.(test|spec|stories|test-d)\.tsx?$/u.test(name) && !name.endsWith('.d.ts');

function scannedFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) {
      return skippedDirectories.has(name) || name.startsWith('.') ? [] : scannedFiles(path);
    }
    return isScanned(name) ? [path] : [];
  });
}

/** Width-only tests of the phone boundary that would disagree with `useIsMobile` on a phone held sideways. */
const widthOnlyBoundary: ReadonlyArray<Readonly<{ pattern: RegExp; says: string }>> = [
  {
    pattern: /(?:max-width|width\s*<)\s*:?\s*(?:767(?:\.\d+)?px|768px|48rem)/u,
    says: 'a width-only phone media query',
  },
  { pattern: /(?:min-width\s*:|width\s*>=)\s*(?:768px|48rem)/u, says: 'a width-only desktop media query' },
  {
    pattern: /(?<![\w@/-])(?:max|min)-\[(?:767|768)px\]:|(?<![\w@/-])(?:max|min)-\[48rem\]:/u,
    says: 'an arbitrary md variant',
  },
  { pattern: /--breakpoint-md\b/u, says: 'the md breakpoint read directly' },
];

describe('one test for the phone boundary', () => {
  const files = scannedRoots.flatMap((root) => scannedFiles(join(repoRoot, root)));

  it('should scan the shared tokens and the app', () => {
    const scanned = new Set(files.map((file) => relative(repoRoot, file).replaceAll('\\', '/')));
    expect(scanned).toContain('packages/ui/src/styles/tokens.css');
    expect(scanned).toContain('apps/ui/app/routes/w.$workspace.$project/chat-interface-layouts.ts');
  });

  it('should have no width-only test of the phone boundary outside `tokens.css` and `phoneMediaQuery`', () => {
    const offences = files.flatMap((file) => {
      const path = relative(repoRoot, file).replaceAll('\\', '/');
      if (owners.has(path)) {
        return [];
      }
      return readFileSync(file, 'utf8')
        .split('\n')
        .flatMap((line, index) =>
          widthOnlyBoundary
            .filter(({ pattern }) => pattern.test(line))
            .map(({ says }) => `${path}:${String(index + 1)}: ${says}: ${line.trim()}`),
        );
    });
    expect(offences).toEqual([]);
  });
});
