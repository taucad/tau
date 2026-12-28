import { afterEach, describe, expect, it, vi } from 'vitest';
import { idPrefix } from '#id-prefix.js';
import { prefixedIdFormat } from '#id-formats.js';
import { generatePrefixedId } from '#id-mint.js';
import { randomUuid } from '#random-uuid.js';

describe('generatePrefixedId', () => {
  it('should mint an id every prefix format accepts', () => {
    for (const [name, prefix] of Object.entries(idPrefix)) {
      expect(prefixedIdFormat({ prefix, noun: name }).safeParse(generatePrefixedId(prefix)).success).toBe(true);
    }
  });

  it('should mint the prefix, an underscore and 21 letters or digits', () => {
    expect(generatePrefixedId(idPrefix.command)).toMatch(/^cmd_[\dA-Za-z]{21}$/u);
  });

  it('should mint a different id on each call', () => {
    const ids = new Set(Array.from({ length: 100 }, () => generatePrefixedId(idPrefix.project)));
    expect(ids.size).toBe(100);
  });
});

describe('randomUuid', () => {
  const v4 = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/u;

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('should mint distinct v4 uuids', () => {
    expect(randomUuid()).toMatch(v4);
    expect(randomUuid()).not.toBe(randomUuid());
  });

  it('should fall back to getRandomValues where randomUUID is unavailable (insecure browser context)', () => {
    const { getRandomValues } = globalThis.crypto;
    vi.stubGlobal('crypto', { getRandomValues: getRandomValues.bind(globalThis.crypto) });

    const id = randomUuid();
    expect(id).toMatch(v4);
    expect(id).not.toBe(randomUuid());
  });
});
