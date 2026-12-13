import { MaterialSwatch } from '#cad/material-swatch.jsx';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@taucad/ui/components/select';

/**
 * A text-labelled enum option. A swatch supplements the name; it never replaces it.
 *
 * @public
 */
export type ParameterSelectOption = Readonly<{
  value: string;
  label: string;
  secondary?: string;
  swatch?: string;
  disabled?: boolean;
}>;

/**
 * A group of options in {@link ParameterSelect}; a group without a label shows its options without a heading.
 *
 * @public
 */
export type ParameterSelectGroup = Readonly<{
  label?: string;
  options: readonly ParameterSelectOption[];
}>;

/**
 * The parameter field density a pane body sets once for every field inside it (Mobile UI Policy, Rules 2 and 10):
 * `--param-field-h` is 24px under a fine pointer, 36px (`--control-size`) on a phone under a coarse pointer, and 28px
 * on a touch tablet (`md` up under a coarse pointer, compact touch: the desktop field 4px taller). Typed values take
 * 16px text under a coarse pointer so iOS does not zoom on focus. Parameters, Kinematics and Print compose it.
 *
 * @public
 */
export const parameterFieldDensityClass =
  '[--param-field-h:1.5rem] pointer-coarse:[--param-field-h:2.5rem] max-md:pointer-coarse:[--param-field-h:var(--control-size)] md:pointer-coarse:[--param-field-h:1.75rem] pointer-coarse:[&_input]:text-base';

/**
 * A parameter form's whole field surface: {@link parameterFieldDensityClass} with the fields' radius and colours. A
 * pane sets it once on its body; a page pushed from the pane (a phone's nested group) sets it again, since a page
 * portals out of the pane.
 *
 * @public
 */
export const parameterFieldSurfaceClass = `${parameterFieldDensityClass} [--param-field-radius:var(--radius-md)] [--param-field-color:var(--color-muted-foreground)] [--param-field-color-focus:var(--color-foreground)]`;

/**
 * A parameter field's height (`--param-field-h`, {@link parameterFieldDensityClass}), shared by the trigger and its
 * options so the selected option still lands on the trigger. The options are portaled outside the pane, so they read
 * the fallback and take the coarse-pointer height themselves: 40px on a phone, 28px on a touch tablet.
 */
const parameterFieldHeight = 'h-[var(--param-field-h,1.5rem)] py-0';
const parameterOptionHeight = `${parameterFieldHeight} pointer-coarse:h-10 md:pointer-coarse:h-7`;

/**
 * The class names of the Parameters select trigger, sized to the parameter field height.
 *
 * @public
 */
export const parameterSelectTriggerClass = `${parameterFieldHeight} min-w-0 flex-1 border-border/50 bg-muted text-(--param-field-color) shadow-none transition-colors hover:border-border hover:text-(--param-field-color-focus) focus-visible:border-border focus-visible:text-(--param-field-color-focus)`;

/**
 * The Parameters select presentation, shared by schema fields and print setup.
 *
 * @public
 */
export function ParameterSelect({
  id,
  label,
  value,
  groups,
  placeholder,
  isDisabled,
  shouldAutoFocus,
  onChange,
  onFocus,
  onBlur,
}: {
  readonly id?: string;
  readonly label: string;
  readonly value: string;
  readonly groups: readonly ParameterSelectGroup[];
  readonly placeholder?: string;
  readonly isDisabled?: boolean;
  readonly shouldAutoFocus?: boolean;
  readonly onChange: (value: string) => void;
  readonly onFocus?: () => void;
  readonly onBlur?: () => void;
}): React.JSX.Element {
  const item = (option: ParameterSelectOption): React.JSX.Element => (
    <SelectItem key={option.value} value={option.value} disabled={option.disabled} className={parameterOptionHeight}>
      {/* Full width, so the secondary's half is half the row rather than half of its own content. */}
      <span className='flex w-full min-w-0 items-center gap-1.5'>
        {option.swatch === undefined ? null : (
          <MaterialSwatch materials={[{ color: option.swatch, roughness: 0.35, metalness: 0 }]} />
        )}
        <span className='truncate'>{option.label}</span>
        {/* Short values ("72 %") stay whole; a long one ("Changing filament") takes at most half and truncates. */}
        {option.secondary === undefined ? null : (
          <span className='max-w-1/2 shrink-0 truncate text-muted-foreground tabular-nums'>{option.secondary}</span>
        )}
      </span>
    </SelectItem>
  );
  return (
    <Select size='sm' value={value} disabled={isDisabled} onValueChange={onChange}>
      <SelectTrigger
        id={id}
        autoFocus={shouldAutoFocus}
        aria-label={label}
        className={parameterSelectTriggerClass}
        onFocus={onFocus}
        onBlur={onBlur}
      >
        <SelectValue placeholder={placeholder ?? 'Choose an option'} />
      </SelectTrigger>
      <SelectContent>
        {groups.map((group, index) =>
          group.label === undefined ? (
            group.options.map(item)
          ) : (
            <SelectGroup key={`${group.label}-${String(index)}`} className='gap-0'>
              <SelectLabel>{group.label}</SelectLabel>
              {group.options.map(item)}
            </SelectGroup>
          ),
        )}
      </SelectContent>
    </Select>
  );
}
