import * as React from 'react';
import { Select as SelectPrimitive } from 'radix-ui';
import { CheckIcon, ChevronDownIcon, ChevronUpIcon } from 'lucide-react';
import { cn } from '#utils/cn.js';
import { menuItemVariants, menuLabelVariants, menuSeparatorVariants } from '#components/menu.variants.js';
import { selectControlVariants, selectContentVariants } from '#components/select.variants.js';
import type { SelectSize } from '#components/select.variants.js';
import { useOverlayContainer } from '#hooks/responsive-surface.js';
import { useControlSize } from '#components/control-surface.js';
import type { ControlSize } from '#components/control-surface.js';
import { fieldHeightClass } from '#components/field-size.variants.js';
import { Badge } from '#components/badge.js';
import { MenuBackdropContext, OverlayBackdrop } from '#components/overlay-backdrop.js';

const SelectSizeContext = React.createContext<SelectSize>('default');

/**
 * Owns the selected value, open state, and keyboard interaction for a select.
 *
 * @public
 * @example <caption>Control a select value.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { Select } from '@taucad/ui/components/select';
 *
 * createElement(Select, { value: 'metric' });
 * ```
 */
function Select({
  size = 'default',
  open: openProperty,
  defaultOpen = false,
  onOpenChange,
  ...properties
}: React.ComponentProps<typeof SelectPrimitive.Root> & {
  readonly size?: SelectSize;
}): React.JSX.Element {
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen);
  const open = openProperty ?? uncontrolledOpen;
  const setOpen = React.useCallback(
    (next: boolean) => {
      if (openProperty === undefined) {
        setUncontrolledOpen(next);
      }
      onOpenChange?.(next);
    },
    [openProperty, onOpenChange],
  );
  /* The application root keeps `pointer-events: auto` (R1), so Radix's `<body>` write no longer stops an outside press
     from reaching the page; the backdrop under the open list does, and the select's own outside press closes it. */
  const backdrop = React.useMemo(
    () => ({
      isOpen: open,
      close() {
        setOpen(false);
      },
    }),
    [open, setOpen],
  );
  return (
    <SelectSizeContext.Provider value={size}>
      <MenuBackdropContext.Provider value={backdrop}>
        <SelectPrimitive.Root data-slot='select' {...properties} open={open} onOpenChange={setOpen} />
      </MenuBackdropContext.Provider>
    </SelectSizeContext.Provider>
  );
}

/**
 * Groups related select items under an optional label.
 *
 * @public
 * @example <caption>Render a select group.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { SelectGroup } from '@taucad/ui/components/select';
 *
 * createElement(SelectGroup);
 * ```
 */
function SelectGroup({
  className,
  ...properties
}: React.ComponentProps<typeof SelectPrimitive.Group>): React.JSX.Element {
  return (
    <SelectPrimitive.Group
      data-slot='select-group'
      className={cn('flex scroll-my-1 flex-col gap-0.5', className)}
      {...properties}
    />
  );
}

/**
 * Displays the selected value or a placeholder inside a select trigger.
 *
 * @public
 * @example <caption>Render a select placeholder.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { SelectValue } from '@taucad/ui/components/select';
 *
 * createElement(SelectValue, { placeholder: 'Choose units' });
 * ```
 */
function SelectValue({
  badge,
  ...properties
}: React.ComponentProps<typeof SelectPrimitive.Value> & {
  /**
   * A label badge that qualifies the shown value, drawn right after it. A settings select leaves it out: there the
   * badge marks the option only inside the open list.
   */
  readonly badge?: React.ReactNode;
}): React.JSX.Element {
  if (badge === undefined || badge === null) {
    return <SelectPrimitive.Value data-slot='select-value' {...properties} />;
  }
  return (
    <span data-slot='select-value-with-badge' className='flex min-w-0 items-center gap-2'>
      <SelectPrimitive.Value data-slot='select-value' {...properties} />
      <Badge variant='muted'>{badge}</Badge>
    </span>
  );
}

/**
 * Opens the select list and displays its current value.
 *
 * @public
 * @example <caption>Render a small select trigger.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { Select, SelectTrigger } from '@taucad/ui/components/select';
 *
 * createElement(Select, { size: 'sm' }, createElement(SelectTrigger));
 * ```
 */
function SelectTrigger({
  className,
  children,
  controlSize,
  onKeyDown,
  onClick,
  onBlur,
  ...properties
}: React.ComponentProps<typeof SelectPrimitive.Trigger> & {
  /** At the `default` size, its phone-width slot: `control` (the default) or `chrome`; both draw the one 36px field. */
  readonly controlSize?: ControlSize;
}): React.JSX.Element {
  const size = React.useContext(SelectSizeContext);
  const contextControlSize = useControlSize();
  // The last Space keydown, read after Radix has handled it. Radix prevents a Space that opens the list; a Space
  // inside a typeahead ("X extent") it leaves alone, so the button's own keyup activation would still click the
  // trigger, and Radix opens on any click it did not see a mouse start. That click is swallowed here.
  const spaceKeyDownRef = React.useRef<KeyboardEvent | undefined>(undefined);
  // Radix keeps the closed trigger's typeahead search for a second after the last key, even across a blur, so a
  // label typed on returning extends the old search and matches nothing. A native select starts a new search when
  // it loses focus. The search lives in Radix's trigger and has no reset, so a new trigger instance replaces it.
  const hasTypedRef = React.useRef(false);
  const [searchGeneration, setSearchGeneration] = React.useState(0);
  return (
    <SelectPrimitive.Trigger
      key={searchGeneration}
      data-slot='select-trigger'
      data-size={size}
      className={cn(
        selectControlVariants({ size, part: 'trigger' }),
        /* The field scale (Rule 2): 32px from `md` up, 36px on a phone. `md` and `sm` keep their fixed heights. */
        size === 'default' && fieldHeightClass({ controlSize: controlSize ?? contextControlSize }),
        className,
      )}
      {...properties}
      onKeyDown={(event) => {
        spaceKeyDownRef.current = event.key === ' ' ? event.nativeEvent : undefined;
        // Radix's own test for a key that joins its search.
        if (event.key.length === 1 && !event.ctrlKey && !event.altKey && !event.metaKey) {
          hasTypedRef.current = true;
        }
        onKeyDown?.(event);
      }}
      onClick={(event) => {
        const spaceKeyDown = spaceKeyDownRef.current;
        spaceKeyDownRef.current = undefined;
        // A keyboard activation has no click count; a pointer click always counts at least one.
        if (event.detail === 0 && spaceKeyDown && !spaceKeyDown.defaultPrevented) {
          // Radix skips its own click handler for a prevented event, so the list stays closed.
          event.preventDefault();
          return;
        }
        onClick?.(event);
      }}
      onBlur={(event) => {
        spaceKeyDownRef.current = undefined;
        onBlur?.(event);
        // Focus moving into the open list is not leaving the select (opening resets the search itself), and a
        // window losing focus will hand it back to this same trigger.
        const isOpen = event.currentTarget.getAttribute('aria-expanded') === 'true';
        if (hasTypedRef.current && !isOpen && document.hasFocus()) {
          hasTypedRef.current = false;
          setSearchGeneration((generation) => generation + 1);
        }
      }}
    >
      {children}
      <SelectPrimitive.Icon asChild>
        <ChevronDownIcon className='pointer-events-none size-4 text-muted-foreground' />
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  );
}

/**
 * Renders the portaled, scrollable list of select options.
 *
 * @public
 * @example <caption>Render popper-positioned select content.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { SelectContent } from '@taucad/ui/components/select';
 *
 * createElement(SelectContent, { position: 'popper' });
 * ```
 */
function SelectContent({
  className,
  children,
  position = 'item-aligned',
  align = 'center',
  ...properties
}: React.ComponentProps<typeof SelectPrimitive.Content>): React.JSX.Element {
  const container = useOverlayContainer();
  const backdrop = React.useContext(MenuBackdropContext);
  return (
    <>
      {/* Before the list's portal, which mounts a frame later, so the list paints above it. */}
      {backdrop?.isOpen ? <OverlayBackdrop container={container} /> : undefined}
      <SelectPrimitive.Portal container={container}>
        <SelectPrimitive.Content
          data-slot='select-content'
          data-align-trigger={position === 'item-aligned'}
          className={cn(selectContentVariants({ position }), className)}
          position={position}
          align={align}
          {...properties}
        >
          <SelectScrollUpButton />
          <SelectPrimitive.Viewport
            data-position={position}
            className={cn(
              'flex flex-col gap-0.5 p-(--select-gutter)',
              position === 'popper' &&
                'h-[var(--radix-select-trigger-height)] w-full min-w-[var(--radix-select-trigger-width)] scroll-my-1',
            )}
          >
            {children}
          </SelectPrimitive.Viewport>
          <SelectScrollDownButton />
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </>
  );
}

/**
 * Labels a group of select options.
 *
 * @public
 * @example <caption>Render a select group label.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { SelectLabel } from '@taucad/ui/components/select';
 *
 * createElement(SelectLabel, null, 'Units');
 * ```
 */
function SelectLabel({
  className,
  ...properties
}: React.ComponentProps<typeof SelectPrimitive.Label>): React.JSX.Element {
  return (
    <SelectPrimitive.Label data-slot='select-label' className={cn(menuLabelVariants(), className)} {...properties} />
  );
}

/**
 * Represents one selectable option.
 *
 * @public
 * @example <caption>Render a select option.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { SelectItem } from '@taucad/ui/components/select';
 *
 * createElement(SelectItem, { value: 'metric' }, 'Metric');
 * ```
 */
function SelectItem({
  className,
  children,
  badge,
  ...properties
}: React.ComponentProps<typeof SelectPrimitive.Item> & {
  /**
   * A label badge ("Suggested", "Recommended") that qualifies this option, drawn right after its name inside the
   * list. It is not part of the option's text, so the trigger shows the value alone.
   */
  readonly badge?: React.ReactNode;
}): React.JSX.Element {
  const size = React.useContext(SelectSizeContext);
  return (
    <SelectPrimitive.Item
      data-slot='select-item'
      className={cn(menuItemVariants(), selectControlVariants({ size, part: 'item' }), className)}
      {...properties}
    >
      <span className='pointer-events-none col-start-2 row-start-1 flex size-4 items-center justify-center'>
        <SelectPrimitive.ItemIndicator>
          <CheckIcon className='pointer-events-none size-4' />
        </SelectPrimitive.ItemIndicator>
      </span>
      {badge === undefined || badge === null ? (
        <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
      ) : (
        <span data-slot='select-item-label' className='flex min-w-0 items-center gap-2'>
          <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
          <Badge variant='muted'>{badge}</Badge>
        </span>
      )}
    </SelectPrimitive.Item>
  );
}

/**
 * Visually separates select-option groups.
 *
 * @public
 * @example <caption>Render a select separator.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { SelectSeparator } from '@taucad/ui/components/select';
 *
 * createElement(SelectSeparator);
 * ```
 */
function SelectSeparator({
  className,
  ...properties
}: React.ComponentProps<typeof SelectPrimitive.Separator>): React.JSX.Element {
  return (
    <SelectPrimitive.Separator
      data-slot='select-separator'
      className={cn(menuSeparatorVariants(), 'pointer-events-none', className)}
      {...properties}
    />
  );
}

/**
 * Scrolls overflowing select content upward while pressed or hovered.
 *
 * @public
 * @example <caption>Render the select scroll-up control.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { SelectScrollUpButton } from '@taucad/ui/components/select';
 *
 * createElement(SelectScrollUpButton);
 * ```
 */
function SelectScrollUpButton({
  className,
  ...properties
}: React.ComponentProps<typeof SelectPrimitive.ScrollUpButton>): React.JSX.Element {
  return (
    <SelectPrimitive.ScrollUpButton
      data-slot='select-scroll-up-button'
      className={cn(
        "z-10 flex cursor-default items-center justify-center bg-popover py-1 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...properties}
    >
      <ChevronUpIcon />
    </SelectPrimitive.ScrollUpButton>
  );
}

/**
 * Scrolls overflowing select content downward while pressed or hovered.
 *
 * @public
 * @example <caption>Render the select scroll-down control.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { SelectScrollDownButton } from '@taucad/ui/components/select';
 *
 * createElement(SelectScrollDownButton);
 * ```
 */
function SelectScrollDownButton({
  className,
  ...properties
}: React.ComponentProps<typeof SelectPrimitive.ScrollDownButton>): React.JSX.Element {
  return (
    <SelectPrimitive.ScrollDownButton
      data-slot='select-scroll-down-button'
      className={cn(
        "z-10 flex cursor-default items-center justify-center bg-popover py-1 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...properties}
    >
      <ChevronDownIcon />
    </SelectPrimitive.ScrollDownButton>
  );
}

export {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectScrollDownButton,
  SelectScrollUpButton,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
};
