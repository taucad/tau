import { useSyncExternalStore } from 'react';
import { menuItemIconClass, menuItemLayoutClass } from '@taucad/ui/components/menu.variants';
import { useIsMobile } from '@taucad/ui/hooks/use-mobile';
import { cn } from '@taucad/ui/utils/cn';
import { ParametersNumberField } from '#parameters/parameters-number-field.jsx';

const coarseQuery = '(pointer: coarse)';

const subscribeCoarse = (onChange: () => void): (() => void) => {
  if (typeof globalThis.matchMedia !== 'function') {
    return () => undefined;
  }
  const query = globalThis.matchMedia(coarseQuery);
  query.addEventListener('change', onChange);
  return () => {
    query.removeEventListener('change', onChange);
  };
};

const readCoarse = (): boolean =>
  typeof globalThis.matchMedia === 'function' && globalThis.matchMedia(coarseQuery).matches;

const readServerCoarse = (): boolean => false;

/**
 * Whether viewer settings show as a sheet's rows (OP86): on a phone, where the menu is a drawer, and under a coarse
 * pointer, where a touch tablet's popover takes the same fields. A desktop popover under a fine pointer keeps its menu
 * slider rows.
 *
 * @returns Whether the number rows take the Parameters pane's number field.
 * @internal
 */
export function useIsSettingsSheet(): boolean {
  const isMobile = useIsMobile();
  const isCoarse = useSyncExternalStore(subscribeCoarse, readCoarse, readServerCoarse);
  return isMobile || isCoarse;
}

type SettingsNumberRowProps = Readonly<{
  /** The row's label, which also names the field. */
  label: React.ReactNode;
  /** The field's accessible name. */
  'aria-label': string;
  icon?: React.ReactNode;
  value: number;
  min: number;
  max: number;
  /** False when `min` only starts the drag window. */
  hasMinimum?: boolean;
  /** False when `max` only ends the drag window. */
  hasMaximum?: boolean;
  step: number;
  unit?: string;
  /** Starts the label where an inset row's (a radio's) label starts. */
  isInset?: boolean;
  /**
   * A dragged, stepped or typed value; the row's owner refuses a value outside its bounds, as the menu row does. With
   * `onValueCommit` it is only a drag's live value, a preview.
   */
  onValueChange: (value: number) => void;
  /** A released drag or a typed value, when applying a value costs more than showing it (`MenuSliderItem`'s rule). */
  onValueCommit?: (value: number) => void;
  /** A drag abandoned: go back to the value before it. Only with `onValueCommit`. */
  onValueCancel?: () => void;
}>;

/* Typing in the field must not reach a menu's typeahead, nor a press start the drawer's drag. */
const keepKeysInField = (event: React.KeyboardEvent<HTMLDivElement>): void => {
  if (event.key.length === 1) {
    event.stopPropagation();
  }
};

const keepPointerInField = (event: React.PointerEvent<HTMLDivElement>): void => {
  event.stopPropagation();
};

/**
 * A viewer settings number row in a sheet (OP86): the row's icon and label, then the Parameters pane's number field (a
 * slider with an editable value and its unit, `ParametersNumberField`) fitted to the rest of the row, so nothing
 * overflows at 320 px and the value can be typed. Enter or leaving the field commits a typed value.
 *
 * @param props - The label, value, bounds and change handler.
 * @returns The row.
 * @internal
 */
export function SettingsNumberRow({
  label,
  'aria-label': ariaLabel,
  icon,
  value,
  min,
  max,
  hasMinimum,
  hasMaximum,
  step,
  unit,
  isInset = false,
  onValueChange,
  onValueCommit,
  onValueCancel,
}: SettingsNumberRowProps): React.JSX.Element {
  return (
    <div
      role='group'
      aria-label={ariaLabel}
      data-slot='settings-number-row'
      /* In a menu drawer it is one of the card's rows: its icon, text and the dividers around it line up with theirs.
         It holds a field and does nothing itself, so pressing the field neither lights it nor hides its dividers. */
      data-drawer-row=''
      data-drawer-row-static=''
      className={cn(
        'flex min-h-9 w-full min-w-0 items-center gap-3 px-2 py-1 text-sm pointer-coarse:min-h-11 md:pointer-coarse:min-h-9',
        'in-[[data-slot=dropdown-menu-drawer-items]]:relative in-[[data-slot=dropdown-menu-drawer-items]]:px-4 in-[[data-slot=dropdown-menu-drawer-items]]:[--drawer-row-gap:0.75rem] in-[[data-slot=dropdown-menu-drawer-items]]:[--drawer-row-inset:1rem]',
        isInset && 'pl-8',
      )}
      onKeyDown={keepKeysInField}
      onPointerDown={keepPointerInField}
    >
      <span className={cn(menuItemLayoutClass, menuItemIconClass, 'min-w-0 flex-1 truncate')}>
        {icon}
        <span className='truncate'>{label}</span>
      </span>
      <div className='w-36 max-w-[50%] shrink-0'>
        <ParametersNumberField
          value={value}
          unit={unit}
          rangeMin={min}
          rangeMax={max}
          hasMinimum={hasMinimum}
          hasMaximum={hasMaximum}
          step={step}
          aria-label={ariaLabel}
          className='[--param-field-h:2.25rem]'
          onSliderChange={onValueChange}
          onSliderRelease={onValueCommit ?? onValueChange}
          onSliderCancel={onValueCommit ? onValueCancel : undefined}
          onValueChange={onValueCommit ?? onValueChange}
          onTextChange={() => undefined}
          onFocusChange={() => undefined}
        />
      </div>
    </div>
  );
}
