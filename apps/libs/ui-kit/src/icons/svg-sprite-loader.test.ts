/**
 * The sprite loader (app styling performance B2): one function, run by the inline script in the server-rendered
 * document and called by the sprite mount on the client, appends the sprite once.
 */
import { runInThisContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildSvgSpriteScript, loadSvgSprite, svgSpriteElementId } from '#icons/svg-sprite-loader.js';

const markup =
  '<svg xmlns="http://www.w3.org/2000/svg"><g display="none"><symbol id="kcl" viewBox="0 0 10 10"></symbol></g></svg>';

/** A `fetch` that answers every URL with the sprite markup. */
const stubSpriteFetch = (): ReturnType<typeof vi.fn> => {
  const fetchSpy = vi.fn(async () => new Response(markup));
  vi.stubGlobal('fetch', fetchSpy);
  return fetchSpy;
};

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe('loadSvgSprite (B2)', () => {
  it('should append the fetched sprite in one hidden container', async () => {
    const fetchSpy = stubSpriteFetch();

    await loadSvgSprite(svgSpriteElementId, ['/assets/sprite-A.svg']);

    const container = document.querySelector(`#${svgSpriteElementId}`);
    expect(fetchSpy).toHaveBeenCalledExactlyOnceWith('/assets/sprite-A.svg');
    expect(container?.parentElement).toBe(document.body);
    expect(container?.getAttribute('aria-hidden')).toBe('true');
    expect(container?.querySelector('symbol#kcl')).not.toBeNull();
  });

  it('should fetch nothing while the container is in the document', async () => {
    const fetchSpy = stubSpriteFetch();
    const container = document.createElement('div');
    container.id = svgSpriteElementId;
    document.body.append(container);

    await loadSvgSprite(svgSpriteElementId, ['/assets/sprite-A.svg']);

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(document.querySelectorAll(`#${svgSpriteElementId}`)).toHaveLength(1);
  });

  it('should append the sprite once when two loads overlap', async () => {
    stubSpriteFetch();

    await Promise.all([
      loadSvgSprite(svgSpriteElementId, ['/assets/sprite-A.svg']),
      loadSvgSprite(svgSpriteElementId, ['/assets/sprite-A.svg']),
    ]);

    expect(document.querySelectorAll(`#${svgSpriteElementId}`)).toHaveLength(1);
    expect(document.querySelectorAll('symbol#kcl')).toHaveLength(1);
  });
});

describe('buildSvgSpriteScript (B2)', () => {
  it('should run the same loader, behind the guard the static shell check recognises', async () => {
    stubSpriteFetch();
    const script = buildSvgSpriteScript(['/assets/sprite-A.svg']);

    expect(script.startsWith('(()=>{if(document.getElementById("tau-svg-sprite"))return;')).toBe(true);
    expect(script).toContain(String(loadSvgSprite));
    runInThisContext(script);

    await vi.waitFor(() => {
      expect(document.querySelector(`#${svgSpriteElementId} symbol#kcl`)).not.toBeNull();
    });
  });
  /* The inline script and the mount effect can load at once; a failed one must not leave an empty container that stops
   * the other, or a later load, from appending the symbols. */
  it('should append nothing on a failed response, so a later load still appends the sprite', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 503 })),
    );
    await loadSvgSprite(svgSpriteElementId, ['/assets/sprite-A.svg']);
    expect(document.querySelector(`#${svgSpriteElementId}`)).toBeNull();

    stubSpriteFetch();
    await loadSvgSprite(svgSpriteElementId, ['/assets/sprite-A.svg']);
    expect(document.querySelectorAll('symbol#kcl')).toHaveLength(1);
  });
});
