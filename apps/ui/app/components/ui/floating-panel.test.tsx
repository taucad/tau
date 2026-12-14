import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FloatingPanel,
  PaneHeader,
  PaneHeaderMenuFill,
  FloatingPanelMenuButton,
  FloatingPanelButtonGroup,
  FloatingPanelContent,
  SheetHeaderStatusContext,
  SheetTitleContext,
  FloatingPanelErrorContent,
} from '#components/ui/floating-panel.js';
import { codeNotOnDeviceCopy } from '#lib/offline-copy.js';
import type { ErrorDetails } from '#lib/error-details.js';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { Drawer, DrawerAction, DrawerBar, DrawerContent, DrawerTitle } from '@taucad/ui/components/drawer';
import { Button } from '@taucad/ui/components/button';
import { PaneSearchRegion } from '@taucad/ui/components/pane-search';
import { PaneHeaderFill, PaneHeaderSlots } from '@taucad/workbench-panes/paneview/pane-header-slots';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@taucad/ui/components/dropdown-menu';

// ── Mocks ──────────────────────────────────────────────────────────────

const mockUseIsMobile = vi.fn(() => false);
vi.mock('@taucad/ui/hooks/use-mobile', () => ({
  useIsMobile: () => mockUseIsMobile(),
}));

const mockUseIsInsideDrawer = vi.fn(() => false);
vi.mock('@taucad/ui/components/drawer', async (importOriginal) => ({
  // The real drawer parts, for a menu that opens as a page of a real drawer.
  ...(await importOriginal<Record<string, unknown>>()),
  useIsInsideDrawer: () => mockUseIsInsideDrawer(),
  drawerActionClass: 'drawer-action',
  DrawerGrabStrip: ({ children }: { readonly children: React.ReactNode }) => (
    <div data-testid='drawer-grab-strip' data-drawer-grab-strip=''>
      {children}
    </div>
  ),
  DrawerHandle: ({ children, ...props }: React.ComponentProps<'div'>) => (
    <div data-testid='drawer-handle' {...props}>
      {children}
    </div>
  ),
  DrawerClose: ({ children, ...props }: React.ComponentProps<'div'>) => (
    <div data-testid='drawer-close' {...props}>
      {children}
    </div>
  ),
}));

const reportUiError = vi.hoisted(() =>
  vi.fn<(error: unknown, details?: ErrorDetails) => Promise<string | undefined>>(async () => undefined),
);
vi.mock('#lib/error-reporting.js', () => ({ reportUiError }));

// ── Helpers ────────────────────────────────────────────────────────────

/** A host's covering-sheet status, one element for every render. */
const sheetStatus = <span data-testid='sheet-status' />;

function renderInPanel(ui: React.ReactNode): ReturnType<typeof render> {
  return render(
    <TooltipProvider>
      <FloatingPanel side='right' isOpen>
        {ui}
      </FloatingPanel>
    </TooltipProvider>,
  );
}

/** In a real docked drawer, where a responsive menu opens as a page of the drawer. */
function renderInDockedDrawer(ui: React.ReactNode): ReturnType<typeof render> {
  return renderInPanel(
    <Drawer open>
      <DrawerContent placement='docked' aria-describedby={undefined}>
        <DrawerTitle>Workbench</DrawerTitle>
        {ui}
      </DrawerContent>
    </Drawer>,
  );
}

function setMobileDrawerContext(): void {
  mockUseIsMobile.mockReturnValue(true);
  mockUseIsInsideDrawer.mockReturnValue(true);
}

// ── Tests ──────────────────────────────────────────────────────────────

/* Every case starts on a wide screen outside a drawer: a case that set a phone or a drawer must not decide what a later
 * one sees, whatever order the cases run in. */
beforeEach(() => {
  mockUseIsMobile.mockReset().mockReturnValue(false);
  mockUseIsInsideDrawer.mockReset().mockReturnValue(false);
});

/** A host's switcher capsule, standing in for the phone workbench's. */
function renderSwitcher(title: string): React.ReactNode {
  return (
    <button type='button' data-slot='pane-switcher'>
      {title}
    </button>
  );
}

/** Whether the elements come in this order in the document. */
const inOrder = (...elements: readonly Element[]): boolean => {
  const all = [...document.querySelectorAll('*')];
  const positions = elements.map((element) => all.indexOf(element));
  return positions.every((position, index) => position >= 0 && (index === 0 || position > positions[index - 1]!));
};

const header = (): HTMLElement => document.querySelector<HTMLElement>('[data-slot=floating-panel-content-header]')!;
const slot = (name: 'start' | 'title' | 'end'): HTMLElement =>
  header().querySelector<HTMLElement>(`[data-slot=header-bar-${name}]`)!;

describe('PaneHeader on a desktop', () => {
  it('matches the desktop Dockview tab-strip height and is no grab strip', () => {
    renderInPanel(<PaneHeader title='Files' />);

    expect(header()).toHaveClass('h-9');
    expect(header()).toHaveAttribute('data-pane-header', 'row');
    expect(header()).not.toHaveAttribute('data-drawer-grab-strip');
  });

  it('should lay out the title, then the actions, then Close', () => {
    renderInPanel(
      <PaneHeader title='Files' actions={<FloatingPanelMenuButton aria-label='New file'>+</FloatingPanelMenuButton>} />,
    );

    const title = screen.getByRole('heading', { level: 2, name: 'Files' });
    const action = screen.getByRole('button', { name: 'New file' });
    const close = screen.getByRole('button', { name: 'Close Files' });
    expect(inOrder(title, action, close)).toBe(true);
    expect(header().querySelector('[data-slot=header-bar]')).toBeNull();
  });

  it('should show the actions and no ⋯ where a pane also gives menu items, which only the phone drawer bar folds', () => {
    renderInPanel(
      <FloatingPanelContent>
        <PaneHeader
          title='Files'
          actions={<FloatingPanelMenuButton aria-label='Create new folder'>+</FloatingPanelMenuButton>}
          menu={<DropdownMenuItem>Create new folder</DropdownMenuItem>}
        />
      </FloatingPanelContent>,
    );

    expect(screen.getByRole('button', { name: 'Create new folder' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'More Files actions' })).not.toBeInTheDocument();
  });

  it('should draw no Close for a panel nothing closes', () => {
    renderInPanel(<PaneHeader title='Project Not Found' hasClose={false} />);

    expect(screen.getByRole('heading', { level: 2, name: 'Project Not Found' })).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('should put the lead before the title control, which stands in for the plain title', () => {
    renderInPanel(
      <PaneHeader
        title='Chat'
        hasClose={false}
        lead={<button type='button'>Toggle lane</button>}
        titleControl={<span data-testid='chat-name'>Bracket</span>}
      />,
    );

    expect(header().firstElementChild).toHaveAccessibleName('Toggle lane');
    expect(screen.getByTestId('chat-name')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Chat' })).not.toBeInTheDocument();
  });

  it('should keep the plain title where a host offers a title control for its phone sheet', () => {
    renderInPanel(
      <SheetTitleContext.Provider value={renderSwitcher}>
        <FloatingPanelContent>
          <PaneHeader title='Files' />
        </FloatingPanelContent>
      </SheetTitleContext.Provider>,
    );

    expect(screen.getByRole('heading', { level: 2, name: 'Files' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Files' })).not.toBeInTheDocument();
  });

  it('should keep the actions visible for a focused action and finish the name fade under it', () => {
    renderInPanel(
      <PaneHeader
        title='Title'
        actions={<FloatingPanelMenuButton aria-label='Test action'>Action</FloatingPanelMenuButton>}
      />,
    );

    const actions = screen
      .getByRole('button', { name: 'Test action' })
      .closest('[data-slot=floating-panel-content-header-actions]');
    // Hidden at rest on md+, revealed by pane hover — and by keyboard focus, so a tabbed-to
    // action is never an invisible focus ring. The slot also carries the fade scrim so a
    // `fade-label` beside it dissolves into the header rather than stopping at a glyph.
    expect(actions?.parentElement).toHaveClass('fade-row', '[--fade-scrim-into:var(--sidebar-background)]');
    expect(actions).toHaveClass(
      'md:opacity-0',
      'group-hover/floating-panel:opacity-100',
      'md:focus-within:opacity-100',
      'fade-action',
      'relative',
      'bg-(--fade-scrim-into)',
    );
  });

  it('should stay revealed while a trigger inside its actions is open (Rule 8)', async () => {
    renderInPanel(
      <PaneHeader
        title='Chat'
        actions={
          <DropdownMenu modal={false}>
            <FloatingPanelMenuButton asChild aria-label='Options'>
              <DropdownMenuTrigger>Options</DropdownMenuTrigger>
            </FloatingPanelMenuButton>
            <DropdownMenuContent>
              <DropdownMenuItem>Rename</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        }
      />,
    );
    const trigger = screen.getByRole('button', { name: 'Options' });
    const actions = trigger.closest('[data-slot=floating-panel-content-header-actions]');

    await userEvent.click(trigger);
    await screen.findByRole('menu');

    // The menu is portaled, so neither hover nor focus-within holds the slot; the open trigger inside it does.
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(actions?.matches(':has([aria-haspopup="menu"][aria-expanded="true"])')).toBe(true);
    expect(actions).toHaveClass('md:opacity-0', 'md:has-trigger-open:opacity-100');
  });

  it('should not interfere with click propagation', async () => {
    const handleClick = vi.fn();
    const handleParentClick = vi.fn();
    const user = userEvent.setup();

    renderInPanel(
      // oxlint-disable-next-line jsx-a11y/no-static-element-interactions, jsx-a11y/click-events-have-key-events -- test harness simulating parent container
      <div onClick={handleParentClick}>
        <PaneHeader
          title='Title'
          actions={
            <FloatingPanelMenuButton aria-label='Test action' onClick={handleClick}>
              Action
            </FloatingPanelMenuButton>
          }
        />
      </div>,
    );

    await user.click(screen.getByRole('button', { name: 'Test action' }));

    expect(handleClick).toHaveBeenCalledOnce();
    expect(handleParentClick).toHaveBeenCalledOnce();
  });

  it('should show no covering-sheet status', () => {
    renderInPanel(
      <SheetHeaderStatusContext.Provider value={sheetStatus}>
        <FloatingPanelContent>
          <PaneHeader title='Terminal' />
        </FloatingPanelContent>
      </SheetHeaderStatusContext.Provider>,
    );

    expect(screen.queryByTestId('sheet-status')).not.toBeInTheDocument();
  });
});

/* Rule 6a: in a phone drawer every pane's header is the same bar, whatever the pane passes. */
describe('PaneHeader in a phone drawer (Rule 6a)', () => {
  beforeEach(() => {
    setMobileDrawerContext();
  });

  it('should put Close at the start, the title in the centre and the actions at the end', () => {
    renderInPanel(
      <FloatingPanelContent>
        <PaneHeader
          title='Files'
          actions={<FloatingPanelMenuButton aria-label='New file'>+</FloatingPanelMenuButton>}
        />
      </FloatingPanelContent>,
    );

    expect(header()).toHaveAttribute('data-pane-header', 'drawer');
    expect(slot('start')).toContainElement(screen.getByRole('button', { name: 'Close Files' }));
    expect(slot('start').querySelectorAll('button')).toHaveLength(1);
    expect(slot('title')).toContainElement(screen.getByRole('heading', { level: 2, name: 'Files' }));
    expect(slot('end')).toContainElement(screen.getByRole('button', { name: 'New file' }));
    expect(slot('end')).not.toContainElement(screen.getByRole('button', { name: 'Close Files' }));
  });

  it('should be a ruled drawer bar inset 16px on both sides, on the drawer surface', () => {
    renderInPanel(
      <FloatingPanelContent>
        <PaneHeader title='Files' />
      </FloatingPanelContent>,
    );

    expect(header()).toHaveClass(
      'h-(--drawer-ruled-bar-height)!',
      'px-4',
      'border-b',
      'in-data-[placement=docked]:bg-(--drawer-surface)',
    );
    expect(header().querySelector('[data-slot=header-bar]')).toHaveClass('px-0');
  });

  it('should give its content the same surface, and no layer that would cover the grabber row', () => {
    renderInPanel(
      <FloatingPanelContent>
        <PaneHeader title='Files' />
      </FloatingPanelContent>,
    );

    const content = document.querySelector('[data-slot=floating-panel-content]');
    expect(content).toHaveClass('in-data-[placement=docked]:bg-(--drawer-surface)');
    expect(content).not.toHaveClass('z-2');
  });

  it('is the sheet’s grab strip, controls and all (I3, W1)', () => {
    renderInPanel(
      <FloatingPanelContent>
        <PaneHeader
          title='Files'
          actions={<FloatingPanelMenuButton aria-label='New file'>New</FloatingPanelMenuButton>}
        />
      </FloatingPanelContent>,
    );

    const strip = screen.getByTestId('drawer-grab-strip');
    expect(strip.firstElementChild).toBe(header());
    for (const name of ['Close Files', 'New file']) {
      const control = screen.getByRole('button', { name });
      expect(strip.contains(control)).toBe(true);
      // No header control opts out of the drag.
      expect(control.closest('[data-vaul-no-drag]')).toBeNull();
    }
  });

  it('leaves a header nested in another panel’s content an ordinary row: only the outermost is under the grabber', () => {
    renderInPanel(
      <FloatingPanelContent>
        <PaneHeader title='Editor' />
        <FloatingPanelContent>
          <PaneHeader title='Open file' hasClose={false} />
        </FloatingPanelContent>
      </FloatingPanelContent>,
    );

    const [outer, inner] = document.querySelectorAll('[data-slot=floating-panel-content-header]');
    expect(screen.getAllByTestId('drawer-grab-strip').map((strip) => strip.firstElementChild)).toEqual([outer]);
    expect(inner).toHaveAttribute('data-pane-header', 'row');
  });

  it('should hand the title to the host’s control, inside the heading, in the centre (OP15)', () => {
    renderInPanel(
      <SheetTitleContext.Provider value={renderSwitcher}>
        <FloatingPanelContent>
          <PaneHeader title='Files' />
        </FloatingPanelContent>
      </SheetTitleContext.Provider>,
    );

    const heading = screen.getByRole('heading', { level: 2, name: 'Files' });
    expect(heading.querySelector('[data-slot=pane-switcher]')).toHaveTextContent('Files');
    expect(slot('title')).toContainElement(heading);
  });

  it('should keep the plain title of a panel nested in another panel', () => {
    renderInPanel(
      <SheetTitleContext.Provider value={renderSwitcher}>
        <FloatingPanelContent>
          <FloatingPanelContent>
            <PaneHeader title='Open file' hasClose={false} />
          </FloatingPanelContent>
        </FloatingPanelContent>
      </SheetTitleContext.Provider>,
    );

    expect(screen.queryByRole('button', { name: 'Open file' })).not.toBeInTheDocument();
  });

  it('should centre the pane’s own title control in place of the plain title', () => {
    renderInPanel(
      <FloatingPanelContent>
        <PaneHeader title='Chat' titleControl={<button type='button'>Bracket design</button>} />
      </FloatingPanelContent>,
    );

    expect(slot('title')).toContainElement(screen.getByRole('button', { name: 'Bracket design' }));
    expect(screen.queryByRole('heading', { name: 'Chat' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close Chat' })).toBeInTheDocument();
  });

  it('should take a pane’s title and actions through its slots, the actions before the header’s own', () => {
    renderInPanel(
      <PaneHeaderSlots>
        <FloatingPanelContent>
          <PaneHeader
            title='Parameters'
            actions={<FloatingPanelMenuButton aria-label='Own'>o</FloatingPanelMenuButton>}
          />
          <PaneHeaderFill name='title'>
            <button type='button'>main.ts</button>
          </PaneHeaderFill>
          <PaneHeaderFill name='end'>
            <button type='button'>Reset</button>
          </PaneHeaderFill>
        </FloatingPanelContent>
      </PaneHeaderSlots>,
    );

    expect(slot('title')).toContainElement(screen.getByRole('button', { name: 'main.ts' }));
    expect(screen.queryByRole('heading', { name: 'Parameters' })).not.toBeInTheDocument();
    const reset = screen.getByRole('button', { name: 'Reset' });
    expect(slot('end')).toContainElement(reset);
    expect(inOrder(reset, screen.getByRole('button', { name: 'Own' }))).toBe(true);
  });

  it('should put the filter toggle last, after the pane’s actions', () => {
    renderInPanel(
      <FloatingPanelContent>
        <PaneHeader
          title='Files'
          actions={<FloatingPanelMenuButton aria-label='New file'>+</FloatingPanelMenuButton>}
        />
        <PaneSearchRegion>
          <input aria-label='Filter files' />
        </PaneSearchRegion>
      </FloatingPanelContent>,
    );

    const buttons = [...slot('end').querySelectorAll('button')].map((button) => button.getAttribute('aria-label'));
    expect(buttons).toEqual(['New file', 'Show filter']);
  });

  it('should fold the pane’s menu items behind one ⋯ in place of its actions, the filter toggle last (Rule 6a)', async () => {
    const onCollapse = vi.fn();
    renderInDockedDrawer(
      <FloatingPanelContent>
        <PaneHeader
          title='Files'
          actions={
            <>
              <FloatingPanelMenuButton aria-label='Create new folder'>+</FloatingPanelMenuButton>
              <FloatingPanelMenuButton aria-label='Collapse all folders'>-</FloatingPanelMenuButton>
            </>
          }
          menu={
            <>
              <DropdownMenuItem>Create new folder</DropdownMenuItem>
              <DropdownMenuItem onSelect={onCollapse}>Collapse all folders</DropdownMenuItem>
            </>
          }
        />
        <PaneSearchRegion>
          <input aria-label='Filter files' />
        </PaneSearchRegion>
      </FloatingPanelContent>,
    );

    const buttons = [...slot('end').querySelectorAll('button')].map((button) => button.getAttribute('aria-label'));
    expect(buttons).toEqual(['More Files actions', 'Show filter']);

    // A click, not a pointer sequence: vaul's drag handling needs pointer capture, which jsdom has not.
    fireEvent.click(screen.getByRole('button', { name: 'More Files actions' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Collapse all folders' }));
    expect(onCollapse).toHaveBeenCalledOnce();
  });

  it('should fold a hosted body’s actions behind the bar’s ⋯, before the filter toggle (Rule 6a)', async () => {
    const onClear = vi.fn();
    renderInDockedDrawer(
      <FloatingPanelContent>
        <PaneHeaderSlots>
          <PaneHeader title='Console' />
          <PaneHeaderMenuFill title='Console'>
            <DropdownMenuItem onSelect={onClear}>Clear logs</DropdownMenuItem>
          </PaneHeaderMenuFill>
          <PaneSearchRegion>
            <input aria-label='Filter logs' />
          </PaneSearchRegion>
        </PaneHeaderSlots>
      </FloatingPanelContent>,
    );

    await vi.waitFor(() => {
      const buttons = [...slot('end').querySelectorAll('button')].map((button) => button.getAttribute('aria-label'));
      expect(buttons).toEqual(['More Console actions', 'Show filter']);
    });

    fireEvent.click(screen.getByRole('button', { name: 'More Console actions' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Clear logs' }));
    expect(onClear).toHaveBeenCalledOnce();
  });

  it('should render nothing for a body’s menu where no drawer bar hosts it', () => {
    renderInPanel(
      <FloatingPanelContent>
        <PaneHeaderMenuFill title='Console'>
          <DropdownMenuItem>Clear logs</DropdownMenuItem>
        </PaneHeaderMenuFill>
      </FloatingPanelContent>,
    );

    expect(screen.queryByRole('button', { name: 'More Console actions' })).not.toBeInTheDocument();
  });

  it('should hand the ⋯ menu’s close to the pane, which may move focus to what an item created', async () => {
    function CreatingHeader(): React.JSX.Element {
      const [isPending, setIsPending] = useState(false);
      return (
        <>
          <PaneHeader
            title='Files'
            menu={
              <DropdownMenuItem
                onSelect={() => {
                  setIsPending(true);
                }}
              >
                Create new folder
              </DropdownMenuItem>
            }
            onMenuCloseAutoFocus={(event) => {
              const input = document.querySelector<HTMLInputElement>('input[aria-label="Folder name"]');
              if (input) {
                event.preventDefault();
                input.focus();
              }
            }}
          />
          {isPending ? <input aria-label='Folder name' /> : null}
        </>
      );
    }
    renderInDockedDrawer(
      <FloatingPanelContent>
        <CreatingHeader />
      </FloatingPanelContent>,
    );

    const more = screen.getByRole('button', { name: 'More Files actions' });
    more.focus();
    fireEvent.click(more);
    fireEvent.click(await screen.findByRole('button', { name: 'Create new folder' }));
    await vi.waitFor(() => {
      expect(screen.getByRole('textbox', { name: 'Folder name' })).toHaveFocus();
    });
  });

  it('should hold both sides at the wider side’s width, so the title column is the bar’s centre (Rule 6a)', async () => {
    /* A DOM without layout draws nothing: each side lays its buttons out 44px wide, 8px apart, and nothing else. */
    const { getBoundingClientRect } = HTMLElement.prototype;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement): DOMRect {
      const side = this.closest('[data-slot=header-bar-start], [data-slot=header-bar-end]');
      if (this.tagName !== 'BUTTON' || side === null) {
        return DOMRect.fromRect({ width: 0 });
      }
      const index = [...side.querySelectorAll('button')].indexOf(this as HTMLButtonElement);
      return DOMRect.fromRect({ x: index * 52, width: 44 });
    };
    try {
      renderInPanel(
        <FloatingPanelContent>
          <PaneHeader title='Files' menu={<DropdownMenuItem>Create new folder</DropdownMenuItem>} />
          <PaneSearchRegion>
            <input aria-label='Filter files' />
          </PaneSearchRegion>
        </FloatingPanelContent>,
      );

      // Measured again once the filter toggle joins the end: ⋯ and the toggle.
      await vi.waitFor(() => {
        expect(slot('end').style.minWidth).toBe('96px');
      });
      expect(slot('start').style.minWidth).toBe('96px');
    } finally {
      HTMLElement.prototype.getBoundingClientRect = getBoundingClientRect;
    }
  });

  it('should show the covering sheet’s status before the actions', () => {
    renderInPanel(
      <SheetHeaderStatusContext.Provider value={sheetStatus}>
        <FloatingPanelContent>
          <PaneHeader
            title='Terminal'
            actions={<FloatingPanelMenuButton aria-label='Clear'>c</FloatingPanelMenuButton>}
          />
        </FloatingPanelContent>
      </SheetHeaderStatusContext.Provider>,
    );

    const status = screen.getByTestId('sheet-status');
    expect(slot('end')).toContainElement(status);
    expect(inOrder(status, screen.getByRole('button', { name: 'Clear' }))).toBe(true);
  });

  it('should wrap Close in DrawerClose and draw it as the solid chrome circle, without the floating blur', () => {
    renderInPanel(
      <FloatingPanelContent>
        <PaneHeader title='Files' />
      </FloatingPanelContent>,
    );

    const close = screen.getByRole('button', { name: 'Close Files' });
    expect(screen.getByTestId('drawer-close')).toContainElement(close);
    expect(close).toHaveClass(
      'max-md:size-(--chrome-size)',
      'max-md:shape-round',
      'max-md:border',
      'max-md:bg-(--chrome-fill)',
    );
    expect(close).not.toHaveClass('max-md:bg-background/70');
    expect(close).not.toHaveClass('max-md:backdrop-blur-lg');
  });

  it('should draw each action as the chrome circle with a single border, and a group as nothing around them', () => {
    renderInPanel(
      <FloatingPanelContent>
        <PaneHeader
          title='Chat'
          actions={
            <FloatingPanelButtonGroup>
              <FloatingPanelMenuButton aria-label='Chat options'>⋮</FloatingPanelMenuButton>
            </FloatingPanelButtonGroup>
          }
        />
      </FloatingPanelContent>,
    );

    const options = screen.getByRole('button', { name: 'Chat options' });
    expect(options).toHaveClass('max-md:size-(--chrome-size)', 'max-md:shape-round', 'max-md:border');
    expect(options).not.toHaveClass('rounded-full!');
    // A bordered group around a bordered button drew the ⋯ a double border.
    const group = screen.getByRole('group');
    for (const drawn of ['border', 'max-md:border', 'max-md:rounded-full', 'max-md:bg-background/70']) {
      expect(group).not.toHaveClass(drawn);
    }
  });

  it('should draw every header control in the one sheet-header look of a pushed page’s Back: the white chrome fill and the soft shadow', () => {
    /* The operator's report (2026-12-14): a pane's Close and title capsule showed the drawer's grey ground while the
       Options page's Back was white. The look is the chrome surface's, once: no header control has a fill of its own. */
    renderInPanel(
      <FloatingPanelContent>
        <PaneHeader
          title='History'
          titleControl={<Button variant='outline'>History</Button>}
          actions={<FloatingPanelMenuButton aria-label='More History actions'>⋯</FloatingPanelMenuButton>}
        />
      </FloatingPanelContent>,
    );
    render(
      <DrawerBar
        start={
          <DrawerAction type='button' aria-label='Back'>
            ‹
          </DrawerAction>
        }
      >
        Options
      </DrawerBar>,
    );

    const back = screen.getByRole('button', { name: 'Back' });
    const controls = [
      screen.getByRole('button', { name: 'Close History' }),
      screen.getByRole('button', { name: 'History' }),
      screen.getByRole('button', { name: 'More History actions' }),
      back,
    ];
    const restingFill = (control: HTMLElement): string[] =>
      [...control.classList].filter((name) => /^max-md:(?:dark:)?bg-/u.test(name));
    for (const control of controls) {
      expect(control.closest('[data-sheet-header]'), control.getAttribute('aria-label') ?? '').not.toBeNull();
      expect(control).toHaveClass(
        'max-md:bg-(--chrome-fill)',
        'max-md:[[data-sheet-header]_&]:shadow-(--sheet-control-shadow)',
      );
      expect(restingFill(control)).toEqual(restingFill(back));
    }
  });

  describe('taps and the drawer handle', () => {
    /** The header under an ancestor that stands in for the drawer's handle. */
    const renderUnderHandle = (
      handlers: { readonly onClick?: () => void; readonly onPointerDown?: () => void },
      actions: React.ReactNode,
    ): void => {
      renderInPanel(
        // oxlint-disable-next-line jsx-a11y/no-static-element-interactions, jsx-a11y/click-events-have-key-events -- test harness simulating DrawerHandle ancestor
        <div data-testid='handle-ancestor' {...handlers}>
          <FloatingPanelContent>
            <PaneHeader title='Title' actions={actions} />
          </FloatingPanelContent>
        </div>,
      );
    };

    it('should fire an action’s onClick and stop it at the button, away from the handle', async () => {
      const handleClick = vi.fn();
      const handleHandleClick = vi.fn();
      renderUnderHandle(
        { onClick: handleHandleClick },
        <FloatingPanelMenuButton aria-label='Test action' onClick={handleClick}>
          Action
        </FloatingPanelMenuButton>,
      );

      await userEvent.click(screen.getByRole('button', { name: 'Test action' }));

      expect(handleClick).toHaveBeenCalledOnce();
      expect(handleHandleClick).not.toHaveBeenCalled();
    });

    it('should let an action’s press reach the drawer’s grab strip, so a drag from it moves the sheet', async () => {
      const handlePointerDown = vi.fn();
      renderUnderHandle(
        { onPointerDown: handlePointerDown },
        <FloatingPanelMenuButton aria-label='Test action'>Action</FloatingPanelMenuButton>,
      );

      await userEvent.click(screen.getByRole('button', { name: 'Test action' }));

      expect(handlePointerDown).toHaveBeenCalledOnce();
    });

    it('should allow non-button clicks inside the actions to propagate past the header', async () => {
      const handleAncestorClick = vi.fn();
      renderUnderHandle(
        { onClick: handleAncestorClick },
        <>
          <FloatingPanelMenuButton aria-label='Test action'>Action</FloatingPanelMenuButton>
          {/* Simulates content that is a React-tree child of the actions but NOT a FloatingPanelMenuButton */}
          <span data-testid='portaled-overlay-proxy'>Overlay</span>
        </>,
      );

      await userEvent.click(screen.getByTestId('portaled-overlay-proxy'));

      expect(handleAncestorClick).toHaveBeenCalledOnce();
    });

    it('should not let portaled content clicks cycle the parent drawer handle', async () => {
      const handleHandleClick = vi.fn();

      function PortaledOverlay(): React.JSX.Element {
        return createPortal(<div data-testid='portaled-overlay'>Overlay</div>, document.body);
      }

      renderUnderHandle(
        { onClick: handleHandleClick },
        <>
          <FloatingPanelMenuButton aria-label='Test action'>Action</FloatingPanelMenuButton>
          <PortaledOverlay />
        </>,
      );

      await userEvent.click(screen.getByTestId('portaled-overlay'));

      expect(handleHandleClick).not.toHaveBeenCalled();
    });

    it('should allow portaled Radix dropdown content clicks to fire their handlers', async () => {
      const handleItemClick = vi.fn();
      const handleHandleClick = vi.fn();

      function PortaledDropdownContent(): React.JSX.Element {
        return createPortal(
          // Simulates the real structure: Radix wraps portaled content in
          // [data-radix-popper-content-wrapper]. DropdownMenuContent adds
          // onClick stopPropagation to prevent bubbling to ancestor handles.
          // oxlint-disable-next-line jsx-a11y/no-static-element-interactions, jsx-a11y/click-events-have-key-events -- test harness simulating portaled Radix dropdown content
          <div
            data-radix-popper-content-wrapper=''
            onClick={(event) => {
              event.stopPropagation();
            }}
          >
            <button data-testid='dropdown-item' type='button' onClick={handleItemClick}>
              Toggle Setting
            </button>
          </div>,
          document.body,
        );
      }

      renderUnderHandle(
        { onClick: handleHandleClick },
        <>
          <FloatingPanelMenuButton aria-label='Settings'>Settings</FloatingPanelMenuButton>
          <PortaledDropdownContent />
        </>,
      );

      await userEvent.click(screen.getByTestId('dropdown-item'));

      expect(handleItemClick).toHaveBeenCalledOnce();
      expect(handleHandleClick).not.toHaveBeenCalled();
    });

    it('should allow clicks on the title to propagate to the drawer handle', async () => {
      const handleHandleClick = vi.fn();
      renderUnderHandle(
        { onClick: handleHandleClick },
        <FloatingPanelMenuButton aria-label='Test action'>Action</FloatingPanelMenuButton>,
      );

      await userEvent.click(screen.getByText('Title'));

      expect(handleHandleClick).toHaveBeenCalledOnce();
    });
  });
});

describe('PaneHeader on a phone outside a drawer', () => {
  // `DrawerClose` is Radix `Dialog.Close`; outside a drawer it throws "`DialogClose` must be used within `Dialog`".
  it('should keep the row layout and not wrap Close in DrawerClose', () => {
    mockUseIsMobile.mockReturnValue(true);
    mockUseIsInsideDrawer.mockReturnValue(false);

    renderInPanel(<PaneHeader title='Files' />);

    const close = screen.getByRole('button', { name: 'Close Files' });
    expect(close).toHaveClass('max-md:size-(--chrome-size)', 'max-md:shape-round', 'max-md:border');
    expect(screen.queryByTestId('drawer-close')).not.toBeInTheDocument();
    expect(header()).toHaveAttribute('data-pane-header', 'row');
  });
});

describe('FloatingPanelContent error boundary', () => {
  it('reports what its content throws once, with the component stack, and shows the fallback (SB4)', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failure = new Error('panel content failed');
    function Failing(): React.JSX.Element {
      throw failure;
    }

    renderInPanel(
      <FloatingPanelContent errorFallback={() => <p>Panel failed</p>}>
        <Failing />
      </FloatingPanelContent>,
    );

    expect(screen.getByText('Panel failed')).toBeInTheDocument();
    expect(reportUiError).toHaveBeenCalledExactlyOnceWith(failure, {
      contexts: { react: { componentStack: expect.stringContaining('Failing') as unknown } },
      tags: { boundary: 'floating-panel' },
      dedupeKey: expect.stringMatching(/^floating-panel:.+:Error$/u) as unknown,
    });
    consoleError.mockRestore();
  });

  it('should offer Reload without Try Again once the content fails again after a retry, and report once (T-PANEL)', async () => {
    reportUiError.mockClear();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let mounts = 0;
    function FailsEveryMount(): React.JSX.Element {
      mounts += 1;
      throw new TypeError(`render ${String(mounts)} failed`);
    }

    try {
      renderInPanel(
        <TooltipProvider>
          <FloatingPanelContent>
            <FailsEveryMount />
          </FloatingPanelContent>
        </TooltipProvider>,
      );
      expect(screen.getByRole('button', { name: 'Try Again' })).toBeInTheDocument();
      const mountsBeforeRetry = mounts;

      await userEvent.click(screen.getByRole('button', { name: 'Try Again' }));

      // The retry rendered the content again (a new error object each time), and it failed again.
      expect(mounts).toBeGreaterThan(mountsBeforeRetry);
      expect(screen.queryByRole('button', { name: 'Try Again' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Reload Page' })).toBeInTheDocument();
      // Each failure is a new error object; every one is handed over under the panel's one key, which
      // `reportUiError` sends once (its dedupe tests), so the root hook's copies are dropped too.
      expect(reportUiError.mock.calls.length).toBeGreaterThanOrEqual(2);
      const keys = new Set(reportUiError.mock.calls.map(([, details]) => details?.dedupeKey));
      expect(keys.size).toBe(1);
      expect([...keys][0]).toMatch(/^floating-panel:.+:TypeError$/u);
      expect(reportUiError).toHaveBeenCalledWith(expect.objectContaining({ name: 'TypeError' }), {
        contexts: { react: { componentStack: expect.stringContaining('FailsEveryMount') as unknown } },
        tags: { boundary: 'floating-panel' },
        dedupeKey: [...keys][0],
      });
    } finally {
      consoleError.mockRestore();
    }
  });

  it('should mount the content from new on Try Again, so content that recovers shows again', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let isFailing = true;
    let mounts = 0;
    function Content(): React.JSX.Element {
      const [mount] = useState(() => {
        mounts += 1;
        return mounts;
      });
      if (isFailing) {
        throw new Error('panel content failed');
      }
      return <p>mount {mount}</p>;
    }

    try {
      renderInPanel(
        <FloatingPanelContent
          errorFallback={({ onRetry }) => (
            <button type='button' onClick={onRetry}>
              Retry panel
            </button>
          )}
        >
          <Content />
        </FloatingPanelContent>,
      );
      isFailing = false;
      const mountsBeforeRetry = mounts;

      await userEvent.click(screen.getByRole('button', { name: 'Retry panel' }));

      expect(screen.getByText(`mount ${String(mountsBeforeRetry + 1)}`)).toBeInTheDocument();
    } finally {
      consoleError.mockRestore();
    }
  });
});

describe('FloatingPanelErrorContent for code that did not load (WP4)', () => {
  const failedLoad = (): TypeError =>
    new TypeError('Failed to fetch dynamically imported module: https://tau.new/assets/a-1.js');

  it('should offer only Reload Page online, never an in-place retry', async () => {
    vi.stubGlobal('navigator', { ...globalThis.navigator, onLine: true });
    const onReload = vi.fn();
    try {
      render(
        <TooltipProvider>
          <FloatingPanelErrorContent error={failedLoad()} onRetry={vi.fn()} onReload={onReload} />
        </TooltipProvider>,
      );

      expect(screen.getByText('Part of Tau did not finish loading. Reload to continue.')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Try Again' })).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Reload Page' }));
      expect(onReload).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('should say the code is not on this device offline with a disabled Try again, then Reload Page online', async () => {
    vi.stubGlobal('navigator', { ...globalThis.navigator, onLine: false });
    const onRetry = vi.fn();
    const onReload = vi.fn();
    try {
      render(
        <TooltipProvider>
          <FloatingPanelErrorContent error={failedLoad()} onRetry={onRetry} onReload={onReload} />
        </TooltipProvider>,
      );

      expect(screen.getByRole('heading', { name: codeNotOnDeviceCopy[0] })).toBeInTheDocument();
      expect(screen.getByText(codeNotOnDeviceCopy[1])).toBeInTheDocument();
      expect(screen.queryByText(/Reload to continue/u)).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Reload Page' })).not.toBeInTheDocument();
      // Offline a new realm would load nothing new, so Try again waits for the network.
      expect(screen.getByRole('button', { name: 'Try again' })).toBeDisabled();
      await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(onReload).not.toHaveBeenCalled();

      vi.stubGlobal('navigator', { ...globalThis.navigator, onLine: true });
      act(() => {
        globalThis.dispatchEvent(new Event('online'));
      });
      expect(screen.getByText('Part of Tau did not finish loading. Reload to continue.')).toBeInTheDocument();
      // Still a new realm (FP9): the page's own Reload, never rendering the panel again.
      await userEvent.click(screen.getByRole('button', { name: 'Reload Page' }));
      expect(onReload).toHaveBeenCalledOnce();
      expect(onRetry).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("should say the code is not on this device offline in place of the caller's description, and the caller's online", () => {
    vi.stubGlobal('navigator', { ...globalThis.navigator, onLine: false });
    const description = 'Something went wrong while loading the chat.';
    try {
      render(
        <TooltipProvider>
          <FloatingPanelErrorContent
            error={failedLoad()}
            description={description}
            onRetry={vi.fn()}
            onReload={vi.fn()}
          />
        </TooltipProvider>,
      );

      expect(screen.getByRole('heading', { name: codeNotOnDeviceCopy[0] })).toBeInTheDocument();
      expect(screen.getByText(codeNotOnDeviceCopy[1])).toBeInTheDocument();
      expect(screen.queryByText(description)).not.toBeInTheDocument();

      vi.stubGlobal('navigator', { ...globalThis.navigator, onLine: true });
      act(() => {
        globalThis.dispatchEvent(new Event('online'));
      });
      expect(screen.getByText(description)).toBeInTheDocument();
      expect(screen.queryByText(codeNotOnDeviceCopy[1])).not.toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
