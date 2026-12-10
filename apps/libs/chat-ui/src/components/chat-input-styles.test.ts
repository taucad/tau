import { describe, expect, it } from 'vitest';
import {
  chatComposerBarClassName,
  chatComposerCollapsibleControlsClassName,
  chatComposerCollapsedBoxClassName,
  chatComposerCollapsedEditorAreaClassName,
  chatComposerCollapsedEditorTextClassName,
  chatComposerFrameClassName,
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
