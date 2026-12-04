import { describe, expect, it } from 'vitest';
import { migratedWorkingCopyId, projectIdSchema } from '@taucad/project-core/project-id';
import { resolveProjectRoute } from '#hooks/use-project-slug-route.js';

/*
 * Rows keyed by their project id, as every row is until the working-copies store (W7): a `proj_` URL segment is compared
 * with the row's key today, and W8 moves that comparison to the row's project id (OQ23).
 */
const migratedKey = (projectId: string) => migratedWorkingCopyId(projectIdSchema.parse(projectId));
const homeKey = migratedKey('proj_home00000000000000000');
const diskKey = migratedKey('proj_disk00000000000000000');
const otherKey = migratedKey('proj_other0000000000000000');
const secondDiskKey = migratedKey('proj_seconddisk00000000000');

const projects: Parameters<typeof resolveProjectRoute>[0] = [
  {
    id: homeKey,
    locator: { backend: 'opfs', storageRootKey: 'opfs', relativeDirectory: '/gear' },
    slugs: { workspaceSlug: 'home', projectSlug: 'gear' },
  },
  {
    id: diskKey,
    locator: {
      backend: 'webaccess',
      storageRootKey: 'webaccess:wsp_disk',
      relativeDirectory: '/bracket',
      workspaceId: 'wsp_disk',
    },
    slugs: { workspaceSlug: 'my-workspace', projectSlug: 'bracket' },
  },
];

describe('resolveProjectRoute', () => {
  it('resolves case-insensitive slug segments', () => {
    expect(resolveProjectRoute(projects, 'HOME', 'Gear')).toBe(homeKey);
  });

  it('resolves workspace and project id segments independently', () => {
    expect(resolveProjectRoute(projects, 'wsp_disk', 'bracket')).toBe(diskKey);
    expect(resolveProjectRoute(projects, 'my-workspace', diskKey)).toBe(diskKey);
    expect(resolveProjectRoute(projects, 'wsp_disk', diskKey)).toBe(diskKey);
  });

  it('does not let an id bypass the other segment', () => {
    expect(resolveProjectRoute(projects, 'home', diskKey)).toBeUndefined();
    expect(resolveProjectRoute(projects, 'wsp_disk', homeKey)).toBeUndefined();
  });

  it('should reject colliding folded slugs regardless of listing order', () => {
    const colliding: Parameters<typeof resolveProjectRoute>[0] = [
      ...projects,
      {
        id: otherKey,
        locator: { backend: 'opfs', storageRootKey: 'opfs', relativeDirectory: '/Gear' },
        slugs: { workspaceSlug: 'HOME', projectSlug: 'Gear' },
      },
    ];

    expect(resolveProjectRoute(colliding, 'home', 'gear')).toBeUndefined();
    expect(resolveProjectRoute(colliding.toReversed(), 'home', 'gear')).toBeUndefined();
    expect(resolveProjectRoute(colliding, 'home', homeKey)).toBe(homeKey);
    expect(resolveProjectRoute(colliding, 'home', otherKey)).toBe(otherKey);
  });

  it('should distinguish identical project slugs by durable workspace identity', () => {
    const colliding: Parameters<typeof resolveProjectRoute>[0] = [
      ...projects,
      {
        id: secondDiskKey,
        locator: {
          backend: 'webaccess',
          storageRootKey: 'webaccess:wsp_second_disk',
          relativeDirectory: '/bracket',
          workspaceId: 'wsp_second_disk',
        },
        slugs: { workspaceSlug: 'my-workspace', projectSlug: 'bracket' },
      },
    ];

    expect(resolveProjectRoute(colliding, 'my-workspace', 'bracket')).toBeUndefined();
    expect(resolveProjectRoute(colliding.toReversed(), 'my-workspace', 'bracket')).toBeUndefined();
    expect(resolveProjectRoute(colliding, 'wsp_disk', 'bracket')).toBe(diskKey);
    expect(resolveProjectRoute(colliding, 'wsp_second_disk', 'bracket')).toBe(secondDiskKey);
  });

  it.each(['opfs', 'OPFS', 'indexeddb', 'IndexedDB'])('rejects the %s tombstone', (slug) => {
    expect(resolveProjectRoute(projects, slug, homeKey)).toBeUndefined();
  });
});
