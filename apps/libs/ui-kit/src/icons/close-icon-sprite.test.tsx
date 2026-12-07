// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CloseIcon } from '@taucad/ui/components/close-icon';

const pathData = (svg: string): readonly string[] =>
  [...svg.matchAll(/<path[^>]*\sd="([^"]+)"/g)].map((match) => match[1]!);

describe('the × glyph (OP30)', () => {
  it('should draw the UI sprite x symbol in CloseIcon, path for path', () => {
    const raw = readFileSync(new URL('raw/x.svg', import.meta.url), 'utf8');
    const { container } = render(<CloseIcon />);

    expect(pathData(raw)).toHaveLength(1);
    expect(pathData(container.innerHTML)).toEqual(pathData(raw));
  });
});
