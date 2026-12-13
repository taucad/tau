// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import * as Cookies from 'es-cookie';
import { renderToString } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { setSashSize } from 'allotment';
import {
  applyClientFacts,
  clientFactsScript,
  clientFactsStorageKey,
  forgetClientFacts,
  readClientFacts,
  retireLegacyFactCookies,
  useClientFact,
  useDocumentFact,
  writeClientFacts,
} from '#lib/client-facts.js';
import type { ClientFacts } from '#lib/client-facts.js';

const root = document.documentElement;

const resetRoot = (): void => {
  for (const name of root.getAttributeNames()) {
    root.removeAttribute(name);
  }
};

const runHeadScript = (): void => {
  // oxlint-disable-next-line no-new-func -- the subject under test is the inline script's source.
  const run = new Function(clientFactsScript) as () => void;
  run();
};

/** What `<html>` carries once the facts are applied: the part the CSS and the first client render read. */
const rootState = (): Record<string, string | undefined> => ({
  class: [...root.classList].sort().join(' '),
  sidebarClosed: root.dataset['sidebarClosed'],
  pointerCursors: root.dataset['pointerCursors'],
});

const setPrefersLight = (matches: boolean): void => {
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  );
};

beforeEach(() => {
  localStorage.clear();
  forgetClientFacts();
  resetRoot();
  setPrefersLight(true);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The P2 facts matrix: each row is a device the document must paint correctly before hydration. */
const matrix: ReadonlyArray<readonly [string, ClientFacts, boolean]> = [
  ['nothing stored, light OS', {}, true],
  ['nothing stored, dark OS', {}, false],
  ['System on a dark OS', { theme: 'system' }, false],
  ['Dark on a light OS', { theme: 'dark' }, true],
  ['Light on a dark OS', { theme: 'light' }, false],
  ['Black', { theme: 'black' }, true],
  ['High Contrast', { theme: 'high-contrast' }, true],
  ['sidebar closed', { sidebarOpen: false }, true],
  ['sidebar open', { sidebarOpen: true }, true],
  ['pointer cursors', { pointerCursors: true }, true],
];

describe('client facts head script', () => {
  it.each(matrix)('applies the same <html> state as the runtime writer: %s', (_label, facts, prefersLight) => {
    setPrefersLight(prefersLight);
    localStorage.setItem(clientFactsStorageKey, JSON.stringify({ v: 1, ...facts }));

    runHeadScript();
    const fromScript = rootState();
    resetRoot();
    applyClientFacts(facts, root, prefersLight);

    expect(fromScript).toStrictEqual(rootState());
  });

  it('applies Black and High Contrast over the dark base, before first paint', () => {
    localStorage.setItem(clientFactsStorageKey, JSON.stringify({ v: 1, theme: 'black' }));

    runHeadScript();

    expect([...root.classList]).toStrictEqual(['dark', 'black']);
  });

  it('ignores a record of another version and leaves the system default', () => {
    setPrefersLight(false);
    localStorage.setItem(clientFactsStorageKey, JSON.stringify({ v: 2, theme: 'light', sidebarOpen: false }));

    runHeadScript();

    expect(rootState()).toMatchObject({ class: 'dark', sidebarClosed: undefined });
  });

  it('leaves the neutral default when storage throws', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
    });

    expect(runHeadScript).not.toThrow();
    expect(root.dataset['sidebarClosed']).toBeUndefined();
  });

  it('folds the stores from before the record into it once, with no flash', () => {
    setPrefersLight(true);
    localStorage.setItem('tau-theme', 'dark');
    localStorage.setItem('tau-sidebar-op', 'false');
    localStorage.setItem('tau-pointer-cursors', 'true');

    runHeadScript();

    expect(rootState()).toMatchObject({ class: 'dark', sidebarClosed: '', pointerCursors: 'true' });
    expect(JSON.parse(localStorage.getItem(clientFactsStorageKey) ?? '{}')).toStrictEqual({
      v: 1,
      theme: 'dark',
      sidebarOpen: false,
      pointerCursors: true,
    });
    expect(localStorage.getItem('tau-theme')).toBeNull();
    expect(localStorage.getItem('tau-sidebar-op')).toBeNull();
    expect(localStorage.getItem('tau-pointer-cursors')).toBeNull();
    forgetClientFacts();
    expect(readClientFacts()).toStrictEqual({ theme: 'dark', sidebarOpen: false, pointerCursors: true });
  });
});

/** The two sash variables on `<html>`, as Allotment and the head script write them inline. */
const sashState = (): Record<string, string> => ({
  sashSize: root.style.getPropertyValue('--sash-size'),
  sashHoverSize: root.style.getPropertyValue('--sash-hover-size'),
});

/**
 * Allotment's own touch test (`allotment` `dist/modern.mjs`, the module-level `navigator` check): a user agent naming
 * Macintosh, iPad or iPhone, with touch points. On those devices it calls `setSashSize(20)` at its first mount.
 */
const allotmentSetsSashSize = (userAgent: string, maxTouchPoints: number): boolean =>
  (userAgent.includes('Macintosh') || userAgent.includes('iPad') || userAgent.includes('iPhone')) &&
  Boolean(maxTouchPoints) &&
  maxTouchPoints > 0;

const userAgents = {
  ipad: 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/604.1',
  iphone:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
  windows:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  android:
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
} as const;

const devices: ReadonlyArray<readonly [keyof typeof userAgents, number]> = [
  ['ipad', 5],
  ['iphone', 5],
  ['mac', 5],
  ['mac', 0],
  ['ipad', 0],
  ['windows', 10],
  ['windows', 0],
  ['android', 5],
];

describe('client facts head script sash sizes', () => {
  it.each(devices)("sets the sash sizes exactly when Allotment's test holds: %s, %i touch points", (device, points) => {
    vi.stubGlobal('navigator', { userAgent: userAgents[device], maxTouchPoints: points });

    runHeadScript();

    const expected = allotmentSetsSashSize(userAgents[device], points);
    expect(root.style.getPropertyValue('--sash-size') !== '').toBe(expected);
    expect(root.style.getPropertyValue('--sash-hover-size') !== '').toBe(expected);
  });

  it('sets the sash sizes and the theme when reading localStorage itself throws', () => {
    vi.stubGlobal('navigator', { userAgent: userAgents.ipad, maxTouchPoints: 5 });
    vi.spyOn(globalThis, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });

    expect(runHeadScript).not.toThrow();

    expect(sashState()).not.toStrictEqual({ sashSize: '', sashHoverSize: '' });
    expect(root.classList.contains('light')).toBe(true);
  });

  it("writes the values Allotment's setSashSize(20) writes, so its later write changes no computed value", () => {
    vi.stubGlobal('navigator', { userAgent: userAgents.ipad, maxTouchPoints: 5 });
    runHeadScript();
    const fromScript = sashState();
    resetRoot();

    setSashSize(20);

    expect(fromScript).toStrictEqual(sashState());
    expect(fromScript).not.toStrictEqual({ sashSize: '', sashHoverSize: '' });
  });

  it("keeps the snapshot of Allotment's touch test in step with the installed Allotment", () => {
    const entry = createRequire(import.meta.url).resolve('allotment');
    const source = readFileSync(path.join(path.dirname(entry), 'modern.mjs'), 'utf8');

    // A change to Allotment's test fails here: update `allotmentSetsSashSize` and the head script together.
    expect(source).toMatch(
      /\(\w+ = navigator\.userAgent, \w+ = \w+\.indexOf\("Macintosh"\) >= 0, \w+ = \(\w+\.indexOf\("Macintosh"\) >= 0 \|\| \w+\.indexOf\("iPad"\) >= 0 \|\| \w+\.indexOf\("iPhone"\) >= 0\) && !!navigator\.maxTouchPoints && navigator\.maxTouchPoints > 0\)/,
    );
    expect(source).toMatch(/\w+ && (\w+)\(20\)/);
  });
});

/** The attribute mutations `<html>` records while `write` runs. */
const rootMutations = (write: () => void): MutationRecord[] => {
  const observer = new MutationObserver(() => undefined);
  observer.observe(root, { attributes: true, attributeOldValue: true });
  write();
  const records = observer.takeRecords();
  observer.disconnect();
  return records;
};

describe('applyClientFacts', () => {
  it.each(matrix)('records no mutation on <html> when nothing changed: %s', (_label, facts, prefersLight) => {
    applyClientFacts(facts, root, prefersLight);

    const records = rootMutations(() => {
      applyClientFacts(facts, root, prefersLight);
    });

    expect(records).toStrictEqual([]);
  });

  it('still replaces the theme class when the theme changes', () => {
    applyClientFacts({ theme: 'black' }, root, true);

    const records = rootMutations(() => {
      applyClientFacts({ theme: 'light' }, root, true);
    });

    expect([...root.classList]).toStrictEqual(['light']);
    expect(records.map((record) => record.attributeName)).toContain('class');
  });

  it('writes only the attribute that changed', () => {
    applyClientFacts({ theme: 'dark', sidebarOpen: true }, root, true);

    const records = rootMutations(() => {
      applyClientFacts({ theme: 'dark', sidebarOpen: false }, root, true);
    });

    expect(records.map((record) => record.attributeName)).toStrictEqual(['data-sidebar-closed']);
  });
});

describe('client facts record', () => {
  it('writes one owner fact, keeps the others, applies them and announces the change', () => {
    writeClientFacts({ theme: 'dark', sidebarOpen: false });
    writeClientFacts({ pointerCursors: true });

    expect(readClientFacts()).toStrictEqual({ theme: 'dark', sidebarOpen: false, pointerCursors: true });
    expect(rootState()).toMatchObject({ class: 'dark', sidebarClosed: '', pointerCursors: 'true' });

    writeClientFacts({ sidebarOpen: undefined });
    expect(readClientFacts()).toStrictEqual({ theme: 'dark', pointerCursors: true });
    expect(root.dataset['sidebarClosed']).toBeUndefined();
  });

  it('follows another tab through the storage event', () => {
    writeClientFacts({ theme: 'light' });
    localStorage.setItem(clientFactsStorageKey, JSON.stringify({ v: 1, theme: 'black' }));

    globalThis.dispatchEvent(new StorageEvent('storage', { key: clientFactsStorageKey }));

    expect(readClientFacts().theme).toBe('black');
    expect([...root.classList]).toStrictEqual(['dark', 'black']);
  });

  it('expires the presentation cookies the server used to read', () => {
    for (const [name, value] of [
      ['tau-shell-op-sidebar', '0'],
      ['tau-chat-model', '"x"'],
      ['tau-layout-flags', 'onboarding.1'],
      ['tau-cookie-consent', '{}'],
    ] as const) {
      Cookies.set(name, value, { path: '/' });
    }

    retireLegacyFactCookies();

    expect(Object.keys(Cookies.getAll())).toStrictEqual(['tau-cookie-consent']);
    Cookies.remove('tau-cookie-consent', { path: '/' });
  });

  it('renders a body fact as unknown on the server and in the hydrating render, whatever is stored', () => {
    writeClientFacts({ sidebarOpen: false });
    const probe = (): React.JSX.Element => createElement('span', null, String(useClientFact('sidebarOpen')));

    expect(renderToString(createElement(probe))).toContain('undefined');
  });

  it('hydrates an <html> fact with the stored value the head script already applied', () => {
    writeClientFacts({ pointerCursors: true });
    const probe = (): React.JSX.Element => createElement('span', null, String(useDocumentFact('pointerCursors')));

    // A document exists under jsdom, so this render stands in for the hydrating one; the server reads none.
    expect(renderToString(createElement(probe))).toContain('true');
  });
});
