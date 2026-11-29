import { describe, expect, it } from 'vitest';
import { idPrefix } from '@taucad/types/constants';
import { projectIdSchema } from '@taucad/types';
import { extractPrefix } from '@taucad/utils/id';
import { generateWorkingCopyId } from '@taucad/utils/working-copy-id';

describe('generateWorkingCopyId', () => {
  it('should mint a key with the working-copy prefix', () => {
    expect(generateWorkingCopyId()).toMatch(/^wc_[\dA-Za-z]{21}$/);
  });

  it('should mint a distinct key on each call', () => {
    const keys = new Set(Array.from({ length: 100 }, () => generateWorkingCopyId()));
    expect(keys.size).toBe(100);
  });

  it('should mint a key that projectIdSchema refuses', () => {
    expect(projectIdSchema.safeParse(generateWorkingCopyId()).success).toBe(false);
  });

  it('should mint a key whose prefix validatePrefixedId knows', () => {
    expect(extractPrefix(generateWorkingCopyId())).toBe(idPrefix.workingCopy);
  });
});
