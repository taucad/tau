import { render, screen } from '@testing-library/react';
import type { FunctionComponent } from 'react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DockviewApi, DockviewReadyEvent, IDockviewHeaderActionsProps } from 'dockview-react';
import { dockviewStyleOverrides } from '@taucad/workbench-panes/paneview/dockview-theme';
import { Dockview, scrollActiveTabIntoView } from '#components/panes/dockview.js';

/** The size the mocked Dockview was last laid out at, and its `layout` calls. */
const dockviewSize = vi.hoisted(() => ({ width: 0, height: 0, layouts: [] as Array<[number, number]> }));

vi.mock('dockview-react', async () => {
  const { createElement, useState } = await import('react');
  const dockviewReact = ({
    className,
    disableTabsOverflowList,
    disableFloatingGroups,
    onReady,
    rightHeaderActionsComponent: RightHeaderActions,
    scrollbars,
  }: {
    className?: string;
    disableTabsOverflowList?: boolean;
    disableFloatingGroups?: boolean;
    onReady?: (event: DockviewReadyEvent) => void;
    rightHeaderActionsComponent?: FunctionComponent<IDockviewHeaderActionsProps>;
    scrollbars?: string;
  }) => {
    // Native Dockview attaches its group before mounting React header portals.
    const [groupElement, setGroupElement] = useState<HTMLElement>();
    const group = { element: groupElement };
    return createElement(
      'div',
      {
        className,
        'data-disable-tabs-overflow-list': String(disableTabsOverflowList),
        'data-disable-floating-groups': String(disableFloatingGroups),
        'data-scrollbars': scrollbars,
        'data-testid': 'dockview-react',
        ref: (element) => {
          if (!element || groupElement === element) {
            return;
          }

          setGroupElement(element);
          onReady?.({
            api: {
              activeGroup: { element },
              element,
              onDidActivePanelChange: () => ({ dispose: () => undefined }),
              onDidRemovePanel: () => ({ dispose: () => undefined }),
              onDidLayoutChange: () => ({ dispose: () => undefined }),
              get width() {
                return dockviewSize.width;
              },
              get height() {
                return dockviewSize.height;
              },
              layout(width: number, height: number) {
                dockviewSize.width = width;
                dockviewSize.height = height;
                dockviewSize.layouts.push([width, height]);
              },
            } as unknown as DockviewApi,
          } as DockviewReadyEvent);
        },
      },
      createElement(
        'div',
        { className: 'dv-tabs-container', 'data-testid': 'dockview-tabs' },
        createElement('button', { className: 'dv-tab dv-active-tab', type: 'button' }, 'Tab'),
      ),
      RightHeaderActions && groupElement
        ? createElement(RightHeaderActions, { group } as IDockviewHeaderActionsProps)
        : null,
    );
  };

  return {
    // eslint-disable-next-line @typescript-eslint/naming-convention -- Mock key mirrors the upstream export.
    DockviewReact: dockviewReact,
  };
});

vi.mock('#components/panes/dockview-tab-overflow-picker.js', async () => {
  const { createElement } = await import('react');
  return {
    // eslint-disable-next-line @typescript-eslint/naming-convention -- Mock key mirrors the component export.
    DockviewTabOverflowPicker: ({
      getIcon,
      leadingIcon,
    }: {
      readonly getIcon?: unknown;
      readonly leadingIcon?: string;
    }) =>
      createElement(
        'button',
        {
          type: 'button',
          'data-has-icon-resolver': String(Boolean(getIcon)),
          'data-leading-icon': leadingIcon,
        },
        'Open tabs picker',
      ),
  };
});

// ── Test helpers ─────────────────────────────────────────────────────────────

/** Tracks root elements appended to `document.body` for cleanup. */
const roots: HTMLElement[] = [];

afterEach(() => {
  for (const root of roots) {
    root.remove();
  }

  roots.length = 0;
});

type TabLayout = {
  offsetLeft: number;
  width: number;
  isActive?: boolean;
};

type ContainerLayout = {
  scrollLeft: number;
  clientWidth: number;
};

/**
 * Builds a mock `DockviewApi` with a group element containing a
 * `.dv-tabs-container` and `.dv-tab` children with configurable layout.
 */
function buildApi(options: {
  tabs?: TabLayout[];
  container?: ContainerLayout;
  omitGroup?: boolean;
  omitTabsContainer?: boolean;
}): { api: DockviewApi; tabsContainer: HTMLElement | undefined } {
  const {
    tabs = [],
    container = { scrollLeft: 0, clientWidth: 300 },
    omitGroup = false,
    omitTabsContainer = false,
  } = options;

  if (omitGroup) {
    const api = { activeGroup: undefined } as unknown as DockviewApi;
    return { api, tabsContainer: undefined };
  }

  const groupElement = document.createElement('div');
  document.body.append(groupElement);
  roots.push(groupElement);

  let tabsContainer: HTMLElement | undefined;

  if (!omitTabsContainer) {
    tabsContainer = document.createElement('div');
    tabsContainer.classList.add('dv-tabs-container');

    Object.defineProperty(tabsContainer, 'scrollLeft', {
      value: container.scrollLeft,
      writable: true,
    });
    Object.defineProperty(tabsContainer, 'clientWidth', {
      value: container.clientWidth,
    });

    for (const tab of tabs) {
      const tabElement = document.createElement('div');
      tabElement.classList.add('dv-tab');
      if (tab.isActive) {
        tabElement.classList.add('dv-active-tab');
      }

      Object.defineProperty(tabElement, 'offsetLeft', { value: tab.offsetLeft });
      Object.defineProperty(tabElement, 'offsetWidth', { value: tab.width });

      tabsContainer.append(tabElement);
    }

    groupElement.append(tabsContainer);
  }

  const api = {
    activeGroup: { element: groupElement },
  } as unknown as DockviewApi;

  return { api, tabsContainer };
}

/** Flushes the `requestAnimationFrame` callback queued by `scrollActiveTabIntoView`. */
function flushRaf(): void {
  vi.advanceTimersByTime(16);
}

// ── scrollActiveTabIntoView ──────────────────────────────────────────────────

describe('scrollActiveTabIntoView', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // ── Bail-out conditions ──

  describe('bail-out conditions', () => {
    it('should not throw when no active group exists', () => {
      const { api } = buildApi({ omitGroup: true });

      scrollActiveTabIntoView(api);
      flushRaf();
    });

    it('should not throw when tabs container is missing', () => {
      const { api } = buildApi({ omitTabsContainer: true });

      scrollActiveTabIntoView(api);
      flushRaf();
    });

    it('should not throw when no active tab exists', () => {
      const { api } = buildApi({
        tabs: [{ offsetLeft: 0, width: 100, isActive: false }],
      });

      scrollActiveTabIntoView(api);
      flushRaf();
    });
  });

  // ── No-op when fully visible ──

  describe('no-op when fully visible', () => {
    it('should not scroll when the active tab is fully visible', () => {
      const { api, tabsContainer } = buildApi({
        tabs: [
          { offsetLeft: 0, width: 100, isActive: false },
          { offsetLeft: 100, width: 100, isActive: true },
        ],
        container: { scrollLeft: 0, clientWidth: 300 },
      });

      scrollActiveTabIntoView(api);
      flushRaf();

      expect(tabsContainer!.scrollLeft).toBe(0);
    });

    it('should not scroll when the active tab is at the right edge but still fully visible', () => {
      const { api, tabsContainer } = buildApi({
        tabs: [
          { offsetLeft: 0, width: 100, isActive: false },
          { offsetLeft: 100, width: 100, isActive: false },
          { offsetLeft: 200, width: 100, isActive: true },
        ],
        container: { scrollLeft: 0, clientWidth: 300 },
      });

      scrollActiveTabIntoView(api);
      flushRaf();

      expect(tabsContainer!.scrollLeft).toBe(0);
    });
  });

  // ── Scroll right ──

  describe('scroll right', () => {
    it('should scroll right when the active tab is clipped on the right', () => {
      const { api, tabsContainer } = buildApi({
        tabs: [
          { offsetLeft: 0, width: 100, isActive: false },
          { offsetLeft: 100, width: 100, isActive: false },
          { offsetLeft: 200, width: 100, isActive: false },
          { offsetLeft: 300, width: 120, isActive: true },
        ],
        container: { scrollLeft: 0, clientWidth: 300 },
      });

      scrollActiveTabIntoView(api);
      flushRaf();

      // Tab right edge (300 + 120 = 420) - clientWidth (300) = 120
      expect(tabsContainer!.scrollLeft).toBe(120);
    });

    it('should scroll to show the rightmost edge of the tab at the container edge', () => {
      const { api, tabsContainer } = buildApi({
        tabs: [
          { offsetLeft: 0, width: 200, isActive: false },
          { offsetLeft: 200, width: 200, isActive: true },
        ],
        container: { scrollLeft: 0, clientWidth: 300 },
      });

      scrollActiveTabIntoView(api);
      flushRaf();

      // Tab right edge (200 + 200 = 400) - clientWidth (300) = 100
      expect(tabsContainer!.scrollLeft).toBe(100);
    });
  });

  // ── Scroll left ──

  describe('scroll left', () => {
    it('should scroll left when the active tab is clipped on the left', () => {
      const { api, tabsContainer } = buildApi({
        tabs: [
          { offsetLeft: 0, width: 100, isActive: true },
          { offsetLeft: 100, width: 100, isActive: false },
          { offsetLeft: 200, width: 100, isActive: false },
        ],
        container: { scrollLeft: 50, clientWidth: 300 },
      });

      scrollActiveTabIntoView(api);
      flushRaf();

      expect(tabsContainer!.scrollLeft).toBe(0);
    });

    it('should scroll left to the tab position when scrolled past the tab', () => {
      const { api, tabsContainer } = buildApi({
        tabs: [
          { offsetLeft: 0, width: 100, isActive: false },
          { offsetLeft: 100, width: 100, isActive: true },
          { offsetLeft: 200, width: 100, isActive: false },
        ],
        container: { scrollLeft: 200, clientWidth: 300 },
      });

      scrollActiveTabIntoView(api);
      flushRaf();

      expect(tabsContainer!.scrollLeft).toBe(100);
    });

    it('should move the active tab beyond the scroll fade', () => {
      const { api, tabsContainer } = buildApi({
        tabs: [{ offsetLeft: 2, width: 112, isActive: true }],
        container: { scrollLeft: 50, clientWidth: 300 },
      });
      tabsContainer!.style.setProperty('--scroll-fade-size', '42px');

      scrollActiveTabIntoView(api);
      flushRaf();

      expect(tabsContainer!.scrollLeft).toBe(0);
    });
  });

  // ── Full-tab visibility ──

  describe('full-tab visibility', () => {
    it('should prefer the left edge when the tab is wider than the container and clipped right', () => {
      const { api, tabsContainer } = buildApi({
        tabs: [
          { offsetLeft: 0, width: 100, isActive: false },
          { offsetLeft: 100, width: 400, isActive: true },
        ],
        container: { scrollLeft: 0, clientWidth: 300 },
      });

      scrollActiveTabIntoView(api);
      flushRaf();

      // Tab at [100, 500] doesn't fit in 300px container.
      // Left edge alignment: scrollLeft = 100
      expect(tabsContainer!.scrollLeft).toBe(100);
    });

    it('should prefer the left edge when a very wide tab is clipped right', () => {
      const { api, tabsContainer } = buildApi({
        tabs: [{ offsetLeft: 50, width: 1000, isActive: true }],
        container: { scrollLeft: 0, clientWidth: 200 },
      });

      scrollActiveTabIntoView(api);
      flushRaf();

      // Tab at [50, 1050] much wider than 200px container.
      // Left edge alignment: scrollLeft = 50
      expect(tabsContainer!.scrollLeft).toBe(50);
    });

    it('should show the entire tab when it fits and is clipped right', () => {
      const { api, tabsContainer } = buildApi({
        tabs: [
          { offsetLeft: 0, width: 250, isActive: false },
          { offsetLeft: 250, width: 100, isActive: true },
        ],
        container: { scrollLeft: 0, clientWidth: 300 },
      });

      scrollActiveTabIntoView(api);
      flushRaf();

      // Tab at [250, 350] fits in 300px container.
      // Right edge alignment: scrollLeft = 350 - 300 = 50
      expect(tabsContainer!.scrollLeft).toBe(50);
    });

    it('should prefer the left edge when the tab is wider than the container and clipped left', () => {
      const { api, tabsContainer } = buildApi({
        tabs: [{ offsetLeft: 0, width: 500, isActive: true }],
        container: { scrollLeft: 100, clientWidth: 300 },
      });

      scrollActiveTabIntoView(api);
      flushRaf();

      // Tab at [0, 500] wider than 300px container, left edge clipped.
      // Left edge alignment: scrollLeft = 0
      expect(tabsContainer!.scrollLeft).toBe(0);
    });
  });

  // ── requestAnimationFrame deferral ──

  describe('prepaint scroll correction', () => {
    it('should correct scroll without a later animation frame', () => {
      const { api, tabsContainer } = buildApi({
        tabs: [{ offsetLeft: 300, width: 120, isActive: true }],
        container: { scrollLeft: 0, clientWidth: 300 },
      });

      scrollActiveTabIntoView(api);

      expect(tabsContainer!.scrollLeft).toBe(120);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('should survive a custom-scrollbar update in the same frame', () => {
      const { api, tabsContainer } = buildApi({
        tabs: [{ offsetLeft: 2, width: 112, isActive: true }],
        container: { scrollLeft: 50, clientWidth: 300 },
      });
      tabsContainer!.style.setProperty('--scroll-fade-size', '42px');
      let cachedScrollLeft = 4;
      tabsContainer!.addEventListener('scroll', () => {
        cachedScrollLeft = tabsContainer!.scrollLeft;
      });

      scrollActiveTabIntoView(api);
      requestAnimationFrame(() => {
        tabsContainer!.scrollLeft = cachedScrollLeft;
        requestAnimationFrame(() => {
          tabsContainer!.scrollLeft = cachedScrollLeft;
        });
      });
      flushRaf();
      flushRaf();

      expect(tabsContainer!.scrollLeft).toBe(0);
    });
  });
});

describe('dockviewStyleOverrides', () => {
  it('keeps the header surface transparent', () => {
    expect(dockviewStyleOverrides).toContain('[--dv-tabs-and-actions-container-background-color:transparent]');
  });

  it('fully fades overflowing tabs beneath the header actions', () => {
    expect(dockviewStyleOverrides).toContain('[&_.dv-tabs-container]:[--scroll-fade-size:42px]');
    expect(dockviewStyleOverrides).toContain('[&_.dv-tabs-container]:[--scroll-fade-end:transparent]');
  });

  it('applies the shared horizontal scroll fade instead of restating its mask or animation', () => {
    const tabStrip = dockviewStyleOverrides.split(' ').filter((name) => name.startsWith('[&_.dv-tabs-container]:'));

    expect(tabStrip).toContain('[&_.dv-tabs-container]:scroll-shadows-x');
    expect(tabStrip.filter((name) => /:\[(?:mask|animation)/.test(name))).toEqual([]);
    expect(tabStrip.some((name) => name.startsWith('[&_.dv-tabs-container]:[--scroll-fade-keep:'))).toBe(true);
  });

  it('keeps the overlay scrollbar at half the standard scrollbar thickness', () => {
    expect(dockviewStyleOverrides).toContain('[&_.dv-scrollbar-horizontal]:!h-[calc(var(--scrollbar-thickness)/2)]');
  });

  it('uses the compact 36px tab strip geometry', () => {
    expect(dockviewStyleOverrides).toContain('[--dv-tabs-and-actions-container-height:2.25rem]');
    // Under a coarse pointer from md the strip is the shell's 40 px top row.
    expect(dockviewStyleOverrides).toContain('md:pointer-coarse:[--dv-tabs-and-actions-container-height:2.5rem]');
    expect(dockviewStyleOverrides).toContain('[--dv-tabs-and-actions-container-font-size:13px]');
    expect(dockviewStyleOverrides).toContain('[--dv-tab-font-size:13px]');
    expect(dockviewStyleOverrides).toContain('[--dv-tab-margin:0.25rem_0.125rem]');
    expect(dockviewStyleOverrides).toContain('[&_.dv-tabs-container:not(.dv-tabs-container-vertical)]:px-[0.125rem]');
    expect(dockviewStyleOverrides).not.toContain('[&_.dv-left-actions-container]:pl-1');

    for (const container of ['left', 'right', 'pre']) {
      expect(dockviewStyleOverrides).toContain(`[&_.dv-${container}-actions-container_button]:!h-7`);
      expect(dockviewStyleOverrides).toContain(
        `[&_.dv-${container}-actions-container_button:has(>svg:only-child)]:!w-7`,
      );
    }

    expect(dockviewStyleOverrides).toContain('[&_.dv-groupview:focus-within_.dv-pane-action]:opacity-100');
    expect(dockviewStyleOverrides).toContain('[&_.dv-pane-action[aria-expanded=true]]:opacity-100');
    expect(dockviewStyleOverrides).toContain(
      '[&_:is(.dv-left-actions-container,.dv-right-actions-container,.dv-pre-actions-container)_button:not([aria-expanded=true],[data-context-menu-open])]:!bg-transparent',
    );
    expect(dockviewStyleOverrides).toContain(
      '[@media(hover:hover)]:[&_:is(.dv-left-actions-container,.dv-right-actions-container,.dv-pre-actions-container)_button:hover]:!bg-accent',
    );
  });

  it('never makes a tap reveal header actions, so the first tap on a touch screen reaches its button', () => {
    // WebKit spends a tap whose :hover reveals content on the hover alone: the sidebar toggle needed two taps.
    expect(dockviewStyleOverrides).toContain(
      '[@media(hover:hover)]:[&_.dv-groupview:hover_.dv-pane-action]:opacity-100',
    );
    expect(dockviewStyleOverrides).toContain('[@media(hover:none)]:[&_.dv-pane-action]:opacity-100');
    expect(dockviewStyleOverrides.split(/\s+/u)).not.toContain('[&_.dv-groupview:hover_.dv-pane-action]:opacity-100');
    expect(dockviewStyleOverrides.split(/\s+/u)).not.toContain(
      '[&_:is(.dv-left-actions-container,.dv-right-actions-container,.dv-pre-actions-container)_button:hover]:!bg-accent',
    );
  });

  it('shrinks horizontal tabs equally from 160px to 112px before scrolling', () => {
    const horizontalTabSelector = '[&_.dv-tabs-container:not(.dv-tabs-container-vertical)_>_.dv-tab]';

    expect(dockviewStyleOverrides).toContain(`${horizontalTabSelector}:w-40`);
    // The floor is capped at the strip's width so a lone tab at large text sizes still fits.
    expect(dockviewStyleOverrides).toContain(`${horizontalTabSelector}:min-w-[min(7rem,100%)]`);
    expect(dockviewStyleOverrides).toContain(`${horizontalTabSelector}:max-w-40`);
    expect(dockviewStyleOverrides).toContain(`${horizontalTabSelector}:grow`);
    expect(dockviewStyleOverrides).toContain(`${horizontalTabSelector}:!shrink`);
    expect(dockviewStyleOverrides).toContain(`${horizontalTabSelector}:!p-0`);
    expect(dockviewStyleOverrides).not.toContain(`${horizontalTabSelector}:basis-40`);
    expect(dockviewStyleOverrides).not.toContain('.dv-tab--dragging');
    expect(dockviewStyleOverrides).not.toContain('.dv-tab--group-collapsed');
  });

  it('uses rounded neutral selection, hover, and focus states', () => {
    expect(dockviewStyleOverrides).toContain('[--dv-activegroup-visiblepanel-tab-background-color:var(--accent)]');
    expect(dockviewStyleOverrides).toContain('[--dv-activegroup-hiddenpanel-tab-background-color:transparent]');
    expect(dockviewStyleOverrides).toContain('[&_.dv-tab]:rounded-sm');
    expect(dockviewStyleOverrides).toContain('[&_.dv-tab:not(.dv-active-tab):hover]:!bg-accent');
    expect(dockviewStyleOverrides).toContain('[&_.dv-tab:not(.dv-active-tab):hover]:!text-muted-foreground');
    expect(dockviewStyleOverrides).toContain('[&_.dv-tab:focus-visible]:focus-outline');
  });

  it('preserves the active title fade and smooth close-action overlay', () => {
    expect(dockviewStyleOverrides).not.toContain('[&_.dv-tab.dv-active-tab_.dockview-tab-title]:[mask-image:none]');
    /* The active tab always shows its close action, so it always carries the wide fade. The size
       comes from the shared `--fade-label-size-actions` token, never a restated pixel value. */
    expect(dockviewStyleOverrides).toContain(
      '[&_.dv-tab.dv-active-tab_.dockview-tab-title]:[--fade-label-size:var(--fade-label-size-actions)]',
    );
    /* The tabs container keeps its own `--scroll-fade-size` for horizontal scroll; only the title
       moved onto the shared label token. */
    expect(dockviewStyleOverrides).not.toContain('.dockview-tab-title]:[--scroll-fade-size');
    expect(dockviewStyleOverrides).not.toContain(
      '[&_.dv-tab.dv-active-tab_.dv-default-tab-action::before]:![content:none]',
    );
  });

  it('dissolves inactive titles into the group background where a coarse pointer always shows the close action', () => {
    /* Touch screens show every tab's close action, so an inactive tab's scrim and glyph fill must
       match its transparent box over the group rather than the active `--accent` default. */
    expect(dockviewStyleOverrides).toContain(
      'pointer-coarse:[&_.dv-tab_.dockview-tab-title]:[--fade-label-size:var(--fade-label-size-actions)]',
    );
    expect(dockviewStyleOverrides).toContain(
      'pointer-coarse:[&_.dv-tab:not(.dv-active-tab):not(:hover)]:[--fade-scrim-into:var(--dv-group-view-background-color)]',
    );
    expect(dockviewStyleOverrides).toContain(
      'pointer-coarse:[&_.dv-tab:not(.dv-active-tab):not(:hover)_.dv-default-tab_.dv-default-tab-action:not(:hover)]:!bg-(--fade-scrim-into)',
    );
    /* Fine pointers keep the hover-only reveal: no unscoped scrim or label override for inactive tabs. */
    expect(dockviewStyleOverrides.split(' ')).not.toContain(
      '[&_.dv-tab_.dockview-tab-title]:[--fade-label-size:var(--fade-label-size-actions)]',
    );
    expect(dockviewStyleOverrides.split(' ').filter((c) => c.includes('--fade-scrim-into:'))).toEqual([
      'pointer-coarse:[&_.dv-tab:not(.dv-active-tab):not(:hover)]:[--fade-scrim-into:var(--dv-group-view-background-color)]',
    ]);
  });

  it('uses a tab-matching close-action backdrop until the action itself is hovered', () => {
    const closeSelector = '[&_.dv-tab_.dv-default-tab_.dv-default-tab-action]';

    expect(dockviewStyleOverrides).not.toContain(`${closeSelector}:bg-muted-foreground/10`);
    expect(dockviewStyleOverrides).toContain(`${closeSelector}:bg-transparent`);
    expect(dockviewStyleOverrides).toContain(
      '[&_.dv-tab:hover_.dv-default-tab_.dv-default-tab-action:not(:hover)]:!bg-accent',
    );
    expect(dockviewStyleOverrides).toContain(
      '[&_.dv-tab.dv-active-tab_.dv-default-tab_.dv-default-tab-action:not(:hover)]:!bg-accent',
    );
    expect(dockviewStyleOverrides).toContain(
      '[&_.dv-tab_.dv-default-tab_.dv-default-tab-action:hover]:!bg-nested-action-hover',
    );
  });

  it('shows short dividers only between adjacent inactive tabs', () => {
    const dividerSelector =
      '[&_.dv-tabs-container:not(.dv-tabs-container-vertical)_>_.dv-tab:not(.dv-active-tab)_+_.dv-tab:not(.dv-active-tab)::before]';

    expect(dockviewStyleOverrides).not.toContain('border-t-primary');
    expect(dockviewStyleOverrides).not.toContain('.dv-tab:not(:first-child)::before');
    expect(dockviewStyleOverrides).not.toContain('.dv-tab:last-child::after');
    expect(dockviewStyleOverrides).not.toContain('.dv-tab.dv-active-tab]:border-b-background');
    expect(dockviewStyleOverrides).toContain(`${dividerSelector}:content-['']`);
    expect(dockviewStyleOverrides).toContain(`${dividerSelector}:absolute`);
    expect(dockviewStyleOverrides).toContain(`${dividerSelector}:!left-[-0.125rem]`);
    expect(dockviewStyleOverrides).toContain(`${dividerSelector}:!w-px`);
    expect(dockviewStyleOverrides).toContain(`${dividerSelector}:!top-1/2`);
    expect(dockviewStyleOverrides).toContain(`${dividerSelector}:!h-4`);
    expect(dockviewStyleOverrides).toContain(`${dividerSelector}:!-translate-y-1/2`);
    expect(dockviewStyleOverrides).toContain(`${dividerSelector}:!bg-border`);
    expect(dockviewStyleOverrides).toContain('[&_.dv-tabs-container]:border-b-border');
  });

  it('uses the native green drop overlay with the standard tab radius', () => {
    expect(dockviewStyleOverrides).toContain('[--dv-drag-over-border-color:var(--primary)]');
    expect(dockviewStyleOverrides).toContain(
      '[--dv-drag-over-background-color:color-mix(in_oklch,var(--primary),transparent_80%)]',
    );
    expect(dockviewStyleOverrides).toContain(
      '[&_.dv-drop-target-selection]:[border-radius:var(--dv-tab-border-radius)]',
    );
  });
});

describe('Dockview', () => {
  it('should reveal an already active tab when clicked without a later frame', () => {
    vi.useFakeTimers();
    render(createElement(Dockview, { components: {}, onReady: vi.fn() }));
    const tabs = screen.getByTestId('dockview-tabs');
    const tab = screen.getByRole('button', { name: 'Tab' });
    Object.defineProperties(tabs, {
      clientWidth: { configurable: true, value: 300 },
      scrollLeft: { configurable: true, value: 50, writable: true },
    });
    Object.defineProperties(tab, {
      offsetLeft: { configurable: true, value: 2 },
      offsetWidth: { configurable: true, value: 112 },
    });
    tabs.style.setProperty('--scroll-fade-size', '42px');

    tab.click();

    expect(tabs.scrollLeft).toBe(0);
    vi.useRealTimers();
  });

  it("should reveal a pane's active tab when its strip resizes, even outside the active group", () => {
    const resizeCallbacks: ResizeObserverCallback[] = [];
    const disconnect = vi.fn();
    const originalResizeObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      public constructor(callback: ResizeObserverCallback) {
        resizeCallbacks.push(callback);
      }

      public observe(): void {
        // Resizes are triggered by calling the captured callback.
      }

      public unobserve(): void {
        // Not used by the production hook.
      }

      public disconnect(): void {
        disconnect();
      }
    };
    vi.useFakeTimers();
    try {
      const view = render(createElement(Dockview, { components: {}, onReady: vi.fn() }));
      const tabs = screen.getByTestId('dockview-tabs');
      const tab = screen.getByRole('button', { name: 'Tab' });
      // A restored layout leaves Dockview's cached offset clipping the active tab under the right fade.
      Object.defineProperties(tabs, {
        clientWidth: { configurable: true, value: 296 },
        scrollLeft: { configurable: true, value: 28, writable: true },
      });
      Object.defineProperties(tab, {
        offsetLeft: { configurable: true, value: 236 },
        offsetWidth: { configurable: true, value: 112 },
      });
      tabs.style.setProperty('--scroll-fade-size', '42px');

      for (const callback of resizeCallbacks) {
        callback([], {} as ResizeObserver);
      }
      // Tab right edge (236 + 112 = 348) - clientWidth (296) + fade (42) = 94
      expect(tabs.scrollLeft).toBe(94);

      view.unmount();
      expect(disconnect).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      globalThis.ResizeObserver = originalResizeObserver;
    }
  });

  it("should lay Dockview out at the size its shell's resize entry reports, without reading layout", () => {
    const observers: Array<{ callback: ResizeObserverCallback; targets: Element[] }> = [];
    const originalResizeObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      readonly #observer: { callback: ResizeObserverCallback; targets: Element[] };

      public constructor(callback: ResizeObserverCallback) {
        this.#observer = { callback, targets: [] };
        observers.push(this.#observer);
      }

      public observe(target: Element): void {
        this.#observer.targets.push(target);
      }

      public unobserve(): void {
        // Not used by the production hook.
      }

      public disconnect(): void {
        // Nothing to release: deliveries are made by calling the captured callback.
      }
    };
    dockviewSize.width = 0;
    dockviewSize.height = 0;
    dockviewSize.layouts.length = 0;
    try {
      render(createElement(Dockview, { components: {}, onReady: vi.fn() }));
      const shell = screen.getByTestId('dockview-react').parentElement!;
      const shellObserver = observers.find(({ targets }) => targets.includes(shell));
      expect(shellObserver).toBeDefined();
      /* A delivery inside a divider drag: any layout read here forces a pass over what other observers wrote. */
      const layoutReads = vi.fn();
      for (const property of ['clientWidth', 'clientHeight', 'offsetParent', 'offsetWidth', 'offsetHeight']) {
        Object.defineProperty(shell, property, {
          configurable: true,
          get: () => {
            layoutReads(property);
            return 0;
          },
        });
      }
      const deliver = (width: number, height: number): void => {
        const entry = {
          target: shell,
          contentRect: new DOMRect(0, 0, width, height),
        } as unknown as ResizeObserverEntry;
        shellObserver!.callback([entry], {} as ResizeObserver);
      };

      deliver(640.5, 480);
      deliver(640.5, 480);
      /* A hidden pane (display: none on it or an ancestor) has an empty content box: keep the last layout. */
      deliver(0, 0);
      deliver(320, 480);

      expect(dockviewSize.layouts).toEqual([
        [640.5, 480],
        [320, 480],
      ]);
      expect(layoutReads).not.toHaveBeenCalled();
    } finally {
      globalThis.ResizeObserver = originalResizeObserver;
    }
  });

  it('should delegate vertical wheel input to custom Dockview tab viewports', () => {
    render(createElement(Dockview, { className: 'caller-class', components: {}, onReady: vi.fn() }));
    const dockview = screen.getByTestId('dockview-react');
    const wrapper = dockview.parentElement;
    const tabs = screen.getByTestId('dockview-tabs');
    Object.defineProperties(tabs, {
      clientWidth: { configurable: true, value: 100 },
      scrollLeft: { configurable: true, value: 0, writable: true },
      scrollWidth: { configurable: true, value: 300 },
    });

    const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 60 });
    screen.getByRole('button', { name: 'Tab' }).dispatchEvent(event);

    expect(wrapper).toHaveAttribute('data-slot', 'omni-scroller');
    expect(wrapper).toHaveClass('size-full');
    expect(wrapper?.className).toContain('[--dv-tabs-and-actions-container-height:2.25rem]');
    expect(dockview).toHaveAttribute('data-scrollbars', 'custom');
    expect(dockview).toHaveAttribute('data-disable-tabs-overflow-list', 'true');
    expect(dockview).toHaveAttribute('data-disable-floating-groups', 'true');
    expect(dockview).toHaveClass('caller-class');
    expect(dockview.className).not.toContain('[--dv-tabs-and-actions-container-height:2.25rem]');
    expect(tabs.scrollLeft).toBe(60);
    expect(event.defaultPrevented).toBe(true);
  });

  it('composes the overflow picker before caller-owned right header actions', () => {
    const callerActions = () => createElement('button', { type: 'button' }, 'Caller action');
    const getTabIcon = vi.fn();

    render(
      createElement(Dockview, {
        components: {},
        getTabIcon,
        onReady: vi.fn(),
        rightHeaderActionsComponent: callerActions,
        tabLeadingIcon: 'viewer',
      }),
    );

    const picker = screen.getByRole('button', { name: 'Open tabs picker' });
    const caller = screen.getByRole('button', { name: 'Caller action' });
    expect(picker.parentElement).toBe(caller.parentElement);
    expect(picker.compareDocumentPosition(caller)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(picker).toHaveAttribute('data-has-icon-resolver', 'true');
    expect(picker).toHaveAttribute('data-leading-icon', 'viewer');
  });
});
