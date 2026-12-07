import { Suspense } from 'react';
import { lazyCode } from '@taucad/ui-core/lib/lazy-code';
import { Loader } from '@taucad/ui/components/loader';
import { cn } from '@taucad/ui/utils/cn';
import type { MetalMorphSpinnerProperties } from '#components/geometry/loader/metal-morph-spinner.js';

/** What the spinner degrades to when its chunk cannot be loaded in this page: the flat spinner it already falls back to. */
function FlatSpinnerFallback({ fallback }: MetalMorphSpinnerProperties): React.ReactNode {
  return fallback;
}

/* Decorative, so optional code (PL7 staging defects blueprint D20): a failed load degrades to the flat spinner and
 * never takes the chat panel down. */
const MetalMorphSpinnerLazy = lazyCode(
  async () => {
    const module = await import('#components/geometry/loader/metal-morph-spinner.js');
    return { default: module.MetalMorphSpinner };
  },
  { fallback: FlatSpinnerFallback },
);

export type ChatActivitySpinnerProperties = Readonly<{
  className?: string;
  /**
   * `sm` (default) for a working row inside a card; `md` for the live line, where it stands in for the dots another chat
   * draws beside its activity and has to read at a glance (16 px slot).
   */
  size?: 'sm' | 'md';
}>;

const spinnerSizes = {
  sm: { slot: 'size-3.5', canvas: 'size-7' },
  md: { slot: 'size-4', canvas: 'size-8' },
} as const;

/**
 * The spinner for a chat row that is still working: a tool call in a partial state, or the planning indicator
 * between parts. It is decorative, because the row's own text already carries the status.
 *
 * Every one of these paints from the page's single liquid-metal renderer rather than owning a GPU context, so
 * a turn with a dozen rows in flight still costs one surface and every row holds the same pose. The renderer
 * survives a row that comes and goes, so the walk carries on where the last row left it instead of replaying
 * the same opening. The fallback covers the initial renderer startup.
 *
 * A row reserves a `size-3.5` slot and the live line a `size-4` one, so the metallic shape stays legible beside its
 * label. The canvas is drawn at twice the slot, centred and overflowing, because the body only fills part of its frame.
 * The shared source supersamples every copy to keep its reflections crisp.
 */
export function ChatActivitySpinner({ className, size = 'sm' }: ChatActivitySpinnerProperties): React.JSX.Element {
  const { slot, canvas } = spinnerSizes[size];
  const flatSpinner = <Loader className={cn(slot, 'shrink-0')} />;

  return (
    <span
      aria-hidden='true'
      data-slot='chat-activity-spinner'
      className={cn('relative inline-flex shrink-0', slot, className)}
    >
      <Suspense fallback={flatSpinner}>
        <MetalMorphSpinnerLazy
          className={cn('pointer-events-none absolute top-1/2 left-1/2 -translate-1/2', canvas)}
          fallback={flatSpinner}
        />
      </Suspense>
    </span>
  );
}
