import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const stylesDirectory = join(process.cwd(), 'app/styles');
const read = (path: string): string => readFileSync(path, 'utf8');

/** Comments, whitespace, quote style and `@apply` order (the formatter sorts it) do not change what is applied. */
const normalizeRules = (css: string): string =>
  css
    .replaceAll(
      /@apply ([^;}]+)/g,
      (_match, classes: string) => `@apply ${classes.trim().split(/\s+/).toSorted().join(' ')}`,
    )
    .replaceAll(/\/\*[\S\s]*?\*\//g, '')
    .replaceAll("'", '"')
    .replaceAll(/\s+/g, ' ')
    .replaceAll(/\s*([,:;>{}])\s*/g, '$1')
    .replaceAll(';}', '}')
    .trim();

const universalReset = '*,::after,::before,::backdrop,::file-selector-button{';
const keyedPseudoReset =
  '[class*="before:"]::before,[class*="after:"]::after{box-sizing:border-box;margin:0;padding:0;border:0 solid}';

describe('vendored base sheets', () => {
  it('should equal the installed Tailwind preflight except for the pseudo-element half of the universal reset', () => {
    const installed = normalizeRules(read(require.resolve('tailwindcss/preflight.css')));
    const checkedIn = normalizeRules(read(join(stylesDirectory, 'preflight.css')));

    expect(installed).toContain(universalReset);
    expect(checkedIn).toBe(
      installed
        .replace(universalReset, '*,::backdrop,::file-selector-button{')
        .replace(/(\*,::backdrop,::file-selector-button{[^}]*})/, `$1${keyedPseudoReset}`),
    );
  });

  it('should equal the installed fumadocs base sheet except for its universal border-color rule', () => {
    const installed = normalizeRules(read(require.resolve('fumadocs-ui/css/lib/base.css')));
    const checkedIn = normalizeRules(read(join(stylesDirectory, 'fumadocs-base.css')));
    const borderRule = `${universalReset}border-color:var(--color-fd-border,currentColor)}`;

    expect(installed).toContain(borderRule);
    expect(checkedIn).toBe(installed.replace(borderRule, ''));
  });

  it('should keep ::before and ::after out of every universal rule the app sheet imports', () => {
    const sheets = [
      read(join(stylesDirectory, 'global.css')),
      read(join(stylesDirectory, 'preflight.css')),
      read(join(stylesDirectory, 'fumadocs-base.css')),
      read(join(process.cwd(), '../../packages/ui/src/styles/base.css')),
    ].map((sheet) => normalizeRules(sheet));

    for (const sheet of sheets) {
      expect(sheet).not.toMatch(/(^|[{}])\*,::after,::before/);
    }
  });
});
