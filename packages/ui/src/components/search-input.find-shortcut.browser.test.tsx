import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '#components/dialog.js';
import { KeyboardProvider } from '#components/keyboard.js';
import { SearchInput } from '#components/search-input.js';
import { getPlatform } from '#utils/keys.js';

/* Cmd+F (Ctrl+F off macOS) focuses a page's search field, as its own find, and hands the press back to the browser's
   find when no field can take it. */

afterEach(() => {
  cleanup();
});

/** Presses the find shortcut on the focused element and reports whether the app took it. */
function pressFind(): boolean {
  const isMac = getPlatform() === 'mac';
  const event = new KeyboardEvent('keydown', {
    key: 'f',
    metaKey: isMac,
    ctrlKey: !isMac,
    bubbles: true,
    cancelable: true,
  });
  (document.activeElement ?? document.body).dispatchEvent(event);
  return event.defaultPrevented;
}

function Field({
  label,
  value = 'bracket',
  hasFindShortcut = true,
}: {
  readonly label: string;
  readonly value?: string;
  readonly hasFindShortcut?: boolean;
}): React.JSX.Element {
  return (
    <SearchInput
      readOnly={false}
      aria-label={label}
      hasFindShortcut={hasFindShortcut}
      value={value}
      onChange={() => undefined}
      onClear={() => undefined}
    />
  );
}

describe('SearchInput find shortcut', () => {
  it('should focus the field and select its text', () => {
    render(
      <KeyboardProvider>
        <button type='button'>Elsewhere</button>
        <Field label='Search settings' />
      </KeyboardProvider>,
    );
    screen.getByRole('button', { name: 'Elsewhere' }).focus();

    expect(pressFind()).toBe(true);

    const field = screen.getByRole<HTMLInputElement>('searchbox', { name: 'Search settings' });
    expect(field).toHaveFocus();
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, 'bracket'.length]);
  });

  it('should hand a second press to the browser find', () => {
    render(
      <KeyboardProvider>
        <Field label='Search settings' />
      </KeyboardProvider>,
    );
    screen.getByRole('searchbox', { name: 'Search settings' }).focus();

    expect(pressFind()).toBe(false);
  });

  it('should skip a field behind a modal for the one in it', () => {
    render(
      <KeyboardProvider>
        <div aria-hidden='true'>
          <Field label='Search projects' />
        </div>
        <div role='dialog' aria-modal='true'>
          <Field label='Search settings' />
        </div>
      </KeyboardProvider>,
    );

    expect(pressFind()).toBe(true);
    expect(screen.getByRole('searchbox', { name: 'Search settings' })).toHaveFocus();
  });

  it('should give the press to the search in an open dialog, not the page search behind it', async () => {
    render(
      <KeyboardProvider>
        <Field label='Search projects' />
        <Dialog open>
          <DialogContent>
            <DialogTitle>Settings</DialogTitle>
            <DialogDescription>Personal and workspace settings.</DialogDescription>
            <Field label='Search settings' />
          </DialogContent>
        </Dialog>
      </KeyboardProvider>,
    );
    const settingsSearch = await screen.findByRole('searchbox', { name: 'Search settings' });
    /* The dialog opens with its search focused; the user has since moved on, to the close control. */
    screen.getByRole('button', { name: /close/i }).focus();

    expect(pressFind()).toBe(true);
    expect(settingsSearch).toHaveFocus();
  });

  it('should leave the press to a code editor that has focus', () => {
    render(
      <KeyboardProvider>
        <div className='cm-editor'>
          <div role='textbox' tabIndex={0} aria-label='Code' />
        </div>
        <Field label='Search settings' />
      </KeyboardProvider>,
    );
    screen.getByRole('textbox', { name: 'Code' }).focus();

    expect(pressFind()).toBe(false);
    expect(screen.getByRole('textbox', { name: 'Code' })).toHaveFocus();
  });

  it('should leave the press alone when the field does not opt in, or is disabled or hidden', () => {
    render(
      <KeyboardProvider>
        <Field label='Not opted in' hasFindShortcut={false} />
        <div hidden>
          <Field label='Hidden' />
        </div>
        <SearchInput disabled hasFindShortcut aria-label='Disabled' onClear={() => undefined} />
      </KeyboardProvider>,
    );

    expect(pressFind()).toBe(false);
    expect(document.body).toHaveFocus();
  });
});
