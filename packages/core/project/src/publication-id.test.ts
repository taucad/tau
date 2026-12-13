import { describe, expect, it } from 'vitest';
import { idPrefix } from '@taucad/ids';
import { examplePrefixedId } from '@taucad/ids/testing';

import {
  generateProjectShareAccessId,
  generateProjectShareId,
  generatePublicationId,
  projectShareAccessIdSchema,
  projectShareIdSchema,
  publicationIdSchema,
} from '#publication-id.js';

describe('publication and share kinds', () => {
  it.each([
    { kind: 'publication', schema: publicationIdSchema, generate: generatePublicationId, prefix: 'pub_' },
    { kind: 'link', schema: projectShareIdSchema, generate: generateProjectShareId, prefix: 'shr_' },
    { kind: 'invitation', schema: projectShareAccessIdSchema, generate: generateProjectShareAccessId, prefix: 'sga_' },
  ] as const)('should mint and accept a $kind id under its own prefix', ({ schema, generate, prefix }) => {
    const minted = generate();

    expect(minted.startsWith(prefix)).toBe(true);
    expect(schema.parse(minted)).toBe(minted);
  });

  it('should refuse each kind under another kind’s prefix, so a link id never reads as a version id', () => {
    expect(publicationIdSchema.safeParse(examplePrefixedId(idPrefix.projectShare, 'a')).success).toBe(false);
    expect(projectShareIdSchema.safeParse(examplePrefixedId(idPrefix.publication, 'a')).success).toBe(false);
    expect(projectShareAccessIdSchema.safeParse(examplePrefixedId(idPrefix.projectShare, 'a')).success).toBe(false);
  });

  it.each(['', 'pub_', 'pub_short', 'proj_a00000000000000000000'])('should refuse %j as a publication id', (value) => {
    expect(publicationIdSchema.safeParse(value).success).toBe(false);
  });
});
