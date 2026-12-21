import '#styles/scroll-shadows.browser.css';
import { commands } from 'vitest/browser';
import { afterEach, describe, expect, it } from 'vitest';

declare module 'vitest/internal/browser' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Augments the installed browser command registry.
  interface BrowserCommands {
    emulateReducedMotion(reduce: boolean): Promise<void>;
  }
}

type Edges = { readonly left: number; readonly right: number };

/**
 * The mask alpha at one edge: 1 draws the content whole, 0 fades it out. The edge's stop sits at
 * `min(distance, --scroll-fade-size)`, so the alpha is the share of the fade the distance has not reached.
 */
const alphaAt = (style: CSSStyleDeclaration, distanceProperty: string): number => {
  const distance = style.getPropertyValue(distanceProperty);
  expect(distance, `${distanceProperty} resolves to a length`).toMatch(/px$/);
  const size = Number.parseFloat(style.getPropertyValue('--scroll-fade-size'));
  return 1 - Math.min(Math.max(Number.parseFloat(distance), 0), size) / size;
};

const edgesOf = (element: HTMLElement): Edges => {
  const style = getComputedStyle(element);
  return { left: alphaAt(style, '--scroll-before-x'), right: alphaAt(style, '--scroll-after-x') };
};

const frames = async (count = 2): Promise<void> => {
  for (let frame = 0; frame < count; frame += 1) {
    // oxlint-disable-next-line no-await-in-loop -- each frame must pass before the scroll timeline samples the next
    await new Promise((resolve) => {
      requestAnimationFrame(resolve);
    });
  }
};

/**
 * A 300px strip whose content is `contentWidth` wide, scrolled to `scroll`, read once its timeline has sampled.
 * The class list is the one a host writes: `scroll-shadows-x` directly or through a descendant variant.
 */
const strip = async (
  contentWidth: number,
  scroll: number | 'end',
  host: 'direct' | 'variant' = 'direct',
): Promise<Edges & { readonly element: HTMLElement }> => {
  const root = document.createElement('div');
  root.className = host === 'variant' ? '[&_.strip]:scroll-shadows-x [&_.strip]:[--scroll-fade-size:42px]' : '';
  const element = document.createElement('div');
  element.className = host === 'variant' ? 'strip' : 'scroll-shadows-x';
  element.style.cssText = 'display:flex;width:300px;height:24px';
  const content = document.createElement('span');
  content.style.cssText = `flex:none;width:${contentWidth}px;height:24px`;
  element.append(content);
  root.append(element);
  document.body.append(root);
  element.scrollLeft = scroll === 'end' ? element.scrollWidth : scroll;
  await frames();
  return { element, ...edgesOf(element) };
};

afterEach(async () => {
  document.body.replaceChildren();
  await commands.emulateReducedMotion(false);
});

describe('scroll-shadows-x', () => {
  it('fades neither edge of a strip with nothing to scroll', async () => {
    expect(await strip(300, 0)).toMatchObject({ left: 1, right: 1 });
  });

  it('fades only the trailing edge of an overflowing strip at rest', async () => {
    /* The reported failure: a 0s duration pinned the timeline to its last keyframe, so the leading tab faded at
       scrollLeft 0 and the clipped trailing tab was cut without a fade. */
    expect(await strip(900, 0)).toMatchObject({ left: 1, right: 0 });
  });

  it('fades both edges mid-scroll and only the leading edge at the end', async () => {
    expect(await strip(900, 300)).toMatchObject({ left: 0, right: 0 });
    expect(await strip(900, 'end')).toMatchObject({ left: 0, right: 1 });
  });

  it('barely fades the leading edge of a strip that overflows by a rounding sliver', async () => {
    /* A percentage keyframe reached its full fade at the end of a 1px scroll range. */
    const { element, left } = await strip(301, 'end');

    expect(element.scrollLeft).toBeGreaterThan(0);
    expect(left).toBeGreaterThan(0.9);
  });

  it('drops the leading fade once a scrolled strip widens until it fits', async () => {
    /* The reported failure: scrolled to its active tab while its pane was narrow, the strip kept its leading tab
       faded at scrollLeft 0 after the pane widened and nothing was left to scroll. A finished scroll-driven
       animation holds its last value once its timeline goes inactive. */
    const { element } = await strip(400, 'end');

    expect(edgesOf(element)).toMatchObject({ left: 0, right: 1 });
    element.style.width = '500px';
    await frames();

    expect(element.scrollLeft).toBe(0);
    expect(edgesOf(element)).toMatchObject({ left: 1, right: 1 });
  });

  it('drops the trailing fade once a strip at rest widens until it fits', async () => {
    const { element } = await strip(400, 0);

    expect(edgesOf(element)).toMatchObject({ left: 1, right: 0 });
    element.style.width = '500px';
    await frames();

    expect(edgesOf(element)).toMatchObject({ left: 1, right: 1 });
  });

  it('follows a strip mid-scroll that narrows its overflow to a sliver', async () => {
    const { element } = await strip(400, 50);

    expect(edgesOf(element)).toMatchObject({ left: 0, right: 0 });
    element.style.width = '396px';
    await frames();

    expect(element.scrollLeft).toBe(4);
    expect(edgesOf(element).left).toBeGreaterThan(0.8);
    expect(edgesOf(element).right).toBe(1);
  });

  it('resolves an auto duration on every edge, whatever the initial duration of the engine', async () => {
    const { element } = await strip(900, 0);

    expect(getComputedStyle(element).animationDuration).toBe('auto, auto');
  });

  it('draws the same edges through a descendant variant, as the Dockview tab strip applies it', async () => {
    expect(await strip(300, 0, 'variant')).toMatchObject({ left: 1, right: 1 });
    expect(await strip(900, 0, 'variant')).toMatchObject({ left: 1, right: 0 });
  });

  it('draws the same edges under reduced motion', async () => {
    await commands.emulateReducedMotion(true);

    expect(await strip(300, 0)).toMatchObject({ left: 1, right: 1 });
    expect(await strip(900, 0)).toMatchObject({ left: 1, right: 0 });
  });
});

describe('scroll-shadows-y', () => {
  it('tracks the distance to each edge and drops both once the list fits', async () => {
    const element = document.createElement('div');
    element.className = 'scroll-shadows-y';
    element.style.cssText = 'height:300px;width:24px';
    const content = document.createElement('div');
    content.style.cssText = 'height:900px';
    element.append(content);
    document.body.append(element);
    element.scrollTop = 200;
    await frames();
    const style = getComputedStyle(element);

    expect([style.getPropertyValue('--scroll-before-y'), style.getPropertyValue('--scroll-after-y')]).toEqual([
      '200px',
      '400px',
    ]);
    element.style.height = '1000px';
    await frames();

    expect([style.getPropertyValue('--scroll-before-y'), style.getPropertyValue('--scroll-after-y')]).toEqual([
      '0px',
      '0px',
    ]);
  });
});
