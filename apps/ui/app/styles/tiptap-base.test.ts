import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Editor } from '@tiptap/core';
import { Document } from '@tiptap/extension-document';
import { Paragraph } from '@tiptap/extension-paragraph';
import { Text } from '@tiptap/extension-text';
import { describe, expect, it } from 'vitest';

const stylesDirectory = join(process.cwd(), 'app/styles');
const checkedInRules = readFileSync(join(stylesDirectory, 'tiptap-base.css'), 'utf8');
const appStyles = readFileSync(join(stylesDirectory, 'global.css'), 'utf8');

/**
 * Reduce a stylesheet to its rules: comments, formatting whitespace, quote style and the optional last semicolon of a
 * block do not change what the browser applies, so a formatter run over the checked-in sheet cannot fail the
 * comparison while a changed selector, property or value still does.
 */
const normalizeRules = (css: string): string =>
  css
    .replaceAll(/\/\*[\S\s]*?\*\//g, '')
    .replaceAll("'", '"')
    .replaceAll(/\s+/g, ' ')
    .replaceAll(/\s*([,:;>{}])\s*/g, '$1')
    .replaceAll(';}', '}')
    .trim();

/** Mount a real editor with tiptap's default `injectCSS: true` and return the text of the `<style>` it injects. */
const readInjectedRules = (): string => {
  const element = document.createElement('div');
  document.body.append(element);
  // eslint-disable-next-line @typescript-eslint/naming-convention -- tiptap's option name.
  const editor = new Editor({ element, extensions: [Document, Paragraph, Text], injectCSS: true });
  try {
    const injected = document.head.querySelector('style[data-tiptap-style]');
    expect(injected).not.toBeNull();
    return injected?.textContent ?? '';
  } finally {
    editor.destroy();
    element.remove();
  }
};

describe('tiptap base rules', () => {
  it('should match the rules the installed tiptap injects, so an upgrade cannot drift silently', () => {
    const injected = readInjectedRules();

    expect(normalizeRules(injected).length).toBeGreaterThan(0);
    expect(normalizeRules(checkedInRules)).toBe(normalizeRules(injected));
  });

  it('should be imported by the global sheet, so the rules arrive with first paint rather than with the composer', () => {
    expect(appStyles).toContain("@import './tiptap-base.css';");
  });
});
