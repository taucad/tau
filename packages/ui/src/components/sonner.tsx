import { Toaster as Sonner, toast as sonnerToast } from 'sonner';
import { Loader } from '#components/loader.js';
import type { ToasterProps } from 'sonner';
import { Check, CircleAlert, Info, TriangleAlert } from 'lucide-react';
import { CloseIcon } from '#components/close-icon.js';
import { buttonVariants } from '#components/button.js';
import { popoverSurfaceVariants } from '#components/popover.variants.js';
import { cn } from '#utils/cn.js';

/* A toast action's height follows its label, never under the button's size: 32px, 36px at phone width. */
const toastActionSize =
  'h-auto min-h-8 max-w-full wrap-anywhere whitespace-normal max-md:h-auto max-md:min-h-(--control-size)';

/**
 * Render Sonner's live-region toaster with Tau surface tokens. The caller owns
 * theme state; the default follows the operating system.
 *
 * @public
 * @param properties - Sonner toaster properties, including the active theme.
 * @returns The configured toaster.
 *
 * @example <caption>Mount the toaster</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { Toaster } from '@taucad/ui/components/sonner';
 *
 * export const example = createElement(Toaster, { theme: 'dark' });
 * ```
 */
function Toaster({ theme = 'system', className, toastOptions, icons, ...properties }: ToasterProps): React.JSX.Element {
  return (
    <Sonner
      theme={theme}
      closeButton
      duration={7000}
      className={cn('toaster group @container/toaster font-sans!', className)}
      icons={{
        success: <Check aria-hidden className='size-4' />,
        info: <Info aria-hidden className='size-4 text-information' />,
        warning: <TriangleAlert aria-hidden className='size-4 text-warning' />,
        error: <CircleAlert aria-hidden className='size-4 text-feature' />,
        loading: <Loader className='size-4' />,
        close: <CloseIcon aria-hidden className='size-3' />,
        ...icons,
      }}
      toastOptions={{
        unstyled: true,
        ...toastOptions,
        classNames: {
          toast: cn(
            popoverSurfaceVariants(),
            'group toast flex max-h-[calc(100dvh-4rem)] w-full touch-pan-y! flex-wrap items-start touch-gap-2 touch-gap-y-2 overflow-y-auto p-3 text-sm transition-[transform,opacity]! duration-200! focus-visible:focus-outline focus-visible:shadow-none! has-[[data-close-button]]:pe-10 has-[[data-icon]]:ps-9 @max-[18rem]/toaster:has-[[data-close-button]]:pe-3 @max-[18rem]/toaster:has-[[data-icon]]:ps-3',
            /* The toast tests what it holds and hands its text the basis and, when narrow, the top room, so a change
               inside it restyles the toast alone (no non-subject `:has()`: app styling performance, I7). */
            'has-[[data-cancel]]:[--toast-content-basis:100%] has-[[data-close-button],[data-icon]]:[--toast-content-narrow-top:--spacing(8)]',
          ),
          title: 'font-medium leading-5',
          description: 'text-muted-foreground! font-normal leading-5',
          content:
            'min-w-0 flex-1 basis-(--toast-content-basis,--spacing(40)) wrap-anywhere @max-[18rem]/toaster:basis-full @max-[18rem]/toaster:pt-(--toast-content-narrow-top,0px)',
          icon: 'absolute start-3 top-3 flex size-5 items-center justify-center',
          /* A toast floats (Mobile UI Policy, Rules 2–4): its actions are 36px capsules at phone width, growing with a
             wrapped label, their hit areas reaching across the 8px gaps. */
          actionButton: cn(buttonVariants({ size: 'sm', surface: 'floating' }), toastActionSize),
          cancelButton: cn(buttonVariants({ variant: 'outline', size: 'sm', surface: 'floating' }), toastActionSize),
          /* Close stands alone in the toast's corner: its hit area reaches 8px into the free room around it. */
          closeButton: cn(
            buttonVariants({ variant: 'ghost', size: 'icon-xs' }),
            'absolute end-2 top-2 touch-reach-2 bg-transparent! text-popover-foreground! hover:bg-accent/50! dark:hover:bg-accent/80!',
          ),
          ...toastOptions?.classNames,
        },
      }}
      {...properties}
    />
  );
}

export { Toaster };

/**
 * Queue a toast for the nearest mounted {@link Toaster}.
 *
 * @public
 *
 * @example <caption>Announce a saved change</caption>
 * ```typescript
 * import { toast } from '@taucad/ui/components/sonner';
 *
 * toast.success('Saved');
 * ```
 */
const toast: typeof sonnerToast = sonnerToast;

export { toast };
