import type { ComponentProps, FunctionComponent, MouseEvent as ReactMouseEvent } from 'react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type {
  DockviewApi,
  DockviewReadyEvent,
  IDockviewHeaderActionsProps,
  IDockviewPanel,
  LiveRegionEvent,
} from 'dockview-react';
import { DockviewReact } from 'dockview-react';
import { tauDockviewAnnouncement } from '#components/panes/dockview-announcements.js';
import { DockviewStyles } from '#components/panes/dockview-styles.js';
import { DockviewTabOverflowPicker } from '#components/panes/dockview-tab-overflow-picker.js';
import type { DockviewTabIconRenderer, DockviewTabProps } from '#components/panes/dockview-tab.js';
import { OmniScroller } from '@taucad/ui-kit/components/omni-scroller';
import { cn } from '@taucad/ui/utils/cn';
import { useIsMobile } from '@taucad/ui/hooks/use-mobile';
import { isDesktopTarget } from '#lib/build-target.js';
import { useResizeHandles } from '@taucad/workbench-panes/paneview/use-resize-handles';
import { dockviewResizeHandle } from '@taucad/workbench-panes/paneview/resize-handle';
import { dockviewStyleOverrides, tauDockviewTheme } from '@taucad/workbench-panes/paneview/dockview-theme';

type DockviewProperties = Omit<ComponentProps<typeof DockviewReact>, 'scrollbars' | 'theme' | 'getAnnouncement'> & {
  readonly getTabIcon?: DockviewTabIconRenderer;
  readonly tabLeadingIcon?: DockviewTabProps['leadingIcon'];
  /**
   * Keep the tab strip under `md`. A phone dock shows no tabs, splits or strip actions (Mobile UI Policy, Rule 6a): its
   * pane's title pill lists what the tabs held. Only the reviewed shared preview drawer opts out, where the strip is still
   * the sheet's grab strip (`pane-header.policy.node.test.ts`). It keeps every group too: the phone projection
   * (`projectDockForPhone`) is skipped with the strip.
   */
  readonly isTabStripKeptOnPhones?: boolean;
  /**
   * Which panels a phone may show (Mobile UI Policy, Rule 14): when the active panel is not one (a launcher), the most
   * recently active one that is shows instead. Every panel by default.
   */
  readonly isShownOnPhones?: (panel: IDockviewPanel) => boolean;
};

/**
 * No dock draws its tab strip under `md`: Dockview observes the hidden header's zero height and gives that space back to
 * the panel, so a phone keeps the mounted dock and its state without desktop tabs, splits or strip actions.
 */
export const phoneHiddenTabStripClass = 'max-md:[&_.dv-tabs-and-actions-container]:!hidden';

const isAnyPanel = (): boolean => true;

/**
 * Project a dock for a phone (Mobile UI Policy, Rule 14): it shows one group, so one panel, and keeps its desktop
 * layout. The panel shown is the active one when a phone may show it, else the most recently active one that it may,
 * else the first one; it is made active, so the stage and the lists that mark the shown item agree. With more than one
 * group, its group is maximized: the other groups hide without leaving the layout, and Dockview serializes the grid
 * unmaximized. With no panel a phone may show, the active group is maximized, so its empty state fills the dock.
 *
 * @param api - The dock.
 * @param isShown - Which panels a phone may show.
 * @param recent - Panel ids, most recently active first.
 * @returns The panel shown, when there is one.
 */
export function projectDockForPhone(
  api: DockviewApi,
  isShown: (panel: IDockviewPanel) => boolean = isAnyPanel,
  recent: readonly string[] = [],
): IDockviewPanel | undefined {
  const active = api.activePanel;
  const shown =
    active !== undefined && isShown(active)
      ? active
      : (recent.map((id) => api.getPanel(id)).find((panel) => panel !== undefined && isShown(panel)) ??
        api.panels.find((panel) => isShown(panel)));
  if (shown !== undefined && shown.id !== active?.id) {
    shown.api.setActive();
  }
  const group = shown?.group ?? api.activeGroup;
  if (api.groups.length > 1 && group !== undefined && !group.api.isMaximized()) {
    group.api.maximize();
  }
  return shown;
}

/** Leave the phone projection (a wider window): the layout shows every group again. */
export function exitDockPhoneProjection(api: DockviewApi): void {
  if (api.hasMaximizedGroup()) {
    api.exitMaximizedGroup();
  }
}

const desktopDockviewStyleOverrides = isDesktopTarget()
  ? cn(
      '[&_.dv-tabs-and-actions-container]:[app-region:no-drag]',
      '[&_:is(.dv-tabs-container,.dv-void-container)]:[app-region:drag]',
      '[&_:is(.dv-tab,.dv-left-actions-container,.dv-right-actions-container,.dv-pre-actions-container)]:[app-region:no-drag]',
    )
  : undefined;

/**
 * Scroll one tab strip so its active tab sits fully beyond the edge fades,
 * then notify Dockview's custom scrollbar so its cached offset follows.
 */
function revealActiveTab(tabsContainer: HTMLElement): void {
  const activeTab = tabsContainer.querySelector<HTMLElement>('.dv-tab.dv-active-tab');
  if (!activeTab) {
    return;
  }

  const tabLeft = activeTab.offsetLeft;
  const tabRight = tabLeft + activeTab.offsetWidth;
  const { scrollLeft } = tabsContainer;
  const fadeSize = Number.parseFloat(getComputedStyle(tabsContainer).getPropertyValue('--scroll-fade-size')) || 0;
  const visibleLeft = scrollLeft + fadeSize;
  const visibleRight = scrollLeft + tabsContainer.clientWidth - fadeSize;

  if (tabLeft < visibleLeft) {
    tabsContainer.scrollLeft = Math.max(0, tabLeft - fadeSize);
    tabsContainer.dispatchEvent(new Event('scroll'));
  } else if (tabRight > visibleRight) {
    tabsContainer.scrollLeft = Math.max(
      0,
      Math.min(tabLeft - fadeSize, tabRight - tabsContainer.clientWidth + fadeSize),
    );
    tabsContainer.dispatchEvent(new Event('scroll'));
  }
}

/** Reveal the active group's tab after its DOM mutation has completed. */
export function scrollActiveTabIntoView(api: DockviewApi): void {
  const tabs = api.activeGroup?.element.querySelector<HTMLElement>('.dv-tabs-container');
  if (tabs) {
    revealActiveTab(tabs);
  }
}

/** One prepaint owner for each strip, including inactive groups during resize. */
function useRevealActiveTab(group: IDockviewHeaderActionsProps['group']): void {
  useLayoutEffect(() => {
    const tabs = group.element.querySelector<HTMLElement>('.dv-tabs-container');
    if (!tabs) {
      return;
    }

    const reveal = (): void => {
      revealActiveTab(tabs);
    };
    const sizeObserver = new ResizeObserver(reveal);
    sizeObserver.observe(tabs);
    // Dockview activates and inserts tabs imperatively. A mutation delivery
    // sees the completed operation without postponing scroll until another paint.
    const tabsObserver = new MutationObserver(reveal);
    tabsObserver.observe(tabs, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    reveal();

    return () => {
      sizeObserver.disconnect();
      tabsObserver.disconnect();
    };
  }, [group]);
}

/**
 * Themed Dockview wrapper.
 *
 * Renders `DockviewReact` with the `tauDockviewTheme` applied automatically.
 * CSS variables, tab states, actions, shell overlays and containment overrides
 * live in `dockviewStyleOverrides`. Native resize feedback is shared with the
 * other pane engines in `pane-resize.css`.
 *
 * Dockview v4.13+ defaults to `'onlyWhenVisible'` rendering, which appends
 * panel content directly into `.dv-content-container` (a child of
 * `.dv-groupview`).  This keeps the content inside the groupview DOM tree,
 * allowing plain CSS `.dv-groupview:hover` to fire for both the tab bar and
 * the content area of every split pane.
 *
 * Keeps sizing and active-tab reveal in the same prepaint delivery as the
 * parent resize or tab mutation, without a chain of later-frame corrections.
 */
export function Dockview({
  className,
  getTabIcon,
  onReady,
  rightHeaderActionsComponent,
  tabLeadingIcon,
  isTabStripKeptOnPhones = false,
  isShownOnPhones = isAnyPanel,
  ...properties
}: DockviewProperties): React.JSX.Element {
  const resizeRootRef = useRef<HTMLDivElement>(null);
  const apiRef = useRef<DockviewApi | undefined>(undefined);
  const [readyApi, setReadyApi] = useState<DockviewApi>();
  const isPhoneProjection = useIsMobile() && !isTabStripKeptOnPhones;
  const isShownOnPhonesRef = useRef(isShownOnPhones);
  useEffect(() => {
    isShownOnPhonesRef.current = isShownOnPhones;
  }, [isShownOnPhones]);
  useResizeHandles(resizeRootRef, (sash) => dockviewResizeHandle(apiRef.current, sash));
  const RightHeaderActions = useMemo<FunctionComponent<IDockviewHeaderActionsProps>>(() => {
    const CallerActions = rightHeaderActionsComponent;
    const ComposedRightHeaderActions = function DockviewRightHeaderActions(
      actionProperties: IDockviewHeaderActionsProps,
    ): React.JSX.Element {
      useRevealActiveTab(actionProperties.group);
      return (
        <div className='flex h-full items-center gap-1'>
          <DockviewTabOverflowPicker {...actionProperties} getIcon={getTabIcon} leadingIcon={tabLeadingIcon} />
          {CallerActions ? <CallerActions {...actionProperties} /> : null}
        </div>
      );
    };
    return ComposedRightHeaderActions;
  }, [getTabIcon, rightHeaderActionsComponent, tabLeadingIcon]);

  const handleReady = useCallback(
    (event: DockviewReadyEvent) => {
      apiRef.current = event.api;
      setReadyApi(event.api);
      onReady(event);
    },
    [onReady],
  );

  /* Rule 14: under `md` every dock shows one group. Recent panels are kept from the dock's first commit, so a launcher
   * activated later still falls back to the view shown before it. */
  const recentRef = useRef<string[]>([]);
  useEffect(() => {
    if (!readyApi) {
      return undefined;
    }
    const remember = (panel: IDockviewPanel | undefined): void => {
      if (panel !== undefined) {
        recentRef.current = [panel.id, ...recentRef.current.filter((id) => id !== panel.id)];
      }
    };
    remember(readyApi.activePanel);
    const activeChange = readyApi.onDidActivePanelChange((event) => {
      remember(event.panel);
    });
    const removal = readyApi.onDidRemovePanel((panel) => {
      recentRef.current = recentRef.current.filter((id) => id !== panel.id);
    });
    return () => {
      activeChange.dispose();
      removal.dispose();
    };
  }, [readyApi]);

  useEffect(() => {
    if (!readyApi || !isPhoneProjection) {
      return undefined;
    }
    const project = (): void => {
      projectDockForPhone(readyApi, isShownOnPhonesRef.current, recentRef.current);
    };
    project();
    /* Dockview buffers its layout change to the end of the operation that changed the dock (a record apply, a drop, a
     * close, an activation), so the projection never runs inside one. A projection that changes nothing is quiet. */
    const layoutChange = readyApi.onDidLayoutChange(project);
    return () => {
      layoutChange.dispose();
      exitDockPhoneProjection(readyApi);
    };
  }, [isPhoneProjection, readyApi]);

  /* Never a raw id, and nothing for the app's own arrangement (`changeQuietly`): see `dockview-announcements.ts`. */
  const getAnnouncement = useCallback((event: LiveRegionEvent) => tauDockviewAnnouncement(apiRef.current, event), []);

  const handleTabClick = useCallback((event: ReactMouseEvent<HTMLDivElement>): void => {
    const api = apiRef.current;
    if (!api || !(event.target instanceof Element)) {
      return;
    }
    if (event.target.closest('.dv-tab')) {
      // Native tab handlers have completed by the bubble phase. Re-clicking
      // the active tab may scroll it without changing its active class.
      scrollActiveTabIntoView(api);
    }
  }, []);

  useLayoutEffect(() => {
    const root = resizeRootRef.current;
    if (!root) {
      return;
    }
    /* A hidden shell (`display: none` on it or an ancestor) has an empty box: keep its last layout. */
    const layout = (width: number, height: number): void => {
      const api = apiRef.current;
      if (api && width > 0 && height > 0 && (api.width !== width || api.height !== height)) {
        api.layout(width, height);
      }
    };
    // Observe the externally sized shell, not a child whose layout we change.
    // Dockview's automatic observer delays through RAF, exposing stale group
    // widths for a paint whenever an outer pane opens or its sash moves.
    // A delivery takes the size from its entry: reading layout there would
    // force a pass over whatever another observer wrote in the same delivery.
    const observer = new ResizeObserver((entries) => {
      const entry = entries.at(-1);
      if (entry) {
        layout(entry.contentRect.width, entry.contentRect.height);
      }
    });
    observer.observe(root);
    layout(root.clientWidth, root.clientHeight);
    return () => {
      observer.disconnect();
      // Dockview retains its API across StrictMode/Activity effect replay without another onReady call.
    };
  }, []);

  return (
    <OmniScroller
      ref={resizeRootRef}
      data-resize-owner
      className={cn(
        'pane-resize size-full',
        dockviewStyleOverrides,
        desktopDockviewStyleOverrides,
        !isTabStripKeptOnPhones && phoneHiddenTabStripClass,
      )}
      viewportSelector='.dv-tabs-container'
      onClick={handleTabClick}
    >
      <DockviewStyles />
      <DockviewReact
        {...properties}
        className={className}
        disableFloatingGroups
        disableAutoResizing
        disableTabsOverflowList
        getAnnouncement={getAnnouncement}
        rightHeaderActionsComponent={RightHeaderActions}
        scrollbars='custom'
        theme={tauDockviewTheme}
        onReady={handleReady}
      />
    </OmniScroller>
  );
}
