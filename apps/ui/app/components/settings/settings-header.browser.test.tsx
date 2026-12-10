import '#styles/global.css';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import {
  SettingsHeaderEnd,
  SettingsHeaderEndProvider,
  SettingsHeaderSearch,
  SettingsSheetHeader,
} from '#components/settings/settings-header.js';

/** The phone Settings header with a section below it, as `SettingsSurface` draws them. */
function PhoneSettings({
  end,
  section,
}: {
  readonly end?: ReactNode;
  readonly section?: ReactNode;
}): React.JSX.Element {
  const [slot, setSlot] = useState<HTMLElement>();
  return (
    <>
      <SettingsSheetHeader
        back={() => undefined}
        close={() => undefined}
        end={end}
        endSlotRef={(element) => {
          setSlot(element ?? undefined);
        }}
      >
        Models
      </SettingsSheetHeader>
      <SettingsHeaderEndProvider value={slot}>{section}</SettingsHeaderEndProvider>
    </>
  );
}

function HeaderSearch({ isOpen }: { readonly isOpen: boolean }): React.JSX.Element {
  return (
    <SettingsHeaderSearch
      label='Search models'
      placeholder='Search models…'
      value=''
      isOpen={isOpen}
      onValueChange={() => undefined}
      onOpenChange={() => undefined}
    />
  );
}

const displayOf = (element: Element | undefined): string => {
  if (!element) {
    throw new Error('No such element');
  }
  return getComputedStyle(element).display;
};

const bar = (): HTMLElement => {
  const element = document.querySelector<HTMLElement>('[data-slot=header-bar]');
  if (!element) {
    throw new Error('No header bar');
  }
  return element;
};

const startDisplay = (): string => displayOf(bar().querySelector(':scope > [data-slot=header-bar-start]') ?? undefined);
const titleDisplay = (): string => displayOf(bar().querySelector(':scope > [data-slot=header-bar-title]') ?? undefined);
const closeDisplay = (): string => displayOf(bar().querySelector('[data-settings-close]') ?? undefined);
const columnCount = (): number => getComputedStyle(bar()).gridTemplateColumns.split(' ').length;

describe('the phone Settings header around an open search or a page’s own end control (S1, I7)', () => {
  afterEach(() => {
    cleanup();
  });

  it('should draw Back, the title and Close at rest', async () => {
    render(<PhoneSettings end={<HeaderSearch isOpen={false} />} />);
    await screen.findByRole('button', { name: 'Search models' });
    expect(startDisplay()).not.toBe('none');
    expect(titleDisplay()).not.toBe('none');
    expect(closeDisplay()).not.toBe('none');
    expect(columnCount()).toBe(3);
  });

  it('should give the whole bar to the root’s open search', async () => {
    render(<PhoneSettings end={<HeaderSearch isOpen />} />);
    await screen.findByRole('searchbox', { name: 'Search models' });
    expect(startDisplay()).toBe('none');
    expect(titleDisplay()).toBe('none');
    expect(closeDisplay()).toBe('none');
    expect(columnCount()).toBe(1);
  });

  it('should give the whole bar to a page’s open search in the end slot', async () => {
    render(
      <PhoneSettings
        section={
          <SettingsHeaderEnd>
            <HeaderSearch isOpen />
          </SettingsHeaderEnd>
        }
      />,
    );
    await screen.findByRole('searchbox', { name: 'Search models' });
    expect(startDisplay()).toBe('none');
    expect(titleDisplay()).toBe('none');
    expect(closeDisplay()).toBe('none');
    expect(columnCount()).toBe(1);
  });

  it('should keep Back, the title and Close beside a page’s closed search', async () => {
    render(
      <PhoneSettings
        section={
          <SettingsHeaderEnd>
            <HeaderSearch isOpen={false} />
          </SettingsHeaderEnd>
        }
      />,
    );
    await screen.findByRole('button', { name: 'Search models' });
    expect(startDisplay()).not.toBe('none');
    expect(titleDisplay()).not.toBe('none');
    expect(closeDisplay()).not.toBe('none');
    expect(columnCount()).toBe(3);
  });

  it('should hide Close behind a page’s control that replaces it, and only Close', async () => {
    render(
      <PhoneSettings
        section={
          <SettingsHeaderEnd isReplacingClose>
            <button type='button'>Save</button>
          </SettingsHeaderEnd>
        }
      />,
    );
    await screen.findByRole('button', { name: 'Save' });
    expect(closeDisplay()).toBe('none');
    expect(startDisplay()).not.toBe('none');
    expect(titleDisplay()).not.toBe('none');
  });

  it('should bring Close back once the replacing control leaves', async () => {
    const { rerender } = render(
      <PhoneSettings
        section={
          <SettingsHeaderEnd isReplacingClose>
            <button type='button'>Save</button>
          </SettingsHeaderEnd>
        }
      />,
    );
    await screen.findByRole('button', { name: 'Save' });
    rerender(<PhoneSettings section={null} />);
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(closeDisplay()).not.toBe('none');
  });
});
