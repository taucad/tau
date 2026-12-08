import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen } from '@testing-library/react';
import { interpolate, wcagContrast } from 'culori';
import type { Color } from 'culori';
import { describe, expect, it } from 'vitest';
import { Button, buttonVariants } from '#components/button.js';
import { ControlSurface } from '#components/control-surface.js';
import { nestedActionClass, nestedActionVariants } from '#components/nested-action.variants.js';
import { Badge } from '#components/badge.js';
import { cn } from '#utils/cn.js';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from '#components/alert-dialog.js';

/*
 * The jsdom environment neither compiles Tailwind nor resolves `var()`, and this package has no
 * browser runner, so the ring and the fill are resolved from the declarations in `tokens.css`,
 * cascaded the way the theme script applies them (`black` and `high-contrast` also carry `dark`).
 */
const tokenStyles = readFileSync(join(import.meta.dirname, '../styles/tokens.css'), 'utf8').replaceAll(
  /\/\*[\S\s]*?\*\//g,
  '',
);

type Declarations = Record<string, string>;

/** The declarations of the first block opened after `selector`, up to its first nested block. */
const block = (selector: string): Declarations => {
  const start = tokenStyles.indexOf(selector);
  expect(start, selector).toBeGreaterThan(-1);
  const open = tokenStyles.indexOf('{', start) + 1;
  const body = tokenStyles.slice(open, tokenStyles.slice(open).search(/[{}]/) + open);

  return Object.fromEntries(
    [...body.matchAll(/([\w-]+):\s*([^;]+);/g)].map(([, name, value]): [string, string] => [name!, value!.trim()]),
  );
};

const light = block(':root {');
const dark = { ...light, ...block(":root[class~='dark']") };
const themes = {
  light,
  dark,
  black: { ...dark, ...block(":root[class~='black']") },
  'high contrast': { ...dark, ...block(":root[class~='high-contrast']") },
};

/* What the `primary-action` utility declares on the button itself, ahead of its hover block. */
const primaryAction = block('@utility primary-action');

const resolve = (value: string, tokens: Declarations): string =>
  value.replaceAll(/var\((--[\w-]+)\)/g, (_match, name: string) => {
    const reference = tokens[name];
    if (reference === undefined) {
      throw new Error(`Unknown token ${name}`);
    }
    return resolve(reference, tokens);
  });

/** Every colour the fill paints: the base colour and each stop of the sheen gradient. */
const fillStops = (tokens: Declarations): Array<string | Color> => {
  const paint = resolve(`${primaryAction['background-color']} ${primaryAction['background-image']}`, tokens);

  return [...paint.matchAll(/color-mix\(in oklch, (\w+) (\d+)%, (oklch\([^)]*\))\)|oklch\([^)]*\)/g)].map(
    ([stop, mixWith, percent, base]) =>
      mixWith === undefined ? stop : interpolate([mixWith, base!], 'oklch')(1 - Number(percent) / 100),
  );
};

describe('Button default variant focus ring', () => {
  it('paints its focus outline on the primary-action fill', () => {
    render(<Button>Save model</Button>);

    expect(screen.getByRole('button', { name: 'Save model' })).toHaveClass(
      'primary-action',
      'focus-visible:focus-outline',
    );
  });

  it.each(Object.entries(themes))('keeps the %s ring at 3:1 against every fill stop', (_theme, tokens) => {
    const ring = resolve({ ...tokens, ...primaryAction }['--focus-outline-color']!, tokens);
    const stops = fillStops(tokens);

    expect(stops.length).toBeGreaterThan(0);
    for (const stop of stops) {
      expect(wcagContrast(ring, stop), `${ring} on ${JSON.stringify(stop)}`).toBeGreaterThanOrEqual(3);
    }
  });
});

describe('destructive controls', () => {
  it('should remove inherited primary sheen and use the shared focus color', () => {
    expect(block('@utility destructive-action')).toMatchObject({
      '--focus-outline-color': 'var(--destructive-foreground)',
      'background-image': 'none',
    });
  });

  it('should share a quiet red surface and foreground across buttons and badges', () => {
    render(
      <>
        <Button variant='destructive'>Delete all</Button>
        <Badge variant='destructive'>Failed</Badge>
      </>,
    );

    for (const control of [screen.getByRole('button', { name: 'Delete all' }), screen.getByText('Failed')]) {
      expect(control).toHaveClass('bg-destructive-surface', 'text-destructive-foreground');
      expect(control).not.toHaveClass('bg-destructive', 'text-white');
    }
    expect(screen.getByRole('button', { name: 'Delete all' })).toHaveClass('hover:bg-destructive-hover');
    expect(screen.getByText('Failed')).toHaveClass('[a&]:hover:bg-destructive-hover');
  });

  it('should preserve the destructive treatment when a confirmation composes primary button classes', () => {
    render(
      <AlertDialog open>
        <AlertDialogContent>
          <AlertDialogTitle>Delete permanently?</AlertDialogTitle>
          <AlertDialogDescription>This action cannot be undone.</AlertDialogDescription>
          <AlertDialogAction className={buttonVariants({ variant: 'destructive' })}>Delete</AlertDialogAction>
        </AlertDialogContent>
      </AlertDialog>,
    );

    expect(screen.getByRole('button', { name: 'Delete' })).toHaveClass(
      'destructive-action',
      'bg-destructive-surface',
      'text-destructive-foreground',
      'focus-visible:focus-outline',
    );
  });
});

describe('Button nested variant', () => {
  it('should carry the nested-action hover and keyboard treatment for an action inside a row', () => {
    render(
      <Button variant='nested' size='icon-xs' aria-label='Hide part'>
        <svg aria-hidden />
      </Button>,
    );

    const button = screen.getByRole('button', { name: 'Hide part' });

    expect(button).toHaveClass(
      'text-muted-foreground',
      'hover:bg-nested-action-hover',
      'dark:hover:bg-nested-action-hover',
      'focus-visible:bg-nested-action-hover',
      'focus-visible:focus-outline',
      'disabled:opacity-50',
      'size-6',
      "[&_svg:not([class*='size-'])]:size-3.5",
    );
    expect(button).not.toHaveClass("[&_svg:not([class*='size-'])]:size-3");
  });
});

describe('Button icon-2xs size', () => {
  it('should be a 16 px toggle that grows to the 24 px touch floor', () => {
    render(
      <Button variant='nested' size='icon-2xs' aria-label='Expand children'>
        <svg aria-hidden />
      </Button>,
    );

    expect(screen.getByRole('button', { name: 'Expand children' })).toHaveClass(
      'size-4',
      'pointer-coarse:size-6',
      "[&_svg:not([class*='size-'])]:size-3",
    );
  });
});

describe('Button inline size', () => {
  it('should inherit the sentence text and drop the control height and padding', () => {
    render(
      <Button variant='ghost' size='inline'>
        Retry
      </Button>,
    );

    const button = screen.getByRole('button', { name: 'Retry' });

    expect(button).toHaveClass(
      'h-auto',
      'p-0',
      'text-[length:inherit]',
      'font-[weight:inherit]',
      'leading-[inherit]',
      'whitespace-normal',
      'pointer-coarse:min-h-6',
    );
    expect(button).not.toHaveClass('h-8', 'px-4', 'text-sm', 'font-medium', 'whitespace-nowrap');
  });

  it('should always underline an inline link the same way', () => {
    render(
      <Button variant='link' size='inline'>
        Settings
      </Button>,
    );

    const link = screen.getByRole('button', { name: 'Settings' });

    expect(link).toHaveClass('underline', 'underline-offset-2');
    expect(link).not.toHaveClass('underline-offset-4');
  });
});

describe('Button phone surfaces', () => {
  const variants = ['default', 'inverse', 'destructive', 'outline', 'secondary', 'neutral', 'ghost', 'muted'] as const;
  const sizes = ['default', 'sm', 'dense', 'icon', 'icon-sm', 'icon-xs'] as const;
  const surfaces = ['chrome', 'floating', 'card', 'toolbar', 'content'] as const;
  const classes = (value: string): Set<string> => new Set(value.split(/\s+/).filter(Boolean));

  it.each(variants.flatMap((variant) => sizes.map((size) => [variant, size] as const)))(
    'should add only phone-width or coarse-pointer classes to a %s %s button on any surface',
    (variant, size) => {
      const desktop = classes(buttonVariants({ variant, size }));
      for (const surface of surfaces) {
        for (const controlSize of [undefined, 'chrome', 'control'] as const) {
          const added = [...classes(buttonVariants({ variant, size, surface, controlSize }))].filter(
            (name) => !desktop.has(name),
          );

          expect(
            added.filter((name) => !name.startsWith('max-md:') && !name.startsWith('pointer-coarse:')),
            `${surface} ${controlSize ?? ''}`,
          ).toEqual([]);
        }
      }
    },
  );

  it('should never draw a round shape with a width-prefixed rounded-full', () => {
    for (const surface of surfaces) {
      expect(buttonVariants({ variant: 'outline', size: 'icon', surface })).not.toMatch(/\S+:rounded-full/);
    }
  });

  it('should draw the round shape with shape-round alone', () => {
    const value = cn(buttonVariants({ variant: 'outline', size: 'sm', shape: 'round' }));

    expect(value).toContain('shape-round');
    expect(value).not.toMatch(/(?:^|\s)rounded-/);
  });

  it.each([
    [{ size: 'sm' }, 'max-md:h-(--chrome-size)', 'chrome'],
    [{ size: 'sm' }, 'max-md:h-(--control-size)', 'control'],
    [{ size: 'icon' }, 'max-md:size-(--chrome-size)', 'chrome'],
    [{ size: 'icon' }, 'max-md:size-(--control-size)', 'control'],
  ] as const)('should draw a %o button at the %s height for %s', (size, height, controlSize) => {
    expect(
      buttonVariants({
        variant: 'outline',
        ...size,
        surface: 'chrome',
        controlSize,
      }),
    ).toContain(height);
  });

  it('should draw a control on a surface at the 36px control size unless told otherwise', () => {
    expect(buttonVariants({ variant: 'outline', size: 'sm', surface: 'floating' })).toContain(
      'max-md:h-(--control-size)',
    );
    expect(buttonVariants({ variant: 'outline', size: 'sm', surface: 'content' })).toContain('max-md:h-6');
  });

  it('should add no phone classes without a surface', () => {
    expect(buttonVariants({ variant: 'outline', size: 'sm' })).not.toMatch(/max-md:h-|max-md:shape-round/);
  });

  it('should take its surface and control size from the nearest ControlSurface', () => {
    render(
      <ControlSurface surface='chrome' controlSize='chrome'>
        <Button variant='outline' size='icon' aria-label='Close'>
          <svg aria-hidden />
        </Button>
      </ControlSurface>,
    );

    expect(screen.getByRole('button', { name: 'Close' })).toHaveClass(
      'max-md:size-(--chrome-size)',
      'max-md:shape-round',
      'max-md:bg-background',
    );
  });

  it('should let the props of a control win over its ControlSurface', () => {
    render(
      <ControlSurface surface='chrome' controlSize='chrome'>
        <Button variant='outline' size='sm' surface='toolbar' controlSize='control'>
          Filter
        </Button>
        <Button variant='outline' size='sm' surface='none'>
          Plain
        </Button>
      </ControlSurface>,
    );

    const filter = screen.getByRole('button', { name: 'Filter' });
    expect(filter).toHaveClass('max-md:h-(--control-size)', 'max-md:bg-transparent');
    expect(filter).not.toHaveClass('max-md:h-(--chrome-size)');
    expect(screen.getByRole('button', { name: 'Plain' }).className).not.toMatch(/max-md:h-|max-md:shape-round/);
  });

  it('should reset the surface inside an overlay nested in a surface', () => {
    render(
      <ControlSurface surface='chrome' controlSize='chrome'>
        <ControlSurface surface={undefined}>
          <Button variant='outline' size='sm'>
            Inside
          </Button>
        </ControlSurface>
      </ControlSurface>,
    );

    expect(screen.getByRole('button', { name: 'Inside' }).className).not.toMatch(/max-md:(?:h-|shape-round|bg-)/);
  });

  it('should compose the touch target on every button', () => {
    render(<Button variant='link'>Docs</Button>);

    expect(screen.getByRole('button', { name: 'Docs' })).toHaveClass('touch-target');
  });
});

describe('Button size table', () => {
  const glyphOf = {
    xs: "[&_svg:not([class*='size-'])]:size-3",
    sm: "[&_svg:not([class*='size-'])]:size-3.5",
    md: "[&_svg:not([class*='size-'])]:size-4",
    lg: "[&_svg:not([class*='size-'])]:size-5",
  } as const;
  const table = [
    { size: 'xs', box: ['h-6', 'px-2', 'text-xs'], glyph: 'md', radius: 'rounded-xs' },
    { size: 'dense', box: ['h-7', 'px-2', 'text-xs'], glyph: 'md', radius: 'rounded-sm' },
    { size: 'sm', box: ['h-8', 'px-3', 'text-xs'], glyph: 'md', radius: 'rounded-md' },
    { size: 'default', box: ['h-8', 'px-4'], glyph: 'md', radius: 'rounded-md' },
    { size: 'lg', box: ['h-10', 'px-8'], glyph: 'md', radius: 'rounded-lg' },
    { size: 'icon-2xs', box: ['size-4', 'pointer-coarse:size-6'], glyph: 'xs', radius: 'rounded-2xs' },
    { size: 'icon-xs', box: ['size-6'], glyph: 'xs', radius: 'rounded-xs' },
    { size: 'icon-dense', box: ['size-7'], glyph: 'md', radius: 'rounded-sm' },
    { size: 'icon', box: ['size-8'], glyph: 'md', radius: 'rounded-md' },
    { size: 'icon-lg', box: ['size-10'], glyph: 'md', radius: 'rounded-lg' },
    { size: 'inline', box: ['h-auto', 'p-0'], glyph: 'md', radius: 'rounded-sm' },
    { size: 'text', box: ['h-auto', 'p-0'], glyph: 'md', radius: 'rounded-sm' },
  ] as const;

  it.each(table)('should draw $size with its box, its glyph and its radius', ({ size, box, glyph, radius }) => {
    const value = buttonVariants({ variant: 'ghost', size });
    const names = value.split(' ');

    expect(names).toEqual(expect.arrayContaining([...box, glyphOf[glyph], radius]));
    expect(names.filter((name) => name.startsWith('rounded-'))).toEqual([radius]);
    expect(names.filter((name) => name.startsWith("[&_svg:not([class*='size-'])]:"))).toEqual([glyphOf[glyph]]);
  });

  it('should round a 16px toggle one step up where a coarse pointer grows it to 24px', () => {
    expect(buttonVariants({ size: 'icon-2xs' })).toContain('pointer-coarse:rounded-xs');
  });

  it('should keep icon-sm as a deprecated alias of icon-dense', () => {
    expect(buttonVariants({ variant: 'ghost', size: 'icon-sm' })).toBe(
      buttonVariants({ variant: 'ghost', size: 'icon-dense' }),
    );

    render(
      <Button variant='ghost' size='icon-sm' aria-label='Pin'>
        <svg aria-hidden />
      </Button>,
    );

    expect(screen.getByRole('button', { name: 'Pin' })).toHaveAttribute('data-size', 'icon-dense');
  });

  it("should keep touch and icon-touch drawing 44px at today's radius", () => {
    expect(buttonVariants({ size: 'touch' }).split(' ')).toEqual(expect.arrayContaining(['h-11', 'rounded-md']));
    expect(buttonVariants({ size: 'icon-touch' }).split(' ')).toEqual(
      expect.arrayContaining(['size-11', 'rounded-md']),
    );
  });

  it('should name its size and variant on the element', () => {
    render(
      <>
        <Button>Save</Button>
        <Button variant='outline' size='dense'>
          Columns
        </Button>
      </>,
    );

    expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute('data-size', 'default');
    expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute('data-variant', 'default');
    expect(screen.getByRole('button', { name: 'Columns' })).toHaveAttribute('data-size', 'dense');
    expect(screen.getByRole('button', { name: 'Columns' })).toHaveAttribute('data-variant', 'outline');
  });

  it("should replace the size's glyph with glyph, and forward neither glyph nor grow to the element", () => {
    render(
      <Button variant='ghost' size='icon-xs' glyph='lg' grow='touch' aria-label='New chat'>
        <svg aria-hidden />
      </Button>,
    );

    const button = screen.getByRole('button', { name: 'New chat' });
    expect(button).toHaveClass(glyphOf.lg);
    expect(button).not.toHaveClass(glyphOf.xs);
    expect(button).not.toHaveAttribute('glyph');
    expect(button).not.toHaveAttribute('grow');
  });

  it('should let a call site radius replace the table radius', () => {
    expect(cn(buttonVariants({ size: 'xs', className: 'rounded-none' })).split(' ')).not.toContain('rounded-xs');
  });
});

describe('Button radius owners', () => {
  const sizes = [
    'xs',
    'dense',
    'sm',
    'default',
    'lg',
    'icon-2xs',
    'icon-xs',
    'icon-dense',
    'icon',
    'icon-lg',
    'inline',
    'text',
    'icon-sm',
    'touch',
    'icon-touch',
  ] as const;
  const contexts = new Set(['', 'pointer-coarse:', 'max-md:', 'md:pointer-coarse:']);

  /** Each radius class (`rounded-*` or `shape-round`) grouped by its variant prefix. */
  const radiusOwners = (value: string): Map<string, string[]> => {
    const owners = new Map<string, string[]>();
    for (const name of value.split(/\s+/)) {
      const match = /^((?:[\w-]+:)*)(rounded-[\w-]+|shape-round)$/.exec(name);
      if (match) {
        owners.set(match[1]!, [...(owners.get(match[1]!) ?? []), match[2]!]);
      }
    }
    return owners;
  };

  /** Every combination of the axes, as one row per combination. */
  const product = <Row extends Record<string, unknown>>(axes: {
    [Key in keyof Row]: ReadonlyArray<Row[Key]>;
  }): Row[] => {
    let rows: Array<Record<string, unknown>> = [{}];
    for (const [key, values] of Object.entries(axes) as Array<[string, readonly unknown[]]>) {
      rows = rows.flatMap((row) => values.map((value) => ({ ...row, [key]: value })));
    }
    return rows as Row[];
  };

  const combinations = product<{
    variant: 'ghost' | 'nested' | 'link';
    size: (typeof sizes)[number];
    shape: 'round' | undefined;
    surface: 'none' | 'chrome' | 'floating' | 'card' | 'toolbar' | 'content' | undefined;
    controlSize: 'chrome' | 'control' | undefined;
    grow: 'phone' | 'touch';
  }>({
    variant: ['ghost', 'nested', 'link'],
    size: sizes,
    shape: [undefined, 'round'],
    surface: [undefined, 'none', 'chrome', 'floating', 'card', 'toolbar', 'content'],
    controlSize: [undefined, 'chrome', 'control'],
    grow: ['phone', 'touch'],
  });

  it('should give every size, shape, surface, control size and growth exactly one radius owner per context', () => {
    expect(combinations).toHaveLength(3 * 15 * 2 * 7 * 3 * 2);

    for (const combination of combinations) {
      const owners = radiusOwners(buttonVariants(combination));
      const label = JSON.stringify(combination);

      expect(owners.get(''), label).toHaveLength(1);
      for (const [context, names] of owners) {
        expect(contexts.has(context), `${label} ${context}`).toBe(true);
        expect(names, `${label} ${context}`).toHaveLength(1);
      }
      /* `pointer-coarse:` overlaps both the phone width and `md:pointer-coarse:`. */
      expect(owners.has('pointer-coarse:') && (owners.has('max-md:') || owners.has('md:pointer-coarse:')), label).toBe(
        false,
      );
      expect(
        combination.shape !== 'round' || [...owners.values()].flat().every((name) => name === 'shape-round'),
        label,
      ).toBe(true);
    }
  });

  it('should round a grown control with no round surface at its grown height: 36px md, 44px lg', () => {
    expect(
      buttonVariants({
        variant: 'ghost',
        size: 'icon-xs',
        controlSize: 'control',
      }),
    ).toContain('max-md:rounded-md');
    expect(buttonVariants({ variant: 'ghost', size: 'xs', controlSize: 'chrome' })).toContain('max-md:rounded-lg');
    expect(buttonVariants({ variant: 'ghost', size: 'xs', surface: 'card' })).not.toContain('max-md:rounded-');
  });
});

describe('Button grow', () => {
  it('should add no coarse-pointer growth by default', () => {
    expect(
      buttonVariants({
        variant: 'ghost',
        size: 'icon-xs',
        controlSize: 'control',
      }),
    ).not.toContain('md:pointer-coarse:');
  });

  it('should draw the control size and its radius under a coarse pointer from md up with grow touch', () => {
    const names = buttonVariants({
      variant: 'nested',
      size: 'icon-xs',
      controlSize: 'control',
      grow: 'touch',
    }).split(' ');

    expect(names).toEqual(
      expect.arrayContaining(['md:pointer-coarse:size-(--control-size)', 'md:pointer-coarse:rounded-md']),
    );
  });

  it('should draw the surface round shape under a coarse pointer from md up with grow touch', () => {
    const names = buttonVariants({
      variant: 'ghost',
      size: 'dense',
      surface: 'card',
      grow: 'touch',
    }).split(' ');

    expect(names).toEqual(
      expect.arrayContaining(['md:pointer-coarse:h-(--control-size)', 'md:pointer-coarse:shape-round']),
    );
  });

  it('should grow nothing without a control size or surface', () => {
    expect(buttonVariants({ variant: 'ghost', size: 'icon-xs', grow: 'touch' })).not.toContain('md:pointer-coarse:');
  });

  it('should take its growth from the nearest ControlSurface unless the control opts out', () => {
    render(
      <ControlSurface surface='card' grow='touch'>
        <Button variant='ghost' size='icon-dense' aria-label='Attach'>
          <svg aria-hidden />
        </Button>
        <Button variant='ghost' size='icon-dense' grow='phone' aria-label='Mention'>
          <svg aria-hidden />
        </Button>
      </ControlSurface>,
    );

    expect(screen.getByRole('button', { name: 'Attach' })).toHaveClass(
      'md:pointer-coarse:size-(--control-size)',
      'md:pointer-coarse:shape-round',
    );
    expect(screen.getByRole('button', { name: 'Mention' }).className).not.toContain('md:pointer-coarse:');
  });
});

describe('Button nested glyph growth', () => {
  it.each([
    ['icon-xs', undefined, "max-md:[&_svg:not([class*='size-'])]:size-4.5"],
    ['icon-xs', 'xs', "max-md:[&_svg:not([class*='size-'])]:size-4"],
    ['icon-xs', 'md', "max-md:[&_svg:not([class*='size-'])]:size-4.5"],
    ['icon-xs', 'lg', "max-md:[&_svg:not([class*='size-'])]:size-5"],
  ] as const)('should grow a nested %s glyph %s at the 36px phone size', (size, glyph, grown) => {
    expect(
      buttonVariants({
        variant: 'nested',
        size,
        glyph,
        controlSize: 'control',
      }).split(' '),
    ).toContain(grown);
  });

  it('should not grow a glyph without the control phone size, or outside a nested action', () => {
    expect(buttonVariants({ variant: 'nested', size: 'icon-xs' })).not.toContain('max-md:[&_svg');
    expect(
      buttonVariants({
        variant: 'nested',
        size: 'icon-xs',
        controlSize: 'chrome',
      }),
    ).not.toContain('max-md:[&_svg');
    expect(
      buttonVariants({
        variant: 'ghost',
        size: 'icon-xs',
        controlSize: 'control',
      }),
    ).not.toContain('max-md:[&_svg');
  });
});

describe('nestedActionClass', () => {
  it('should be the string the deprecated nestedActionVariants returns', () => {
    // oxlint-disable-next-line typescript/no-deprecated -- the alias under test.
    expect(nestedActionVariants()).toBe(nestedActionClass);
    expect(buttonVariants({ variant: 'nested', size: 'icon-xs' })).toContain('hover:bg-nested-action-hover');
  });
});
