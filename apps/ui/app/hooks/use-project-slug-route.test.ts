import { describe, expect, it } from 'vitest';
import { migratedWorkingCopyId, projectIdSchema, workingCopyIdSchema } from '@taucad/project-core/project-id';
import { resolveProjectRoute } from '#hooks/use-project-slug-route.js';
import { testWorkspaceId } from '@taucad/files-ui/testing/workspace-id.fixture';

/*
 * Migrated rows, keyed by their project id. A `proj_` URL segment is compared with a row's project id, never its key
 * (OQ23); the minted rows at the end show the two apart.
 */
const migratedKey = (projectId: string) => migratedWorkingCopyId(projectIdSchema.parse(projectId));
const homeKey = migratedKey('proj_home00000000000000000');
const diskKey = migratedKey('proj_disk00000000000000000');
const otherKey = migratedKey('proj_other0000000000000000');
const secondDiskKey = migratedKey('proj_seconddisk00000000000');

const projects: Parameters<typeof resolveProjectRoute>[0]['projects'] = [
  {
    id: homeKey,
    projectId: projectIdSchema.parse(homeKey),
    locator: {
      backend: 'opfs',
      storageRootKey: 'opfs',
      relativeDirectory: '/gear',
    },
    slugs: { workspaceSlug: 'home', projectSlug: 'gear' },
    lastActivityAt: 0,
  },
  {
    id: diskKey,
    projectId: projectIdSchema.parse(diskKey),
    locator: {
      backend: 'webaccess',
      storageRootKey: `webaccess:${testWorkspaceId('disk')}`,
      relativeDirectory: '/bracket',
      workspaceId: testWorkspaceId('disk'),
    },
    slugs: { workspaceSlug: 'my-workspace', projectSlug: 'bracket' },
    lastActivityAt: 0,
  },
];

describe('resolveProjectRoute', () => {
  it('resolves case-insensitive slug segments', () => {
    expect(resolveProjectRoute({ projects }, 'HOME', 'Gear')).toBe(homeKey);
  });

  it('resolves workspace and project id segments independently', () => {
    expect(resolveProjectRoute({ projects }, testWorkspaceId('disk'), 'bracket')).toBe(diskKey);
    expect(resolveProjectRoute({ projects }, 'my-workspace', diskKey)).toBe(diskKey);
    expect(resolveProjectRoute({ projects }, testWorkspaceId('disk'), diskKey)).toBe(diskKey);
  });

  it('does not let an id bypass the other segment', () => {
    expect(resolveProjectRoute({ projects }, 'home', diskKey)).toBeUndefined();
    expect(resolveProjectRoute({ projects }, testWorkspaceId('disk'), homeKey)).toBeUndefined();
  });

  it('should reject colliding folded slugs regardless of listing order', () => {
    const colliding: Parameters<typeof resolveProjectRoute>[0]['projects'] = [
      ...projects,
      {
        id: otherKey,
        projectId: projectIdSchema.parse(otherKey),
        locator: {
          backend: 'opfs',
          storageRootKey: 'opfs',
          relativeDirectory: '/Gear',
        },
        slugs: { workspaceSlug: 'HOME', projectSlug: 'Gear' },
        lastActivityAt: 0,
      },
    ];

    expect(resolveProjectRoute({ projects: colliding }, 'home', 'gear')).toBeUndefined();
    expect(resolveProjectRoute({ projects: colliding.toReversed() }, 'home', 'gear')).toBeUndefined();
    expect(resolveProjectRoute({ projects: colliding }, 'home', homeKey)).toBe(homeKey);
    expect(resolveProjectRoute({ projects: colliding }, 'home', otherKey)).toBe(otherKey);
  });

  it('should distinguish identical project slugs by durable workspace identity', () => {
    const colliding: Parameters<typeof resolveProjectRoute>[0]['projects'] = [
      ...projects,
      {
        id: secondDiskKey,
        projectId: projectIdSchema.parse(secondDiskKey),
        locator: {
          backend: 'webaccess',
          storageRootKey: `webaccess:${testWorkspaceId('seconddisk')}`,
          relativeDirectory: '/bracket',
          workspaceId: testWorkspaceId('seconddisk'),
        },
        slugs: { workspaceSlug: 'my-workspace', projectSlug: 'bracket' },
        lastActivityAt: 0,
      },
    ];

    expect(resolveProjectRoute({ projects: colliding }, 'my-workspace', 'bracket')).toBeUndefined();
    expect(resolveProjectRoute({ projects: colliding.toReversed() }, 'my-workspace', 'bracket')).toBeUndefined();
    expect(resolveProjectRoute({ projects: colliding }, testWorkspaceId('disk'), 'bracket')).toBe(diskKey);
    expect(resolveProjectRoute({ projects: colliding }, testWorkspaceId('seconddisk'), 'bracket')).toBe(secondDiskKey);
  });

  it('should resolve a project id segment to the minted copy that holds it, never by the copy key', () => {
    const projectId = projectIdSchema.parse('proj_minted000000000000000');
    const copyKey = workingCopyIdSchema.parse('wc_mintedcopy00000000000');
    const minted: Parameters<typeof resolveProjectRoute>[0]['projects'] = [
      ...projects,
      {
        id: copyKey,
        projectId,
        locator: {
          backend: 'opfs',
          storageRootKey: 'opfs',
          relativeDirectory: '/shaft',
        },
        slugs: { workspaceSlug: 'home', projectSlug: 'shaft' },
        lastActivityAt: 0,
      },
    ];

    expect(resolveProjectRoute({ projects: minted }, 'home', projectId)).toBe(copyKey);
    expect(resolveProjectRoute({ projects: minted }, 'home', copyKey)).toBeUndefined();
  });

  /* The open table: of the copies a project id names, the most recently active one outside Trash; listing order never
   * decides. The route's canonical correction then shows that copy's slug URL. */
  describe('a project id segment that two copies in one workspace hold', () => {
    const projectId = projectIdSchema.parse('proj_twice0000000000000000');
    const first = workingCopyIdSchema.parse('wc_firstcopy000000000000');
    const second = workingCopyIdSchema.parse('wc_secondcopy00000000000');
    const copies = (
      firstFields: Readonly<{ lastActivityAt: number; deletedAt?: number }>,
      secondFields: Readonly<{ lastActivityAt: number; deletedAt?: number }>,
    ): Parameters<typeof resolveProjectRoute>[0]['projects'] => [
      ...projects,
      {
        id: first,
        projectId,
        locator: {
          backend: 'opfs',
          storageRootKey: 'opfs',
          relativeDirectory: '/axle',
        },
        slugs: { workspaceSlug: 'home', projectSlug: 'axle' },
        ...firstFields,
      },
      {
        id: second,
        projectId,
        locator: {
          backend: 'opfs',
          storageRootKey: 'opfs',
          relativeDirectory: '/axle-2',
        },
        slugs: { workspaceSlug: 'home', projectSlug: 'axle-2' },
        ...secondFields,
      },
    ];

    it('should choose the most recently active copy, regardless of listing order', () => {
      const twice = copies({ lastActivityAt: 1 }, { lastActivityAt: 5 });

      expect(resolveProjectRoute({ projects: twice }, 'home', projectId)).toBe(second);
      expect(resolveProjectRoute({ projects: twice.toReversed() }, 'home', projectId)).toBe(second);
      expect(resolveProjectRoute({ projects: twice }, 'home', 'axle')).toBe(first);
    });

    it('should pass over a more recent copy in Trash', () => {
      expect(
        resolveProjectRoute(
          {
            projects: copies({ lastActivityAt: 1 }, { lastActivityAt: 5, deletedAt: 6 }),
          },
          'home',
          projectId,
        ),
      ).toBe(first);
    });

    it('should choose the most recent copy in Trash when every copy is there, so its route offers the restore', () => {
      expect(
        resolveProjectRoute(
          {
            projects: copies({ lastActivityAt: 1, deletedAt: 2 }, { lastActivityAt: 5, deletedAt: 6 }),
          },
          'home',
          projectId,
        ),
      ).toBe(second);
    });

    /* Re-review N4: the open table asks when every listed copy is in Trash and a copy is in a folder that is away, so the
     * route resolves to nothing and its notice asks, rather than showing Trash. A copy it cannot read keeps Trash. */
    it('should resolve to nothing when every copy is in Trash and another copy is in a folder that is away', () => {
      const trashed = copies({ lastActivityAt: 1, deletedAt: 2 }, { lastActivityAt: 5, deletedAt: 6 });
      const away = [{ projectId }];

      expect(resolveProjectRoute({ projects: trashed, awayCopies: away }, 'home', projectId)).toBeUndefined();
      expect(resolveProjectRoute({ projects: trashed, awayCopies: away, unknownCopies: away }, 'home', projectId)).toBe(
        second,
      );
      expect(
        resolveProjectRoute(
          {
            projects: copies({ lastActivityAt: 1 }, { lastActivityAt: 5, deletedAt: 6 }),
            awayCopies: away,
          },
          'home',
          projectId,
        ),
      ).toBe(first);
    });
  });

  it.each(['opfs', 'OPFS', 'indexeddb', 'IndexedDB'])('rejects the %s tombstone', (slug) => {
    expect(resolveProjectRoute({ projects }, slug, homeKey)).toBeUndefined();
  });
});
