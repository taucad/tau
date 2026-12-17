import { Clock } from 'lucide-react';
import { formatRelativeTime } from '@taucad/ui-core/utils/date.utils';
import { ProjectCardMedia } from '#components/project-card.js';
import { useProjectThumbnail } from '#hooks/use-project-thumbnail.js';
import { selectProjectFacts } from '#hooks/use-sidebar-status.js';
import type { ProjectSidebarRow } from '#hooks/use-sidebar-status.js';
import type { ProjectHoverCardProject } from '#components/nav/project-hover-card.js';

/**
 * What a project's hover card shows: its model's thumbnail, name, description, last activity, and the rollup sentence
 * only when something needs the person. Loaded on the first hover, out of the sidebar's interactive tier, and mounted
 * only while the card is open, so a closed card reads no thumbnail.
 *
 * @param properties - The project and its sidebar row.
 * @returns The card's body.
 */
export default function ProjectHoverCardBody({
  project,
  row,
}: {
  readonly project: ProjectHoverCardProject;
  readonly row: ProjectSidebarRow;
}): React.JSX.Element {
  const thumbnail = useProjectThumbnail(project.id);
  /* Only what needs the person: agents working, a chat waiting, a failed open. Open or closed is never said. */
  const { sentence } = selectProjectFacts(row, false);
  const description = project.description?.trim();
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
        <div className='flex flex-col gap-1 text-xs text-muted-foreground'>
          {sentence ? (
            <p data-testid='project-hover-card-status' className='truncate text-foreground'>
              {sentence}
            </p>
          ) : null}
          <p className='flex items-center gap-1.5'>
            <Clock aria-hidden className='size-3.5' />
            Edited {formatRelativeTime(project.lastActivityAt)}
          </p>
        </div>
      </div>
    </div>
  );
}
