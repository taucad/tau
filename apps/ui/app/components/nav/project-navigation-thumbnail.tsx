import { Link } from 'react-router';
import type { ProjectListItem } from '@taucad/project-library/types/project-library.types';
import { cn } from '@taucad/ui/utils/cn';
import { ProjectCardMedia } from '#components/project-card.js';
import { useProjectThumbnail } from '#hooks/use-project-thumbnail.js';

/**
 * The model preview an open project shows at the top of its collapsible area, above its chats: the project's saved
 * thumbnail, so each open project in the sidebar has a picture to find it by. It starts on the nav labels' edge, where
 * the project's name and its chats start, and ends with the row. It is a second way to the project its row already
 * links, so it is hidden from assistive tech and skipped by the keyboard; the row's link stays the one named target.
 *
 * @param properties - The project whose thumbnail is drawn, and where it opens.
 * @returns The thumbnail.
 */
export function ProjectNavigationThumbnail({
  projectId,
  name,
  to,
  isActive,
}: {
  readonly projectId: ProjectListItem['id'];
  readonly name: string;
  readonly to: string;
  readonly isActive: boolean;
}): React.JSX.Element {
  const thumbnail = useProjectThumbnail(projectId);
  const isPending = thumbnail.status === 'registering' || thumbnail.status === 'pending';
  return (
    <div data-slot='project-thumbnail' aria-hidden className='mt-0.5 pr-1 pl-7.5 max-md:pl-9.5'>
      <Link
        to={to}
        tabIndex={-1}
        title={name}
        className={cn(
          'relative block aspect-16/9 w-full overflow-hidden rounded-md border border-sidebar-border bg-muted',
          'transition-[border-color,box-shadow] motion-reduce:transition-none hover:border-sidebar-ring/60',
          isActive && 'border-sidebar-ring/40',
        )}
      >
        <ProjectCardMedia shouldFill thumbnailSource={thumbnail.url} isThumbnailPending={isPending && !thumbnail.url} />
      </Link>
    </div>
  );
}
