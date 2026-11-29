import { describe, expect, it } from 'vitest';

import { projectIdSchema } from '#project-manifest.js';
import { assumeProjectId, migratedWorkingCopyId, parseWorkingCopyId } from '#project-id.js';

const projectId = 'proj_aaaaaaaaaaaaaaaaaaaaa';
const mintedKey = 'wc_bbbbbbbbbbbbbbbbbbbbb';

describe('parseWorkingCopyId', () => {
  it('should accept a minted working-copy key', () => {
    expect(parseWorkingCopyId(mintedKey)).toBe(mintedKey);
  });

  it('should refuse a project id, which becomes a key only through the migrated conversion', () => {
    expect(() => parseWorkingCopyId(projectId)).toThrow(TypeError);
  });

  it.each(['', 'wc_', 'wc_short', `${mintedKey}x`, 'wc_bbbbbbbbbbbbbbbbbbbb/', 'wsp_bbbbbbbbbbbbbbbbbbbbb'])(
    'should refuse %j',
    (value) => {
      expect(() => parseWorkingCopyId(value)).toThrow(TypeError);
    },
  );
});

describe('a minted working-copy key', () => {
  it('should be refused wherever projectIdSchema guards a project id', () => {
    expect(projectIdSchema.safeParse(parseWorkingCopyId(mintedKey)).success).toBe(false);
  });
});

describe('migratedWorkingCopyId', () => {
  it('should keep the project id as the key of a migrated row', () => {
    const key = migratedWorkingCopyId(assumeProjectId(projectId));
    expect(key).toBe(projectId);
    expect(projectIdSchema.safeParse(key).success).toBe(true);
  });
});

describe('assumeProjectId', () => {
  it('should brand the value without changing it', () => {
    expect(assumeProjectId(projectId)).toBe(projectId);
  });
});
