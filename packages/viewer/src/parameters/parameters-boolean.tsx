import { useSyncExternalStore } from 'react';
import { ButtonBase } from '@taucad/ui/components/button-base';
import { Switch, SwitchIndicator } from '@taucad/ui/components/switch';
import { cn } from '@taucad/ui/utils/cn';

type ParametersBooleanProps = {
  // oxlint-disable-next-line react-js/boolean-prop-naming -- third-party component prop
  readonly value: boolean;
  readonly onChange: (value: boolean) => void;
  readonly name?: string;
  /**
   * Whether the switch sits in a parameter row positioned to hold it (`relative`, the Parameters pane's switch row).
   * Under a coarse pointer the row is then the control itself (Mobile UI Policy, Rules 1 and 2): one `switch` that
   * fills the row and draws the switch's look at its trailing edge, so the drawn control is the 44px touch row rather
   * than an 18px track. A fine pointer keeps the switch.
   */
  readonly isRowControl?: boolean;
} & Omit<React.ComponentProps<typeof Switch>, 'value' | 'onChange'>;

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
 * A switch that edits a boolean parameter.
 *
 * @param properties - The value, change handler and switch props.
 * @returns The switch.
 * @public
 */
export function ParametersBoolean({
  value,
  onChange,
  isRowControl = false,
  ...properties
}: ParametersBooleanProps): React.JSX.Element {
  const isCoarse = useSyncExternalStore(subscribeCoarse, readCoarse, readServerCoarse);
  const isChecked = Boolean(value);
  if (isRowControl && isCoarse) {
    const { className, disabled, size, checked, onCheckedChange, defaultChecked, onClick, ...button } = properties;
    void size;
    void checked;
    void onCheckedChange;
    void defaultChecked;
    return (
      <ButtonBase
        {...(button as React.ComponentProps<typeof ButtonBase>)}
        type='button'
        role='switch'
        aria-checked={isChecked}
        disabled={disabled}
        data-slot='parameter-switch-row'
        data-state={isChecked ? 'checked' : 'unchecked'}
        /* The row's whole box: the name and the reset and hint actions sit above it (`z-10`), the track at its end. */
        className={cn('absolute inset-0 flex cursor-action items-center justify-end', className)}
        onClick={(event) => {
          onClick?.(event);
          if (!event.defaultPrevented) {
            onChange(!isChecked);
          }
        }}
      >
        <SwitchIndicator isChecked={isChecked} />
      </ButtonBase>
    );
  }
  return (
    <Switch
      size='md'
      checked={isChecked}
      onCheckedChange={(checkedValue) => {
        onChange(checkedValue);
      }}
      {...properties}
    />
  );
}
