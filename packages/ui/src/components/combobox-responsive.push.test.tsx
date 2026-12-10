import * as React from 'react';
import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ComboBoxResponsive } from '#components/combobox-responsive.js';
import type { ComboBoxGroup } from '#components/combobox-responsive.js';
import { Drawer, DrawerContent, DrawerPushPage, DrawerTitle } from '#components/drawer.js';
import type { DrawerPlacement } from '#components/drawer.js';
import { PushPageHostProvider, pushPageHostClass, usePushPageHostState } from '#components/view-stack.js';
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

const unitGroups: readonly ComboBoxGroup[] = [
  {
    key: 'units',
    rows: [
      { value: 'mm', title: 'Millimetres' },
      { value: 'in', title: 'Inches' },
    ],
  },
];

function UnitPicker({ onSelect }: { readonly onSelect?: (value: string) => void }): React.JSX.Element {
  const [unit, setUnit] = useState('mm');
  return (
    <ComboBoxResponsive
      title='Unit'
      description='Choose the unit.'
      groups={unitGroups}
      value={unit}
      onSelect={(next) => {
        setUnit(next);
        onSelect?.(next);
      }}
    >
      <button type='button'>Unit: {unit}</button>
    </ComboBoxResponsive>
  );
}

/** A drawer holding a picker: floating as a viewer settings sheet is, or docked as a workbench pane is. */
function Sheet({
  placement = 'floating',
  onSelect,
}: {
  readonly placement?: DrawerPlacement;
  readonly onSelect?: (value: string) => void;
}): React.JSX.Element {
  return (
    <ResponsiveSurfaceProvider isMobile container={undefined}>
      <Drawer open>
        <DrawerContent placement={placement} aria-describedby={undefined}>
          <DrawerTitle>Viewer settings</DrawerTitle>
          <UnitPicker onSelect={onSelect} />
        </DrawerContent>
      </Drawer>
    </ResponsiveSurfaceProvider>
  );
}

const drawerContents = (): Element[] => [...document.querySelectorAll('[data-slot=drawer-content]')];

describe('ComboBoxResponsive inside a drawer on a phone (OP19)', () => {
  it('should push its list as a page of the same drawer, never a second drawer', async () => {
    render(<Sheet />);
    fireEvent.click(screen.getByRole('button', { name: 'Unit: mm' }));
    const page = await screen.findByRole('region', { name: 'Unit' });
    expect(drawerContents()).toHaveLength(1);
    expect(page.closest('[data-slot=drawer-content]')).toHaveAttribute('data-pushed');
    expect(screen.getByRole('button', { name: 'Back' }).closest('[data-slot=header-bar-start]')).not.toBeNull();
    // The content it replaces stays mounted, hidden by the host.
    expect(screen.getByText('Viewer settings')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Millimetres/u })).toBeInTheDocument();
  });

  it('should step back to the drawer content on a choice, with the trigger focused', async () => {
    const onSelect = vi.fn<(value: string) => void>();
    render(<Sheet onSelect={onSelect} />);
    const trigger = screen.getByRole('button', { name: 'Unit: mm' });
    act(() => {
      trigger.focus();
    });
    fireEvent.click(trigger);
    await screen.findByRole('region', { name: 'Unit' });
    fireEvent.click(screen.getByRole('option', { name: /Inches/u }));
    expect(onSelect).toHaveBeenCalledWith('in');
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'Unit' })).not.toBeInTheDocument();
    });
    expect(drawerContents()[0]).not.toHaveAttribute('data-pushed');
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Unit: in' })).toHaveFocus();
    });
  });

  it('should close the page with Back and with Escape, leaving the drawer open', async () => {
    render(<Sheet />);
    fireEvent.click(screen.getByRole('button', { name: 'Unit: mm' }));
    await screen.findByRole('region', { name: 'Unit' });
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'Unit' })).not.toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Unit: mm' }));
    await screen.findByRole('region', { name: 'Unit' });
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'Unit' })).not.toBeInTheDocument();
    });
    expect(drawerContents()).toHaveLength(1);
  });

  it('should push its list as a page of a docked pane too, never a second drawer', async () => {
    render(<Sheet placement='docked' />);
    fireEvent.click(screen.getByRole('button', { name: 'Unit: mm' }));
    const page = await screen.findByRole('region', { name: 'Unit' });
    expect(drawerContents()).toHaveLength(1);
    expect(page.closest('[data-slot=drawer-content]')).toHaveAttribute('data-pushed');
    expect(page.closest('[data-slot=drawer-content]')).toHaveAttribute('data-placement', 'docked');
    // The pane's content stays mounted under the page.
    expect(screen.getByText('Viewer settings')).toBeInTheDocument();
  });

  it('should step back to a docked pane on a choice, on Back and on Escape, with the trigger focused', async () => {
    const onSelect = vi.fn<(value: string) => void>();
    render(<Sheet placement='docked' onSelect={onSelect} />);
    const trigger = screen.getByRole('button', { name: 'Unit: mm' });
    act(() => {
      trigger.focus();
    });
    fireEvent.click(trigger);
    await screen.findByRole('region', { name: 'Unit' });
    fireEvent.click(screen.getByRole('option', { name: /Inches/u }));
    expect(onSelect).toHaveBeenCalledWith('in');
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'Unit' })).not.toBeInTheDocument();
    });
    expect(drawerContents()[0]).not.toHaveAttribute('data-pushed');
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Unit: in' })).toHaveFocus();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Unit: in' }));
    await screen.findByRole('region', { name: 'Unit' });
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'Unit' })).not.toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Unit: in' }));
    await screen.findByRole('region', { name: 'Unit' });
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'Unit' })).not.toBeInTheDocument();
    });
    expect(drawerContents()).toHaveLength(1);
    expect(drawerContents()[0]).not.toHaveAttribute('data-pushed');
  });
});

/** A page pushed in the drawer that holds a picker: the picker's page stacks on it (depth 2). */
function StackedSheet(): React.JSX.Element {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <ResponsiveSurfaceProvider isMobile container={undefined}>
      <Drawer open>
        <DrawerContent aria-describedby={undefined}>
          <DrawerTitle>Settings</DrawerTitle>
          <button
            type='button'
            onClick={() => {
              setIsOpen(true);
            }}
          >
            Display
          </button>
          {isOpen ? (
            <DrawerPushPage
              title='Display'
              onBack={() => {
                setIsOpen(false);
              }}
            >
              <UnitPicker />
            </DrawerPushPage>
          ) : null}
        </DrawerContent>
      </Drawer>
    </ResponsiveSurfaceProvider>
  );
}

describe('DrawerPushPage stacking', () => {
  it('should stack pages to any depth, show only the top one, and step back one at a time', async () => {
    render(<StackedSheet />);
    fireEvent.click(screen.getByRole('button', { name: 'Display' }));
    const display = await screen.findByRole('region', { name: 'Display' });
    fireEvent.click(screen.getByRole('button', { name: 'Unit: mm' }));
    const unit = await screen.findByRole('region', { name: 'Unit' });
    expect(display).not.toBeVisible();
    expect(unit).toBeVisible();
    expect(drawerContents()).toHaveLength(1);

    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'Unit' })).not.toBeInTheDocument();
    });
    expect(screen.getByRole('region', { name: 'Display' })).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'Display' })).not.toBeInTheDocument();
    });
    expect(drawerContents()[0]).not.toHaveAttribute('data-pushed');
  });
});

describe('DrawerPushPage heading', () => {
  it('should draw a heading of its own in the header and keep the title as the page name', async () => {
    render(
      <Drawer open>
        <DrawerContent aria-describedby={undefined}>
          <DrawerTitle>Chat</DrawerTitle>
          <DrawerPushPage
            title='Tasks'
            heading={
              <span data-slot='heading-row'>
                Tasks <span aria-hidden>1/3</span>
              </span>
            }
            onBack={() => undefined}
          >
            Body
          </DrawerPushPage>
        </DrawerContent>
      </Drawer>,
    );
    const page = await screen.findByRole('region', { name: 'Tasks' });
    const header = page.querySelector('[data-slot=push-page-header]');
    expect(header?.querySelector('h2 [data-slot=heading-row]')).toHaveTextContent('Tasks 1/3');
    expect(screen.getByRole('button', { name: 'Back' })).toBeInTheDocument();
  });
});

/** The Settings page's host (OP93): a page, not a drawer, that keeps its page open on a choice. */
function SettingsPage({
  isMobile,
  close,
}: {
  readonly isMobile: boolean;
  readonly close: () => void;
}): React.JSX.Element {
  const pages = usePushPageHostState({ close, isKeptOnSelect: true });
  return (
    <ResponsiveSurfaceProvider isMobile={isMobile} container={undefined}>
      <PushPageHostProvider value={pages.host}>
        {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- routes Escape as a dialog would. */}
        <div
          data-pushed={pages.isPushed ? '' : undefined}
          className={pushPageHostClass}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              pages.handleEscape(event.nativeEvent);
            }
          }}
        >
          <h2>General</h2>
          <UnitPicker />
          <div ref={pages.layerRef} data-slot='push-page-layer' className='contents' />
        </div>
      </PushPageHostProvider>
    </ResponsiveSurfaceProvider>
  );
}

describe('the Settings page host (OP93)', () => {
  it('should push a page with Back and Close, keep it open on a choice, and return focus to the row on Back', async () => {
    const close = vi.fn();
    const user = userEvent.setup();
    render(<SettingsPage isMobile close={close} />);
    const trigger = screen.getByRole('button', { name: 'Unit: mm' });
    await user.click(trigger);
    const page = await screen.findByRole('region', { name: 'Unit' });
    expect(document.querySelector('[data-slot=drawer-content]')).toBeNull();
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('option', { name: /Inches/u }));
    expect(page).toBeInTheDocument();
    expect(
      screen.getByRole('option', { name: /Inches/u }).querySelector('[data-slot=combobox-row-check]'),
    ).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'Unit' })).not.toBeInTheDocument();
    });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Unit: in' })).toHaveFocus();
    });

    await user.click(screen.getByRole('button', { name: 'Unit: in' }));
    await screen.findByRole('region', { name: 'Unit' });
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(close).toHaveBeenCalledOnce();
  });

  it('should open the popover on a wide screen', async () => {
    const user = userEvent.setup();
    render(<SettingsPage isMobile={false} close={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Unit: mm' }));
    await screen.findByRole('dialog');
    expect(screen.queryByRole('region', { name: 'Unit' })).not.toBeInTheDocument();
  });
});

type Fruit = { readonly name: string };

/** A picker with a sub-view and a dismissal hook, as a composer's + menu has, opened by a tap that focuses nothing. */
function FruitPicker({ onClose }: { readonly onClose: () => void }): React.JSX.Element {
  return (
    <ComboBoxResponsive<Fruit>
      title='Fruit'
      description='Choose a fruit.'
      groupedItems={[{ name: '', items: [{ name: 'Apple' }] }]}
      subViews={[
        {
          id: 'citrus',
          title: 'Citrus',
          label: <span>Citrus</span>,
          groupedItems: [{ name: '', items: [{ name: 'Lemon' }] }],
        },
      ]}
      getValue={(fruit) => fruit.name}
      renderLabel={(fruit) => fruit.name}
      isSearchEnabled={false}
      onClose={onClose}
    >
      <button type='button'>Fruit</button>
    </ComboBoxResponsive>
  );
}

function FruitPane({ onClose }: { readonly onClose: () => void }): React.JSX.Element {
  return (
    <ResponsiveSurfaceProvider isMobile container={undefined}>
      <Drawer open>
        <DrawerContent placement='docked' aria-describedby={undefined}>
          <DrawerTitle>Chat</DrawerTitle>
          <FruitPicker onClose={onClose} />
        </DrawerContent>
      </Drawer>
    </ResponsiveSurfaceProvider>
  );
}

describe('a pushed page returning focus to its trigger', () => {
  /* A tap on iOS focuses no button: what held focus as the page opened is not its trigger. */
  const openByTap = async (): Promise<HTMLElement> => {
    const trigger = screen.getByRole('button', { name: 'Fruit' });
    act(() => {
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
    });
    fireEvent.click(trigger);
    await screen.findByRole('region', { name: 'Fruit' });
    expect(trigger).not.toHaveFocus();
    return trigger;
  };

  const expectClosedOnTrigger = async (trigger: HTMLElement): Promise<void> => {
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: /Fruit|Citrus/u })).not.toBeInTheDocument();
    });
    await waitFor(() => {
      expect(trigger).toHaveFocus();
    });
  };

  it('should focus the trigger after Back, never handing the close to onClose', async () => {
    const onClose = vi.fn<() => void>();
    render(<FruitPane onClose={onClose} />);
    const trigger = await openByTap();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await expectClosedOnTrigger(trigger);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('should focus the trigger after Escape', async () => {
    const onClose = vi.fn<() => void>();
    render(<FruitPane onClose={onClose} />);
    const trigger = await openByTap();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await expectClosedOnTrigger(trigger);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('should focus the trigger after stepping back from a sub-view to the root and closing', async () => {
    const onClose = vi.fn<() => void>();
    render(<FruitPane onClose={onClose} />);
    const trigger = await openByTap();
    fireEvent.click(screen.getByRole('option', { name: /Citrus/u }));
    await screen.findByRole('region', { name: 'Citrus' });
    fireEvent.click(screen.getByRole('button', { name: 'Back to Fruit' }));
    await screen.findByRole('region', { name: 'Fruit' });
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await expectClosedOnTrigger(trigger);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('should focus the trigger after a choice in a sub-view', async () => {
    render(<FruitPane onClose={vi.fn<() => void>()} />);
    const trigger = await openByTap();
    fireEvent.click(screen.getByRole('option', { name: /Citrus/u }));
    await screen.findByRole('region', { name: 'Citrus' });
    fireEvent.click(screen.getByRole('option', { name: /Lemon/u }));
    await expectClosedOnTrigger(trigger);
  });

  it('should return focus to the control a bare page names, not to what held focus as it opened', async () => {
    function Page(): React.JSX.Element {
      const [isOpen, setIsOpen] = useState(false);
      const opener = React.useRef<HTMLButtonElement>(null);
      return (
        <ResponsiveSurfaceProvider isMobile container={undefined}>
          <Drawer open>
            <DrawerContent aria-describedby={undefined}>
              <DrawerTitle>Settings</DrawerTitle>
              <input aria-label='Name' />
              <button
                ref={opener}
                type='button'
                onClick={() => {
                  setIsOpen(true);
                }}
              >
                Display
              </button>
              {isOpen ? (
                <DrawerPushPage
                  title='Display'
                  returnFocus={() => opener.current ?? undefined}
                  onBack={() => {
                    setIsOpen(false);
                  }}
                />
              ) : null}
            </DrawerContent>
          </Drawer>
        </ResponsiveSurfaceProvider>
      );
    }
    render(<Page />);
    act(() => {
      screen.getByRole('textbox', { name: 'Name' }).focus();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Display' }));
    await screen.findByRole('region', { name: 'Display' });
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Display' })).toHaveFocus();
    });
  });
});
