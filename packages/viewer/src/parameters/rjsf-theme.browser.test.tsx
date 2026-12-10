import '#test/browser.css';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { commands, page, userEvent } from 'vitest/browser';
import type { RJSFSchema } from '@rjsf/utils';
import type { ParameterManifest } from '@taucad/parameters';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { Parameters } from '#parameters/parameters.jsx';

declare module 'vitest/internal/browser' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Augments the installed browser command registry.
  interface BrowserCommands {
    emulateCoarsePointer(coarse: boolean): Promise<void>;
  }
}

/*
 * The theme's selector-driven rules, read as computed style in Chromium: a boolean row's label spreads the switch's hit
 * area across the row only while the row holds the switch itself, and the catalog's "No parameters matching" state
 * shows only while the catalog lists nothing.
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
