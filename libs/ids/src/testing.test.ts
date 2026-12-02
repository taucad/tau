import { describe, expect, it } from 'vitest';
import { idPrefix } from '#id-prefix.js';
import { prefixedIdFormat } from '#id-formats.js';
import { examplePrefixedId } from '#testing.js';

describe('examplePrefixedId', () => {
  it('should pad the seed to a well-formed id', () => {
    expect(examplePrefixedId(idPrefix.project, 'a')).toBe('proj_a00000000000000000000');
  });

  it('should refuse a seed an id cannot hold, so two seeds never give one id', () => {
    expect(() => examplePrefixedId(idPrefix.chat, 'a-b')).toThrow(RangeError);
    // 'a0' would pad to the same id as 'a'.
    expect(() => examplePrefixedId(idPrefix.chat, 'a0')).toThrow(RangeError);
    expect(() => examplePrefixedId(idPrefix.chat, 'x'.repeat(22))).toThrow(
      'A fixture id seed holds at most 21 letters or digits',
    );
    expect(examplePrefixedId(idPrefix.chat, 'x'.repeat(21))).toBe(`chat_${'x'.repeat(21)}`);
  });

  it('should give the same id for the same seed and different ids for different seeds', () => {
    expect(examplePrefixedId(idPrefix.job, 'one')).toBe(examplePrefixedId(idPrefix.job, 'one'));
    expect(examplePrefixedId(idPrefix.job, 'one')).not.toBe(examplePrefixedId(idPrefix.job, 'two'));
  });

  it("should produce an id the kind's format accepts", () => {
    for (const seed of ['', 'a', 'Z9', 'aLongSeedOf21Letters1']) {
      expect(
        prefixedIdFormat({ prefix: idPrefix.stream, noun: 'stream id' }).parse(
          examplePrefixedId(idPrefix.stream, seed),
        ),
      ).toBeTypeOf('string');
    }
  });
});
