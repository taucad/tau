/**
 * One settings choice row's control (OP93, OP77, R3-7). On a phone it is a rich-row `ComboBoxResponsive`, so inside the
 * Settings page host it pushes a nested page with the row's label as its title and the options as one grouped card
 * (icon, description, the check); from `md` up it keeps its `Select`, so desktop is unchanged. The suggested option
 * carries its badge only inside the open choice, after the option's name, never on the closed control (OP77).
 */
import type { ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { Button } from '@taucad/ui/components/button';
import { ComboBoxResponsive } from '@taucad/ui/components/combobox-responsive';
import type { ComboBoxRow } from '@taucad/ui/components/combobox-responsive';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@taucad/ui/components/select';
import { useIsMobile } from '@taucad/ui/hooks/use-mobile';
import { cn } from '@taucad/ui/utils/cn';

/** One option of a {@link SettingsChoice}. */
export type SettingsChoiceOption<Value extends string> = Readonly<{
  value: Value;
  name: string;
  /** One muted line under the name, on the phone's choice page. */
  description?: string;
  /** The option's icon on the phone's choice page. */
  icon?: ReactNode;
  /** A qualifier shown after the name inside the open choice only ("Suggested"). */
  badge?: string;
}>;

/**
 * A settings row's single choice: a nested page on a phone, a `Select` from `md` up.
 *
 * @param props - The row's label (the page title and the control's name), the options, the value and its writer.
 * @returns The control.
 */
export function SettingsChoice<Value extends string>({
  label,
  description,
  options,
  value,
  onValueChange,
  triggerClassName,
}: {
  /** The row's label: the control's accessible name and the pushed page's title. */
  readonly label: string;
  /** What the choice sets, for screen readers on the phone's page. */
  readonly description?: string;
  readonly options: ReadonlyArray<SettingsChoiceOption<Value>>;
  readonly value: Value;
  readonly onValueChange: (value: Value) => void;
  /** The desktop `Select` trigger's width. */
  readonly triggerClassName?: string;
}): React.JSX.Element {
  const isMobile = useIsMobile();
  const selected = options.find((option) => option.value === value);
  const choose = (next: string): void => {
    const option = options.find((each) => each.value === next);
    if (option !== undefined) {
      onValueChange(option.value);
    }
  };

  if (isMobile) {
    const rows: ComboBoxRow[] = options.map((option) => ({
      value: option.value,
      title: option.name,
      ...(option.description === undefined ? {} : { description: option.description }),
      ...(option.badge === undefined ? {} : { badge: { text: option.badge } }),
      ...(option.icon === undefined ? {} : { leading: { icon: option.icon } }),
    }));
    return (
      <ComboBoxResponsive
        title={label}
        description={description ?? label}
        groups={[{ key: 'options', rows }]}
        value={value}
        onSelect={choose}
      >
        {/* The row's value and a chevron (OP3): the value shows in full, with no badge (OP77). */}
        <Button
          variant='ghost'
          data-slot='settings-choice-trigger'
          aria-label={label}
          className='max-w-full justify-end gap-1 font-normal text-muted-foreground'
        >
          <span className='min-w-0 truncate'>{selected?.name}</span>
          <ChevronRight aria-hidden className='size-4 shrink-0' />
        </Button>
      </ComboBoxResponsive>
    );
  }

  return (
    <Select size='md' value={value} onValueChange={choose}>
      <SelectTrigger className={cn('max-w-full', triggerClassName)} aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          // The badge sits outside the item's text, so the closed trigger shows the name alone (OP77, D19).
          <SelectItem key={option.value} value={option.value} textValue={option.name} badge={option.badge}>
            {option.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
