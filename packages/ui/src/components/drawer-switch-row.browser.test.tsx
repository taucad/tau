import '#components/select.browser.css';
import { useState } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { Zap } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { commands, page, userEvent } from 'vitest/browser';
import { Drawer, DrawerContent, DrawerDescription, DrawerGroup, DrawerTitle } from '#components/drawer.js';
import { SwitchRow } from '#components/switch.js';
import { ResponsiveSurfaceProvider } from '#hooks/use-mobile.js';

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

/** Two switch rows in one card of an open phone drawer, as an agent's settings page draws them. */
function Settings({ onChange }: { readonly onChange?: (name: string, isOn: boolean) => void }): React.JSX.Element {
  const [isPlan, setIsPlan] = useState(false);
  const [isFast, setIsFast] = useState(false);
  return (
    <ResponsiveSurfaceProvider isMobile container={undefined}>
      <Drawer open handleOnly modal={false} snapPoints={[1]} activeSnapPoint={1}>
        <DrawerContent placement='docked' style={{ height: '100%' }}>
          <DrawerTitle>Settings</DrawerTitle>
          <DrawerDescription>Agent settings</DrawerDescription>
          <DrawerGroup>
            <SwitchRow
              isChecked={isPlan}
              onIsCheckedChange={(next) => {
                setIsPlan(next);
                onChange?.('plan', next);
              }}
            >
              Plan mode
            </SwitchRow>
            <SwitchRow
              icon={<Zap aria-hidden />}
              description='1.5x speed, increased usage'
              isChecked={isFast}
              onIsCheckedChange={(next) => {
                setIsFast(next);
                onChange?.('fast', next);
              }}
            >
              Fast mode
            </SwitchRow>
          </DrawerGroup>
        </DrawerContent>
      </Drawer>
    </ResponsiveSurfaceProvider>
  );
}

const rowOf = (toggle: HTMLElement): HTMLElement => toggle.closest<HTMLElement>('[data-slot=switch-row]')!;

describe('SwitchRow in a phone drawer', () => {
  it('should draw a drawer row: at least 44px tall, the row text, 16px insets, the switch at the trailing edge', async () => {
    render(<Settings />);
    const toggle = await screen.findByRole('switch', { name: 'Plan mode' });
    const row = rowOf(toggle);
    const rowBox = row.getBoundingClientRect();
    const title = row.querySelector('[data-slot=row-label-title]')!;

    expect(row).toHaveAttribute('data-drawer-row');
    expect(rowBox.height).toBeGreaterThanOrEqual(44);
    expect(getComputedStyle(row).fontSize).toBe('17px');
    expect(title.getBoundingClientRect().left - rowBox.left).toBeCloseTo(16, 0);
    expect(rowBox.right - toggle.getBoundingClientRect().right).toBeCloseTo(16, 0);
  });

  it('should start the divider where the title starts, past a leading icon', async () => {
    render(<Settings />);
    const row = rowOf(await screen.findByRole('switch', { name: 'Fast mode' }));
    const title = row.querySelector('[data-slot=row-label-title]')!;
    const divider = getComputedStyle(row, '::before');

    expect(divider.borderTopStyle).toBe('solid');
    expect(row.getBoundingClientRect().left + Number.parseFloat(divider.left)).toBeCloseTo(
      title.getBoundingClientRect().left,
      0,
    );
  });

  it('should toggle once from a tap anywhere on the row', async () => {
    const onChange = vi.fn();
    render(<Settings onChange={onChange} />);
    const toggle = await screen.findByRole('switch', { name: 'Fast mode' });
    const row = rowOf(toggle);
    const box = row.getBoundingClientRect();

    await userEvent.click(row, { position: { x: 24, y: box.height / 2 } });

    expect(toggle).toBeChecked();
    expect(onChange).toHaveBeenCalledExactlyOnceWith('fast', true);
    expect(toggle).toHaveAccessibleDescription('1.5x speed, increased usage');
  });

  it('should light the full row while pressed and drop the hairline below it', async () => {
    render(<Settings />);
    const first = rowOf(await screen.findByRole('switch', { name: 'Plan mode' }));
    const second = rowOf(screen.getByRole('switch', { name: 'Fast mode' }));
    first.dataset['testPress'] = '';
    // The drawer slides in from below the screen; press once it has stopped moving.
    let lastTop = Number.NaN;
    await vi.waitFor(
      () => {
        const { top } = first.getBoundingClientRect();
        const isSettled = top === lastTop;
        lastTop = top;
        expect(isSettled).toBe(true);
      },
      { interval: 100, timeout: 3000 },
    );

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
