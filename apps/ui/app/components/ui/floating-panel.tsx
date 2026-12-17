import { Heading } from '@taucad/ui/components/heading';
import * as React from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { AlertCircle, RefreshCcw, RotateCcw, SearchIcon } from 'lucide-react';
import { cva } from 'class-variance-authority';
import { cn } from '@taucad/ui/utils/cn';
import { Button } from '@taucad/ui/components/button';
import { PaneButton } from '@taucad/workbench-panes/components/pane-button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@taucad/ui/components/tooltip';
import { DrawerClose, DrawerGrabStrip, useIsInsideDrawer } from '@taucad/ui/components/drawer';
import { HeaderBar } from '@taucad/ui/components/header-bar';
import { KeyShortcut } from '@taucad/ui/components/key-shortcut';
import { CloseIcon } from '@taucad/ui/components/close-icon';
import { MoreIcon } from '@taucad/ui/components/more-icon';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@taucad/ui/components/dropdown-menu';
import { PaneHeaderFill, PaneHeaderSlot } from '@taucad/workbench-panes/paneview/pane-header-slots';
import { ControlSurface } from '@taucad/ui/components/control-surface';
import { useIsMobile } from '@taucad/ui/hooks/use-mobile';
import { PaneSearchProvider, usePaneSearch } from '@taucad/ui/components/pane-search';
import { CollapsibleCodeBlock } from '@taucad/editor-ui/components/ui/collapsible-code-block';
import { isCodeLoadFailure, readCodeLoadFailureOutcome } from '@taucad/ui-core/lib/code-loading';
import { codeNotOnDeviceCopy, offlineRetryLabel } from '#lib/offline-copy.js';
import { useNetworkConnectivity } from '#hooks/use-network-connectivity.js';
import { reportUiError } from '#lib/error-reporting.js';
import { reactErrorDetails } from '#lib/react-root-errors.js';
import { isDesktopTarget } from '#lib/build-target.js';

type Side = 'left' | 'right';
type TooltipSide = 'left' | 'right' | 'top' | 'bottom';
type Align = 'start' | 'end';

const chainStopPropagation = <E extends React.SyntheticEvent>(
  handler: ((event: E) => void) | undefined,
): ((event: E) => void) => {
  return (event: E) => {
    event.stopPropagation();
    handler?.(event);
  };
};

const floatingPanelContentHeaderVariants = cva(
  cn(
    'group/floating-panel-content-header',
    'flex shrink-0 items-center justify-between',
    'h-9',
    /* In the web build under a coarse pointer from `md` the row is 40 px, so a header's 28 px controls reach its
     * height (Rule 10, WCAG 2.5.8); a fine pointer keeps 36. */
    isDesktopTarget() ? '[app-region:drag] [&_button]:[app-region:no-drag]' : 'max-md:h-10 md:pointer-coarse:h-10',
    'border-b py-0.5',
    /* The header owns the fade its title may use (`fade-label`): the row widens the mask once its
     * actions are reachable, and the actions' scrim resolves against this background. */
    'fade-row [--fade-scrim-into:var(--sidebar-background)]',
    'text-sm font-medium text-muted-foreground',
  ),
  {
    variants: {
      side: {
        left: 'pr-0.75 pl-2',
        right: 'pl-2 pr-1 max-md:pr-2',
      },
    },
    defaultVariants: {
      side: 'right',
    },
  },
);

/**
 * The one surface of a pane: its header and its content paint the same colour. In a docked phone drawer that is the
 * drawer's surface (`--drawer-surface`), the colour of the grabber row above them, so the drawer is one colour from the
 * grabber down and only the header's hairline parts header from body. On desktop the header is the sidebar's colour
 * over the lane's tint. A pane never names a background for its header or its body: it takes this.
 */
export const paneSurfaceClass = {
  header:
    'bg-sidebar in-data-[placement=docked]:bg-(--drawer-surface) in-data-[placement=docked]:[--fade-scrim-into:var(--drawer-surface)]',
  content: 'bg-sidebar/50 in-data-[placement=docked]:bg-(--drawer-surface)',
} as const;

type FloatingPanelContextValue = {
  readonly isOpen: boolean;
  readonly toggle: () => void;
  readonly open: () => void;
  readonly close: () => void;
  readonly side: Side;
  readonly align: Align;
};

const FloatingPanelContext = React.createContext<FloatingPanelContextValue | undefined>(undefined);

function useFloatingPanel(): FloatingPanelContextValue {
  const context = React.useContext(FloatingPanelContext);
  if (!context) {
    throw new Error('useFloatingPanel must be used within a FloatingPanel');
  }

  return context;
}

type FloatingPanelProps = {
  readonly children: React.ReactNode;
  readonly isOpen?: boolean;
  readonly isDefaultOpen?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly className?: string;
  readonly side?: Side;
  readonly align?: Align;
};

function FloatingPanel({
  children,
  isOpen: isOpenExternal,
  isDefaultOpen = false,
  onOpenChange,
  className,
  side = 'right',
  align = 'start',
}: FloatingPanelProps): React.JSX.Element {
  const [isInternalOpen, setIsInternalOpen] = React.useState(isDefaultOpen);

  const isControlled = isOpenExternal !== undefined;
  const isOpen = isControlled ? isOpenExternal : isInternalOpen;

  const handleOpenChange = React.useCallback(
    (newOpen: boolean) => {
      if (!isControlled) {
        setIsInternalOpen(newOpen);
      }

      onOpenChange?.(newOpen);
    },
    [isControlled, onOpenChange],
  );

  const toggle = React.useCallback(() => {
    handleOpenChange(!isOpen);
  }, [handleOpenChange, isOpen]);

  const openPanel = React.useCallback(() => {
    handleOpenChange(true);
  }, [handleOpenChange]);

  const closePanel = React.useCallback(() => {
    handleOpenChange(false);
  }, [handleOpenChange]);

  const contextValue = React.useMemo(
    () => ({
      isOpen,
      toggle,
      open: openPanel,
      close: closePanel,
      side,
      align,
    }),
    [isOpen, toggle, openPanel, closePanel, side, align],
  );

  return (
    <FloatingPanelContext.Provider value={contextValue}>
      <div
        className={cn('group/floating-panel relative size-full overflow-hidden bg-background', className)}
        data-slot='floating-panel'
        data-state={isOpen ? 'open' : 'closed'}
      >
        {children}
      </div>
    </FloatingPanelContext.Provider>
  );
}

type FloatingPanelTriggerButtonProps = {
  readonly icon: LucideIcon | React.ReactNode;
  readonly tooltipSide?: 'left' | 'right' | 'top' | 'bottom';
  readonly className?: string;
  readonly children?: React.ReactNode;
  readonly tooltipContent: React.ReactNode;
  readonly onClick: () => void;
};

function FloatingPanelTriggerButton({
  icon: Icon,
  tooltipSide,
  className,
  children,
  tooltipContent,
  onClick,
}: FloatingPanelTriggerButtonProps): React.JSX.Element {
  // Get context values
  const context = React.useContext(FloatingPanelContext);
  const side = context?.side ?? 'right';

  const defaultTooltipSide = React.useMemo(() => tooltipSide ?? side, [tooltipSide, side]);

  // Render icon based on whether it's a ReactNode or a LucideIcon component
  const renderIcon = (): React.ReactNode => {
    if (React.isValidElement(Icon)) {
      return Icon;
    }

    // If it's a LucideIcon component, create an element
    const IconComponent = Icon as LucideIcon;
    return <IconComponent />;
  };

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          size='icon'
          variant='overlay'
          className={cn('text-muted-foreground', className)}
          data-slot='floating-panel-trigger'
          onClick={onClick}
        >
          <span className={cn('group-data-[state=open]/floating-panel:[&_svg]:text-primary')}>{renderIcon()}</span>
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side={defaultTooltipSide}>{tooltipContent}</TooltipContent>
    </Tooltip>
  );
}

type FloatingPanelCloseProps = {
  readonly icon: LucideIcon | React.ReactNode;
  /** The accessible name; pass the words the tooltip shows, so name and tooltip agree (I6). */
  readonly label?: string;
  readonly className?: string;
  readonly children?: React.ReactNode;
  readonly tooltipContent: (isOpen: boolean) => React.ReactNode;
};

function FloatingPanelClose({
  icon,
  label = 'Close panel',
  className,
  children,
  tooltipContent,
}: FloatingPanelCloseProps): React.JSX.Element {
  const { isOpen, close } = useFloatingPanel();
  const isMobile = useIsMobile();
  const isInsideDrawer = useIsInsideDrawer();

  const renderIcon = (): React.ReactNode => {
    if (React.isValidElement(icon)) {
      return icon;
    }

    const IconComponent = icon as LucideIcon;
    return <IconComponent />;
  };

  const isDrawerAction = isMobile && isInsideDrawer;

  const button = (
    <FloatingPanelMenuButton
      tooltip={tooltipContent(isOpen)}
      tooltipSide='top'
      className={cn('text-muted-foreground', className)}
      aria-label={label}
      onClick={close}
    >
      {renderIcon()}
      {children}
    </FloatingPanelMenuButton>
  );

  if (isDrawerAction) {
    return <DrawerClose asChild>{button}</DrawerClose>;
  }

  return button;
}

/**
 * The phone pane's search toggle, the last of its header's trailing actions: it shows the pane's filter row and focuses its field, or hides it.
 * Renders nothing where the pane has no filter row or the row is always shown (desktop).
 */
function FloatingPanelSearchToggle(): React.ReactNode {
  const search = usePaneSearch();
  if (!search?.hasRegion) {
    return null;
  }

  const label = search.isOpen ? 'Hide filter' : 'Show filter';
  return (
    <FloatingPanelMenuButton
      tooltip={label}
      tooltipSide='top'
      aria-label={label}
      aria-expanded={search.isOpen}
      aria-controls={search.regionId}
      data-slot='floating-panel-search-toggle'
      className={cn('relative text-muted-foreground', (search.isOpen || search.hasHiddenQuery) && 'text-primary')}
      onClick={search.toggle}
    >
      <SearchIcon />
      {search.hasHiddenQuery ? (
        <span aria-hidden className='absolute top-2 right-2 size-2 rounded-full bg-primary' />
      ) : null}
    </FloatingPanelMenuButton>
  );
}

type FloatingPanelTriggerProps = {
  readonly icon: LucideIcon | React.ReactNode;
  readonly tooltipContent: React.ReactNode;
  readonly className?: string;
  readonly onClick: () => void;
  readonly children?: React.ReactNode;
  readonly tooltipSide?: TooltipSide;
};

function FloatingPanelTrigger({
  icon,
  tooltipContent,
  className,
  onClick,
  children,
  tooltipSide,
}: FloatingPanelTriggerProps): React.JSX.Element {
  return (
    <FloatingPanelTriggerButton
      icon={icon}
      tooltipContent={tooltipContent}
      className={cn(className)}
      tooltipSide={tooltipSide}
      onClick={onClick}
    >
      {children}
    </FloatingPanelTriggerButton>
  );
}

// Error fallback props passed to custom error fallback components
type FloatingPanelErrorFallbackProps = {
  readonly error: Error | undefined;
  /** Renders the content again, from new; absent once a retry failed again, so only Reload is offered (R7). */
  readonly onRetry?: () => void;
  readonly onReload: () => void;
};

type FloatingPanelContentProps = {
  readonly children: React.ReactNode;
  readonly className?: string;
  readonly errorFallback?: (props: FloatingPanelErrorFallbackProps) => ReactNode;
};

type FloatingPanelContentBodyProps = {
  readonly children: React.ReactNode;
  readonly className?: string;
};

// Internal error boundary state
type FloatingPanelErrorBoundaryState = {
  hasError: boolean;
  error: Error | undefined;
  /** Bumped by Try Again: the content mounts from new instead of rendering its failed tree again. */
  generation: number;
  /** Try Again was used. A failure after it offers Reload only, so the retry cannot loop (R7, TPI-9). */
  hasRetried: boolean;
};

// Internal error boundary for FloatingPanelContent
class FloatingPanelErrorBoundary extends React.Component<
  {
    /** The panel's identity on this page, for its reports' dedupe key: one panel's loop is one event. */
    readonly panelId: string;
    readonly children: ReactNode;
    readonly fallback: (props: FloatingPanelErrorFallbackProps) => ReactNode;
  },
  FloatingPanelErrorBoundaryState
> {
  public static getDerivedStateFromError(error: Error): Partial<FloatingPanelErrorBoundaryState> {
    return { hasError: true, error };
  }

  public override state: FloatingPanelErrorBoundaryState = {
    hasError: false,
    error: undefined,
    generation: 0,
    hasRetried: false,
  };

  public override componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    const name = error instanceof Error ? error.name : typeof error;
    /* SB4, TPI-9: every failure is handed over with the key `floating-panel:<panel>:<error_name>`. The content failing
     * again after Try Again throws a new error object; the key makes it, and the root hook's copy of each, the same
     * failure, so `reportUiError` sends one event however often the panel loops. */
    void reportUiError(error, {
      ...reactErrorDetails(errorInfo),
      tags: { boundary: 'floating-panel' },
      dedupeKey: `floating-panel:${this.props.panelId}:${name}`,
    });
    console.error('FloatingPanel content error:', error, errorInfo);
  }

  public override render(): ReactNode {
    if (this.state.hasError) {
      return this.props.fallback({
        error: this.state.error,
        ...(this.state.hasRetried ? {} : { onRetry: this.handleRetry }),
        onReload: this.handleReload,
      });
    }

    return <React.Fragment key={this.state.generation}>{this.props.children}</React.Fragment>;
  }

  private readonly handleRetry = (): void => {
    this.setState((state) => ({
      hasError: false,
      error: undefined,
      generation: state.generation + 1,
      hasRetried: true,
    }));
  };

  private readonly handleReload = (): void => {
    globalThis.location.reload();
  };
}

/** How many floating panel contents hold this one: a nested panel's header is never the one under a grabber. */
const FloatingPanelContentDepthContext = React.createContext(0);

/**
 * A status the host shows in a phone sheet's header, in the trailing slot before the outermost panel's actions: the
 * workspace's own wait while the sheet covers the region that says it (Progressive Loading Policy rule 17). Nothing
 * elsewhere.
 */
const SheetHeaderStatusContext = React.createContext<ReactNode>(undefined);

/**
 * How the host draws a phone sheet's title as a control (the All switcher capsule, OP15): the outermost panel's string
 * title is handed to it in place of the plain heading. Nothing elsewhere, and nothing from `md` up.
 */
const SheetTitleContext = React.createContext<((title: string) => ReactNode) | undefined>(undefined);

function FloatingPanelContent({ children, className, errorFallback }: FloatingPanelContentProps): React.JSX.Element {
  const fallback = errorFallback ?? ((props) => <FloatingPanelErrorContent {...props} />);
  const depth = React.useContext(FloatingPanelContentDepthContext) + 1;
  const isMobile = useIsMobile();
  const isInsideDrawer = useIsInsideDrawer();
  /* The panel's report identity. Its title is content inside the boundary, so the instance stands for it. */
  const panelId = React.useId();
  return (
    <div
      className={cn('flex size-full flex-col', paneSurfaceClass.content, className)}
      data-slot='floating-panel-content'
    >
      <FloatingPanelContentDepthContext.Provider value={depth}>
        {/* A phone sheet is short: the outermost pane folds its filter row behind a header toggle. Desktop keeps the
            row, and a nested panel scopes the fold out so its row never answers the outer pane's toggle. */}
        <PaneSearchProvider isEnabled={isMobile && isInsideDrawer && depth === 1}>
          <FloatingPanelErrorBoundary panelId={panelId} fallback={fallback}>
            {children}
          </FloatingPanelErrorBoundary>
        </PaneSearchProvider>
      </FloatingPanelContentDepthContext.Provider>
    </div>
  );
}

/**
 * The flex items of a drawer bar's side: its children, looking through every `display: contents` wrapper (the slot a
 * pane fills, the grab strip around what it hands over), which lays its own children out in the side's row.
 *
 * @param parent - The side, or a wrapper inside it.
 * @returns The side's flex items.
 */
function sideItems(parent: Element): HTMLElement[] {
  return [...parent.children].flatMap((child) => {
    if (getComputedStyle(child).display === 'contents') {
      return sideItems(child);
    }
    return child instanceof HTMLElement ? [child] : [];
  });
}

/**
 * Holds a drawer bar's two sides at the width of the wider one, so the title column sits on the bar's centre line
 * whatever Close and the actions measure (Rule 6a). Each side is measured by its flex items, what a pane hands to the
 * header's slots included, and both sides take the larger width as their minimum. It
 * measures again when a side's content changes or the bar resizes, never at pointer rate.
 *
 * A flex item that draws nothing along the row (a pane's action group whose actions all render nothing, such as the
 * Editor's while no wait shows) is collapsed out of the row (`data-pane-header-collapsed`), so it takes no 8px gap and
 * the side measures what it shows: an empty child never pushes the title off the centre line. Each measure first
 * restores every collapsed item, so one that gains content shows again. An absolutely placed child is no flex item.
 *
 * @param barRef - The drawer bar.
 * @param isEnabled - Whether the header is a drawer bar.
 */
// oxlint-disable-next-line typescript/no-restricted-types -- React's `useRef(null)` object.
function useSymmetricSides(barRef: React.RefObject<HTMLElement | null>, isEnabled: boolean): void {
  React.useLayoutEffect(() => {
    const bar = barRef.current;
    if (!isEnabled || !bar) {
      return undefined;
    }
    const sides = [
      ...bar.querySelectorAll<HTMLElement>(
        ':scope > * > [data-slot=header-bar-start], :scope > * > [data-slot=header-bar-end]',
      ),
    ];
    /* From the side's first drawn flex item to its last, gaps included. Not a range over the side: a range's box leaves
       out the children of a `display: contents` slot in some Chromium versions, so what a pane handed over went
       unmeasured. */
    const contentWidth = (side: HTMLElement): number => {
      const boxes = sideItems(side)
        .filter((item) => item.dataset['paneHeaderCollapsed'] === undefined)
        .map((item) => item.getBoundingClientRect())
        .filter((box) => box.width > 0);
      if (boxes.length === 0) {
        return 0;
      }
      return Math.max(...boxes.map((box) => box.right)) - Math.min(...boxes.map((box) => box.left));
    };
    const collapseEmptyItems = (): void => {
      // A DOM without layout (jsdom) measures every box at zero, so it collapses nothing.
      if (bar.getBoundingClientRect().width === 0) {
        return;
      }
      const items = sides.flatMap((side) => sideItems(side));
      for (const item of items) {
        delete item.dataset['paneHeaderCollapsed'];
      }
      const empty = items.filter((item) => {
        const { position } = getComputedStyle(item);
        return position !== 'absolute' && position !== 'fixed' && item.getBoundingClientRect().width === 0;
      });
      for (const item of empty) {
        item.dataset['paneHeaderCollapsed'] = '';
      }
    };
    const measure = (): void => {
      collapseEmptyItems();
      const width = `${Math.max(0, ...sides.map((side) => contentWidth(side)))}px`;
      for (const side of sides) {
        if (side.style.minWidth !== width) {
          side.style.minWidth = width;
        }
      }
    };
    measure();
    /* Not `style`: the sides' own minimum is written here. */
    const mutations = new MutationObserver(measure);
    for (const side of sides) {
      mutations.observe(side, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['class', 'hidden'],
      });
    }
    const resizes = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : undefined;
    resizes?.observe(bar);
    return () => {
      mutations.disconnect();
      resizes?.disconnect();
    };
  }, [barRef, isEnabled]);
}

/**
 * A pane's ⋯ in the drawer bar: the pane's `menu` items, opened as a page of the drawer on a phone.
 *
 * @param props - The pane's title, its items and what runs as the menu closes.
 * @returns The ⋯ trigger and its menu.
 */
function PaneHeaderMenu({
  title,
  children,
  onCloseAutoFocus,
}: {
  readonly title: string;
  readonly children: React.ReactNode;
  readonly onCloseAutoFocus?: (event: Event) => void;
}): React.JSX.Element {
  return (
    <DropdownMenu modal={false}>
      <FloatingPanelMenuButton asChild tooltip='More actions' aria-label={`More ${title} actions`}>
        <DropdownMenuTrigger data-slot='pane-header-menu-trigger'>
          <MoreIcon aria-hidden />
        </DropdownMenuTrigger>
      </FloatingPanelMenuButton>
      <DropdownMenuContent align='end' drawerTitle={title} onCloseAutoFocus={onCloseAutoFocus}>
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * A hosted pane body's contextual actions, as menu items behind its drawer bar's ⋯ (Mobile UI Policy, Rule 6a). A pane
 * whose header the host draws (a phone drawer's `MobilePane`) cannot hand `menu` to that header, so its body hands the
 * items over here instead: they go to the bar's end before the filter toggle, the same ⋯ a pane's own `menu` makes.
 * Renders nothing where no drawer bar hosts the pane (`useIsPaneHeaderHosted`), where the body keeps its own buttons.
 *
 * @param props - The pane's title, which names the ⋯ ("More Console actions"), and its items.
 * @returns The ⋯ in the host's drawer bar, or nothing.
 */
function PaneHeaderMenuFill({
  title,
  children,
}: {
  readonly title: string;
  readonly children: React.ReactNode;
}): React.ReactNode {
  return (
    <PaneHeaderFill name='end'>
      <PaneHeaderMenu title={title}>{children}</PaneHeaderMenu>
    </PaneHeaderFill>
  );
}

type PaneHeaderProps = {
  /** The pane's name: its title, and what its Close names ("Close Files"). */
  readonly title: string;
  /**
   * Shown in place of the plain title: a capsule that opens the pane's options (the chat's tasks, a picker) or an
   * editor that renames in place. The pane keeps its name in `title`.
   */
  readonly titleControl?: React.ReactNode;
  /** The pane's contextual actions (reset, new file, ⋯). The filter toggle follows them by itself. */
  readonly actions?: React.ReactNode;
  /**
   * The pane's actions as menu items (`DropdownMenuItem`, a `DropdownMenuSub`), for the phone drawer bar: there they
   * replace `actions` behind the pane's ⋯, so the bar's end holds at most ⋯ and the filter toggle and the title keeps
   * room on the centre line (Rule 6a). The desktop row shows `actions` and ignores this.
   */
  readonly menu?: React.ReactNode;
  /**
   * Called as the ⋯ menu closes, before focus returns to ⋯: an item that created what takes focus next (a new file's
   * name field) moves focus there and prevents the return, as `DropdownMenuContent`'s own `onCloseAutoFocus`.
   */
  readonly onMenuCloseAutoFocus?: (event: Event) => void;
  /** `false` for a panel nothing closes (a notice in place of the workspace). */
  readonly hasClose?: boolean;
  /** The formatted key combination that toggles the pane, shown in Close's tooltip. */
  readonly closeShortcut?: string;
  /** Desktop only: controls before the title, such as the chat lane's toggle. */
  readonly lead?: React.ReactNode;
  readonly className?: string;
};

/**
 * The header of every pane, and the only one (Mobile UI Policy, Rule 6a). A pane names what goes in it and never where:
 *
 * - In a phone drawer it is a drawer bar laid out as a `HeaderBar`: Close at the start, the title centred (a plain
 *   title, or a capsule where the pane has options to open), the contextual actions at the end, the filter toggle
 *   last. A pane with several actions hands them over as `menu` items, which fold behind its ⋯. Both sides take the
 *   wider one's width, so the title's centre is the bar's centre whatever the sides hold. The row is 60px over a full-width hairline, inset 16px on both sides, on the pane's one surface, and it is
 *   the sheet's grab strip (`DrawerGrabStrip`): a drag that starts anywhere on the row, on Close, the title or an action
 *   as on the space between them, moves the sheet, and a tap on a control still activates it (I3, W1).
 * - Elsewhere it is the desktop row: the title at the start, the actions and Close at the end.
 *
 * @param props - The pane's name, its optional title control and actions, and whether it closes.
 * @returns The header row.
 */
function PaneHeader({
  title,
  titleControl,
  actions,
  menu,
  onMenuCloseAutoFocus,
  hasClose = true,
  closeShortcut,
  lead,
  className,
}: PaneHeaderProps): React.JSX.Element {
  const side = React.useContext(FloatingPanelContext)?.side ?? 'right';
  const isMobile = useIsMobile();
  const isInsideDrawer = useIsInsideDrawer();
  // A header sits in its own content (depth 1); one in a panel nested in another's content is deeper.
  const depth = React.useContext(FloatingPanelContentDepthContext);
  const isDrawerBar = isMobile && isInsideDrawer && depth <= 1;
  const renderSheetTitle = React.useContext(SheetTitleContext);
  /* Only the host provides it, and only for its covering sheet. */
  const sheetStatus = React.useContext(SheetHeaderStatusContext);
  const headerRef = React.useRef<HTMLDivElement>(null);
  useSymmetricSides(headerRef, isDrawerBar);

  const close = hasClose ? (
    <FloatingPanelClose
      label={`Close ${title}`}
      icon={CloseIcon}
      tooltipContent={(isOpen) => (
        <div className='flex items-center gap-2'>
          {isOpen ? 'Close' : 'Open'} {title}
          {closeShortcut === undefined ? null : <KeyShortcut variant='tooltip'>{closeShortcut}</KeyShortcut>}
        </div>
      )}
    />
  ) : null;

  if (isDrawerBar) {
    const bar = (
      <div
        ref={headerRef}
        className={cn(
          'group/floating-panel-content-header relative flex shrink-0 items-center border-b',
          // A drawer bar: a 60px row over its own hairline, inset 16px on both sides, as every drawer's header is.
          'h-(--drawer-ruled-bar-height)! px-4',
          // A side's flex item that draws nothing takes no gap (`useSymmetricSides`).
          '[&_[data-pane-header-collapsed]]:hidden',
          'fade-row',
          paneSurfaceClass.header,
          className,
        )}
        data-slot='floating-panel-content-header'
        data-pane-header='drawer'
        /* A sheet header: its chrome controls take the one drawer-header look, the white fill and the soft shadow of
           every other sheet header's (Rule 6a, OP60), from the chrome surface itself. */
        data-sheet-header=''
        onClickCapture={(event) => {
          // A nested drawer's portaled overlay must not activate any ancestor surface. Its content (a sheet a header
          // control opened, such as the chat switcher) and a popper's content keep their own clicks.
          if (!headerRef.current?.contains(event.target as Node)) {
            const target = event.target as Element;
            if (!target.closest('[data-radix-popper-content-wrapper], [data-vaul-drawer]')) {
              event.stopPropagation();
            }
          }
        }}
      >
        <HeaderBar
          /* Both sides take the wider side's width (`useSymmetricSides`), so the title column is centred on the bar
             whatever Close and the actions measure. */
          className='min-w-0 flex-1 self-stretch px-0'
          start={close}
          end={
            <>
              {sheetStatus}
              <PaneHeaderSlot name='end' />
              {menu === undefined ? (
                actions
              ) : (
                <PaneHeaderMenu title={title} onCloseAutoFocus={onMenuCloseAutoFocus}>
                  {menu}
                </PaneHeaderMenu>
              )}
              <FloatingPanelSearchToggle />
            </>
          }
        >
          <PaneHeaderSlot name='title'>
            {titleControl ?? (
              <Heading
                level={2}
                variant='item'
                className={cn(
                  'min-w-0 text-foreground',
                  renderSheetTitle === undefined ? 'truncate' : 'flex justify-center',
                )}
                data-slot='floating-panel-content-title'
              >
                {renderSheetTitle === undefined ? title : renderSheetTitle(title)}
              </Heading>
            )}
          </PaneHeaderSlot>
        </HeaderBar>
      </div>
    );
    return <DrawerGrabStrip>{bar}</DrawerGrabStrip>;
  }

  return (
    <div
      className={cn(
        'relative',
        floatingPanelContentHeaderVariants({ side }),
        paneSurfaceClass.header,
        isMobile && 'h-10 pr-2',
        className,
      )}
      data-slot='floating-panel-content-header'
      data-pane-header='row'
    >
      {lead}
      {titleControl ?? (
        <Heading level={2} variant='label' className='text-nowrap' data-slot='floating-panel-content-title'>
          {title}
        </Heading>
      )}
      {actions === undefined && close === null ? null : (
        <FloatingPanelContentHeaderActions>
          {actions}
          {close}
        </FloatingPanelContentHeaderActions>
      )}
    </div>
  );
}

type FloatingPanelContentHeaderActionsProps = {
  readonly children: React.ReactNode;
  readonly className?: string;
};

function FloatingPanelContentHeaderActions({
  children,
  className,
}: FloatingPanelContentHeaderActionsProps): React.JSX.Element {
  const isMobile = useIsMobile();
  return (
    <div
      className={cn(
        // `gap-1` and no inset: the same spacing the Dockview pane-action rows use.
        'flex items-center max-md:gap-1',
        /* The trailing control of a `fade-row` header: `fade-action` paints the scrim that
         * finishes a `fade-label` name's dissolve, over the row's own background. */
        'fade-action relative bg-(--fade-scrim-into)',
        'md:opacity-0',
        // Keyboard focus reveals the slot too, or a tabbed-to action is an invisible focus ring.
        'group-hover/floating-panel:opacity-100 md:focus-within:opacity-100',
        /* Rule 8: an open trigger keeps its context. A menu opened from the slot is portaled, so the pointer and the
         * focus both leave the panel once they enter it; the slot stays shown while the trigger is open. */
        'md:has-trigger-open:opacity-100',
        isMobile && 'gap-1 opacity-100 md:opacity-100',
        className,
      )}
      data-slot='floating-panel-content-header-actions'
    >
      {children}
    </div>
  );
}

type FloatingPanelMenuButtonProps = React.ComponentProps<typeof PaneButton>;

/**
 * Styled icon button for floating panel headers.
 *
 * Thin wrapper around the shared `PaneButton` on the `chrome` surface (D7: the phone's 44px outlined circle, the
 * desktop pane button unchanged) with the `floating-panel-menu-button` data-slot for styling hooks.
 *
 * When rendered inside a mobile drawer, stops click propagation at the button level so parent surfaces do not
 * respond to an action click. Propagation is stopped here (not on the parent actions container) so that React Portal
 * children like nested drawer overlays are unaffected. Its press still reaches the header's grab strip, so a drag that
 * starts on it moves the sheet (`DrawerGrabStrip`).
 */
function FloatingPanelMenuButton({
  className,
  onClick,
  ...properties
}: FloatingPanelMenuButtonProps): React.JSX.Element {
  const isMobile = useIsMobile();
  const isInsideDrawer = useIsInsideDrawer();
  const isDrawerHandle = isMobile && isInsideDrawer;

  return (
    /* D7: the chrome surface draws it, at phone width the 44px outlined circle of every drawer and page header (Rules
       2–4), from `md` up the 28px pane button beside it, square like its neighbours. */
    <ControlSurface surface='chrome' controlSize='chrome'>
      <PaneButton
        data-slot='floating-panel-menu-button'
        className={className}
        onClick={isDrawerHandle ? chainStopPropagation(onClick) : onClick}
        {...properties}
      />
    </ControlSurface>
  );
}

type FloatingPanelButtonGroupProps = {
  readonly children: React.ReactNode;
  readonly className?: string;
};

/**
 * Groups action buttons. The group draws nothing itself: on desktop the ghost buttons stand alone, and on a phone each
 * button is its own bordered circle, so a group never adds a second border around one.
 */
function FloatingPanelButtonGroup({ children, className }: FloatingPanelButtonGroupProps): React.JSX.Element {
  return (
    <div
      role='group'
      data-slot='floating-panel-button-group'
      className={cn('flex items-center max-md:gap-1', className)}
    >
      {children}
    </div>
  );
}

function FloatingPanelContentBody({ children, className }: FloatingPanelContentBodyProps): React.JSX.Element {
  return (
    <div className={cn('flex-1 overflow-y-auto', className)} data-slot='floating-panel-content-body'>
      {children}
    </div>
  );
}

// Default error content component for floating panels
type FloatingPanelErrorContentProps = FloatingPanelErrorFallbackProps & {
  readonly title?: string;
  readonly description?: string;
  readonly className?: string;
};

function FloatingPanelErrorContent({
  error,
  onRetry,
  onReload,
  title = 'Something went wrong',
  description,
  className,
}: FloatingPanelErrorContentProps): React.JSX.Element {
  const errorMessage = error?.message;
  const errorStack = error?.stack;
  /* Code that failed to load stays failed in this page (PL7 staging defects blueprint D17): rendering the panel again
   * meets the same failure, so only Reload is offered, and the page's recovery has already decided whether to reload. */
  const isCodeFailure = isCodeLoadFailure(error);
  /* Offline a reload fetches nothing new, so the panel says so and Try again waits for the network (WP4); the owner
   * decides at render with the network read now (O4). */
  const isOnline = useNetworkConnectivity();
  const isOffline = isCodeFailure && readCodeLoadFailureOutcome(error, isOnline) === 'offline';
  const displayTitle = isOffline ? codeNotOnDeviceCopy[0] : title;
  /* Offline the notice's words win over a caller's description, which describes the online failure. */
  const displayDescription = isOffline
    ? codeNotOnDeviceCopy[1]
    : (description ??
      (isCodeFailure
        ? 'Part of Tau did not finish loading. Reload to continue.'
        : errorMessage
          ? undefined
          : 'An unexpected error occurred. Please try again.'));

  return (
    <div className={cn('flex h-full flex-col items-center justify-center gap-4 p-6', className)}>
      <div className='flex w-full max-w-sm flex-col items-center gap-3 text-center'>
        {/* Error Icon */}
        <div className='flex size-12 items-center justify-center rounded-full bg-feature/10'>
          <AlertCircle className='size-6 text-feature' />
        </div>

        {/* Error Title */}
        <Heading level={3} variant='title' className='text-foreground'>
          {displayTitle}
        </Heading>

        {/* Description */}
        {displayDescription ? (
          <p className='max-w-xs text-sm text-muted-foreground'>{displayDescription}</p>
        ) : undefined}

        {isOffline ? undefined : (
          <p className='max-w-3xs text-sm text-pretty text-muted-foreground'>
            Our team has been notified of the error and will investigate it shortly.
          </p>
        )}

        {/* Error Details with Stack Trace */}
        {errorStack ? (
          <CollapsibleCodeBlock
            language='bash'
            title={errorMessage ?? 'Error'}
            text={errorStack}
            collapsedLineCount={3}
            className='text-left text-feature/80'
            containerClassName='w-full'
          />
        ) : errorMessage ? (
          <div className='w-full rounded-md border border-feature/20 bg-feature/5 p-3 text-left'>
            <p className='text-xs font-medium text-feature/80'>{errorMessage}</p>
          </div>
        ) : undefined}
      </div>

      {/* Action Buttons */}
      <div className='flex flex-wrap items-center justify-center gap-2'>
        {isCodeFailure || onRetry === undefined ? undefined : (
          <Button variant='default' size='sm' className='gap-2' onClick={onRetry}>
            <RotateCcw />
            Try Again
          </Button>
        )}
        <Button
          variant={isCodeFailure || onRetry === undefined ? 'default' : 'outline'}
          size='sm'
          className='gap-2'
          disabled={isOffline}
          onClick={onReload}
        >
          <RefreshCcw />
          {isOffline ? offlineRetryLabel : 'Reload Page'}
        </Button>
      </div>
    </div>
  );
}

export {
  FloatingPanel,
  FloatingPanelTrigger,
  FloatingPanelContent,
  PaneHeader,
  PaneHeaderMenuFill,
  FloatingPanelContentHeaderActions,
  FloatingPanelMenuButton,
  FloatingPanelButtonGroup,
  FloatingPanelContentBody,
  FloatingPanelErrorContent,
  SheetHeaderStatusContext,
  SheetTitleContext,
  useFloatingPanel,
};
export type { Side, Align, FloatingPanelErrorFallbackProps, PaneHeaderProps };
