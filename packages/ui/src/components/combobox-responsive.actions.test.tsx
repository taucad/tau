import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ComboBoxResponsive } from '#components/combobox-responsive.js';
import type { ComboBoxActionGroup } from '#components/combobox-responsive.js';
import { ResponsiveSurfaceProvider } from '#hooks/use-mobile.js';

beforeAll(() => {
  globalThis.HTMLElement.prototype.scrollIntoView = vi.fn();
});

beforeEach(() => {
  // Vaul reads the media query when a drawer opens; jsdom has none.
  vi.stubGlobal(
    'matchMedia',
    (query: string): MediaQueryList =>
      ({
        matches: false,
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }) as unknown as MediaQueryList,
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The location picker's shape: its choices, then a recovery card and a card of two actions. */
function LocationPicker({
  isMobile,
  onConnect = vi.fn(),
  onRecover = vi.fn(),
}: {
  readonly isMobile: boolean;
  readonly onConnect?: () => void;
  readonly onRecover?: () => void;
}): React.JSX.Element {
  const actions: ComboBoxActionGroup[] = [
    {
      id: 'recovery',
      actions: [{ id: 'recover', label: 'Grant access', icon: <svg data-testid='grant-icon' />, onSelect: onRecover }],
    },
    {
      id: 'locations',
      actions: [
        { id: 'connect', label: 'Connect a folder…', icon: <svg />, onSelect: onConnect },
        { id: 'manage', label: 'Manage locations…', icon: <svg />, onSelect: vi.fn() },
      ],
    },
  ];
  return (
    <ResponsiveSurfaceProvider isMobile={isMobile} container={undefined}>
      <ComboBoxResponsive
        title='Select a project location'
        description='Choose where new project files are stored.'
        groupedItems={[{ name: 'Create in', items: ['Home', 'Projects'] }]}
        getValue={(item) => item}
        renderLabel={(item) => item}
        searchPlaceHolder='Search locations…'
        isSearchEnabled
        actions={actions}
      >
        <button type='button'>Location</button>
      </ComboBoxResponsive>
    </ResponsiveSurfaceProvider>
  );
}

const optionNames = (): string[] => screen.getAllByRole('option').map((option) => option.textContent);

describe('ComboBoxResponsive actions', () => {
  it.each([
    ['a desktop popover', false],
    ['a phone drawer', true],
  ])('should draw each action group as a group of the list after its choices in %s', async (_surface, isMobile) => {
    render(<LocationPicker isMobile={isMobile} />);
    fireEvent.click(screen.getByRole('button', { name: 'Location' }));

    expect(await screen.findByRole('option', { name: 'Grant access' })).toBeDefined();
    expect(optionNames()).toEqual(['Home', 'Projects', 'Grant access', 'Connect a folder…', 'Manage locations…']);
    // Each group is a group of the list's own (a drawer card on a phone), apart from the choices and each other.
    const groupOf = (name: string): Element | undefined =>
      screen.getByRole('option', { name }).closest('[data-slot="command-group"]') ?? undefined;
    expect(groupOf('Grant access')).not.toBe(groupOf('Home'));
    expect(groupOf('Grant access')).not.toBe(groupOf('Connect a folder…'));
    expect(groupOf('Connect a folder…')).toBe(groupOf('Manage locations…'));
    expect(screen.getByRole('option', { name: 'Grant access' }).closest('[data-slot="command-list"]')).toBe(
      screen.getByRole('option', { name: 'Home' }).closest('[data-slot="command-list"]'),
    );
    // The icon sits in the shared row's icon slot.
    expect(screen.getByTestId('grant-icon').closest('[data-slot="combobox-row-leading"]')).not.toBeNull();
  });

  it('should run an action when it is chosen, leaving the list open', async () => {
    const onConnect = vi.fn();
    render(<LocationPicker isMobile={false} onConnect={onConnect} />);
    fireEvent.click(screen.getByRole('button', { name: 'Location' }));

    fireEvent.click(await screen.findByRole('option', { name: 'Connect a folder…' }));

    expect(onConnect).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('option', { name: 'Home' })).toBeDefined();
  });

  it('should reach an action with the arrows and run it with Enter', async () => {
    const user = userEvent.setup();
    const onRecover = vi.fn();
    render(<LocationPicker isMobile={false} onRecover={onRecover} />);
    await user.click(screen.getByRole('button', { name: 'Location' }));
    await screen.findByRole('option', { name: 'Grant access' });

    await user.keyboard('{ArrowDown}{ArrowDown}');
    expect(screen.getByRole('option', { name: 'Grant access' }).getAttribute('aria-selected')).toBe('true');
    await user.keyboard('{Enter}');

    expect(onRecover).toHaveBeenCalledTimes(1);
  });

  it('should hide the actions while a search filters the choices', async () => {
    const user = userEvent.setup();
    render(<LocationPicker isMobile={false} />);
    await user.click(screen.getByRole('button', { name: 'Location' }));

    await user.type(screen.getByPlaceholderText('Search locations…'), 'proj');

    expect(optionNames()).toEqual(['Projects']);
    await user.clear(screen.getByPlaceholderText('Search locations…'));
    expect(within(screen.getByRole('listbox')).getAllByRole('option')).toHaveLength(5);
  });
});
