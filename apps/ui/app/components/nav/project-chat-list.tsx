import type { ChatId } from '@taucad/project-core/chat-id';
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { ChatRecord } from '@taucad/chat/schemas';
import { Pencil, Square, Trash2 } from 'lucide-react';
import { useLocation, useNavigate, useNavigation } from 'react-router';
import type { ProjectListItem } from '@taucad/project-library/types/project-library.types';
import { useChats } from '#hooks/use-chats.js';
import { useChatRecords } from '#hooks/use-chat-records.js';
import { useTauCloudIntent } from '#hooks/use-cloud-projects.js';
import { SidebarMenuButton, SidebarMenuSub, SidebarMenuSubItem } from '#components/ui/sidebar.js';
import { InlineTextEditor } from '#components/inline-text-editor.js';
import { pickNextFocusedChatId } from '#routes/w.$workspace.$project/chat-navigation.utils.js';
import { projectChatIdFromSearch, projectChatUrl, projectUrl } from '@taucad/files-ui/utils/project-url.utils';
import type { ProjectSlugs } from '@taucad/files-ui/utils/project-url.utils';
import { hostChatIdOf } from '#services/agent-chat-id.js';
import { compareChatsByRecency } from '@taucad/chat-ui/utils/chat-recency.utils';
import { StatusMark } from '#components/nav/status-mark.js';
import {
  SidebarFailureRow,
  SidebarRowActions,
  SidebarRowContextMenu,
  SidebarRowLink,
  SidebarRowMenuButton,
  SidebarRowSkeleton,
  sidebarNameInsetClass,
  sidebarRowClass,
  sidebarRowEditorClass,
} from '#components/nav/sidebar-row.js';
import type { SidebarRowMenuItems } from '#components/nav/sidebar-row.js';
import {
  selectChatFacts,
  useChatSidebarStatus,
  useProjectSidebarRow,
  useSidebarCommands,
} from '#hooks/use-sidebar-status.js';
import type { SidebarFacts } from '#hooks/use-sidebar-status.js';
import { useChatSessionStore } from '#hooks/chat-session-store-provider.js';
import { isUnownedChatObservation } from '@taucad/ui-core/lib/chat-observation-guard';
import { toast } from '@taucad/ui/components/sonner';
import { cn } from '@taucad/ui/utils/cn';
import { chatListShapeOf, readChatListShape, writeChatListShape } from '#components/nav/chat-list-shape.js';
import type { ChatListRow } from '#components/nav/chat-list-shape.js';
import type { WorkingCopyId } from '@taucad/project-core/project-id';

const chatsPerPage = 5;
/** Joins chat ids into one effect key; ids never contain it. */
const observedKeySeparator = '\u0000';

export const sortProjectChats = (chats: readonly ChatRecord[]): ChatRecord[] => [...chats].sort(compareChatsByRecency);

/** What a chat list needs of its project. */
type ChatListProject = Pick<ProjectListItem, 'id' | 'projectId' | 'slugs'>;

/** The loading frame of a project this device never listed: three chat rows. */
const defaultChatListShape = 'ccc';
const subscribeToNothing = (): (() => void) => () => undefined;
/** The box each reserved row other than a chat takes: a day label (a record from before they left), *Show more chats*,
 * *No chats yet*. */
const reservedRowClass: Readonly<Record<Exclude<ChatListRow, 'c'>, string>> = { l: 'h-6', m: 'h-6', e: 'h-7' };

/** Whether a listed chat is no person's chat: only an id the agent host accepts can be the probe or quarantined. */
const isUnownedChat = (storedChatId: string): boolean => {
  const chatId = hostChatIdOf(storedChatId);
  return chatId !== undefined && isUnownedChatObservation(chatId);
};

/** The URL a listed chat opens at, or `undefined` for a chat stored under an id no host accepts. */
const chatUrlOf = (slugs: ProjectSlugs, storedChatId: string): string | undefined => {
  const chatId = hostChatIdOf(storedChatId);
  return chatId === undefined ? undefined : projectChatUrl(slugs, chatId);
};

export function ProjectChatList({
  project,
  isProjectActive,
  isExpanded = true,
}: {
  readonly project: ChatListProject;
  readonly isProjectActive: boolean;
  readonly isExpanded?: boolean;
}): React.ReactNode {
  /* The row's own copy: its chats, never another copy's of the same project (project identity, audit row 24). */
  const copy = useMemo(
    () => ({ workingCopyId: project.id, projectId: project.projectId }),
    [project.id, project.projectId],
  );
  const { chats: allChats, isLoading, error, retry } = useChatRecords(copy);
  const isOpening = useTauCloudIntent(project.id) === 'open';
  const isLoadingCloudChats = useProjectSidebarRow(project.id).sync?.chats === 'loading';
  const { updateChatName, deleteChat } = useChats(copy, { enabled: false });
  const listedChats = useMemo(
    () =>
      allChats.filter((chat) => chat.deletedAt === undefined && chat.purgedAt === undefined && !isUnownedChat(chat.id)),
    [allChats],
  );
  const isAwaitingChats = (isLoading || isOpening || isLoadingCloudChats) && listedChats.length === 0;
  const chats = listedChats;
  const store = useChatSessionStore();
  // Metadata and ordering do not retire leases; only membership or the owning project/store does.
  const observations = useMemo(
    () => ({ projectId: project.id, store, leases: new Map<ChatId, () => void>() }),
    [project.id, store],
  );
  useEffect(() => {
    const releases = observations.leases;
    return () => {
      for (const release of releases.values()) {
        release();
      }
      releases.clear();
    };
  }, [observations]);
  const [visibleCount, setVisibleCount] = useState(chatsPerPage);
  const sortedChats = useMemo(() => sortProjectChats(chats), [chats]);
  const location = useLocation();
  const activeChatId = isProjectActive ? projectChatIdFromSearch(location.search) : undefined;
  /* The open chat is always drawn, at its place inside the page or else as the last chat, so it is the one lit row
   * whenever its project is expanded (sidebar hierarchy blueprint Q8). */
  const visibleChats = useMemo(() => {
    const page = sortedChats.slice(0, visibleCount);
    const open = sortedChats.slice(visibleCount).find((chat) => chat.id === activeChatId);
    return open === undefined ? page : [...page, open];
  }, [activeChatId, sortedChats, visibleCount]);
  /*
   * D-UI-06 (B-20): observing a chat loads its whole transcript into this page
   * and the agent-host worker. A row shows at most the revealed page, and the
   * project row's mark needs only those plus an unread chat — a failed run
   * nobody saw (P57) — so older read chats stay unloaded, collapsed or not.
   */
  const unreadKey = useSyncExternalStore(
    useCallback((listener: () => void) => store.subscribeUnread(listener), [store]),
    () =>
      listedChats
        .flatMap((chat) => hostChatIdOf(chat.id) ?? [])
        .filter((chatId) => store.isUnread(chatId))
        .join(observedKeySeparator),
    () => '',
  );
  const observedChats = visibleChats;
  /* Only a chat the agent host accepts is observed: one stored under an id the chat id kind refuses is listed, unread. */
  const observedKey = [
    ...new Set([
      ...observedChats.flatMap((chat) => hostChatIdOf(chat.id) ?? []),
      ...unreadKey.split(observedKeySeparator).flatMap((chatId) => hostChatIdOf(chatId) ?? []),
    ]),
  ]
    .filter((chatId) => !isUnownedChatObservation(chatId))
    .join(observedKeySeparator);
  useEffect(() => {
    const releases = observations.leases;
    const chatIds = new Set(
      (observedKey === '' ? [] : observedKey.split(observedKeySeparator)).flatMap(
        (chatId) => hostChatIdOf(chatId) ?? [],
      ),
    );
    for (const [chatId, release] of releases) {
      if (!chatIds.has(chatId)) {
        release();
        releases.delete(chatId);
      }
    }
    for (const chatId of chatIds) {
      if (!releases.has(chatId)) {
        releases.set(chatId, observations.store.observe(chatId, observations.projectId));
      }
    }
  }, [observedKey, observations]);
  const navigate = useNavigate();
  const navigation = useNavigation();
  const [editingChatId, setEditingChatId] = useState<string | undefined>();
  /* U6, H5: the loading frame reserves the rows this list last drew on this device. */
  const isKnownEmpty = !isLoading && !isOpening && !isLoadingCloudChats && !error && chats.length === 0;
  const rememberedShape = useRememberedChatListShape(project.id, {
    isExpanded,
    isSettled: !isAwaitingChats && error === undefined,
    isKnownEmpty,
    chatCount: visibleChats.length,
    hasMore: visibleChats.length < sortedChats.length,
  });
  const listId = `project-chats-${project.id}`;
  const pendingUrl = navigation.location ? `${navigation.location.pathname}${navigation.location.search}` : undefined;

  if (!isExpanded) {
    return null;
  }

  const handleDelete = async (chat: ChatRecord): Promise<void> => {
    try {
      await deleteChat(chat.id);
      toast.success(`Moved ${chat.name} to Trash`);
    } catch (error) {
      toast.error(`Could not move ${chat.name} to Trash`);
      console.error('Error trashing chat:', error);
      return;
    }
    if (!isProjectActive || activeChatId === undefined || activeChatId !== chat.id || !project.slugs) {
      return;
    }

    const nextChatId = pickNextFocusedChatId(chats, activeChatId, activeChatId);
    await navigate(nextChatId ? projectChatUrl(project.slugs, nextChatId) : projectUrl(project.slugs), {
      replace: true,
    });
  };

  return (
    /* A chat's row and fill are as wide as its project's, with no rail (amending sidebar v2 EQ7), and its text starts
     * where its project's name starts, on the nav labels' edge: the empty column before it, where its project's
     * chevron sits, is what makes it read as a child. D8: a chat's mark trails its name. Under a coarse pointer
     * `translate-none`, not `translate-x-0`: any `translate` makes the list a stacking context, which put its rows' ⋯
     * and their reach below the sidebar's resize boundary (Rule 1). A fine pointer keeps `translate-x-0`, which its
     * focus ring's edge is drawn through (Rule 10). */
    <SidebarMenuSub
      id={listId}
      aria-busy={isAwaitingChats ? true : undefined}
      className='mx-0 mt-0.5 translate-x-0 gap-0.5 border-l-0 p-0 pointer-coarse:translate-none'
    >
      {isAwaitingChats ? <ReservedChatRows shape={rememberedShape ?? defaultChatListShape} /> : null}
      {error ? (
        <SidebarMenuSubItem>
          <SidebarFailureRow
            what='chats'
            onRetry={() => {
              void retry();
            }}
          />
        </SidebarMenuSubItem>
      ) : null}
      {isKnownEmpty ? (
        <SidebarMenuSubItem>
          <div className={cn('flex h-7 items-center text-xs text-muted-foreground', sidebarNameInsetClass)}>
            No chats yet
          </div>
        </SidebarMenuSubItem>
      ) : null}
      {/* No day labels: the sidebar has no time indicator, and chats are listed newest first (Q7). */}
      {visibleChats.map((chat) => (
        <ProjectChatItem
          key={chat.id}
          chat={chat}
          project={project}
          isActive={chat.id === activeChatId}
          isPending={project.slugs !== undefined && pendingUrl === chatUrlOf(project.slugs, chat.id)}
          isEditing={editingChatId === chat.id}
          onRename={() => {
            setEditingChatId(chat.id);
          }}
          onRenameSave={async (name) => {
            await updateChatName(chat.id, name);
          }}
          onEditingChange={(editing) => {
            if (!editing) {
              setEditingChatId(undefined);
            }
          }}
          onDelete={async () => handleDelete(chat)}
        />
      ))}
      {visibleChats.length < sortedChats.length ? (
        <SidebarMenuSubItem>
          <SidebarMenuButton
            type='button'
            size='disclosure'
            onClick={() => {
              setVisibleCount((count) => count + chatsPerPage);
            }}
          >
            Show more chats
          </SidebarMenuButton>
        </SidebarMenuSubItem>
      ) : null}
    </SidebarMenuSub>
  );
}

/**
 * A list's state for its shape: whether it is expanded and its listing answered without an error, whether it is known
 * empty, how many chats it draws, and whether more chats follow.
 */
type ChatListState = Readonly<{
  isExpanded: boolean;
  isSettled: boolean;
  isKnownEmpty: boolean;
  chatCount: number;
  hasMore: boolean;
}>;

/**
 * U6, H5: the rows this project's list last drew on this device, which its loading frame reserves so nothing below it
 * moves when the listing answers, and the remembering of what it draws once settled. The shape is read after
 * hydration only: no chat list renders before the project listing.
 *
 * @param projectId - The project.
 * @param list - The list's state.
 * @returns The remembered shape, or undefined when this device never listed the project.
 */
const useRememberedChatListShape = (
  projectId: WorkingCopyId,
  { isExpanded, isSettled, isKnownEmpty, chatCount, hasMore }: ChatListState,
): string | undefined => {
  const remembered = useSyncExternalStore(
    subscribeToNothing,
    () => readChatListShape(projectId),
    () => undefined,
  );
  const shape = isSettled ? chatListShapeOf({ isKnownEmpty, chatCount, hasMore }) : undefined;
  useEffect(() => {
    if (isExpanded && shape !== undefined && shape !== '') {
      writeChatListShape(projectId, shape);
    }
  }, [isExpanded, projectId, shape]);
  return remembered;
};

/** The loading frame's rows, one per character of a remembered shape (`chat-list-shape.ts`). */
function ReservedChatRows({ shape }: { readonly shape: string }): React.JSX.Element {
  const rows = [...shape].map((row, index) => ({ row: row as ChatListRow, key: `${row}-${index}` }));
  return (
    <>
      {rows.map(({ row, key }) => (
        <SidebarMenuSubItem key={key} aria-hidden data-testid='project-chat-skeleton'>
          {row === 'c' ? (
            <SidebarRowSkeleton className={sidebarNameInsetClass} />
          ) : (
            <div className={reservedRowClass[row]} />
          )}
        </SidebarMenuSubItem>
      ))}
    </>
  );
}

function ProjectChatItem({
  chat,
  project,
  isActive,
  isPending,
  isEditing,
  onRename,
  onRenameSave,
  onEditingChange,
  onDelete,
}: {
  readonly chat: ChatRecord;
  readonly project: ChatListProject;
  readonly isActive: boolean;
  readonly isPending: boolean;
  readonly isEditing: boolean;
  readonly onRename: () => void;
  readonly onRenameSave: (name: string) => Promise<void>;
  readonly onEditingChange: (isEditing: boolean) => void;
  readonly onDelete: () => Promise<void>;
}): React.JSX.Element {
  const { closeChat } = useSidebarCommands();
  /* An unopened chat reads its refusal from the listed record, which every tab's write refetches (TD4 rule 3). */
  /* A chat stored under an id the chat id kind refuses stays listed, renamable and deletable, but no host opens it. */
  const chatId = hostChatIdOf(chat.id);
  const status = useChatSidebarStatus(project.id, chatId, chat.error);
  const facts: SidebarFacts = status === undefined ? { mark: 'none', sentence: undefined } : selectChatFacts(status);
  const hasStatus = isPending || facts.mark !== 'none';
  const statusMark = <StatusMark data-slot='chat-status' facts={facts} isPending={isPending} />;
  /* D7: *Stop* only while there is something to stop. */
  const canStop = facts.mark === 'running' || facts.mark === 'attention';
  /* D7: no Retry and no Open log. The chat's own banner owns Try again, and the
   * name already opens the chat. */
  const menuItems: SidebarRowMenuItems = ({ Item, Separator }) => (
    <>
      <Item onSelect={onRename}>
        <Pencil aria-hidden />
        Rename
      </Item>
      {canStop && chatId !== undefined ? (
        <Item
          aria-label={`Stop ${chat.name}`}
          onSelect={() => {
            closeChat(project.id, chatId);
          }}
        >
          <Square aria-hidden />
          Stop
        </Item>
      ) : null}
      <Separator />
      <Item
        variant='destructive'
        onSelect={() => {
          void onDelete();
        }}
      >
        <Trash2 aria-hidden />
        Move to Trash
      </Item>
    </>
  );
  return (
    <SidebarMenuSubItem>
      <SidebarRowContextMenu items={menuItems} isDisabled={isEditing} className='w-40'>
        <div
          data-slot='chat-trigger'
          data-active={isActive}
          className={cn(sidebarRowClass(isEditing), sidebarNameInsetClass)}
          onDoubleClick={isEditing ? undefined : onRename}
        >
          {isEditing ? (
            <>
              <InlineTextEditor
                value={chat.name}
                variant='ghost'
                shouldStartEditing
                className={sidebarRowEditorClass}
                onSave={onRenameSave}
                onEditingChange={onEditingChange}
              />
              {/* D17: renaming keeps the mark, at the row's end where it rests. */}
              {hasStatus ? statusMark : null}
            </>
          ) : (
            <>
              {project.slugs && chatId !== undefined ? (
                <SidebarRowLink
                  to={projectChatUrl(project.slugs, chatId)}
                  name={chat.name}
                  sentence={facts.sentence}
                  descriptionId={`chat-status-${chat.id}`}
                  isActive={isActive}
                  isPending={isPending}
                  state={{ openChat: true }}
                />
              ) : (
                <span className='fade-label flex-1 text-muted-foreground'>{chat.name}</span>
              )}
              {/* D8: the mark trails the name, over its dissolved tail; reaching the row swaps it for the
                  actions, so the name never moves. */}
              <SidebarRowActions shouldReplaceStatus status={hasStatus ? statusMark : undefined}>
                <SidebarRowMenuButton isResponsive name={chat.name} items={menuItems} className='w-40' />
              </SidebarRowActions>
            </>
          )}
        </div>
      </SidebarRowContextMenu>
    </SidebarMenuSubItem>
  );
}
