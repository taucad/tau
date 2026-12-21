import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { FlipHorizontal } from 'lucide-react';
import { Button } from '@taucad/ui/components/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@taucad/ui/components/tooltip';
import { KeyShortcut } from '@taucad/ui/components/key-shortcut';
import { cn } from '@taucad/ui/utils/cn';
import { selectCameraViewDirection } from '#graphics/graphics-camera.js';
import { useCameraRig, useGraphics, useGraphicsSelector } from '#hooks/use-graphics.jsx';

/**
 * A tool the viewer bar moved into its ⋯ "More tools" drawer, as the drawer lists it. When it is the only one, the bar
 * draws it as its own button in place of ⋯, so the row also carries what that button shows.
 *
 * @public
 */
export type ViewerToolRow = Readonly<{
  /** The tool's name, the row's label. */
  name: string;
  icon: React.ReactNode;
  /** A toggle's state; `undefined` for an action. */
  isActive?: boolean;
  /** The tool cannot run now (no model yet, or busy). */
  isDisabled?: boolean;
  /** The tool's work is in flight (`aria-busy`). */
  isBusy?: boolean;
  /** The button's tooltip; defaults to `name`. */
  tooltip?: React.ReactNode;
  /** The formatted shortcut the button's tooltip shows. */
  shortcut?: string;
  /** Runs the tool, as a press on its button does. */
  onSelect: () => void;
}>;

type OverflowListener = () => void;

/**
 * The rows of the tools the bar moved into its ⋯ drawer. A tool in an overflowed slot stays mounted, so its own state
 * (a capture in flight, an AR session) lives on; it renders no button and lists its row here instead.
 *
 * @public
 */
export type ViewerToolOverflow = Readonly<{
  set: (tool: string, row: ViewerToolRow) => void;
  remove: (tool: string) => void;
  subscribe: (listener: OverflowListener) => () => void;
  /** The overflowed slots' tools, in line order; a new array only when the list or what a row shows changes. */
  tools: () => readonly string[];
  /** A row as it is now: its handler stays current without a re-render. */
  get: (tool: string) => ViewerToolRow | undefined;
  /**
   * The ⋯ trigger, or the one overflowed tool's button drawn in its place, which a tool's own popover (AR's failure)
   * anchors to while the tool is overflowed.
   */
  // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- required by React
  anchorRef: React.RefObject<HTMLButtonElement | null>;
}>;

/** Whether a row shows the same: its glyph and tooltip count, since a lone row is drawn as a button that shows them. */
const sameRow = (a: ViewerToolRow | undefined, b: ViewerToolRow): boolean =>
  a !== undefined &&
  a.name === b.name &&
  a.isActive === b.isActive &&
  a.isDisabled === b.isDisabled &&
  a.isBusy === b.isBusy &&
  a.icon === b.icon &&
  a.tooltip === b.tooltip &&
  a.shortcut === b.shortcut;

/**
 * Creates the store of overflowed tool rows. Rows are listed in the order of `order`.
 *
 * @param order - The slot tools in line order.
 * @returns The store.
 * @public
 */
export const createViewerToolOverflow = (order: readonly string[]): ViewerToolOverflow => {
  const entries = new Map<string, ViewerToolRow>();
  const listeners = new Set<OverflowListener>();
  let snapshot: readonly string[] = [];
  const rank = (tool: string): number => {
    const index = order.indexOf(tool);
    return index === -1 ? order.length : index;
  };
  const publish = (): void => {
    snapshot = [...entries.keys()].toSorted((a, b) => rank(a) - rank(b));
    for (const listener of listeners) {
      listener();
    }
  };
  return {
    set(tool, row) {
      const changed = !sameRow(entries.get(tool), row);
      entries.set(tool, row);
      if (changed) {
        publish();
      }
    },
    remove(tool) {
      if (entries.delete(tool)) {
        publish();
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    tools: () => snapshot,
    get: (tool) => entries.get(tool),
    anchorRef: { current: null },
  };
};

/**
 * Reads the overflowed rows of a store, re-rendering when the list or what a row shows changes.
 *
 * @param overflow - The bar's store.
 * @returns The rows, in line order.
 * @public
 */
export const useViewerToolOverflowRows = (
  overflow: ViewerToolOverflow,
): ReadonlyArray<Readonly<{ tool: string; row: ViewerToolRow }>> => {
  const tools = useSyncExternalStore(overflow.subscribe, overflow.tools, overflow.tools);
  return tools.flatMap((tool) => {
    const row = overflow.get(tool);
    return row === undefined ? [] : [{ tool, row }];
  });
};

type ViewerToolSlotState = Readonly<{ tool: string; isOverflowed: boolean; overflow: ViewerToolOverflow }>;

const viewerToolSlotContext = createContext<ViewerToolSlotState | undefined>(undefined);

/**
 * One place in the viewer bar's line. A tool inside an overflowed slot lists itself in the ⋯ drawer instead of
 * drawing its button.
 *
 * @param props - The slot's tool name, whether it is overflowed, the bar's store and the tool.
 * @returns The provider.
 * @public
 */
export function ViewerToolSlot({
  tool,
  isOverflowed,
  overflow,
  children,
}: Readonly<{
  tool: string;
  isOverflowed: boolean;
  overflow: ViewerToolOverflow;
  children?: React.ReactNode;
}>): React.JSX.Element {
  const state = useMemo(() => ({ tool, isOverflowed, overflow }), [tool, isOverflowed, overflow]);
  return <viewerToolSlotContext.Provider value={state}>{children}</viewerToolSlotContext.Provider>;
}

/**
 * Where a viewer tool is drawn: in the bar's line, or as a row of its ⋯ "More tools" drawer.
 *
 * @returns Whether the tool is overflowed, and the ⋯ trigger its own popovers anchor to then.
 * @public
 */
export const useViewerToolPlacement = (): Readonly<{
  isOverflowed: boolean;
  // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- required by React
  anchorRef: React.RefObject<HTMLButtonElement | null> | undefined;
}> => {
  const slot = useContext(viewerToolSlotContext);
  return { isOverflowed: slot?.isOverflowed === true, anchorRef: slot?.overflow.anchorRef };
};

/**
 * Lists a tool in the ⋯ drawer while its slot is overflowed.
 *
 * @param row - What the row shows and does; `undefined` to list nothing.
 */
const useOverflowRow = (row: ViewerToolRow | undefined): boolean => {
  const slot = useContext(viewerToolSlotContext);
  const isOverflowed = slot?.isOverflowed === true && row !== undefined;
  const onSelectRef = useRef(row?.onSelect);
  useLayoutEffect(() => {
    onSelectRef.current = row?.onSelect;
  });
  const name = row?.name;
  const isActive = row?.isActive;
  const isDisabled = row?.isDisabled;
  const isBusy = row?.isBusy;
  const icon = row?.icon;
  const tooltip = row?.tooltip;
  const shortcut = row?.shortcut;
  useLayoutEffect(() => {
    if (!slot || !isOverflowed || name === undefined) {
      return;
    }
    slot.overflow.set(slot.tool, {
      name,
      icon,
      isActive,
      isDisabled,
      isBusy,
      tooltip,
      shortcut,
      onSelect: () => {
        onSelectRef.current?.();
      },
    });
  });
  useLayoutEffect(() => {
    if (!slot || !isOverflowed) {
      return;
    }
    const { overflow, tool } = slot;
    return () => {
      overflow.remove(tool);
    };
  }, [slot, isOverflowed]);
  return isOverflowed;
};

/**
 * Props for {@link ViewerToolButton}.
 *
 * @public
 */
export type ViewerToolButtonProps = Readonly<{
  /** The fixed accessible name, and the row's label in the ⋯ drawer. */
  name: string;
  icon: React.ReactNode;
  /** The tooltip; defaults to `name`. */
  tooltip?: React.ReactNode;
  /** The formatted shortcut the tooltip shows. */
  shortcut?: string;
  /** A toggle's state (`aria-pressed`); leave it out for an action. */
  isActive?: boolean;
  /** Unavailable: announced with `aria-disabled`, and the press does nothing. */
  isDisabled?: boolean;
  isBusy?: boolean;
  onSelect: () => void;
  ref?: React.Ref<HTMLButtonElement>;
  className?: string;
  /** Shown beside the glyph in a wide desktop pane. */
  label?: string;
  /** The tool's name for its running row (`data-tool`). */
  tool?: string;
}>;

/**
 * One tool of the viewer bar (WP8): a ghost icon button on the `toolbar` surface, 36 px at phone width with a 44 px hit
 * area from the bar's gap, filled while active. In a slot the bar has moved into its ⋯ drawer it draws nothing and
 * lists itself as a row there, so the tool stays mounted. Hosts use it for their own bar tools (Capture, AR).
 *
 * @param props - The tool's name, glyph, state and action.
 * @returns The button, or nothing while overflowed.
 * @public
 */
export function ViewerToolButton({
  name,
  icon,
  tooltip,
  shortcut,
  isActive,
  isDisabled = false,
  isBusy,
  onSelect,
  ref,
  className,
  label,
  tool,
}: ViewerToolButtonProps): React.JSX.Element | undefined {
  const isOverflowed = useOverflowRow({ name, icon, isActive, isDisabled, isBusy, tooltip, shortcut, onSelect });
  if (isOverflowed) {
    return undefined;
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          ref={ref}
          variant='ghost'
          size='icon-dense'
          surface='toolbar'
          shape='round'
          aria-label={name}
          aria-pressed={isActive}
          aria-busy={isBusy}
          aria-disabled={isDisabled}
          data-active={isActive}
          data-tool={tool}
          className={cn(
            'data-[active=true]:bg-accent data-[active=true]:[&_svg]:text-viewer-tool-active',
            label !== undefined && 'gap-1 text-xs md:viewer-lg:w-auto md:viewer-lg:px-2',
            className,
          )}
          onClick={isDisabled ? undefined : onSelect}
        >
          {icon}
          {label === undefined ? null : <span className='hidden md:viewer-lg:inline'>{label}</span>}
        </Button>
      </TooltipTrigger>
      <TooltipContent>
        {tooltip ?? name}
        {shortcut ? (
          <KeyShortcut variant='tooltip' className='ml-1'>
            {shortcut}
          </KeyShortcut>
        ) : null}
      </TooltipContent>
    </Tooltip>
  );
}

type ToolToggleProps = Readonly<{
  /** Names this toggle (`data-tool`) after the tool whose row it opens (`data-tool-bar`). */
  tool: 'section' | 'measure' | 'comment';
  /** The fixed accessible name. */
  name: string;
  /** The visible label, shown from 520 px of viewer width. */
  label: string;
  icon: React.ReactNode;
  isActive: boolean;
  /** The requested tool is preparing its interaction surface; cancellation remains available. */
  isBusy?: boolean;
  /** The formatted shortcut the tooltip shows. */
  shortcut?: string;
  /**
   * Whether there is something for the tool to work on; by default, a displayed model. A board drawing passes its own
   * answer, as it measures without a 3D model (charter D16).
   */
  isAvailable?: boolean;
  onToggle: () => void;
}>;

/**
 * A tool's toggle in the viewer bar: a glyph, a label that gives way to the glyph below 520 px of viewer width (and on
 * a phone), a fixed name and `aria-pressed`. While the tool runs, its glyph turns teal on the accent surface.
 * @public
 */
export function ToolToggle({
  tool,
  name,
  label,
  icon,
  isActive,
  isBusy,
  shortcut,
  isAvailable,
  onToggle,
}: ToolToggleProps): React.JSX.Element | undefined {
  const hasGeometry = useGraphicsSelector((state) => state.context.geometryRadius > 0);
  const unavailable = !(isAvailable ?? hasGeometry) && !isActive;
  return (
    <ViewerToolButton
      tool={tool}
      name={name}
      label={label}
      icon={icon}
      isActive={isActive}
      isBusy={isBusy}
      isDisabled={unavailable}
      shortcut={shortcut}
      tooltip={unavailable ? 'Available when a model is displayed' : isActive ? `Stop ${label.toLowerCase()}` : name}
      onSelect={onToggle}
    />
  );
}

type SectionViewControlProps = Readonly<{
  /** The formatted shortcut the tooltip shows. */
  shortcut?: string;
  /** Runs once the toggle has started the section and its row is on screen. */
  onStart?: () => void;
}>;

/**
 * Starts and stops the section view. A first cut removes the side of the model facing the camera.
 *
 * @public
 */
export function SectionViewControl({ shortcut, onStart }: SectionViewControlProps): React.JSX.Element {
  const graphicsRef = useGraphics();
  const cameraRig = useCameraRig();
  const isSectionViewActive = useGraphicsSelector((state) => state.context.isSectionViewActive);

  const handleToggle = useCallback(() => {
    // Synchronous, so the section row exists when `onStart` moves focus into it.
    flushSync(() => {
      graphicsRef.send({
        type: 'setSectionViewActive',
        payload: !isSectionViewActive,
        viewDirection: selectCameraViewDirection(cameraRig.actorRef),
      });
    });
    if (!isSectionViewActive) {
      onStart?.();
    }
  }, [cameraRig, graphicsRef, isSectionViewActive, onStart]);

  return (
    <ToolToggle
      tool='section'
      name='Section view'
      label='Section'
      icon={<FlipHorizontal className='size-4' />}
      isActive={isSectionViewActive}
      shortcut={shortcut}
      onToggle={handleToggle}
    />
  );
}
