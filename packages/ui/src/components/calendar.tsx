import * as React from 'react';
import { ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon } from 'lucide-react';
import type { DayButton } from 'react-day-picker';
import { DayPicker, getDefaultClassNames } from 'react-day-picker';
import { cn } from '#utils/cn.js';
import { Button, buttonVariants } from '#components/button.js';

/**
 * Renders a keyboard-accessible date or date-range picker.
 *
 * @public
 * @example <caption>Select a single date.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { Calendar } from '@taucad/ui/components/calendar';
 *
 * createElement(Calendar, { mode: 'single', selected: new Date() });
 * ```
 */
function Calendar({
  className,
  classNames,
  showOutsideDays = true,
  captionLayout = 'label',
  buttonVariant = 'ghost',
  formatters,
  components,
  ...props
}: React.ComponentProps<typeof DayPicker> & {
  readonly buttonVariant?: React.ComponentProps<typeof Button>['variant'];
}): React.JSX.Element {
  const defaultClassNames = getDefaultClassNames();

  return (
    <DayPicker
      showOutsideDays={showOutsideDays}
      className={cn(
        /* At phone width a day and the month buttons are the 36px control size (Mobile UI Policy, Rule 2); the days tile
           edge to edge, so each day's drawn box is its target. */
        'group/calendar bg-background p-3 [--cell-size:2rem] max-md:[--cell-size:var(--control-size)] in-data-[slot=card-content]:bg-transparent in-data-[slot=popover-content]:bg-transparent',
        String.raw`rtl:**:[.rdp-button\_next>svg]:rotate-180`,
        String.raw`rtl:**:[.rdp-button\_previous>svg]:rotate-180`,
        className,
      )}
      captionLayout={captionLayout}
      formatters={{
        formatMonthDropdown: (date) => date.toLocaleString('default', { month: 'short' }),
        ...formatters,
      }}
      classNames={{
        root: cn('w-fit', defaultClassNames.root),
        months: cn('relative flex flex-col gap-4 md:flex-row', defaultClassNames.months),
        month: cn('flex w-full flex-col gap-4', defaultClassNames.month),
        nav: cn('absolute inset-x-0 top-0 flex w-full items-center justify-between gap-1', defaultClassNames.nav),
        // eslint-disable-next-line @typescript-eslint/naming-convention -- react day picker class names
        button_previous: cn(
          buttonVariants({ variant: buttonVariant }),
          'h-(--cell-size) w-(--cell-size) select-none p-0 aria-disabled:opacity-50 max-md:shape-round',
          defaultClassNames.button_previous,
        ),
        // eslint-disable-next-line @typescript-eslint/naming-convention -- react day picker class names
        button_next: cn(
          buttonVariants({ variant: buttonVariant }),
          'h-(--cell-size) w-(--cell-size) select-none p-0 aria-disabled:opacity-50 max-md:shape-round',
          defaultClassNames.button_next,
        ),
        // eslint-disable-next-line @typescript-eslint/naming-convention -- react day picker class names
        month_caption: cn(
          'flex h-(--cell-size) w-full items-center justify-center px-(--cell-size)',
          defaultClassNames.month_caption,
        ),
        dropdowns: cn(
          'flex h-(--cell-size) w-full items-center justify-center gap-1.5 text-sm font-medium',
          defaultClassNames.dropdowns,
        ),
        // eslint-disable-next-line @typescript-eslint/naming-convention -- react day picker class names
        dropdown_root: cn(
          'border-input shadow-xs has-focus:focus-outline relative rounded-md border',
          defaultClassNames.dropdown_root,
        ),
        dropdown: cn('bg-popover absolute inset-0 opacity-0', defaultClassNames.dropdown),
        // eslint-disable-next-line @typescript-eslint/naming-convention -- react day picker class names
        caption_label: cn(
          'select-none font-medium',
          captionLayout === 'label'
            ? 'text-sm'
            : '[&>svg]:text-muted-foreground flex h-8 items-center gap-1 rounded-md pl-2 pr-1 text-sm [&>svg]:size-3.5',
          defaultClassNames.caption_label,
        ),
        // eslint-disable-next-line @typescript-eslint/naming-convention -- react-day-picker classNames API
        month_grid: 'w-full border-collapse',
        weekdays: cn('flex', defaultClassNames.weekdays),
        weekday: cn(
          'text-muted-foreground flex-1 select-none rounded-md text-[0.8rem] font-normal',
          defaultClassNames.weekday,
        ),
        week: cn('mt-2 flex w-full', defaultClassNames.week),
        // eslint-disable-next-line @typescript-eslint/naming-convention -- react day picker class names
        week_number_header: cn('w-(--cell-size) select-none', defaultClassNames.week_number_header),
        // eslint-disable-next-line @typescript-eslint/naming-convention -- react day picker class names
        week_number: cn('text-muted-foreground select-none text-[0.8rem]', defaultClassNames.week_number),
        day: cn(
          'group/day relative aspect-square h-full w-full select-none p-0 text-center [&:first-child[data-selected=true]_button]:rounded-l-md [&:last-child[data-selected=true]_button]:rounded-r-md',
          defaultClassNames.day,
        ),
        // eslint-disable-next-line @typescript-eslint/naming-convention -- react day picker class names
        range_start: cn('bg-accent rounded-l-md', defaultClassNames.range_start),
        // eslint-disable-next-line @typescript-eslint/naming-convention -- react day picker class names
        range_middle: cn('rounded-none', defaultClassNames.range_middle),
        // eslint-disable-next-line @typescript-eslint/naming-convention -- react day picker class names
        range_end: cn('bg-accent rounded-r-md', defaultClassNames.range_end),
        today: cn(
          'bg-accent text-accent-foreground rounded-md data-[selected=true]:rounded-none has-[[data-selected-single=true]]:bg-transparent',
          defaultClassNames.today,
        ),
        outside: cn('text-muted-foreground aria-selected:text-muted-foreground', defaultClassNames.outside),
        disabled: cn('text-muted-foreground opacity-50', defaultClassNames.disabled),
        hidden: cn('invisible', defaultClassNames.hidden),
        ...classNames,
      }}
      components={{
        Root({
          className,
          rootRef,
          ...props
        }: {
          readonly rootRef?: React.Ref<HTMLDivElement>;
        } & React.HTMLAttributes<HTMLDivElement>) {
          return <div ref={rootRef} data-slot='calendar' className={cn(className)} {...props} />;
        },
        Chevron({
          className,
          orientation,
          ...props
        }: {
          readonly className?: string;
          readonly size?: number;
          readonly disabled?: boolean;
          readonly orientation?: 'up' | 'down' | 'left' | 'right';
        }) {
          if (orientation === 'left') {
            return <ChevronLeftIcon className={cn('size-4', className)} {...props} />;
          }

          if (orientation === 'right') {
            return <ChevronRightIcon className={cn('size-4', className)} {...props} />;
          }

          return <ChevronDownIcon className={cn('size-4', className)} {...props} />;
        },
        DayButton: CalendarDayButton,
        WeekNumber({ children, ...props }) {
          return (
            <td {...props}>
              <div className='flex size-(--cell-size) items-center justify-center text-center'>{children}</div>
            </td>
          );
        },
        ...components,
      }}
      {...props}
    />
  );
}

/**
 * Renders the standard focus-managed day button used by {@link Calendar}.
 *
 * @public
 * @example <caption>Supply the standard day button to a calendar.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { Calendar, CalendarDayButton } from '@taucad/ui/components/calendar';
 *
 * createElement(Calendar, { components: { DayButton: CalendarDayButton } });
 * ```
 */
function CalendarDayButton({
  className,
  day,
  modifiers,
  ...props
}: React.ComponentProps<typeof DayButton>): React.JSX.Element {
  const defaultClassNames = getDefaultClassNames();

  const ref = React.useRef<HTMLButtonElement>(null);
  React.useEffect(() => {
    if (modifiers['focused']) {
      ref.current?.focus();
    }
  }, [modifiers]);

  return (
    <Button
      ref={ref}
      variant='ghost'
      size='icon'
      data-day={day.date.toLocaleDateString()}
      data-selected-single={
        modifiers['selected'] && !modifiers['range_start'] && !modifiers['range_end']
          ? !modifiers['range_middle']
          : null
      }
      data-range-start={modifiers['range_start']}
      data-range-end={modifiers['range_end']}
      data-range-middle={modifiers['range_middle']}
      className={cn(
        'data-[range-middle=true]:text-accent-foreground flex aspect-square h-auto w-full min-w-(--cell-size) flex-col gap-1 leading-none font-normal group-data-[focused=true]/day:relative group-data-[focused=true]/day:z-10 group-data-[focused=true]/day:focus-outline data-[range-end=true]:rounded-md data-[range-end=true]:primary-action data-[range-middle=true]:rounded-none data-[range-middle=true]:bg-accent data-[range-start=true]:rounded-md data-[range-start=true]:primary-action data-[selected-single=true]:primary-action [&>span]:text-xs [&>span]:opacity-70',
        defaultClassNames.day,
        className,
      )}
      {...props}
    />
  );
}

export { Calendar, CalendarDayButton };
