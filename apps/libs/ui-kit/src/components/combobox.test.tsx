import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Combobox, ComboboxContent, ComboboxInput, ComboboxItem, ComboboxList } from '#components/combobox.js';

const items = ['Alpha', 'Beta'];

function Picker({
  withClear,
  defaultValue,
}: {
  readonly withClear: boolean;
  readonly defaultValue?: string;
}): React.JSX.Element {
  return (
    <Combobox items={items} defaultValue={defaultValue}>
      <ComboboxInput aria-label='Kernel' withClear={withClear} />
      <ComboboxContent>
        <ComboboxList>
          {(item: string) => (
            <ComboboxItem key={item} value={item}>
              {item}
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}

/** The trigger button: it wraps the chevron glyph, and the input group renames its slot. */
function getTrigger(): HTMLElement {
  const trigger = document.querySelector('[data-slot=combobox-trigger-icon]')?.closest('button');
  if (!trigger) {
    throw new Error('No combobox trigger');
  }
  return trigger;
}

function queryClear(): HTMLElement | undefined {
  return document.querySelector<HTMLElement>('[data-slot=combobox-clear]') ?? undefined;
}

/*
 * The clear button replaces the trigger while it shows. The computed `display` is a browser fact these jsdom suites
 * cannot see (no Tailwind sheet, no cascade), so they pin the two halves of it: the trigger's `data-placeholder` is
 * absent exactly while the clear button is mounted, and the trigger carries the class that hides it on that state.
 */
describe('ComboboxInput clear and trigger', () => {
  it('should mount the clear button exactly while the trigger has no placeholder mark', () => {
    render(<Picker withClear defaultValue='Beta' />);

    const clear = queryClear();
    expect(clear).toBeInTheDocument();
    expect(getTrigger()).not.toHaveAttribute('data-placeholder');

    fireEvent.click(clear!);

    expect(queryClear()).toBeUndefined();
    expect(getTrigger()).toHaveAttribute('data-placeholder');
  });

  it('should hide the trigger while the clear button shows, only when the input offers a clear button', () => {
    const { unmount } = render(<Picker withClear />);
    expect(getTrigger()).toHaveClass('not-data-placeholder:hidden');
    unmount();

    render(<Picker withClear={false} defaultValue='Beta' />);
    expect(queryClear()).toBeUndefined();
    expect(getTrigger()).not.toHaveClass('not-data-placeholder:hidden');
  });

  it('should style the trigger from its own state, not from a group that contains the clear button', () => {
    render(<Picker withClear defaultValue='Beta' />);

    // A `group-has-*` class compiles to a `:has()` followed by a combinator (app-styling-performance, S1).
    expect(getTrigger().className).not.toMatch(/group-has-/u);
  });
});
