// @vitest-environment node
// Reads the raw sprite icon from disk; jsdom rewrites import.meta.url to a non-file scheme, which node:fs rejects.
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CloseIcon } from '@taucad/ui/components/close-icon';

const pathData = (svg: string): readonly string[] =>
  [...svg.matchAll(/<path[^>]*\sd="([^"]+)"/g)].map((match) => match[1]!);

describe('the × glyph (OP30)', () => {
  it('should draw the UI sprite x symbol in CloseIcon, path for path', () => {
    const raw = readFileSync(new URL('raw/x.svg', import.meta.url), 'utf8');

    expect(pathData(raw)).toHaveLength(1);
    expect(pathData(renderToStaticMarkup(createElement(CloseIcon)))).toEqual(pathData(raw));
  });
});
