import { describe, expect, it } from 'vitest';
import { askIdSchema, createAskId } from '#schemas/ask-id.js';

describe('ask ids', () => {
  it('should mint an id the kind accepts, a new one each time', () => {
    const id = createAskId();
    expect(id).toMatch(/^ask_[0-9a-f]{16}$/u);
    expect(askIdSchema.parse(id)).toBe(id);
    expect(createAskId()).not.toBe(id);
  });

  it.each(['ask_a', 'ask_one-two_3', `ask_${'a'.repeat(64)}`])('should accept %s', (id) => {
    expect(askIdSchema.parse(id)).toBe(id);
  });

  it.each(['', 'ask_', 'ask', 'one', 'ask_a b', `ask_${'a'.repeat(65)}`])('should refuse %j', (id) => {
    expect(askIdSchema.safeParse(id).success).toBe(false);
  });
});
