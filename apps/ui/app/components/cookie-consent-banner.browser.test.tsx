import '#styles/global.css';
import type { ReactNode } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import type * as ReactRouter from 'react-router';
import { CookieConsentBanner } from '#components/cookie-consent-banner.js';

vi.mock('react-router', async (loadOriginal) => ({
  ...(await loadOriginal<typeof ReactRouter>()),
  useRouteLoaderData: () => undefined,
}));

/**
 * The banner as the root mounts it: before the application, whose page pins a bar to the screen's bottom edge. A
 * 50 px chrome size keeps the action bar's clearance (74 px) apart from the tab bar's (68 px).
 */
function Document({ children }: { readonly children?: ReactNode }): React.JSX.Element {
  return (
    <>
      <CookieConsentBanner />
      <div data-testid='application'>{children}</div>
    </>
  );
}

const bannerBottom = (): string =>
  getComputedStyle(screen.getByRole('complementary', { name: 'Optional analytics' })).bottom;

describe('the consent banner over a phone page’s bottom bar (S1, I7)', () => {
  beforeAll(async () => {
    await page.viewport(390, 844);
    document.documentElement.style.setProperty('--chrome-size', '50px');
  });

  afterAll(() => {
    document.documentElement.style.removeProperty('--chrome-size');
  });

  afterEach(() => {
    cleanup();
  });

  it('should stand 8 px above the screen’s bottom edge on a page with no bottom bar', () => {
    render(<Document />);
    expect(bannerBottom()).toBe('8px');
  });

  it('should stand 8 px above a page’s bottom primary capsule', () => {
    render(
      <Document>
        <div data-slot='page-action-bar' />
      </Document>,
    );
    expect(bannerBottom()).toBe('74px');
  });

  it('should stand 8 px above the workbench tab bar', () => {
    render(
      <Document>
        <div data-slot='workbench-tab-bar' />
      </Document>,
    );
    expect(bannerBottom()).toBe('68px');
  });

  it('should ignore a hidden workbench tab bar', () => {
    render(
      <Document>
        <div data-slot='workbench-tab-bar' hidden />
      </Document>,
    );
    expect(bannerBottom()).toBe('8px');
  });

  it('should see a bar that is the application’s own sibling as well as one inside it', () => {
    render(
      <>
        <CookieConsentBanner />
        <div data-slot='workbench-tab-bar' />
      </>,
    );
    expect(bannerBottom()).toBe('68px');
  });

  it('should keep its desktop place from md up', async () => {
    await page.viewport(1024, 768);
    render(
      <Document>
        <div data-slot='workbench-tab-bar' />
      </Document>,
    );
    expect(bannerBottom()).toBe('8px');
    await page.viewport(390, 844);
  });
});
