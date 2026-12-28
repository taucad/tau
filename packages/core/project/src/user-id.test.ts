import { generatePrefixedId, idPrefix, randomUuid } from '@taucad/ids';
import { describe, expect, it } from 'vitest';
import { userIdSchema } from '#user-id.js';

/** Billing's owner identity (`financialIdentitySchema`), which every billing owner has always matched. */
const financialIdentityPattern = /^[A-Za-z0-9._:-]+$/u;

describe('userIdSchema', () => {
  it('should accept every user id Tau mints', () => {
    for (let index = 0; index < 1000; index += 1) {
      const minted = generatePrefixedId(idPrefix.user);
      expect(userIdSchema.parse(minted)).toBe(minted);
    }
  });

  it("should accept Better Auth's default ids and UUIDs, which older rows may hold", () => {
    for (const id of ['h7kPq2RmXv9Lw3Nt5Ys8Bd1Fg4Jc6Za0', randomUuid(), 'user-1', 'u:1.legacy']) {
      expect(userIdSchema.parse(id)).toBe(id);
    }
  });

  it.each([
    ['empty', ''],
    ['over long', 'a'.repeat(129)],
    ['a separator', 'user/1'],
    ['a space', 'user 1'],
    ['a whole dot', '.'],
    ['a whole double dot', '..'],
  ])('should refuse a value that is %s', (_name, value) => {
    expect(userIdSchema.safeParse(value).success).toBe(false);
  });

  it("should agree with billing's owner identity on every value up to 128 characters but a whole . or ..", () => {
    const characters = ['a', 'Z', '0', '_', '.', ':', '-', '/', ' ', '@', 'é'];
    for (const first of characters) {
      for (const second of ['', ...characters]) {
        const value = `${first}${second}`;
        if (value === '.' || value === '..') {
          continue;
        }
        expect(userIdSchema.safeParse(value).success).toBe(financialIdentityPattern.test(value));
      }
    }
    expect(userIdSchema.safeParse('a'.repeat(128)).success).toBe(true);
  });
});
