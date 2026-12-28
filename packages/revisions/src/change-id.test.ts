import { describe, expect, it } from 'vitest';

import { changeIdSchema } from '#change-id.js';
import { decodeCommit, encodeCommit, parseChangeId } from '#git-objects.js';

const signature = { name: 'Tau', email: 'tau@example.com', seconds: 981_147_906, offsetMinutes: 0 };
const encoded = encodeCommit({
  objectFormat: 'sha1',
  tree: '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
  parents: [],
  author: signature,
  committer: signature,
  message: 'title\n',
  changeId: new Uint8Array(16),
});

/** The commit with its `change-id` header line replaced, as another tool would have written it. */
const withHeader = (line: string): Uint8Array<ArrayBuffer> =>
  new TextEncoder().encode(new TextDecoder().decode(encoded.body).replace(`change-id ${'z'.repeat(32)}\n`, line));

describe('change ids', () => {
  it.each([
    ['the lowest letters', 'k'.repeat(32)],
    ['the highest letters', 'z'.repeat(32)],
  ])('should accept 32 of %s and read back its bytes', (_case, id) => {
    expect(parseChangeId(changeIdSchema.parse(id))).toHaveLength(16);
  });

  it.each([
    ['nothing', ''],
    ['a letter outside k to z', `j${'k'.repeat(31)}`],
    ['31 letters', 'k'.repeat(31)],
    ['33 letters', 'k'.repeat(33)],
    ['upper case', 'K'.repeat(32)],
    ['plain hex', 'a'.repeat(32)],
  ])('should refuse %s', (_case, id) => {
    expect(changeIdSchema.safeParse(id).success).toBe(false);
    expect(() => parseChangeId(id)).toThrow('Invalid rendered Jujutsu change id.');
  });
});

describe('the change-id header of a decoded commit', () => {
  it('should read as the change id it holds', () => {
    expect(decodeCommit(encoded.body).changeId).toBe('z'.repeat(32));
  });

  it.each([
    ['is missing', ''],
    ['is empty', 'change-id \n'],
    ['holds another tool’s id', 'change-id I8473b95934b5732ac55d26311a706c9c2bde9940\n'],
  ])('should read as absent when it %s, and the commit still decodes', (_case, line) => {
    const decoded = decodeCommit(withHeader(line));

    expect(decoded.changeId).toBeUndefined();
    expect(decoded.message).toBe('title\n');
  });
});
