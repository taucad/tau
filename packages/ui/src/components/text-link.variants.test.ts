import { describe, expect, it } from 'vitest';
import { buttonVariants } from '#components/button.js';
import { textLinkVariants } from '#components/text-link.variants.js';

describe('textLinkVariants', () => {
  it('should underline a standalone link on hover and keyboard focus only, in the surrounding colour', () => {
    const className = textLinkVariants();
    expect(className).toContain('hover:underline');
    expect(className).toContain('focus-visible:underline');
    expect(className).not.toMatch(/(?:^|\s)underline(?:\s|$)/);
    expect(className).not.toContain('text-');
  });

  it('should always underline a link inside a sentence', () => {
    expect(textLinkVariants({ underline: 'always' })).toMatch(/(?:^|\s)underline(?:\s|$)/);
  });

  it('should take the muted tone to the foreground on hover', () => {
    const className = textLinkVariants({ tone: 'muted' });
    expect(className).toContain('text-muted-foreground');
    expect(className).toContain('hover:text-foreground');
  });
});

describe('buttonVariants link sizes', () => {
  it('should draw a standalone text link with no height or padding, underlined on hover', () => {
    const className = buttonVariants({ variant: 'link', size: 'text', tone: 'foreground' });
    expect(className).toContain('h-auto');
    expect(className).toContain('p-0');
    expect(className).toContain('hover:underline');
    expect(className).toContain('text-foreground');
    expect(className).not.toMatch(/(?:^|\s)underline(?:\s|$)/);
  });

  it('should always underline an inline link', () => {
    expect(buttonVariants({ variant: 'link', size: 'inline' })).toMatch(/(?:^|\s)underline(?:\s|$)/);
  });
});
