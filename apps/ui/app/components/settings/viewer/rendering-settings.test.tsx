import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { cookieName } from '@taucad/ui-core/constants/cookie.constants';
import type * as DisplayRefreshModule from '@taucad/viewer/graphics/three/display-refresh';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { RenderingSettings } from '#components/settings/viewer/rendering-settings.js';
import { metaConfig } from '#constants/meta.constants.js';
import { store } from '#hooks/use-cookie.js';

vi.mock('@taucad/viewer/graphics/three/display-refresh', async (importOriginal) => ({
  ...(await importOriginal<typeof DisplayRefreshModule>()),
  displayRefresh: {
    hz: () => 144,
    measure: async () => 144,
    subscribe: () => () => undefined,
    observe: () => undefined,
  },
}));

const frameRate = `${metaConfig.cookiePrefix}${cookieName.viewerFrameRate}`;
const renderTimeout = `${metaConfig.cookiePrefix}${cookieName.renderTimeout}`;

const renderSettings = (): void => {
  render(
    <TooltipProvider>
      <RenderingSettings />
    </TooltipProvider>,
  );
};

describe('RenderingSettings', () => {
  beforeAll(() => {
    // Radix Select reads both as it opens; jsdom has neither.
    HTMLElement.prototype.hasPointerCapture = () => false;
    HTMLElement.prototype.scrollIntoView = () => undefined;
  });

  afterEach(() => {
    store.remove(frameRate);
    store.remove(renderTimeout);
  });

  it('should show the defaults, naming the display refresh rate at Native', () => {
    renderSettings();
    expect(screen.getByRole('combobox', { name: 'Frame rate' })).toHaveTextContent('Native (144 Hz)');
    expect(screen.getByRole('combobox', { name: 'Render timeout' })).toHaveTextContent('3 min');
  });

  it('should store a 60 fps cap, named with the rate it gives on this display', async () => {
    const user = userEvent.setup();
    renderSettings();
    await user.click(screen.getByRole('combobox', { name: 'Frame rate' }));
    await user.click(screen.getByRole('option', { name: '60 fps (72 here)' }));
    expect(store.get(frameRate)).toBe('60');
  });

  it('should store the timeout in milliseconds, 0 for Disabled', async () => {
    const user = userEvent.setup();
    renderSettings();
    await user.click(screen.getByRole('combobox', { name: 'Render timeout' }));
    await user.click(screen.getByRole('option', { name: 'Disabled' }));
    expect(store.get(renderTimeout)).toBe(0);
    expect(screen.getByRole('combobox', { name: 'Render timeout' })).toHaveTextContent('Disabled');
  });
});
