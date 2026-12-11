import { Heading } from '@taucad/ui/components/heading';
import {
  Activity,
  Bot,
  Box,
  BriefcaseBusiness,
  Code2,
  Download,
  FolderOpen,
  Globe,
  History,
  Info,
  ListTree,
  MessageCircleIcon,
  Plus,
  Printer,
  Rotate3d,
  Share2,
  SlidersHorizontal,
  SquareTerminal,
  Terminal,
} from 'lucide-react';
import { CloseIcon } from '@taucad/ui/components/close-icon';
import { MoreIcon } from '@taucad/ui/components/more-icon';
import { useLayoutEffect, useRef, useState } from 'react';
import type { DockviewApi, IDockviewPanel } from 'dockview-react';
import { useDockviewPanels } from '#components/panes/dockview-tab-overflow-picker.js';
import {
  Drawer,
  DrawerAction,
  DrawerBar,
  DrawerClose,
  DrawerContent,
  DrawerTitle,
  DrawerDescription,
  DrawerDivider,
  drawerBarTitleClass,
} from '@taucad/ui/components/drawer';
import { Button } from '@taucad/ui/components/button';
import { cn } from '@taucad/ui/utils/cn';
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent } from '@taucad/ui/components/dropdown-menu';
import { FileSelector } from '@taucad/files-ui/components/files/file-selector';
import { isViewPanel, useViewerTabActions, viewerViewActionItems } from '#components/panes/viewer-tab-context-menu.js';
import type { ViewerFileActions } from '#routes/w.$workspace.$project/chat-viewer-dockview.js';
import { MobileWorkbenchNavigation, projectWorkbenchDestinations } from '#components/mobile-workbench-navigation.js';
import type {
  MobileWorkbenchDestination,
  MobileWorkbenchDestinationCue,
} from '#components/mobile-workbench-navigation.js';
import type { MobilePanelId } from '@taucad/ui-core/constants/editor.constants';
import { useFeature } from '#flags/use-feature.js';
import { paneTitle } from '#workbench-records/pane-titles.js';
import { isSurfaceShipped } from '#workbench-records/surface-availability.js';

/** Every mobile surface, by its workbench title, so label, sheet name and accessible name agree (I6). */
export const chatTabs = [
  { id: 'chat', label: 'Chat', icon: <MessageCircleIcon /> },
  { id: 'files', label: 'Files', icon: <FolderOpen /> },
  { id: 'parameters', label: paneTitle('parameters'), icon: <SlidersHorizontal /> },
  // The stage: the 3D model itself. The Workbench `model` pane is the Model tree (EQ5).
  { id: 'viewer', label: 'Model', icon: <Box /> },
  { id: 'editor', label: 'Editor', icon: <Code2 /> },
  { id: 'model-tree', label: paneTitle('model'), icon: <ListTree /> },
  { id: 'kinematics', label: paneTitle('kinematics'), icon: <Rotate3d /> },
  { id: 'print', label: paneTitle('print'), icon: <Printer /> },
  { id: 'browser', label: paneTitle('browser'), icon: <Globe /> },
  { id: 'revisions', label: paneTitle('revisions'), icon: <History /> },
  { id: 'agents', label: paneTitle('agents'), icon: <Bot /> },
  { id: 'jobs', label: paneTitle('jobs'), icon: <BriefcaseBusiness /> },
  { id: 'details', label: paneTitle('details'), icon: <Info /> },
  { id: 'converter', label: paneTitle('export'), icon: <Download /> },
  { id: 'share', label: paneTitle('share'), icon: <Share2 /> },
  { id: 'kernel', label: paneTitle('kernel'), icon: <Activity /> },
  { id: 'console', label: paneTitle('console'), icon: <Terminal /> },
  { id: 'terminal', label: paneTitle('terminal'), icon: <SquareTerminal /> },
] as const satisfies Array<{
  id: MobilePanelId;
  label: string;
  icon: React.ReactNode;
}>;

export type SurfaceGroup = {
  readonly label: 'Design' | 'Activity' | 'Project' | 'Diagnostics';
  readonly surfaces: readonly MobilePanelId[];
};

/**
 * The surfaces All lists, grouped as the desktop Workbench launcher groups them: everything the primary destinations
 * (Chat, Parameters, Model) do not already reach (D9).
 */
export const secondarySurfaceGroups: readonly SurfaceGroup[] = [
  { label: 'Design', surfaces: ['model-tree', 'kinematics', 'print'] },
  { label: 'Activity', surfaces: ['browser', 'revisions', 'agents', 'jobs'] },
  { label: 'Project', surfaces: ['files', 'editor', 'converter', 'share', 'details'] },
  { label: 'Diagnostics', surfaces: ['kernel', 'console', 'terminal'] },
];

/** Every surface All can list, whatever the flags. */
export const secondarySurfaces: readonly MobilePanelId[] = secondarySurfaceGroups.flatMap(({ surfaces }) => surfaces);

/**
 * The All groups this person can open, gated as the desktop launcher gates them: Browser in the desktop app only, Jobs
 * nowhere, Print behind Machines, Telemetry and Console behind debug mode.
 *
 * @param groups - A page's groups; the project page's by default.
 * @returns The visible groups, without empty ones.
 */
export function useVisibleSurfaceGroups(
  groups: readonly SurfaceGroup[] = secondarySurfaceGroups,
): readonly SurfaceGroup[] {
  const isMachinesEnabled = useFeature('machines');
  const isTauDebugEnabled = useFeature('tauDebug');
  return groups.flatMap((group) => {
    const surfaces = group.surfaces.filter(
      (id) =>
        isSurfaceShipped(id) &&
        (id !== 'print' || isMachinesEnabled) &&
        ((id !== 'kernel' && id !== 'console') || isTauDebugEnabled),
    );
    return surfaces.length === 0 ? [] : [{ ...group, surfaces }];
  });
}

/** A mobile surface's title. */
export function surfaceTitle(id: MobilePanelId): string {
  return chatTabs.find((tab) => tab.id === id)?.label ?? id;
}

/**
 * OP87: the All sheet has no group cards. Each group is its muted header followed directly by its pills on the drawer
 * ground, and a pill takes the card ground (`--drawer-card`) instead of the grey fill; the current one keeps the
 * selected treatment. The grid's 4px padding keeps each pill's reach inside it, room a card's padding gave before.
 */
const allPillClass =
  'border-transparent bg-(--drawer-card) shadow-none hover:bg-accent dark:bg-(--drawer-card) dark:hover:bg-accent edge-needed:border-(--control-edge)';
const allPillVariant = (isCurrent: boolean): 'secondary' | 'outline' => (isCurrent ? 'secondary' : 'outline');
const allPillLook = (isCurrent: boolean): string | undefined => (isCurrent ? undefined : allPillClass);

/** The file a view shows, for its actions page's title: its name, or the view's title without one. */
const fileNameOf = (panel: IDockviewPanel): string => {
  const entryPath: unknown = panel.params?.['entryPath'];
  return typeof entryPath === 'string' ? (entryPath.split('/').pop() ?? entryPath) : (panel.api.title ?? 'View');
};

/**
 * One view in All: a pill that shows it, and its ⋯, which pushes the view's actions page (Mobile UI Policy, Rule 14).
 * The page is titled with the file's name and holds the desktop tab menu's actions from the same hook, as two cards:
 * what the file offers, then closing. No strip-order closes and no split: a phone has neither.
 */
function AllViewRow({
  panel,
  viewerApi,
  name,
  onShow,
  onNavigate,
  onMenuCloseAutoFocus,
}: {
  readonly panel: IDockviewPanel;
  readonly viewerApi: DockviewApi;
  readonly name: string | undefined;
  readonly onShow: () => void;
  readonly onNavigate: (surface: 'editor' | 'files') => void;
  readonly onMenuCloseAutoFocus: (event: Event) => void;
}): React.JSX.Element {
  const actions = useViewerTabActions({ api: panel.api, params: panel.params, containerApi: viewerApi, onNavigate });
  const title = `${name ? `${name} · ` : ''}${panel.api.title ?? 'Untitled view'}`;
  const isCurrent = panel.id === viewerApi.activePanel?.id;
  return (
    <div data-view-id={panel.id} className='flex min-w-0 gap-1'>
      <Button
        variant={allPillVariant(isCurrent)}
        size='default'
        controlSize='chrome'
        aria-current={isCurrent ? 'page' : undefined}
        className={cn('min-w-0 flex-1 justify-start', allPillLook(isCurrent))}
        onClick={onShow}
      >
        <Box aria-hidden />
        <span className='truncate'>{title}</span>
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant='outline'
            size='icon'
            controlSize='chrome'
            aria-label={`More actions for ${title}`}
            className={allPillClass}
          >
            <MoreIcon aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent drawerTitle={fileNameOf(panel)} onCloseAutoFocus={onMenuCloseAutoFocus}>
          {viewerViewActionItems(actions)}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

const surfaceById = new Map<MobilePanelId, (typeof chatTabs)[number]>(chatTabs.map((tab) => [tab.id, tab]));

export function ChatInterfaceNav({
  className,
  activeTab,
  onTabChange,
  chatCue,
  viewerApi,
  viewerNames,
  fileActions,
  isSheetOpen = false,
  isAllOpen: isAllOpenProperty,
  onAllOpenChange,
  destinations = projectWorkbenchDestinations,
  surfaceGroups = secondarySurfaceGroups,
}: {
  readonly className?: string;
  /** The bar's destinations, in order (a page's surface profile); the project page's by default. */
  readonly destinations?: readonly MobileWorkbenchDestination[];
  /** The groups All lists (a page's surface profile); the project page's by default. */
  readonly surfaceGroups?: readonly SurfaceGroup[];
  /**
   * Whether a workbench drawer is open over the bar (OP50): the bar hides under it, and under the All sheet (OP51),
   * and shows again when the drawer closes to the Model view.
   */
  readonly isSheetOpen?: boolean;
  readonly activeTab: MobilePanelId;
  readonly onTabChange: (id: MobilePanelId) => void;
  /** A decision or failure waiting in the chat, shown on Chat while another surface has the sheet (I5). */
  readonly chatCue?: MobileWorkbenchDestinationCue;
  /** Existing viewer panels, including distinct saved views of the same file. */
  readonly viewerApi?: DockviewApi;
  readonly viewerNames?: ReadonlyMap<string, string>;
  /** Creates a fresh viewer, including another view of an already-open file. */
  readonly fileActions?: ViewerFileActions;
  /**
   * Controlled open state of the All sheet, for a host that opens it from elsewhere too (a pane's switcher capsule,
   * OP15); omit to let the bar own it.
   */
  readonly isAllOpen?: boolean;
  readonly onAllOpenChange?: (open: boolean) => void;
}): React.ReactNode {
  const [isAllOpenInternal, setAllOpenInternal] = useState(false);
  const isAllOpen = isAllOpenProperty ?? isAllOpenInternal;
  const setAllOpen = (open: boolean): void => {
    setAllOpenInternal(open);
    onAllOpenChange?.(open);
  };
  const views = useDockviewPanels(viewerApi);
  // Choosing a surface hands focus to that surface; All must not take it back as it closes.
  const hasChosenSurface = useRef(false);
  const hasChosenView = useRef(false);
  const sheetRef = useRef<HTMLDivElement>(null);
  // All has no dialog trigger, so Radix has nowhere to return focus; it goes back to what opened All.
  const opener = useRef<HTMLElement | undefined>(undefined);
  const groups = useVisibleSurfaceGroups(surfaceGroups);
  /* However All opens (its tab or a pane's switcher capsule), nothing is chosen yet and focus returns to what opened
     it. Before the sheet's own focus move, which runs in its passive effects. */
  const wasAllOpen = useRef(isAllOpen);
  useLayoutEffect(() => {
    if (isAllOpen && !wasAllOpen.current) {
      hasChosenSurface.current = false;
      hasChosenView.current = false;
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    }
    wasAllOpen.current = isAllOpen;
  }, [isAllOpen]);
  const active =
    activeTab === 'viewer'
      ? 'model'
      : destinations.includes(activeTab as MobileWorkbenchDestination)
        ? activeTab
        : 'all';
  return (
    <>
      <MobileWorkbenchNavigation
        className={className}
        active={isAllOpen ? 'all' : active}
        shown={destinations}
        isHidden={isSheetOpen || isAllOpen}
        isAllOpen={isAllOpen}
        cues={chatCue && activeTab !== 'chat' ? { chat: chatCue } : undefined}
        onSelect={(id) => {
          if (id === 'all') {
            setAllOpen(true);
          } else {
            onTabChange(id === 'model' ? 'viewer' : id);
          }
        }}
      />
      <Drawer open={isAllOpen} onOpenChange={setAllOpen}>
        <DrawerContent
          ref={sheetRef}
          /* OP51: All docks over the tab bar like the workbench panes, full width on the safe area, and is never dimmed
             under a scrim (OP50). It stays modal: focus stays inside it, and a tap on the page behind closes it. */
          placement='docked'
          overlayClassName='bg-transparent'
          className='outline-none'
          onOpenAutoFocus={(event) => {
            // Vaul leaves focus on the opener, outside the modal the page is hidden behind; the sheet takes it (T6).
            event.preventDefault();
            sheetRef.current?.focus({ preventScroll: true });
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (hasChosenView.current) {
              document.querySelector<HTMLElement>('nav[aria-label="Workbench"] [aria-current="page"]')?.focus();
            } else if (!hasChosenSurface.current && opener.current?.isConnected) {
              opener.current.focus({ preventScroll: true });
            }
          }}
        >
          {/* Rule 6a: Close at the start, the title centred, as every drawer header is. */}
          <DrawerBar
            start={
              <DrawerClose asChild>
                <DrawerAction aria-label='Close'>
                  <CloseIcon aria-hidden className='size-4' />
                </DrawerAction>
              </DrawerClose>
            }
            end={<span aria-hidden />}
          >
            <DrawerTitle className={cn(drawerBarTitleClass, 'text-center')}>All surfaces</DrawerTitle>
          </DrawerBar>
          <DrawerDivider />
          <DrawerDescription className='sr-only'>Choose a workbench surface</DrawerDescription>
          <div
            className='min-h-0 overflow-y-auto pb-3'
            onFocusCapture={(event) => {
              const focused = event.target;
              // Radix wraps focus with preventScroll. Keep the focused action inside this scrollport,
              // but do not scroll All for events bubbling from a portaled picker or menu.
              if (!(focused instanceof HTMLElement) || !event.currentTarget.contains(focused)) {
                return;
              }
              if (focused.dataset['openViewFile'] === undefined) {
                focused.scrollIntoView({ block: 'nearest' });
              } else {
                // The first action belongs with the Views heading above it.
                event.currentTarget.scrollTop = 0;
              }
            }}
          >
            {viewerApi ? (
              <section aria-labelledby='all-views-title'>
                <Heading level={3} variant='overline' id='all-views-title' className='px-4 pt-3 text-muted-foreground'>
                  Views
                </Heading>
                <div data-slot='all-surfaces-grid' className='grid grid-cols-1 gap-2 px-3 py-1'>
                  <FileSelector
                    dataSource={fileActions?.dataSource}
                    selectedFile={undefined}
                    title='Open File'
                    description='Choose a file to open in a new view'
                    searchPlaceholder='Search files…'
                    isDisabled={!fileActions}
                    onSelect={(path) => {
                      fileActions?.openFile(path);
                      hasChosenSurface.current = true;
                      hasChosenView.current = true;
                      onTabChange('viewer');
                      setAllOpen(false);
                    }}
                  >
                    <Button
                      data-open-view-file
                      variant='outline'
                      size='default'
                      controlSize='chrome'
                      className={cn('justify-start', allPillClass)}
                      disabled={!fileActions}
                    >
                      <Plus aria-hidden />
                      Open file
                    </Button>
                  </FileSelector>
                  {views
                    .filter((panel) => isViewPanel(panel))
                    .map((panel) => (
                      <AllViewRow
                        key={panel.id}
                        panel={panel}
                        viewerApi={viewerApi}
                        name={viewerNames?.get(panel.id)}
                        onShow={() => {
                          hasChosenSurface.current = true;
                          hasChosenView.current = true;
                          panel.api.setActive();
                          onTabChange('viewer');
                          setAllOpen(false);
                        }}
                        onNavigate={(surface) => {
                          hasChosenSurface.current = true;
                          onTabChange(surface);
                          setAllOpen(false);
                        }}
                        onMenuCloseAutoFocus={(event) => {
                          if (hasChosenSurface.current) {
                            event.preventDefault();
                          } else if (!viewerApi.getPanel(panel.id)) {
                            event.preventDefault();
                            sheetRef.current?.querySelector<HTMLElement>('[data-open-view-file]')?.focus();
                          }
                        }}
                      />
                    ))}
                </div>
              </section>
            ) : null}
            {groups.map((group) => (
              <section key={group.label} aria-labelledby={`all-surfaces-${group.label}`}>
                <Heading
                  level={3}
                  variant='overline'
                  id={`all-surfaces-${group.label}`}
                  className='px-4 pt-3 text-muted-foreground'
                >
                  {group.label}
                </Heading>
                {/* Two columns at 320px, so the longest title keeps its whole word beside its icon. */}
                <div
                  data-slot='all-surfaces-grid'
                  className='grid grid-cols-[repeat(auto-fill,minmax(8rem,1fr))] gap-2 px-3 py-1'
                >
                  {group.surfaces.map((id) => {
                    const tab = surfaceById.get(id)!;
                    return (
                      <Button
                        key={id}
                        variant={allPillVariant(id === activeTab)}
                        size='default'
                        controlSize='chrome'
                        aria-current={id === activeTab ? 'page' : undefined}
                        className={cn('min-w-0 justify-start', allPillLook(id === activeTab))}
                        onClick={() => {
                          hasChosenSurface.current = true;
                          onTabChange(id);
                          setAllOpen(false);
                        }}
                      >
                        {tab.icon}
                        <span className='truncate'>{tab.label}</span>
                      </Button>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        </DrawerContent>
      </Drawer>
    </>
  );
}
