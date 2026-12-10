import { describe, expect, it } from 'vitest';
import {
  chatComposerBarClassName,
  chatComposerCollapsibleControlsClassName,
  chatComposerCollapsedBoxClassName,
  chatComposerCollapsedEditorAreaClassName,
  chatComposerCollapsedEditorTextClassName,
  chatComposerFrameClassName,
  chatComposerRestBoxClassName,
  chatComposerShellClassName,
  chatComposerWidthTier,
} from '#components/chat-input-styles.js';

describe('chatComposerWidthTier', () => {
  it.each([
    { width: 0, tier: 'compact' },
    { width: 576, tier: 'compact' },
    { width: 767.5, tier: 'compact' },
    { width: 768, tier: 'wide' },
    { width: 1200, tier: 'wide' },
  ])('places a $width px composer in the $tier tier', ({ width, tier }) => {
    expect(chatComposerWidthTier(width)).toBe(tier);
  });
});

/* R2, I3: a divider resizes the chat lane and the composer in it, so the composer is no query container; its collapsed
 * layout reads the published tier through `composer-collapsed:` (compact, `data-collapsed`) instead. */
describe('composer classes', () => {
  it.each([chatComposerShellClassName, chatComposerFrameClassName])('makes no query container: %s', (className) => {
    expect(className.split(' ')).not.toContain('@container');
    expect(className).not.toMatch(/@container/);
  });

  it.each([
    chatComposerBarClassName,
    chatComposerCollapsibleControlsClassName,
    chatComposerCollapsedBoxClassName,
    chatComposerCollapsedEditorAreaClassName,
    chatComposerCollapsedEditorTextClassName,
  ])('confines the collapsed layout through the published tier: %s', (className) => {
    expect(className).not.toMatch(/\/composer:/);
    expect(className).toMatch(/(?:^|[\s:])(?:in-)?composer-collapsed:/);
  });

  /* Operator, 2026-12-10: at rest under touch the composer is the tab bar's 48 px capsule (2 px border, 11 + 24 + 5
   * around a 36 px bar risen 30 px onto the line). */
  it('rests as a 48 px capsule under a coarse pointer', () => {
    expect(chatComposerCollapsedBoxClassName).toContain('pointer-coarse:composer-collapsed:pt-2.75');
    expect(chatComposerCollapsedBoxClassName).toContain('pointer-coarse:composer-collapsed:pb-1.25');
    expect(chatComposerCollapsedBoxClassName).toContain(
      'pointer-coarse:composer-collapsed:rounded-[calc(var(--spacing)*6)]',
    );
  });
});

/* App styling performance, S1 and I7: the served box (`data-composer-rest`) tests its own input and sets properties;
 * its parts read them, so no rule anchors a `:has()` on the box and styles a part. */
describe('served composer rest', () => {
  const parts = [
    chatComposerBarClassName,
    chatComposerCollapsibleControlsClassName,
    chatComposerCollapsedEditorAreaClassName,
    chatComposerCollapsedEditorTextClassName,
  ];
  const set = new Set(
    [...chatComposerRestBoxClassName.matchAll(/\[(--composer-rest-[\w-]+):/gu)].map((match) => match[1]),
  );
  const read = new Set(
    parts.flatMap((className) => [...className.matchAll(/var\((--composer-rest-[\w-]+),/gu)].map((match) => match[1])),
  );

  it('sets on the box only, at rest, each property a part reads', () => {
    expect(set.size).toBeGreaterThan(0);
    expect(read).toEqual(set);
    for (const className of chatComposerRestBoxClassName.split(' ')) {
      expect(className).toMatch(/^(?:pointer-coarse:)?composer-collapsed:\[--composer-rest-[\w-]+:[^\]]+\]$/u);
    }
  });

  it('reads each property in the served box only, with a fallback', () => {
    for (const className of parts
      .flatMap((part) => part.split(' '))
      .filter((name) => name.includes('--composer-rest-'))) {
      expect(className).toMatch(
        /^(?:pointer-coarse:)?\[\[data-composer-rest\]_&\]:\[[\w-]+:var\(--composer-rest-[\w-]+,[^\]]+\)\]$/u,
      );
    }
  });
});
