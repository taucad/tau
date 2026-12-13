import '#styles/global.css';
import { act, cleanup, render } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { commands, page } from 'vitest/browser';
import { resetHandOffStoreForTest } from '#components/hand-off/hand-off-store.js';
import { frameTabAttribute, writePhoneFrameHint, writeWideFrameHint } from '#lib/frame-hint.js';
import { WorkspaceFrame } from '#routes/w.$workspace.$project/workspace-frame.js';

/*
 * S1 characterization (app styling performance, I7): the frame's parts give way to the content after them by real
 * Chromium's own cascade, so the computed `display` and `visibility` of each part, at a wide and a phone viewport, stay
 * the same whichever element carries the `:has()`. Written against the frame-anchored rules and kept green after.
 */

const parts = {
  lanes: '[data-slot=workspace-frame-lanes]',
  composer: '[data-slot=workspace-frame-composer]',
  phone: '[data-slot=workspace-frame-phone]',
  'top-bar': '[data-frame-part=top-bar]',
  viewer: '[data-frame-part=viewer]',
  sheet: '[data-frame-part=sheet]',
  'tab-bar': '[data-frame-part=tab-bar]',
} as const;

type Part = keyof typeof parts;

/** The viewports and the phone surface the frame hint remembers: the chat sheet draws the sheet, the model the tab bar. */
const layouts = {
  wide: { size: [1280, 800], tab: 'chat' },
  'phone on the chat sheet': { size: [390, 844], tab: 'chat' },
  'phone on the model': { size: [390, 844], tab: 'viewer' },
} as const;

/**
 * Each part's own computed `display` and `visibility`, and whether it is drawn at all (its ancestors included).
 *
 * @returns The parts' styles, keyed by part.
 */
const readParts = (): Record<Part, string> => {
  const frame = document.querySelector('[data-slot=workspace-frame]')!;
  return Object.fromEntries(
    Object.entries(parts).map(([name, selector]) => {
      const element = frame.querySelector(selector)!;
      const style = getComputedStyle(element);
      const drawn = element.checkVisibility({ visibilityProperty: true }) ? 'drawn' : 'unseen';
      return [name, `${style.display} ${style.visibility} ${drawn}`];
    }),
  ) as Record<Part, string>;
};

const drawFrame = (
  content: React.ReactNode,
  { isPending = false, tab = 'chat' }: { readonly isPending?: boolean; readonly tab?: 'chat' | 'viewer' } = {},
): void => {
  writeWideFrameHint('home/one', {
    chatOpen: true,
    chatWidth: 440,
    workbenchOpen: true,
    workbenchWidth: 420,
    compactAuxiliary: 'chat',
  });
  writePhoneFrameHint('home/one', tab);
  globalThis.history.replaceState(null, '', '/w/home/one');
  render(
    <MemoryRouter initialEntries={['/w/home/one']}>
      <Routes>
        <Route
          path='/w/:workspace/:project'
          element={<WorkspaceFrame isPending={isPending}>{content}</WorkspaceFrame>}
        />
      </Routes>
    </MemoryRouter>,
  );
};

/**
 * The selectors in which a `:has()` is followed by a combinator, so they style an element other than the one `:has()`
 * tests (I7), at any depth of `:is()`, `:where()` or `:not()`.
 *
 * @param selector - A selector list as the browser serializes it.
 * @returns Whether a `:has()` in it is not in its selector's last compound.
 */
const hasNonSubjectHas = (selector: string): boolean => {
  for (let start = selector.indexOf(':has('); start !== -1; start = selector.indexOf(':has(', start + 1)) {
    let depth = 0;
    let index = start + ':has'.length;
    for (; index < selector.length; index += 1) {
      const character = selector[index];
      depth += character === '(' || character === '[' ? 1 : character === ')' || character === ']' ? -1 : 0;
      if (depth === 0) {
        break;
      }
    }
    /* After the `:has()`, at its own depth: a combinator before the compound ends is a non-subject `:has()`. */
    for (index += 1; index < selector.length; index += 1) {
      const character = selector[index]!;
      if (character === ',' || character === ')') {
        break;
      }
      if (character === '(' || character === '[') {
        let inner = 1;
        while (inner > 0 && index + 1 < selector.length) {
          index += 1;
          inner += '(['.includes(selector[index]!) ? 1 : ')]'.includes(selector[index]!) ? -1 : 0;
        }
        continue;
      }
      if (' >+~'.includes(character)) {
        return true;
      }
    }
  }
  return false;
};

/**
 * Every style rule's selector in the document's sheets, nested group rules included.
 *
 * @returns The selectors.
 */
const documentSelectors = (): string[] => {
  const selectors: string[] = [];
  const walk = (rules: CSSRuleList): void => {
    for (const rule of rules) {
      if (rule instanceof CSSStyleRule) {
        selectors.push(rule.selectorText);
      }
      if ('cssRules' in rule) {
        walk((rule as CSSGroupingRule).cssRules);
      }
    }
  };
  for (const sheet of document.styleSheets) {
    walk(sheet.cssRules);
  }
  return selectors;
};

/** Lets the browser apply a mutation's style before it is read. */
const nextFrame = async (): Promise<void> =>
  new Promise((resolve) => {
    requestAnimationFrame(() => {
      resolve();
    });
  });

describe('WorkspaceFrame hand-overs in Chromium', () => {
  beforeEach(() => {
    globalThis.localStorage.clear();
    resetHandOffStoreForTest();
  });

  afterEach(() => {
    cleanup();
    globalThis.history.replaceState(null, '', '/');
    document.documentElement.removeAttribute('style');
    document.documentElement.removeAttribute(frameTabAttribute);
  });

  const scenarios: ReadonlyArray<readonly [string, React.ReactNode, { readonly isPending?: boolean }]> = [
    ['nothing ready yet', <p key='p'>content</p>, {}],
    [
      'the split view sized its panes',
      <main key='m'>
        <section data-workspace-lanes='ready' />
      </main>,
      {},
    ],
    ["the split view sized its panes, as the frame's own child", <section key='s' data-workspace-lanes='ready' />, {}],
    [
      'the live layout closed the chat lane',
      <main key='m'>
        <section data-chat-lane='hidden' />
      </main>,
      {},
    ],
    [
      "a failure in the workspace's place",
      <main key='m'>
        <div role='alert' />
      </main>,
      {},
    ],
    ["a failure as the frame's own child", <div key='a' role='alert' />, {}],
    [
      'an alert inside the live desktop workspace',
      <section key='s' data-project-workspace=''>
        <div role='alert' />
      </section>,
      {},
    ],
    [
      'an alert inside the live phone workspace',
      <section key='s' data-mobile-workspace='pending'>
        <div role='alert' />
      </section>,
      {},
    ],
    ['a failure while the route is pending', <div key='a' role='alert' />, { isPending: true }],
    ["a notice in the workspace's place", <div key='n' data-slot='project-route-notice' />, {}],
    ['a notice while the route is pending', <div key='n' data-slot='project-route-notice' />, { isPending: true }],
    [
      'the phone workspace restored its layout on the chat sheet',
      <section key='s' data-mobile-workspace='ready' data-mobile-tab='chat' />,
      {},
    ],
    [
      'the phone workspace restored its layout on another surface',
      <div key='d'>
        <section data-mobile-workspace='ready' data-mobile-tab='parameters' />
      </div>,
      {},
    ],
    [
      'the phone workspace drew its viewer stage',
      <section key='s' data-mobile-workspace='ready' data-mobile-tab='chat'>
        <div>
          <div data-slot='viewer-stage' />
        </div>
      </section>,
      {},
    ],
    [
      'a viewer stage before the phone workspace is ready',
      <section key='s' data-mobile-workspace='pending'>
        <div data-slot='viewer-stage' />
      </section>,
      {},
    ],
  ];

  for (const [
    layout,
    {
      size: [width, height],
      tab,
    },
  ] of Object.entries(layouts)) {
    it.each(scenarios)(`${layout}, with %s, each part computes the same style`, async (_name, content, options) => {
      await page.viewport(width, height);
      drawFrame(content, { ...options, tab });
      await nextFrame();

      expect(readParts()).toMatchSnapshot();
    });
  }

  /* S1, I7: no frame rule anchors a `:has()` on the frame, a lane, the phone frame or the served composer box and
   * styles another element. */
  it('compiles no non-subject `:has()` for the frame or its composer box', () => {
    const selectors = documentSelectors();
    const frameSelectors = selectors.filter((selector) =>
      /workspace-frame|frame-part|frame-phone|data-composer-rest/u.test(selector),
    );

    expect(selectors.length).toBeGreaterThan(1000);
    expect(frameSelectors.filter((selector) => selector.includes(':has('))).not.toEqual([]);
    expect(frameSelectors.filter((selector) => hasNonSubjectHas(selector))).toEqual([]);
    expect(hasNonSubjectHas(String.raw`:is(:where(.group\/x):has(input) *)`)).toBe(true);
    expect(hasNonSubjectHas('.a:has(~ [data-x="1"], ~ * [data-x="1"])')).toBe(false);
    expect(hasNonSubjectHas('[data-slot="f"]:not([p]) > .b:has(~ [role="alert"]:not([w] *))')).toBe(false);
  });

  /* The hand-overs follow the content as it changes, not only as it first renders. */
  it('follows the phone workspace as it becomes ready, shows another surface and draws its viewer stage', async () => {
    await page.viewport(...layouts['phone on the chat sheet'].size);
    drawFrame(<section data-testid='workspace' data-mobile-workspace='pending' data-mobile-tab='chat' />);
    await nextFrame();
    const workspace = document.querySelector<HTMLElement>('[data-testid=workspace]')!;
    const resting = readParts();

    await act(async () => {
      workspace.dataset['mobileWorkspace'] = 'ready';
      await nextFrame();
    });
    const ready = readParts();
    expect(ready['top-bar']).toMatch(/hidden unseen$|^none /u);
    expect(ready.sheet).toMatch(/^none /u);
    expect(ready['tab-bar']).toMatch(/^none /u);
    expect(ready.viewer).toBe(resting.viewer);
    expect(ready.composer).toBe(resting.composer);

    await act(async () => {
      workspace.dataset['mobileTab'] = 'parameters';
      const stage = document.createElement('div');
      stage.dataset['slot'] = 'viewer-stage';
      workspace.append(stage);
      await nextFrame();
    });
    const elsewhere = readParts();
    expect(elsewhere.composer).toMatch(/^none /u);
    expect(elsewhere.viewer).toMatch(/^none /u);

    await act(async () => {
      workspace.dataset['mobileWorkspace'] = 'pending';
      await nextFrame();
    });
    expect(readParts()).toEqual(resting);
  });
});

declare module 'vitest/internal/browser' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Augments the installed browser command registry.
  interface BrowserCommands {
    workspaceFrameCoarsePointer(coarse: boolean): Promise<void>;
  }
}

/*
 * S1 characterization of the served composer's one-row rest on a phone (`composer-collapsed:` and
 * `in-composer-collapsed:` in `@taucad/ui/styles/tokens.css`): the box, its input and its bar compute the same styles at
 * rest (empty and unfocused), focused and with text, under a fine and a coarse pointer, whichever element tests the
 * input.
 */
describe('The served composer box at rest in Chromium', () => {
  const composerParts = {
    box: ['[data-composer-rest]', ['min-height', 'border-top-left-radius', 'padding-top', 'padding-bottom']],
    input: ['[data-composer-rest] [data-hand-off]', ['padding-left', 'padding-right', 'max-height', 'overflow-y']],
    textarea: [
      '[data-composer-rest] textarea',
      ['padding-left', 'padding-bottom', 'line-height', 'overflow-y', 'font-size'],
    ],
    bar: [
      '[data-composer-rest] [data-slot=composer-bar]',
      ['margin-top', 'padding-left', 'padding-right', 'pointer-events'],
    ],
    collapsible: ['[data-composer-rest] [data-slot=composer-collapsible]', ['visibility', 'opacity', 'pointer-events']],
    send: ['[data-composer-rest] [data-slot=composer-right]', ['pointer-events']],
  } as const;

  /**
   * The composer parts' styles once their collapse transitions have ended.
   *
   * @returns Each part's listed properties.
   */
  const readComposer = (): Record<string, string> => {
    for (const animation of document.getAnimations()) {
      if (animation instanceof CSSTransition) {
        animation.finish();
      }
    }
    return Object.fromEntries(
      Object.entries(composerParts).map(([name, [selector, properties]]) => {
        const style = getComputedStyle(document.querySelector(selector)!);
        return [name, properties.map((property) => `${property}: ${style.getPropertyValue(property)}`).join('; ')];
      }),
    );
  };

  const typeInto = (textarea: HTMLTextAreaElement, text: string): void => {
    textarea.value = text;
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  };

  beforeEach(() => {
    globalThis.localStorage.clear();
    resetHandOffStoreForTest();
  });

  afterEach(() => {
    cleanup();
    globalThis.history.replaceState(null, '', '/');
    document.documentElement.removeAttribute('style');
    document.documentElement.removeAttribute(frameTabAttribute);
  });

  /* The fine pointer's rows first: Chromium keeps no fine pointer once touch emulation is turned off. */
  for (const pointer of ['fine', 'coarse'] as const) {
    it.each([
      ['wide', [1280, 800]],
      ['phone', [390, 844]],
    ] as const)(
      `under a ${pointer} pointer at %s width, rests, opens on focus and stays open with text`,
      async (_name, [width, height]) => {
        if (pointer === 'coarse') {
          await commands.workspaceFrameCoarsePointer(true);
        }
        await page.viewport(width, height);
        drawFrame(<p>content</p>);
        await nextFrame();
        const textarea = document.querySelector<HTMLTextAreaElement>('[data-composer-rest] textarea')!;
        const rest = readComposer();

        await act(async () => {
          textarea.focus();
          await nextFrame();
        });
        const focused = readComposer();
        await act(async () => {
          typeInto(textarea, 'a cube');
          await nextFrame();
        });
        const typed = readComposer();
        await act(async () => {
          textarea.blur();
          await nextFrame();
        });
        const typedUnfocused = readComposer();
        await act(async () => {
          typeInto(textarea, '');
          await nextFrame();
        });

        expect(matchMedia('(pointer: coarse)').matches).toBe(pointer === 'coarse');
        expect({ rest, focused, typed, typedUnfocused }).toMatchSnapshot();
        expect(readComposer()).toEqual(rest);
      },
    );
  }
});
