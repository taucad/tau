import { describe, expect, it } from 'vitest';
import { idPrefix } from '@taucad/ids';
import { examplePrefixedId } from '@taucad/ids/testing';

import {
  generateProjectId,
  generateWorkingCopyId,
  migratedWorkingCopyId,
  projectIdSchema,
  workingCopyIdSchema,
  workingCopyKeysSchema,
} from '#project-id.js';

const projectId = projectIdSchema.parse(examplePrefixedId(idPrefix.project, 'a'));
const otherProjectId = projectIdSchema.parse(examplePrefixedId(idPrefix.project, 'b'));
const mintedKey = examplePrefixedId(idPrefix.workingCopy, 'k');

describe('projectIdSchema', () => {
  it('should accept a project id', () => {
    expect(projectIdSchema.parse('proj_aaaaaaaaaaaaaaaaaaaaa')).toBe('proj_aaaaaaaaaaaaaaaaaaaaa');
  });

  it('should refuse a minted working-copy key wherever it guards a project id (I12)', () => {
    expect(projectIdSchema.safeParse(generateWorkingCopyId()).success).toBe(false);
  });

  it.each(['', 'p1', 'proj_', 'proj_short', `${projectId}x`])('should refuse %j', (value) => {
    expect(projectIdSchema.safeParse(value).success).toBe(false);
  });
});

describe('workingCopyIdSchema', () => {
  it('should accept a minted working-copy key', () => {
    expect(workingCopyIdSchema.parse(mintedKey)).toBe(mintedKey);
  });

  it('should refuse a project id, which becomes a key only through the migrated conversion (OQ3)', () => {
    expect(workingCopyIdSchema.safeParse(projectId).success).toBe(false);
  });

  it.each(['', 'wc_', 'wc_short', `${mintedKey}x`, 'wsp_bbbbbbbbbbbbbbbbbbbbb'])('should refuse %j', (value) => {
    expect(workingCopyIdSchema.safeParse(value).success).toBe(false);
  });
});

describe('the mints', () => {
  it('should mint distinct project ids that the project schema accepts', () => {
    const ids = new Set(Array.from({ length: 50 }, () => generateProjectId()));
    expect(ids.size).toBe(50);
    for (const id of ids) {
      expect(projectIdSchema.safeParse(id).success).toBe(true);
    }
  });

  it('should mint distinct working-copy keys with their own prefix', () => {
    const keys = new Set(Array.from({ length: 50 }, () => generateWorkingCopyId()));
    expect(keys.size).toBe(50);
    for (const key of keys) {
      expect(key).toMatch(/^wc_[\dA-Za-z]{21}$/u);
    }
  });
});

describe('migratedWorkingCopyId', () => {
  it('should keep the project id as the key of a migrated row', () => {
    expect(migratedWorkingCopyId(projectId)).toBe(projectId);
  });
});

describe('workingCopyKeysSchema', () => {
  it('should accept a minted key beside its project id', () => {
    expect(workingCopyKeysSchema.parse({ workingCopyId: mintedKey, projectId })).toEqual({
      workingCopyId: mintedKey,
      projectId,
    });
  });

  it("should accept a key shaped like a project id only when it is the row's own project id (I15)", () => {
    expect(workingCopyKeysSchema.parse({ workingCopyId: projectId, projectId })).toEqual({
      workingCopyId: projectId,
      projectId,
    });
  });

  it("should refuse another project's id as the key, at workingCopyId", () => {
    const result = workingCopyKeysSchema.safeParse({ workingCopyId: otherProjectId, projectId });
    expect(result.success).toBe(false);
    expect(result.error?.issues).toEqual([expect.objectContaining({ code: 'custom', path: ['workingCopyId'] })]);
  });

  it('should refuse a placeholder key and a placeholder project id', () => {
    expect(workingCopyKeysSchema.safeParse({ workingCopyId: 'p1', projectId }).success).toBe(false);
    expect(workingCopyKeysSchema.safeParse({ workingCopyId: mintedKey, projectId: 'p1' }).success).toBe(false);
  });
});
