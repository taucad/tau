import { describe, expect, expectTypeOf, it } from 'vitest';
import { isOneOf } from '#one-of.utils.js';

const languageIds = ['typescript', 'python', 'none'] as const;
type LanguageId = (typeof languageIds)[number];

describe('isOneOf', () => {
  it('should accept the members of the set and nothing else', () => {
    expect(isOneOf(languageIds, 'python')).toBe(true);
    for (const value of ['Python', '', undefined, null, 0, ['python']]) {
      expect(isOneOf(languageIds, value)).toBe(false);
    }
  });

  it("should narrow text to the set's union, for a const array, a typed array and one written in place", () => {
    const text: string | undefined = 'python' as string | undefined;
    if (isOneOf(languageIds, text)) {
      expectTypeOf(text).toEqualTypeOf<LanguageId>();
    }
    const typed: readonly LanguageId[] = languageIds;
    expectTypeOf(['python'].filter((value) => isOneOf(typed, value))).toEqualTypeOf<LanguageId[]>();
    expectTypeOf(['a'].filter((value) => isOneOf(['a', 'b'], value))).toEqualTypeOf<Array<'a' | 'b'>>();
  });
});
