import { memo, useEffect, useId, useRef } from 'react';
import { Loader } from '@taucad/ui/components/loader';
import { Scan } from 'lucide-react';
import type { Artifact } from '@taucad/runtime';
import { Button } from '@taucad/ui/components/button';
import { ViewerToolButton, useViewerToolPlacement } from '@taucad/viewer/cad/section-view-control';
import { cn } from '@taucad/ui/utils/cn';
import { Popover, PopoverAnchor, PopoverContent } from '@taucad/ui/components/popover';
import { useAr } from '#components/cad/use-ar.js';
import type { ArFailure } from '#components/cad/use-ar.js';

/**
 * Shared AR glyph for the launch button and proposed grouped controls: the scan frame with a small "AR" inside it. The
 * letters are drawn as strokes, not typeset: an SVG `<text>` depends on the font, and accessibility checkers read it
 * as text whose contrast they cannot judge against the icon, though the glyph is hidden from assistive technology.
 */
export function ArIcon({ className }: { readonly className?: string }): React.JSX.Element {
  return (
    <Scan aria-hidden className={className}>
      {/* Capitals 6 units tall, centred on the frame: A from x 7 to 11.6, R from 13 to 17. */}
      <path
        data-slot='ar-letters'
        strokeWidth='1.5'
        d='M7 15 9.3 9l2.3 6M7.9 13h2.8M13 15V9h2.2a1.6 1.6 0 0 1 0 3.2H13m2 0 2 2.8'
      />
    </Scan>
  );
}

/**
 * The capability-gated AR control. It renders only when this device can open the current model in AR — Quick Look
 * on iPhone and iPad (including iPadOS's desktop user agent), or WebXR on supported Android — and nothing otherwise.
 * It does not check the layout: the viewer bar places it after Fit view on phones and after Fullscreen in the
 * desktop layout, so tablets get it too (D12) while desktop computers render nothing.
 */
export const ArButton = memo(function ({
  artifact,
  className,
}: {
  readonly artifact: Artifact | undefined;
  readonly className?: string;
}): React.ReactNode {
  const { canActivateAr, isPreparing, isPresenting, failure, activateAr, dismissFailure } = useAr(artifact);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const wasBusyRef = useRef(false);
  const isBusy = isPreparing || isPresenting;

  // Coming back from AR, or from a session that ended while it started, focus returns to the control that opened it
  // when the overlay took it away. A failure's popover manages focus itself.
  useEffect(() => {
    if (wasBusyRef.current && !isBusy && !failure) {
      const active = document.activeElement;
      if (!active || active === document.body) {
        buttonRef.current?.focus();
      }
    }

    wasBusyRef.current = isBusy;
  }, [isBusy, failure]);

  if (!canActivateAr) {
    return undefined;
  }

  return (
    <ArControl
      ref={buttonRef}
      isPreparing={isBusy}
      failure={failure}
      className={className}
      onActivate={() => {
        void activateAr();
      }}
      onDismiss={dismissFailure}
    />
  );
});

/** AR presentation shared by the capability-gated host and the review canvas. */
export function ArControl({
  ref,
  isPreparing = false,
  failure,
  onActivate,
  onDismiss,
  className,
}: {
  readonly ref?: React.Ref<HTMLButtonElement>;
  readonly isPreparing?: boolean;
  /** A failed launch, shown in a popover above the control with Try again and Dismiss. */
  readonly failure?: ArFailure;
  readonly onActivate: () => void;
  readonly onDismiss?: () => void;
  readonly className?: string;
}): React.JSX.Element {
  const titleId = useId();
  const detailId = useId();
  const localRef = useRef<HTMLButtonElement>(null);

  const { isOverflowed, anchorRef } = useViewerToolPlacement();
  // In the bar's ⋯ drawer the control is a row there; its failure popover then stands over the ⋯, which takes focus
  // back in its place.
  const focusControl = (): void => {
    (isOverflowed ? anchorRef?.current : localRef.current)?.focus();
  };
  const button = (
    <ViewerToolButton
      ref={(node) => {
        localRef.current = node;
        if (typeof ref === 'function') {
          ref(node);
        } else if (ref) {
          ref.current = node;
        }
      }}
      className={cn('aria-disabled:opacity-50', className)}
      // One name for label, tooltip and accessible name (I6); preparing is told by aria-busy and the spinner.
      name='View in your space'
      icon={isPreparing ? <Loader className='size-4' /> : <ArIcon className='size-4' />}
      isBusy={isPreparing}
      // Stays focusable while preparing, so focus is never dropped to the page during an export or session.
      isDisabled={isPreparing}
      onSelect={() => {
        if (!isPreparing) {
          onActivate();
        }
      }}
    />
  );

  return (
    <Popover
      open={failure !== undefined}
      onOpenChange={(isOpen) => {
        if (!isOpen) {
          onDismiss?.();
        }
      }}
    >
      {isOverflowed ? (
        <>
          <PopoverAnchor virtualRef={anchorRef} />
          {button}
        </>
      ) : (
        <PopoverAnchor asChild>{button}</PopoverAnchor>
      )}
      {failure ? (
        <PopoverContent
          role='alertdialog'
          aria-labelledby={titleId}
          aria-describedby={detailId}
          side='top'
          align='center'
          className='w-72 space-y-3'
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            // This runs a task after the popover closes. A retry that failed at once has opened the next failure by
            // then, and taking focus from it would dismiss it, so return focus only when nothing holds it.
            const active = document.activeElement;
            if (!active || active === document.body) {
              focusControl();
            }
          }}
          // From the ⋯ drawer, the closing drawer hands focus back to the ⋯: that must not dismiss the alert.
          onFocusOutside={
            isOverflowed
              ? (event) => {
                  event.preventDefault();
                }
              : undefined
          }
        >
          <div className='space-y-1'>
            <p id={titleId} className='text-sm font-medium'>
              {failure.title}
            </p>
            <p id={detailId} className='text-sm text-muted-foreground'>
              {failure.detail}
            </p>
          </div>
          <div className='flex justify-end gap-2'>
            <Button
              variant='outline'
              size='sm'
              onClick={() => {
                onDismiss?.();
              }}
            >
              Dismiss
            </Button>
            <Button
              size='sm'
              onClick={() => {
                focusControl();
                onActivate();
              }}
            >
              Try again
            </Button>
          </div>
        </PopoverContent>
      ) : null}
    </Popover>
  );
}
