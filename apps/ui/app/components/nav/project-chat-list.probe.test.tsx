// @vitest-environment jsdom
import { projectIdSchema } from '@taucad/types';
import { createProjectListItemFixture } from '@taucad/project-library/runtime/project-library.fixture';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import type { ChatRecord } from '@taucad/chat/schemas';
import type { useChats } from '#hooks/use-chats.js';
import type { useChatRecords } from '#hooks/use-chat-records.js';
import type { ChatWorkingCopy } from '@taucad/project-library/types/chat-storage.types';
import type { ProjectListItem } from '@taucad/project-library/types/project-library.types';
import type { ChatSessionStore } from '#services/chat-session-store.js';
import { storedProjectIdSchema } from '@taucad/project-core/stored-project-id';
import { chatNameSchema } from '@taucad/project-core/stored-chat-id';

const probeChatId = '00000000-0000-4000-8000-000000000000';

const holder = vi.hoisted(() => ({
  store: undefined as ChatSessionStore | undefined,
}));

vi.mock('react-router', () => ({
  useLocation: () => ({ search: '' }),
  useNavigate: () => vi.fn(),
  useNavigation: () => ({ location: undefined, state: 'idle' }),
  useRouteLoaderData: () => undefined,
}));
vi.mock('#hooks/use-cloud-projects.js', () => ({
  useTauCloudIntent: () => undefined,
}));
vi.mock('#hooks/chat-session-store-provider.js', () => ({
  useChatSessionStore: (): ChatSessionStore => {
    if (holder.store === undefined) {
      throw new Error('Chat session store was not installed.');
    }
    return holder.store;
  },
}));

const mockUseChats = vi.fn();
const mockUseChatRecords = vi.fn();
vi.mock('#hooks/use-chats.js', () => ({
  useChats: (...args: Parameters<typeof useChats>) => mockUseChats(...args) as ReturnType<typeof useChats>,
}));
vi.mock('#hooks/use-chat-records.js', () => ({
  useChatRecords: (...args: Parameters<typeof useChatRecords>) =>
    mockUseChatRecords(...args) as ReturnType<typeof useChatRecords>,
}));
vi.mock('#hooks/use-sidebar-status.js', () => ({
  useProjectSidebarRow: () => ({ sync: { chats: 'ready' } }),
  useChatSidebarStatus: () => undefined,
  useSidebarCommands: () => ({ closeChat: vi.fn(), closeProject: vi.fn(), openProject: vi.fn() }),
  selectChatFacts: () => ({ mark: 'none', sentence: undefined }),
}));
vi.mock('#components/ui/sidebar.js', () => ({
  SidebarMenuButton: ({ children }: { readonly children: ReactNode }) => <button type='button'>{children}</button>,
  SidebarMenuSub: ({ children }: { readonly children: ReactNode }) => <ul>{children}</ul>,
  SidebarMenuSubItem: ({ children }: { readonly children: ReactNode }) => <li>{children}</li>,
}));

const { ProjectChatList } = await import('#components/nav/project-chat-list.js');
const { ChatSessionStore: Store } = await import('#services/chat-session-store.js');

const project = (projectId: string): ProjectListItem =>
  createProjectListItemFixture({
    projectId: projectIdSchema.parse(projectId),
    name: projectId,
    description: projectId,
    locator: { backend: 'indexeddb', storageRootKey: 'indexeddb:tau-', relativeDirectory: `/${projectId}` },
    slugs: { workspaceSlug: 'home', projectSlug: projectId },
  });

const record = (projectId: string, id: string, updatedAt: number): ChatRecord => ({
  id: chatNameSchema.parse(id),
  resourceId: storedProjectIdSchema.parse(projectId),
  name: id,
  createdAt: updatedAt,
  updatedAt,
});

describe('ProjectChatList registration probe', () => {
  afterEach(() => {
    cleanup();
    holder.store = undefined;
  });

  it('should keep both project sidebars mounted when each lists the registration probe', () => {
    const store = new Store();
    holder.store = store;
    /* Each row lists its own working copy's chats (project identity W3). */
    mockUseChatRecords.mockImplementation(({ workingCopyId, projectId }: ChatWorkingCopy) => ({
      chats: [record(projectId, probeChatId, 0), record(projectId, `chat_${workingCopyId}`, 2)],
      isLoading: false,
      error: undefined,
      retry: vi.fn(),
    }));
    mockUseChats.mockReturnValue({ updateChatName: vi.fn(), deleteChat: vi.fn() });

    const home = project('proj_home00000000000000000');
    const workspace = project('proj_workspace000000000000');
    render(
      <>
        <ProjectChatList project={home} isProjectActive={false} isExpanded={false} />
        <ProjectChatList project={workspace} isProjectActive isExpanded={false} />
      </>,
    );

    expect(store.observedChatIdsOf(home.id)).toEqual([`chat_${home.id}`]);
    expect(store.observedChatIdsOf(workspace.id)).toEqual([`chat_${workspace.id}`]);
  });
});
