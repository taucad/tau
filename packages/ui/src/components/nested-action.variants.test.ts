import { describe, expect, it } from 'vitest';
import { nestedActionClass } from '#components/nested-action.variants.js';

describe('nestedActionClass', () => {
  it('should expose the shared hover and open treatment', () => {
    expect(nestedActionClass).toContain('hover:bg-nested-action-hover');
    expect(nestedActionClass).toContain('trigger-open:bg-nested-action-hover');
    expect(nestedActionClass).toContain('trigger-open:inset-ring-(--trigger-open-ring)');
  });
});
