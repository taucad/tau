/**
 * The one-line sidebar row both projects and chats are built from (sidebar v2
 * D1, D7, D13, D15, D17).
 *
 * - The name runs to the row's edge and dissolves there (`fade-row`,
 *   `fade-label`, `fade-action` — the shared owner in `@taucad/ui` tokens).
 * - The actions sit absolutely over the dissolved tail, so revealing them never
 *   moves the name; fine pointers see them on hover or focus, coarse pointers
 *   always (I3). A project row instead reserves a slot for them at its end
 *   (`SidebarRowReservedActions`), so they never cover the chevron after its name.
 * - The row's sentence is its link's `aria-describedby` text, with an optional tooltip.
 * - A row being renamed carries the focus outline; the field inside draws none.
 */

import type { ComponentProps, ComponentType, ReactNode } from 'react';
import { useLayoutEffect, useRef } from 'react';
import { CircleAlert } from 'lucide-react';
import { MoreIcon } from '@taucad/ui/components/more-icon';
import { Link } from 'react-router';
import { Button } from '@taucad/ui/components/button';
import { Skeleton } from '@taucad/ui/components/skeleton';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@taucad/ui/components/context-menu';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@taucad/ui/components/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@taucad/ui/components/tooltip';
import { nestedActionVariants } from '@taucad/ui/components/nested-action.variants';
import { cn } from '@taucad/ui/utils/cn';
import { warmProjectWorkspace } from '#lib/project-workspace-warmup.js';

/*
 * `--fade-scrim-into` follows the row's own background, so the actions' scrim
 * matches it at rest (coarse pointers) and on hover, focus and active. An open
 * menu keeps the row lit (Rule 8): the actions menu through its trigger
 * (`has-trigger-open:`), the context menu through the row itself
 * (`trigger-open:`), which also draws the open ring, as every open trigger
 * does, a selected row included (the ⋯ draws its own).
 *
 * Under touch and at phone width the row takes the sidebar's row metrics (Rule
 * 11, OP25, OP40): a 40 px fill with a 12 px radius and the `sheet` row text on
 * a phone, a 36 px fill under a coarse pointer from `md` up.
 */
const rowClass = cn(
  'group/row fade-row flex h-7 w-full min-w-0 items-center gap-1 rounded-md pr-0.5 pl-0.5 text-sm text-sidebar-foreground [--fade-scrim-into:var(--sidebar-background)] focus-within:bg-sidebar-accent focus-within:[--fade-scrim-into:var(--sidebar-accent)] hover:bg-sidebar-accent hover:[--fade-scrim-into:var(--sidebar-accent)] data-[active=true]:bg-sidebar-accent data-[active=true]:[--fade-scrim-into:var(--sidebar-accent)] has-trigger-open:bg-sidebar-accent has-trigger-open:[--fade-scrim-into:var(--sidebar-accent)] trigger-open:bg-sidebar-accent trigger-open:inset-ring-[1.5px] trigger-open:inset-ring-(--trigger-open-ring) trigger-open:[--fade-scrim-into:var(--sidebar-accent)] pointer-coarse:[--fade-label-size:var(--fade-label-size-actions)]',
  'max-md:h-10 max-md:gap-px max-md:rounded-[calc(var(--spacing)*3)] max-md:pl-px max-md:text-(length:--text-row) max-md:leading-(--text-row--line-height)',
  'md:pointer-coarse:h-9 md:pointer-coarse:rounded-[calc(var(--spacing)*3)] md:pointer-coarse:pl-1',
);

/**
 * The row's class. Renaming moves the focus outline onto the row (D17): the
 * editor owns focus while it is mounted, and a field the editor focuses itself
 * does not reliably report `:focus-visible`.
 *
 * @param isEditing - Whether the row's name is being edited.
 * @returns The row's class.
 * @public
 */
export const sidebarRowClass = (isEditing: boolean): string => cn(rowClass, isEditing && 'focus-outline');

/** The inline editor inside a renamed row: no Save button, no outline of its own. @public */
export const sidebarRowEditorClass =
  'h-7 min-w-0 flex-1 [&_[data-slot=input]]:h-7 [&_[data-slot=input]]:focus-visible:outline-none [&_[data-slot=save-button]]:hidden';

/**
 * A 24 px icon control inside a row. At phone width it is a `control` box that draws nothing at rest, its glyph 16 px
 * (an 18 px ⋯ through {@link SidebarRowMenuButton}), with a 44 px target; from `md` up under a coarse pointer it is a
 * 36 px box the row's height, reaching 4 px all round to a 44 px target (Rule 1, OP25, OP40). @public
 */
export const sidebarRowButtonClass = nestedActionVariants({
  className:
    'size-6 shrink-0 text-muted-foreground max-md:size-(--control-size) max-md:[--touch-reach-block:calc(var(--spacing)*1)] max-md:[--touch-reach-inline:calc(var(--spacing)*1)] md:pointer-coarse:size-9 md:pointer-coarse:rounded-[calc(var(--spacing)*3)] md:pointer-coarse:touch-reach-1',
});

/** The classes that show a row's actions only once the row is reached (I3). */
const revealOnReach =
  'hidden group-focus-within/row:flex group-hover/row:flex has-trigger-open:flex pointer-coarse:flex';

/**
 * The classes that hide a row's resting status once the row is reached, so its actions take the same place.
 * Coarse pointers show the actions at rest, so they keep the status beside them.
 */
const hideOnReach =
  'flex pointer-fine:group-focus-within/row:hidden pointer-fine:group-hover/row:hidden pointer-fine:group-has-trigger-open/row:hidden';

/**
 * The actions slot, over the dissolved tail of the name (D13, D15).
 *
 * A row's standing status (a project's sync exception) sits in the same slot and stays shown at rest; the actions
 * join it once the row is reached. With `shouldReplaceStatus`, a status (a chat's mark) instead gives its place to the
 * actions once the row is reached, as a chat list's trailing dot gives way to its More button. Either way the slot
 * is over the name, so nothing it shows moves the name.
 *
 * @param props - The row's controls, its standing status, if any, and whether the actions replace it.
 * @returns The slot.
 * @public
 */
export function SidebarRowActions({
  children,
  status,
  shouldReplaceStatus = false,
}: {
  readonly children: ReactNode;
  readonly status?: ReactNode;
  /** The actions take the status's place once the row is reached, instead of joining it. */
  readonly shouldReplaceStatus?: boolean;
}): React.JSX.Element {
  /* An action is not the row: its clicks — and those of a menu it opens, which
   * bubble back through the portal — never select, open or rename the row. */
  const stop = (event: React.SyntheticEvent): void => {
    event.stopPropagation();
  };
  const hasStatus = status !== undefined && status !== null && status !== false;
  return (
    /* An open menu moves focus into its portal and the pointer off the row; the
     * slot stays shown so the menu keeps an anchor instead of jumping to (0,0). */
    <span
      data-slot='row-actions'
      className={cn(
        'fade-action absolute inset-y-0 right-0.5 items-center gap-1 rounded-r-md bg-(--fade-scrim-into) max-md:right-1 max-md:rounded-r-[calc(var(--spacing)*3)]',
        /* Under a coarse pointer the actions always show, so they take their place in the row: the name's link ends
           4 px before them, where their target starts, and a tap on either reaches only it (Rule 1). */
        'pointer-coarse:relative pointer-coarse:right-0 pointer-coarse:shrink-0 max-md:pointer-coarse:pl-[3px]',
        hasStatus ? 'flex' : revealOnReach,
      )}
      onClick={stop}
      onDoubleClick={stop}
    >
      {hasStatus && shouldReplaceStatus ? <span className={cn('items-center', hideOnReach)}>{status}</span> : null}
      {hasStatus && !shouldReplaceStatus ? status : null}
      {/* One wrapper either way, so a status coming or going never remounts the actions. Neighbouring actions keep
          4 px apart, so a pointer aimed at one does not land on the next. */}
      <span className={cn('items-center gap-1', hasStatus ? revealOnReach : 'flex')}>{children}</span>
    </span>
  );
}

/**
 * A row's actions in a slot reserved at its end, for a row whose name is followed by a control the actions must never
 * cover (a project's chevron; blueprint Q10, amending D15's "never reserves a gutter" for project rows).
 *
 * Under a fine pointer the slot is 52 px, two 24 px controls 4 px apart, whether or not they show, so nothing in the
 * row moves when it is reached. Its last 24 px is the status column at rest (`mark`), which gives way to the actions
 * once the row is reached (D13). A `standing` status (a sync exception) is a control, so it stays shown, one column
 * in from the slot. With `isMarkHeld` (a loading route) the mark keeps the slot under the pointer and the actions
 * wait. Under a coarse pointer the actions always show and the slot is as wide as what it holds.
 *
 * @param props - The row's controls, its resting mark and standing status, if any, and whether the mark is held.
 * @returns The slot.
 * @public
 */
export function SidebarRowReservedActions({
  children,
  mark,
  standing,
  isMarkHeld = false,
}: {
  readonly children: ReactNode;
  readonly mark?: ReactNode;
  readonly standing?: ReactNode;
  readonly isMarkHeld?: boolean;
}): React.JSX.Element {
  const stop = (event: React.SyntheticEvent): void => {
    event.stopPropagation();
  };
  const hasMark = mark !== undefined && mark !== null && mark !== false;
  return (
    <span
      data-slot='row-actions'
      className='relative z-1 flex h-full shrink-0 items-center gap-1'
      onClick={stop}
      onDoubleClick={stop}
    >
      {standing}
      <span data-slot='row-end' className='flex h-full items-center justify-end pointer-fine:w-13'>
        {hasMark ? <span className={cn('items-center', isMarkHeld ? 'flex' : hideOnReach)}>{mark}</span> : null}
        <span className={cn('items-center gap-1', isMarkHeld ? 'hidden' : revealOnReach)}>{children}</span>
      </span>
    </span>
  );
}

type SidebarRowMenuItemProps = Pick<
  ComponentProps<typeof DropdownMenuItem>,
  'aria-label' | 'children' | 'disabled' | 'onSelect' | 'variant'
>;

/** The menu parts a row's items are written against, so one list serves both menus. @public */
export type SidebarRowMenuParts = {
  readonly Item: ComponentType<SidebarRowMenuItemProps>;
  readonly Separator: ComponentType;
};

/** A row's menu items, rendered into the actions menu and the context menu alike. @public */
export type SidebarRowMenuItems = (parts: SidebarRowMenuParts) => ReactNode;

const dropdownParts: SidebarRowMenuParts = { Item: DropdownMenuItem, Separator: DropdownMenuSeparator };
const contextParts: SidebarRowMenuParts = { Item: ContextMenuItem, Separator: ContextMenuSeparator };

/**
 * The row's menu, on right-click (or long press) anywhere on the row as well as
 * on its actions button — the file tree's two ways in.
 *
 * @param props - The row, its items, and whether the menu is available.
 * @returns The row, wrapped.
 * @public
 */
export function SidebarRowContextMenu({
  items,
  isDisabled,
  className,
  children,
}: {
  readonly items: SidebarRowMenuItems;
  /** A row being renamed keeps the field's own context menu. */
  readonly isDisabled: boolean;
  readonly className: string;
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild disabled={isDisabled}>
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent className={className}>{items(contextParts)}</ContextMenuContent>
    </ContextMenu>
  );
}

/**
 * The row's actions button and its menu.
 *
 * @param props - The row's name, its items, where the menu opens, and whether a phone opens it in a drawer.
 * @returns The button and its menu.
 * @public
 */
export function SidebarRowMenuButton({
  name,
  items,
  className,
  side = 'right',
  align = 'start',
  isResponsive = false,
}: {
  readonly name: string;
  readonly items: SidebarRowMenuItems;
  readonly className: string;
  readonly side?: ComponentProps<typeof DropdownMenuContent>['side'];
  readonly align?: ComponentProps<typeof DropdownMenuContent>['align'];
  /**
   * Open the items in a bottom drawer on a phone, as touch rows, as the sidebar's rows do.
   */
  readonly isResponsive?: boolean;
}): React.JSX.Element {
  return (
    <DropdownMenu isResponsive={isResponsive}>
      <DropdownMenuTrigger asChild>
        <Button
          type='button'
          variant='ghost'
          size='icon'
          className={sidebarRowButtonClass}
          aria-label={`More actions for ${name}`}
        >
          <MoreIcon aria-hidden className='size-3.5 max-md:size-4.5' />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent drawerTitle={name} side={side} align={align} className={className}>
        {items(dropdownParts)}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Whether this engine can tell overflow from `fade-label`'s own scroll timeline, so no measuring is needed. */
function hasScrollTimeline(): boolean {
  return (
    typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('animation-timeline', 'scroll()')
  );
}

/**
 * The row's name link, with an accessible sentence and optional tooltip.
 *
 * A pending route only sets `aria-busy` here; its spinner belongs to the row's
 * status slot (`StatusMark`), so loading never moves the name.
 *
 * @param props - The link's target and state, the name, and the sentence.
 * @returns The link, its description and optional tooltip.
 * @public
 */
export function SidebarRowLink({
  to,
  name,
  sentence,
  descriptionId,
  isActive,
  isPending,
  hasTooltip = true,
  onClick,
  state,
  isStretched = false,
  className,
  labelClassName = 'fade-label flex-1',
}: {
  readonly to: string;
  readonly name: string;
  readonly sentence: string | undefined;
  readonly descriptionId: string;
  readonly isActive: boolean;
  readonly isPending: boolean;
  readonly hasTooltip?: boolean;
  readonly onClick?: () => void;
  readonly state?: { readonly openChat: true };
  /**
   * The link hugs its name and reaches over the rest of its nearest positioned ancestor through a stretched
   * `::after`, so a click anywhere there but on a control opens it. The controls beside it stack above it.
   */
  readonly isStretched?: boolean;
  /** Classes added to the link. */
  readonly className?: string;
  /** The name's classes, in place of the default that fills the link and dissolves at its end. */
  readonly labelClassName?: string;
}): React.JSX.Element {
  const labelRef = useRef<HTMLSpanElement>(null);
  /* Where scroll-driven animations are missing (Firefox), mark a name that fits as `data-overflow="false"`, so it
     is drawn whole there as everywhere else and only an overflowing name dissolves; a new name that changes the
     label's width is measured again by the observer. Other engines leave it to CSS. */
  useLayoutEffect(() => {
    const label = labelRef.current;
    if (!label || hasScrollTimeline()) {
      return undefined;
    }
    const measure = (): void => {
      label.dataset['overflow'] = String(label.scrollWidth > label.clientWidth);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      return undefined;
    }
    const observer = new ResizeObserver(measure);
    observer.observe(label);
    return () => {
      observer.disconnect();
    };
  }, []);
  const link = (
    <Link
      to={to}
      state={state}
      aria-current={isActive ? 'page' : undefined}
      aria-busy={isPending}
      aria-describedby={sentence === undefined ? undefined : descriptionId}
      /* Under touch the name's link reaches half the row gap above and below, to the 44 px pitch (Rule 1, Rule 11). A
         stretched link instead covers its whole region, which already spans the row. */
      className={cn(
        'flex h-full min-w-0 items-center rounded-sm outline-hidden focus-visible:focus-outline',
        isStretched
          ? 'after:absolute after:inset-0'
          : 'touch-target flex-1 max-md:[--touch-reach-block:calc(var(--spacing)*0.5)] md:pointer-coarse:[--touch-reach-block:calc(var(--spacing)*1)]',
        className,
      )}
      /* Warm the project shell on navigation intent; source panes load their editor when mounted. */
      onPointerEnter={warmProjectWorkspace}
      onPointerDown={warmProjectWorkspace}
      onFocus={warmProjectWorkspace}
      onClick={onClick}
    >
      <span ref={labelRef} className={labelClassName}>
        {name}
      </span>
    </Link>
  );
  if (sentence === undefined) {
    return link;
  }
  return (
    <>
      {hasTooltip ? (
        <Tooltip>
          <TooltipTrigger asChild>{link}</TooltipTrigger>
          <TooltipContent side='right'>{sentence}</TooltipContent>
        </Tooltip>
      ) : (
        link
      )}
      <span id={descriptionId} className='sr-only'>
        {sentence}
      </span>
    </>
  );
}

/**
 * A list load failure, including a failure while previous rows remain visible (D6, D18).
 *
 * Metadata owners can supply an explicit Retry action. Other lists retain their
 * query's automatic recovery when the window regains focus or source files change.
 * Failed runs are retried from the chat, where `continueChat` owns recovery.
 *
 * @param props - What failed to load and its optional metadata recovery action.
 * @returns The row's content.
 * @public
 */
export function SidebarFailureRow({
  what,
  onRetry,
}: {
  readonly what: string;
  readonly onRetry?: () => void;
}): React.JSX.Element {
  return (
    <div
      data-slot='failure-row'
      className='flex h-7 w-full min-w-0 items-center gap-1 pr-0.5 pl-0.5 text-sm text-muted-foreground'
    >
      <span className='flex size-6 shrink-0 items-center justify-center'>
        <CircleAlert aria-hidden className='size-3.5 shrink-0 text-feature' />
      </span>
      <span className='fade-label flex-1'>{`Couldn't load ${what}`}</span>
      {onRetry ? (
        <Button type='button' variant='ghost' size='xs' aria-label={`Retry loading ${what}`} onClick={onRetry}>
          Retry
        </Button>
      ) : (
        <span className='sr-only'>Tau tries again when you return to this window.</span>
      )}
    </div>
  );
}

/**
 * One loading row: a bar that sits exactly where the real row's name starts.
 *
 * @param props - The row's class, for a list whose names start elsewhere.
 * @returns The row's content.
 * @public
 */
export function SidebarRowSkeleton({ className }: { readonly className?: string }): React.JSX.Element {
  return (
    <div className={cn('flex h-7 items-center pr-2 pl-7.5', className)}>
      <Skeleton className='h-3.5 flex-1' />
    </div>
  );
}
