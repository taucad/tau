import { describe, expect, it } from 'vitest';
import { annotationImageIdSchema, generateAnnotationImageId } from '#annotations/annotation-image-id.js';

describe('annotation image ids', () => {
  it('should mint an id the kind accepts', () => {
    const id = generateAnnotationImageId();
    expect(annotationImageIdSchema.parse(id)).toBe(id);
  });

  it('should accept 1 to 64 characters of any kind, as stored messages hold them', () => {
    expect(annotationImageIdSchema.parse('img 1')).toBe('img 1');
    expect(annotationImageIdSchema.safeParse('a'.repeat(64)).success).toBe(true);
    expect(annotationImageIdSchema.safeParse('a'.repeat(65)).success).toBe(false);
    expect(annotationImageIdSchema.safeParse('').success).toBe(false);
  });
});
