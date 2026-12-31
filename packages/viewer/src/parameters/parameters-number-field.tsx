import * as React from 'react';
import { SliderInput } from '@taucad/ui/components/slider-input';
import { Tooltip, TooltipContent, TooltipTrigger } from '@taucad/ui/components/tooltip';
import { cn } from '@taucad/ui/utils/cn';

type ParametersNumberFieldProperties = {
  readonly value: number;
  readonly formattedValue?: string;
  readonly editingValue?: string;
  readonly isApproximation?: boolean;
  readonly diagnostic?: string;
  readonly unit?: string;
  /** Progressive disclosure: lines the unit chip reveals on hover, also read as the field's description. */
  readonly details?: readonly string[];
  readonly rangeMin: number;
  readonly rangeMax: number;
  /** False when `rangeMin` only starts a scrub window rather than being the value's minimum. */
  readonly hasMinimum?: boolean;
  /** False when `rangeMax` only ends a scrub window rather than being the value's maximum. */
  readonly hasMaximum?: boolean;
  readonly step: number;
  /** The default, marked on the track of a field with both limits. */
  readonly marker?: number;
  readonly id?: string;
  readonly shouldAutoFocus?: boolean;
  readonly isReadOnly?: boolean;
  // oxlint-disable-next-line react-js/boolean-prop-naming -- mirrors native input prop
  readonly disabled?: boolean;
  readonly className?: string;
  readonly 'aria-label'?: string;
  readonly onSliderChange: (value: number) => void;
  readonly onSliderRelease: (value: number) => void;
  readonly onSliderCancel?: () => void;
  readonly onValueChange: (value: number) => void;
  readonly onTextChange: (text: string) => void;
  readonly onEnter?: () => void;
  readonly onEscape?: () => void;
  readonly onFocusChange: (isFocused: boolean) => void;
};

const approximationDetail = 'Rounded to 4 significant figures';

const UnitIndicator = ({
  unit,
  isApproximation,
  details,
}: {
  readonly unit: string;
  readonly isApproximation: boolean;
  readonly details: readonly string[];
}): React.ReactNode => {
  if (!unit) {
    return null;
  }
  const lines = isApproximation ? [...details, approximationDetail] : details;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          aria-label={isApproximation ? approximationDetail : undefined}
          aria-hidden={isApproximation ? undefined : true}
          className={cn(
            'flex h-[var(--param-field-h,1.5rem)] min-w-6 items-center px-1 justify-center text-[11px] text-muted-foreground select-none',
            lines.length === 0 && 'pointer-events-none',
          )}
        >
          <span
            className={cn(
              'inline-flex flex-col items-center justify-center font-mono text-[10px]',
              unit.length <= 2 ? 'tracking-wide' : unit.length <= 3 ? 'tracking-normal' : 'tracking-tight',
            )}
          >
            {isApproximation ? (
              <span className='-mb-0.5 text-[0.6rem] leading-none text-muted-foreground'>&asymp;</span>
            ) : null}
            <span className={cn(isApproximation && 'leading-none')}>{unit}</span>
          </span>
        </span>
      </TooltipTrigger>
      {lines.length > 0 ? (
        <TooltipContent className='flex flex-col items-start gap-0.5'>
          {lines.map((line) => (
            <span key={line}>{line}</span>
          ))}
        </TooltipContent>
      ) : null}
    </Tooltip>
  );
};

/**
 * A numeric parameter field: a slider input with an optional unit indicator, diagnostic text and screen-reader details.
 *
 * @param properties - The value, range, unit, presentation and change handlers.
 * @returns The field.
 * @public
 */
export const ParametersNumberField = ({
  value,
  formattedValue,
  editingValue,
  isApproximation = false,
  diagnostic,
  unit,
  details = [],
  rangeMin,
  rangeMax,
  hasMinimum,
  hasMaximum,
  step,
  marker,
  id,
  shouldAutoFocus,
  isReadOnly,
  disabled,
  className,
  'aria-label': ariaLabel,
  onSliderChange,
  onSliderRelease,
  onSliderCancel,
  onValueChange,
  onTextChange,
  onEnter,
  onEscape,
  onFocusChange,
}: ParametersNumberFieldProperties): React.JSX.Element => {
  const descriptionId = React.useId();
  const detailsId = React.useId();
  const trailingAdornment = unit ? (
    <UnitIndicator unit={unit} isApproximation={isApproximation} details={details} />
  ) : undefined;
  const describedBy = [diagnostic ? descriptionId : undefined, details.length > 0 ? detailsId : undefined]
    .filter(Boolean)
    .join(' ');

  return (
    <>
      <SliderInput
        value={value}
        displayValue={formattedValue}
        editingValue={editingValue}
        min={rangeMin}
        max={rangeMax}
        hasMinimum={hasMinimum}
        hasMaximum={hasMaximum}
        step={step}
        stepBase={0}
        marker={marker}
        inputId={id}
        shouldAutoFocus={shouldAutoFocus}
        isReadOnly={isReadOnly}
        trailingAdornment={trailingAdornment}
        disabled={disabled}
        className={cn(
          'h-[var(--param-field-h,1.5rem)] w-full rounded-[var(--param-field-radius,var(--radius-md))] bg-muted text-right text-[var(--param-field-color,var(--color-muted-foreground))] text-sm',
          'transition-colors hover:text-[var(--param-field-color-focus,var(--color-foreground))] focus-within:bg-background focus-within:text-[var(--param-field-color-focus,var(--color-foreground))]',
          /* The text field's edge colours, for the outline a phone draws (`phoneFieldOutlineClass`): no width from `md` up. */
          'border-border/50 hover:border-border focus-within:border-border',
          trailingAdornment ? 'pl-2' : 'px-2',
          disabled && 'opacity-50',
          className,
        )}
        aria-label={ariaLabel ?? 'Parameter value'}
        aria-describedby={describedBy || undefined}
        aria-valuetext={unit ? `${formattedValue ?? String(value)} ${unit}` : undefined}
        onScrubChange={onSliderChange}
        onScrubCommit={onSliderRelease}
        onScrubCancel={onSliderCancel}
        onInputCommit={onValueChange}
        onInputChange={onTextChange}
        onInputEnter={onEnter}
        onInputEscape={onEscape}
        onFocusChange={onFocusChange}
      />
      {diagnostic ? (
        <span id={descriptionId} className='text-xs text-muted-foreground'>
          {diagnostic}
        </span>
      ) : null}
      {details.length > 0 ? (
        <span id={detailsId} className='sr-only'>
          {details.join('. ')}
        </span>
      ) : null}
    </>
  );
};
