import { useState } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ComboBoxResponsive } from '#components/combobox-responsive.js';
import type { ComboBoxSubView } from '#components/combobox-responsive.js';
import { comboBoxSearchThreshold, countSearchableItems, resolveSearchEnabled } from '#components/combobox-search.js';
import type { ComboBoxSearchSetting } from '#components/combobox-search.js';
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

const items = (count: number, prefix = 'Item'): string[] =>
  Array.from({ length: count }, (_, index) => `${prefix} ${index + 1}`);

describe('resolveSearchEnabled', () => {
  it('searches above eight items, not at eight', () => {
    expect(comboBoxSearchThreshold).toBe(8);
    expect(resolveSearchEnabled('auto', { groupedItems: [{ items: items(8) }] })).toBe(false);
    expect(resolveSearchEnabled('auto', { groupedItems: [{ items: items(9) }] })).toBe(true);
  });

  it('counts every level below, a level whose own search is off included, and no navigation row', () => {
    /* Six here and three a level down: nine searchable items, though only six rows and one More row show. */
    const level = { groupedItems: [{ items: items(6) }], subViews: [{ groupedItems: [{ items: items(3) }] }] };
    expect(countSearchableItems(level)).toBe(9);
    expect(resolveSearchEnabled('auto', level)).toBe(true);
    expect(resolveSearchEnabled('auto', { groupedItems: [{ items: items(5) }], subViews: [level] })).toBe(true);
    expect(countSearchableItems({ groupedItems: [], subViews: [{ groupedItems: [] }] })).toBe(0);
  });

  it('obeys a forced setting, and searches a paged list whenever it is auto', () => {
    expect(resolveSearchEnabled(true, { groupedItems: [] })).toBe(true);
    expect(resolveSearchEnabled(false, { groupedItems: [{ items: items(40) }] })).toBe(false);
    expect(resolveSearchEnabled('auto', { groupedItems: [{ items: items(2) }] }, { isPaged: true })).toBe(true);
  });

  it('lets a sub-view set its own search, off or on, in place of the picker’s', () => {
    const off: ComboBoxSubView<string> = {
      id: 'off',
      label: 'Off',
      title: 'Off',
      groupedItems: [],
      isSearchEnabled: false,
    };
    const auto: ComboBoxSubView<string> = { ...off, isSearchEnabled: 'auto' };
    // @ts-expect-error A sub-view's setting is a search setting, nothing else.
    const wrong: ComboBoxSubView<string> = { ...off, isSearchEnabled: 'always' };
    expect([off.isSearchEnabled, auto.isSearchEnabled, wrong.id]).toEqual([false, 'auto', 'off']);
  });
});

/** Six top-level kernels, five under More kernels, and a level with its own search off. */
function Picker({
  setting = 'auto',
  onSelect = () => undefined,
  isDisabled,
}: {
  readonly setting?: ComboBoxSearchSetting;
  readonly onSelect?: (value: string) => void;
  readonly isDisabled?: (item: string) => boolean;
}): React.JSX.Element {
  const [search, setSearch] = useState('');
  return (
    <ComboBoxResponsive
      title='Kernel'
      description='Choose a kernel.'
      groupedItems={[{ name: 'Featured', items: items(6, 'Featured') }]}
      subViews={[
        {
          id: 'more',
          label: <span>More kernels</span>,
          title: 'More kernels',
          groupedItems: [{ name: 'Web', items: items(5, 'Web') }],
          isSearchEnabled: false,
        },
      ]}
      search={search}
      getValue={(item) => item}
      renderLabel={(item) => item}
      searchPlaceHolder='Search kernels'
      isSearchEnabled={setting}
      onSearchChange={setSearch}
      onSelect={onSelect}
      isDisabled={isDisabled}
    >
      <button type='button'>Open</button>
    </ComboBoxResponsive>
  );
}

const open = async (
  isMobile: boolean,
  setting?: ComboBoxSearchSetting,
  props: Omit<React.ComponentProps<typeof Picker>, 'setting'> = {},
): Promise<void> => {
  const user = userEvent.setup();
  render(
    <ResponsiveSurfaceProvider isMobile={isMobile} container={undefined}>
      <Picker setting={setting} {...props} />
    </ResponsiveSurfaceProvider>,
  );
  await user.click(screen.getByRole('button', { name: 'Open' }));
  await screen.findByRole('dialog');
};

describe('ComboBoxResponsive search per level', () => {
  it('shows an inline field on a wide screen, and lists a search’s matches below under their level’s title', async () => {
    await open(false);
    const field = screen.getByRole('combobox');
    await userEvent.type(field, 'Web 2');
    const group = screen.getByRole('group', { name: 'More kernels' });
    expect(within(group).getByRole('option', { name: 'Web 2' })).toBeInTheDocument();
  });

  it('hides the field on a level whose own search is off', async () => {
    await open(false);
    fireEvent.click(screen.getByRole('option', { name: 'More kernels' }));
    await waitFor(() => {
      expect(screen.getByRole('option', { name: 'Web 1' })).toBeInTheDocument();
    });
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('highlights the first match that can be chosen, so Enter skips a disabled one', async () => {
    const onSelect = vi.fn();
    await open(false, undefined, { onSelect, isDisabled: (item) => item === 'Web 1' });
    const field = screen.getByRole('combobox');
    await userEvent.type(field, 'Web');
    await userEvent.keyboard('{Enter}');
    expect(onSelect).toHaveBeenCalledWith('Web 2');
  });

  it('highlights nothing once every match of an open search becomes disabled', async () => {
    const onSelect = vi.fn();
    const user = userEvent.setup();
    const view = (isDisabled?: (item: string) => boolean): React.JSX.Element => (
      <ResponsiveSurfaceProvider isMobile={false} container={undefined}>
        <Picker onSelect={onSelect} isDisabled={isDisabled} />
      </ResponsiveSurfaceProvider>
    );
    const { rerender } = render(view());
    await user.click(screen.getByRole('button', { name: 'Open' }));
    await user.type(await screen.findByRole('combobox'), 'Web 2');
    expect(screen.getByRole('option', { name: 'Web 2' })).toHaveAttribute('aria-selected', 'true');

    rerender(view((item) => item.startsWith('Web')));
    await waitFor(() => {
      expect(screen.getByRole('option', { name: 'Web 2' })).toHaveAttribute('aria-selected', 'false');
    });
    await user.keyboard('{Enter}');
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('starts unfiltered when it opens again, a controlled search included', async () => {
    const user = userEvent.setup();
    await open(false);
    await user.type(screen.getByRole('combobox'), 'Web 2');
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    await user.click(screen.getByRole('button', { name: 'Open' }));
    expect(await screen.findByRole('combobox')).toHaveValue('');
    expect(screen.getByRole('option', { name: 'Featured 1' })).toBeInTheDocument();
  });

  it('shows no field when forced off, though the level holds more than eight', async () => {
    await open(false, false);
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  describe('in a sheet', () => {
    it('heads the level with its title and a magnifier, and no field until it is tapped', async () => {
      await open(true);
      expect(screen.getByRole('heading', { name: 'Kernel' })).toBeInTheDocument();
      expect(screen.queryByRole('combobox')).toBeNull();
      const magnifier = screen.getByRole('button', { name: 'Search' });

      fireEvent.click(magnifier);
      const field = await screen.findByRole('combobox');
      expect(field).toHaveFocus();
      fireEvent.change(field, { target: { value: 'Web 3' } });
      expect(screen.getByRole('option', { name: 'Web 3' })).toBeInTheDocument();

      /* The X clears the search, restores the title and hands focus back to the magnifier. */
      fireEvent.click(screen.getByRole('button', { name: 'Close search' }));
      expect(screen.queryByRole('combobox')).toBeNull();
      expect(screen.getByRole('heading', { name: 'Kernel' })).toBeVisible();
      expect(screen.getByRole('button', { name: 'Search' })).toHaveFocus();
      expect(screen.getByRole('option', { name: 'Featured 1' })).toBeInTheDocument();
      expect(screen.queryByRole('option', { name: 'Web 3' })).toBeNull();
    });

    it('lets Enter press a header button instead of choosing the highlighted row', async () => {
      const onSelect = vi.fn();
      await open(true, undefined, { onSelect });
      const magnifier = screen.getByRole('button', { name: 'Search' });
      fireEvent.keyDown(magnifier, { key: 'Enter' });
      expect(onSelect).not.toHaveBeenCalled();
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    it('closes the search on the first Escape and the sheet only on the second', async () => {
      await open(true);
      fireEvent.click(screen.getByRole('button', { name: 'Search' }));
      const field = await screen.findByRole('combobox');

      fireEvent.keyDown(field, { key: 'Escape' });
      await waitFor(() => {
        expect(screen.queryByRole('combobox')).toBeNull();
      });
      expect(screen.getByRole('dialog')).toBeInTheDocument();

      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull();
      });
    });

    it('draws the field’s entrance only where motion is allowed', async () => {
      await open(true);
      expect(document.querySelector('[data-slot=combobox-drawer-header]')).toHaveClass(
        'motion-safe:animate-in',
        'motion-safe:fade-in',
      );
      fireEvent.click(screen.getByRole('button', { name: 'Search' }));
      await screen.findByRole('combobox');
      const header = document.querySelector('[data-slot=combobox-search-header]');
      expect(header?.className).not.toMatch(/(?:^|\s)animate-in/u);
      expect(header).toHaveClass('motion-safe:animate-in');
    });
  });
});

/** A picker built from its levels, for the cases the kernel picker above does not cover. */
function Levels({
  groupedItems,
  subViews,
  initialSearch = '',
  onSelect = () => undefined,
  isDisabled,
}: {
  readonly groupedItems: ReadonlyArray<{ name: string; items: string[] }>;
  readonly subViews?: ReadonlyArray<ComboBoxSubView<string>>;
  readonly initialSearch?: string;
  readonly onSelect?: (value: string) => void;
  readonly isDisabled?: (item: string) => boolean;
}): React.JSX.Element {
  const [search, setSearch] = useState(initialSearch);
  return (
    <ComboBoxResponsive
      title='Pick'
      description='Pick one.'
      groupedItems={[...groupedItems]}
      subViews={subViews}
      search={search}
      getValue={(item) => item}
      renderLabel={(item) => item}
      searchPlaceHolder='Search'
      onSearchChange={setSearch}
      onSelect={onSelect}
      isDisabled={isDisabled}
    >
      <button type='button'>Open</button>
    </ComboBoxResponsive>
  );
}

const openLevels = async (isMobile: boolean, props: React.ComponentProps<typeof Levels>) => {
  const user = userEvent.setup();
  const view = render(
    <ResponsiveSurfaceProvider isMobile={isMobile} container={undefined}>
      <Levels {...props} />
    </ResponsiveSurfaceProvider>,
  );
  await user.click(screen.getByRole('button', { name: 'Open' }));
  await screen.findByRole('dialog');
  return { user, view };
};

describe('ComboBoxResponsive levels', () => {
  it('takes arrows and Enter on a wide screen when a short list has no search field', async () => {
    const onSelect = vi.fn();
    const { user } = await openLevels(false, { groupedItems: [{ name: 'Rows', items: ['A', 'B', 'C'] }], onSelect });
    expect(screen.queryByRole('combobox')).toBeNull();
    await waitFor(() => {
      expect(document.activeElement).toHaveAttribute('data-slot', 'command');
    });
    await user.keyboard('{ArrowDown}{Enter}');
    expect(onSelect).toHaveBeenCalledWith('B');
  });

  it('opens a sub-view by its path, though another branch holds a view with the same id', async () => {
    const advanced = (items: string[]): ComboBoxSubView<string> => ({
      id: 'advanced',
      label: <span>Advanced</span>,
      title: 'Advanced',
      groupedItems: [{ name: '', items }],
    });
    const { user } = await openLevels(false, {
      groupedItems: [],
      subViews: [
        { id: 'web', label: <span>Web</span>, title: 'Web', groupedItems: [], subViews: [advanced(['Web tuning'])] },
        {
          id: 'desktop',
          label: <span>Desktop</span>,
          title: 'Desktop',
          groupedItems: [],
          subViews: [advanced(['Desktop tuning'])],
        },
      ],
    });
    await user.click(screen.getByRole('option', { name: 'Desktop' }));
    await user.click(await screen.findByRole('option', { name: 'Advanced' }));
    expect(await screen.findByRole('option', { name: 'Desktop tuning' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Web tuning' })).toBeNull();
  });

  it('keeps a level’s group and a sub-view of the same title apart in a search', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const { user } = await openLevels(false, {
        groupedItems: [{ name: 'Advanced', items: items(5, 'Alpha') }],
        subViews: [
          {
            id: 'more',
            label: <span>More</span>,
            title: 'Advanced',
            groupedItems: [{ name: '', items: items(5, 'Alps') }],
          },
        ],
      });
      await user.type(screen.getByRole('combobox'), 'Alp');
      expect(screen.getAllByRole('group', { name: 'Advanced' })).toHaveLength(2);
      expect(error.mock.calls.flat().join(' ')).not.toMatch(/same key/u);
    } finally {
      error.mockRestore();
    }
  });

  it('moves the highlight off a row that turns disabled during a search', async () => {
    const levels = { groupedItems: [{ name: 'Rows', items: items(9, 'Web') }] };
    const { user, view } = await openLevels(false, levels);
    await user.type(screen.getByRole('combobox'), 'Web');
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('option', { name: 'Web 2' })).toHaveAttribute('aria-selected', 'true');
    view.rerender(
      <ResponsiveSurfaceProvider isMobile={false} container={undefined}>
        <Levels {...levels} isDisabled={(item) => item === 'Web 2'} />
      </ResponsiveSurfaceProvider>,
    );
    await waitFor(() => {
      expect(screen.getByRole('option', { name: 'Web 1' })).toHaveAttribute('aria-selected', 'true');
    });
  });

  describe('in a sheet', () => {
    it('shows a query the caller hands in, in the header’s field', async () => {
      await openLevels(true, { groupedItems: [{ name: 'Rows', items: items(9, 'Web') }], initialSearch: 'Web 3' });
      expect(screen.getByRole('combobox')).toHaveValue('Web 3');
    });

    it('keeps the search header at the top of the drawer as its list scrolls', async () => {
      await openLevels(true, { groupedItems: [{ name: 'Rows', items: items(9, 'Web') }] });
      expect(document.querySelector('[data-slot=combobox-drawer-header]')).toHaveClass(
        'sticky',
        'top-(--drawer-handle-height)',
      );
    });
  });
});
