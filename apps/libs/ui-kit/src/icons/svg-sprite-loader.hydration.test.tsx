// @vitest-environment jsdom
import { act } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SvgSpriteLoader, buildSvgSpriteScript } from '#icons/svg-sprite-loader.js';

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe('SvgSpriteLoader hydration', () => {
  /* The script embeds the loader's source, and the server and client bundles print that source differently (tabs and
   * `(url) =>` against two spaces and `url =>`). The page runs the server's copy, so the client's must not count as a
   * mismatch. */
  it('should hydrate over a server copy of the loader printed differently', async () => {
    const urls = ['/sprite.svg'];
    const container = document.createElement('div');
    const serverScript = document.createElement('script');
    /* Any difference in the printed source stands for the bundles' different printing. */
    serverScript.textContent = `${buildSvgSpriteScript(urls)} `;
    container.append(serverScript);
    document.body.append(container);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await act(async () => {
      hydrateRoot(container, <SvgSpriteLoader urls={urls} />);
    });

    expect(errors.mock.calls.flat().join('\n')).not.toMatch(/hydrat|did not match|dangerouslySetInnerHTML/iu);
  });
});
