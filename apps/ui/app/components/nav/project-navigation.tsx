import { memo, useCallback, useMemo, useState } from 'react';
import { ChevronDown, Cloud, Copy, Forward, Pencil, Plus, Trash2 } from 'lucide-react';
import { CloseIcon } from '@taucad/ui/components/close-icon';
import { useLocation, useNavigate, useNavigation } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import type { ProjectListItem } from '@taucad/project-library/types/project-library.types';
import { useProjects } from '#hooks/use-projects.js';
import { useProjectManager } from '#hooks/use-project-manager.js';
import { useAppUiPreferences } from '#hooks/use-app-ui-preferences.js';
import {
  projectChatIdFromSearch,
  projectChatUrl,
  projectUrl,
  projectUrlOr,
} from '@taucad/files-ui/utils/project-url.utils';
import { searchParameterName } from '@taucad/ui-core/constants/search-parameter.constants';
import { SidebarGroup, SidebarMenu, SidebarMenuButton, SidebarMenuItem } from '#components/ui/sidebar.js';
import { Button } from '@taucad/ui/components/button';
import { Skeleton } from '@taucad/ui/components/skeleton';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@taucad/ui/components/tooltip';
import { cn } from '@taucad/ui/utils/cn';
import { InlineTextEditor } from '#components/inline-text-editor.js';
import { ProjectChatList } from '#components/nav/project-chat-list.js';
import { sidebarDisclosureButtonClass } from '#components/nav/sidebar-disclosure.styles.js';
import { toast } from '@taucad/ui/components/sonner';
import { StatusMark } from '#components/nav/status-mark.js';
import { ProjectSyncStatus, projectSyncIndicator } from '#components/nav/project-sync-status.js';
import { useTauCloudIntent } from '#hooks/use-cloud-projects.js';
import {
  SidebarFailureRow,
  SidebarRowContextMenu,
  SidebarRowLink,
  SidebarRowMenuButton,
  SidebarRowReservedActions,
  sidebarRowButtonClass,
  sidebarRowClass,
  sidebarRowEditorClass,
} from '#components/nav/sidebar-row.js';
import type { SidebarRowMenuItems } from '#components/nav/sidebar-row.js';
import { CloseProjectDialog } from '#components/nav/project-close-dialogs.js';
import { useLiveProjectIds } from '#hooks/use-sessions.js';
import { useChatSessionStore } from '#hooks/chat-session-store-provider.js';
import type { ProjectClosePlan } from '#services/chat-session-store.js';
import { selectProjectFacts, useProjectSidebarRow, useSidebarCommands } from '#hooks/use-sidebar-status.js';

import { NativeFileManagerIcon, useOpenProjectInFileManager } from '#hooks/use-native-file-manager.js';
import { isServedProjectLocator } from '#lib/served-page.js';

const projectsPerPage = 5;

/** Skeleton bars drawn while the first listing is pending: one page, at a name's varied widths. */
const skeletonWidths = ['w-24', 'w-16', 'w-28', 'w-20', 'w-24'] as const;

/** What a sidebar project row draws: a listed project. */
export type SidebarProject = Pick<ProjectListItem, 'id' | 'projectId' | 'name' | 'lastActivityAt' | 'slugs'> &
  Partial<Pick<ProjectListItem, 'locator'>>;

export const sortProjectsByActivity = <Row extends Pick<ProjectListItem, 'id' | 'lastActivityAt'>>(
  projects: readonly Row[],
): Row[] =>
  [...projects].sort((left, right) => right.lastActivityAt - left.lastActivityAt || left.id.localeCompare(right.id));

export function ProjectNavigation({ className }: { readonly className?: string }): React.JSX.Element {
  const { projects, isLoading, error, deleteProject, duplicateProject, updateName } = useProjects();
  const { createChat } = useProjectManager();
  const { isProjectExpanded, setProjectDisclosure } = useAppUiPreferences();
  const queryClient = useQueryClient();
  const chatSessions = useChatSessionStore();
  const navigate = useNavigate();
  const navigation = useNavigation();
  const location = useLocation();
  const [editingProjectId, setEditingProjectId] = useState<string | undefined>();
  const [visibleCount, setVisibleCount] = useState(projectsPerPage);
  const liveProjectIds = useLiveProjectIds();
  /* Until the first listing answers, the list draws one page of skeleton rows. */
  const isAwaitingListing = isLoading && projects.length === 0;
  /* One flat list by last activity only (sidebar hierarchy blueprint Q11, amending sidebar v2 EQ2): what is running is not moved up,
   * and nothing on the list says what is running. The project open on screen is always listed, at its place inside
   * the cap or else as the last row (Q15), so the one lit row always has a row to light. */
  const sortedProjects = useMemo(() => sortProjectsByActivity(projects), [projects]);
  const visibleProjects = useMemo(() => {
    const page = sortedProjects.slice(0, visibleCount);
    const open = sortedProjects
      .slice(visibleCount)
      .find((project) => project.slugs !== undefined && location.pathname === projectUrlOr(project.slugs));
    return open === undefined ? page : [...page, open];
  }, [location.pathname, sortedProjects, visibleCount]);
  const isKnownEmpty = !isLoading && !error && projects.length === 0;
  const pendingUrl = navigation.location ? `${navigation.location.pathname}${navigation.location.search}` : undefined;

  const { search } = location;
  /* The row handlers take the row they act on, so every row gets the same functions and a row re-renders only when
   * its own props change (U2). */
  const handleToggle = useCallback(
    async (project: SidebarProject, isExpanded: boolean): Promise<unknown> =>
      setProjectDisclosure(project.id, !isExpanded),
    [setProjectDisclosure],
  );
  const handleOpen = useCallback(
    (project: SidebarProject, isExpanded: boolean): void => {
      if (!isExpanded) {
        void setProjectDisclosure(project.id, true);
      }
    },
    [setProjectDisclosure],
  );
  /* `isActive` gates the merge: the open project's parameters belong to its own
   * URL, so they travel with a chat switch but never onto another project. */
  const handleCreateChat = useCallback(
    async (project: SidebarProject, isActive: boolean): Promise<void> => {
      if (!project.slugs) {
        return;
      }
      const chat = await createChat(project.id, project.projectId, { name: 'New chat', messages: [] });
      // Created empty here, so the lane shows its empty state at once rather than waiting for the log (I21).
      chatSessions.noteCreatedEmpty(project.id, chat.id);
      void queryClient.invalidateQueries({ queryKey: ['chats', project.id] });
      await navigate(projectChatUrl(project.slugs, chat.id, isActive ? search : undefined), {
        state: { focusChatComposer: true },
      });
    },
    [chatSessions, createChat, navigate, queryClient, search],
  );
  const handleRename = useCallback((project: SidebarProject): void => {
    setEditingProjectId(project.id);
  }, []);
  const handleRenameSave = useCallback(
    async (project: SidebarProject, name: string): Promise<void> => {
      await updateName(project.id, name);
    },
    [updateName],
  );
  const handleEditingChange = useCallback((editing: boolean): void => {
    if (!editing) {
      setEditingProjectId(undefined);
    }
  }, []);

  const handleDuplicate = useCallback(
    async (project: SidebarProject): Promise<void> => {
      let duplicate: Awaited<ReturnType<typeof duplicateProject>>;
      try {
        duplicate = await duplicateProject(project.id);
      } catch (error) {
        toast.error(`Could not duplicate ${project.name}`);
        console.error('Error duplicating project:', error);
        return;
      }
      toast.success(`Duplicated ${project.name}`, {
        action: {
          label: 'Open',
          onClick() {
            void navigate(projectUrl(duplicate.slugs));
          },
        },
      });
    },
    [duplicateProject, navigate],
  );
  const handleShare = useCallback(
    (project: SidebarProject, isActive: boolean): void => {
      if (!project.slugs) {
        return;
      }
      const parameters = new URLSearchParams(isActive ? search : '');
      parameters.set(searchParameterName.workbench, 'share');
      void navigate(`${projectUrl(project.slugs)}?${parameters.toString()}`);
    },
    [navigate, search],
  );
  const handleDelete = useCallback(
    async (project: SidebarProject): Promise<void> => {
      try {
        const trashed = await deleteProject(project.id);
        if (trashed) {
          toast.success(`Moved ${project.name} to Trash`);
        } else {
          toast.error(`Could not move ${project.name} to Trash`);
        }
      } catch (error) {
        toast.error(`Could not move ${project.name} to Trash`);
        console.error('Error trashing project:', error);
      }
    },
    [deleteProject],
  );

  return (
    /* Chat rows and New chat shortcuts share a delay as the pointer travels
     * down the list. Project status descriptions stay screen-reader-only. */
    <TooltipProvider delayDuration={500} skipDelayDuration={300}>
      {/* No caption, no live count and no idle-close menu over the list (sidebar hierarchy blueprint Q2, amending
          sidebar v2 D5 and D19): the app closes idle projects itself, and Close stays on each project's menus. */}
      <SidebarGroup className={cn('px-2 group-data-[collapsible=icon]:hidden max-md:px-3 max-md:pt-1.5', className)}>
        {/* One row pitch, `gap-0.5`, between closed projects and inside a group. An expanded project is a group with
            12 px above and below it (Q13, amending D10's 4 px), since space alone now ends a group. */}
        <SidebarMenu
          data-slot='project-list'
          className='gap-0.5 [&>li+li[data-expanded=true]]:mt-3 [&>li[data-expanded=true]+li]:mt-3'
          aria-busy={isAwaitingListing ? true : undefined}
        >
          {isAwaitingListing
            ? skeletonWidths.map((width, index) => (
                // oxlint-disable-next-line react/no-array-index-key -- one page of fixed placeholder rows
                <SidebarMenuItem key={index} aria-hidden data-testid='project-navigation-skeleton'>
                  {/* A bar where a project name will be, at the name's height, on the content edge. */}
                  <div className='flex h-7 items-center pl-2 max-md:h-10 max-md:pl-2.75'>
                    <Skeleton className={cn('h-3', width)} />
                  </div>
                </SidebarMenuItem>
              ))
            : null}
          {isKnownEmpty && liveProjectIds.length === 0 ? (
            <SidebarMenuItem>
              <div className='flex h-7 items-center px-2 text-xs text-muted-foreground'>No projects yet</div>
            </SidebarMenuItem>
          ) : null}
          {visibleProjects.map((project) => {
            const projectPath = projectUrlOr(project.slugs);
            const isActive = project.slugs !== undefined && location.pathname === projectPath;
            const isExpanded = isProjectExpanded(project.id, isActive);
            return (
              <ProjectNavigationItem
                key={project.id}
                project={project}
                isActive={isActive}
                isPending={pendingUrl === projectPath}
                isExpanded={isExpanded}
                isEditing={editingProjectId === project.id}
                onToggle={handleToggle}
                onOpen={handleOpen}
                onCreateChat={handleCreateChat}
                onRename={handleRename}
                onRenameSave={handleRenameSave}
                onEditingChange={handleEditingChange}
                onDuplicate={handleDuplicate}
                onShare={handleShare}
                onDelete={handleDelete}
              />
            );
          })}
          {/* D18: a failed refresh over a list already on screen shows nothing;
            the last good list stays. */}
          {error && projects.length === 0 ? (
            <SidebarMenuItem>
              <SidebarFailureRow what='projects' />
            </SidebarMenuItem>
          ) : null}
          {visibleProjects.length < sortedProjects.length ? (
            <SidebarMenuItem>
              <SidebarMenuButton
                type='button'
                /* On the content edge, under the project names it continues. */
                className={cn(sidebarDisclosureButtonClass, 'ml-0 max-md:pl-2.75!')}
                aria-label='Show more projects'
                onClick={() => {
                  setVisibleCount((count) => count + projectsPerPage);
                }}
              >
                Show more projects
              </SidebarMenuButton>
            </SidebarMenuItem>
          ) : null}
        </SidebarMenu>
      </SidebarGroup>
    </TooltipProvider>
  );
}

/* Memoised: the list renders on every registry and listing change, and a row with its menus and tooltips is the
 * costly part (U2). Its handlers are the list's, one set for every row, given the row they act on. */
const ProjectNavigationItem = memo(function ProjectNavigationItem({
  project,
  isActive,
  isPending,
  isExpanded,
  isEditing,
  onToggle: toggle,
  onOpen: open,
  onCreateChat: createChat,
  onRename: rename,
  onRenameSave: renameSave,
  onEditingChange,
  onDuplicate: duplicate,
  onShare: share,
  onDelete: trash,
}: {
  readonly project: SidebarProject;
  readonly isActive: boolean;
  readonly isPending: boolean;
  readonly isExpanded: boolean;
  readonly isEditing: boolean;
  readonly onToggle: (project: SidebarProject, isExpanded: boolean) => Promise<unknown>;
  readonly onOpen: (project: SidebarProject, isExpanded: boolean) => void;
  readonly onCreateChat: (project: SidebarProject, isActive: boolean) => Promise<void>;
  readonly onRename: (project: SidebarProject) => void;
  readonly onRenameSave: (project: SidebarProject, name: string) => Promise<void>;
  readonly onEditingChange: (isEditing: boolean) => void;
  readonly onDuplicate: (project: SidebarProject) => Promise<void>;
  readonly onShare: (project: SidebarProject, isActive: boolean) => void;
  readonly onDelete: (project: SidebarProject) => Promise<void>;
}): React.JSX.Element {
  const onToggle = async (): Promise<unknown> => toggle(project, isExpanded);
  const onOpen = (): void => {
    open(project, isExpanded);
  };
  const onCreateChat = async (): Promise<void> => createChat(project, isActive);
  const onRename = (): void => {
    rename(project);
  };
  const onRenameSave = async (name: string): Promise<void> => renameSave(project, name);
  const onDuplicate = async (): Promise<void> => duplicate(project);
  const onShare = (): void => {
    share(project, isActive);
  };
  const onDelete = async (): Promise<void> => trash(project);
  const openInFileManager = useOpenProjectInFileManager(project);
  const navigate = useNavigate();
  const location = useLocation();
  const chatsId = `project-chats-${project.id}`;
  const target = projectUrlOr(project.slugs);
  /* S46's "one coalesced status object per project", in the render tree too
   * (R10): the item reads the row once and hands it to everything that draws
   * it, instead of three folds and three subscription trees per row. */
  const row = useProjectSidebarRow(project.id);
  const facts = selectProjectFacts(row, isExpanded);
  const isCloudPending = useTauCloudIntent(project.id) === 'open';
  const canCreateChat = Boolean(project.slugs) && !isCloudPending;
  /* The folder a `tau serve` daemon serves is where the person pointed it: the page neither copies it beside itself
   * (the daemon serves no sibling) nor moves it to Trash (served-folder work package TS-3). Rename writes tau.json only. */
  const isServedProject = isServedProjectLocator(project.locator);
  const openSyncDetails = (): void => {
    if (!project.slugs) {
      return;
    }
    const parameters = new URLSearchParams(isActive ? location.search : '');
    parameters.set(searchParameterName.workbench, 'revisions');
    void navigate(`${projectUrl(project.slugs)}?${parameters.toString()}`);
  };
  /* A mark rests in the row's last column, where chat marks rest (sidebar hierarchy blueprint Q4, amending sidebar v2
   * D3 and EQ4): the chevron now follows the name, so "the chevron's slot" is a different place on every row. */
  const hasMark = facts.mark !== 'none';
  /* One lit row (Q8): the open chat's row while its project shows its chats, otherwise this row. The link keeps
   * `aria-current` either way. The chat list always draws the open chat, so an open chat is a visible one. */
  const isLit = isActive && !(isExpanded && projectChatIdFromSearch(location.search) !== undefined);
  const { closeProject } = useSidebarCommands();
  const chatSessions = useChatSessionStore();
  const [askingToClose, setAskingToClose] = useState(false);
  const [askingToDelete, setAskingToDelete] = useState(false);
  const [closePlan, setClosePlan] = useState<ProjectClosePlan | undefined>();
  const askToClose = async (deleting: boolean): Promise<void> => {
    try {
      const plan = await chatSessions.getProjectClosePlan(project.id);
      setClosePlan(plan);
      if (deleting) {
        if (plan.continuingRuns.length > 0) {
          toast.error(`Can’t delete ${project.name} while work continues in another window or build.`);
          return;
        }
        if (plan.liveChatIds.length === 0) {
          await onDelete();
          return;
        }
        setAskingToDelete(true);
      } else {
        setAskingToClose(true);
      }
    } catch {
      toast.error(`Couldn’t check running work in ${project.name}. Try closing it again.`);
    }
  };

  const menuItems: SidebarRowMenuItems = ({ Item, Separator }) => (
    <>
      <Item
        disabled={!canCreateChat}
        onSelect={() => {
          if (canCreateChat) {
            void onCreateChat();
          }
        }}
      >
        <Plus aria-hidden />
        New chat
      </Item>
      {openInFileManager ? (
        <Item
          disabled={openInFileManager.isOpening}
          aria-busy={openInFileManager.isOpening}
          onSelect={() => {
            void openInFileManager.open();
          }}
        >
          <NativeFileManagerIcon icon={openInFileManager.icon} />
          {openInFileManager.label}
        </Item>
      ) : null}
      <Separator />
      <Item onSelect={onRename}>
        <Pencil aria-hidden />
        Rename
      </Item>
      {isServedProject ? null : (
        <Item
          onSelect={() => {
            void onDuplicate();
          }}
        >
          <Copy aria-hidden />
          Duplicate
        </Item>
      )}
      <Item disabled={!project.slugs} onSelect={onShare}>
        <Forward aria-hidden />
        Share project
      </Item>
      <Item disabled={!project.slugs} onSelect={openSyncDetails}>
        <Cloud aria-hidden />
        Open History
      </Item>
      <Separator />
      {row.glyph === 'none' ? null : (
        <Item
          aria-label={`Close ${project.name}`}
          onSelect={() => {
            if (row.runs > 0) {
              void askToClose(false);
              return;
            }
            closeProject(project.id);
          }}
        >
          <CloseIcon aria-hidden />
          Close
        </Item>
      )}
      {isServedProject ? null : (
        <Item
          variant='destructive'
          onSelect={() => {
            void askToClose(true);
          }}
        >
          <Trash2 aria-hidden />
          Move to Trash
        </Item>
      )}
    </>
  );

  return (
    <SidebarMenuItem data-slot='project-item' data-expanded={isExpanded}>
      <SidebarRowContextMenu items={menuItems} isDisabled={isEditing} className='w-48'>
        <div
          data-slot='project-trigger'
          data-active={isLit}
          className={cn(sidebarRowClass(isEditing), 'gap-0 max-md:gap-0')}
          onDoubleClick={isEditing ? undefined : onRename}
        >
          {isEditing ? (
            /* The field keeps the name's type and starts where the name starts. */
            <InlineTextEditor
              value={project.name}
              variant='ghost'
              shouldStartEditing
              className={cn(
                sidebarRowEditorClass,
                'pl-1.5 [&_[data-slot=input]]:font-medium! md:pointer-fine:[&_[data-slot=input]]:text-xs!',
              )}
              onSave={onRenameSave}
              onEditingChange={onEditingChange}
            />
          ) : (
            <>
              {/* The project row is the small label over its chats (sidebar hierarchy blueprint Q1): the name, 12/16
                  (ui-policy's `overline` size, 14/20 on a phone) medium in the muted colour, dark only while the
                  row is lit, hugs its text and is followed by the chevron, which alone collapses the
                  project. The name's link reaches over the rest of the region, so the row opens the project wherever
                  it is clicked but on a control (Q9). A long name dissolves before the chevron and never ends in an
                  ellipsis (D15). An engine without scroll-driven animations cannot tell a fitting name from an
                  overflowing one, so there the hugging name is clipped rather than dissolved at its end. Under a
                  coarse pointer the region stops 8 px short of the actions, so the chevron's touch reach and the ⋯
                  button's never meet. */}
              <div
                data-slot='name-region'
                className='relative flex h-full min-w-0 flex-1 items-center pointer-coarse:pr-2'
              >
                <SidebarRowLink
                  isStretched
                  to={target}
                  name={project.name}
                  sentence={facts.sentence}
                  descriptionId={`project-status-${project.id}`}
                  isActive={isActive}
                  isPending={isPending}
                  hasTooltip={false}
                  onClick={onOpen}
                  /* Muted at rest and on hover; the dark row colour only while the row is the lit one. */
                  className='pl-1.5 text-xs font-medium text-muted-foreground group-data-[active=true]/row:text-foreground max-md:pl-2.5 max-md:text-sm'
                  labelClassName='fade-label not-supports-[animation-timeline:scroll()]:mask-none'
                />
                <Button
                  type='button'
                  variant='ghost'
                  size='icon'
                  /* On a phone the toggle draws the row's 40 px height, so it shares the name's top, and its target stops 1 px
                     past its box, clear of the name's link before it (OP25, Rule 1). */
                  // eslint-disable-next-line tau-lint/no-phone-control-height -- a list-row control draws the row's 40 px pitch (OP25; the probe's Rule 2 list-row case).
                  className={cn(sidebarRowButtonClass, 'relative z-1 max-md:h-10 max-md:[--touch-reach-inline:1px]')}
                  aria-label={`${isExpanded ? 'Collapse' : 'Expand'} ${project.name}`}
                  aria-expanded={isExpanded}
                  aria-controls={chatsId}
                  onClick={() => {
                    void onToggle();
                  }}
                  /* Two quick toggles are a toggle, not a rename. */
                  onDoubleClick={(event) => {
                    event.stopPropagation();
                  }}
                >
                  <ChevronDown
                    aria-hidden
                    className={cn(
                      'size-3.5 transition-transform motion-reduce:transition-none max-md:size-4',
                      !isExpanded && '-rotate-90',
                    )}
                  />
                </Button>
              </div>
              {/* Q10, R3: the actions take a slot reserved at the row's end, ⋯ then New chat 4 px apart, so nothing
                  moves when the row is reached and they never cover the chevron (amending D15's "no gutter" for
                  project rows). At rest the slot's last column holds the row's mark; a loading row keeps its spinner
                  there under the pointer that started it. A sync exception is a control and stays shown. */}
              <SidebarRowReservedActions
                isMarkHeld={isPending}
                mark={hasMark || isPending ? <StatusMark facts={facts} isPending={isPending} /> : undefined}
                standing={
                  projectSyncIndicator(row.sync, isCloudPending) === undefined ? undefined : (
                    <ProjectSyncStatus
                      sync={row.sync}
                      isCloudPending={isCloudPending}
                      onOpenDetails={openSyncDetails}
                    />
                  )
                }
              >
                <SidebarRowMenuButton isResponsive name={project.name} items={menuItems} className='w-48' />
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type='button'
                      variant='ghost'
                      size='icon'
                      /* Under touch and on a phone a row keeps one ⋯, whose drawer starts with New chat (OP25). */
                      className={cn(sidebarRowButtonClass, 'max-md:hidden pointer-coarse:hidden')}
                      aria-label={`New chat in ${project.name}`}
                      aria-disabled={!canCreateChat}
                      onClick={() => {
                        if (canCreateChat) {
                          void onCreateChat();
                        }
                      }}
                    >
                      <Plus aria-hidden className='size-3.5' />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side='bottom'>
                    {isCloudPending
                      ? 'New chat — Wait for project files to be ready.'
                      : project.slugs
                        ? 'New chat'
                        : 'New chat — Project address is not ready.'}
                  </TooltipContent>
                </Tooltip>
              </SidebarRowReservedActions>
            </>
          )}
        </div>
      </SidebarRowContextMenu>
      <CloseProjectDialog
        row={row}
        name={project.name}
        closePlan={closePlan}
        isOpen={askingToClose}
        onOpenChange={setAskingToClose}
      />
      <CloseProjectDialog
        row={row}
        name={project.name}
        closePlan={closePlan}
        isBeforeDelete
        isOpen={askingToDelete}
        onOpenChange={setAskingToDelete}
        onConfirm={() => {
          closeProject(project.id);
        }}
      />
      <ProjectChatList project={project} isProjectActive={isActive} isExpanded={isExpanded} />
    </SidebarMenuItem>
  );
});
