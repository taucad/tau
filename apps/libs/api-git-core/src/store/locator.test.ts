import { describe, it, expect, vi } from 'vitest';
import { Logger } from '@nestjs/common';
import { storableProjectId } from '#project-repository-id.js';
import { readStoredOwnerId, repositoryLocator, storableOwnerId } from '#store/locator.js';
import { testRepositoryId } from '#testing/project-repository-id.fixture.js';
import { testUserId } from '@taucad/types/testing/user-id.fixture';
import { exampleId } from '@taucad/ids/testing';
import { storageAccountIdSchema } from '@taucad/api-object-storage/storage-ids';

const project = testRepositoryId('proj_xyz');

describe('repositoryLocator', () => {
  it('should carry the tenant and the project through unchanged', () => {
    expect(repositoryLocator({ ownerId: testUserId('user_abc'), projectId: project })).toStrictEqual({
      ownerId: 'user_abc',
      projectId: 'proj_xyz',
    });
  });

  it('should keep an explicit storage account id', () => {
    expect(
      repositoryLocator({
        ownerId: testUserId('user_abc'),
        projectId: project,
        accountId: exampleId(storageAccountIdSchema, 'tau-default'),
      }),
    ).toStrictEqual({
      ownerId: 'user_abc',
      projectId: 'proj_xyz',
      accountId: 'tau-default',
    });
  });

  it('should omit the account id when it is absent rather than writing undefined', () => {
    expect(Object.hasOwn(repositoryLocator({ ownerId: testUserId('user_abc'), projectId: project }), 'accountId')).toBe(
      false,
    );
  });

  /* A user id may hold `.` and `:` and run to 128 characters; a tenant prefix may not, so the locator still checks. */
  it.each([
    ['an owner holding a dot', 'user.abc'],
    ['an owner holding a colon', 'user:abc'],
    ['an owner that is too long', `u${'x'.repeat(64)}`],
  ])('should refuse %s so no key can cross a tenant boundary', (_name, ownerId) => {
    expect(() => {
      repositoryLocator({ ownerId: testUserId(ownerId), projectId: project });
    }).toThrow(`ownerId '${ownerId}' is not a storable identifier`);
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
      repositoryLocator({ ownerId: testUserId('user_abc'), projectId: storableProjectId(projectId) });
    }).toThrow(`projectId '${projectId}' is not a storable identifier`);
  });
});

describe('storableOwnerId', () => {
  it('should return an owner id that can name a tenant prefix', () => {
    expect(storableOwnerId('user_abc')).toBe('user_abc');
  });

  it.each(['', '../other', 'user/abc', 'user.abc', `u${'x'.repeat(64)}`])('should refuse the owner %j', (ownerId) => {
    expect(() => storableOwnerId(ownerId)).toThrow(`ownerId '${ownerId}' is not a storable identifier`);
  });

  /* Storable ⊂ user id: the storable pattern admits only letters, digits, `_` and `-`, at most 64, so the parse that
     brands a storable owner never refuses one. */
  it('should brand every storable owner as a user id', () => {
    const characters = ['a', 'Z', '0', '_', '-', '.', ':', '/', ' '];
    for (const first of characters) {
      for (const second of ['', ...characters]) {
        const value = `${first}${second}`;
        let storable = true;
        try {
          storableOwnerId(value);
        } catch {
          storable = false;
        }
        expect(storable).toBe(/^[A-Za-z\d][\w-]{0,63}$/u.test(value));
      }
    }
    expect(storableOwnerId(`u${'x'.repeat(63)}`)).toHaveLength(64);
  });
});

describe('readStoredOwnerId', () => {
  it('should read a stored user id as it is, without a warning', () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    expect(readStoredOwnerId('user_abc', 'project access')).toBe('user_abc');
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('should set aside an owner that is not a user id, warning with what was read', () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    expect(readStoredOwnerId('../owner', 'mirror ledger (proj_xyz)')).toBeUndefined();
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      'set aside a mirror ledger (proj_xyz) row whose owner "../owner" is not a user id',
    );
    warn.mockRestore();
  });
});
