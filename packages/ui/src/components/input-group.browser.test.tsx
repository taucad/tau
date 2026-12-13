import '#components/select.browser.css';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupTextarea } from '#components/input-group.js';

/* Characterization (app styling performance, S1): an input group pads its input and its block addons by which addons
   and controls it holds. The spacing is the same whichever way the addon and the control are ordered in the tree. */

afterEach(() => {
  cleanup();
});

beforeEach(async () => {
  await page.viewport(1280, 800);
});

type Align = 'inline-start' | 'inline-end' | 'block-start' | 'block-end';

function Group({ align, isAddonFirst }: { readonly align: Align; readonly isAddonFirst: boolean }): React.JSX.Element {
  const addon = (
    <InputGroupAddon align={align} data-testid='addon'>
      Label
    </InputGroupAddon>
  );
  return (
    <InputGroup>
      {isAddonFirst ? addon : undefined}
      <InputGroupInput aria-label='Name' />
      {isAddonFirst ? undefined : addon}
    </InputGroup>
  );
}

const padding = (element: Element, side: 'top' | 'right' | 'bottom' | 'left'): string =>
  getComputedStyle(element).getPropertyValue(`padding-${side}`);

describe('InputGroup spacing by addon and control (characterization)', () => {
  it('keeps its own input padding without an addon', () => {
    render(
      <InputGroup>
        <InputGroupInput aria-label='Name' />
      </InputGroup>,
    );
    const input = screen.getByRole('textbox', { name: 'Name' });
    expect(padding(input, 'left')).toBe('12px');
    expect(padding(input, 'right')).toBe('12px');
    expect(padding(input, 'top')).toBe('4px');
    expect(padding(input, 'bottom')).toBe('4px');
  });

  it.each([
    { align: 'inline-start', side: 'left', value: '8px' },
    { align: 'inline-end', side: 'right', value: '8px' },
    { align: 'block-start', side: 'bottom', value: '12px' },
    { align: 'block-end', side: 'top', value: '12px' },
  ] as const)(
    'pads the input $side to $value beside a $align addon, in either tree order',
    ({ align, side, value }) => {
      for (const isAddonFirst of [true, false]) {
        render(<Group align={align} isAddonFirst={isAddonFirst} />);
        expect(padding(screen.getByRole('textbox', { name: 'Name' }), side)).toBe(value);
        cleanup();
      }
    },
  );

  it.each([
    { align: 'block-start', side: 'top' },
    { align: 'block-end', side: 'bottom' },
  ] as const)('pads a $align addon $side 10px beside an input, in either tree order', ({ align, side }) => {
    for (const isAddonFirst of [true, false]) {
      render(<Group align={align} isAddonFirst={isAddonFirst} />);
      expect(padding(screen.getByTestId('addon'), side)).toBe('10px');
      cleanup();
    }
  });

  it.each([
    { align: 'block-start', side: 'top' },
    { align: 'block-end', side: 'bottom' },
  ] as const)('pads a $align addon $side 12px beside a textarea', ({ align, side }) => {
    render(
      <InputGroup>
        <InputGroupAddon align={align} data-testid='addon'>
          Label
        </InputGroupAddon>
        <InputGroupTextarea aria-label='Notes' />
      </InputGroup>,
    );
    expect(padding(screen.getByTestId('addon'), side)).toBe('12px');
  });
});
