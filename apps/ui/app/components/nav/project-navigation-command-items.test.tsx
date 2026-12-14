// @vitest-environment jsdom
import { projectIdSchema } from '@taucad/types';
import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { createProjectListItemFixture } from '@taucad/project-library/runtime/project-library.fixture';
import type { CommandPaletteItem } from '#components/layout/command-palette.js';

const projects = [
  createProjectListItemFixture({
    projectId: projectIdSchema.parse('proj_projectone00000000000'),
    name: 'Bracket Assembly',
    description: '  Wall bracket with gussets ',
    lastActivityAt: 2,
    slugs: { workspaceSlug: 'home', projectSlug: 'Bracket Assembly' },
  }),
  createProjectListItemFixture({
    projectId: projectIdSchema.parse('proj_unresolved00000000000'),
    name: 'Unresolved',
    lastActivityAt: 3,
  }),
];
const chats = [
  {
    id: 'chat:one',
    resourceId: 'proj_projectone00000000000',
    name: 'Refine gusset',
    messages: [],
    createdAt: 1,
    updatedAt: 999,
    recencyAt: 4,
  },
  {
    id: 'chat:two',
    resourceId: 'proj_projectone00000000000',
    name: 'Latest activity',
    messages: [],
    createdAt: 2,
    updatedAt: 2,
    recencyAt: 5,
  },
].map((chat) => ({ workingCopyId: projects[0]!.id, chat }));
let registered: CommandPaletteItem[] = [];

const projectsRead = vi.hoisted(() => ({ error: undefined as Error | undefined }));
vi.mock('#hooks/use-projects.js', () => ({
  useProjects: () => ({ projects, error: projectsRead.error, retry: vi.fn() }),
}));
vi.mock('#hooks/use-project-thumbnail.js', () => ({
  useProjectThumbnail: () => ({ url: undefined, status: 'ready', error: undefined, refresh: vi.fn() }),
}));
vi.mock('@taucad/ui-core/utils/date.utils', () => ({ formatRelativeTime: () => 'just now' }));
vi.mock('#hooks/use-all-chats.js', () => ({ useAllChats: () => ({ chats }) }));
vi.mock('#components/layout/command-palette.js', () => ({
  useCommandPaletteItems: (_id: string, factory: () => CommandPaletteItem[]) => {
    registered = factory();
  },
}));

const { ProjectNavigationCommandItems } = await import('#components/nav/project-navigation-command-items.js');

describe('ProjectNavigationCommandItems', () => {
  it('registers canonical project and chat destinations searchable by both labels', () => {
    registered = [];
    render(<ProjectNavigationCommandItems />);

    expect(registered).toHaveLength(3);
    expect(registered[0]).toMatchObject({
      id: `project-${projects[0]!.id}`,
      searchValue: 'Bracket Assembly   Wall bracket with gussets ',
      detail: 'home/Bracket Assembly · just now',
      link: '/w/home/Bracket%20Assembly',
    });
    expect(registered[1]).toMatchObject({ id: `chat-${projects[0]!.id}-chat:two` });
    expect(registered[2]).toMatchObject({
      id: `chat-${projects[0]!.id}-chat:one`,
      searchValue: 'Refine gusset Bracket Assembly',
      link: '/w/home/Bracket%20Assembly?chat=chat%3Aone',
    });
  });

  it('marks the Retry of a failed project read as a recovery action, listed before a query on the phone', () => {
    projectsRead.error = new Error('Projects are offline');
    try {
      registered = [];
      render(<ProjectNavigationCommandItems />);

      expect(registered[0]).toMatchObject({
        id: 'retry-project-observation',
        label: 'Retry project updates',
        isRecovery: true,
      });
    } finally {
      projectsRead.error = undefined;
    }
  });

  /* Project identity W3: a chat opens in the copy that holds it, though both copies' records name one project. */
  it('opens a chat in the working copy that holds it, not another copy of the same project', () => {
    const sharedProjectId = projectIdSchema.parse('proj_sharedproject00000000');
    const first = createProjectListItemFixture({
      projectId: sharedProjectId,
      name: 'Shared',
      lastActivityAt: 1,
      slugs: { workspaceSlug: 'home', projectSlug: 'Shared' },
    });
    const second = createProjectListItemFixture({
      projectId: sharedProjectId,
      name: 'Shared',
      lastActivityAt: 2,
      slugs: { workspaceSlug: 'tau-workspace', projectSlug: 'Shared' },
    });
    const savedProjects = projects.splice(0, projects.length, first, second);
    const savedChats = chats.splice(
      0,
      chats.length,
      ...[first, second].map((copy) => ({
        workingCopyId: copy.id,
        chat: {
          id: 'chat:shared',
          resourceId: sharedProjectId,
          name: `In ${copy.slugs!.workspaceSlug}`,
          messages: [],
          createdAt: 1,
          updatedAt: 1,
          recencyAt: copy.lastActivityAt,
        },
      })),
    );
    try {
      registered = [];
      render(<ProjectNavigationCommandItems />);

      const chatItems = registered.filter((item) => item.group === 'Chats');
      expect(chatItems.map(({ id, label, link }) => ({ id, label, link }))).toEqual([
        {
          id: `chat-${second.id}-chat:shared`,
          label: 'In tau-workspace',
          link: '/w/tau-workspace/Shared?chat=chat%3Ashared',
        },
        { id: `chat-${first.id}-chat:shared`, label: 'In home', link: '/w/home/Shared?chat=chat%3Ashared' },
      ]);
    } finally {
      projects.splice(0, projects.length, ...savedProjects);
      chats.splice(0, chats.length, ...savedChats);
    }
  });

  it('does not offer a chat stored under an id the chat id kind refuses, which the palette could not open', () => {
    const refused = {
      workingCopyId: projects[0]!.id,
      chat: {
        id: 'chat/refused',
        resourceId: 'proj_projectone00000000000',
        name: 'Stored before chat ids were checked',
        messages: [],
        createdAt: 3,
        updatedAt: 3,
        recencyAt: 6,
      },
    };
    chats.push(refused);
    try {
      registered = [];
      render(<ProjectNavigationCommandItems />);

      expect(registered.filter((item) => item.group === 'Chats').map((item) => item.id)).toEqual([
        `chat-${projects[0]!.id}-chat:two`,
        `chat-${projects[0]!.id}-chat:one`,
      ]);
    } finally {
      chats.splice(chats.indexOf(refused), 1);
    }
  });
});
