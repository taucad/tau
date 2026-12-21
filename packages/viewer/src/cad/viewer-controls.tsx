import { ViewerViewFieldsProvider } from '#cad/viewer-view-fields.jsx';
import type { ViewerViewFields } from '#cad/viewer-view-fields.jsx';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { FlipHorizontal, MapPin, MessageSquarePlus, PencilRuler, Ruler } from 'lucide-react';
import { CloseIcon } from '@taucad/ui/components/close-icon';
import { MoreIcon } from '@taucad/ui/components/more-icon';
import { CommentControl, CommentOptions } from '#cad/comment-control.jsx';
import { useCommentPins } from '#cad/comment-pins.jsx';
import { useIsMobile } from '@taucad/ui/hooks/use-mobile';
import { Separator } from '@taucad/ui/components/separator';
import { Button } from '@taucad/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@taucad/ui/components/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@taucad/ui/components/tooltip';
import { cn } from '@taucad/ui/utils/cn';
import { BoardReadout } from '#cad/board-readout.jsx';
import { BoardFlipControl, BoardLayerChip } from '#cad/board-layer-control.jsx';
import { FitViewControl } from '#cad/fit-view-control.jsx';
import { FieldClockPlayControl, FieldClockResetControl, useHasFieldClock } from '#cad/field-clock-control.jsx';
import { FullscreenViewControl } from '#cad/fullscreen-view-control.jsx';
import { MeasureControl, SvgMeasureReadout } from '#cad/measure-control.jsx';
import { MeasurementList, MeasureOptions } from '#cad/measure-tool-row.jsx';
import {
  createViewerToolOverflow,
  SectionViewControl,
  useViewerToolOverflowRows,
  ViewerToolButton,
  ViewerToolSlot,
} from '#cad/section-view-control.jsx';
import type { ViewerToolOverflow } from '#cad/section-view-control.jsx';
import { SectionEditor, SectionOptions, focusFirstControl, useFocusHandOff } from '#cad/section-tool-row.jsx';
import { ViewerSettings } from '#cad/viewer-settings.jsx';
import type { ViewerFrameRate, ViewerOperationTimeout } from '#cad/viewer-settings.jsx';
import { useGraphics, useGraphicsSelector } from '#hooks/use-graphics.jsx';
import { useViewerShortcuts } from '#hooks/use-viewer-shortcuts.js';

type Tool = 'section' | 'measure' | 'comment';

/**
 * Never the first or last thing on its line, nor after an empty leading group or another hairline (a section whose
 * tools all moved into the ⋯ drawer, or a host control that renders nothing).
 */
const Hairline = ({ className = 'mx-0' }: { readonly className?: string }): React.JSX.Element => (
  <Separator
    orientation='vertical'
    className={cn(
      'first:hidden last:hidden data-[orientation=vertical]:h-4 [[data-orientation=vertical]+&]:hidden [[data-slot=viewer-leading]:empty+&]:hidden',
      className,
    )}
  />
);

/** The bar's padding and border, and the gaps and hairline between the leading group and the controls. */
const leadingSpacingPx = 10 + 9;

/**
 * Whether the leading group must take its own line: true when it and the controls together are wider than the strip
 * the bar sits in. Measured from the groups' children, so a stacked group can unstack when the strip widens.
 */
function useStackedLeading(
  {
    barRef,
    leadingRef,
    controlsRef,
  }: Readonly<{
    // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- required by React
    barRef: React.RefObject<HTMLElement | null>;
    // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- required by React
    leadingRef: React.RefObject<HTMLElement | null>;
    // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- required by React
    controlsRef: React.RefObject<HTMLElement | null>;
  }>,
  // Re-measured across the phone breakpoint, where the line and its groups are new elements.
  isMobile: boolean,
): boolean {
  const [stacked, setStacked] = useState(false);
  useLayoutEffect(() => {
    const strip = barRef.current?.parentElement;
    const leading = leadingRef.current;
    const controls = controlsRef.current;
    if (!strip || !leading || !controls || typeof ResizeObserver === 'undefined') {
      return;
    }
    const contentWidth = (group: HTMLElement): number => {
      const children = [...group.children] as HTMLElement[];
      const gap = Number.parseFloat(getComputedStyle(group).columnGap) || 0;
      return (
        children.reduce((width, child) => width + child.offsetWidth, 0) +
        gap * Math.max(0, children.filter((child) => child.offsetWidth > 0).length - 1)
      );
    };
    const measure = (): void => {
      const leadingWidth = contentWidth(leading);
      setStacked(
        leadingWidth > 0 &&
          leadingWidth + contentWidth(controls) + leadingSpacingPx > stripRoom(strip, barRef.current ?? undefined),
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(strip);
    observer.observe(leading);
    observer.observe(controls);
    // A stacked group keeps the strip's width, so its content changes are watched directly.
    const mutations = new MutationObserver(measure);
    mutations.observe(leading, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    return () => {
      observer.disconnect();
      mutations.disconnect();
    };
  }, [barRef, leadingRef, controlsRef, isMobile]);
  return stacked;
}

/**
 * The width the bar may take in its strip: the strip's, less what sits beside the bar there (the show and hide toggle)
 * and the gap to it.
 * @param strip - The row the bar sits in.
 * @param bar - The element measured against its siblings in the row.
 * @returns The room in CSS pixels.
 */
function stripRoom(strip: HTMLElement, bar: HTMLElement | undefined): number {
  const gap = Number.parseFloat(getComputedStyle(strip).columnGap) || 0;
  const beside = [...strip.children]
    .filter(
      (child): child is HTMLElement =>
        child !== bar &&
        child instanceof HTMLElement &&
        child.offsetWidth > 0 &&
        // Out of flow (the live announcer) takes no room.
        getComputedStyle(child).position !== 'absolute',
    )
    .reduce((width, child) => width + child.offsetWidth + gap, 0);
  return strip.clientWidth - beside;
}

/** The gap a constrained bar keeps from the top of the viewer frame, matching the stage's inset below it. */
const barTopInsetPx = 8;

/**
 * The tallest a constrained bar may grow: from its bottom edge up to the viewer frame's top inset, less whatever sits
 * above it in the stage's controls slot. The slot is anchored to the frame's bottom and has no height of its own, so
 * `max-h-full` alone cannot bound the bar; the measured height lets the tool rows scroll inside the stage instead of
 * running off its top.
 * @param barRef - The element whose height is bounded, in the stage's controls slot.
 * @param isMobile - Whether the bar is a phone's, in its dock; re-measured when that changes.
 * @returns The bar's maximum height in pixels; undefined outside a viewer frame.
 */
function useViewerBarMaxHeight(
  // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- required by React
  barRef: React.RefObject<HTMLElement | null>,
  isMobile: boolean,
): number | undefined {
  const [maxHeight, setMaxHeight] = useState<number>();
  useLayoutEffect(() => {
    const bar = barRef.current;
    const frame = bar?.closest<HTMLElement>('[data-viewer-frame]');
    const slot = bar?.parentElement;
    if (!bar || !frame || !slot || typeof ResizeObserver === 'undefined') {
      setMaxHeight(undefined);
      return;
    }
    const measure = (): void => {
      const above = bar.getBoundingClientRect().top - slot.getBoundingClientRect().top;
      const space = bar.getBoundingClientRect().bottom - frame.getBoundingClientRect().top - barTopInsetPx - above;
      setMaxHeight(Math.max(0, Math.floor(space)));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    observer.observe(slot);
    // A bar that opens from closed (hidden) is measured again once it has a box.
    observer.observe(bar);
    return () => {
      observer.disconnect();
    };
  }, [barRef, isMobile]);
  return maxHeight;
}

/** When a row unmounts holding focus, the keyboard returns to the toggle that started its tool. */
const resolveToolToggle = (row: HTMLElement): HTMLElement | undefined =>
  row.closest('[data-slot="viewer-controls"]')?.querySelector<HTMLElement>(`[data-tool="${row.dataset['toolBar']}"]`) ??
  undefined;

type ToolRowProps = Readonly<{
  tool: Tool;
  /** The tool's name while it runs; the row is named `{name} options`. */
  name: string;
  icon: React.ReactNode;
  /** Unfolds above the row's main line. */
  above?: React.ReactNode;
  children: React.ReactNode;
  onDone: () => void;
}>;

type BarRowProps = Readonly<{
  /** The row's name; the row is named `{name} options`. */
  name: string;
  icon: React.ReactNode;
  /** Unfolds above the row's main line. */
  above?: React.ReactNode;
  children: React.ReactNode;
  /** The row's one action, at its end: a tool's Done, or Hide. */
  action: Readonly<{ label: string; ariaLabel: string; onClick: () => void }>;
  rowRef?: React.Ref<HTMLDivElement>;
  /** The tool the row belongs to, for the focus hand-off back to its toggle. */
  tool?: Tool;
}>;

/** A row of the bar above its controls line: its glyph and name, what it is doing, then its one action. */
function BarRow({ name, icon, above, children, action, rowRef, tool }: BarRowProps): React.JSX.Element {
  const isMobile = useIsMobile();
  return (
    <div
      ref={rowRef}
      role='group'
      aria-label={`${name} options`}
      data-tool-bar={tool}
      className='flex max-w-full flex-col gap-1 border-b pb-1'
    >
      {above}
      {/* Narrow panes wrap whole option groups and the action in reading order, with room for every target. */}
      <div className={cn('flex min-h-7 items-center gap-1 viewer-max-sm:flex-wrap', isMobile && 'flex-wrap')}>
        <span className='flex shrink-0 items-center gap-1 px-1 text-xs font-medium'>
          {icon}
          {/* Below 520 px the name gives way to its glyph, as the toggles' labels do, so the row fits. */}
          <span className='hidden viewer-lg:inline'>{name}</span>
        </span>
        <Hairline className='mx-1' />
        <div className='contents viewer-max-sm:block viewer-max-sm:min-w-0 viewer-max-sm:basis-full'>{children}</div>
        <Button variant='secondary' size='dense' shape='round' aria-label={action.ariaLabel} onClick={action.onClick}>
          {action.label}
        </Button>
      </div>
    </div>
  );
}

/** A running tool's row inside the bar: its name, its options, then Done. */
function ToolRow({ tool, name, icon, above, children, onDone }: ToolRowProps): React.JSX.Element {
  const rowRef = useRef<HTMLDivElement>(null);
  useFocusHandOff(rowRef, resolveToolToggle);
  return (
    <BarRow
      rowRef={rowRef}
      tool={tool}
      name={name}
      icon={icon}
      above={above}
      action={{ label: 'Done', ariaLabel: `Done with ${tool}`, onClick: onDone }}
    >
      {children}
    </BarRow>
  );
}

/**
 * The bar's row while the viewer shows an earlier message's comments in place of the draft's: which they are, and Hide,
 * in the same place and type as a running tool's row, so the bar is the one place that says what the viewer shows.
 */
function EarlierCommentsRow({ count, onHide }: Readonly<{ count: number; onHide: () => void }>): React.JSX.Element {
  return (
    <BarRow
      name='Earlier comments'
      icon={<MapPin className='size-4 text-muted-foreground' />}
      action={{ label: 'Hide', ariaLabel: 'Hide earlier comments', onClick: onHide }}
    >
      <span role='status' className='px-1 text-xs text-muted-foreground'>
        {count === 1 ? 'Showing 1 comment' : `Showing ${count} comments`} from an earlier message
      </span>
    </BarRow>
  );
}

/**
 * What a host adds to the {@link ViewerControls} bar.
 *
 * @public
 */
export type ViewerControlsProps = Readonly<{
  /** The capture control, in its own section after Fullscreen; hosts without capture leave it out. */
  capture?: React.ReactNode;
  /** Capability-gated host action, such as AR: after Fit view on phones, after Fullscreen in the desktop layout. */
  mobileAction?: React.ReactNode;
  /**
   * Does nothing: every tool takes the `toolbar` surface, 36 px at phone width with a 44 px hit area.
   * @deprecated Since WP8 the bar sizes itself from the viewport and pointer; leave it out.
   */
  // eslint-disable-next-line tau-lint/no-local-hit-area -- an inert, deprecated prop kept so published hosts that pass it still compile; it is removed in the next breaking release.
  enableTouchTargets?: boolean;
  /** The pane's kernel settings, shown in Viewer settings. */
  kernelSettings?: React.ReactNode;
  /** The render timeout Viewer settings offers, when the host runs a kernel. */
  operationTimeout?: ViewerOperationTimeout;
  /** The Frame rate setting Viewer settings offers, when the host keeps one for the device. */
  frameRate?: ViewerFrameRate;
  /** The view and instance menus and the build status segment, at the start of the controls line. */
  leading?: React.ReactNode;
  /** A row directly above the controls line, below any running tool's row: the open issues list. */
  aboveControls?: React.ReactNode;
  /**
   * The host's own actions, in their own section at the end of the controls line. On a phone they go into the ⋯ "More
   * tools" drawer before any of the bar's tools: an action built on `ViewerToolButton` lists itself there as a row.
   */
  actions?: React.ReactNode;
  /**
   * The host's view commands. With them, the settings menu, the G and P keys and the grid unit call the command and
   * leave the live graphics owner to the host; without them, they change the live owner as before.
   */
  viewFields?: ViewerViewFields;
  /** The navigation keys: the arrow keys orbit, Shift with an arrow key pans, plus and minus zoom (N1). Off by default. */
  navigationKeys?: boolean;
  /**
   * Flips a board drawing to its other side: the host sets the view's option its schema annotates
   * `x-tau-role: 'board-side'` (`findBoardSideOption`), and the kernel renders it. Without it the bar has no Flip.
   */
  onFlipBoard?: () => void;
}>;

/**
 * The viewer's one bar, shared by the Tau app and the agent plugin viewer. A running tool adds its row above the controls row, Section's above Measure's, and the open
 * cut's editor and the section's status unfold above the Section row. The controls row holds the Section and Measure
 * toggles, Fit view and Fullscreen, Capture in its own section, and Viewer settings, which holds the grid size and units.
 * Below 520 px of viewer width (the `data-viewer-width` tier) the toggles drop to their glyphs. The bar never shrinks below its
 * rows, so a host strip narrower than the bar must start it at its left edge (`items-center-safe`), keeping Section in
 * view. The bar also owns the viewer's keyboard shortcuts, and speaks each one's result in a polite
 * live region.
 *
 * `leading` starts the controls line with the view menus and the build status; when it and the controls do not fit
 * the strip together, it takes its own line above them. `aboveControls` sits directly above the controls line, so the
 * issues list unfolds next to the segment that opened it. `actions` closes the line with the host's own buttons.
 *
 * @param props - What the host adds to the bar.
 * @returns The bar.
 * @public
 */
export function ViewerControls(props: ViewerControlsProps): React.JSX.Element {
  return (
    <ViewerViewFieldsProvider value={props.viewFields}>
      <ViewerControlsBody {...props} />
    </ViewerViewFieldsProvider>
  );
}

/**
 * The bar's shape (Rule 3): a capsule while it is one line, and while rows stack above or within the line a rounded box
 * whose corners are concentric with the line's circles (a 28 px tool's 14 px radius plus the bar's 4 px padding; 18 px
 * plus 4 at phone width).
 */
const barShape =
  'rounded-[1.125rem] max-md:rounded-[1.375rem] has-[>[data-slot=viewer-controls-line]:first-child:not([data-stacked=true])]:shape-round';

/**
 * Whether a new phone bar starts open: the last choice made in this page's life, so a viewer that remounts (a phone
 * moving between its tabs, a pane reopened) keeps it. Before any choice it starts closed, where it would cover most of
 * a half-height stage.
 */
const lastPhoneBarOpen: { value?: boolean } = {};

/**
 * The bar's open state. A desktop bar is always open; a phone's sits behind the show and hide toggle, and a tool that
 * starts while it is closed (by its key) opens it, so its row and Done are in view.
 * @param isMobile - Whether the viewport is a phone's.
 * @param runningTools - Whether Section, Measure and Comment are each running.
 * @returns Whether the bar is open, and the toggle's action.
 */
function useViewerBarOpen(
  isMobile: boolean,
  runningTools: Readonly<Record<'section' | 'measure' | 'comment', boolean>>,
): readonly [boolean, () => void] {
  const [choice, setChoice] = useState<boolean | undefined>(undefined);
  const isPhoneOpen = choice ?? lastPhoneBarOpen.value ?? false;
  const { section, measure, comment } = runningTools;
  const previous = useRef(runningTools);
  useEffect(() => {
    const was = previous.current;
    previous.current = { section, measure, comment };
    // Each tool that starts reveals the bar, also while another tool already runs behind a closed bar.
    if ((section && !was.section) || (measure && !was.measure) || (comment && !was.comment)) {
      // oxlint-disable-next-line react/set-state-in-effect -- A tool started from its key reveals the closed bar it runs in.
      setChoice(true);
    }
  }, [section, measure, comment]);
  const toggle = useCallback(() => {
    const next = !isPhoneOpen;
    lastPhoneBarOpen.value = next;
    setChoice(next);
  }, [isPhoneOpen]);
  return [!isMobile || isPhoneOpen, toggle];
}

/**
 * The phone's floating chrome surface (`floatingChromeClass` in `@taucad/ui/components/tab-bar.variants`, which the
 * top bar's circles and the tab bar draw): repeated literally, so the viewer adds no request to a page's critical tier.
 */
const floatingChromeClass = 'border bg-background shadow-[0_6px_20px_rgb(0_0_0/0.08),0_1px_2px_rgb(0_0_0/0.04)]';

/**
 * The phone's always-present toggle in the stage's bottom-right corner that shows and hides the bar: a one-tool capsule the
 * bar's own height, so the two read as one set when the bar is open.
 */
function ViewerBarToggle({
  isOpen,
  barId,
  onToggle,
}: Readonly<{
  isOpen: boolean;
  barId: string;
  onToggle: () => void;
}>): React.JSX.Element {
  const label = isOpen ? 'Hide viewer tools' : 'Show viewer tools';
  return (
    <div
      data-slot='viewer-controls-toggle'
      /* The phone's floating chrome (the top bar's circles, the tab bar): a 44 px circle in the same surface. */
      className={cn('pointer-events-auto order-last flex shrink-0 shape-round p-[3px]', floatingChromeClass)}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant='ghost'
            size='icon-dense'
            surface='toolbar'
            shape='round'
            aria-label={label}
            aria-expanded={isOpen}
            aria-controls={barId}
            // The reach the bar's line gives its tools (Rule 1): 44 px from a phone's 36 px, 36 from a coarse 28 px.
            className='text-muted-foreground touch-reach-1 hover:text-foreground'
            onClick={onToggle}
          >
            {isOpen ? <CloseIcon /> : <PencilRuler />}
          </Button>
        </TooltipTrigger>
        <TooltipContent side='top'>{label}</TooltipContent>
      </Tooltip>
    </div>
  );
}

/**
 * The bar's layout classes. On a phone the bar fits the space it is given and scrolls its tool rows, and its controls
 * line keeps one line by moving tools into the ⋯ drawer; a desktop pane's bar never shrinks below its rows, so a narrow
 * strip keeps them whole, but a pane under 20rem wraps its controls line rather than cut off its last controls.
 * @param isMobile - Whether the viewport is a phone's.
 * @returns The classes of the bar, its tool rows and its controls line.
 */
function barLayout(isMobile: boolean): { bar: string; toolRows: string; controls: string } {
  return {
    bar: cn(
      'pointer-events-auto flex max-w-full flex-col gap-1',
      barShape,
      // A phone's bar floats over the viewer in the top bar's and the tab bar's surface, 3 px around its 36 px tools as
      // the 44 px toggle beside it; a desktop pane's sits on the sidebar's fill.
      isMobile ? cn('p-[3px]', floatingChromeClass) : 'border bg-sidebar p-1 shadow-xs',
      // `max-h-full` is the fallback for a phone bar outside a viewer frame, in a parent of bounded height; inside a
      // frame the measured max height replaces it. Every section may shrink, so the issues list scrolls beside the tool
      // rows instead of squeezing them out; the controls line holds its height (`shrink-0`).
      // A desktop pane narrower than its controls line (from 768px with the sidebar and a lane open, D12) wraps the
      // line as a phone does instead of running it past the pane's edge.
      isMobile
        ? 'max-h-full min-h-0 min-w-0 *:min-h-0'
        : 'min-w-min viewer-max-sm:max-h-(--viewer-controls-max-height) viewer-max-sm:min-h-0 viewer-max-sm:min-w-0 viewer-max-sm:*:min-h-0',
    ),
    toolRows: cn(
      'flex flex-col gap-1 viewer-max-sm:min-h-0 viewer-max-sm:overflow-y-auto',
      isMobile && 'min-h-0 overflow-y-auto',
    ),
    // The tools sit 4 px apart on desktop and 8 px on a phone; the gap gives each its hit area along the line, and
    // `touch-reach-y-1` the 4 px above and below a phone's 36 px tool, inside the bar's padding (44 px, Rule 1). A touch
    // tablet keeps the 28 px tools and the bar's desktop height, 8 px apart, with 4 px of reach each way inside the
    // gap and the bar's padding, so each tool takes a 36 px tap (Rule 10, WCAG 2.5.8).
    controls: cn(
      'flex items-center touch-gap-1 touch-reach-y-1 max-md:touch-gap-2 md:pointer-coarse:touch-gap-2',
      isMobile && 'max-w-full flex-wrap justify-center',
      !isMobile &&
        'h-7 viewer-max-sm:h-auto viewer-max-sm:max-w-full viewer-max-sm:flex-wrap viewer-max-sm:justify-center',
    ),
  };
}

/** The bar's tools, by the slot each takes in the controls line. */
type ToolSlot =
  | 'clock'
  | 'clockReset'
  | 'section'
  | 'measure'
  | 'comment'
  | 'fit'
  | 'ar'
  | 'capture'
  | 'settings'
  | 'actions';

/**
 * The phone line's priority (WP8; rulings sN4, aN11 and the P2 fold close-out): tools leave the line from the end of
 * this order. Viewer settings is fourth, so the four tools a 320 px frame keeps always hold it.
 */
const phoneToolPriority: readonly ToolSlot[] = [
  'clock',
  'fit',
  'section',
  'measure',
  'settings',
  'comment',
  'clockReset',
  'ar',
  'capture',
];

/** The slots in line order, which the ⋯ drawer lists its rows in. */
const lineOrder: readonly ToolSlot[] = [
  'clock',
  'clockReset',
  'section',
  'measure',
  'comment',
  'fit',
  'ar',
  'capture',
  'settings',
  'actions',
];

/**
 * How many of the bar's tools a phone frame keeps in its line, which it shares with the show and hide toggle (46 px and
 * a 4 px gap) inside the dock's 16 px corner inset (12 px from the right under 330 px): all seven from a 414 px frame,
 * five from 375 px (390 too), four below. A frame a few pixels short of a breakpoint (a pane's border) keeps the
 * breakpoint's count.
 * @param frameWidth - The viewer frame's width in CSS pixels; `undefined` before it is measured.
 * @returns The number of tools in the line.
 * @public
 */
export function phoneLineToolCount(frameWidth: number | undefined): number {
  if (frameWidth === undefined || frameWidth <= 0 || frameWidth >= 412) {
    // Seven tools fill the line; a clocked field's two clock tools push the last ones into the ⋯ drawer.
    return 7;
  }
  return frameWidth >= 373 ? 5 : 4;
}

/**
 * The width of the viewer frame the bar sits in, followed as it resizes; the strip the bar sits in outside a frame.
 * @param barRef - The bar.
 * @param isEnabled - Whether to follow it (a phone's bar).
 * @returns The width, or `undefined` before it is measured.
 */
function useViewerFrameWidth(
  // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- required by React
  barRef: React.RefObject<HTMLElement | null>,
  isEnabled: boolean,
): number | undefined {
  const [width, setWidth] = useState<number>();
  useLayoutEffect(() => {
    const bar = barRef.current;
    const frame = bar?.closest<HTMLElement>('[data-viewer-frame]') ?? bar?.parentElement ?? undefined;
    if (!isEnabled || !frame) {
      setWidth(undefined);
      return;
    }
    const measure = (): void => {
      setWidth(frame.clientWidth);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      return;
    }
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    return () => {
      observer.disconnect();
    };
  }, [barRef, isEnabled]);
  return width;
}

/** The room a desktop bar keeps from each side of its viewer frame, in CSS pixels. */
const desktopBarInset = 8;

/**
 * How many of the bar's tools a desktop or tablet line keeps: every tool while the line fits its viewer frame, and one
 * fewer, in priority order, each time it runs past the frame, so a narrow pane (a tablet's, or a desktop's beside a
 * lane) moves its last tools into the ⋯ menu instead of running the bar past its edge. A tool comes back once the room
 * beside the bar holds another tool and its gap.
 * @param refs - The elements measured.
 * @param refs.barRef - The bar whose width, and whose controls line, are measured against its viewer frame.
 * @param refs.overflowTrigger - The overflow's trailing control: ⋯, or the one tool it holds, drawn in its place.
 * @param isEnabled - Whether to fit the line (a bar in the desktop layout).
 * @param total - The tools the line can hold.
 * @returns The number of tools in the line.
 */
function useFittedLineToolCount(
  {
    barRef,
    overflowTrigger,
  }: Readonly<{
    // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- required by React
    barRef: React.RefObject<HTMLElement | null>;
    // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- required by React
    overflowTrigger: React.RefObject<HTMLElement | null>;
  }>,
  isEnabled: boolean,
  total: number,
): number {
  const [count, setCount] = useState(total);
  // Bumped when the frame or bar resizes, so the line is fitted again.
  const [, setResized] = useState(0);
  // The room at which the line last gave up a tool: a tool only comes back once the room grows past it.
  const shrunkAt = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    setCount(total);
    shrunkAt.current = undefined;
  }, [total]);
  // Runs after every commit, so the line sheds a tool per pass until it fits, before the browser paints.
  useLayoutEffect(() => {
    const bar = barRef.current;
    const frame = bar?.closest<HTMLElement>('[data-viewer-frame]') ?? bar?.parentElement ?? undefined;
    if (!isEnabled || !bar || !frame) {
      return;
    }
    const room = frame.clientWidth - 2 * desktopBarInset;
    if (room <= 0) {
      return;
    }
    const { width } = bar.getBoundingClientRect();
    const line = bar.querySelector<HTMLElement>('[data-slot=viewer-controls-line] > :last-child');
    // A pane under 20rem wraps the controls rather than run past its edge: a wrapped line has run out of room too.
    const buttons = [...(line?.querySelectorAll<HTMLElement>('button') ?? [])].filter((item) => item.offsetWidth > 0);
    const isWrapped = buttons.some(
      (item) => item.getBoundingClientRect().top >= (buttons[0]?.getBoundingClientRect().bottom ?? Infinity),
    );
    if ((width > room || isWrapped) && count > 0) {
      shrunkAt.current = room;
      setCount(count - 1);
      return;
    }
    const gap = line ? Number.parseFloat(getComputedStyle(line).columnGap) || 0 : 0;
    const tool = bar.querySelector<HTMLElement>('[data-slot=viewer-controls-line] button')?.offsetWidth ?? 28;
    /* The last tool to come back takes the place of the overflow's trailing control (More tools, or the one tool it
     * holds, drawn in its place) and its hairline, so their room counts as free. */
    const more = count === total - 1 ? (overflowTrigger.current ?? undefined) : undefined;
    const moreHairline = more?.previousElementSibling;
    const freed = more
      ? more.offsetWidth + gap + (moreHairline instanceof HTMLElement ? moreHairline.offsetWidth + gap : 0)
      : 0;
    const hasGrown = shrunkAt.current === undefined || room > shrunkAt.current;
    if (count < total && hasGrown && room - width + freed >= tool + gap) {
      shrunkAt.current = undefined;
      setCount(count + 1);
    }
  });
  useLayoutEffect(() => {
    const bar = barRef.current;
    const frame = bar?.closest<HTMLElement>('[data-viewer-frame]') ?? bar?.parentElement ?? undefined;
    if (!isEnabled || !bar || !frame || typeof ResizeObserver === 'undefined') {
      return;
    }
    const observer = new ResizeObserver(() => {
      setResized((value) => value + 1);
    });
    observer.observe(frame);
    // A tool that appears late (AR once detected) widens the bar without resizing the frame or rendering this body.
    observer.observe(bar);
    return () => {
      observer.disconnect();
    };
  }, [barRef, isEnabled]);
  return isEnabled ? count : total;
}

/**
 * The trailing ⋯ "More tools" capsule: a drawer (phone) or popover (wider), whose checks trail as a drawer's do, listing the tools the line could not hold, filled while one of
 * them is active. A menu of one is no menu: when the line could not hold just one tool, that tool's own button (its
 * glyph, its name as accessible name and tooltip, its state) takes the place of ⋯, so ⋯ only ever opens two or more.
 */
function MoreToolsControl({ overflow }: { readonly overflow: ViewerToolOverflow }): React.JSX.Element | undefined {
  const rows = useViewerToolOverflowRows(overflow);
  const [first] = rows;
  if (first === undefined) {
    return undefined;
  }
  if (rows.length === 1) {
    const { tool, row } = first;
    return (
      <ViewerToolButton
        ref={overflow.anchorRef}
        tool={tool}
        name={row.name}
        icon={row.icon}
        tooltip={row.tooltip}
        shortcut={row.shortcut}
        isActive={row.isActive}
        isDisabled={row.isDisabled}
        isBusy={row.isBusy}
        onSelect={row.onSelect}
      />
    );
  }
  const isActive = rows.some(({ row }) => row.isActive === true);
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              ref={overflow.anchorRef}
              variant='ghost'
              size='icon-dense'
              surface='toolbar'
              shape='round'
              aria-label='More tools'
              data-active={isActive}
              className='data-[active=true]:bg-accent data-[active=true]:[&_svg]:text-viewer-tool-active'
            >
              <MoreIcon className='size-4' />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>More tools</TooltipContent>
      </Tooltip>
      <DropdownMenuContent side='top' align='end' drawerTitle='More tools'>
        {rows.map(({ tool, row }) =>
          row.isActive === undefined ? (
            <DropdownMenuItem
              key={tool}
              data-tool-row={tool}
              disabled={row.isDisabled}
              onSelect={() => {
                row.onSelect();
              }}
            >
              {row.icon}
              {row.name}
            </DropdownMenuItem>
          ) : (
            <DropdownMenuCheckboxItem
              key={tool}
              data-tool-row={tool}
              checked={row.isActive}
              indicator='trailing'
              disabled={row.isDisabled}
              onCheckedChange={() => {
                row.onSelect();
              }}
            >
              {row.icon}
              {row.name}
            </DropdownMenuCheckboxItem>
          ),
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ViewerControlsBody({
  capture,
  mobileAction,
  kernelSettings,
  operationTimeout,
  frameRate,
  leading,
  aboveControls,
  actions,
  navigationKeys = false,
  onFlipBoard,
}: ViewerControlsProps): React.JSX.Element {
  const isMobile = useIsMobile();
  const layout = barLayout(isMobile);
  const graphicsRef = useGraphics();
  const barRef = useRef<HTMLDivElement>(null);
  const leadingRef = useRef<HTMLDivElement>(null);
  const controlsRef = useRef<HTMLDivElement>(null);
  const isLeadingStacked = useStackedLeading({ barRef, leadingRef, controlsRef }, isMobile);
  const barMaxHeight = useViewerBarMaxHeight(barRef, isMobile);
  const barStyle =
    barMaxHeight === undefined
      ? undefined
      : {
          maxHeight: isMobile ? barMaxHeight : undefined,
          '--viewer-controls-max-height': `${barMaxHeight}px`,
        };
  const is2dGeometry = useGraphicsSelector((state) => state.context.artifact?.mimeType === 'image/svg+xml');
  // A drawing that declares a board frame reads out the pointer in board units; a phone has no pointer to read.
  const hasBoardFrame = useGraphicsSelector((state) => state.context.svgBoard !== undefined);
  const hasBoardReadout = hasBoardFrame && !isMobile;
  // A drawing measures only once it declares its board frame (charter D16); a model always can.
  const canMeasure = !is2dGeometry || hasBoardFrame;
  // A board drawing whose document lists layers shows its active layer, and Flip where the host can set the side.
  const hasBoardLayers = useGraphicsSelector((state) => (state.context.svgLayers?.layers.length ?? 0) > 0);
  const hasFieldClock = useHasFieldClock();
  const isSectionViewActive = useGraphicsSelector((state) => state.context.isSectionViewActive);
  const isMeasureActive = useGraphicsSelector((state) => state.context.isMeasureActive);
  const isMeasureInputReady = useGraphicsSelector((state) => state.context.isMeasureInputReady);
  const measurementCount = useGraphicsSelector((state) => state.context.measurements.length);
  // The Comment tool exists only where a host gives the viewer its pins.
  const commentPins = useCommentPins();
  const hasCommentTool = commentPins !== undefined;
  const earlierComments = commentPins?.earlier;
  const isCommentActive = useGraphicsSelector((state) => hasCommentTool && state.context.isCommentActive);
  const [measurementsExpanded, setMeasurementsExpanded] = useState(false);
  const runningTools = {
    section: !is2dGeometry && isSectionViewActive,
    measure: canMeasure && isMeasureActive,
    comment: !is2dGeometry && isCommentActive,
  };
  const isToolRunning = Object.values(runningTools).includes(true);
  const [isOpen, toggleOpen] = useViewerBarOpen(isMobile, runningTools);
  const barId = useId();
  /* On a phone the line keeps as many tools as the frame's width allows, in priority order; the rest, and the host's
   * actions, are rows of the ⋯ drawer. They stay mounted in their slots, so a capture or an AR launch carries on. */
  const frameWidth = useViewerFrameWidth(barRef, isMobile);
  const [overflow] = useState(() => createViewerToolOverflow(lineOrder));
  const present: Readonly<Record<ToolSlot, boolean>> = {
    clock: hasFieldClock,
    clockReset: hasFieldClock,
    section: !is2dGeometry,
    // A phone has no Measure: it is little use on a touch screen, and its place goes to the tools after it.
    measure: canMeasure && !isMobile,
    comment: !is2dGeometry && hasCommentTool,
    fit: true,
    ar: mobileAction !== undefined,
    capture: capture !== undefined,
    settings: true,
    actions: actions !== undefined,
  };
  // Viewer settings never leaves a desktop line, so only the tools that can leave it are counted there.
  const prioritized = phoneToolPriority.filter((slot) => present[slot] && (isMobile || slot !== 'settings'));
  // The desktop line keeps as many tools as its viewer frame's width allows, in the same priority order.
  const fittedCount = useFittedLineToolCount(
    { barRef, overflowTrigger: overflow.anchorRef },
    !isMobile,
    prioritized.length,
  );
  const inLine = new Set(prioritized.slice(0, isMobile ? phoneLineToolCount(frameWidth) : fittedCount));
  const hasDesktopOverflow = !isMobile && fittedCount < prioritized.length;
  const slotProps = (
    slot: ToolSlot,
  ): Readonly<{ tool: ToolSlot; isOverflowed: boolean; overflow: ViewerToolOverflow }> => ({
    tool: slot,
    // On a phone the host's actions always live in the ⋯ drawer; on desktop they stay in the line.
    isOverflowed: isMobile ? slot === 'actions' || !inLine.has(slot) : slot !== 'actions' && !inLine.has(slot),
    overflow,
  });
  // Counted, so a phrase said twice in a row is a new node and is announced again.
  const [announcement, setAnnouncement] = useState({ phrase: '', count: 0 });
  const announce = useCallback((phrase: string) => {
    setAnnouncement(({ count }) => ({ phrase, count: count + 1 }));
  }, []);
  const keys = useViewerShortcuts(barRef, announce, { navigation: navigationKeys });
  const stopSection = useCallback(() => {
    graphicsRef.send({ type: 'setSectionViewActive', payload: false });
  }, [graphicsRef]);
  const stopMeasure = useCallback(() => {
    setMeasurementsExpanded(false);
    graphicsRef.send({ type: 'setMeasureActive', payload: false });
  }, [graphicsRef]);
  const focusSectionRow = useCallback(() => {
    focusFirstControl(barRef.current?.querySelector('[data-tool-bar="section"]') ?? undefined);
  }, []);
  const focusMeasureRow = useCallback(() => {
    focusFirstControl(barRef.current?.querySelector('[data-tool-bar="measure"]') ?? undefined);
  }, []);

  const announcer = (
    <span role='status' className='sr-only'>
      <span key={announcement.count}>{announcement.phrase}</span>
    </span>
  );
  const bar = (
    <div
      ref={barRef}
      id={barId}
      data-slot='viewer-controls'
      data-state={isOpen ? 'open' : 'closed'}
      className={cn(layout.bar, !isOpen && 'hidden')}
      style={barStyle}
    >
      {isToolRunning || earlierComments !== undefined ? (
        <div data-slot='viewer-tool-rows' className={layout.toolRows}>
          {earlierComments === undefined ? null : (
            <EarlierCommentsRow count={earlierComments.count} onHide={earlierComments.onHide} />
          )}
          {isSectionViewActive ? (
            <ToolRow
              tool='section'
              name='Section view'
              icon={<FlipHorizontal className='size-4 text-viewer-tool-active' />}
              above={<SectionEditor />}
              onDone={stopSection}
            >
              <SectionOptions />
            </ToolRow>
          ) : null}
          {runningTools.measure && is2dGeometry ? (
            <ToolRow
              tool='measure'
              name='Measuring'
              icon={<Ruler className='size-4 -rotate-45 text-viewer-tool-active' />}
              onDone={stopMeasure}
            >
              <SvgMeasureReadout />
            </ToolRow>
          ) : null}
          {runningTools.measure && !is2dGeometry ? (
            <ToolRow
              tool='measure'
              name={isMeasureInputReady ? 'Measuring' : 'Measure'}
              icon={<Ruler className='size-4 -rotate-45 text-viewer-tool-active' />}
              above={
                measurementsExpanded && measurementCount > 0 ? (
                  <MeasurementList
                    onEmptied={() => {
                      setMeasurementsExpanded(false);
                    }}
                  />
                ) : null
              }
              onDone={stopMeasure}
            >
              {isMeasureInputReady ? (
                <MeasureOptions expanded={measurementsExpanded} onExpandedChange={setMeasurementsExpanded} />
              ) : (
                <span
                  role='status'
                  aria-label='Preparing measurement'
                  aria-busy='true'
                  className='px-1 text-xs text-muted-foreground'
                >
                  Preparing measurement…
                </span>
              )}
            </ToolRow>
          ) : null}
          {isCommentActive ? (
            <ToolRow
              tool='comment'
              name='Commenting'
              icon={<MessageSquarePlus className='size-4 text-viewer-tool-active' />}
              onDone={() => {
                graphicsRef.send({ type: 'setCommentActive', payload: false });
              }}
            >
              <CommentOptions />
            </ToolRow>
          ) : null}
        </div>
      ) : null}
      {aboveControls}
      <div
        role='group'
        aria-label='Viewer controls'
        data-slot='viewer-controls-line'
        data-stacked={isLeadingStacked}
        className='flex shrink-0 flex-wrap items-center justify-center gap-1 self-center text-muted-foreground [&_button]:font-normal [&_button:focus-visible]:text-foreground [&_button:hover]:text-foreground [&_button[aria-expanded=true]]:text-foreground [&_button[aria-pressed=true]]:text-foreground [&_button[data-state=open]]:text-foreground'
      >
        {leading === undefined ? null : (
          <>
            <div
              ref={leadingRef}
              data-slot='viewer-leading'
              className={cn(
                'flex min-w-0 items-center gap-1 empty:hidden [&_button]:shape-round',
                'h-7',
                isLeadingStacked && 'h-8 basis-full justify-center border-b pb-1',
              )}
            >
              {leading}
            </div>
            {isLeadingStacked ? null : <Hairline />}
          </>
        )}
        <div ref={controlsRef} className={layout.controls}>
          {hasFieldClock ? (
            <>
              <ViewerToolSlot {...slotProps('clock')}>
                <FieldClockPlayControl />
              </ViewerToolSlot>
              <ViewerToolSlot {...slotProps('clockReset')}>
                <FieldClockResetControl />
              </ViewerToolSlot>
              <Hairline />
            </>
          ) : null}
          {is2dGeometry && canMeasure && !isMobile ? (
            <>
              <ViewerToolSlot {...slotProps('measure')}>
                <MeasureControl shortcut={keys.measure} onStart={focusMeasureRow} />
              </ViewerToolSlot>
              <Hairline />
            </>
          ) : null}
          {is2dGeometry ? null : (
            <>
              <ViewerToolSlot {...slotProps('section')}>
                <SectionViewControl shortcut={keys.section} onStart={focusSectionRow} />
              </ViewerToolSlot>
              {isMobile ? null : (
                <ViewerToolSlot {...slotProps('measure')}>
                  <MeasureControl shortcut={keys.measure} onStart={focusMeasureRow} />
                </ViewerToolSlot>
              )}
              {hasCommentTool ? (
                <ViewerToolSlot {...slotProps('comment')}>
                  <CommentControl shortcut={keys.comment} />
                </ViewerToolSlot>
              ) : null}
              <Hairline />
            </>
          )}
          {hasBoardReadout ? (
            <>
              <BoardReadout />
              <Hairline />
            </>
          ) : null}
          {is2dGeometry && hasBoardLayers ? (
            <>
              <BoardLayerChip />
              {onFlipBoard === undefined ? null : <BoardFlipControl onFlip={onFlipBoard} />}
              <Hairline />
            </>
          ) : null}
          <ViewerToolSlot {...slotProps('fit')}>
            <FitViewControl shortcut={keys.fitView} />
          </ViewerToolSlot>
          {/* A capability-gated host action such as AR; tablets in the desktop layout show it after Fullscreen (D12). */}
          {isMobile ? (
            <ViewerToolSlot {...slotProps('ar')}>{mobileAction}</ViewerToolSlot>
          ) : (
            <>
              <FullscreenViewControl />
              <ViewerToolSlot {...slotProps('ar')}>{mobileAction}</ViewerToolSlot>
            </>
          )}
          {capture === undefined ? null : (
            <>
              <Hairline />
              <ViewerToolSlot {...slotProps('capture')}>{capture}</ViewerToolSlot>
            </>
          )}
          <Hairline />
          <ViewerSettings
            side='top'
            align='end'
            kernelSettings={kernelSettings}
            operationTimeout={operationTimeout}
            frameRate={frameRate}
          />
          {actions === undefined ? null : (
            <>
              <Hairline />
              <ViewerToolSlot {...slotProps('actions')}>{actions}</ViewerToolSlot>
            </>
          )}
          {isMobile || hasDesktopOverflow ? (
            <>
              <Hairline />
              <MoreToolsControl overflow={overflow} />
            </>
          ) : null}
        </div>
      </div>
      {isMobile ? null : announcer}
    </div>
  );
  if (!isMobile) {
    return bar;
  }
  return (
    /* A phone's dock: the bar, then the toggle in the stage's bottom-right corner. The bar opens out of the corner
     beside it, and while closed it stays mounted (hidden), so a capture, an AR launch and the keys carry on. The corner
     is inset 16 px on both sides (the stage's 8 px and the dock's 8 px), so the toggle centres over a drawer header's
     Close below it, and the bar sits 4 px from the toggle, as the header's buttons sit from each other. Under 330 px the
     right inset is 12 px, so a 320 px phone's line keeps its four tools. */
    <div
      data-slot='viewer-controls-dock'
      className='pointer-events-none flex max-h-full min-h-0 w-full max-w-full min-w-0 items-end justify-end-safe gap-1 pr-2 pb-2 max-[329px]:pr-1'
    >
      {/* First in the tab order, so Tab from the toggle enters the tools it shows; drawn last, in the corner. */}
      <ViewerBarToggle isOpen={isOpen} barId={barId} onToggle={toggleOpen} />
      {bar}
      {/* Outside the bar, so a key's result is still spoken while the bar is closed. */}
      {announcer}
    </div>
  );
}
