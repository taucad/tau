import * as React from 'react';
import { ChevronDownIcon } from 'lucide-react';
import { cn } from '#utils/cn.js';
import { useControlSize } from '#components/control-surface.js';
import type { ControlSize } from '#components/control-surface.js';
import { fieldHeightClass, fieldLookClass } from '#components/field-size.variants.js';
import type { FieldSize } from '#components/field-size.variants.js';

/**
 * Properties of {@link FieldTrigger}.
 *
 * @public
 */
type FieldTriggerProperties = React.ComponentProps<'button'> & {
  /** Its phone-width slot: `control` (the default) or `chrome`; both draw the one 36px field. Defaults to its container's. */
  readonly controlSize?: ControlSize;
  /** Its drawn height from `md` up: `default` (32px) or `dense` (28px under a fine pointer). */
  readonly fieldSize?: FieldSize;
  /** Show the value as a placeholder: the muted text of an empty field. */
  readonly isPlaceholder?: boolean;
  /**
   * Show a value with nothing to choose: the same field, drawn as a named group with no chevron and no press, where a
   * picker stands when it has more than one option (the Export pane's one file).
   */
  readonly isReadOnly?: boolean;
};

/**
 * The button that opens a picker and shows its value, drawn as a field (Mobile UI Policy, Rule 4's field-shaped
 * trigger): the field scale's height, `--radius-field`, the field fill and border, the value and a trailing chevron. It
 * takes no `surface`, so a card or pane never turns it into a filled control, under either pointer. Use it as the child
 * of a `ComboBoxResponsive`, `FileSelector` or popover trigger, or disabled to show a fixed value in a field's place.
 *
 * @public
 * @param properties - The button's properties, its sizes and whether the value is a placeholder; the value is its child.
 * @returns The trigger.
 *
 * @example <caption>Open a format picker from a form</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { FieldTrigger } from '@taucad/ui/components/field-trigger';
 *
 * export const example = createElement(FieldTrigger, { 'aria-label': 'Export format' }, 'STL');
 * ```
 */
function FieldTrigger({
  className,
  children,
  controlSize,
  fieldSize,
  isPlaceholder = false,
  isReadOnly = false,
  ...properties
}: FieldTriggerProperties): React.JSX.Element {
  const contextControlSize = useControlSize();
  const fieldClass = cn(
    fieldLookClass,
    fieldHeightClass({ fieldSize, controlSize: controlSize ?? contextControlSize }),
    "flex h-(--field-height) w-full min-w-0 items-center gap-1.5 py-1 pr-2 pl-2.5 text-left text-sm font-normal text-foreground outline-none select-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  );
  const value = (
    <span data-slot='field-trigger-value' className='flex min-w-0 flex-1 items-center gap-2 truncate'>
      {children}
    </span>
  );
  if (isReadOnly) {
    const {
      'aria-label': ariaLabel,
      'aria-labelledby': ariaLabelledBy,
      'aria-describedby': ariaDescribedBy,
      id,
    } = properties;
    return (
      <div
        role='group'
        id={id}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        aria-describedby={ariaDescribedBy}
        data-slot='field-trigger'
        className={cn(fieldClass, className)}
      >
        {value}
      </div>
    );
  }
  return (
    <button
      type='button'
      data-placeholder={isPlaceholder ? '' : undefined}
      className={cn(
        /* The tap host (Rule 1) and the field's look and height (Rules 2–4). */
        'touch-target cursor-action',
        fieldClass,
        'transition-colors focus-visible:focus-outline disabled:cursor-not-allowed disabled:opacity-50 data-[placeholder]:text-muted-foreground dark:hover:bg-input/50',
        /* Rule 8: an open picker keeps its trigger lit. */
        'trigger-open:inset-ring-[1.5px] trigger-open:inset-ring-(--trigger-open-ring) dark:trigger-open:bg-input/50',
        className,
      )}
      {...properties}
      /* Its own slot, after an opener's (`PopoverTrigger asChild` passes its own): the field probe finds it by it. */
      data-slot='field-trigger'
    >
      {value}
      <ChevronDownIcon aria-hidden className='text-muted-foreground' />
    </button>
  );
}

export { FieldTrigger };
export type { FieldTriggerProperties };
