import { createContext, useContext, useMemo, useState } from 'react';
import { Clock, FileCode, MessageSquare } from 'lucide-react';
import type { ProjectListItem } from '@taucad/project-library/types/project-library.types';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@taucad/ui/components/hover-card';
import { cn } from '@taucad/ui/utils/cn';
import { formatRelativeTime } from '@taucad/ui-core/utils/date.utils';
import { ProjectCardMedia } from '#components/project-card.js';
import { useProjectThumbnail } from '#hooks/use-project-thumbnail.js';
import { useChatRecords } from '#hooks/use-chat-records.js';
import { pluralize, selectProjectFacts } from '#hooks/use-sidebar-status.js';
import type { ProjectSidebarRow } from '#hooks/use-sidebar-status.js';

/** What the card shows of a listed project. */
export type ProjectHoverCardProject = Pick<ProjectListItem, 'id' | 'projectId' | 'name' | 'lastActivityAt'> &
  Partial<Pick<ProjectListItem, 'description' | 'assets' | 'tags'>>;

/** How long the pointer rests on a row before its card opens: the list's own tooltip delay. */
const openDelayMilliseconds = 500;
/** Long enough to cross the gap between the row and the card without it closing. */
const closeDelayMilliseconds = 150;
/** The row ends 8 px inside the sidebar's edge (the group's `px-2`); the card starts 8 px past that edge. */
const sideOffsetPixels = 16;
const maxTags = 3;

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
  return (
    <HoverCard
      open={isOpen && !isDisabled && !isPressed}
      openDelay={openDelayMilliseconds}
      closeDelay={closeDelayMilliseconds}
      onOpenChange={setIsOpen}
    >
      <PressContext.Provider value={setIsPressed}>{children}</PressContext.Provider>
      <HoverCardContent
        data-slot='project-hover-card'
        side='right'
        align='start'
        sideOffset={sideOffsetPixels}
        alignOffset={-4}
        className='w-72 overflow-hidden p-0 max-md:hidden pointer-coarse:hidden'
      >
        <ProjectHoverCardBody project={project} row={row} />
      </HoverCardContent>
    </HoverCard>
  );
}

const PressContext = createContext<(isPressed: boolean) => void>(() => undefined);

/**
 * The element the card is anchored to: the project row. A press closes the card until the pointer leaves the row.
 *
 * @param properties - The row element, which takes the trigger's props and ref.
 * @returns The row as the card's trigger.
 */
export function ProjectHoverCardTrigger({ children }: { readonly children: React.ReactElement }): React.JSX.Element {
  const setIsPressed = useContext(PressContext);
  return (
    <HoverCardTrigger
      asChild
      onPointerDown={() => {
        setIsPressed(true);
      }}
      onPointerLeave={() => {
        setIsPressed(false);
      }}
    >
      {children}
    </HoverCardTrigger>
  );
}

/* Mounted only while the card is open, so a closed card reads no thumbnail and no chats. */
function ProjectHoverCardBody({
  project,
  row,
}: {
  readonly project: ProjectHoverCardProject;
  readonly row: ProjectSidebarRow;
}): React.JSX.Element {
  const thumbnail = useProjectThumbnail(project.id);
  const copy = useMemo(
    () => ({ workingCopyId: project.id, projectId: project.projectId }),
    [project.id, project.projectId],
  );
  const { chats, isLoading: isLoadingChats } = useChatRecords(copy);
  const chatCount = chats.filter((chat) => chat.deletedAt === undefined && chat.purgedAt === undefined).length;
  const isOpen = row.glyph !== 'none';
  const { sentence } = selectProjectFacts(row, false);
  const entryPath = project.assets?.main?.entryPath;
  const description = project.description?.trim();
  const tags = project.tags?.slice(0, maxTags) ?? [];
  const isThumbnailPending = thumbnail.status === 'registering' || thumbnail.status === 'pending';

  return (
    <div className='flex flex-col'>
      <div className='relative aspect-16/10 w-full border-b'>
        <ProjectCardMedia shouldFill thumbnailSource={thumbnail.url} isThumbnailPending={isThumbnailPending} />
      </div>
      <div className='flex flex-col gap-2 p-3'>
        <div className='flex flex-col gap-0.5'>
          <p className='line-clamp-2 text-sm font-medium'>{project.name}</p>
          {description ? <p className='line-clamp-2 text-xs text-muted-foreground'>{description}</p> : null}
        </div>
        <dl className='grid grid-cols-[auto_1fr] items-center gap-x-2 gap-y-1 text-xs text-muted-foreground'>
          <dt className='flex items-center'>
            <span
              aria-hidden
              className={cn('mx-1 size-1.5 rounded-full', isOpen ? 'bg-primary' : 'bg-muted-foreground/40')}
            />
            <span className='sr-only'>Status</span>
          </dt>
          <dd data-testid='project-hover-card-status' className='truncate text-foreground'>
            {isOpen ? 'Open' : 'Closed'}
            {sentence ? <span className='text-muted-foreground'> · {sentence}</span> : null}
          </dd>
          <dt>
            <MessageSquare aria-hidden className='size-3.5' />
            <span className='sr-only'>Chats</span>
          </dt>
          <dd data-testid='project-hover-card-chats'>
            {isLoadingChats && chatCount === 0 ? '…' : pluralize(chatCount, 'chat')}
          </dd>
          <dt>
            <Clock aria-hidden className='size-3.5' />
            <span className='sr-only'>Last activity</span>
          </dt>
          <dd>Edited {formatRelativeTime(project.lastActivityAt)}</dd>
          {entryPath ? (
            <>
              <dt>
                <FileCode aria-hidden className='size-3.5' />
                <span className='sr-only'>Main file</span>
              </dt>
              <dd className='truncate font-mono'>{entryPath}</dd>
            </>
          ) : null}
        </dl>
        {tags.length > 0 ? (
          <ul className='flex flex-wrap gap-1'>
            {tags.map((tag) => (
              <li key={tag} className='rounded-sm bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground'>
                {tag}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
}
