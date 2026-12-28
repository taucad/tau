import { describe, expect, it } from 'vitest';
import { idPrefix } from '@taucad/ids';
import { examplePrefixedId } from '@taucad/ids/testing';

import * as projectIdModule from '#project-id.js';
import {
  generateProjectId,
  generateWorkingCopyId,
  migratedWorkingCopyId,
  projectIdSchema,
  routeIdSchema,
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

describe('routeIdSchema', () => {
  it.each([mintedKey, projectId])(
    'should read %j, a key of a minted or of a migrated copy, unchanged (OQ3)',
    (value) => {
      expect(routeIdSchema.parse(value)).toBe(value);
    },
  );

  it.each(['', 'p1', 'wc_short', 'proj_short', `${mintedKey}x`, 'wsp_bbbbbbbbbbbbbbbbbbbbb'])(
    'should refuse %j and say what a key looks like',
    (value) => {
      const parsed = routeIdSchema.safeParse(value);
      expect(parsed.error?.issues[0]?.message).toMatch(/^Expected a working copy's key: wc_/u);
    },
  );
});

describe('the module', () => {
  it('should export both mints beside the schemas (W7 mints a key for every new row, OQ3)', () => {
    expect(Object.keys(projectIdModule).toSorted()).toEqual([
      'generateProjectId',
      'generateWorkingCopyId',
      'migratedWorkingCopyId',
      'projectIdSchema',
      'routeIdSchema',
      'workingCopyIdSchema',
      'workingCopyKeysSchema',
    ]);
  });

  it('should accept a freshly generated key with its own prefix', () => {
    expect(generateWorkingCopyId()).toMatch(/^wc_[\dA-Za-z]{21}$/u);
  });

  it('should mint a project id that the project id schema accepts and the key schema refuses (I12)', () => {
    const minted = generateProjectId();
    expect(projectIdSchema.parse(minted)).toBe(minted);
    expect(workingCopyIdSchema.safeParse(minted).success).toBe(false);
  });

  it('should mint a fresh key on every call', () => {
    expect(generateWorkingCopyId()).not.toBe(generateWorkingCopyId());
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

  it('should refuse a key with the working-copy prefix but the wrong body, without throwing out of the transform', () => {
    const result = workingCopyKeysSchema.safeParse({ workingCopyId: 'wc_short', projectId });
    expect(result.success).toBe(false);
    expect(result.error?.issues).toEqual([expect.objectContaining({ path: ['workingCopyId'] })]);
  });

  it('should refuse a placeholder key and a placeholder project id', () => {
    expect(workingCopyKeysSchema.safeParse({ workingCopyId: 'p1', projectId }).success).toBe(false);
    expect(workingCopyKeysSchema.safeParse({ workingCopyId: mintedKey, projectId: 'p1' }).success).toBe(false);
  });
});
