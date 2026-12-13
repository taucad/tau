import { describe, expect, it } from 'vitest';
import { formatLineCount, formatToolFileMetadata } from '#utils/chat-tool-file-metadata.js';

describe('formatLineCount', () => {
  it('should name one line in the singular', () => {
    expect(formatLineCount(1)).toBe('1 line');
  });

  it('should group counts of a thousand and more', () => {
    expect(formatLineCount(2400)).toBe('2,400 lines');
    expect(formatLineCount(999)).toBe('999 lines');
  });
});

describe('formatToolFileMetadata', () => {
  it('should read a measured text file as its grouped line count and size', () => {
    expect(formatToolFileMetadata({ size: 4096, contentKind: 'text', lineCount: 2400 })).toBe('2,400 lines, 4KB');
  });

  it('should read a binary file as binary with its size', () => {
    expect(formatToolFileMetadata({ size: 1_363_149, contentKind: 'binary' })).toBe('binary, 1.3MB');
  });

  it('should read a file it could not measure as its size alone', () => {
    expect(formatToolFileMetadata({ size: 12 })).toBe('12B');
  });
});
