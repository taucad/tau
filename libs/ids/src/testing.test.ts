import { describe, expect, it } from 'vitest';
import { idPrefix } from '#id-prefix.js';
import { prefixedIdFormat } from '#id-formats.js';
import { examplePrefixedId } from '#testing.js';

describe('examplePrefixedId', () => {
  it('should pad the seed to a well-formed id', () => {
    expect(examplePrefixedId(idPrefix.project, 'a')).toBe('proj_a00000000000000000000');
  });

  it('should drop characters an id cannot hold and cut a long seed', () => {
    expect(examplePrefixedId(idPrefix.chat, 'parent-chat_1')).toBe('chat_parentchat10000000000');
    expect(examplePrefixedId(idPrefix.chat, 'x'.repeat(30))).toBe(`chat_${'x'.repeat(21)}`);
  });

  it('should give the same id for the same seed and different ids for different seeds', () => {
    expect(examplePrefixedId(idPrefix.job, 'one')).toBe(examplePrefixedId(idPrefix.job, 'one'));
    expect(examplePrefixedId(idPrefix.job, 'one')).not.toBe(examplePrefixedId(idPrefix.job, 'two'));
  });

  it("should produce an id the kind's format accepts", () => {
    for (const seed of ['', 'a', 'Z9', '-', 'a long seed with spaces and punctuation!']) {
      expect(
        prefixedIdFormat({ prefix: idPrefix.stream, noun: 'stream id' }).parse(
          examplePrefixedId(idPrefix.stream, seed),
        ),
      ).toBeTypeOf('string');
    }
  });
});
