import { HomeFileManagerNotice } from '#hooks/use-file-manager.js';
import { Link, NavigationType, Outlet, useLocation, useNavigationType } from 'react-router';
import { Fragment } from 'react/jsx-runtime';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import type { CSSProperties, ReactNode, UIEvent } from 'react';
import { LayoutPriority } from 'allotment';
import { ChevronLeft } from 'lucide-react';
import { Allotment } from '#components/panes/allotment.js';
import type { AllotmentHandle } from 'allotment';
import { AppSidebar } from '#components/layout/app-sidebar.js';
import { PhoneTopBarContext } from '#components/layout/page-header.js';
import type { PhoneTopBar } from '#components/layout/page-header.js';
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbSeparator,
} from '@taucad/ui/components/breadcrumb';
import { Button } from '@taucad/ui/components/button';
import { ControlSurface } from '@taucad/ui/components/control-surface';
import { HeaderBar } from '@taucad/ui/components/header-bar';
import { SidebarInset, SidebarProvider, SidebarTrigger, useSidebar } from '#components/ui/sidebar.js';
import { useTypedMatches } from '#hooks/use-typed-matches.js';
import type { TypedUiMatchWithHandle } from '#types/matches.types.js';
import { cn } from '@taucad/ui/utils/cn';
import { Compose } from '@taucad/ui-kit/utils/compose';
import { CommandPaletteProvider, RouteCommandPaletteItems } from '#components/layout/command-palette.js';
import { AgentTerminalDialog } from '#components/terminal/agent-terminal-dialog.js';
import { SettingsDialog } from '#components/settings/settings-dialog.js';
import { useResolvedAuth } from '#hooks/use-resolved-auth.js';
import { useFeatureFlags } from '#flags/use-feature.js';
import { DesktopTitlebarControls, TitlebarNavigation } from '#components/layout/desktop-titlebar-controls.js';
import { isDesktopTarget } from '#lib/build-target.js';
import { reportBootStage } from '#lib/boot-signals.js';
import { useDesktopFullscreen } from '#hooks/use-desktop-fullscreen.js';
import { sidebarPreferredWidth } from '@taucad/ui-core/constants/sidebar.constants';
import { useIsMobile } from '@taucad/ui/hooks/use-mobile';
import { WorkspaceFrame } from '#routes/w.$workspace.$project/workspace-frame.js';
import { useWorkspaceFrameState } from '#components/layout/use-workspace-frame-state.js';
import { documentScrollClass } from '#components/layout/document-scroll.js';

/** The phone page bar's band (Mobile UI Policy, Rule 6): 44px chrome circles under the safe-area edge, 8px below. */
export const headerHeight = 'calc(var(--spacing) * 13)';
export const desktopHeaderHeight = 'calc(var(--spacing) * 9)';

// Closed headers reserve only their visible controls; open headers follow the resizable pane.
const closedTitlebarControlsWidth = 'calc(var(--spacing) * 26)';
const browserClosedTitlebarControlsWidth = 'calc(var(--spacing) * 10)';
const windowedClosedTitlebarControlsWidth = 'calc(var(--spacing) * 44)';

const sidebarMinimumWidth = 192;
const sidebarMaximumWidth = 480;
const sidebarKeyboardResizeStep = 16;

const headerOffsetClasses = 'mt-(--header-height) h-[calc(100%-var(--header-height)-1px)]';
// A phone-only bar offsets the page below `md` only; from `md` up the page keeps the headerless layout.
const phoneHeaderOffsetClasses = 'max-md:mt-(--header-height) max-md:h-[calc(100%-var(--header-height)-1px)]';
/**
 * Without a header, the closed sidebar's titlebar controls overlay the page top from `md` up; a page that draws its
 * own bar (`enablePageHeader: false`) keeps this inset as the shell gives a headerless page.
 *
 * @public
 */
export const desktopTitlebarInset = 'md:sidebar-closed:pt-9 md:pointer-coarse:sidebar-closed:pt-10';

/**
 * The desktop app's headerless page inset: the whole top row is the window's titlebar, so the page starts below it
 * whether or not the sidebar is open. Nothing of the page sits under the window-wide drag band, where Electron's
 * `app-region: drag` would swallow its clicks whatever `pointer-events` or stacking says.
 */
const desktopHeaderlessInset = 'pt-9';

/**
 * How far the desktop window's drag band reaches across the top row.
 *
 * - `window`: the whole width. Every route whose top row the shell owns gets it: headered pages (the header's
 *   controls opt out with `no-drag`), headerless pages (which start below the row, `desktopHeaderlessInset`) and
 *   routes without the shell. A new page is draggable across its top without doing anything.
 * - `titlebar-controls`: only the titlebar controls island. A route that draws its own bar (`enablePageHeader:
 *   false`) owns its top row and declares its own drag region on that bar (dockview's tab strip, `FloatingPanel`).
 */
type DesktopDragBandExtent = 'window' | 'titlebar-controls';

/**
 * The desktop window's grab band (`titleBarStyle: 'hiddenInset'` gives macOS no implicit drag area). Chromium unions
 * the `drag` rects and subtracts the `no-drag` ones, so interactive chrome in the band opts itself back out.
 */
function DesktopDragBand({ extent }: { readonly extent: DesktopDragBandExtent }): React.JSX.Element {
  return (
    <span
      aria-hidden
      data-slot='desktop-drag-band'
      data-extent={extent}
      className={cn(
        'pointer-events-none fixed top-0 left-0 z-0 h-9 [app-region:drag]',
        extent === 'window' ? 'w-full' : 'w-(--titlebar-controls-width)',
      )}
    />
  );
}

/*
 * Each history entry keeps its place in the shell's scroller. React Router's
 * `ScrollRestoration` restores `window`, but `html, body { overflow: hidden }`
 * (global.css) makes the shell's inner element the one that scrolls, so Back
 * used to land at the top. `Page` owns it once for every document route.
 */
const scrollStorageKey = (locationKey: string): string => `tau.page-scroll.${locationKey}`;

const readSavedScroll = (locationKey: string): number => {
  try {
    return Number(globalThis.sessionStorage.getItem(scrollStorageKey(locationKey)) ?? 0);
  } catch {
    // A blocked store means no saved place, never a broken page.
    return 0;
  }
};

/** Milliseconds a restored offset is held while the page settles, unless the person scrolls first. */
const restoreHoldDuration = 1000;
const restoreReleaseEvents = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;

/**
 * Holds `scroller` at `top` while its content settles. The shell remounts on Back
 * from a wrapper-less route and its sidebar pane sizes itself a frame later, so the
 * content first lays out at another width and height; the browser's scroll
 * anchoring then moves the offset. Re-applying on every resize keeps the saved
 * place; the hold ends on the person's first scroll input or after `restoreHoldDuration`.
 */
const holdScrollPosition = (scroller: HTMLElement, top: number, onRelease: () => void): (() => void) => {
  const observer = new ResizeObserver(() => {
    scroller.scrollTop = top;
  });
  observer.observe(scroller);
  /* The content's boxes: a `display: contents` host (the shell's workspace frame host, A15b2) has none, so its
   * children are observed in its place. */
  const observeBoxes = (parent: Element): void => {
    for (const child of parent.children) {
      if (getComputedStyle(child).display === 'contents') {
        observeBoxes(child);
      } else {
        observer.observe(child);
      }
    }
  };
  observeBoxes(scroller);
  const release = (): void => {
    observer.disconnect();
    clearTimeout(holdTimeout);
    for (const type of restoreReleaseEvents) {
      scroller.removeEventListener(type, release);
    }
    onRelease();
  };
  const holdTimeout = setTimeout(release, restoreHoldDuration);
  for (const type of restoreReleaseEvents) {
    scroller.addEventListener(type, release, { passive: true });
  }
  return release;
};

// ponytail: one sessionStorage write per scroll event; batch on `scrollend` if it ever shows in a profile.
const saveScroll = (locationKey: string, scrollTop: number): void => {
  try {
    globalThis.sessionStorage.setItem(scrollStorageKey(locationKey), String(scrollTop));
  } catch {
    // Persistence is best-effort.
  }
};

type PageTitles = {
  /** The deepest `Handle.title`: what the phone top bar calls this page. */
  readonly title: string | undefined;
  /** The next titled match above it at another path: the back-to-parent crumb. */
  readonly parent: { readonly to: string; readonly label: string } | undefined;
  /** The titled match's own path: actions from routes above it belong to another page. */
  readonly path: string | undefined;
};

/**
 * The page's own title and its parent, read from the matched routes (D11). A nested
 * route (`/projects/new` under `/projects`) gets its parent's title and path as the
 * crumb; a top-level route, or a child that names no title of its own, gets none.
 * The desktop build keeps its titlebar and has no phone bar, so it gets neither.
 */
const resolvePageTitles = (matches: readonly TypedUiMatchWithHandle[], isDesktopTarget: boolean): PageTitles => {
  if (isDesktopTarget) {
    return { title: undefined, parent: undefined, path: undefined };
  }
  const titled = matches.flatMap((match) => {
    const title = typeof match.handle.title === 'function' ? match.handle.title(match) : match.handle.title;
    return title ? [{ to: match.pathname, label: title }] : [];
  });
  const page = titled.at(-1);
  const parent = titled.slice(0, -1).findLast((entry) => entry.to !== page?.to);
  return { title: page?.label, parent, path: page?.to };
};

/** Classes that change from `md` up when the route has a phone title: the trail then shows only from `md`. */
const titledTrailClasses = (
  hasPhoneTitle: boolean,
): { readonly cluster: string | undefined; readonly breadcrumbItem: string } =>
  hasPhoneTitle
    ? // Phones show the title instead of the trail's last item.
      { cluster: 'min-w-0', breadcrumbItem: 'md:last:block' }
    : { cluster: undefined, breadcrumbItem: 'last:block' };

/**
 * The phone page bar's Back to the parent page, named "Back to Projects": a chrome circle in a `HeaderBar`'s start
 * slot (Mobile UI Policy, Rule 6), 44px at phone width from the slot's chrome surface and size. Every phone bar that
 * returns to a parent draws this one, so the words and the target stay the same (I6).
 *
 * @param props - The parent's path and title, and the caller's placement classes.
 * @returns The Back circle.
 * @public
 */
export function PageParentCrumb({
  to,
  label,
  className,
}: {
  readonly to: string;
  readonly label: string;
  readonly className?: string;
}): React.JSX.Element {
  return (
    <Button asChild variant='ghost' size='icon' glyph='lg' className={className} data-slot='page-parent-crumb'>
      <Link to={to} aria-label={`Back to ${label}`}>
        <ChevronLeft aria-hidden />
      </Link>
    </Button>
  );
}

/**
 * The web build's phone page bar (Mobile UI Policy, Rule 6): a `HeaderBar` with one chrome circle at the start (Back
 * to the parent page, else the sidebar toggle) and the page's title centred. The route's action is not here: it is
 * the primary capsule of {@link PageActionBar}. From `md` up the breadcrumb trail orients instead.
 */
function PhonePageBar({ titles }: { readonly titles: PageTitles }): React.JSX.Element {
  return (
    <HeaderBar
      data-slot='page-phone-bar'
      className='pointer-events-auto size-full pb-2 md:hidden'
      start={
        titles.parent ? (
          <PageParentCrumb to={titles.parent.to} label={titles.parent.label} />
        ) : (
          /* The slot's chrome surface and size make it the 44px circle; the trigger draws its own glyph (WP4). */
          <SidebarTrigger />
        )
      }
    >
      {titles.title === undefined ? null : (
        /* Not a heading, and hidden from assistive tech: the page's `PageHeader` keeps the one `<h1>` that names the page. */
        <span aria-hidden data-slot='page-title'>
          {titles.title}
        </span>
      )}
    </HeaderBar>
  );
}

/**
 * The route's one action at phone width (Mobile UI Policy, Rule 7): the primary capsule at the bottom trailing edge,
 * 16px from the inline end and 16px above the bottom safe-area inset, over the page's content, which pads its end so
 * its last row scrolls clear (`pageActionClearance`). Its slot gives the action the chrome surface and size (44px).
 * From `md` up the action stays where the route puts it.
 */
function PageActionBar({ children }: { readonly children: ReactNode }): React.JSX.Element {
  return (
    <div
      data-slot='page-action-bar'
      className='pointer-events-none absolute inset-x-0 bottom-0 z-20 flex justify-end px-4 pb-[calc(var(--spacing)*4+env(safe-area-inset-bottom))] *:pointer-events-auto md:hidden'
    >
      <ControlSurface surface='chrome' controlSize='chrome'>
        {children}
      </ControlSurface>
    </div>
  );
}

/** The page scroller's end padding below `md` while the action bar draws: the capsule, its 16px gap and 16px more. */
const pageActionClearance = 'max-md:pb-[calc(var(--chrome-size)+var(--spacing)*8+env(safe-area-inset-bottom))]';

const selectPageAction = (
  actionItems: readonly TypedUiMatchWithHandle[],
  pagePath: string | undefined,
): TypedUiMatchWithHandle | undefined => {
  const deepest = actionItems.at(-1);
  return deepest && pagePath !== undefined && deepest.pathname.length < pagePath.length ? undefined : deepest;
};

type HeaderLayout = {
  readonly reserveHeader: boolean;
  /** The header exists only as the phone top bar (no breadcrumb or all-width action). */
  readonly isPhoneOnly: boolean;
  /** `--header-height` for the inset. */
  readonly insetClass: string;
  /** The scroller's offset below the header. */
  readonly sectionClass: string | undefined;
  /** One of the `phoneTopBars` constants, so the context value is stable across renders. */
  readonly phoneTopBar: PhoneTopBar;
};

const phoneTopBars = {
  none: { hasTitle: false, hasAction: false },
  title: { hasTitle: true, hasAction: false },
  action: { hasTitle: false, hasAction: true },
  both: { hasTitle: true, hasAction: true },
} as const satisfies Record<string, PhoneTopBar>;

const selectPhoneTopBar = (hasTitle: boolean, hasAction: boolean): PhoneTopBar => {
  if (hasTitle) {
    return hasAction ? phoneTopBars.both : phoneTopBars.title;
  }
  return hasAction ? phoneTopBars.action : phoneTopBars.none;
};

/**
 * Where the route header sits. The phone top bar (D11) is decided from route facts
 * alone and placed by CSS (`md:hidden`, `md:[--header-height:0px]`), so the server
 * markup already paints a phone's bar and the page's hidden title: nothing moves
 * after hydration. An untitled route gets the bar too, holding only the sidebar trigger: it
 * used to be reserved from `isMobile`, which the server cannot know, so on a phone the whole
 * page moved down 48px when the app hydrated. `isMobile` now only matters to the desktop app.
 */
const resolveHeaderLayout = ({
  enablePageHeader,
  isDesktopTarget,
  isMobile,
  hasPageHeaderChrome,
  hasTitle,
  hasAction,
}: {
  readonly enablePageHeader: boolean;
  readonly isDesktopTarget: boolean;
  readonly isMobile: boolean;
  readonly hasPageHeaderChrome: boolean;
  readonly hasTitle: boolean;
  readonly hasAction: boolean;
}): HeaderLayout => {
  const hasPhoneBar = enablePageHeader && !isDesktopTarget;
  const reserveHeader = enablePageHeader && (hasPageHeaderChrome || (isDesktopTarget && isMobile) || hasPhoneBar);
  const isPhoneOnly = hasPhoneBar && !hasPageHeaderChrome;
  const phone = { phoneTopBar: selectPhoneTopBar(hasPhoneBar && hasTitle, hasPhoneBar && hasAction) };
  if (!reserveHeader) {
    return {
      reserveHeader,
      isPhoneOnly,
      insetClass: '[--header-height:0px]',
      sectionClass: enablePageHeader ? (isDesktopTarget ? desktopHeaderlessInset : desktopTitlebarInset) : undefined,
      ...phone,
    };
  }
  if (isPhoneOnly) {
    return {
      reserveHeader,
      isPhoneOnly,
      insetClass: '[--header-height:calc(var(--spacing)*13)] md:[--header-height:0px]',
      sectionClass: cn(phoneHeaderOffsetClasses, desktopTitlebarInset),
      ...phone,
    };
  }
  return {
    reserveHeader,
    isPhoneOnly,
    insetClass: isDesktopTarget
      ? '[--header-height:calc(var(--spacing)*9)]'
      : /* Under a coarse pointer from `md` the top row is 40 px, 4 px taller than the desktop's, and its 28 px controls
           reach its height (Rule 10, WCAG 2.5.8). */
        '[--header-height:calc(var(--spacing)*13)] md:[--header-height:calc(var(--spacing)*9)] md:pointer-coarse:[--header-height:calc(var(--spacing)*10)]',
    sectionClass: headerOffsetClasses,
    ...phone,
  };
};

/**
 * The shell's route header. From `md` up it holds the breadcrumb trail and the route action; in the web build below
 * `md` it is the phone page bar (Rule 6), and the route's action is the bottom capsule of {@link PageActionBar}. The
 * desktop app keeps its titlebar row at every width (C8).
 */
function PageShellHeader({
  isDesktopTarget,
  hasPageHeaderChrome,
  isPhoneOnly,
  breadcrumbItems,
  titles,
  actionMatch,
}: {
  readonly isDesktopTarget: boolean;
  readonly hasPageHeaderChrome: boolean;
  /** The header is only the phone top bar: hidden from `md` up, where it takes no room. */
  readonly isPhoneOnly: boolean;
  readonly breadcrumbItems: readonly TypedUiMatchWithHandle[];
  readonly titles: PageTitles;
  /** D11/I4: the deepest route that declares `actions`; only its one action renders. */
  readonly actionMatch: TypedUiMatchWithHandle | undefined;
}): React.JSX.Element {
  const hasBreadcrumbItems = breadcrumbItems.length > 0;
  const trail = titledTrailClasses(titles.title !== undefined);
  const isPhoneOnlyAction = actionMatch?.handle.actionsScope === 'phone';
  /* Below `md` the web build draws the phone page bar in place of the trail and the action. */
  const desktopOnly = isDesktopTarget ? undefined : 'max-md:hidden';
  return (
    <header
      className={cn(
        'pointer-events-none absolute top-0 z-20 flex h-(--header-height) w-full shrink-0 items-center justify-between gap-2',
        hasPageHeaderChrome && 'border-b bg-sidebar',
        // Rule 6: the phone bar is chrome circles on the page's own ground, with no hairline under it.
        !isDesktopTarget && 'max-md:border-b-0 max-md:bg-transparent',
        isPhoneOnly && 'md:hidden',
      )}
    >
      {isDesktopTarget ? null : <PhonePageBar titles={titles} />}
      <div
        className={cn(
          'pointer-events-auto ml-2 flex h-full items-center gap-1 md:sidebar-closed:ml-(--titlebar-controls-width)',
          !hasBreadcrumbItems && 'md:hidden',
          trail.cluster,
          desktopOnly,
          isDesktopTarget && '[app-region:no-drag]',
        )}
      >
        <Breadcrumb className='hidden [&:has(>:not(:empty))]:block'>
          <BreadcrumbList
            className={cn(
              'sm:gap-0',
              '[&_[data-slot=button]]:h-7 [&_[data-slot=button]]:rounded-sm [&_[data-slot=button]]:p-2',
              "[&_[data-slot='tooltip-trigger']]:h-7 [&_[data-slot='tooltip-trigger']]:rounded-sm [&_[data-slot='tooltip-trigger']]:p-2",
              "[&_[data-slot='breadcrumb-link']]:h-7 [&_[data-slot='breadcrumb-link']]:rounded-sm [&_[data-slot='breadcrumb-link']]:p-2",
              '[&_[data-slot=input]]:h-7 [&_[data-slot=input]]:rounded-sm',
            )}
          >
            {breadcrumbItems.map((match) => {
              const breadcrumb = match.handle.breadcrumb?.(match);
              const breadcrumbArray = Array.isArray(breadcrumb) ? breadcrumb : [breadcrumb];

              return (
                <Fragment key={match.id}>
                  {breadcrumbArray.map((item, index) => (
                    // oxlint-disable-next-line react/no-array-index-key -- these are stable.
                    <Fragment key={`${match.id}-${index}`}>
                      <BreadcrumbSeparator className='hidden first:hidden lg:block' />
                      <BreadcrumbItem className={cn('hidden hover:text-foreground lg:block', trail.breadcrumbItem)}>
                        <BreadcrumbLink asChild>{item}</BreadcrumbLink>
                      </BreadcrumbItem>
                    </Fragment>
                  ))}
                </Fragment>
              );
            })}
          </BreadcrumbList>
        </Breadcrumb>
      </div>

      <div
        className={cn(
          'pointer-events-auto flex items-center gap-2 px-2',
          desktopOnly,
          isDesktopTarget && '[app-region:no-drag]',
        )}
      >
        {/* A phone-only action never draws here: the web build's phone bar carries it as the bottom capsule. */}
        {actionMatch && !isPhoneOnlyAction ? (
          <div data-slot='page-header-action' className='contents'>
            {actionMatch.handle.actions?.(actionMatch)}
          </div>
        ) : null}
      </div>
    </header>
  );
}

/** Renders the main content area of the page: the route outlet, or the error content. */
function SectionContent({ error }: { readonly error: ReactNode | undefined }): React.JSX.Element {
  // oxlint-disable-next-line react/jsx-no-useless-fragment -- needed for consistent return type
  return <>{error ?? <Outlet />}</>;
}

const WebTitlebarControls = ({
  onSidebarResize,
}: {
  readonly onSidebarResize: (direction: 'narrower' | 'wider') => void;
}): React.JSX.Element => (
  <div
    data-slot='web-titlebar-controls'
    /* Under touch the bar gives Toggle Sidebar and Home 8 px of reach above and below (Rule 1). From `md` under touch
       the bar is the 40 px top row, so its controls reach its height, and the 8 px gap gives each 4 px of reach along
       the bar, a 36×40 target (Rule 10). A fine pointer keeps the 36 px bar and the 4 px gap. */
    className='fixed top-0 left-0 z-50 hidden h-9 w-(--titlebar-controls-width) items-center touch-gap-1 bg-transparent pr-1 pl-2 touch-reach-y-2 md:flex md:pointer-coarse:h-10 md:pointer-coarse:touch-gap-2'
  >
    <TitlebarNavigation onSidebarResize={onSidebarResize} />
  </div>
);

/**
 * The shell's children that take their width from `--titlebar-controls-width`, which follows `--sidebar-panel-width`
 * while the sidebar is open. A divider drag sizes them directly (R3).
 */
const titlebarWidthSelector = [
  ':scope > [data-slot=web-titlebar-controls]',
  ':scope > [data-slot=desktop-titlebar]',
  ':scope > [data-slot=desktop-drag-band][data-extent=titlebar-controls]',
].join(', ');

/**
 * Keeps `--sidebar-panel-width` on the shell in step with the sidebar pane without writing it at pointer rate.
 *
 * The property is inherited by every element of the application, so writing it restyles all of them: 28.5 ms per step
 * in WebKit (editor layout performance, Finding 5). Allotment already sizes both panes inline, so during a drag only
 * the titlebar controls, the property's one live consumer, need the new width, and they take it as their own `width`.
 * The property is written once on release, and at once for a change outside a drag (a keyboard step, a reset).
 */
const useSidebarPanelWidth = (
  // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- React ref object
  shellRef: React.RefObject<HTMLDivElement | null>,
  widthRef: React.RefObject<number>,
): {
  readonly onChange: (sizes: number[]) => void;
  readonly onDragStart: () => void;
  readonly onDragEnd: () => void;
} => {
  const publishedWidthRef = useRef(sidebarPreferredWidth);
  const isDraggingRef = useRef(false);

  const sizedConsumers = useCallback(
    (): HTMLElement[] => [...(shellRef.current?.querySelectorAll<HTMLElement>(titlebarWidthSelector) ?? [])],
    [shellRef],
  );

  const publish = useCallback(() => {
    const shell = shellRef.current;
    if (!shell || publishedWidthRef.current === widthRef.current) {
      return;
    }
    publishedWidthRef.current = widthRef.current;
    // oxlint-disable-next-line tau-lint/no-style-custom-property-write -- once per drag release or keyboard step, never per pointer move.
    shell.style.setProperty('--sidebar-panel-width', `${widthRef.current}px`);
  }, [shellRef, widthRef]);

  const onChange = useCallback(
    (sizes: number[]) => {
      const width = sizes[0];
      if (width === undefined || width <= 0) {
        return;
      }
      widthRef.current = width;
      if (!isDraggingRef.current) {
        publish();
        return;
      }
      // Matches `calc(var(--sidebar-panel-width) - 1px)`, the open sidebar's titlebar width.
      for (const consumer of sizedConsumers()) {
        consumer.style.width = `${width - 1}px`;
      }
    },
    [publish, sizedConsumers, widthRef],
  );

  const onDragStart = useCallback(() => {
    isDraggingRef.current = true;
  }, []);

  const onDragEnd = useCallback(() => {
    isDraggingRef.current = false;
    publish();
    for (const consumer of sizedConsumers()) {
      consumer.style.removeProperty('width');
    }
  }, [publish, sizedConsumers]);

  return { onChange, onDragStart, onDragEnd };
};

/**
 * The shell's first-paint geometry. Allotment sizes its panes from a measurement after
 * hydration, so the server markup's panes had no position or width and the first paint
 * could lay the content out at the window's left edge (Finding 5). These classes place
 * both panes where Allotment will put them, from the same `--sidebar-panel-width` and
 * open state; once Allotment lays out, its inline `left` and `width` take over with the
 * same values, so nothing moves. Below `md` the sidebar is a sheet and the content is
 * full width.
 */
const shellPaneClasses = {
  sidebar: 'left-0 w-(--sidebar-panel-width) max-md:hidden sidebar-closed:hidden',
  content: cn(
    'left-(--sidebar-panel-width) w-[calc(100%-var(--sidebar-panel-width))]',
    'max-md:left-0 max-md:w-full sidebar-closed:left-0 sidebar-closed:w-full',
  ),
} as const;

const ApplicationShell = ({
  children,
  isDesktopTarget,
  dragBandExtent,
}: {
  readonly children: ReactNode;
  readonly isDesktopTarget: boolean;
  readonly dragBandExtent: DesktopDragBandExtent;
}): React.JSX.Element => {
  const { isMobile, open } = useSidebar();
  const isFullscreen = useDesktopFullscreen();
  const allotmentRef = useRef<AllotmentHandle>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const sidebarWidthRef = useRef(sidebarPreferredWidth);
  const {
    onChange: onSidebarPanelChange,
    onDragStart: onSidebarPanelDragStart,
    onDragEnd: onSidebarPanelDragEnd,
  } = useSidebarPanelWidth(shellRef, sidebarWidthRef);

  const resizeSidebar = useCallback(
    (direction: 'narrower' | 'wider') => {
      if (isMobile || !open) {
        return;
      }

      const delta = direction === 'narrower' ? -sidebarKeyboardResizeStep : sidebarKeyboardResizeStep;
      const nextSidebarWidth = Math.min(
        sidebarMaximumWidth,
        Math.max(sidebarMinimumWidth, sidebarWidthRef.current + delta),
      );
      const shellWidth = shellRef.current?.clientWidth;
      if (!shellWidth || nextSidebarWidth === sidebarWidthRef.current) {
        return;
      }

      allotmentRef.current?.resize([nextSidebarWidth, Math.max(0, shellWidth - nextSidebarWidth)]);
      sidebarWidthRef.current = nextSidebarWidth;
    },
    [isMobile, open],
  );

  return (
    <div
      ref={shellRef}
      data-slot='application-shell'
      data-sidebar-open={!isMobile && open}
      className='group/app-shell relative size-full min-h-0 overflow-hidden'
      style={
        {
          '--sidebar-panel-width': `${sidebarPreferredWidth}px`,
          '--titlebar-controls-width':
            open && !isMobile
              ? 'calc(var(--sidebar-panel-width) - 1px)'
              : isDesktopTarget
                ? isFullscreen
                  ? closedTitlebarControlsWidth
                  : windowedClosedTitlebarControlsWidth
                : browserClosedTitlebarControlsWidth,
          ...(isFullscreen ? { '--desktop-titlebar-inset': 'calc(var(--spacing) * 2)' } : {}),
        } as CSSProperties
      }
    >
      {isDesktopTarget ? <DesktopDragBand extent={dragBandExtent} /> : null}
      {isDesktopTarget ? (
        <DesktopTitlebarControls isFullscreen={isFullscreen} onSidebarResize={resizeSidebar} />
      ) : (
        <WebTitlebarControls onSidebarResize={resizeSidebar} />
      )}
      <Allotment
        paneLabels={['Sidebar', 'Content']}
        // The shell has no slow data, so nothing in it may stream as a fallback (R10).
        hasPaneSuspense={false}
        id='application-allotment'
        ref={allotmentRef}
        proportionalLayout={false}
        separator={false}
        snap={false}
        className='size-full [--separator-border:var(--sidebar-border)]'
        onChange={onSidebarPanelChange}
        onDragStart={onSidebarPanelDragStart}
        onDragEnd={onSidebarPanelDragEnd}
      >
        <Allotment.Pane
          key='app-sidebar'
          className={shellPaneClasses.sidebar}
          minSize={sidebarMinimumWidth}
          preferredSize={sidebarPreferredWidth}
          maxSize={sidebarMaximumWidth}
          priority={LayoutPriority.Low}
          visible={!isMobile && open}
        >
          <AppSidebar />
        </Allotment.Pane>
        <Allotment.Pane key='app-main' className={shellPaneClasses.content} priority={LayoutPriority.High}>
          {children}
        </Allotment.Pane>
      </Allotment>
    </div>
  );
};

export function Page({ error }: { readonly error?: ReactNode }): React.JSX.Element {
  const resolvedAuth = useResolvedAuth();
  const flags = useFeatureFlags();
  const desktopTarget = isDesktopTarget();

  const {
    breadcrumbItems,
    hasBreadcrumbItems,
    titleItems,
    actionItems,
    pageWrapperMatches,
    isContained,
    providers,
    enablePageHeaderMatches,
  } = useTypedMatches((handles) => ({
    breadcrumbItems: handles.breadcrumb,
    hasBreadcrumbItems: handles.breadcrumb.length > 0,
    titleItems: handles.title,
    actionItems: handles.actions,
    pageWrapperMatches: handles.enablePageWrapper,
    isContained: handles.scroll.some((match) => match.handle.scroll === 'contained'),
    providers: handles.providers,
    enablePageHeaderMatches: handles.enablePageHeader,
  }));
  const { key: locationKey, pathname, hash } = useLocation();
  const workspaceFrame = useWorkspaceFrameState();
  // D4.1: every route scrolls at the shell unless it declares `scroll: 'contained'`; the pending workspace frame is
  // laid out as the project route, which is contained.
  const isDocumentScroll = !isContained && !workspaceFrame.pending;
  const navigationType = useNavigationType();
  const pageScrollRef = useRef<HTMLDivElement>(null);
  const previousPathnameRef = useRef(pathname);
  const isRestoringRef = useRef(false);
  // The entry the document loaded at, until the first navigation away from it.
  const loadedKeyRef = useRef<string | undefined>(locationKey);
  useLayoutEffect(() => {
    const scroller = pageScrollRef.current;
    const isSamePage = previousPathnameRef.current === pathname;
    previousPathnameRef.current = pathname;
    if (loadedKeyRef.current !== locationKey) {
      loadedKeyRef.current = undefined;
    }
    if (!isDocumentScroll || !scroller) {
      return;
    }
    if (navigationType === NavigationType.Replace && isSamePage) {
      // A filter or dialog written to the URL replaces the entry: stay put and
      // carry the offset over to the new key.
      saveScroll(locationKey, scroller.scrollTop);
      return;
    }
    // Back and Forward restore the entry's offset; a new entry starts at the top
    // (the scroller outlives the navigation).
    if (navigationType !== NavigationType.Pop) {
      scroller.scrollTop = 0;
      return;
    }
    const savedTop = readSavedScroll(locationKey);
    // The loaded entry with no offset of its own keeps where the person has scrolled while the page hydrated: a reset
    // here moves the page under a finger that is already on it.
    if (savedTop === 0 && loadedKeyRef.current === locationKey) {
      return;
    }
    scroller.scrollTop = savedTop;
    // The top needs no hold, and a fragment names its own place, which the route scrolls to after this.
    if (savedTop === 0 || hash !== '') {
      return;
    }
    // Scrolls the settling layout causes are not the person's, so they are not saved.
    isRestoringRef.current = true;
    return holdScrollPosition(scroller, savedTop, () => {
      isRestoringRef.current = false;
    });
  }, [isDocumentScroll, hash, locationKey, navigationType, pathname]);
  const handlePageScroll = useCallback(
    (event: UIEvent) => {
      if (!isRestoringRef.current) {
        saveScroll(locationKey, event.currentTarget.scrollTop);
      }
    },
    [locationKey],
  );
  // The phone top bar (web build below `md`): sidebar, back-to-parent crumb, title.
  const pageTitles = useMemo(() => resolvePageTitles(titleItems, desktopTarget), [desktopTarget, titleItems]);
  // D11/I4: one header action, from the deepest route that declares one, unless a deeper
  // titled page (`/projects/new` under `/projects`) sits below it: a parent's action is not the child's.
  const actionMatch = selectPageAction(actionItems, pageTitles.path);
  /* A15b2 review: drawn ahead of the route, the shell lays out the destination as the project route does (no page header,
   * no page scroller, `projectRouteHandle`), so the frame is drawn in its final box at the top of the section rather
   * than in the page being left's layout, where it would move on the commit or sit above a scrolled-away offset. */
  const enablePageHeader =
    !workspaceFrame.pending && !enablePageHeaderMatches.some((match) => match.handle.enablePageHeader === false);
  const hasPageHeaderChrome =
    hasBreadcrumbItems || (actionMatch !== undefined && actionMatch.handle.actionsScope !== 'phone');
  const isMobile = useIsMobile();
  /* D0 (R12): the shell is on screen and can show UI, so the boot watchdogs stand down. Once per page load. */
  useEffect(() => {
    reportBootStage('shell-mounted');
  }, []);
  const { reserveHeader, isPhoneOnly, insetClass, sectionClass, phoneTopBar } = resolveHeaderLayout({
    enablePageHeader,
    isDesktopTarget: desktopTarget,
    isMobile,
    hasPageHeaderChrome,
    hasTitle: pageTitles.title !== undefined,
    hasAction: actionMatch !== undefined,
  });
  /* Rule 7: the web build's phone bar carries the route's action as the bottom capsule. */
  const phoneAction = phoneTopBar.hasAction && actionMatch ? actionMatch.handle.actions?.(actionMatch) : undefined;

  // Resolve `enablePageWrapper` per match: a match disables the wrapper when its
  // value is `false`, or when its function form returns `false` for the current
  // viewer (see `Handle.enablePageWrapper`). The wrapper stays on unless some
  // match opts out.
  // Wrapperless routes draw no shell chrome, so the whole top row is the window's to drag.
  const desktopDragBand = desktopTarget ? <DesktopDragBand extent='window' /> : null;

  const chromeContext = { authState: resolvedAuth, flags };
  const enablePageWrapper = !pageWrapperMatches.some((match) => {
    const value = match.handle.enablePageWrapper;
    const resolved = typeof value === 'function' ? value(chromeContext) : value;
    return resolved === false;
  });

  const Providers = useMemo<Array<React.JSXElementConstructor<React.PropsWithChildren>>>(() => {
    const providerComponents = providers
      .map((match) => match.handle.providers?.(match))
      .filter(
        (component): component is React.JSXElementConstructor<React.PropsWithChildren> => component !== undefined,
      );

    return providerComponents;
  }, [providers]);

  if (!enablePageWrapper) {
    // `html, body { overflow: hidden }` (global.css) means the document never
    // scrolls — the app shell's inner `<section>` is normally the scroll
    // container. Without the wrapper we supply the same scroller, unless the
    // route declares `scroll: 'contained'` and keeps the bare outlet (D4.1).
    return (
      <Compose components={Providers}>
        {desktopDragBand}
        {isContained ? (
          <Outlet />
        ) : (
          <div ref={pageScrollRef} className={documentScrollClass} onScroll={handlePageScroll}>
            <Outlet />
          </div>
        )}
      </Compose>
    );
  }

  /*
   * W5/Finding 5b: the shell is above the composed route providers, not below
   * them. A route that contributes a provider changes the length of this list,
   * and anything nested inside it changes tree depth — which React implements
   * by unmounting and re-creating the subtree. Only the route's own content
   * needs those providers, so only the route's own content sits inside them.
   *
   * The command palette is the one piece of shell chrome fed by the routes: its
   * registry therefore sits above both, the sidebar keeps the trigger, and the
   * routes register from inside their own providers.
   */
  return (
    <CommandPaletteProvider>
      <SidebarProvider className='h-dvh min-h-0 overflow-hidden'>
        <ApplicationShell
          isDesktopTarget={desktopTarget}
          dragBandExtent={enablePageHeader ? 'window' : 'titlebar-controls'}
        >
          <SidebarInset className={cn('size-full min-w-0', insetClass)}>
            {reserveHeader ? (
              <PageShellHeader
                isDesktopTarget={desktopTarget}
                hasPageHeaderChrome={hasPageHeaderChrome}
                isPhoneOnly={isPhoneOnly}
                breadcrumbItems={breadcrumbItems}
                titles={pageTitles}
                actionMatch={actionMatch}
              />
            ) : null}
            <section
              ref={pageScrollRef}
              className={cn(
                'h-full',
                isDocumentScroll && 'overflow-x-auto overflow-y-auto',
                sectionClass,
                phoneAction !== undefined && pageActionClearance,
              )}
              onScroll={isDocumentScroll ? handlePageScroll : undefined}
            >
              <PhoneTopBarContext.Provider value={phoneTopBar}>
                {/* Outside the route's providers, so a route waiting on the file-manager worker still opens
                    it: its project sections read the focused session (A11). */}
                <SettingsDialog />
                {desktopTarget ? <AgentTerminalDialog /> : null}
                {/* A15b2: the shell draws the workspace frame, above the route's providers, so a click on a project
                    draws it before the route's commit and the commit only fills it (`useWorkspaceFrameState`). */}
                <WorkspaceFrame
                  isDrawn={workspaceFrame.drawn}
                  isPending={workspaceFrame.pending}
                  pathname={workspaceFrame.pathname}
                >
                  <Compose components={Providers}>
                    <RouteCommandPaletteItems />
                    <HomeFileManagerNotice />
                    <SectionContent error={error} />
                  </Compose>
                </WorkspaceFrame>
              </PhoneTopBarContext.Provider>
            </section>
            {phoneAction === undefined ? null : <PageActionBar>{phoneAction}</PageActionBar>}
          </SidebarInset>
        </ApplicationShell>
      </SidebarProvider>
    </CommandPaletteProvider>
  );
}
