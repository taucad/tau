import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, Search } from 'lucide-react';
import { CloseIcon } from '@taucad/ui/components/close-icon';
import { DrawerAction } from '@taucad/ui/components/drawer';
import { HeaderBar } from '@taucad/ui/components/header-bar';
import { SearchInput } from '@taucad/ui/components/search-input';
import { HeaderSearch, HeaderSearchClose } from '@taucad/ui/components/header-search';
import { cn } from '@taucad/ui/utils/cn';

/*
 * The phone Settings header (A5, OP92, OP97): Back, the title and `[magnifier, Close]` at the end. A page fills the end
 * slot through `SettingsHeaderEnd` (Models' magnifier, Account's Save), which renders nothing where there is no phone
 * header (desktop), so the page keeps its own control there.
 */
const SettingsHeaderEndContext = createContext<HTMLElement | undefined>(undefined);

/** Provides the phone header's end slot to the section below it. */
export const SettingsHeaderEndProvider = SettingsHeaderEndContext.Provider;

/**
 * What the header's end controls tell the header, which lays out the bar around them: a search field that is open, and a
 * page's control in Close's place. React state, not a `:has()` rule on the bar that styles its slots (I7, S1 of
 * `docs/research/app-styling-performance.md`).
 */
type HeaderEndState = 'searchOpen' | 'replacesClose';

/** Counts one end control into a state while it holds it; the returned call counts it out. */
type HeaderEndReport = (state: HeaderEndState) => () => void;

/** The header's report, for the controls rendered inside it (the root's own search). */
const HeaderEndReportContext = createContext<HeaderEndReport | undefined>(undefined);

/** The header's report behind each end slot, for a section's controls, which reach the header only through the slot. */
const reportBySlot = new WeakMap<HTMLElement, HeaderEndReport>();

/**
 * Count this control into one of the header's states while `isHeld`, before the frame paints.
 *
 * @param report - The header's report, if the control is in a phone header.
 * @param state - The state the control holds.
 * @param isHeld - Whether it holds it now.
 */
function useHeaderEndState(report: HeaderEndReport | undefined, state: HeaderEndState, isHeld: boolean): void {
  useLayoutEffect(() => (isHeld && report ? report(state) : undefined), [report, state, isHeld]);
}

/**
 * Whether the section is drawn under the phone Settings header, whose end slot it can fill.
 *
 * @returns True on a phone inside Settings.
 */
export function useHasSettingsHeader(): boolean {
  return useContext(SettingsHeaderEndContext) !== undefined;
}

/**
 * Put controls in the phone Settings header's end slot, before Close. With `isReplacingClose` they take Close's place
 * (Account's Save, OP97). Outside a phone header it renders nothing.
 *
 * @param props - The controls, and whether they replace Close.
 * @returns The portal, or nothing.
 */
export function SettingsHeaderEnd({
  isReplacingClose = false,
  children,
}: {
  readonly isReplacingClose?: boolean;
  readonly children: ReactNode;
}): React.JSX.Element | undefined {
  const slot = useContext(SettingsHeaderEndContext);
  const report = slot === undefined ? undefined : reportBySlot.get(slot);
  useHeaderEndState(report, 'replacesClose', isReplacingClose);
  if (slot === undefined) {
    return undefined;
  }
  return createPortal(
    <HeaderEndReportContext.Provider value={report}>
      <div
        data-slot='settings-header-end'
        data-replaces-close={isReplacingClose ? '' : undefined}
        className='flex min-w-0 flex-1 items-center justify-end touch-gap-2'
      >
        {children}
      </div>
    </HeaderEndReportContext.Provider>,
    slot,
  );
}

/**
 * The phone Settings header: a chrome Back, the centred title, the page's end controls and Close. While its search field
 * is open the field takes the whole bar; while a page's control replaces Close, Close is hidden.
 *
 * @param props - Back, Close, the title, the root's own end controls and the ref of the slot pages fill.
 * @returns The header.
 */
export function SettingsSheetHeader({
  back,
  backLabel = 'Back to Settings',
  close,
  end,
  endSlotRef,
  children,
}: {
  readonly back?: () => void;
  readonly backLabel?: string;
  readonly close: () => void;
  /** The root's own end controls (its search), before Close. */
  readonly end?: ReactNode;
  /** Where a section puts its end controls (see {@link SettingsHeaderEnd}). */
  readonly endSlotRef?: React.RefCallback<HTMLElement>;
  readonly children: ReactNode;
}): React.JSX.Element {
  const [held, setHeld] = useState<Readonly<Record<HeaderEndState, number>>>({ searchOpen: 0, replacesClose: 0 });
  const report = useCallback<HeaderEndReport>((state) => {
    setHeld((current) => ({ ...current, [state]: current[state] + 1 }));
    return () => {
      setHeld((current) => ({ ...current, [state]: current[state] - 1 }));
    };
  }, []);
  const attachEndSlot = useCallback<React.RefCallback<HTMLElement>>(
    (element) => {
      if (element) {
        reportBySlot.set(element, report);
      }
      endSlotRef?.(element);
    },
    [report, endSlotRef],
  );
  const isSearchOpen = held.searchOpen > 0;
  /* Hidden under an open search, and behind a page's control in its place (Account's Save). */
  const closeAction = (
    <DrawerAction
      type='button'
      aria-label='Close settings'
      data-settings-close=''
      className={cn((isSearchOpen || held.replacesClose > 0) && 'hidden')}
      onClick={close}
    >
      <CloseIcon aria-hidden className='size-5' strokeWidth={1.5} />
    </DrawerAction>
  );
  return (
    <header data-slot='settings-sheet-header' className='shrink-0 border-b'>
      <HeaderBar
        data-search={isSearchOpen ? 'open' : undefined}
        className={cn(
          'min-h-15 py-2',
          /* An open search field takes the bar: no Back, title or Close beside it. It sits 16px from the header's top
             and bottom, as far as from its sides, so the field has even space all round. */
          'data-[search=open]:py-4 data-[search=open]:grid-cols-[minmax(0,1fr)] data-[search=open]:[&>[data-slot=header-bar-start]]:hidden data-[search=open]:[&>[data-slot=header-bar-title]]:hidden',
        )}
        start={
          back ? (
            <DrawerAction type='button' aria-label={backLabel} onClick={back}>
              <ChevronLeft aria-hidden className='size-6 -translate-x-[0.5px]' strokeWidth={1.25} />
            </DrawerAction>
          ) : (
            /* The root is a sheet's first level: Close at the start, as every sheet and pane header has it (Rule 6a). */
            closeAction
          )
        }
        end={
          <HeaderEndReportContext.Provider value={report}>
            {end}
            <div ref={attachEndSlot} data-slot='settings-header-end-slot' className='contents' />
            {/* A page under the root keeps Close at the end, beside Back (an iOS pushed page's Done). */}
            {back ? closeAction : null}
          </HeaderEndReportContext.Provider>
        }
      >
        {children}
      </HeaderBar>
    </header>
  );
}

/**
 * A page's search in the Settings header (A5, OP92): a 44 px chrome magnifier that turns into the focused 44 px search
 * field with an X. The X, or Escape in the field, clears it and returns focus to the magnifier.
 *
 * @param props - The field's name and placeholder, its value and whether it is open.
 * @returns The magnifier, or the field.
 */
export function SettingsHeaderSearch({
  label,
  placeholder,
  value,
  onValueChange,
  isOpen,
  onOpenChange,
  inputRef,
  onSubmit,
}: {
  readonly label: string;
  readonly placeholder: string;
  readonly value: string;
  readonly onValueChange: (value: string) => void;
  readonly isOpen: boolean;
  readonly onOpenChange: (isOpen: boolean) => void;
  readonly inputRef?: React.Ref<HTMLInputElement>;
  readonly onSubmit?: () => void;
}): React.JSX.Element {
  useHeaderEndState(useContext(HeaderEndReportContext), 'searchOpen', isOpen);
  const magnifierRef = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(isOpen);
  useEffect(() => {
    if (wasOpen.current && !isOpen) {
      magnifierRef.current?.focus();
    }
    wasOpen.current = isOpen;
  }, [isOpen]);
  const cancel = (): void => {
    onValueChange('');
    onOpenChange(false);
  };

  if (!isOpen) {
    return (
      <DrawerAction
        ref={magnifierRef}
        type='button'
        aria-label={label}
        data-slot='settings-search-trigger'
        onClick={() => {
          onOpenChange(true);
        }}
      >
        <Search aria-hidden className='size-5' />
      </DrawerAction>
    );
  }

  /* The shared header search: the 44 px capsule field, then the X that clears it and returns to the magnifier. */
  return (
    <HeaderSearch data-search-open=''>
      <form
        role='search'
        aria-label={label}
        className='flex min-w-0 flex-1'
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit?.();
        }}
      >
        <SearchInput
          ref={inputRef}
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- the magnifier opens the field to type in.
          autoFocus
          placement='header'
          containerClassName='min-w-0 flex-1'
          aria-label={label}
          placeholder={placeholder}
          value={value}
          onChange={(event) => {
            onValueChange(event.target.value);
          }}
          onClear={() => {
            onValueChange('');
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              cancel();
            }
          }}
        />
      </form>
      <HeaderSearchClose onClick={cancel} />
    </HeaderSearch>
  );
}
