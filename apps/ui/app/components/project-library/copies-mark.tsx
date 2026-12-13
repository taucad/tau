/**
 * The quiet mark a library row carries when its project has more than one working copy on this device (project
 * identity blueprint OQ2): the count, such as **2 copies**, opening a list of the other places, each a link to that
 * copy, and each copy whose folder is not connected by its place, unlinked (OQ5). There is no warning and no choice to
 * make, and nothing says the copies are in sync (OQ7).
 */

import { Link } from 'react-router';
import { Popover, PopoverContent, PopoverTrigger } from '@taucad/ui/components/popover';
import { textLinkVariants } from '@taucad/ui/components/text-link.variants';
import type { ProjectSlugs } from '@taucad/files-ui/utils/project-url.utils';
import { projectUrl } from '@taucad/files-ui/utils/project-url.utils';
import type { WorkingCopyId } from '@taucad/project-core/project-id';

/**
 * Another working copy of a row's project: a listed one by the place its URL names, or one whose folder is not
 * connected by where it is, which has no URL to open (OQ5). @public
 */
export type OtherCopy =
  | Readonly<{ id: WorkingCopyId; slugs: ProjectSlugs }>
  | Readonly<{ id: WorkingCopyId; place: string }>;

/** A copy's place as its URL names it: workspace and directory slugs. @public */
export const copySlugPath = (slugs: ProjectSlugs): string => `${slugs.workspaceSlug}/${slugs.projectSlug}`;

/**
 * The copies mark, or nothing for a project with one copy here.
 *
 * @param props - The other copies of the row's project.
 * @returns The mark.
 * @public
 */
export function CopiesMark({ others }: { readonly others: readonly OtherCopy[] }): React.JSX.Element | undefined {
  if (others.length === 0) {
    return undefined;
  }
  return (
    <Popover>
      {/* A 24px box at least, so the small count is a whole target beside the card's title (WCAG 2.5.8). */}
      <PopoverTrigger className='relative z-20 inline-flex min-h-6 shrink-0 items-center rounded-sm px-1 text-xs text-muted-foreground hover:text-foreground'>
        {others.length + 1} copies
      </PopoverTrigger>
      <PopoverContent align='start' className='w-auto max-w-80 text-sm'>
        <p className='mb-1 text-xs text-muted-foreground'>Also on this device</p>
        <ul className='space-y-1'>
          {others.map((copy) => (
            <li key={copy.id}>
              {'slugs' in copy ? (
                <Link to={projectUrl(copy.slugs)} className={textLinkVariants({ tone: 'foreground' })}>
                  <span className='font-mono'>{copySlugPath(copy.slugs)}</span>
                </Link>
              ) : (
                <span className='text-muted-foreground'>
                  <span className='font-mono'>{copy.place}</span> · Not connected
                </span>
              )}
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
