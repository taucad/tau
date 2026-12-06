import { describe, expect, it } from 'vitest';
import { migratedWorkingCopyId, projectIdSchema, workingCopyIdSchema } from '@taucad/project-core/project-id';
import { resolveProjectRoute } from '#hooks/use-project-slug-route.js';

/*
 * Migrated rows, keyed by their project id. A `proj_` URL segment is compared with a row's project id, never its key
 * (OQ23); the minted rows at the end show the two apart.
 */
const migratedKey = (projectId: string) => migratedWorkingCopyId(projectIdSchema.parse(projectId));
const homeKey = migratedKey('proj_home00000000000000000');
const diskKey = migratedKey('proj_disk00000000000000000');
const otherKey = migratedKey('proj_other0000000000000000');
const secondDiskKey = migratedKey('proj_seconddisk00000000000');

const projects: Parameters<typeof resolveProjectRoute>[0] = [
  {
    id: homeKey,
    projectId: projectIdSchema.parse(homeKey),
    locator: { backend: 'opfs', storageRootKey: 'opfs', relativeDirectory: '/gear' },
    slugs: { workspaceSlug: 'home', projectSlug: 'gear' },
  },
  {
    id: diskKey,
    projectId: projectIdSchema.parse(diskKey),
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
        projectId: projectIdSchema.parse(otherKey),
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
        projectId: projectIdSchema.parse(secondDiskKey),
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

  it('should resolve a project id segment to the minted copy that holds it, never by the copy key', () => {
    const projectId = projectIdSchema.parse('proj_minted000000000000000');
    const copyKey = workingCopyIdSchema.parse('wc_mintedcopy00000000000');
    const minted: Parameters<typeof resolveProjectRoute>[0] = [
      ...projects,
      {
        id: copyKey,
        projectId,
        locator: { backend: 'opfs', storageRootKey: 'opfs', relativeDirectory: '/shaft' },
        slugs: { workspaceSlug: 'home', projectSlug: 'shaft' },
      },
    ];

    expect(resolveProjectRoute(minted, 'home', projectId)).toBe(copyKey);
    expect(resolveProjectRoute(minted, 'home', copyKey)).toBeUndefined();
  });

  it('should refuse a project id segment that two copies in one workspace hold, regardless of listing order', () => {
    const projectId = projectIdSchema.parse('proj_twice0000000000000000');
    const twice: Parameters<typeof resolveProjectRoute>[0] = [
      ...projects,
      {
        id: workingCopyIdSchema.parse('wc_firstcopy000000000000'),
        projectId,
        locator: { backend: 'opfs', storageRootKey: 'opfs', relativeDirectory: '/axle' },
        slugs: { workspaceSlug: 'home', projectSlug: 'axle' },
      },
      {
        id: workingCopyIdSchema.parse('wc_secondcopy00000000000'),
        projectId,
        locator: { backend: 'opfs', storageRootKey: 'opfs', relativeDirectory: '/axle-2' },
        slugs: { workspaceSlug: 'home', projectSlug: 'axle-2' },
      },
    ];

    expect(resolveProjectRoute(twice, 'home', projectId)).toBeUndefined();
    expect(resolveProjectRoute(twice.toReversed(), 'home', projectId)).toBeUndefined();
    expect(resolveProjectRoute(twice, 'home', 'axle-2')).toBe('wc_secondcopy00000000000');
  });

  it.each(['opfs', 'OPFS', 'indexeddb', 'IndexedDB'])('rejects the %s tombstone', (slug) => {
    expect(resolveProjectRoute(projects, slug, homeKey)).toBeUndefined();
  });
});
