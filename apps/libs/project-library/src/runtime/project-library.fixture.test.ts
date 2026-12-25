import { chatIdSchema } from '@taucad/project-core/chat-id';
import { describe, expect, it } from 'vitest';
import { generatePrefixedId, idPrefix } from '@taucad/ids';
import { workingCopyIdSchema } from '@taucad/project-core/project-id';
import { examplePrefixedId } from '@taucad/ids/testing';
import { projectIdSchema } from '@taucad/types';
import {
  createLibraryProfile,
  createProjectListItemFixture,
  migratedProjectListItem,
} from '#runtime/project-library.fixture.js';

const projectId = projectIdSchema.parse(examplePrefixedId(idPrefix.project, 'a'));
const otherProjectId = projectIdSchema.parse(examplePrefixedId(idPrefix.project, 'b'));

describe('createProjectListItemFixture', () => {
  it('should mint a distinct working-copy key for every row, even of one project', () => {
    const rows = [
      createProjectListItemFixture({ projectId, name: 'One' }),
      createProjectListItemFixture({ projectId, name: 'Two' }),
      createProjectListItemFixture({ projectId: otherProjectId, name: 'Three' }),
    ];
    expect(new Set(rows.map((row) => row.id)).size).toBe(rows.length);
    expect(rows.map((row) => row.projectId)).toEqual([projectId, projectId, otherProjectId]);
  });

  it('should mint a key that is never a project id', () => {
    const row = createProjectListItemFixture({ projectId, name: 'One' });
    expect(row.id).not.toBe(projectId);
    expect(projectIdSchema.safeParse(row.id).success).toBe(false);
  });

  it('should take only a parsed project id', () => {
    // @ts-expect-error A placeholder string is not a project id; a fixture parses its id first.
    expect(createProjectListItemFixture({ projectId: 'project-1', name: 'One' }).projectId).toBe('project-1');
  });

  it('should keep what the test gives it', () => {
    const locator = { backend: 'opfs', storageRootKey: 'opfs:tau', relativeDirectory: '/one' } as const;
    const row = createProjectListItemFixture({ projectId, name: 'One', lastActivityAt: 7, deletedAt: 9, locator });
    expect(row).toMatchObject({ name: 'One', lastActivityAt: 7, deletedAt: 9, locator });
  });
});

describe('migratedProjectListItem', () => {
  it('should be the one row keyed by its project id (OQ3)', () => {
    expect(migratedProjectListItem.id).toBe(migratedProjectListItem.projectId);
    expect(projectIdSchema.safeParse(migratedProjectListItem.id).success).toBe(true);
  });
});

/* Project identity W3 (F6): a chat's record names its project; the working copy only addresses it. */
describe('createLibraryProfile chat store', () => {
  it('should name the project a chat was created for, and keep each copy’s chat its own', async () => {
    const { chatStore } = createLibraryProfile({ home: 1, workspace: 0, duplicates: 0 });
    const first = workingCopyIdSchema.parse(generatePrefixedId(idPrefix.workingCopy));
    const second = workingCopyIdSchema.parse(generatePrefixedId(idPrefix.workingCopy));

    const created = await chatStore.createChat(first, projectId, {
      id: chatIdSchema.parse('chat_shared'),
      name: 'One',
      messages: [],
    });
    await chatStore.createChat(second, projectId, { id: chatIdSchema.parse('chat_shared'), name: 'Two', messages: [] });
    await chatStore.deleteChat(second, chatIdSchema.parse('chat_shared'));

    expect(created.resourceId).toBe(projectId);
    await expect(chatStore.getChat(first, chatIdSchema.parse('chat_shared'))).resolves.toBe(created);
  });
});
