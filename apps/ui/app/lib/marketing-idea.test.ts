import { afterEach, describe, expect, it, vi } from 'vitest';
import { marketingIdeaStorageKey, marketingIdeaTextLimit, takeMarketingIdea } from '#lib/marketing-idea.js';

afterEach(() => {
  vi.restoreAllMocks();
  sessionStorage.clear();
});

describe('takeMarketingIdea', () => {
  it('should hold the key and limit the marketing homepage writes', () => {
    /* `apps/www/src/environment.ts` and the homepage's head script hold the same two values. */
    expect(marketingIdeaStorageKey).toBe('tau-hero-idea');
    expect(marketingIdeaTextLimit).toBe(4000);
  });

  it('should return the stored idea once and clear it', () => {
    sessionStorage.setItem(marketingIdeaStorageKey, '  A wall bracket for a 20 mm tube\n');
    expect(takeMarketingIdea()).toBe('A wall bracket for a 20 mm tube');
    expect(sessionStorage.getItem(marketingIdeaStorageKey)).toBeNull();
    expect(takeMarketingIdea()).toBeUndefined();
  });

  it.each([
    { name: 'nothing stored', stored: undefined },
    { name: 'a blank idea', stored: '  \n ' },
    { name: 'an over-long idea', stored: 'x'.repeat(marketingIdeaTextLimit + 1) },
  ])('should return nothing for $name and leave no key behind', ({ stored }) => {
    if (stored !== undefined) {
      sessionStorage.setItem(marketingIdeaStorageKey, stored);
    }
    expect(takeMarketingIdea()).toBeUndefined();
    expect(sessionStorage.getItem(marketingIdeaStorageKey)).toBeNull();
  });

  it('should return nothing when storage is blocked', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError');
    });
    expect(takeMarketingIdea()).toBeUndefined();
  });
});
