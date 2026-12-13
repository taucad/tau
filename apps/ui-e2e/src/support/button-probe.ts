/**
 * The Button size table probe (Page Composition Policy, Rule 9): every `[data-slot="button"]` on a surface draws the
 * height, width, radius and glyph its `data-size` row of `button-size.variants.ts` names, read from the live page.
 *
 * A button that keeps an override (a reasoned entry in a `button-override.ceiling.json`) no longer carries the row's own
 * height or radius class, because `tailwind-merge` drops it; the probe checks only what the row still owns there, so a
 * ceiling entry is not a failure and an override that is not on a ceiling is the lint rule's to catch. The probe
 * catches what the lint rule cannot: a table row whose classes do not draw its numbers, a phone or touch growth that
 * does not reach its height, and a glyph the child-class escape leaves unsized.
 *
 * The probe runs inside the page (`page.evaluate`), so it imports nothing and its result is plain data.
 */

/** The rows of the size table that draw a fixed box: their desktop height in px and their own height class. */
export const buttonSizeRows = {
  xs: { height: 24, heightClass: 'h-6', icon: false },
  dense: { height: 28, heightClass: 'h-7', icon: false },
  sm: { height: 32, heightClass: 'h-8', icon: false },
  default: { height: 32, heightClass: 'h-8', icon: false },
  lg: { height: 40, heightClass: 'h-10', icon: false },
  'icon-2xs': { height: 16, heightClass: 'size-4', icon: true },
  'icon-xs': { height: 24, heightClass: 'size-6', icon: true },
  'icon-dense': { height: 28, heightClass: 'size-7', icon: true },
  icon: { height: 32, heightClass: 'size-8', icon: true },
  'icon-lg': { height: 40, heightClass: 'size-10', icon: true },
} as const;

/** The size table's radius per row (`sizeSpec[size].radius`). */
export const buttonRadiusRows = {
  xs: 'rounded-xs',
  dense: 'rounded-sm',
  sm: 'rounded-md',
  default: 'rounded-md',
  lg: 'rounded-lg',
  'icon-2xs': 'rounded-2xs',
  'icon-xs': 'rounded-xs',
  'icon-dense': 'rounded-sm',
  icon: 'rounded-md',
  'icon-lg': 'rounded-lg',
} as const satisfies Record<keyof typeof buttonSizeRows, string>;

/** The glyph sizes a Button draws: `xs` 12px, `sm` 14px, `md` 16px, `lg` 20px, and 18px for a grown nested action. */
export const buttonGlyphs = [12, 14, 16, 18, 20] as const;

/** One button that does not draw its row. */
export type ButtonMismatch = Readonly<{
  size: string;
  label: string;
  check: 'height' | 'width' | 'radius' | 'glyph' | 'table';
  expected: number | string;
  actual: number | string;
}>;

/** What the probe saw: how many buttons it checked and every mismatch. */
export type ButtonProbeReport = Readonly<{ checked: number; mismatches: readonly ButtonMismatch[] }>;

/**
 * Probes every visible `[data-slot="button"]` inside `scope` against its size row.
 *
 * @param argument - The surface scope and the size table.
 * @param argument.scope - The element whose buttons are probed.
 * @param argument.rows - `buttonSizeRows`.
 * @param argument.radii - `buttonRadiusRows`.
 * @param argument.glyphs - `buttonGlyphs`.
 * @returns The report.
 */
export const probeButtons = (argument: {
  readonly scope: string;
  readonly rows: Readonly<Record<string, Readonly<{ height: number; heightClass: string; icon: boolean }>>>;
  readonly radii: Readonly<Record<string, string>>;
  readonly glyphs: readonly number[];
}): ButtonProbeReport => {
  const tolerance = 0.5;
  const root = document.querySelector(argument.scope) ?? document.body;
  const phone = globalThis.innerWidth < 768;
  const coarse = globalThis.matchMedia('(pointer: coarse)').matches;
  /* The variant prefixes that apply here, most specific first: what the Button's growth writes for this context. */
  const prefixes = [
    ...(phone ? ['max-md:'] : []),
    ...(coarse && !phone ? ['md:pointer-coarse:'] : []),
    ...(coarse ? ['pointer-coarse:'] : []),
    '',
  ];
  const glyphEscape = "[&_svg:not([class*='size-'])]:";

  /* A length class (`h-7`, `size-3.5`, `size-(--control-size)`) resolved the way the page resolves it, from the
     spacing scale or the variable, since a prefixed class has no unprefixed rule to borrow. */
  const length = (token: string): number => {
    const value = token.replace(/^(?:h|size)-/, '');
    const reference = document.createElement('div');
    reference.style.cssText = 'position:absolute;visibility:hidden;left:-9999px;top:0;width:1px;padding:0;border:0';
    reference.style.height = value.startsWith('(') ? `var${value}` : `calc(var(--spacing) * ${value})`;
    document.body.append(reference);
    const { height } = reference.getBoundingClientRect();
    reference.remove();
    return height;
  };
  /* A radius class's corner, drawn by a reference button with the class, so `corner-shape` applies as on a button. */
  const corner = (token: string): number => {
    const reference = document.createElement('div');
    reference.className = token;
    reference.dataset['slot'] = 'button';
    reference.style.cssText = 'position:absolute;visibility:hidden;left:-9999px;top:0;width:64px;height:64px';
    document.body.append(reference);
    const radius = Number.parseFloat(getComputedStyle(reference).borderTopLeftRadius);
    reference.remove();
    return radius;
  };
  /* The first class with one of the context's prefixes that matches, unprefixed, with the prefix it carried. */
  const active = (classes: readonly string[], matches: (token: string) => boolean): string | undefined => {
    for (const prefix of prefixes) {
      const found = classes.find((token) => token.startsWith(prefix) && matches(token.slice(prefix.length)));
      if (found !== undefined) {
        return found.slice(prefix.length);
      }
    }
    return undefined;
  };

  const mismatches: ButtonMismatch[] = [];
  type Report = (check: ButtonMismatch['check'], expected: number | string, actual: number | string) => void;
  const near = (actual: number, expected: number): boolean => Math.abs(actual - expected) <= tolerance;

  /* Height: the row's own class at every width, the growth's class where it applies. */
  const checkHeight = (button: HTMLElement, row: (typeof argument.rows)[string], report: Report): void => {
    const classes = [...button.classList];
    const token = active(classes, (candidate) => /^(?:h|size)-/.test(candidate));
    if (!classes.includes(row.heightClass) || token === undefined || !/^(?:h|size)-[\d(]/.test(token)) {
      return;
    }
    const box = button.getBoundingClientRect();
    const expected = token === row.heightClass ? row.height : length(token);
    if (!near(box.height, expected)) {
      report('height', expected, box.height);
    }
    if (row.icon && token.startsWith('size-') && !near(box.width, box.height)) {
      report('width', box.height, box.width);
    }
  };

  /* Radius: the row's radius where the Button still carries it and nothing more specific owns this context. */
  const checkRadius = (button: HTMLElement, radius: string | undefined, report: Report): void => {
    const classes = [...button.classList];
    const token = active(classes, (candidate) => candidate.startsWith('rounded-') || candidate === 'shape-round');
    if (radius === undefined || !classes.includes(radius) || token === undefined || token === 'shape-round') {
      return;
    }
    const expected = corner(token);
    const actual = Number.parseFloat(getComputedStyle(button).borderTopLeftRadius);
    if (!near(actual, expected)) {
      report('radius', expected, actual);
    }
  };

  /* Glyph: every icon the call site leaves unsized draws the Button's glyph. */
  const checkGlyph = (button: HTMLElement, report: Report): void => {
    const token = active([...button.classList], (candidate) => candidate.startsWith(glyphEscape));
    if (token === undefined) {
      report('table', 'a glyph class', 'none');
      return;
    }
    const expected = length(token.slice(glyphEscape.length));
    if (!argument.glyphs.includes(expected)) {
      report('table', argument.glyphs.join('|'), expected);
    }
    for (const svg of button.querySelectorAll('svg')) {
      const glyph = svg.getBoundingClientRect();
      if ((svg.getAttribute('class') ?? '').includes('size-') || glyph.width === 0) {
        continue;
      }
      if (!near(glyph.width, expected) || !near(glyph.height, expected)) {
        report('glyph', expected, `${glyph.width}×${glyph.height}`);
      }
    }
  };

  let checked = 0;
  for (const button of root.querySelectorAll<HTMLElement>('[data-slot="button"]')) {
    const size = button.dataset['size'] ?? 'default';
    const row = argument.rows[size];
    const box = button.getBoundingClientRect();
    if (row === undefined || box.width === 0 || box.height === 0 || getComputedStyle(button).visibility === 'hidden') {
      continue;
    }
    checked += 1;
    const label = (button.getAttribute('aria-label') ?? button.textContent).trim().slice(0, 40);
    const report: Report = (check, expected, actual) => {
      mismatches.push({ size, label, check, expected, actual });
    };
    checkHeight(button, row, report);
    checkRadius(button, argument.radii[size], report);
    checkGlyph(button, report);
  }
  return { checked, mismatches };
};
