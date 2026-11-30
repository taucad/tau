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
    id: 'chat/one',
    resourceId: 'proj_projectone00000000000',
    name: 'Refine gusset',
    messages: [],
    createdAt: 1,
    updatedAt: 999,
    recencyAt: 4,
  },
  {
    id: 'chat/two',
    resourceId: 'proj_projectone00000000000',
    name: 'Latest activity',
    messages: [],
    createdAt: 2,
    updatedAt: 2,
    recencyAt: 5,
  },
];
let registered: CommandPaletteItem[] = [];

vi.mock('#hooks/use-projects.js', () => ({ useProjects: () => ({ projects }) }));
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
    expect(registered[1]).toMatchObject({ id: 'chat-chat/two' });
    expect(registered[2]).toMatchObject({
      id: 'chat-chat/one',
      searchValue: 'Refine gusset Bracket Assembly',
      link: '/w/home/Bracket%20Assembly?chat=chat%2Fone',
    });
  });
});
