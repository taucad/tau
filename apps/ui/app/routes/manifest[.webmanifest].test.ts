// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { appStartUrl, homeAppEntry } from '#lib/route-classes.js';
import { loader } from '#routes/manifest[.webmanifest].js';

describe('manifest.webmanifest', () => {
  it('should launch the installed app into Home under a stable identity (PL7)', async () => {
    const response = (await loader({} as Parameters<typeof loader>[0])) as Response;
    const manifest = (await response.json()) as Record<string, unknown>;

    expect([manifest['start_url'], manifest['id'], manifest['scope']]).toStrictEqual([appStartUrl, '/', '/']);
    // The start URL is Home even for a visitor with no `tau-entry` preference, so the worker answers it offline.
    expect(homeAppEntry(new URL(appStartUrl, 'https://tau.new').searchParams, undefined)).toBe(true);
    expect(response.headers.get('content-type')).toBe('application/manifest+json');
  });

  it('should install as a standalone app with no display override, so Android keeps its status bar', async () => {
    const response = (await loader({} as Parameters<typeof loader>[0])) as Response;
    const manifest = (await response.json()) as Record<string, unknown>;

    expect(manifest['display']).toBe('standalone');
    expect(manifest).not.toHaveProperty('display_override');
  });

  it('should declare transparent icons for any use and padded white icons for masking', async () => {
    const response = (await loader({} as Parameters<typeof loader>[0])) as Response;
    const manifest = (await response.json()) as { icons: Array<{ src: string; sizes: string; purpose: string }> };

    expect(manifest.icons.map(({ src, sizes, purpose }) => [src, sizes, purpose])).toStrictEqual([
      ['/android-chrome-192x192.png', '192x192', 'any'],
      ['/android-chrome-512x512.png', '512x512', 'any'],
      ['/android-chrome-maskable-192x192.png', '192x192', 'maskable'],
      ['/android-chrome-maskable-512x512.png', '512x512', 'maskable'],
    ]);
  });
});
