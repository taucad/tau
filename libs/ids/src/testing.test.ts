import { describe, expect, it } from 'vitest';
import { idPrefix } from '#id-prefix.js';
import { gitObjectIdFormat } from '#git-object-id-format.js';
import { opaqueIdFormat, prefixedIdFormat, sha256DigestFormat } from '#id-formats.js';
import { idSchema } from '#id-schema.js';
import type { Id, IdSchema } from '#id-schema.js';
import { exampleId, examplePrefixedId } from '#testing.js';

type ExampleKindId = Id<'ExampleKindId'>;
const kindOf = (format: Parameters<typeof idSchema>[0]): IdSchema<ExampleKindId> => {
  const exampleKindIdSchema: IdSchema<ExampleKindId> = idSchema(format);
  return exampleKindIdSchema;
};
const uuidPattern = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/u;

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

describe('exampleId', () => {
  const runs = kindOf(prefixedIdFormat({ prefix: idPrefix.run, noun: 'run id' }));

  it('should keep a seed the kind accepts, and a whole well-formed id', () => {
    expect(exampleId(kindOf(opaqueIdFormat({ noun: 'chat id', maxLength: 128 })), 'chat-1')).toBe('chat-1');
    expect(exampleId(runs, 'run_0123456789ABCDEFGHijk')).toBe('run_0123456789ABCDEFGHijk');
  });

  it('should give a prefixed kind the id examplePrefixedId gives', () => {
    expect(exampleId(runs, 'a')).toBe(examplePrefixedId(idPrefix.run, 'a'));
  });

  it.each([
    ['every prefixed kind', Object.values(idPrefix).map((prefix) => prefixedIdFormat({ prefix, noun: 'id' }))],
    ['a digest', [sha256DigestFormat({ noun: 'digest' })]],
    ['a git object id', [gitObjectIdFormat({ noun: 'tree id' })]],
    ['a UUID', [opaqueIdFormat({ noun: 'device id', maxLength: 36 }).regex(uuidPattern)]],
    ['a decimal id', [opaqueIdFormat({ noun: 'repository id', maxLength: 64 }).regex(/^\d+$/u)]],
  ])('should give %s a different id for each seed, always the same one', (_case, formats) => {
    // Seeds that a lossy reading would fold into one: separators, a trailing pad, case, an emoji and long tails.
    const seeds = [
      'run-1',
      'run1',
      'run_1',
      'a',
      'a0',
      'a00',
      'A',
      '0',
      '-',
      '\u{1F600}',
      'a name longer than an id body holds, one',
      'a name longer than an id body holds, two',
    ];
    for (const format of formats) {
      const schema = kindOf(format);
      const ids = seeds.map((seed) => exampleId(schema, seed));
      expect(new Set(ids).size).toBe(seeds.length);
      expect(seeds.map((seed) => exampleId(schema, seed))).toEqual(ids);
    }
  });

  it('should keep the start of a seed an id body cannot hold readable', () => {
    expect(exampleId(runs, 'run-1')).toMatch(/^run_run1x[\da-f]{11}x0{4}$/u);
  });

  it('should refuse a seed for a kind with a shape of its own, saying what the kind expects', () => {
    const board = kindOf(
      opaqueIdFormat({ noun: 'board id', maxLength: 64, alphabet: 'any' }).regex(/^board:./u, 'Expected a board id.'),
    );
    expect(() => exampleId(board, 'main')).toThrow(
      new RangeError(
        'No example of this kind can be made from "main". Expected a board id. Pass a whole well-formed id as the seed.',
      ),
    );
    expect(exampleId(board, 'board:main')).toBe('board:main');
  });
});
