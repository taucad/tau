import { Box } from 'lucide-react';
import type { To } from 'react-router';
import { Link } from 'react-router';
import { warmProjectWorkspace } from '#lib/project-workspace-warmup.js';
import { ButtonBase } from '@taucad/ui/components/button-base';
import { Card } from '@taucad/ui/components/card';
import { ControlSurface } from '@taucad/ui/components/control-surface';
import { Skeleton } from '@taucad/ui/components/skeleton';
import { cn } from '@taucad/ui/utils/cn';

type ProjectCardProps = React.ComponentProps<typeof Card> & {
  readonly linkLabel: string;
} & (
    | { readonly to: To; readonly onOpen?: never; readonly isOpening?: boolean }
    | { readonly to?: never; readonly onOpen: () => void; readonly isOpening: boolean }
  );

type ProjectCardMediaProps = {
  readonly thumbnailSource?: string;
  /**
   * The thumbnail read has not settled: the box is a skeleton, because the "no saved preview" icon says the read
   * settled as absent.
   */
  readonly isThumbnailPending?: boolean;
  /**
   * Fill a positioned parent that owns the media geometry instead of sizing itself
   * at 4:3, so a card spanning grid rows takes its height from the rows.
   */
  readonly shouldFill?: boolean;
};

/**
 * A project card's corner, concentric with the control nearest it (Mobile UI Policy Rule 3; OP8): that control's
 * radius plus its inset from the card's outer edge, the card's 1px border included. A card sets its controls' inset in
 * `--card-control-inset` (16px, the card's own padding, by default). From `md` up its controls are `rounded-md`; at
 * phone width they are the card surface's 36px circles and capsules, radius 18. The skeleton that stands in for a card
 * shares it.
 */
export const projectCardShapeClassName =
  '[--card-control-inset:1rem] rounded-[calc(var(--radius-md)+var(--card-control-inset)+1px)] max-md:rounded-[calc(var(--control-size)/2+var(--card-control-inset)+1px)]';

export function ProjectCard({
  to,
  linkLabel,
  onOpen,
  isOpening,
  className,
  children,
  ...properties
}: ProjectCardProps): React.JSX.Element {
  const warmWorkspace = (typeof to === 'string' ? to : to?.pathname)?.startsWith('/w/')
    ? warmProjectWorkspace
    : undefined;
  return (
    <Card
      data-project-card=''
      className={cn(
        'group/card isolate relative h-full overflow-hidden pt-0 hover:border-foreground/30',
        projectCardShapeClassName,
        className,
      )}
      {...properties}
    >
      {to === undefined ? (
        <ButtonBase
          className='absolute inset-0 z-10 rounded-[inherit]'
          disabled={isOpening}
          aria-busy={isOpening}
          onClick={onOpen}
        >
          <span className='sr-only'>{linkLabel}</span>
        </ButtonBase>
      ) : (
        <Link
          to={to}
          className='absolute inset-0 z-10 rounded-[inherit] focus-visible:focus-outline'
          onPointerEnter={warmWorkspace}
          onPointerDown={warmWorkspace}
          onFocus={warmWorkspace}
          aria-busy={isOpening}
          onClick={(event) => {
            if (isOpening) {
              event.preventDefault();
            }
          }}
        >
          <span className='sr-only'>{linkLabel}</span>
        </Link>
      )}
      {/* The card's own controls (its ⋯ and actions) take the card surface: 36px and filled under a coarse pointer,
          with the cover link the larger target beneath them. */}
      <ControlSurface surface='card'>{children}</ControlSurface>
    </Card>
  );
}

/**
 * A project card's cover: its saved thumbnail, a skeleton while that read is pending, or the "no saved preview" icon.
 * The card has no live preview control (OP8): a model is viewed by opening its project.
 *
 * @param properties - The thumbnail and how the cover sizes itself.
 * @returns The cover.
 */
export function ProjectCardMedia({
  thumbnailSource,
  isThumbnailPending = false,
  shouldFill = false,
}: ProjectCardMediaProps): React.JSX.Element {
  return (
    <div
      className={cn('overflow-hidden bg-muted', shouldFill ? 'absolute inset-0' : 'relative aspect-4/3 h-fit w-full')}
    >
      {/* The card link names the card, so the thumbnail is decorative. */}
      {thumbnailSource ? (
        <img src={thumbnailSource} alt='' className='size-full object-cover' loading='lazy' />
      ) : isThumbnailPending ? (
        <Skeleton aria-hidden className='size-full rounded-none' />
      ) : (
        <div className='flex size-full items-center justify-center text-muted-foreground'>
          <Box aria-label='No saved preview' className='size-8' />
        </div>
      )}
    </div>
  );
}
