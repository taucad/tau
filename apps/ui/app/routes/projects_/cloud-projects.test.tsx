// @vitest-environment jsdom
import { projectIdSchema } from '@taucad/types';
import { mock } from 'vitest-mock-extended';
import { describe, expect, it, vi } from 'vitest';
import {
  createProjectListItemFixture,
  migratedProjectListItem,
} from '@taucad/project-library/runtime/project-library.fixture';
import type { ProjectListItem } from '@taucad/project-library/types/project-library.types';
import type { CloudProject } from '#hooks/use-cloud-projects.js';

/**
 * The one library's Tau Cloud half (charter D20, W11): which rows it adds. The
 * rendering of those rows is the library's own suite (`project-library.test.tsx`).
 */

const locator = {
  backend: 'indexeddb',
  storageRootKey: 'indexeddb:tau-',
  relativeDirectory: '/gearbox-alpha',
} as const;
const held: ProjectListItem = createProjectListItemFixture({
  projectId: projectIdSchema.parse('proj_aaaaaaaaaaaaaaaaaaaaa'),
  name: 'Gearbox Alpha',
  locator,
});
const heldLocal: ProjectListItem = createProjectListItemFixture({
  projectId: projectIdSchema.parse('proj_ccccccccccccccccccccc'),
  name: 'Local Only',
  locator,
});
/* In this device's Trash: still held, so never Tau Cloud's alone. */
const trashed: ProjectListItem = createProjectListItemFixture({
  projectId: projectIdSchema.parse('proj_bbbbbbbbbbbbbbbbbbbbb'),
  name: 'Bracket Beta',
  locator,
  deletedAt: 5,
});
const cloud: readonly CloudProject[] = [
  { id: 'proj_aaaaaaaaaaaaaaaaaaaaa', name: 'Gearbox Alpha', role: 'owner', updatedAt: 1 },
  { id: 'proj_bbbbbbbbbbbbbbbbbbbbb', name: 'Bracket Beta', role: 'owner', updatedAt: 2 },
];

vi.mock('#hooks/use-project-manager.js', () => ({ useProjectManager: () => ({}) }));
vi.mock('@taucad/files-ui/filesystem/handle-store', () => ({}));
vi.mock('#hooks/use-resolved-auth.js', () => ({ useResolvedAuth: () => 'authed' }));
/* eslint-disable-next-line @typescript-eslint/naming-convention -- `window.ENV`'s keys are the deployment's own environment variable names. */
vi.mock('#environment.config.js', () => ({ ENV: { TAU_API_URL: 'https://api.test' } }));

const storageValues = new Map<string, string>();
vi.stubGlobal(
  'localStorage',
  mock<Storage>({
    getItem: (key) => storageValues.get(key) ?? null,
    setItem: (key, value) => {
      storageValues.set(key, value);
    },
    removeItem: (key) => {
      storageValues.delete(key);
    },
    clear: () => {
      storageValues.clear();
    },
  }),
);

const { toLibraryRows } = await import('#routes/projects_/cloud-projects.js');
const { tauCloudIntent } = await import('#lib/tau-cloud-intent.js');

describe('toLibraryRows', () => {
  it('should tie two copies of one project by naming each the other, and leave a single copy unmarked', () => {
    const first = createProjectListItemFixture({
      projectId: held.projectId,
      name: 'Gearbox Alpha',
      locator,
      slugs: { workspaceSlug: 'home', projectSlug: 'gearbox-alpha' },
    });
    const second = createProjectListItemFixture({
      projectId: held.projectId,
      name: 'Gearbox Alpha',
      locator: { ...locator, relativeDirectory: '/gearbox-alpha-2' },
      slugs: { workspaceSlug: 'drive', projectSlug: 'gearbox-alpha' },
    });

    const rows = toLibraryRows({ projects: [first, second, heldLocal], held: [], cloud: [], includeCloudOnly: false });

    expect(rows).toEqual([
      expect.objectContaining({ id: first.id, otherCopies: [{ id: second.id, slugs: second.slugs }] }),
      expect.objectContaining({ id: second.id, otherCopies: [{ id: first.id, slugs: first.slugs }] }),
      expect.not.objectContaining({ otherCopies: expect.anything() }),
    ]);
  });

  it('should list local, both and Tau-Cloud-only projects in one list', () => {
    const rows = toLibraryRows({ projects: [held, heldLocal], held: [held, heldLocal], cloud, includeCloudOnly: true });

    expect(rows.map((row) => [row.id, 'cloudOnly' in row ? 'cloud' : 'onCloud' in row ? 'both' : 'local'])).toEqual([
      [held.id, 'both'],
      [heldLocal.id, 'local'],
      ['proj_bbbbbbbbbbbbbbbbbbbbb', 'cloud'],
    ]);
  });

  it('should meet a migrated row, keyed by its project id, with its cloud entry as it meets a minted one', () => {
    const entry: CloudProject = {
      id: migratedProjectListItem.projectId,
      name: 'Migrated',
      role: 'owner',
      updatedAt: 3,
    };
    const rows = toLibraryRows({
      projects: [migratedProjectListItem],
      held: [migratedProjectListItem],
      cloud: [entry],
      includeCloudOnly: true,
    });

    expect(rows).toEqual([{ ...migratedProjectListItem, onCloud: true, cloud: entry }]);
  });

  it('should keep an unmaterialized stub in the cloud presentation and deduplicate its catalog row', () => {
    /* The pending open is this copy's own intent, so it is keyed by the row (the W5 target), not by the project id. */
    tauCloudIntent.set(held.id, 'open');
    try {
      const rows = toLibraryRows({ projects: [held], held: [held], cloud, includeCloudOnly: true });
      expect(rows.filter((row) => row.id === held.projectId)).toHaveLength(1);
      expect(rows.find((row) => row.id === held.projectId)).toMatchObject({ cloudOnly: true, name: held.name });
    } finally {
      tauCloudIntent.set(held.id, undefined);
    }
  });

  it('should name a stub with no catalog entry by its project id, never by the row key', () => {
    tauCloudIntent.set(held.id, 'open');
    try {
      const rows = toLibraryRows({ projects: [held], held: [held], cloud: [], includeCloudOnly: true });
      expect(rows).toEqual([expect.objectContaining({ id: held.projectId, cloudOnly: true, name: held.name })]);
    } finally {
      tauCloudIntent.set(held.id, undefined);
    }
  });

  it('should carry the explicit cloud association into a local Trash row without changing local metadata', () => {
    const original = structuredClone(trashed);
    const association: CloudProject = { ...cloud[1]!, canDeleteCloud: true, cloudState: 'active' };
    const rows = toLibraryRows({ projects: [trashed], held: [trashed], cloud: [association], includeCloudOnly: false });
    expect(rows).toEqual([{ ...trashed, onCloud: true, cloud: association }]);
    expect(trashed).toEqual(original);
    expect(toLibraryRows({ projects: [trashed], held: [trashed], cloud: [], includeCloudOnly: false })).toEqual([
      original,
    ]);
  });

  it('should sort a Tau-Cloud-only row by its update time', () => {
    const rows = toLibraryRows({ projects: [], held: [], cloud, includeCloudOnly: true });

    expect(rows.map((row) => row.lastActivityAt)).toEqual([1, 2]);
  });

  it('should leave Tau-Cloud-only rows out of the Trash', () => {
    const rows = toLibraryRows({ projects: [held], held: [held], cloud, includeCloudOnly: false });

    expect(rows.map((row) => row.id)).toEqual([held.id]);
  });

  it('should never offer a project in this device’s Trash as Tau Cloud’s alone', () => {
    const rows = toLibraryRows({ projects: [held], held: [held, trashed], cloud, includeCloudOnly: true });

    expect(rows.map((row) => row.id)).toEqual([held.id]);
  });
});
