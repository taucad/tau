import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { wordmarkSvg } from '#wordmark.js';

it('should be the checked-in wordmark, unchanged', () => {
  const source = resolve(import.meta.dirname, '../../../ui/public/wordmark.svg');
  expect(wordmarkSvg).toBe(readFileSync(source, 'utf8'));
});
