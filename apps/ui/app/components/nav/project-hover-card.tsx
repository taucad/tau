import { Suspense, createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { ProjectListItem } from '@taucad/project-library/types/project-library.types';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@taucad/ui/components/hover-card';
import { Skeleton } from '@taucad/ui/components/skeleton';
import { lazyCode } from '@taucad/ui-core/lib/lazy-code';
import type { ProjectSidebarRow } from '#hooks/use-sidebar-status.js';

/** What the card shows of a listed project. */
export type ProjectHoverCardProject = Pick<ProjectListItem, 'id' | 'name' | 'lastActivityAt'> &
  Partial<Pick<ProjectListItem, 'description'>>;

/* The body, with the thumbnail read and the card cover, loads on the first hover, out of the sidebar's interactive tier. */
/* It is optional: if its code cannot load (offline before it was cached), the card stays empty rather than failing the page. */
const NoCardBody = (): React.ReactNode => undefined;
const ProjectHoverCardBody = lazyCode(async () => import('#components/nav/project-hover-card-body.js'), {
  fallback: NoCardBody,
});

/** The card opens as soon as the pointer reaches its row. */
const openDelayMilliseconds = 0;
/** Long enough to cross the gap between the row and the card without it closing. */
const closeDelayMilliseconds = 150;
/** The row ends 8 px inside the sidebar's edge (the group's `px-2`); the card starts 8 px past that edge. */
const sideOffsetPixels = 16;

/* Closes the card that is open, if any. One pointer opens one card: the next row's card opens at once, so it must end
 * the previous one, which would otherwise stay under it for the close delay. */
let closeOpenCard: (() => void) | undefined;

/**
 * A project row's hover card: a picture of the model and what is worth knowing at a glance, opened beside the sidebar
 * so it never covers the list. It is supplementary (the row, its link and its menus do everything), so it opens only
 * under a fine pointer, never while the row is renamed, and closes when the row is pressed, so it never sits over a
 * menu the press opens.
 *
 * The card's root goes around the row, and {@link ProjectHoverCardTrigger} around a wrapper element of the row's own,
 * so the row's context-menu trigger keeps its element to itself.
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
  /* A press (or a right-click) ends the card outright and keeps it shut until the pointer leaves the row, so it never
   * covers the menu the press opened, nor comes back when a hover timer started before the press fires; it opens
   * again only on a new hover. */
  const isPressed = useRef(false);
  const onPress = useCallback((pressed: boolean): void => {
    isPressed.current = pressed;
    if (pressed) {
      setIsOpen(false);
    }
  }, []);
  const close = useCallback((): void => {
    setIsOpen(false);
  }, []);
  const onOpenChange = useCallback(
    (open: boolean): void => {
      if (!open) {
        close();
      } else if (!isPressed.current) {
        if (closeOpenCard !== close) {
          closeOpenCard?.();
          closeOpenCard = close;
        }
        setIsOpen(true);
      }
    },
    [close],
  );
  useEffect(
    () => () => {
      if (closeOpenCard === close) {
        closeOpenCard = undefined;
      }
    },
    [close],
  );
  return (
    <HoverCard
      open={isOpen && !isDisabled}
      openDelay={openDelayMilliseconds}
      closeDelay={closeDelayMilliseconds}
      onOpenChange={onOpenChange}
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
 * It passes on any other prop and ref it is given, so it composes under another trigger too.
 *
 * @param properties - The anchor element, which takes the trigger's props and ref, and any outer trigger's props.
 * @returns The row as the card's trigger.
 */
export function ProjectHoverCardTrigger({
  children,
  onPointerDown,
  onPointerEnter,
  onPointerLeave,
  ...properties
}: React.ComponentProps<typeof HoverCardTrigger> & { readonly children: React.ReactElement }): React.JSX.Element {
  const setIsPressed = useContext(PressContext);
  return (
    <HoverCardTrigger
      {...properties}
      asChild
      onPointerEnter={(event) => {
        onPointerEnter?.(event);
        /* A new hover starts fresh: a leave the page never saw (a modal menu takes pointer events) cannot keep it shut. */
        setIsPressed(false);
      }}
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
