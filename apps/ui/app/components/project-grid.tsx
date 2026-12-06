import { ArrowRight } from 'lucide-react';
import { useCallback, useMemo, useRef } from 'react';
import { resolveKernel } from '@taucad/types/constants';
import { Badge } from '@taucad/ui/components/badge';
import { Button } from '@taucad/ui/components/button';
import { Heading } from '@taucad/ui/components/heading';
import { cn } from '@taucad/ui/utils/cn';
import { formatSharePath } from '@taucad/share/locator';
import { Loader } from '@taucad/ui/components/loader';
import { SvgIcon } from '@taucad/ui-kit/icons/svg-icon';
import type { BuiltinProjectCardModel, ProjectFiles } from '#constants/project-examples.js';
import { loadBuiltinProjectFiles } from '#constants/project-examples.js';
import { ProjectCard, ProjectCardMedia } from '#components/project-card.js';
import { useRemix } from '#components/share/fork-action.js';
import type { RemixSource } from '#components/share/fork-action.js';

import { projectGridClassName } from '#components/project-grid-layout.js';

export type CommunityProjectGridProperties = {
  readonly projects: readonly BuiltinProjectCardModel[];
  readonly limit?: number;
  /** The example that spans two columns and rows, when it is in `projects`. */
  readonly featuredLocator?: string;
  /** One level below the heading the host puts over the grid. */
  readonly titleLevel?: 2 | 3;
};

export function CommunityProjectGrid({
  projects,
  limit,
  featuredLocator,
  titleLevel = 2,
}: CommunityProjectGridProperties): React.JSX.Element {
  const displayedProjects = limit ? projects.slice(0, limit) : projects;

  return (
    <ul role='list' className={cn(projectGridClassName, 'grid-flow-dense')}>
      {displayedProjects.map((project) => {
        const isFeatured = project.locator === featuredLocator;
        return (
          <li key={project.id} id={project.locator} className={cn(isFeatured && 'col-span-2 lg:row-span-2')}>
            <CommunityProjectCard project={project} isFeatured={isFeatured} titleLevel={titleLevel} />
          </li>
        );
      })}
    </ul>
  );
}

type CommunityProjectCardProperties = {
  readonly project: BuiltinProjectCardModel;
  readonly isFeatured: boolean;
  readonly titleLevel: 2 | 3;
};

function CommunityProjectCard({ project, isFeatured, titleLevel }: CommunityProjectCardProperties): React.JSX.Element {
  const { name, description, thumbnail, featuredThumbnail, kernel, tags, assets, locator } = project;
  const filesPromise = useRef<Promise<ProjectFiles> | undefined>(undefined);

  const ensureFiles = useCallback(async (): Promise<ProjectFiles> => {
    filesPromise.current ??= loadBuiltinProjectFiles({ project });
    return filesPromise.current;
  }, [project]);

  const remixSource = useMemo<RemixSource>(
    () => ({ project: { name, description, tags: [...tags], assets }, loadFiles: ensureFiles }),
    [assets, description, ensureFiles, name, tags],
  );
  const { isBusy: isRemixing, remix } = useRemix(remixSource);

  return (
    <ProjectCard
      to={formatSharePath({ providerId: 'builtin', reference: locator })}
      linkLabel={`Open ${name}`}
      /* Its Remix stands 12px in, so its corner follows that inset (OP8). */
      className='flex h-full flex-col gap-0 pb-0 [--card-control-inset:0.75rem]'
    >
      {/* The wrapper owns the media geometry and the media fills it, so the spanning
          featured card takes its height from the grid rows (size containment). */}
      <div
        className={cn(
          'relative w-full',
          isFeatured ? 'aspect-4/3 lg:aspect-auto lg:flex-1 lg:[contain:size]' : 'aspect-4/3',
        )}
      >
        <ProjectCardMedia shouldFill thumbnailSource={isFeatured ? (featuredThumbnail ?? thumbnail) : thumbnail} />
      </div>
      {/* Below sm the action takes its own full-width row so the title keeps its width. */}
      <div
        className={cn(
          'flex flex-col justify-between gap-2 p-3 sm:flex-row sm:items-end sm:gap-3',
          isFeatured ? 'lg:p-4' : 'flex-1',
        )}
      >
        <div className='min-w-0 sm:self-start'>
          <div className='flex items-center gap-2'>
            <Heading level={titleLevel} variant={isFeatured ? 'title' : 'item'} className='line-clamp-2'>
              {name}
            </Heading>
            {isFeatured ? <Badge variant='secondary'>Featured</Badge> : null}
          </div>
          {isFeatured ? (
            <p className='mt-1 line-clamp-2 max-w-prose text-sm text-muted-foreground'>{description}</p>
          ) : null}
          <p className='mt-1 flex items-center gap-1.5 text-xs leading-4 text-muted-foreground'>
            <SvgIcon id={kernel} className='size-3.5 shrink-0' aria-hidden />
            {resolveKernel(kernel).name}
          </p>
        </div>
        {/* Remix stands alone in the card's padding, 8px below the text above it: 6px of block reach takes the 36px phone
            capsule and the 32px button of a touch tablet to a 44px tap (Rule 1). */}
        <div className='relative z-20 touch-reach-y-1.5 sm:shrink-0'>
          <Button
            variant='outline'
            size='sm'
            className='max-sm:w-full'
            aria-busy={isRemixing}
            disabled={isRemixing}
            onClick={() => {
              void remix();
            }}
          >
            Remix
            {isRemixing ? <Loader /> : <ArrowRight aria-hidden />}
            <span className='sr-only'> {name}</span>
          </Button>
        </div>
      </div>
    </ProjectCard>
  );
}
