/* @vitest-environment jsdom */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Fragment } from 'react';
import { ComboBoxResponsive } from '#components/combobox-responsive.js';
import type * as DrawerModule from '#components/drawer.js';

const mobileState = vi.hoisted(() => ({ current: false }));
const drawerState = vi.hoisted(() => ({ isInside: false }));

vi.mock('#hooks/use-mobile.js', () => ({
  useIsMobile: (): boolean => mobileState.current,
}));

/** Flatten nested popovers so CommandList mounts without opening Radix modal state. */
vi.mock('#components/popover.js', () => ({
  Popover: ({ children }: { readonly children: React.ReactNode }) => <div data-testid='popover-root'>{children}</div>,
  PopoverTrigger: ({ children }: { readonly children: React.ReactNode }) => (
    <span data-testid='popover-trigger-inner'>{children}</span>
  ),
  PopoverContent: ({ children, className }: { readonly children: React.ReactNode; readonly className?: string }) => (
    <div data-testid='popover-content-test' className={className}>
      {children}
    </div>
  ),
}));

vi.mock('#components/drawer.js', async (importOriginal) => {
  // The real list, so the drawer test sees the rows it divides.
  const { DrawerAction, DrawerBar, DrawerDivider, DrawerList, drawerBarTitleClass } =
    await importOriginal<typeof DrawerModule>();
  return {
    DrawerAction,
    DrawerBar,
    DrawerDivider,
    DrawerList,
    drawerBarTitleClass,
    Drawer: ({ children }: { readonly children: React.ReactNode }) => <div data-testid='drawer-root'>{children}</div>,
    DrawerNestedRoot: ({ children }: { readonly children: React.ReactNode }) => (
      <div data-testid='drawer-nested-root'>{children}</div>
    ),
    DrawerContent: ({ children, className }: { readonly children: React.ReactNode; readonly className?: string }) => (
      <div data-testid='drawer-content-test' className={className}>
        {children}
      </div>
    ),
    DrawerDescription: () => null,
    DrawerClose: ({ children }: { readonly children: React.ReactNode }) => <span>{children}</span>,
    DrawerTitle: ({ children, className }: { readonly children: React.ReactNode; readonly className?: string }) => (
      <h2 data-testid='drawer-title-test' className={className}>
        {children}
      </h2>
    ),
    useIsInsideDrawer: (): boolean => drawerState.isInside,
    DrawerTrigger: ({ children }: { readonly children: React.ReactNode }) => (
      <span data-testid='drawer-trigger-inner'>{children}</span>
    ),
  };
});

vi.mock('#components/loader.js', () => ({
  Loader: (): React.ReactNode => null,
}));

vi.mock('react-virtuoso', () => ({
  Virtuoso: ({
    totalCount,
    itemContent,
  }: {
    readonly totalCount: number;
    readonly itemContent: (index: number) => React.ReactNode;
  }) => (
    <div>
      {Array.from({ length: totalCount }, (_, index) => (
        <Fragment key={index}>{itemContent(index)}</Fragment>
      ))}
    </div>
  ),
}));

type Row = { readonly id: string };

beforeAll(() => {
  // Cmdk scrolls focused items into view; jsdom does not ship `scrollIntoView`.
  globalThis.HTMLElement.prototype.scrollIntoView = vi.fn();
});

describe('ComboBoxResponsive (controlled)', () => {
  const a: Row = { id: 'a' };
  const b: Row = { id: 'b' };

  beforeEach(() => {
    mobileState.current = false;
    drawerState.isInside = false;
  });

  const renderResponsive = (isNested?: boolean): void => {
    render(
      <ComboBoxResponsive<Row>
        title='Pick'
        description='Pick one.'
        groupedItems={[{ name: 'G', items: [a, b] }]}
        getValue={(item) => item.id}
        value={a}
        isSearchEnabled={false}
        renderLabel={(item) => <span>{item.id}</span>}
        placeholder='Pick'
        isNested={isNested}
      >
        <button type='button'>Trigger</button>
      </ComboBoxResponsive>,
    );
  };

  it('uses a popover on desktop', () => {
    renderResponsive();
    expect(screen.getByTestId('popover-root')).toBeInTheDocument();
    expect(screen.getByTestId('popover-content-test')).toBeInTheDocument();
    expect(screen.queryByTestId('drawer-root')).not.toBeInTheDocument();
  });

  it('uses a root drawer on standalone mobile surfaces', () => {
    mobileState.current = true;
    renderResponsive();
    expect(screen.getByTestId('drawer-root')).toBeInTheDocument();
    expect(screen.getByTestId('drawer-content-test')).toBeInTheDocument();
    expect(screen.queryByTestId('drawer-nested-root')).not.toBeInTheDocument();
    expect(screen.queryByTestId('popover-root')).not.toBeInTheDocument();
  });

  it('uses a nested drawer inside mobile chat options', () => {
    mobileState.current = true;
    renderResponsive(true);
    expect(screen.getByTestId('drawer-nested-root')).toBeInTheDocument();
    expect(screen.getByTestId('drawer-content-test')).toBeInTheDocument();
    expect(screen.queryByTestId('drawer-root')).not.toBeInTheDocument();
    expect(screen.queryByTestId('popover-root')).not.toBeInTheDocument();
  });

  it('nests inside another drawer without being told to, with a titled Back control', async () => {
    mobileState.current = true;
    drawerState.isInside = true;
    const onOpenChange = vi.fn<(open: boolean) => void>();
    render(
      <ComboBoxResponsive<Row>
        isOpen
        title='Pick'
        description='Pick one.'
        groupedItems={[{ name: 'G', items: [a, b] }]}
        getValue={(item) => item.id}
        renderLabel={(item) => <span>{item.id}</span>}
        onOpenChange={onOpenChange}
      >
        <button type='button'>Trigger</button>
      </ComboBoxResponsive>,
    );

    expect(screen.getByTestId('drawer-nested-root')).toBeInTheDocument();
    expect(screen.getByTestId('drawer-title-test')).toHaveTextContent('Pick');
    expect(screen.getByTestId('drawer-title-test')).not.toHaveClass('sr-only');
    // A full-width hairline parts the titled bar from the rows, as under every drawer header.
    expect(screen.getByTestId('drawer-content-test').querySelector('[data-slot=drawer-divider]')).not.toHaveClass(
      'mx-4',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('should head a standalone drawer with Close at the start and the centred title, and lay its rows in cards', () => {
    mobileState.current = true;
    renderResponsive();
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
    const header = screen.getByTestId('drawer-content-test').querySelector('[data-slot=combobox-drawer-header]')!;
    expect(header.querySelector('[data-slot=header-bar-start]')).toContainElement(
      screen.getByRole('button', { name: 'Close' }),
    );
    expect(screen.getByTestId('drawer-title-test')).not.toHaveClass('sr-only');
    expect(screen.getByTestId('drawer-title-test')).toHaveClass('text-center');
    expect(screen.getByTestId('drawer-content-test').querySelector('[data-slot=drawer-divider]')).toBeInTheDocument();
    const list = screen.getByTestId('drawer-content-test').querySelector('[data-slot=drawer-list]');
    expect(list).toHaveClass(
      'drawer-row-dividers',
      'drawer-command-rows',
      'drawer-command-cards',
      'drawer-inset-hairlines',
    );
    expect(list?.querySelectorAll('[data-slot=command-item]').length).toBeGreaterThan(0);
  });

  it('should keep a caller width on the popover and span the screen in the drawer', () => {
    const renderWithWidth = (): ReturnType<typeof render> =>
      render(
        <ComboBoxResponsive<Row>
          title='Pick'
          description='Pick one.'
          groupedItems={[{ name: 'G', items: [a, b] }]}
          getValue={(item) => item.id}
          value={a}
          renderLabel={(item) => <span>{item.id}</span>}
          placeholder='Pick'
          className='w-72'
        >
          <button type='button'>Trigger</button>
        </ComboBoxResponsive>,
      );
    mobileState.current = true;
    const { unmount } = renderWithWidth();
    const drawerContent = screen.getByTestId('drawer-content-test');
    expect(drawerContent).toHaveClass('w-auto');
    expect(drawerContent).not.toHaveClass('w-72');
    unmount();
    mobileState.current = false;
    renderWithWidth();
    expect(screen.getByTestId('popover-content-test')).toHaveClass('w-72');
  });

  it('should filter non-virtualized options through the shared search input', async () => {
    render(
      <ComboBoxResponsive<Row>
        title='Pick'
        description='Pick one.'
        groupedItems={[{ name: 'Rows', items: [{ id: 'alpha' }, { id: 'beta' }] }]}
        getValue={(item) => item.id}
        renderLabel={(item) => <span>{item.id}</span>}
        searchPlaceHolder='Filter rows...'
        isSearchEnabled
      >
        <button type='button'>Trigger</button>
      </ComboBoxResponsive>,
    );

    await userEvent.type(screen.getByPlaceholderText('Filter rows...'), 'alpha');

    expect(screen.getByText('alpha')).toBeInTheDocument();
    expect(screen.queryByText('beta')).not.toBeInTheDocument();
  });

  it('should filter virtualized options through the shared search input', async () => {
    render(
      <ComboBoxResponsive<Row>
        title='Pick'
        description='Pick one.'
        groupedItems={[{ name: 'Rows', items: [{ id: 'alpha' }, { id: 'beta' }] }]}
        getValue={(item) => item.id}
        renderLabel={(item) => <span>{item.id}</span>}
        searchPlaceHolder='Filter rows...'
        isSearchEnabled
        withVirtualization
      >
        <button type='button'>Trigger</button>
      </ComboBoxResponsive>,
    );

    await userEvent.type(screen.getByPlaceholderText('Filter rows...'), 'beta');

    expect(screen.queryByText('alpha')).not.toBeInTheDocument();
    expect(screen.getByText('beta')).toBeInTheDocument();
  });

  it('continues a paged search when the loaded page has no match', async () => {
    const loadMore = vi.fn();
    render(
      <ComboBoxResponsive<Row>
        title='Pick'
        description='Pick one.'
        groupedItems={[{ name: 'Rows', items: [{ id: 'alpha' }] }]}
        getValue={(item) => item.id}
        renderLabel={(item) => <span>{item.id}</span>}
        searchPlaceHolder='Filter rows...'
        withVirtualization
        onLoadMore={loadMore}
      >
        <button type='button'>Trigger</button>
      </ComboBoxResponsive>,
    );

    await userEvent.type(screen.getByPlaceholderText('Filter rows...'), 'later-page');
    await vi.waitFor(() => {
      expect(loadMore).toHaveBeenCalledTimes(1);
    });
  });

  it('rebinds dropdown selection highlight when `value` changes across re-renders', () => {
    function RowLabel(props: { readonly row: Row; readonly selected: Row | undefined }) {
      const picked = props.selected?.id === props.row.id;
      return (
        <span data-picked={picked} data-testid={`row-${props.row.id}`}>
          {props.row.id}
        </span>
      );
    }

    const { rerender } = render(
      <ComboBoxResponsive<Row>
        title='Pick'
        description='Pick one.'
        groupedItems={[{ name: 'G', items: [a, b] }]}
        getValue={(item) => item.id}
        value={a}
        isSearchEnabled={false}
        renderLabel={(item, selected) => <RowLabel row={item} selected={selected} />}
        placeholder='Pick'
      >
        <button type='button'>Trigger</button>
      </ComboBoxResponsive>,
    );

    expect(screen.getByTestId('popover-content-test')).toBeInTheDocument();
    expect(screen.getByTestId('row-a').dataset['picked']).toBe('true');
    expect(screen.getByTestId('row-b').dataset['picked']).toBe('false');

    rerender(
      <ComboBoxResponsive<Row>
        title='Pick'
        description='Pick one.'
        groupedItems={[{ name: 'G', items: [a, b] }]}
        getValue={(item) => item.id}
        value={b}
        isSearchEnabled={false}
        renderLabel={(item, selected) => <RowLabel row={item} selected={selected} />}
        placeholder='Pick'
      >
        <button type='button'>Trigger</button>
      </ComboBoxResponsive>,
    );

    expect(screen.getByTestId('row-a').dataset['picked']).toBe('false');
    expect(screen.getByTestId('row-b').dataset['picked']).toBe('true');
  });
});
