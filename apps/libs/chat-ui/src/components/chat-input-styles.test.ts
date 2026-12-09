import { describe, expect, it } from 'vitest';
import {
  chatComposerBarClassName,
  chatComposerCollapsibleControlsClassName,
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
 * layout reads the published tier (`composer-compact:`) instead. */
describe('composer classes', () => {
  it.each([chatComposerShellClassName, chatComposerFrameClassName])('makes no query container: %s', (className) => {
    expect(className.split(' ')).not.toContain('@container');
    expect(className).not.toMatch(/@container/);
  });

  it.each([chatComposerBarClassName, chatComposerCollapsibleControlsClassName])(
    'confines the collapsed layout through the published tier: %s',
    (className) => {
      expect(className).not.toMatch(/\/composer:/);
      expect(className).toMatch(/composer-compact:group-data-\[collapsed]\/chat-textarea:/);
    },
  );
});
