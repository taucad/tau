// @vitest-environment node
/**
 * Tau's own offline notice (offline-first course review Q4 A): the static page the worker answers, only when the
 * navigation fails, for every page that needs what the device cannot reach.
 */
import { describe, expect, it } from 'vitest';
import { buttonVariants } from '@taucad/ui/components/button';
import { offlineHomeLabel, offlineRetryLabel, pageNeedsConnectionCopy } from '#lib/offline-copy.js';
import { offlineNoticeHomeClass, offlineNoticeRetryClass, renderOfflineNotice } from '#offline/offline-notice.js';

const head = {
  stylesheets: ['/assets/root-Ab12.css', '/assets/global-Cd34.css'],
  clientFactsScript: '(function(){/* facts */})()',
  homeHref: '/?home-from-the-registry',
};

describe('renderOfflineNotice', () => {
  const html = renderOfflineNotice(head);

  it('should say the page needs a connection in the offline words, with one heading and the page language', () => {
    expect(html.startsWith('<!DOCTYPE html><html lang="en">')).toBe(true);
    expect(html).toContain(`<title>${pageNeedsConnectionCopy[0]} · Tau</title>`);
    expect(html.match(/<h1\b/gu)).toHaveLength(1);
    expect(html).toContain(`>${pageNeedsConnectionCopy[0]}</h1>`);
    expect(html).toContain(`>${pageNeedsConnectionCopy[1]}</p>`);
    expect(html).toMatch(/<main\b/u);
  });

  it('should offer Try again at the same URL and Home, which opens offline, as links that need no script', () => {
    expect(html).toContain(`<a href="" class="${offlineNoticeRetryClass}">${offlineRetryLabel}</a>`);
    expect(html).toContain(`<a href="${head.homeHref}" class="${offlineNoticeHomeClass}">${offlineHomeLabel}</a>`);
  });

  it("should draw with the app's own stylesheets and theme, and run no code but the theme script", () => {
    for (const href of head.stylesheets) {
      expect(html).toContain(`<link rel="stylesheet" href="${href}">`);
    }
    expect(html).toContain(`<script>${head.clientFactsScript}</script>`);
    expect(html.match(/<script\b/gu)).toHaveLength(1);
    expect(html).not.toMatch(/modulepreload|type="module"/u);
  });

  it("should draw its actions as the design system's buttons", () => {
    expect(offlineNoticeRetryClass).toBe(buttonVariants({ variant: 'default' }));
    expect(offlineNoticeHomeClass).toBe(buttonVariants({ variant: 'outline' }));
  });
});
