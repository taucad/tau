/**
 * The icon sprite in a real browser with the shipped styles (app styling performance S5 step one, invariant I12): the
 * symbols that need no paint server sit under `display: none`, so no style pass reaches them, and still paint through
 * `<use href>`; the logos that need a paint server stay where they render.
 */
import '#styles/global.css';
import { render } from '@testing-library/react';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import spriteUrl from '@taucad/ui-kit/icons/generated/sprite.svg?url';
import { SvgIcon } from '@taucad/ui-kit/icons/svg-icon';
import { buildSvgSpriteScript, svgSpriteElementId } from '@taucad/ui-kit/icons/svg-sprite-loader';
import type { SvgIcons } from '@taucad/ui-kit/icons/generated/svg-icons';

/** A single-colour symbol and a logo drawn with gradients. */
const monoIconId = 'openscad' satisfies SvgIcons;
const logoIconId = 'meta' satisfies SvgIcons;

/** How many of an element's screenshot pixels differ from the white page behind it. */
const paintedPixels = async (element: Element): Promise<number> => {
  const { base64 } = await page.elementLocator(element).screenshot({ base64: true });
  const response = await fetch(`data:image/png;base64,${base64}`);
  const bitmap = await createImageBitmap(await response.blob());
  const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
  if (context === null) {
    throw new Error('No 2D context to read the screenshot');
  }
  context.drawImage(bitmap, 0, 0);
  const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
  let painted = 0;
  for (let index = 0; index < data.length; index += 4) {
    if (data[index]! < 200 || data[index + 1]! < 200 || data[index + 2]! < 200) {
      painted += 1;
    }
  }
  return painted;
};

/** The `<use>` of the rendered icon with `id`. */
const useOf = (id: SvgIcons): SVGUseElement => {
  const use = document.querySelector<SVGUseElement>(`[data-testid="${id}"] use`);
  if (use === null) {
    throw new Error(`No rendered icon ${id}`);
  }
  return use;
};

beforeAll(async () => {
  document.body.style.background = 'white';
  // The server-rendered document's inline script, run as the browser runs it.
  const script = document.createElement('script');
  script.textContent = buildSvgSpriteScript([spriteUrl]);
  document.head.append(script);
  await vi.waitFor(() => {
    expect(document.querySelector(`#${svgSpriteElementId} symbol#${monoIconId}`)).not.toBeNull();
  });
});

afterAll(() => {
  document.querySelector(`#${svgSpriteElementId}`)?.remove();
});

describe('the icon sprite (S5 step one)', () => {
  it('should keep a single-colour symbol under display: none and still paint it through <use href>', async () => {
    render(
      <div style={{ color: 'black', padding: 8, width: 'max-content' }}>
        <SvgIcon data-testid={monoIconId} id={monoIconId} width={48} height={48} />
      </div>,
    );
    const symbol = document.querySelector(`#${svgSpriteElementId} symbol#${monoIconId}`);
    const use = useOf(monoIconId);
    const box = use.getBoundingClientRect();

    expect(getComputedStyle(symbol!.parentElement!).display).toBe('none');
    expect(use.href.baseVal).toBe(`#${monoIconId}`);
    expect(box.width).toBeGreaterThan(0);
    expect(box.height).toBeGreaterThan(0);
    expect(await paintedPixels(use.ownerSVGElement!)).toBeGreaterThan(50);
  });

  it('should keep a logo that needs a paint server out of display: none, and paint it', async () => {
    render(
      <div style={{ padding: 8, width: 'max-content' }}>
        <SvgIcon data-testid={logoIconId} id={logoIconId} width={48} height={48} />
      </div>,
    );
    const symbol = document.querySelector(`#${svgSpriteElementId} symbol#${logoIconId}`);
    const use = useOf(logoIconId);
    let ancestor = symbol?.parentElement ?? null;
    const displays: string[] = [];
    while (ancestor !== null) {
      displays.push(getComputedStyle(ancestor).display);
      ancestor = ancestor.parentElement;
    }

    expect(displays).not.toContain('none');
    expect(use.getBoundingClientRect().width).toBeGreaterThan(0);
    expect(await paintedPixels(use.ownerSVGElement!)).toBeGreaterThan(50);
  });
});
