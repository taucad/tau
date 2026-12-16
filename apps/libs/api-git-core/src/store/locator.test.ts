import { describe, it, expect } from 'vitest';
import { storableProjectId } from '#project-repository-id.js';
import { repositoryLocator, storableOwnerId } from '#store/locator.js';
import { testRepositoryId } from '#testing/project-repository-id.fixture.js';

const project = testRepositoryId('proj_xyz');

describe('repositoryLocator', () => {
  it('should carry the tenant and the project through unchanged', () => {
    expect(repositoryLocator({ ownerId: 'user_abc', projectId: project })).toStrictEqual({
      ownerId: 'user_abc',
      projectId: 'proj_xyz',
    });
  });

  it('should keep an explicit storage account id', () => {
    expect(repositoryLocator({ ownerId: 'user_abc', projectId: project, accountId: 'tau-default' })).toStrictEqual({
      ownerId: 'user_abc',
      projectId: 'proj_xyz',
      accountId: 'tau-default',
    });
  });

  it('should omit the account id when it is absent rather than writing undefined', () => {
    expect(Object.hasOwn(repositoryLocator({ ownerId: 'user_abc', projectId: project }), 'accountId')).toBe(false);
  });

  it.each([
    ['an empty owner', ''],
    ['a traversing owner', '../other'],
    ['an owner holding a separator', 'user/abc'],
    ['an owner that is too long', `u${'x'.repeat(64)}`],
  ])('should refuse %s so no key can cross a tenant boundary', (_name, ownerId) => {
    expect(() => {
      repositoryLocator({ ownerId, projectId: project });
    }).toThrow(/not a storable identifier/u);
  });

  /* The project half's check moved into its kind: text reaches a locator only through `storableProjectId`, which
     refuses what the locator refused, with the same message. */
  it.each([
    ['an empty project', ''],
    ['a traversing project', '../other'],
    ['a project holding a separator', 'proj/xyz'],
    ['a project that is too long', `p${'x'.repeat(64)}`],
  ])('should refuse %s before it can name a locator', (_name, projectId) => {
    expect(() => {
      repositoryLocator({ ownerId: 'user_abc', projectId: storableProjectId(projectId) });
    }).toThrow(`projectId '${projectId}' is not a storable identifier`);
  });
});

describe('storableOwnerId', () => {
  it('should return an owner id that can name a tenant prefix', () => {
    expect(storableOwnerId('user_abc')).toBe('user_abc');
  });

  it.each(['', '../other', 'user/abc'])('should refuse the owner %j', (ownerId) => {
    expect(() => storableOwnerId(ownerId)).toThrow(/not a storable identifier/u);
  });
});
