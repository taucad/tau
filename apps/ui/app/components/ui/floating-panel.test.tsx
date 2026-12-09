import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FloatingPanel,
  FloatingPanelClose,
  FloatingPanelContentHeader,
  FloatingPanelContentHeaderActions,
  FloatingPanelMenuButton,
  FloatingPanelButtonGroup,
  FloatingPanelContentTitle,
  FloatingPanelContent,
  SheetHeaderStatusContext,
  SheetTitleContext,
  FloatingPanelErrorContent,
} from '#components/ui/floating-panel.js';
import { codeNotOnDeviceCopy } from '#lib/offline-copy.js';
import type { ErrorDetails } from '#lib/error-details.js';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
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
vi.mock('@taucad/ui/components/drawer', () => ({
  useIsInsideDrawer: () => mockUseIsInsideDrawer(),
  drawerActionClass: 'drawer-action',
  drawerGrabStrip: { 'data-drawer-grab-strip': '', className: 'drawer-grab-strip' },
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
    <FloatingPanel side='right' isOpen>
      {ui}
    </FloatingPanel>,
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

describe('FloatingPanelContentHeader', () => {
  it('matches the desktop Dockview tab-strip height', () => {
    renderInPanel(<FloatingPanelContentHeader>Title</FloatingPanelContentHeader>);

    expect(screen.getByText('Title')).toHaveClass('h-9');
  });

  it('is no grab strip on a desktop', () => {
    renderInPanel(<FloatingPanelContentHeader>Title</FloatingPanelContentHeader>);

    expect(screen.getByText('Title')).not.toHaveAttribute('data-drawer-grab-strip');
  });

  it('is the sheet’s grab strip in a phone drawer, so the grabber’s target reaches over it (I3, W1)', () => {
    setMobileDrawerContext();
    renderInPanel(
      <FloatingPanelContent>
        <FloatingPanelContentHeader>Title</FloatingPanelContentHeader>
      </FloatingPanelContent>,
    );

    const header = screen.getByText('Title');
    expect(header).toHaveAttribute('data-drawer-grab-strip');
    expect(header).toHaveClass('drawer-grab-strip');
  });

  it('leaves a header nested in another panel’s content an ordinary row: only the outermost is under the grabber', () => {
    setMobileDrawerContext();
    renderInPanel(
      <FloatingPanelContent>
        <FloatingPanelContentHeader>Editor</FloatingPanelContentHeader>
        <FloatingPanelContent>
          <FloatingPanelContentHeader>Open file</FloatingPanelContentHeader>
        </FloatingPanelContent>
      </FloatingPanelContent>,
    );

    expect(screen.getByText('Editor')).toHaveAttribute('data-drawer-grab-strip');
    expect(screen.getByText('Open file')).not.toHaveAttribute('data-drawer-grab-strip');
  });
});

/** A host's switcher capsule, standing in for the phone workbench's. */
function renderSwitcher(title: string): React.ReactNode {
  return (
    <button type='button' data-slot='pane-switcher'>
      {title}
    </button>
  );
}

describe('FloatingPanelContentTitle with a host title control (OP15)', () => {
  it('should hand the outermost title in a phone drawer to the host control, inside the heading', () => {
    setMobileDrawerContext();
    renderInPanel(
      <SheetTitleContext.Provider value={renderSwitcher}>
        <FloatingPanelContent>
          <FloatingPanelContentHeader>
            <FloatingPanelContentTitle>Files</FloatingPanelContentTitle>
          </FloatingPanelContentHeader>
        </FloatingPanelContent>
      </SheetTitleContext.Provider>,
    );

    const heading = screen.getByRole('heading', { level: 2, name: 'Files' });
    expect(heading.querySelector('[data-slot=pane-switcher]')).toHaveTextContent('Files');
  });

  it('should keep the plain title on a desktop', () => {
    renderInPanel(
      <SheetTitleContext.Provider value={renderSwitcher}>
        <FloatingPanelContent>
          <FloatingPanelContentHeader>
            <FloatingPanelContentTitle>Files</FloatingPanelContentTitle>
          </FloatingPanelContentHeader>
        </FloatingPanelContent>
      </SheetTitleContext.Provider>,
    );

    expect(screen.getByRole('heading', { level: 2, name: 'Files' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Files' })).not.toBeInTheDocument();
  });

  it('should keep the plain title of a panel nested in another panel', () => {
    setMobileDrawerContext();
    renderInPanel(
      <SheetTitleContext.Provider value={renderSwitcher}>
        <FloatingPanelContent>
          <FloatingPanelContent>
            <FloatingPanelContentHeader>
              <FloatingPanelContentTitle>Open file</FloatingPanelContentTitle>
            </FloatingPanelContentHeader>
          </FloatingPanelContent>
        </FloatingPanelContent>
      </SheetTitleContext.Provider>,
    );

    expect(screen.queryByRole('button', { name: 'Open file' })).not.toBeInTheDocument();
  });
});

describe('FloatingPanelClose', () => {
  beforeEach(() => {
    mockUseIsMobile.mockReset().mockReturnValue(false);
    mockUseIsInsideDrawer.mockReset().mockReturnValue(false);
  });

  it('is the chrome circle on a phone, the shape of every other header button, and square from md up (D7)', () => {
    renderInPanel(
      <TooltipProvider>
        <FloatingPanelClose icon={<span />} tooltipContent={() => 'Close'} />
      </TooltipProvider>,
    );

    const close = screen.getByRole('button', { name: 'Close panel' });
    expect(close).toHaveClass('max-md:size-(--chrome-size)', 'max-md:shape-round', 'max-md:border');
    expect(close).not.toHaveClass('max-md:rounded-full');
    expect(close).not.toHaveClass('max-md:bg-background/70');
  });

  // `DrawerClose` is Radix `Dialog.Close`; outside a drawer it throws "`DialogClose` must be used within `Dialog`".
  it('should not wrap the button in DrawerClose on mobile outside a drawer', () => {
    mockUseIsMobile.mockReturnValue(true);
    mockUseIsInsideDrawer.mockReturnValue(false);

    renderInPanel(
      <TooltipProvider>
        <FloatingPanelClose icon={<span />} tooltipContent={() => 'Close'} />
      </TooltipProvider>,
    );

    expect(screen.getByRole('button', { name: 'Close panel' })).toBeInTheDocument();
    expect(screen.queryByTestId('drawer-close')).not.toBeInTheDocument();
  });

  it('should wrap the button in DrawerClose on mobile inside a drawer', () => {
    setMobileDrawerContext();

    renderInPanel(
      <TooltipProvider>
        <FloatingPanelClose icon={<span />} tooltipContent={() => 'Close'} />
      </TooltipProvider>,
    );

    expect(screen.getByTestId('drawer-close')).toContainElement(screen.getByRole('button', { name: 'Close panel' }));
  });

  // A translucent blur behind the drawer's close drew compositor noise inside the circle on a phone.
  it('should draw the close as the solid chrome circle inside a drawer, without the floating blur', () => {
    setMobileDrawerContext();

    renderInPanel(
      <TooltipProvider>
        <FloatingPanelClose icon={<span />} tooltipContent={() => 'Close'} />
      </TooltipProvider>,
    );

    const close = screen.getByRole('button', { name: 'Close panel' });
    expect(close).toHaveClass('max-md:size-(--chrome-size)', 'max-md:bg-background');
    expect(close).not.toHaveClass('max-md:bg-background/70');
    expect(close).not.toHaveClass('max-md:backdrop-blur-lg');
  });

  it('should name the button with its label, the panel it closes', () => {
    renderInPanel(
      <TooltipProvider>
        <FloatingPanelClose label='Close Files' icon={<span />} tooltipContent={() => 'Close Files'} />
      </TooltipProvider>,
    );

    expect(screen.getByRole('button', { name: 'Close Files' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Close panel' })).not.toBeInTheDocument();
  });
});

describe('FloatingPanelContentHeaderActions', () => {
  beforeEach(() => {
    mockUseIsMobile.mockReset().mockReturnValue(false);
    mockUseIsInsideDrawer.mockReset().mockReturnValue(false);
  });

  describe('desktop reveal', () => {
    it('should stay visible for a focused action and finish the name fade under it', () => {
      renderInPanel(
        <FloatingPanelContentHeader>
          <FloatingPanelContentTitle>Title</FloatingPanelContentTitle>
          <FloatingPanelContentHeaderActions>
            <FloatingPanelMenuButton aria-label='Test action'>Action</FloatingPanelMenuButton>
          </FloatingPanelContentHeaderActions>
        </FloatingPanelContentHeader>,
      );

      const slot = screen
        .getByRole('button', { name: 'Test action' })
        .closest('[data-slot=floating-panel-content-header-actions]');
      // Hidden at rest on md+, revealed by pane hover — and by keyboard focus, so a tabbed-to
      // action is never an invisible focus ring. The slot also carries the fade scrim so a
      // `fade-label` beside it dissolves into the header rather than stopping at a glyph.
      expect(slot?.parentElement).toHaveClass('fade-row', '[--fade-scrim-into:var(--sidebar-background)]');
      expect(slot).toHaveClass(
        'md:opacity-0',
        'group-hover/floating-panel:opacity-100',
        'md:focus-within:opacity-100',
        'fade-action',
        'relative',
        'bg-(--fade-scrim-into)',
      );
    });
  });

  describe('open trigger (Rule 8)', () => {
    it('should stay revealed on a desktop while a trigger inside it is open', async () => {
      renderInPanel(
        <FloatingPanelContentHeader>
          <FloatingPanelContentTitle>Chat</FloatingPanelContentTitle>
          <FloatingPanelContentHeaderActions>
            <DropdownMenu modal={false}>
              <FloatingPanelMenuButton asChild aria-label='Options'>
                <DropdownMenuTrigger>Options</DropdownMenuTrigger>
              </FloatingPanelMenuButton>
              <DropdownMenuContent>
                <DropdownMenuItem>Rename</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </FloatingPanelContentHeaderActions>
        </FloatingPanelContentHeader>,
      );
      const trigger = screen.getByRole('button', { name: 'Options' });
      const slot = trigger.closest('[data-slot=floating-panel-content-header-actions]');

      await userEvent.click(trigger);
      await screen.findByRole('menu');

      // The menu is portaled, so neither hover nor focus-within holds the slot; the open trigger inside it does.
      expect(trigger).toHaveAttribute('aria-expanded', 'true');
      expect(slot?.matches(':has([aria-haspopup="menu"][aria-expanded="true"])')).toBe(true);
      expect(slot).toHaveClass('md:opacity-0', 'md:has-trigger-open:opacity-100');
    });
  });

  /* The covering sheet's status (Progressive Loading Policy rule 17) shows wherever the host provides it: the Terminal
   * sheet renders through a portal outside the drawer's React tree, so it never reads as inside a drawer. */
  describe('covering sheet status', () => {
    const renderWithStatus = (): void => {
      renderInPanel(
        <SheetHeaderStatusContext.Provider value={sheetStatus}>
          <FloatingPanelContent>
            <FloatingPanelContentHeader>
              <FloatingPanelContentTitle>Terminal</FloatingPanelContentTitle>
              <FloatingPanelContentHeaderActions>
                <FloatingPanelMenuButton aria-label='Close'>Close</FloatingPanelMenuButton>
              </FloatingPanelContentHeaderActions>
            </FloatingPanelContentHeader>
          </FloatingPanelContent>
        </SheetHeaderStatusContext.Provider>,
      );
    };

    it('should show the status in a phone sheet that renders outside the drawer, as the Terminal does', () => {
      mockUseIsMobile.mockReturnValue(true);
      mockUseIsInsideDrawer.mockReturnValue(false);
      renderWithStatus();
      expect(screen.getByTestId('sheet-status')).toBeInTheDocument();
    });

    it('should not show it on a wide screen', () => {
      renderWithStatus();
      expect(screen.queryByTestId('sheet-status')).not.toBeInTheDocument();
    });
  });

  describe('mobile drawer context', () => {
    it('should fire child button onClick when clicked inside a mobile drawer', async () => {
      setMobileDrawerContext();
      const handleClick = vi.fn();
      const user = userEvent.setup();

      renderInPanel(
        <FloatingPanelContentHeader>
          <FloatingPanelContentTitle>Title</FloatingPanelContentTitle>
          <FloatingPanelContentHeaderActions>
            <FloatingPanelMenuButton aria-label='Test action' onClick={handleClick}>
              Action
            </FloatingPanelMenuButton>
          </FloatingPanelContentHeaderActions>
        </FloatingPanelContentHeader>,
      );

      await user.click(screen.getByRole('button', { name: 'Test action' }));
      expect(handleClick).toHaveBeenCalledOnce();
    });

    it('should stop click propagation from actions to the drawer handle', async () => {
      setMobileDrawerContext();
      const handleClick = vi.fn();
      const handleHandleClick = vi.fn();
      const user = userEvent.setup();

      render(
        <FloatingPanel side='right' isOpen>
          {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions, jsx-a11y/click-events-have-key-events -- test harness simulating DrawerHandle ancestor */}
          <div data-testid='handle-ancestor' onClick={handleHandleClick}>
            <FloatingPanelContentHeader>
              <FloatingPanelContentTitle>Title</FloatingPanelContentTitle>
              <FloatingPanelContentHeaderActions>
                <FloatingPanelMenuButton aria-label='Test action' onClick={handleClick}>
                  Action
                </FloatingPanelMenuButton>
              </FloatingPanelContentHeaderActions>
            </FloatingPanelContentHeader>
          </div>
        </FloatingPanel>,
      );

      await user.click(screen.getByRole('button', { name: 'Test action' }));

      expect(handleClick).toHaveBeenCalledOnce();
      expect(handleHandleClick).not.toHaveBeenCalled();
    });

    it('should stop pointerDown propagation from actions to the drawer handle', async () => {
      setMobileDrawerContext();
      const handlePointerDown = vi.fn();
      const user = userEvent.setup();

      render(
        <FloatingPanel side='right' isOpen>
          {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- test harness simulating DrawerHandle ancestor */}
          <div data-testid='handle-ancestor' onPointerDown={handlePointerDown}>
            <FloatingPanelContentHeader>
              <FloatingPanelContentTitle>Title</FloatingPanelContentTitle>
              <FloatingPanelContentHeaderActions>
                <FloatingPanelMenuButton aria-label='Test action'>Action</FloatingPanelMenuButton>
              </FloatingPanelContentHeaderActions>
            </FloatingPanelContentHeader>
          </div>
        </FloatingPanel>,
      );

      await user.click(screen.getByRole('button', { name: 'Test action' }));

      expect(handlePointerDown).not.toHaveBeenCalled();
    });

    it('should allow non-button clicks inside actions to propagate past the actions container', async () => {
      setMobileDrawerContext();
      const handleAncestorClick = vi.fn();
      const user = userEvent.setup();

      render(
        <FloatingPanel side='right' isOpen>
          {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions, jsx-a11y/click-events-have-key-events -- test harness simulating DrawerHandle ancestor */}
          <div data-testid='handle-ancestor' onClick={handleAncestorClick}>
            <FloatingPanelContentHeader>
              <FloatingPanelContentTitle>Title</FloatingPanelContentTitle>
              <FloatingPanelContentHeaderActions>
                <FloatingPanelMenuButton aria-label='Test action'>Action</FloatingPanelMenuButton>
                {/* Simulates portaled content (e.g. ComboBox drawer overlay) that is a React-tree
                    child of the actions container but NOT a FloatingPanelMenuButton */}
                <span data-testid='portaled-overlay-proxy'>Overlay</span>
              </FloatingPanelContentHeaderActions>
            </FloatingPanelContentHeader>
          </div>
        </FloatingPanel>,
      );

      await user.click(screen.getByTestId('portaled-overlay-proxy'));

      expect(handleAncestorClick).toHaveBeenCalledOnce();
    });

    it('should not let portaled content clicks cycle the parent drawer handle', async () => {
      setMobileDrawerContext();
      const handleHandleClick = vi.fn();
      const user = userEvent.setup();

      function PortaledOverlay(): React.JSX.Element {
        return createPortal(
          // oxlint-disable-next-line jsx-a11y/no-static-element-interactions, jsx-a11y/click-events-have-key-events -- test harness simulating a portaled drawer overlay
          <div data-testid='portaled-overlay'>Overlay</div>,
          document.body,
        );
      }

      render(
        <FloatingPanel side='right' isOpen>
          {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions, jsx-a11y/click-events-have-key-events -- test harness simulating DrawerHandle ancestor */}
          <div data-testid='handle-ancestor' onClick={handleHandleClick}>
            <FloatingPanelContentHeader>
              <FloatingPanelContentTitle>Title</FloatingPanelContentTitle>
              <FloatingPanelContentHeaderActions>
                <FloatingPanelMenuButton aria-label='Test action'>Action</FloatingPanelMenuButton>
                <PortaledOverlay />
              </FloatingPanelContentHeaderActions>
            </FloatingPanelContentHeader>
          </div>
        </FloatingPanel>,
      );

      await user.click(screen.getByTestId('portaled-overlay'));

      expect(handleHandleClick).not.toHaveBeenCalled();
    });

    it('should allow portaled Radix dropdown content clicks to fire their handlers', async () => {
      setMobileDrawerContext();
      const handleItemClick = vi.fn();
      const handleHandleClick = vi.fn();
      const user = userEvent.setup();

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

      render(
        <FloatingPanel side='right' isOpen>
          {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions, jsx-a11y/click-events-have-key-events -- test harness simulating DrawerHandle ancestor */}
          <div data-testid='handle-ancestor' onClick={handleHandleClick}>
            <FloatingPanelContentHeader>
              <FloatingPanelContentTitle>Title</FloatingPanelContentTitle>
              <FloatingPanelContentHeaderActions>
                <FloatingPanelMenuButton aria-label='Settings'>Settings</FloatingPanelMenuButton>
                <PortaledDropdownContent />
              </FloatingPanelContentHeaderActions>
            </FloatingPanelContentHeader>
          </div>
        </FloatingPanel>,
      );

      await user.click(screen.getByTestId('dropdown-item'));

      expect(handleItemClick).toHaveBeenCalledOnce();
      expect(handleHandleClick).not.toHaveBeenCalled();
    });

    it('should allow clicks on the title area to propagate to the drawer handle', async () => {
      setMobileDrawerContext();
      const handleHandleClick = vi.fn();
      const user = userEvent.setup();

      render(
        <FloatingPanel side='right' isOpen>
          {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions, jsx-a11y/click-events-have-key-events -- test harness simulating DrawerHandle ancestor */}
          <div data-testid='handle-ancestor' onClick={handleHandleClick}>
            <FloatingPanelContentHeader>
              <FloatingPanelContentTitle>Title</FloatingPanelContentTitle>
              <FloatingPanelContentHeaderActions>
                <FloatingPanelMenuButton aria-label='Test action'>Action</FloatingPanelMenuButton>
              </FloatingPanelContentHeaderActions>
            </FloatingPanelContentHeader>
          </div>
        </FloatingPanel>,
      );

      await user.click(screen.getByText('Title'));

      expect(handleHandleClick).toHaveBeenCalledOnce();
    });
  });

  describe('desktop context', () => {
    it('should not interfere with click propagation on desktop', async () => {
      const handleClick = vi.fn();
      const handleParentClick = vi.fn();
      const user = userEvent.setup();

      render(
        <FloatingPanel side='right' isOpen>
          {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions, jsx-a11y/click-events-have-key-events -- test harness simulating parent container */}
          <div onClick={handleParentClick}>
            <FloatingPanelContentHeader>
              <FloatingPanelContentTitle>Title</FloatingPanelContentTitle>
              <FloatingPanelContentHeaderActions>
                <FloatingPanelMenuButton aria-label='Test action' onClick={handleClick}>
                  Action
                </FloatingPanelMenuButton>
              </FloatingPanelContentHeaderActions>
            </FloatingPanelContentHeader>
          </div>
        </FloatingPanel>,
      );

      await user.click(screen.getByRole('button', { name: 'Test action' }));

      expect(handleClick).toHaveBeenCalledOnce();
      expect(handleParentClick).toHaveBeenCalledOnce();
    });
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

describe('phone header actions', () => {
  beforeEach(() => {
    mockUseIsMobile.mockReset().mockReturnValue(true);
    mockUseIsInsideDrawer.mockReset().mockReturnValue(true);
  });

  it('should draw each action as the chrome circle with a single border, and the group as nothing around them', () => {
    renderInPanel(
      <FloatingPanelContentHeader>
        <FloatingPanelContentHeaderActions>
          <FloatingPanelButtonGroup>
            <FloatingPanelMenuButton aria-label='Chat options'>⋮</FloatingPanelMenuButton>
          </FloatingPanelButtonGroup>
        </FloatingPanelContentHeaderActions>
      </FloatingPanelContentHeader>,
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
});
