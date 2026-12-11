import type { ComponentProps, FunctionComponent, MouseEvent as ReactMouseEvent } from 'react';
import { useCallback, useLayoutEffect, useMemo, useRef } from 'react';
import type { DockviewApi, DockviewReadyEvent, IDockviewHeaderActionsProps, LiveRegionEvent } from 'dockview-react';
import { DockviewReact } from 'dockview-react';
import { tauDockviewAnnouncement } from '#components/panes/dockview-announcements.js';
import { DockviewStyles } from '#components/panes/dockview-styles.js';
import { DockviewTabOverflowPicker } from '#components/panes/dockview-tab-overflow-picker.js';
import type { DockviewTabIconRenderer, DockviewTabProps } from '#components/panes/dockview-tab.js';
import { OmniScroller } from '@taucad/ui-kit/components/omni-scroller';
import { cn } from '@taucad/ui/utils/cn';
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
   * the sheet's grab strip (`pane-header.policy.node.test.ts`).
   */
  readonly isTabStripKeptOnPhones?: boolean;
};

/**
 * No dock draws its tab strip under `md`: Dockview observes the hidden header's zero height and gives that space back to
 * the panel, so a phone keeps the mounted dock and its state without desktop tabs, splits or strip actions.
 */
export const phoneHiddenTabStripClass = 'max-md:[&_.dv-tabs-and-actions-container]:!hidden';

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
  ...properties
}: DockviewProperties): React.JSX.Element {
  const resizeRootRef = useRef<HTMLDivElement>(null);
  const apiRef = useRef<DockviewApi | undefined>(undefined);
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
      onReady(event);
    },
    [onReady],
  );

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
