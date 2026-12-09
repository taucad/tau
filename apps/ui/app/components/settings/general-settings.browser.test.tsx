import '#styles/global.css';
import axe from 'axe-core';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { page } from 'vitest/browser';
import { afterEach, describe, expect, it } from 'vitest';
import { SettingsRow } from '@taucad/settings-ui/components/settings/settings-item';
import { KeyboardProvider } from '@taucad/ui/components/keyboard';
import { Switch, SwitchRow } from '@taucad/ui/components/switch';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { GeneralSettings } from '#components/settings/general-settings.js';
import { ColorProvider } from '#hooks/use-color.js';

/** The themes Settings must read in; Light is the root's default. */
const themes = ['light', 'dark', 'black', 'high-contrast'] as const;

afterEach(() => {
  cleanup();
  document.documentElement.classList.remove(...themes);
});

/** Settings › General on the settings region's ground, as the dialog draws it. */
function General(): React.JSX.Element {
  return (
    <MemoryRouter>
      <ColorProvider>
        <KeyboardProvider>
          <TooltipProvider>
            <div role='region' aria-label='General settings' className='bg-muted/40 p-4 text-foreground'>
              <GeneralSettings />
            </div>
          </TooltipProvider>
        </KeyboardProvider>
      </ColorProvider>
    </MemoryRouter>
  );
}

describe('Settings › General', () => {
  it.each(themes.flatMap((theme) => [390, 1440].map((width) => ({ theme, width }))))(
    'passes axe color-contrast in $theme at $width px',
    async ({ theme, width }) => {
      await page.viewport(width, 900);
      document.documentElement.classList.add(theme);
      const { container } = render(<General />);
      await screen.findByRole('switch', { name: 'Pointer cursors' });

      const audit = await axe.run(container, { runOnly: { type: 'rule', values: ['color-contrast'] } });

      expect(audit.violations).toEqual([]);
    },
  );
});

describe('settings row descriptions (OP76, D24)', () => {
  it.each([390, 1440])('draws a switch row and a choice row description in one type at %i px', async (width) => {
    await page.viewport(width, 900);
    render(
      <TooltipProvider>
        <SettingsRow title='Theme' description='Choice description' control={<Switch aria-label='Theme' />} />
        <SwitchRow isChecked={false} description='Switch description'>
          Fast mode
        </SwitchRow>
      </TooltipProvider>,
    );
    const choice = getComputedStyle(screen.getByText('Choice description'));
    const toggle = getComputedStyle(screen.getByText('Switch description'));

    expect(toggle.fontSize).toBe(choice.fontSize);
    expect(toggle.fontWeight).toBe(choice.fontWeight);
    expect(toggle.color).toBe(choice.color);
  });
});
