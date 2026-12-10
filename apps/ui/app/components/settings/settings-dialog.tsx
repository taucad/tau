import { Heading } from '@taucad/ui/components/heading';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { RefCallback } from 'react';
import { ChevronRight } from 'lucide-react';
import { CloseIcon } from '@taucad/ui/components/close-icon';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@taucad/ui/components/dialog';
import { useSettingsDialog } from '#hooks/use-settings-dialog.js';
import type { SettingsSection } from '@taucad/settings-ui/components/settings/settings-section';
import { useKeybinding } from '@taucad/ui/components/keyboard';
import { useIsMobile } from '@taucad/ui/hooks/use-mobile';
import { PushPageHostProvider, pushPageHostClass, usePushPageHostState } from '@taucad/ui/components/view-stack';

import { cn } from '@taucad/ui/utils/cn';
import { Button } from '@taucad/ui/components/button';
import { ButtonBase } from '@taucad/ui/components/button-base';
import { SearchInput } from '@taucad/ui/components/search-input';
import { searchSurfaceFrame, useSearchSurface } from '@taucad/ui/components/search-surface';
import {
  DrawerGroupLabel,
  DrawerList,
  drawerGroupCardClass,
  drawerRowAttributes,
  drawerRowClass,
} from '@taucad/ui/components/drawer';
import {
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
} from '#components/ui/sidebar.js';
import type { SettingId } from '@taucad/settings-ui/components/settings/settings-catalogue';
import { searchSettings, useSettingsSections } from '#components/settings/settings-registry.js';
import { DeferredSettingsContent } from '#components/settings/deferred-settings-content.js';
import {
  SettingsHeaderEndProvider,
  SettingsHeaderSearch,
  SettingsSheetHeader,
} from '#components/settings/settings-header.js';

/** URL-backed settings navigation with a searchable catalogue of individual controls. */
export function SettingsDialog(): React.JSX.Element {
  const { isOpen, section: activeSection, target, open, close } = useSettingsDialog();
  // A section behind a flag that is off is absent: its deep link lands on General.
  const sections = useSettingsSections();
  useKeybinding({ key: ',', modKey: true }, () => {
    open();
  });
  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (!nextOpen) {
        close();
      }
    },
    [close],
  );
  // A menu item that opens settings has already unmounted, with focus on the body, by the time the
  // dialog renders. Remember the last focus while closed, resolved to its menu's trigger while the
  // menu still exists.
  const lastFocus = useRef<HTMLElement>(undefined);
  useEffect(() => {
    if (isOpen) {
      return;
    }
    const remember = (event: FocusEvent): void => {
      lastFocus.current = event.target instanceof Element ? resolveOpener(event.target) : undefined;
    };
    document.addEventListener('focusin', remember);
    return () => {
      document.removeEventListener('focusin', remember);
    };
  }, [isOpen]);
  return (
    <Dialog open={isOpen} onOpenChange={handleOpenChange}>
      {isOpen ? (
        <SettingsSurface
          activeSection={sections.some(({ id }) => id === activeSection) ? activeSection : 'general'}
          openSection={open}
          close={close}
          linkedSetting={target}
          lastFocus={lastFocus}
        />
      ) : null}
    </Dialog>
  );
}

/**
 * Resolve the element that opened settings. A menu item or popover row unmounts as settings opens,
 * so focus goes back to the trigger that opened that menu instead, through any nested menus.
 */
function resolveOpener(element: Element): HTMLElement | undefined {
  let current: Element | undefined = element;
  for (let depth = 0; current instanceof HTMLElement && depth < 4; depth++) {
    const layer: HTMLElement | undefined =
      current.closest<HTMLElement>('[role=menu], [role=listbox], [data-radix-popper-content-wrapper]') ?? undefined;
    if (!layer) {
      return current;
    }
    const owner: Element = layer.querySelector('[role=menu], [role=listbox], [role=dialog]') ?? layer;
    const document_: Document = current.ownerDocument;
    const ids: string[] = [layer.id, owner.id].filter((id) => id !== '');
    const controller: Element | undefined =
      ids
        .map((id) => document_.querySelector(`[aria-controls="${CSS.escape(id)}"]`))
        .find((trigger) => trigger !== null) ?? undefined;
    current = controller ?? document_.querySelector('[aria-expanded="true"][aria-haspopup]') ?? undefined;
  }
  return undefined;
}

/** The section a plain open lands on; on a phone it opens the section list instead. */
const defaultSection: SettingsSection = 'general';

/** Settings presentation with navigation supplied by the owning host. */
export function SettingsSurface({
  activeSection,
  openSection,
  close,
  linkedSetting,
  isEmbedded = false,
  lastFocus,
}: {
  readonly activeSection: SettingsSection;
  readonly openSection: (section?: SettingsSection, target?: SettingId) => void;
  readonly close: () => void;
  readonly linkedSetting?: string;
  readonly isEmbedded?: boolean;
  /** Where focus last was before the host opened settings, for when the opener has since unmounted. */
  readonly lastFocus?: React.RefObject<HTMLElement | undefined>;
}): React.JSX.Element {
  const { Content, Title, Description } = isEmbedded ? embeddedParts : dialogParts;
  const isMobile = useIsMobile();
  // The phone sheet publishes the visual viewport on itself while it is open (Mobile UI Policy, Rule 5).
  const surfaceReference = useSearchSurface<HTMLDivElement>();
  // A picker in a section pushes a page over it on a phone, never a drawer, and stays open on a choice (OP93).
  const {
    host: pageHost,
    isPushed: isPagePushed,
    layerRef: pageLayer,
    handleEscape: handlePageEscape,
  } = usePushPageHostState({ close, isKeptOnSelect: true });
  const [query, setQuery] = useState('');
  // The phone root searches from a header magnifier, not an always-on field (OP92).
  const [isHeaderSearchOpen, setIsHeaderSearchOpen] = useState(false);
  // The phone section header's end slot, which a section fills (Models' search, Account's Save).
  const [headerEndSlot, setHeaderEndSlot] = useState<HTMLElement>();
  const headerEndSlotRef = useCallback<RefCallback<HTMLElement>>((element) => {
    setHeaderEndSlot(element ?? undefined);
  }, []);
  const [searchDestination, setDestination] = useState<{ section: SettingsSection; id?: string }>();
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLElement>(null);
  // Settings opens from the URL rather than a dialog trigger, so the dialog has no trigger to return
  // focus to. Whatever held focus when the surface mounted is the opener.
  const [opener] = useState(() =>
    typeof document === 'undefined' || !document.activeElement || document.activeElement === document.body
      ? undefined
      : resolveOpener(document.activeElement),
  );
  // State, not a ref: the dialog mounts its content after the first effects run, and a
  // deep link opening the dialog has to wait for it.
  const [content, setContent] = useState<HTMLDivElement>();
  const contentRef = useCallback<RefCallback<HTMLDivElement>>((element) => {
    setContent(element ?? undefined);
  }, []);
  // Phones show one level at a time. A plain open (`open()` writes the default section) starts on
  // the section list; an open that names another section or a setting lands on its detail.
  // `?settings=general` therefore lands on the list on a phone, as do `/settings` and
  // `/settings/general`, which redirect to it: the URL cannot tell "General" from "settings".
  const [isListShown, setIsListShown] = useState(() => activeSection === defaultSection && !linkedSetting);
  const [request, setRequest] = useState({ section: activeSection, setting: linkedSetting });
  if (request.section !== activeSection || request.setting !== linkedSetting) {
    setRequest({ section: activeSection, setting: linkedSetting });
    setIsListShown(false);
  }
  // The list row (or search result) that opened the detail takes focus back when the list returns.
  const returnFocusKey = useRef<string>(undefined);
  const isReturning = useRef(false);
  const showsList = isMobile && isListShown;
  const showsDetail = !isMobile || !isListShown;
  const sections = useSettingsSections();
  const results = useMemo(() => searchSettings(query, sections), [query, sections]);
  const isSearching = query.trim().length > 0;
  // The root searches every entry of every section: a header magnifier only above 8 of them (OP92 (1)).
  const isRootSearchable = sections.reduce((total, section) => total + section.entries.length, 0) > 8;
  const active = sections.find((section) => section.id === activeSection)!;

  // A deep link from outside the dialog (`?setting=`) reveals its control like a search result does.
  // Navigating inside the dialog drops the parameter, so a present link is always the latest request.
  const linkedDestination = useMemo(
    () => (linkedSetting ? { section: activeSection, id: linkedSetting } : undefined),
    [activeSection, linkedSetting],
  );
  const destination = linkedDestination ?? searchDestination;

  useEffect(() => {
    if (!destination || destination.section !== activeSection) {
      return;
    }
    if (!content) {
      return;
    }
    let frame: number;
    const reveal = (): boolean => {
      const target = destination.id
        ? content.querySelector<HTMLElement>(`#settings-${CSS.escape(destination.id)}`)
        : undefined;
      if (!target) {
        return false;
      }
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'center' });
      return true;
    };
    // Billing and filesystem destinations may arrive after their data finishes loading.
    const observer = new MutationObserver(() => {
      if (content.ownerDocument.activeElement !== content) {
        observer.disconnect();
        return;
      }
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (content.ownerDocument.activeElement === content && reveal()) {
          observer.disconnect();
        }
      });
    });
    frame = requestAnimationFrame(() => {
      if (!reveal()) {
        content.focus({ preventScroll: true });
        content.scrollTo({ top: 0 });
        if (destination.id) {
          observer.observe(content, { childList: true, subtree: true });
        }
      }
    });
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [activeSection, content, destination]);

  useEffect(() => {
    if (!showsList || !isReturning.current) {
      return;
    }
    isReturning.current = false;
    const key = returnFocusKey.current ?? `section:${activeSection}`;
    const row = listRef.current?.querySelector<HTMLElement>(`[data-return-focus="${CSS.escape(key)}"]`);
    (row ?? searchRef.current)?.focus();
  }, [activeSection, showsList]);

  const navigate = (section: SettingsSection, id?: string): void => {
    openSection(section);
    setDestination({ section, id });
    returnFocusKey.current = id ? `setting:${id}` : `section:${section}`;
    setIsListShown(false);
  };
  const showList = (): void => {
    isReturning.current = true;
    setIsListShown(true);
  };
  const clearSearch = (): void => {
    setQuery('');
    searchRef.current?.focus();
  };
  const submitSearch = (): void => {
    const first = results[0];
    if (first?.entries[0]) {
      navigate(first.section.id, first.entries[0].id);
    }
  };

  const search = (
    <form
      className='relative'
      role='search'
      aria-label='Search settings'
      onSubmit={(event) => {
        event.preventDefault();
        submitSearch();
      }}
    >
      {/* A sheet search: 44px under a coarse pointer at every width (OP33); a fine pointer keeps today's field. */}
      <SearchInput
        ref={searchRef}
        aria-label='Search settings'
        controlSize='chrome'
        placeholder='Search settings…'
        value={query}
        onClear={clearSearch}
        onChange={(event) => {
          setQuery(event.target.value);
        }}
      />
    </form>
  );

  const headerSearch: React.ComponentProps<typeof SettingsHeaderSearch> = {
    label: 'Search settings',
    placeholder: 'Search settings…',
    value: query,
    isOpen: isHeaderSearchOpen,
    inputRef: searchRef,
    onValueChange: setQuery,
    onOpenChange: setIsHeaderSearchOpen,
    onSubmit: submitSearch,
  };

  const region = (
    <div
      ref={contentRef}
      role='region'
      aria-label={`${active.label} settings`}
      tabIndex={-1}
      className={cn(
        'min-h-0 min-w-0 flex-1 overflow-y-auto focus-visible:focus-outline',
        /* A phone's section is a drawer page: its cards sit on the drawer's ground, as the section list's do. */
        isMobile ? 'bg-(--drawer-ground) p-4' : 'bg-muted/40 p-6 md:p-10',
      )}
    >
      <div
        className={cn(
          'mx-auto flex max-w-3xl flex-col gap-6 [&_[data-settings-section]]:gap-3 [&_[data-settings-section]]:border-0 [&_[data-settings-section]]:bg-transparent [&_[data-settings-section]]:py-0 [&_[data-settings-section]>[data-slot=card-content]]:rounded-xl [&_[data-settings-section]>[data-slot=card-content]]:py-4 [&_[data-settings-section]>[data-slot=card-content]:has(>[data-slot=settings-item])]:gap-0 [&_[data-settings-section]>[data-slot=card-content]>[data-slot=settings-item]:not(:first-child)]:pt-4 [&_[data-settings-section]>[data-slot=card-content]>[data-slot=settings-item]:not(:first-child)]:before:absolute [&_[data-settings-section]>[data-slot=card-content]>[data-slot=settings-item]:not(:first-child)]:before:inset-x-0 [&_[data-settings-section]>[data-slot=card-content]>[data-slot=settings-item]:not(:first-child)]:before:top-0 [&_[data-settings-section]>[data-slot=card-content]>[data-slot=settings-item]:not(:first-child)]:before:border-t [&_[data-settings-section]>[data-slot=card-content]>[data-slot=settings-item]:not(:first-child)]:before:border-border [&_[data-settings-section]>[data-slot=card-content]>[data-slot=settings-item]:not(:first-child)]:before:content-[""] [&_[data-settings-section]>[data-slot=card-content]>[data-slot=settings-item]:not(:last-child)]:pb-4 [&_[data-settings-section]>[data-slot=card-header]]:px-0 [&_[data-settings-section]>[data-slot=card-header]_[data-slot=card-description]]:hidden [&_[data-settings-section]>[data-slot=card-header]_[data-slot=card-title]]:text-sm [&_[data-settings-section]>[data-slot=card-header]_[data-slot=card-title]]:font-medium [&_[data-slot=card]]:shadow-none [&_h2]:text-sm [&_h2]:font-medium',
          /* A phone's cards are the drawer's group cards (Rule 5): the card fill on the ground, an edge only where the
             fill cannot carry it; a wider window keeps the bordered card. */
          isMobile
            ? cn(
                '[&_[data-settings-section]>[data-slot=card-content]]:bg-(--drawer-card) [&_[data-settings-section]>[data-slot=card-content]]:edge-needed:border [&_[data-settings-section]>[data-slot=card-content]]:edge-needed:border-(--control-edge)',
                '[&_[data-slot=settings-group]]:border-0 [&_[data-slot=settings-group]]:bg-(--drawer-card) [&_[data-slot=settings-group]]:edge-needed:border [&_[data-slot=settings-group]]:edge-needed:border-(--control-edge)',
                // A group's label is the drawer's muted group label (`DrawerGroupLabel`).
                '[&_h2]:text-muted-foreground',
              )
            : '[&_[data-settings-section]>[data-slot=card-content]]:border [&_[data-settings-section]>[data-slot=card-content]]:bg-card',
        )}
      >
        {isMobile ? null : (
          <Heading level={1} variant='title'>
            {active.label}
          </Heading>
        )}
        {/* Keyed by section, so a page pushed from one section never outlives a move to another (OP93). */}
        <DeferredSettingsContent key={activeSection} section={activeSection} />
      </div>
    </div>
  );

  return (
    <Content
      ref={isMobile ? surfaceReference : undefined}
      scroll='contained'
      className={cn(
        'h-[90dvh] max-w-[calc(100%-2rem)] grid-rows-[1fr] gap-0 overflow-hidden p-0 sm:max-w-6xl [&_[data-slot=input-group]]:bg-card [&_[data-slot=input]]:bg-card [&_[data-slot=select-trigger]]:bg-card [&_[data-slot=slider-input]]:bg-card [&_[data-slot=textarea]]:bg-card',
        // Phones get a full-screen sheet; its headers carry a 40px close in place of the corner glyph. It fills the
        // visual viewport, so the header's search stays on screen while the keyboard is open.
        isMobile &&
          cn(
            /* Header and page share the drawer's ground, as every phone sheet's do (Rule 6a). */
            'left-0 max-w-none translate-x-0 translate-y-0 rounded-none border-0 bg-(--drawer-ground) sm:max-w-none [&>[data-slot=dialog-close]]:hidden',
            searchSurfaceFrame(),
          ),
      )}
      onOpenAutoFocus={(event) => {
        // A deep link owns focus: its reveal moves it to the content, not the dialog's first button.
        if (linkedDestination) {
          event.preventDefault();
        }
        // The phone list opens on the header magnifier (OP92), past Close at the header's start (Rule 6a).
        const magnifier = isMobile
          ? event.currentTarget instanceof HTMLElement
            ? event.currentTarget.querySelector<HTMLElement>('[data-slot=settings-search-trigger]')
            : undefined
          : undefined;
        if (!event.defaultPrevented && magnifier) {
          event.preventDefault();
          magnifier.focus();
        }
      }}
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        const returnTo = opener ?? lastFocus?.current;
        if (returnTo?.isConnected) {
          returnTo.focus();
        }
      }}
      onEscapeKeyDown={(event) => {
        // A pushed page takes Escape first: it closes its search, steps back a view or closes itself.
        if (handlePageEscape(event)) {
          return;
        }
        if (isMobile && !isListShown) {
          event.preventDefault();
          showList();
        } else if (isMobile && isHeaderSearchOpen) {
          event.preventDefault();
          setQuery('');
          setIsHeaderSearchOpen(false);
        } else if (query) {
          event.preventDefault();
          clearSearch();
        }
      }}
    >
      {showsList ? null : <Title className='sr-only'>Settings</Title>}
      <Description className='sr-only'>Application settings and preferences</Description>
      <div className={cn('flex min-h-0 min-w-0 flex-col', !isMobile && 'md:flex-row')}>
        {isMobile && !showsList ? null : (
          <SettingsNavigationPane
            isMobile={isMobile}
            close={close}
            search={search}
            headerSearch={headerSearch}
            isSearchable={isRootSearchable}
            listRef={listRef}
            title={Title}
          >
            <SettingsNavigationItems
              results={results}
              isSearching={isSearching}
              activeSection={activeSection}
              destination={destination}
              isMobile={isMobile}
              navigate={navigate}
            />
          </SettingsNavigationPane>
        )}
        {/* One place in the tree for the section at every width, so crossing the phone breakpoint keeps what it
            holds open (a repository's Manage) instead of mounting it again. */}
        {showsDetail ? (
          <PushPageHostProvider value={pageHost}>
            <div
              data-pushed={isMobile && isPagePushed ? '' : undefined}
              className={cn(
                isMobile ? 'flex min-h-0 min-w-0 flex-1 flex-col' : 'contents',
                // While a page is pushed it replaces the section and its header, and scrolls on its own.
                pushPageHostClass,
                '[&_[data-slot=push-page]]:overflow-y-auto',
              )}
            >
              {isMobile ? (
                <SettingsSheetHeader close={close} back={showList} endSlotRef={headerEndSlotRef}>
                  <h2 className={sheetTitleClassName}>{active.label}</h2>
                </SettingsSheetHeader>
              ) : null}
              <SettingsHeaderEndProvider value={isMobile ? headerEndSlot : undefined}>
                {region}
              </SettingsHeaderEndProvider>
              <div ref={pageLayer} data-slot='push-page-layer' className='contents' />
            </div>
          </PushPageHostProvider>
        ) : null}
      </div>
    </Content>
  );
}

/** The navigation column on desktop; on a phone, the full-height section list with its own header. */
function SettingsNavigationPane({
  isMobile,
  close,
  search,
  headerSearch,
  isSearchable,
  listRef,
  title: Title,
  children,
}: {
  readonly isMobile: boolean;
  readonly close: () => void;
  readonly search: React.ReactNode;
  /** The phone header's magnifier and field (OP92). */
  readonly headerSearch: React.ComponentProps<typeof SettingsHeaderSearch>;
  /** Whether the catalogue has more than 8 entries to search, so the phone header shows its magnifier. */
  readonly isSearchable: boolean;
  readonly listRef: React.Ref<HTMLElement>;
  readonly title: SettingsTitle;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  return (
    <aside
      className={cn(
        'flex shrink-0 flex-col',
        isMobile
          ? 'min-h-0 flex-1 gap-2 bg-(--drawer-ground) pb-4'
          : /* The column's 16 px gap gives Close settings 8 px of reach above and below (Rule 1, a touch tablet). */
            'touch-gap-y-4 border-b bg-sidebar p-4 max-md:max-h-[45%] md:w-64 md:border-r md:border-b-0',
      )}
    >
      {isMobile ? (
        <SettingsSheetHeader close={close} end={isSearchable ? <SettingsHeaderSearch {...headerSearch} /> : undefined}>
          <Title className={sheetTitleClassName}>Settings</Title>
        </SettingsSheetHeader>
      ) : (
        <Button variant='ghost' className='w-full justify-start' onClick={close}>
          <CloseIcon aria-hidden='true' /> Close settings
        </Button>
      )}
      {isMobile ? null : <div>{search}</div>}
      <nav
        ref={listRef}
        aria-label='Settings navigation'
        className={cn('min-h-0 overflow-y-auto', isMobile && 'flex-1 pt-2')}
      >
        {children}
      </nav>
    </aside>
  );
}

/** Section rows, or search results while there is a query; a phone gets 44px rows with group labels. */
function SettingsNavigationItems({
  results,
  isSearching,
  activeSection,
  destination,
  isMobile,
  navigate,
}: {
  readonly results: ReturnType<typeof searchSettings>;
  readonly isSearching: boolean;
  readonly activeSection: SettingsSection;
  readonly destination: { section: SettingsSection; id?: string } | undefined;
  readonly isMobile: boolean;
  readonly navigate: (section: SettingsSection, id?: string) => void;
}): React.JSX.Element {
  const sections = useSettingsSections();
  const resultCount = results.reduce((total, group) => total + group.entries.length, 0);
  if (isSearching) {
    return (
      <div className='space-y-4'>
        <p role='status' className={cn('text-xs text-muted-foreground', isMobile ? 'px-8' : 'px-2')}>
          {resultCount === 0
            ? 'No settings found'
            : `${resultCount} ${resultCount === 1 ? 'setting' : 'settings'} found`}
        </p>
        {resultCount === 0 ? (
          <p className={cn('text-sm text-muted-foreground', isMobile ? 'px-8' : 'px-2')}>
            Try a setting name or a word like theme, models, or storage.
          </p>
        ) : null}
        {isMobile ? (
          <SettingsResultCards results={results} navigate={navigate} />
        ) : (
          results.map(({ section, entries }) => (
            <SidebarGroup key={section.id} role='group' aria-label={section.label} className='px-0'>
              <SidebarMenu>
                <SidebarMenuItem>
                  <SidebarMenuButton
                    className='text-muted-foreground'
                    data-return-focus={`section:${section.id}`}
                    onClick={() => {
                      navigate(section.id);
                    }}
                  >
                    <section.icon className='size-4 shrink-0' aria-hidden='true' />
                    <span>{section.label}</span>
                  </SidebarMenuButton>
                  <SidebarMenuSub>
                    {entries.map((entry) => (
                      <SidebarMenuSubItem key={entry.id}>
                        <SidebarMenuSubButton
                          asChild
                          title={entry.description}
                          isActive={destination?.section === activeSection && destination.id === entry.id}
                        >
                          <ButtonBase
                            data-return-focus={`setting:${entry.id}`}
                            onClick={() => {
                              navigate(section.id, entry.id);
                            }}
                          >
                            <span>
                              {entry.label}
                              {entry.matchedOption === undefined ? null : (
                                <span className='text-muted-foreground'> › {entry.matchedOption}</span>
                              )}
                            </span>
                          </ButtonBase>
                        </SidebarMenuSubButton>
                      </SidebarMenuSubItem>
                    ))}
                  </SidebarMenuSub>
                </SidebarMenuItem>
              </SidebarMenu>
            </SidebarGroup>
          ))
        )}
      </div>
    );
  }
  const groups = [...new Set(sections.map((section) => section.group))];
  if (isMobile) {
    /* A phone draws the sections as every drawer menu draws its groups: a muted label over one card of rows on the
       drawer's ground, cards parted by spacing alone, hairlines from the row text (Rule 5, OP21, OP59). A row is a drawer
       row, so it lights only while pressed or keyboard-focused, never for focus handed back to it. */
    return (
      <div data-slot='settings-list' className='flex flex-col gap-4'>
        {groups.map((group) => (
          <div key={group} role='group' aria-labelledby={`settings-list-group-${group}`}>
            <DrawerGroupLabel id={`settings-list-group-${group}`} className='mt-0'>
              {group}
            </DrawerGroupLabel>
            <DrawerList data-slot='settings-list-group' className={cn(drawerGroupCardClass, settingsCardRowsClass)}>
              {sections
                .filter((section) => section.group === group)
                .map((section) => (
                  <ButtonBase
                    key={section.id}
                    {...drawerRowAttributes}
                    data-return-focus={`section:${section.id}`}
                    className={cn(drawerRowClass, 'relative flex items-center')}
                    onClick={() => {
                      navigate(section.id);
                    }}
                  >
                    <section.icon aria-hidden='true' />
                    <span className='min-w-0 flex-1 truncate'>{section.label}</span>
                    <ChevronRight className='size-4 text-muted-foreground' aria-hidden='true' />
                  </ButtonBase>
                ))}
            </DrawerList>
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className='flex md:flex-col'>
      {groups.map((group) => (
        <SidebarGroup key={group} className='shrink-0 px-0'>
          <SidebarGroupLabel className='max-md:hidden'>{group}</SidebarGroupLabel>
          <SidebarMenu>
            {sections
              .filter((section) => section.group === group)
              .map((section) => (
                <SidebarMenuItem key={section.id}>
                  <SidebarMenuButton
                    isActive={activeSection === section.id}
                    data-return-focus={`section:${section.id}`}
                    onClick={() => {
                      navigate(section.id);
                    }}
                  >
                    <section.icon className='size-4' aria-hidden='true' />
                    <span>{section.label}</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
          </SidebarMenu>
        </SidebarGroup>
      ))}
    </div>
  );
}

/**
 * A phone Settings card's rows: a responsive menu card's 20px leading icon and 12px gap, so the row text, and the
 * hairline under it, start where every drawer menu's do.
 */
const settingsCardRowsClass =
  'flex flex-col [--drawer-row-gap:0.75rem] [--drawer-row-icon:1.25rem] [--drawer-row-inset:1rem] [&_[data-drawer-row]>svg:first-child]:size-5';

/**
 * The search results on a phone, as the drawer's grouped cards (Rule 5, OP59): one card per section under its muted
 * label, one 44px row per setting with a hairline from its text, and no tree guide. The card takes the fill and edge of
 * the Settings root's group cards, on the same ground.
 *
 * @param props - The results, grouped by section, and where a tapped row navigates.
 * @returns The cards.
 */
function SettingsResultCards({
  results,
  navigate,
}: {
  readonly results: ReturnType<typeof searchSettings>;
  readonly navigate: (section: SettingsSection, id?: string) => void;
}): React.JSX.Element {
  return (
    <>
      {results.map(({ section, entries }) => (
        <div key={section.id} role='group' aria-labelledby={`settings-result-group-${section.id}`}>
          <DrawerGroupLabel id={`settings-result-group-${section.id}`} className='mt-0'>
            {section.label}
          </DrawerGroupLabel>
          <DrawerList data-slot='settings-result-group' className={drawerGroupCardClass}>
            {entries.map((entry) => (
              <ButtonBase
                key={entry.id}
                {...drawerRowAttributes}
                data-return-focus={`setting:${entry.id}`}
                className={cn(drawerRowClass, 'relative flex items-center')}
                onClick={() => {
                  navigate(section.id, entry.id);
                }}
              >
                <span className='min-w-0 flex-1 truncate'>
                  {entry.label}
                  {entry.matchedOption === undefined ? null : (
                    <span className='text-muted-foreground'> › {entry.matchedOption}</span>
                  )}
                </span>
                <ChevronRight className='text-muted-foreground' aria-hidden='true' />
              </ButtonBase>
            ))}
          </DrawerList>
        </div>
      ))}
    </>
  );
}

const sheetTitleClassName = 'min-w-0 truncate text-base font-medium';

/** Embedded hosts already own their focus boundary; Escape that clears search stays inside. */
function EmbeddedSettingsContent({
  ref,
  children,
  className,
  onEscapeKeyDown,
}: React.ComponentProps<typeof DialogContent>): React.JSX.Element {
  return (
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- delegates Escape from the focused search field.
    <div
      ref={ref}
      className={cn(className, 'grid h-full w-full max-w-none sm:max-w-none')}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') {
          return;
        }

        onEscapeKeyDown?.(event.nativeEvent);
        if (event.nativeEvent.defaultPrevented) {
          event.stopPropagation();
        }
      }}
    >
      {children}
    </div>
  );
}

type SettingsTitle = React.ComponentType<{ readonly className?: string; readonly children: React.ReactNode }>;

function EmbeddedTitle({ children, ...props }: React.ComponentProps<'h2'>): React.JSX.Element {
  return <h2 {...props}>{children}</h2>;
}

function EmbeddedDescription(props: React.ComponentProps<'p'>): React.JSX.Element {
  return <p {...props} />;
}

/** Radix titles throw outside a Dialog root, so embedded hosts get plain landmarks. */
const embeddedParts = {
  Content: EmbeddedSettingsContent,
  Title: EmbeddedTitle as SettingsTitle,
  Description: EmbeddedDescription,
};
const dialogParts = { Content: DialogContent, Title: DialogTitle as SettingsTitle, Description: DialogDescription };
