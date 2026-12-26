import '#test/browser.css';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { commands, page, userEvent } from 'vitest/browser';
import type { RJSFSchema } from '@rjsf/utils';
import type { ParameterManifest } from '@taucad/parameters';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { PushPageHostProvider, pushPageHostClass, usePushPageHostState } from '@taucad/ui/components/view-stack';
import { Parameters } from '#parameters/parameters.jsx';

declare module 'vitest/internal/browser' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Augments the installed browser command registry.
  interface BrowserCommands {
    emulateCoarsePointer(coarse: boolean): Promise<void>;
    tapButton(name: string): Promise<void>;
  }
}

/*
 * The theme's selector-driven rules, read as computed style in Chromium: a boolean row's label spreads the switch's hit
 * area across the row only while the row holds the switch itself, and the catalog's "No parameters matching" state
 * shows only while the catalog lists nothing. And a phone row's geometry: the description directly under its name, the
 * control centred on the pair, a hairline above every row but its card's first.
 */

afterEach(() => {
  cleanup();
});

const schema: RJSFSchema = {
  type: 'object',
  properties: {
    countersink: { type: 'boolean', title: 'Countersink' },
    width: { type: 'number', title: 'Width' },
  },
};

const emptyManifest = { bindings: {}, bindingDeclarations: {}, provenance: {} } as unknown as ParameterManifest;

function renderParameters(): void {
  render(
    <TooltipProvider>
      <Parameters
        parameters={{}}
        defaultParameters={{ countersink: false, width: 10 }}
        jsonSchema={schema}
        units={{ length: { displaySymbol: 'mm' } }}
        parameterManifest={emptyManifest}
        parameterEdit={{ kind: 'transient' }}
        onParametersChange={vi.fn()}
      />
    </TooltipProvider>,
  );
}

/** The `::after` box of the boolean row's label, as Chromium computes it. */
const labelAfter = (): CSSStyleDeclaration => {
  const label = screen.getByText('Countersink').closest('label');
  expect(label).not.toBeNull();
  return getComputedStyle(label!, '::after');
};

const emptyState = (): HTMLElement => document.querySelector<HTMLElement>('[data-slot=panel-empty-state].no-params')!;
const catalog = (): HTMLElement => document.querySelector<HTMLElement>('[data-slot=parameter-catalog]')!;

describe('Parameters theme computed styles', () => {
  it('spreads the label of a row holding a switch across the row', async () => {
    await page.viewport(1440, 900);
    renderParameters();
    expect(screen.getByRole('switch', { name: 'Toggle for Countersink' })).toHaveAttribute('data-slot', 'switch');

    const after = labelAfter();
    expect(after.content).toBe('""');
    expect(after.position).toBe('absolute');
    expect([after.top, after.right, after.bottom, after.left]).toEqual(['0px', '0px', '0px', '0px']);
  });

  it('hides the empty state while the catalog lists a parameter, and shows it when a filter matches nothing', async () => {
    renderParameters();
    expect(catalog().childElementCount).toBeGreaterThan(0);
    expect(getComputedStyle(emptyState()).display).toBe('none');

    await userEvent.fill(screen.getByPlaceholderText('Filter parameters…'), 'nonexistent');
    await expect.poll(() => catalog().childElementCount).toBe(0);
    expect(getComputedStyle(emptyState()).display).toBe('flex');
    expect(getComputedStyle(catalog()).display).toBe('none');

    await userEvent.fill(screen.getByPlaceholderText('Filter parameters…'), 'width');
    await expect.poll(() => catalog().childElementCount).toBeGreaterThan(0);
    expect(getComputedStyle(emptyState()).display).toBe('none');
  });

  it('lays a phone row out as a grouped row: description under its name, control centred, rows parted', async () => {
    const describedSchema: RJSFSchema = {
      type: 'object',
      properties: {
        binary: { type: 'boolean', title: 'Binary', description: 'Binary STL format' },
        tessellation: {
          title: 'Tessellation',
          oneOf: [
            {
              type: 'object',
              properties: {
                type: { const: 'preset' },
                preset: {
                  type: 'string',
                  title: 'Preset',
                  description: 'Quality preset derived from the shape bounding-box diagonal',
                  enum: ['low', 'high'],
                  default: 'high',
                },
              },
              required: ['type'],
            },
            {
              type: 'object',
              properties: { type: { const: 'custom' }, tolerance: { type: 'number', default: 1 } },
              required: ['type'],
            },
          ],
        },
        tolerance: { type: 'number', title: 'Tolerance', description: 'Linear deflection' },
        scale: { type: 'number', title: 'Scale' },
      },
    };
    function PhoneDrawer(): React.JSX.Element {
      const pages = usePushPageHostState();
      return (
        <PushPageHostProvider value={pages.host}>
          <div data-pushed={pages.isPushed ? '' : undefined} className={pushPageHostClass}>
            <TooltipProvider>
              <Parameters
                parameters={{}}
                defaultParameters={{
                  binary: true,
                  tessellation: { type: 'preset', preset: 'high' },
                  tolerance: 1,
                  scale: 1,
                }}
                jsonSchema={describedSchema}
                units={{ length: { displaySymbol: 'mm' } }}
                parameterManifest={emptyManifest}
                parameterEdit={{ kind: 'transient' }}
                hasFieldPages
                enableSearch={false}
                onParametersChange={vi.fn()}
              />
            </TooltipProvider>
            <div ref={pages.layerRef} data-slot='push-page-layer' className='contents' />
          </div>
        </PushPageHostProvider>
      );
    }
    const rowOf = (name: string): HTMLElement =>
      screen.getByRole('group', { name: `Parameter: ${name}` }).closest<HTMLElement>('[data-slot=parameter-field]')!;
    const box = (element: Element): DOMRect => element.getBoundingClientRect();
    const part = (row: HTMLElement, selector: string): Element => {
      const found = row.querySelector(selector);
      if (!found) {
        throw new Error(`No ${selector} in the row`);
      }
      return found;
    };
    const middle = (rect: DOMRect): number => rect.top + rect.height / 2;

    await page.viewport(390, 844);
    try {
      render(<PhoneDrawer />);

      for (const name of ['Binary', 'Preset', 'Tolerance']) {
        const row = rowOf(name);
        const title = box(part(row, '[data-slot=row-label-title]'));
        const description = box(part(row, '[data-slot=row-label-description]'));
        const text = box(part(row, '[data-slot=row-label]'));
        const control = box(part(row, '[data-slot=row-label] + *'));
        const rowBox = box(row);
        // The description starts on the name's own bottom edge and left edge: one tight block.
        expect(Math.abs(description.top - title.bottom)).toBeLessThanOrEqual(0.5);
        expect(Math.abs(description.left - title.left)).toBeLessThanOrEqual(0.5);
        // The control is centred on that block, and the block sits as far from the row's top as from its bottom.
        expect(Math.abs(middle(control) - middle(text))).toBeLessThanOrEqual(0.5);
        expect(Math.abs(text.top - rowBox.top - (rowBox.bottom - text.bottom))).toBeLessThanOrEqual(0.5);
        expect(text.top - rowBox.top).toBeGreaterThanOrEqual(10);
        expect(rowBox.height).toBeGreaterThanOrEqual(44);
      }
      // A switch and a select value leave the text the row; a field keeps the 40/60 split.
      expect(box(part(rowOf('Preset'), '[data-slot=row-label]')).width).toBeGreaterThan(
        box(rowOf('Preset')).width * 0.6,
      );
      expect(box(part(rowOf('Tolerance'), '[data-slot=row-label]')).width).toBeLessThan(
        box(rowOf('Tolerance')).width * 0.4,
      );
      // A row with no description is the 44px touch row.
      expect(box(rowOf('Scale')).height).toBe(44);

      // A union's own select is a row of its card: the card's full width, 44px, its name on the rows' text edge.
      const choice = document.querySelector<HTMLElement>('[data-slot=parameter-choice-row]')!;
      const card = choice.closest<HTMLElement>('[data-slot=parameter-section-card]')!;
      expect(box(choice).width).toBe(card.clientWidth);
      expect(box(choice).height).toBe(44);
      expect(box(choice).bottom).toBe(box(rowOf('Preset')).top);

      // Every row draws its hairline on the pixel above it, so the row after the union's select is parted from it,
      // and the first row of a card has its own clipped by the card.
      for (const row of [choice, rowOf('Preset'), rowOf('Binary'), rowOf('Scale')]) {
        const hairline = getComputedStyle(row, '::before');
        expect(hairline.content).toBe('""');
        expect(hairline.top).toBe('-1px');
        expect(hairline.borderTopWidth).toBe('1px');
      }
      for (const first of [choice, rowOf('Binary')]) {
        const firstCard = first.closest<HTMLElement>(
          '[data-slot=parameter-section-card], [data-slot=parameter-page-card]',
        )!;
        expect(getComputedStyle(firstCard).overflowY).toBe('hidden');
        expect(box(first).top).toBe(box(firstCard).top);
      }
    } finally {
      await page.viewport(1440, 900);
    }
  });

  /** A number field whose unit Tau inferred, so its name line draws the info glyph. */
  const inferredWidthManifest = {
    bindings: {
      '/width': {
        parameter: { value: 'width', stability: 'stable' },
        schema: { resource: 'urn:taucad:test:parameters', pointer: '/properties/width' },
        representation: 'binary64',
        optional: false,
        nullable: false,
        unit: 'mm',
        sourceUnitCapability: 'change-source-unit:preserve-size:v1',
        quantityKind: 'http://qudt.org/vocab/quantitykind/Length',
        space: 'linear',
        constraints: { minimum: 0, maximum: 200 },
      },
    },
    bindingDeclarations: {
      '/width': {
        unit: 'mm',
        provenance: {
          unit: {
            origin: 'inferred',
            producer: 'test',
            sourceRevision: 'source',
            profile: 'tau-educated-defaults-v1',
            rule: 'name-token-length-v1',
            evidence: 'width',
          },
        },
      },
    },
    provenance: {},
    source: { id: 'replicad', version: 'test', revision: 'source', capability: 'json-structure' },
  } as unknown as ParameterManifest;
  /** The Parameters pane in a phone drawer that hosts pushed pages. */
  function PhoneDrawer(): React.JSX.Element {
    const pages = usePushPageHostState();
    return (
      <PushPageHostProvider value={pages.host}>
        <div data-pushed={pages.isPushed ? '' : undefined} className={pushPageHostClass}>
          <TooltipProvider>
            <Parameters
              parameters={{}}
              defaultParameters={{ width: 100, label: 'Hello' }}
              jsonSchema={{
                type: 'object',
                properties: {
                  width: { type: 'number', default: 100, minimum: 0, maximum: 200 },
                  label: { type: 'string', default: 'Hello' },
                },
              }}
              units={{ length: { displaySymbol: 'mm' } }}
              parameterManifest={inferredWidthManifest}
              parameterEdit={{ kind: 'transient' }}
              hasFieldPages
              enableSearch={false}
              onParametersChange={vi.fn()}
            />
          </TooltipProvider>
          <div ref={pages.layerRef} data-slot='push-page-layer' className='contents' />
        </div>
      </PushPageHostProvider>
    );
  }

  it('draws a phone info glyph inside the name line and a slider with the text field outline and a neutral fill', async () => {
    await page.viewport(390, 844);
    try {
      render(<PhoneDrawer />);
      const glyph = screen.getByRole('button', { name: 'About Width' });
      const title = glyph.closest('[data-slot=row-label-title]') ?? glyph.parentElement!;
      const glyphBox = glyph.getBoundingClientRect();
      // Drawn inside the 20px name line, so the row stays the 44px touch row.
      expect(glyphBox.height).toBe(16);
      expect(glyphBox.width).toBe(16);
      expect(title.getBoundingClientRect().height).toBeLessThanOrEqual(20);
      expect(
        screen
          .getByRole('group', { name: 'Parameter: Width' })
          .closest<HTMLElement>('[data-slot=parameter-field]')!
          .getBoundingClientRect().height,
      ).toBe(44);

      // The slider draws the text field's outline: the same edge and fully round ends.
      const slider = document.querySelector<HTMLElement>('[data-slot=slider-input]')!;
      const text = screen.getByDisplayValue('Hello');
      const sliderStyle = getComputedStyle(slider);
      const textStyle = getComputedStyle(text);
      expect(sliderStyle.borderTopWidth).toBe('1px');
      expect(sliderStyle.borderTopWidth).toBe(textStyle.borderTopWidth);
      expect(sliderStyle.borderTopColor).toBe(textStyle.borderTopColor);
      expect(Number.parseFloat(sliderStyle.borderTopLeftRadius)).toBeGreaterThanOrEqual(
        slider.getBoundingClientRect().height / 2,
      );
      expect(Number.parseFloat(textStyle.borderTopLeftRadius)).toBeGreaterThanOrEqual(
        text.getBoundingClientRect().height / 2,
      );

      // Its filled range is a neutral, never the accent.
      const fill = getComputedStyle(slider.querySelector('[data-slot=slider-input-fill]')!).backgroundColor;
      const colourOf = (token: string): string => {
        const probe = document.createElement('div');
        probe.style.backgroundColor = `var(${token})`;
        document.body.append(probe);
        const colour = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return colour;
      };
      expect(fill).toBe(colourOf('--foreground'));
      expect(fill).not.toBe(colourOf('--primary'));
    } finally {
      await page.viewport(1440, 900);
    }
  });

  it('gives the phone info glyph the full 44px target under a coarse pointer, clear of the value field, in a 44px row', async () => {
    await commands.emulateCoarsePointer(true);
    await page.viewport(390, 844);
    try {
      render(<PhoneDrawer />);
      const glyph = screen.getByRole('button', { name: 'About Width' });
      const title = glyph.closest('[data-slot=row-label-title]') ?? glyph.parentElement!;
      const row = screen
        .getByRole('group', { name: 'Parameter: Width' })
        .closest<HTMLElement>('[data-slot=parameter-field]')!;
      const glyphBox = glyph.getBoundingClientRect();
      // WCAG 2.5.8's 24px drawn minimum, held inside the 20px name line, so the row stays the 44px touch row.
      expect(glyphBox.width).toBe(24);
      expect(glyphBox.height).toBe(24);
      expect(title.getBoundingClientRect().height).toBeLessThanOrEqual(20);
      expect(row.getBoundingClientRect().height).toBe(44);

      // Rule 1: the shared invisible target reaches 44px on both axes, centred on the glyph.
      const target = getComputedStyle(glyph, '::after');
      expect(target.content).toBe('""');
      expect(target.width).toBe('44px');
      expect(target.height).toBe('44px');
      const reach = (44 - glyphBox.width) / 2;
      const centreY = glyphBox.top + glyphBox.height / 2;
      expect(document.elementFromPoint(glyphBox.left - reach + 1, centreY)).toBe(glyph);
      expect(document.elementFromPoint(glyphBox.right + reach - 1, centreY)).toBe(glyph);

      // The target never reaches the row's value field: a tap on the field's edge is the field's.
      const field = row.querySelector<HTMLElement>('[data-slot=slider-input]')!;
      expect(glyphBox.right + reach).toBeLessThanOrEqual(field.getBoundingClientRect().left);
      // It stays inside its own row on the block axis.
      expect(centreY - 22).toBeGreaterThanOrEqual(row.getBoundingClientRect().top - 0.5);
      expect(centreY + 22).toBeLessThanOrEqual(row.getBoundingClientRect().bottom + 0.5);
    } finally {
      await page.viewport(1440, 900);
    }
  });

  it('truncates a long short-array summary at half its row, so the title and the chevron stay inside the card', async () => {
    const longValue = 'a'.repeat(120);
    function VectorDrawer(): React.JSX.Element {
      const pages = usePushPageHostState();
      return (
        <PushPageHostProvider value={pages.host}>
          <div data-pushed={pages.isPushed ? '' : undefined} className={pushPageHostClass}>
            <TooltipProvider>
              <Parameters
                parameters={{}}
                defaultParameters={{ holes: { tags: [longValue] } }}
                jsonSchema={{
                  type: 'object',
                  properties: {
                    holes: {
                      type: 'object',
                      title: 'Holes',
                      properties: { tags: { type: 'array', title: 'Tags', items: { type: 'string' } } },
                    },
                  },
                }}
                units={{ length: { displaySymbol: 'mm' } }}
                parameterManifest={emptyManifest}
                parameterEdit={{ kind: 'transient' }}
                enableSearch={false}
                onParametersChange={vi.fn()}
              />
            </TooltipProvider>
            <div ref={pages.layerRef} data-slot='push-page-layer' className='contents' />
          </div>
        </PushPageHostProvider>
      );
    }
    await page.viewport(390, 844);
    try {
      render(<VectorDrawer />);
      const row = document.querySelector<HTMLElement>('[data-slot=parameter-push-group]');
      expect(row).not.toBeNull();
      const trigger = row!.querySelector<HTMLElement>('[aria-haspopup=dialog]')!;
      const triggerBox = trigger.getBoundingClientRect();
      const summary = screen.getByText(longValue);
      const chevron = trigger.querySelector('svg:last-of-type')!;

      expect(summary.getBoundingClientRect().width).toBeLessThanOrEqual(triggerBox.width / 2 + 0.5);
      expect(screen.getByText('Tags').getBoundingClientRect().width).toBeGreaterThan(0);
      expect(chevron.getBoundingClientRect().right).toBeLessThanOrEqual(triggerBox.right + 0.5);
    } finally {
      await page.viewport(1440, 900);
    }
  });

  // Last: turning touch emulation back off leaves the page without a fine pointer.
  it('gives the label no overlay under a coarse pointer, where the row control replaces the switch', async () => {
    await commands.emulateCoarsePointer(true);
    renderParameters();
    expect(screen.getByRole('switch', { name: 'Toggle for Countersink' })).toHaveAttribute(
      'data-slot',
      'parameter-switch-row',
    );

    expect(labelAfter().content).toBe('none');
  });
});
