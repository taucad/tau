import { exampleId } from '@taucad/ids/testing';
import { describe, expect, it } from 'vitest';
import { checkoutIdSchema, legacyCheckoutIdSchema, storedCheckoutIdSchema } from '#checkout-id.js';
import { projectIdSchema } from '#project-id-schema.js';
import { legacyProjectIdSchema, storedProjectIdSchema } from '#stored-project-id.js';

describe('stored project ids', () => {
  it('should read a project id as itself', () => {
    const projectId = exampleId(projectIdSchema, 'a');
    expect(storedProjectIdSchema.parse(projectId)).toBe(projectId);
  });

  it.each(['proj_short', 'home', 'a project/1'])('should keep %j as an earlier build wrote it', (stored) => {
    expect(projectIdSchema.safeParse(stored).success).toBe(false);
    expect(storedProjectIdSchema.parse(stored)).toBe(legacyProjectIdSchema.parse(stored));
  });

  it('should refuse an empty name', () => {
    expect(storedProjectIdSchema.safeParse('').success).toBe(false);
  });
});

describe('stored checkout ids', () => {
  it.each(['live', '0123456789abcdef'])('should read the checkout id %j as itself', (stored) => {
    expect(storedCheckoutIdSchema.parse(stored)).toBe(checkoutIdSchema.parse(stored));
  });

  it.each(['../outside', 'feature/one', 'c'.repeat(65)])('should keep %j as it was written', (stored) => {
    expect(checkoutIdSchema.safeParse(stored).success).toBe(false);
    expect(storedCheckoutIdSchema.parse(stored)).toBe(legacyCheckoutIdSchema.parse(stored));
  });
});
