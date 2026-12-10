import '#components/select.browser.css';
import { useState } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { commands, page, userEvent } from 'vitest/browser';
import { DrawerCheckboxRow, DrawerGroup } from '#components/drawer.js';

declare module 'vitest/internal/browser' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Augments the installed browser command registry.
  interface BrowserCommands {
    pressPointerOn(selector: string): Promise<void>;
    releasePointer(): Promise<void>;
  }
}

afterEach(() => {
  cleanup();
});

beforeEach(async () => {
  await page.viewport(390, 844);
});

/** A card of two checkbox rows that own their state, as a pane's destinations do. */
function Destinations({
  isDisabled = false,
  onChange,
}: {
  readonly isDisabled?: boolean;
  readonly onChange?: (label: string, isChecked: boolean) => void;
}): React.JSX.Element {
  const [download, setDownload] = useState(true);
  const [save, setSave] = useState(false);
  return (
    <DrawerGroup>
      <DrawerCheckboxRow
        isChecked={download}
        isDisabled={isDisabled}
        onIsCheckedChange={(next) => {
          setDownload(next);
          onChange?.('download', next);
        }}
      >
        Download to disk
      </DrawerCheckboxRow>
      <DrawerCheckboxRow
        description='Adds the file to the project.'
        isChecked={save}
        isDisabled={isDisabled}
        onIsCheckedChange={(next) => {
          setSave(next);
          onChange?.('save', next);
        }}
      >
        Save to project
      </DrawerCheckboxRow>
    </DrawerGroup>
  );
}

const rowOf = (checkbox: HTMLElement): HTMLElement => checkbox.closest<HTMLElement>('[data-slot=drawer-checkbox-row]')!;

describe('DrawerCheckboxRow', () => {
  it('should toggle its checkbox from a tap anywhere on the row, the trailing edge included', async () => {
    const onChange = vi.fn();
    render(<Destinations onChange={onChange} />);
    const checkbox = screen.getByRole('checkbox', { name: 'Save to project' });
    const row = rowOf(checkbox);
    const box = row.getBoundingClientRect();

    await userEvent.click(row, { position: { x: box.width - 4, y: box.height / 2 } });

    expect(checkbox).toBeChecked();
    expect(onChange).toHaveBeenCalledExactlyOnceWith('save', true);

    await userEvent.click(row, { position: { x: box.width / 2, y: 2 } });

    expect(checkbox).not.toBeChecked();
  });

  it('should toggle once when the checkbox itself is tapped', async () => {
    const onChange = vi.fn();
    render(<Destinations onChange={onChange} />);
    const checkbox = screen.getByRole('checkbox', { name: 'Download to disk' });

    await userEvent.click(checkbox);

    expect(checkbox).not.toBeChecked();
    expect(onChange).toHaveBeenCalledExactlyOnceWith('download', false);
  });

  it('should toggle from the keyboard with Space on the focused checkbox', async () => {
    render(<Destinations />);

    await userEvent.tab();
    await userEvent.tab();
    const checkbox = screen.getByRole('checkbox', { name: 'Save to project' });
    expect(checkbox).toHaveFocus();

    await userEvent.keyboard(' ');

    expect(checkbox).toBeChecked();
  });

  it('should name the checkbox by its title and describe it by its description', () => {
    render(<Destinations />);

    expect(screen.getByRole('checkbox', { name: 'Save to project' })).toHaveAccessibleDescription(
      'Adds the file to the project.',
    );
  });

  it('should ignore taps while disabled', async () => {
    const onChange = vi.fn();
    render(<Destinations isDisabled onChange={onChange} />);
    const checkbox = screen.getByRole('checkbox', { name: 'Download to disk' });

    await userEvent.click(rowOf(checkbox), { force: true });

    expect(checkbox).toBeChecked();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('should draw a phone drawer row: at least 44px tall, the row text size, the divider from the title', () => {
    render(<Destinations />);
    const first = rowOf(screen.getByRole('checkbox', { name: 'Download to disk' }));
    const second = rowOf(screen.getByRole('checkbox', { name: 'Save to project' }));
    const title = second.querySelector('[data-slot=row-label-title]')!;

    expect(first.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
    expect(getComputedStyle(first).fontSize).toBe('17px');
    expect(getComputedStyle(first, '::before').content).toBe('none');

    const divider = getComputedStyle(second, '::before');
    expect(divider.borderTopStyle).toBe('solid');
    const dividerLeft = second.getBoundingClientRect().left + Number.parseFloat(divider.left);
    expect(dividerLeft).toBeCloseTo(title.getBoundingClientRect().left, 0);
  });

  it('should light the full row while pressed and drop the hairline below it', async () => {
    render(<Destinations />);
    const first = rowOf(screen.getByRole('checkbox', { name: 'Download to disk' }));
    const second = rowOf(screen.getByRole('checkbox', { name: 'Save to project' }));
    first.dataset['testPress'] = '';

    await commands.pressPointerOn('[data-test-press]');
    onTestFinished(async () => {
      await commands.releasePointer();
    });

    const band = getComputedStyle(first, '::after');
    expect(band.content).not.toBe('none');
    expect(band.left).toBe('0px');
    expect(band.right).toBe('0px');
    expect(getComputedStyle(second, '::before').content).toBe('none');
  });
});
