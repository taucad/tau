import { describe, expect, it } from 'vitest';
import { ownerRunIdSchema } from '#owner-run-id.js';

describe('ownerRunIdSchema', () => {
  it.each(['run_a00000000000000000000', 'chat-1', 'run with spaces: ünïcode/☃', 'r'.repeat(256)])(
    'should read a run an ownership record of any build names: %s',
    (stored) => {
      expect(ownerRunIdSchema.parse(stored)).toBe(stored);
    },
  );

  it('should refuse the C0 and C1 control characters and DEL, and no other character', () => {
    const refused = Array.from({ length: 0x1_00_00 }, (_, code) => code).filter(
      (code) => !ownerRunIdSchema.safeParse(`run${String.fromCodePoint(code)}`).success,
    );
    expect(refused).toEqual([
      ...Array.from({ length: 0x20 }, (_, index) => index),
      ...Array.from({ length: 0x21 }, (_, index) => 0x7f + index),
    ]);
  });

  it.each(['', 'r'.repeat(257)])('should refuse an empty or over-long name', (name) => {
    expect(ownerRunIdSchema.safeParse(name).success).toBe(false);
  });
});
