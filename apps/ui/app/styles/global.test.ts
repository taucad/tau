import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { converter, parse, wcagContrast } from 'culori';
import { describe, expect, it } from 'vitest';

const tokenStyles = readFileSync(join(process.cwd(), '../../packages/ui/src/styles/tokens.css'), 'utf8');
const baseStyles = readFileSync(join(process.cwd(), '../../packages/ui/src/styles/base.css'), 'utf8');
const appStyles = readFileSync(join(process.cwd(), 'app/styles/global.css'), 'utf8');
const codeEditorStyles = readFileSync(
  join(process.cwd(), '../libs/editor-ui/src/components/code/code-editor.css'),
  'utf8',
);
const appStyleLinks = readFileSync(join(process.cwd(), 'app/styles/global.styles.ts'), 'utf8');
const syntaxStyles = readFileSync(join(process.cwd(), 'app/styles/syntax-highlight.css'), 'utf8');
const scrollShadowStyles = readFileSync(join(process.cwd(), 'app/styles/scroll-shadows.css'), 'utf8');
const globalStyles = `${tokenStyles}\n${appStyles}\n${scrollShadowStyles}`;

const structuralTokens = [
  '--background',
  '--foreground',
  '--muted',
  '--muted-foreground',
  '--secondary',
  '--secondary-foreground',
  '--neutral',
  '--neutral-foreground',
  '--accent',
  '--accent-foreground',
  '--border',
  '--input',
  '--popover',
  '--popover-foreground',
  '--card',
  '--card-foreground',
  '--sidebar-background',
  '--sidebar-foreground',
  '--sidebar-primary',
  '--sidebar-primary-foreground',
  '--sidebar-accent',
  '--sidebar-accent-foreground',
  '--sidebar-border',
] as const;

type TokenName = (typeof structuralTokens)[number] | `--${string}`;
type TokenMap = Record<TokenName, string>;

const readRuleBody = (selectorStart: number, styles = globalStyles): string => {
  const blockStart = styles.indexOf('{', selectorStart) + 1;
  const blockEnd = styles.indexOf('}', blockStart);

  expect(selectorStart).toBeGreaterThanOrEqual(0);
  expect(blockStart).toBeGreaterThan(0);
  expect(blockEnd).toBeGreaterThan(blockStart);

  return styles.slice(blockStart, blockEnd);
};

const readRuleStyle = (selectorStart: number, styles = globalStyles): CSSStyleDeclaration => {
  const { style } = document.createElement('div');

  style.cssText = readRuleBody(selectorStart, styles);

  return style;
};

const readRuleTokens = (selectorStart: number, styles = globalStyles): TokenMap => {
  const style = readRuleStyle(selectorStart, styles);

  return Object.fromEntries(
    Array.from({ length: style.length }, (_, index) => style.item(index))
      .filter((name) => name.startsWith('--'))
      .map((name) => [name, style.getPropertyValue(name).trim()]),
  ) as TokenMap;
};

const firstRoot = globalStyles.indexOf(':root');
const lightTokens = {
  ...readRuleTokens(tokenStyles.indexOf(':root'), tokenStyles),
  ...readRuleTokens(appStyles.indexOf(':root'), appStyles),
};
const darkOverride = {
  ...readRuleTokens(tokenStyles.indexOf(":root[class~='dark']"), tokenStyles),
  ...readRuleTokens(appStyles.indexOf(":root[class~='dark']"), appStyles),
};
const blackOverride = {
  ...readRuleTokens(tokenStyles.indexOf(":root[class~='black']"), tokenStyles),
  ...readRuleTokens(appStyles.indexOf(":root[class~='black']"), appStyles),
};
const highContrastOverride = {
  ...readRuleTokens(tokenStyles.indexOf(":root[class~='high-contrast']"), tokenStyles),
  ...readRuleTokens(appStyles.indexOf(":root[class~='high-contrast']"), appStyles),
};
const darkTokens = { ...lightTokens, ...darkOverride };
const blackTokens = { ...darkTokens, ...blackOverride };
const highContrastTokens = { ...darkTokens, ...highContrastOverride };
const tokenContrastStart = tokenStyles.indexOf('@media (prefers-contrast: more)');
const appContrastStart = appStyles.indexOf('@media (prefers-contrast: more)');
const contrastLightOverride = {
  ...readRuleTokens(tokenStyles.indexOf(':root', tokenContrastStart), tokenStyles),
  ...readRuleTokens(appStyles.indexOf(':root', appContrastStart), appStyles),
};
const contrastDarkOverride = {
  ...readRuleTokens(tokenStyles.indexOf(":root[class~='dark']", tokenContrastStart), tokenStyles),
  ...readRuleTokens(appStyles.indexOf(":root[class~='dark']", appContrastStart), appStyles),
};
const contrastBlackOverride = {
  ...readRuleTokens(tokenStyles.indexOf(":root[class~='black']", tokenContrastStart), tokenStyles),
};
const contrastLightTokens = { ...lightTokens, ...contrastLightOverride };
const contrastDarkTokens = { ...darkTokens, ...contrastLightOverride, ...contrastDarkOverride };
const contrastBlackTokens = {
  ...blackTokens,
  ...contrastLightOverride,
  ...contrastDarkOverride,
  ...contrastBlackOverride,
};
const cornerShapeSupports = '@supports (corner-shape: superellipse(1.5))';
const enhancedRadiusSupports = globalStyles.indexOf(cornerShapeSupports);
const enhancedRadiusRoot = globalStyles.indexOf(':root', enhancedRadiusSupports);
const firstBaseLayer = globalStyles.indexOf('@layer base');

const resolveValue = (value: string, tokens: TokenMap, depth = 0): string => {
  if (depth > 20) {
    throw new Error(`Circular color token reference: ${value}`);
  }

  return value.replaceAll(/var\((--[\w-]+)\)/g, (_match, name: TokenName) => {
    const referencedValue = tokens[name];

    if (!referencedValue) {
      throw new Error(`Unknown color token: ${name}`);
    }

    return resolveValue(referencedValue, tokens, depth + 1);
  });
};

const resolveToken = (name: TokenName, tokens: TokenMap): string => {
  const value = tokens[name];

  if (!value) {
    throw new Error(`Missing color token: ${name}`);
  }

  return resolveValue(value, tokens);
};

const toOklch = converter('oklch');

const parseToken = (name: TokenName, tokens: TokenMap) => {
  const color = parse(resolveToken(name, tokens));

  if (!color) {
    throw new Error(`Invalid color token: ${name}`);
  }

  return toOklch(color);
};

describe('global structural color tokens', () => {
  it('uses the neutral Codex-matched light sidebar surface, with text in the active row colour', () => {
    expect(resolveToken('--sidebar-background', lightTokens)).toBe('oklch(0.99 0 none)');
    expect(resolveToken('--sidebar-foreground', lightTokens)).toBe('oklch(0.16 0 none)');
    expect(resolveToken('--sidebar-foreground', lightTokens)).toBe(
      resolveToken('--sidebar-accent-foreground', lightTokens),
    );
  });

  it.each([
    ['light', lightTokens],
    ['dark', darkTokens],
    ['black', blackTokens],
    ['high contrast', highContrastTokens],
  ])('keeps every %s structural token achromatic', (_mode, tokens) => {
    for (const name of structuralTokens) {
      expect(parseToken(name, tokens).c, name).toBe(0);
    }
  });

  it.each([
    ['light', lightTokens],
    ['dark', darkTokens],
    ['black', blackTokens],
    ['high contrast', highContrastTokens],
  ])('meets WCAG AA for %s structural text pairs', (_mode, tokens) => {
    const pairs = [
      ['--foreground', '--background'],
      ['--muted-foreground', '--background'],
      ['--sidebar-foreground', '--sidebar-background'],
    ] as const;

    for (const [foreground, background] of pairs) {
      expect(
        wcagContrast(parseToken(foreground, tokens), parseToken(background, tokens)),
        `${foreground} on ${background}`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it.each([
    ['light', lightTokens],
    ['dark', darkTokens],
    ['black', blackTokens],
    ['high contrast', highContrastTokens],
  ])('keeps %s structural colors independent of the primary hue', (_mode, tokens) => {
    const redAccent = { ...tokens, '--hue-primary': '20deg' };
    const blueAccent = { ...tokens, '--hue-primary': '280deg' };

    for (const name of structuralTokens) {
      expect(resolveToken(name, redAccent), name).toBe(resolveToken(name, blueAccent));
      expect(parseToken(name, redAccent), name).toEqual(parseToken(name, blueAccent));
    }
  });

  it.each([
    ['light', lightTokens],
    ['dark', darkTokens],
    ['black', blackTokens],
    ['high contrast', highContrastTokens],
  ])('keeps primary action text readable in %s mode', (_mode, tokens) => {
    expect(
      wcagContrast(parseToken('--primary', tokens), parseToken('--primary-foreground', tokens)),
    ).toBeGreaterThanOrEqual(4.5);
  });

  it.each([
    ['light', lightTokens],
    ['dark', darkTokens],
    ['black', blackTokens],
    ['high contrast', highContrastTokens],
  ])('uses a light foreground on primary actions in %s mode', (_mode, tokens) => {
    expect(parseToken('--primary-foreground', tokens).l).toBeGreaterThanOrEqual(0.95);
  });

  it('maps the structural accent foreground into Tailwind', () => {
    expect(globalStyles).toContain('--color-accent-foreground: var(--accent-foreground);');
  });
});

describe('global focus ring token', () => {
  it.each([
    ['light', lightTokens],
    ['dark', darkTokens],
    ['black', blackTokens],
    ['high contrast', highContrastTokens],
  ])('uses one restrained interactive ring in %s mode', (_mode, tokens) => {
    const ring = parseToken('--ring', tokens);

    expect(ring.c).toBeCloseTo(0.08, 6);
    expect(ring.c).toBeGreaterThanOrEqual(0.05);
    expect(ring.c).toBeLessThanOrEqual(0.12);
    expect(resolveToken('--sidebar-ring', tokens)).toBe(resolveToken('--ring', tokens));
  });

  it.each([
    ['light', lightTokens],
    ['dark', darkTokens],
    ['black', blackTokens],
    ['high contrast', highContrastTokens],
  ])('keeps the %s ring visible across supported accent hues and control surfaces', (_mode, tokens) => {
    const surfaces = ['--background', '--sidebar-background', '--muted'] as const;

    for (let hue = 0; hue < 360; hue += 5) {
      const hueTokens = { ...tokens, '--hue-primary': `${hue.toString()}deg` };
      const ring = parseToken('--ring', hueTokens);

      for (const surface of surfaces) {
        expect(
          wcagContrast(ring, parseToken(surface, hueTokens)),
          `${hue.toString()}deg on ${surface}`,
        ).toBeGreaterThanOrEqual(3);
      }
    }
  });
});

describe('branch lane tokens', () => {
  const branchTokens = ['--branch-1', '--branch-2', '--branch-3', '--branch-4'] as const;

  it('should alias the chart palette by slot, blue and green first and purple left out', () => {
    expect(branchTokens.map((name) => lightTokens[name])).toEqual([
      'var(--chart-1)',
      'var(--chart-4)',
      'var(--chart-5)',
      'var(--chart-3)',
    ]);
  });

  it.each([
    ['light', lightTokens],
    ['dark', darkTokens],
    ['black', blackTokens],
    ['high contrast', highContrastTokens],
    ['preferred light', contrastLightTokens],
    ['preferred dark', contrastDarkTokens],
    ['preferred black', contrastBlackTokens],
  ])('should keep every lane at 3:1 on the pane in %s mode', (_mode, tokens) => {
    /* The History pane is `bg-background` under a `bg-sidebar/50` content fill: both ends of that blend. */
    for (const surface of ['--background', '--sidebar-background'] as const) {
      for (const name of branchTokens) {
        expect(
          wcagContrast(parseToken(name, tokens), parseToken(surface, tokens)),
          `${name} on ${surface}`,
        ).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it('should map the lane tokens into Tailwind', () => {
    for (const name of branchTokens) {
      expect(tokenStyles).toContain(`--color-${name.slice(2)}: var(${name});`);
    }
  });
});

describe('running viewer tool glyph token', () => {
  it.each([
    ['light', lightTokens],
    ['dark', darkTokens],
    ['black', blackTokens],
    ['high contrast', highContrastTokens],
    ['preferred light', contrastLightTokens],
    ['preferred dark', contrastDarkTokens],
    ['preferred black', contrastBlackTokens],
  ])('should keep the glyph at 3:1 on its surfaces for every hue in %s mode', (_mode, tokens) => {
    for (let hue = 0; hue < 360; hue += 5) {
      const hueTokens = { ...tokens, '--hue-primary': `${hue.toString()}deg` };

      for (const surface of ['--accent', '--sidebar-background'] as const) {
        expect(
          wcagContrast(parseToken('--viewer-tool-active', hueTokens), parseToken(surface, hueTokens)),
          `${hue.toString()}deg on ${surface}`,
        ).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it('should map the glyph token into Tailwind', () => {
    expect(appStyles).toContain('--color-viewer-tool-active: var(--viewer-tool-active);');
  });
});

describe('comment number badge tokens', () => {
  it.each([
    ['light', lightTokens],
    ['dark', darkTokens],
    ['black', blackTokens],
    ['high contrast', highContrastTokens],
    ['preferred light', contrastLightTokens],
    ['preferred dark', contrastDarkTokens],
    ['preferred black', contrastBlackTokens],
  ])(
    'should keep the numeral at 4.5:1 on the badge and on the surfaces a badge sits on in %s mode',
    (_mode, tokens) => {
      for (const surface of ['--markup-badge', '--background', '--muted', '--popover'] as const) {
        expect(
          wcagContrast(parseToken('--markup-badge-foreground', tokens), parseToken(surface, tokens)),
          surface,
        ).toBeGreaterThanOrEqual(4.5);
      }
    },
  );

  it('should take both tones from the lightness scale, so no theme authors its own', () => {
    expect(lightTokens['--markup-badge']).toBe('oklch(var(--l-surface) 0.04 345deg)');
    expect(lightTokens['--markup-badge-foreground']).toBe('oklch(var(--l-emphasized) 0.2 345deg)');
    for (const override of [
      darkOverride,
      blackOverride,
      highContrastOverride,
      contrastLightOverride,
      contrastDarkOverride,
    ]) {
      expect(override['--markup-badge']).toBeUndefined();
      expect(override['--markup-badge-foreground']).toBeUndefined();
    }
  });

  it('should map the badge tokens into Tailwind', () => {
    expect(appStyles).toContain('--color-markup-badge: var(--markup-badge);');
    expect(appStyles).toContain('--color-markup-badge-foreground: var(--markup-badge-foreground);');
  });
});

describe('action cursor contract', () => {
  it('defaults actions to the platform cursor and exposes one opt-in utility', () => {
    expect(lightTokens).toMatchObject({ '--cursor-action': 'default' });

    const enabled = readRuleStyle(tokenStyles.indexOf(":root[data-pointer-cursors='true']"), tokenStyles);
    const utility = readRuleStyle(tokenStyles.indexOf('@utility cursor-action'), tokenStyles);

    expect(enabled.getPropertyValue('--cursor-action').trim()).toBe('pointer');
    expect(utility.cursor).toBe('var(--cursor-action)');
  });

  it('applies the preference to enabled actions and scoped sidebar navigation', () => {
    expect(tokenStyles).toContain("[role='button']");
    expect(tokenStyles).toContain("[role='menuitem']");
    expect(tokenStyles).toContain("[role='switch']");
    expect(tokenStyles).toContain(':not(:any-link)');
    expect(tokenStyles).toContain(":not([aria-disabled='true'])");
    expect(tokenStyles).toContain(":not([data-disabled='true'])");
    expect(tokenStyles).toContain("[data-slot='sidebar'] :any-link");
    expect(tokenStyles).toContain('cursor: var(--cursor-action);');
  });

  it('blocks dependency pointer utilities and adapts vendor actions to the shared token', () => {
    const legacyUtility = ['cursor', 'pointer'].join('-');
    expect(tokenStyles).toContain(`@source not inline('${legacyUtility}');`);
    expect(tokenStyles).toContain("svg[id^='mermaid-'] .clickable");
    expect(appStyles).not.toContain("@import 'dockview-react/dist/styles/dockview.css'");
    expect(appStyleLinks).not.toContain('dockview');
    expect(appStyleLinks.indexOf('precedence: vendorStylesheetPrecedence')).toBeLessThan(
      appStyleLinks.indexOf('precedence: appStylesheetPrecedence'),
    );
    expect(appStyles).toContain('.dockview-theme-tau');
    expect(appStyles).toContain('cursor: var(--cursor-action) !important;');
    expect(appStyles).not.toContain('.editor-container .cm-tooltip-autocomplete li');
    expect(codeEditorStyles).toContain('.cm-editor .cm-tooltip-autocomplete li');
    expect(codeEditorStyles).toContain('.cm-editor .cm-tooltip button');
    expect(appStyles).toContain("@import './syntax-highlight.css';");
    expect(syntaxStyles).toContain('--cm-keyword: oklch(77.882% 0.1293 21.59);');
    expect(codeEditorStyles).not.toMatch(/--cm-keyword:/u);
    expect(appStyles).toContain('[data-sonner-toast] [data-button]');
    expect(appStyles).toContain('#profiler-toggle');
  });

  it("gives the Terminal the editor theme's 16 ANSI colours in light and dark", () => {
    const block = (selector: RegExp): string => syntaxStyles.match(selector)?.[1] ?? '';
    const ansi = (css: string): Map<string, string> =>
      new Map([...css.matchAll(/--terminal-ansi-([a-z-]+):\s*([^;]+);/gu)].map((match) => [match[1]!, match[2]!]));
    const names = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'];
    for (const css of [block(/:root \{([^}]*)\}/u), block(/\.dark \{([^}]*)\}/u)]) {
      const colours = ansi(css);
      expect([...colours.keys()].toSorted()).toEqual([...names, ...names.map((name) => `bright-${name}`)].toSorted());
      for (const name of names) {
        expect(parse(colours.get(name)!)).toBeDefined();
        expect(colours.get(`bright-${name}`)).not.toBe(colours.get(name));
      }
    }
    /* Red is the editor's keyword red, in both themes. */
    for (const css of [block(/:root \{([^}]*)\}/u), block(/\.dark \{([^}]*)\}/u)]) {
      const hue = (value: string | undefined): number | undefined => toOklch(parse(value ?? ''))?.h;
      expect(hue(ansi(css).get('red'))).toBeCloseTo(hue(/--cm-keyword:\s*([^;]+);/u.exec(css)?.[1]) ?? Number.NaN, 0);
    }
  });
});

describe('increased contrast palettes', () => {
  const contrastThemes = [
    ['explicit dark', highContrastTokens],
    ['preferred light', contrastLightTokens],
    ['preferred dark', contrastDarkTokens],
    ['preferred black', contrastBlackTokens],
  ] as const;

  it.each(contrastThemes)('keeps primary and muted text highly readable in %s mode', (_mode, tokens) => {
    expect(wcagContrast(parseToken('--foreground', tokens), parseToken('--background', tokens))).toBeGreaterThanOrEqual(
      7,
    );

    for (const surface of ['--background', '--muted', '--card', '--sidebar-background'] as const) {
      expect(
        wcagContrast(parseToken('--muted-foreground', tokens), parseToken(surface, tokens)),
        `--muted-foreground on ${surface}`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it.each(contrastThemes)('keeps structural boundaries visible in %s mode', (_mode, tokens) => {
    for (const [boundary, surface] of [
      ['--border', '--background'],
      ['--input', '--background'],
      ['--sidebar-border', '--sidebar-background'],
    ] as const) {
      expect(
        wcagContrast(parseToken(boundary, tokens), parseToken(surface, tokens)),
        `${boundary} against ${surface}`,
      ).toBeGreaterThanOrEqual(3);
    }
  });

  it.each(contrastThemes)('keeps primary actions and focus rings visible for every hue in %s mode', (_mode, tokens) => {
    for (let hue = 0; hue < 360; hue += 5) {
      const hueTokens = { ...tokens, '--hue-primary': `${hue.toString()}deg` };

      expect(
        wcagContrast(parseToken('--primary', hueTokens), parseToken('--primary-foreground', hueTokens)),
        `primary at ${hue.toString()}deg`,
      ).toBeGreaterThanOrEqual(4.5);

      for (const surface of ['--background', '--sidebar-background', '--muted'] as const) {
        expect(
          wcagContrast(parseToken('--ring', hueTokens), parseToken(surface, hueTokens)),
          `ring at ${hue.toString()}deg on ${surface}`,
        ).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it.each(contrastThemes)('keeps diagram boundaries visible in %s mode', (_mode, tokens) => {
    for (const [boundary, surface] of [
      ['--diagram-node-border', '--diagram-node'],
      ['--diagram-cluster-border', '--diagram-cluster'],
      ['--diagram-line', '--background'],
    ] as const) {
      expect(
        wcagContrast(parseToken(boundary, tokens), parseToken(surface, tokens)),
        `${boundary} against ${surface}`,
      ).toBeGreaterThanOrEqual(3);
    }
  });

  it('preserves the pure-black canvas when contrast is preferred', () => {
    expect(resolveToken('--background', contrastBlackTokens)).toBe('oklch(0 0 none)');
  });
});

describe('global corner shape', () => {
  it('progressively enhances existing radii while preserving full-round shapes', () => {
    expect(globalStyles).not.toContain('@utility rounded-*');

    const supportsStart = globalStyles.indexOf(cornerShapeSupports, firstBaseLayer);
    const squircleStart = globalStyles.indexOf(':where(*)', supportsStart);
    const fullRoundStart = globalStyles.indexOf(":where([class*='rounded-full'])", supportsStart);

    expect(supportsStart).toBeGreaterThan(firstBaseLayer);
    expect(squircleStart).toBeGreaterThan(supportsStart);
    expect(fullRoundStart).toBeGreaterThan(squircleStart);
    expect(readRuleBody(squircleStart).trim()).toBe('corner-shape: superellipse(1.5);');
    expect(readRuleBody(fullRoundStart).trim()).toBe('corner-shape: round;');
  });

  it('keeps the established radius hierarchy', () => {
    expect(lightTokens).toMatchObject({
      '--radius-xs': '0.4375rem',
      '--radius-sm': 'calc(var(--radius-xs) + 0.125rem)',
      '--radius-md': 'calc(var(--radius-sm) + 0.125rem)',
      '--radius-lg': 'calc(var(--radius-md) + 0.125rem)',
      '--radius-xl': 'calc(var(--radius-lg) + 0.25rem)',
      '--radius-2xl': 'calc(var(--radius-xl) + 0.25rem)',
      '--radius-3xl': 'calc(var(--radius-2xl) + 0.5rem)',
      '--radius-4xl': 'calc(var(--radius-3xl) + 0.5rem)',
    });
  });

  it('compensates the radius scale only when native superellipses are supported', () => {
    expect(enhancedRadiusSupports).toBeGreaterThan(firstRoot);
    expect(enhancedRadiusSupports).toBeLessThan(firstBaseLayer);
    expect(enhancedRadiusRoot).toBeGreaterThan(enhancedRadiusSupports);
    expect(enhancedRadiusRoot).toBeLessThan(firstBaseLayer);
    expect(readRuleTokens(enhancedRadiusRoot)).toMatchObject({
      '--radius-xs': '0.59375rem',
      '--radius-sm': '0.75rem',
      '--radius-md': '0.9375rem',
      '--radius-lg': '1.09375rem',
      '--radius-xl': '1.4375rem',
      '--radius-2xl': '1.78125rem',
      '--radius-3xl': '2.4375rem',
      '--radius-4xl': '3.125rem',
    });
  });
});

describe('scroll fades', () => {
  it('uses the workbench fade globally', () => {
    const scrollFadeStart = globalStyles.indexOf(':root', globalStyles.indexOf('/* START SCROLL SHADOWS */'));

    expect(readRuleTokens(scrollFadeStart)).toMatchObject({
      '--scroll-fade-size': '28px',
      '--scroll-fade-end': 'transparent',
    });
  });

  it('spells out the auto duration so minification cannot pin scroll fades', () => {
    for (const utility of ['scroll-shadows-x', 'scroll-shadows-y', 'scroll-shadows']) {
      const body = readRuleBody(globalStyles.indexOf(`@utility ${utility} {`));
      const animations = /\banimation:([^;]+);/.exec(body)?.[1]?.split(',') ?? [];

      expect(animations.length).toBeGreaterThan(0);
      expect(animations.every((animation) => animation.trim().startsWith('auto '))).toBe(true);
    }
  });

  it('provides a static CSS-only inline-end fade', () => {
    const style = readRuleStyle(globalStyles.indexOf('@utility scroll-shadow-right'));

    expect(style.getPropertyValue('mask-image')).toBe(
      'linear-gradient(to right, black, black calc(100% - var(--scroll-fade-size)), var(--scroll-fade-end))',
    );
    expect(style.getPropertyValue('animation')).toBe('');
  });
});

describe('focus outline fallback', () => {
  it('delegates focus geometry to the shared utility', () => {
    const fallback = baseStyles.slice(
      baseStyles.indexOf(':where(a, button, input, select, textarea, summary, [tabindex]):focus-visible'),
    );

    expect(appStyles).toContain("@import '@taucad/ui/styles/base.css';");
    expect(fallback.slice(0, fallback.indexOf('}'))).toContain('@apply focus-outline;');
    expect(`${baseStyles}\n${appStyles}`).not.toContain('focus-visible:outline-primary');
  });

  it('routes every app focus indicator through the utility', () => {
    const sources = globSync('app/**/*.{ts,tsx}', { exclude: (name) => /\.test\.tsx?$/.test(name) });
    const restatedGeometry =
      /[^\s"'`]*focus[a-z-]*]?:(?:ring-\d|ring-ring|ring-inset|ring-offset-\d|outline-\d|outline-solid|outline-ring|outline-sidebar-ring|-?outline-offset-\d)/g;
    const offenders = sources.flatMap((name) =>
      [...readFileSync(name, 'utf8').matchAll(restatedGeometry)].map((match) => `${name}: ${match[0]}`),
    );

    expect(offenders).toEqual([]);
  });
});

describe('installed root height', () => {
  const installedQuery = '@media (display-mode: standalone), (display-mode: fullscreen) {';
  const rootDeclaration = 'min-height: min(100lvh, calc(100% + env(safe-area-inset-top, 0px)));';
  const withoutComments = (css: string): string => css.replaceAll(/\/\*[\s\S]*?\*\//gu, '');
  const blockDepthAt = (css: string, index: number): number => {
    const before = css.slice(0, index);
    return (before.match(/\{/gu)?.length ?? 0) - (before.match(/\}/gu)?.length ?? 0);
  };

  it('lengthens the root by the top inset, capped at the large viewport, in installed display modes only', () => {
    const styles = withoutComments(appStyles);
    const queryStart = styles.indexOf(installedQuery);
    const htmlStart = styles.indexOf('html {', queryStart);

    expect(queryStart).toBeGreaterThan(styles.indexOf('@layer base'));
    /* Outside any layer, as measured on the device: a layered rule would lose to unlayered utilities. */
    expect(blockDepthAt(styles, queryStart)).toBe(0);
    expect(htmlStart).toBeGreaterThan(queryStart);
    expect(blockDepthAt(styles, htmlStart)).toBe(1);
    expect(readRuleBody(htmlStart, styles).trim()).toBe(rootDeclaration);
    expect(styles.split(installedQuery)).toHaveLength(2);
  });

  it('scopes nothing else to the installed display mode and sets the root height nowhere else', () => {
    const repositoryRoot = join(process.cwd(), '../..');
    const styleSheets = ['apps/ui/app/**/*.css', 'packages/ui/src/**/*.css', 'apps/libs/*/src/**/*.css'].flatMap(
      (pattern) => globSync(pattern, { cwd: repositoryRoot }),
    );
    const occurrences = (pattern: RegExp): string[] =>
      styleSheets.flatMap((file) =>
        [...withoutComments(readFileSync(join(repositoryRoot, file), 'utf8')).matchAll(pattern)].map(() => file),
      );

    expect(occurrences(/display-mode: (?:standalone|fullscreen|minimal-ui)/gu)).toEqual([
      'apps/ui/app/styles/global.css',
      'apps/ui/app/styles/global.css',
    ]);
    /* The one browser-tab rule rests the phone composer just above the toolbar (operator, 2026-12-11). */
    expect(occurrences(/display-mode: browser/gu)).toEqual(['apps/ui/app/styles/global.css']);
    expect(withoutComments(appStyles)).toMatch(
      /@media \(display-mode: browser\) \{\s*:root \{\s*--composer-floor: 1px;\s*\}\s*\}/u,
    );
    expect(occurrences(/safe-area-inset-top, 0px\)\)\)/gu)).toEqual(['apps/ui/app/styles/global.css']);
  });
});
