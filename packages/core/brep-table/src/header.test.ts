import { describe, expect, it, vi } from 'vitest';

import { positiveCorpus } from '#corpus.test-support.js';
import { readParametricArtifact } from '#artifact-read.js';
import { readFaceTable } from '#validate.js';

const carrying = positiveCorpus.find(({ name }) => name === 'mechanism')!;

/** A container whose header is this text. */
const containerOf = (magic: string, text: string): Uint8Array<ArrayBuffer> => {
  const encoder = new TextEncoder();
  const json = encoder.encode(text);
  const bytes = new Uint8Array(16 + Math.ceil(json.length / 16) * 16).fill(0x20);
  bytes.set(encoder.encode(magic));
  new Uint32Array(bytes.buffer).set([1, bytes.length - 16, bytes.length], 1);
  bytes.set(json, 16);
  return bytes;
};

describe('a header', () => {
  // `JSON.parse` reads this; a walk that calls itself overflows the stack.
  const deep = `${'['.repeat(20_000)}${']'.repeat(20_000)}`;

  it.each([
    ['a mechanism', `{"format":"tau.face-table/1","mechanism":{"ref":"a","value":{"value":${deep}}}}`],
    ['a format', `{"format":${deep}}`],
  ])('should be refused, and not throw, for %s of 20,000 lists', (_, text) => {
    for (const read of [readFaceTable(containerOf('TFT1', text)), readParametricArtifact(containerOf('TPA0', text))]) {
      expect(read.issues.map(({ code }) => code)).toEqual(['TABLE_LIMIT_EXCEEDED']);
    }
  });

  it('should have its mechanism hashed once a read', () => {
    const bytes = carrying.bytes();
    const stringify = vi.spyOn(JSON, 'stringify');
    expect(readFaceTable(bytes).ok).toBe(true);
    const hashed = stringify.mock.calls.length;
    stringify.mockRestore();
    expect(hashed).toBe(1);
  });
});
