import { idPrefix } from '@taucad/ids';
import { examplePrefixedId } from '@taucad/ids/testing';
import { generateProjectId, projectIdSchema } from '@taucad/project-core/project-id';
import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isProjectRepositoryId } from '#git.constants.js';
import {
  notStorableProjectId,
  parseStoredRepositoryId,
  projectRepositoryIdPattern,
  projectRepositoryIdSchema,
  readStoredRepositoryId,
  repositoryIdOfProject,
  storableProjectId,
} from '#project-repository-id.js';

/** Every letter and digit a project id's body may hold, so a sweep covers each one in each place. */
const bodyCharacters = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

describe('a project id names its repository (the routing → storage seam)', () => {
  it('admits every minted project id as a project repository id, unchanged', () => {
    for (let index = 0; index < 1000; index += 1) {
      const projectId = generateProjectId();
      expect(repositoryIdOfProject(projectId)).toBe(projectId);
    }
  });

  it('admits every character a project id body may hold, in every position', () => {
    for (let position = 0; position < 21; position += 1) {
      for (const character of bodyCharacters) {
        const body = '0'.repeat(21).split('');
        body[position] = character;
        const projectId = projectIdSchema.parse(`proj_${body.join('')}`);
        expect(projectRepositoryIdSchema.safeParse(projectId).success).toBe(true);
      }
    }
  });

  it('admits the shortest and longest project ids the format allows', () => {
    expect(repositoryIdOfProject(projectIdSchema.parse(examplePrefixedId(idPrefix.project, 'a')))).toBe(
      'proj_a00000000000000000000',
    );
    expect('proj_'.length + 21).toBeLessThanOrEqual(64);
  });
});

describe('the project repository id format', () => {
  /* Exactly what `isProjectRepositoryId` admitted before the kind existed: an older project id format must still
     name a repository that can be deleted, purged and mirrored (OQ-B6: nothing an earlier build wrote is refused). */
  it.each(['p1', 'proj-dc1-server', 'proj_listing', 'legacy_project_7', 'A', `p${'x'.repeat(63)}`, 'proj_xyz-1'])(
    'admits %j, as the predicate always did',
    (value) => {
      expect(isProjectRepositoryId(value)).toBe(true);
      expect(projectRepositoryIdSchema.parse(value)).toBe(value);
    },
  );

  it.each([
    ['an empty value', ''],
    ['a traversal', '../other'],
    ['a separator', 'proj/xyz'],
    ['a leading underscore', '_proj'],
    ['a leading hyphen', '-proj'],
    ['a dot', 'proj.x'],
    ['a colon', 'proj:x'],
    ['65 characters', `p${'x'.repeat(64)}`],
  ])('refuses %s, as the predicate always did', (_name, value) => {
    expect(isProjectRepositoryId(value)).toBe(false);
    expect(projectRepositoryIdSchema.safeParse(value).success).toBe(false);
  });

  it('agrees with the predicate on every single and paired ASCII character', () => {
    const ascii = Array.from({ length: 95 }, (_, index) => String.fromCodePoint(32 + index));
    for (const first of ascii) {
      for (const value of [first, `a${first}`, `${first}a`]) {
        expect(projectRepositoryIdSchema.safeParse(value).success).toBe(projectRepositoryIdPattern.test(value));
      }
    }
  });
});

describe('storableProjectId', () => {
  it('parses a storable id', () => {
    expect(storableProjectId('proj_xyz')).toBe('proj_xyz');
  });

  it('refuses with the message the locator always raised', () => {
    expect(() => storableProjectId('../other')).toThrow(
      new RangeError("projectId '../other' is not a storable identifier"),
    );
  });
});

describe('reading a stored project repository id back', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should parse a stored id and set aside one that does not parse, silently or with a warning', () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    expect(parseStoredRepositoryId('legacy_project_7')).toBe('legacy_project_7');
    expect(parseStoredRepositoryId('../other')).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
    expect(readStoredRepositoryId('proj_xyz', 'copy listing')).toBe('proj_xyz');
    expect(warn).not.toHaveBeenCalled();
  });

  it('should warn on every read of a value it sets aside, so every pass that meets it says so', () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    expect(readStoredRepositoryId('proj/xyz', 'copy listing')).toBeUndefined();
    expect(readStoredRepositoryId('proj/xyz', 'copy listing')).toBeUndefined();

    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledWith(
      'set aside a copy listing entry whose project "proj/xyz" is not a project repository id',
    );
  });

  it("should name a value that is not storable in the locator's words", () => {
    expect(notStorableProjectId('a.b')).toStrictEqual(new RangeError("projectId 'a.b' is not a storable identifier"));
  });
});
