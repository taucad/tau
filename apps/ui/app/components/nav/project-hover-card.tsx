import { Suspense, createContext, useCallback, useContext, useState } from 'react';
import type { ProjectListItem } from '@taucad/project-library/types/project-library.types';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@taucad/ui/components/hover-card';
import { Skeleton } from '@taucad/ui/components/skeleton';
import { lazyCode } from '@taucad/ui-core/lib/lazy-code';
import type { ProjectSidebarRow } from '#hooks/use-sidebar-status.js';

/** What the card shows of a listed project. */
export type ProjectHoverCardProject = Pick<ProjectListItem, 'id' | 'name' | 'lastActivityAt'> &
  Partial<Pick<ProjectListItem, 'description'>>;

/* The body, with the thumbnail read and the card cover, loads on the first hover, out of the sidebar's interactive tier. */
const ProjectHoverCardBody = lazyCode(async () => import('#components/nav/project-hover-card-body.js'));

/** How long the pointer rests on a row before its card opens: the list's own tooltip delay. */
const openDelayMilliseconds = 500;
/** Long enough to cross the gap between the row and the card without it closing. */
const closeDelayMilliseconds = 150;
/** The row ends 8 px inside the sidebar's edge (the group's `px-2`); the card starts 8 px past that edge. */
const sideOffsetPixels = 16;

/**
 * A project row's hover card: a picture of the model and what is worth knowing at a glance, opened beside the sidebar
 * so it never covers the list. It is supplementary (the row, its link and its menus do everything), so it opens only
 * under a fine pointer, never while the row is renamed, and closes when the row is pressed, so it never sits over a
 * menu the press opens.
 *
 * The card's root goes around the row's context menu, and {@link ProjectHoverCardTrigger} around the row element
 * inside it, since the context menu's trigger takes that element too.
 *
 * @param properties - The project, its sidebar row, whether the card is off, and the subtree holding the trigger.
 * @returns The subtree, and the card.
 */
export function ProjectHoverCard({
  project,
  row,
  isDisabled,
  children,
}: {
  readonly project: ProjectHoverCardProject;
  readonly row: ProjectSidebarRow;
  readonly isDisabled: boolean;
  /** The subtree that holds the {@link ProjectHoverCardTrigger}. */
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const [isOpen, setIsOpen] = useState(false);
  /* A press closes the card until the pointer leaves the row, so a menu the press opens is never under it. */
  const [isPressed, setIsPressed] = useState(false);
  /* A press (or a right-click) ends the card outright, so it does not come back when the pointer moves on to the
   * menu it opened; it can open again only on a new hover. */
  const onPress = useCallback((pressed: boolean): void => {
    setIsPressed(pressed);
    if (pressed) {
      setIsOpen(false);
    }
  }, []);
  return (
    <HoverCard
      open={isOpen && !isDisabled && !isPressed}
      openDelay={openDelayMilliseconds}
      closeDelay={closeDelayMilliseconds}
      onOpenChange={setIsOpen}
    >
      <PressContext.Provider value={onPress}>{children}</PressContext.Provider>
      <HoverCardContent
        data-slot='project-hover-card'
        side='right'
        align='start'
        sideOffset={sideOffsetPixels}
        alignOffset={-4}
        className='w-72 overflow-hidden p-0 max-md:hidden pointer-coarse:hidden'
      >
        <Suspense fallback={<Skeleton aria-hidden className='aspect-16/10 w-full rounded-none' />}>
          <ProjectHoverCardBody project={project} row={row} />
        </Suspense>
      </HoverCardContent>
    </HoverCard>
  );
}

const PressContext = createContext<(isPressed: boolean) => void>(() => undefined);

/**
 * The element the card is anchored to: the project row. A press closes the card until the pointer leaves the row.
 * It sits inside the row's context-menu trigger, so it passes on every prop and the ref that trigger gives it.
 *
 * @param properties - The row element, which takes both triggers' props and ref, and the context menu's props.
 * @returns The row as the card's trigger.
 */
export function ProjectHoverCardTrigger({
  children,
  onPointerDown,
  onPointerLeave,
  ...properties
}: React.ComponentProps<typeof HoverCardTrigger> & { readonly children: React.ReactElement }): React.JSX.Element {
  const setIsPressed = useContext(PressContext);
  return (
    <HoverCardTrigger
      {...properties}
      asChild
      onPointerDown={(event) => {
        onPointerDown?.(event);
        setIsPressed(true);
      }}
      onPointerLeave={(event) => {
        onPointerLeave?.(event);
        setIsPressed(false);
      }}
    >
      {children}
    </HoverCardTrigger>
  );
}
