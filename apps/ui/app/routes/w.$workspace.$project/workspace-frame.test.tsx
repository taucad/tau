import { act, render, screen } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router';
import { useContext } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WaitClockProvider } from '@taucad/ui/hooks/use-wait-clock';
import {
  chatComposerCollapsedBoxClassName,
  chatComposerCollapsedEditorAreaClassName,
  chatComposerCollapsedEditorTextClassName,
  chatComposerRestBoxClassName,
} from '@taucad/chat-ui/components/chat-input-styles';
import { openWaitContext } from '#hooks/use-wait-start.js';
import type { OpenWait } from '#hooks/use-wait-start.js';
import { handOffStore, resetHandOffStoreForTest } from '#components/hand-off/hand-off-store.js';
import { captureHandOff } from '#components/hand-off/hand-off.js';
import { frameTabAttribute, writePhoneFrameHint, writeWideFrameHint } from '#lib/frame-hint.js';
import type { WideFrameHint } from '#lib/frame-hint.js';
import { WorkspaceFrame, workspaceFrameEndId } from '#routes/w.$workspace.$project/workspace-frame.js';
import { arriveFirstMessage, departFirstMessage } from '#lib/departing-first-message.js';
import { replayContentSelector } from '#lib/replay-content.lib.js';

/*
 * The persisted `workbenchOpen` lives in the project's own layout record and is read only once the session is live.
 * A15b's fix is the frame hint: this device's last layout per project, readable before first paint by the pre-paint
 * script and at the client's first render by the frame. The lanes read only the hint's CSS variables, so jsdom, which
 * applies no Tailwind, asserts on the variables the frame sets and on the lanes' classes that read them.
 */
const workbenchClosed: WideFrameHint = {
  chatOpen: true,
  chatWidth: 440,
  workbenchOpen: false,
  workbenchWidth: 420,
  compactAuxiliary: 'chat',
};

const workbenchOpen: WideFrameHint = { ...workbenchClosed, workbenchOpen: true };

const frameAt = (url: string): React.JSX.Element => (
  <MemoryRouter initialEntries={[url]}>
    <Routes>
      <Route
        path='/w/:workspace/:project'
        element={
          <WorkspaceFrame>
            <p>content</p>
          </WorkspaceFrame>
        }
      />
    </Routes>
  </MemoryRouter>
);

const renderFrame = (url: string): HTMLElement => {
  /* The frame reads the document's URL, as the pre-paint script does. */
  globalThis.history.replaceState(null, '', url);
  render(frameAt(url));
  const frame = document.querySelector<HTMLElement>('[data-slot=workspace-frame]');
  expect(frame).not.toBeNull();
  return frame!;
};

const lane = (frame: HTMLElement, name: string): HTMLElement =>
  frame.querySelector<HTMLElement>(`[data-slot=workspace-lane][data-lane=${name}]`)!;

/**
 * A frame rule written as a Tailwind arbitrary variant: `[selector]:hidden`, `[selector]:invisible`, or
 * `[selector]:[--name:none]` (or `:hidden`), which sets a property a part's `display` or `visibility` reads, optionally
 * only on a phone (`max-md:`).
 */
const frameRule =
  /^(?<phone>max-md:)?\[(?<selector>.+)\]:(?:hidden|invisible|\[(?<property>--[\w-]+):(?:none|hidden)\])$/u;

/**
 * Whether the element or one of its ancestors matches the selector.
 *
 * @param element - Where to start.
 * @param selector - The selector.
 * @returns Whether any of them matches.
 */
const matchesSelfOrAncestor = (element: Element, selector: string): boolean => {
  for (let current: Element | null = element; current !== null; current = current.parentElement) {
    if (current.matches(selector)) {
      return true;
    }
  }
  return false;
};

/**
 * Whether a frame rule takes the element out of view, read from the classes on it and its ancestors with jsdom's own
 * selector engine, so it holds whatever element a rule is written on: the frame testing its child, or the element
 * testing its later siblings. jsdom applies no Tailwind, so each rule's selector is matched against the tree as it is.
 *
 * @param target - The frame part.
 * @param options - Whether the viewport is a phone's, where `max-md:` rules apply.
 * @returns Whether a rule hides it.
 */
const givesWay = (target: HTMLElement, { isPhone = false }: { readonly isPhone?: boolean } = {}): boolean => {
  for (let owner: HTMLElement | undefined = target; owner !== undefined; owner = owner.parentElement ?? undefined) {
    for (const token of owner.classList) {
      const groups = frameRule.exec(token)?.groups;
      /* Only the hand-overs, which test the content (`:has()`); not the tab's or the pending route's own rules. */
      if (
        groups === undefined ||
        !groups['selector']!.includes(':has(') ||
        (groups['phone'] !== undefined && !isPhone)
      ) {
        continue;
      }
      owner.dataset['ruleOwner'] = '';
      const selector = groups['selector']!.replaceAll('_', ' ').replaceAll('&', '[data-rule-owner]');
      const { property } = groups;
      /* `matches` on the target and its ancestors, not a document-wide `querySelectorAll`: jsdom's `:has()` over the
       * whole document took about 2 s a row here and timed out under CI load. */
      const isHidden =
        property === undefined
          ? target.matches(selector)
          : [...target.classList].some((name) => name.includes(`:var(${property},`)) &&
            matchesSelfOrAncestor(target, selector);
      delete owner.dataset['ruleOwner'];
      if (isHidden) {
        return true;
      }
    }
  }
  return false;
};

describe('WorkspaceFrame', () => {
  beforeEach(() => {
    globalThis.localStorage.clear();
    resetHandOffStoreForTest();
  });

  afterEach(() => {
    globalThis.history.replaceState(null, '', '/');
    document.documentElement.removeAttribute('style');
    document.documentElement.removeAttribute(frameTabAttribute);
  });

  // ── Known defects (A0.9), flipped by A15b ──

  /*
   * C3 / U5 states the defect only: the loading frame of a workbench-closed project draws no third lane. The lane's
   * display is the hint's variable, so the frame of a workbench-closed project sets it to `none`.
   */
  it('U5: the loading frame of a workbench-closed project has no third lane border', () => {
    writeWideFrameHint('home/one', workbenchClosed);
    const frame = renderFrame('/w/home/one');

    expect(frame.style.getPropertyValue('--frame-workbench-display')).toBe('none');
    expect(lane(frame, 'workbench').className).toContain('[display:var(--frame-workbench-display,flex)]');
  });

  /*
   * The green twin of U5: a workbench-open project keeps its third lane in the loading frame, so a fix that drops the
   * lane for every project cannot turn U5 green.
   */
  it('U5 guard: the loading frame of a workbench-open project keeps its third lane border', () => {
    writeWideFrameHint('home/one', workbenchOpen);
    const frame = renderFrame('/w/home/one');

    expect(frame.style.getPropertyValue('--frame-workbench-display')).toBe('flex');
    expect(lane(frame, 'workbench')).toHaveClass('border-l');
  });

  it('draws each lane at the remembered width of this project, not another', () => {
    writeWideFrameHint('home/one', workbenchClosed);
    writeWideFrameHint('home/two', { ...workbenchOpen, chatWidth: 360 });
    const frame = renderFrame('/w/home/two');

    expect(frame.style.getPropertyValue('--frame-chat-width')).toBe('360px');
    expect(lane(frame, 'chat').className).toContain('w-(--frame-chat-width,320px)');
  });

  it('falls back to the default layout for a project with no hint', () => {
    const frame = renderFrame('/w/home/unknown');

    expect(frame.style.getPropertyValue('--frame-workbench-display')).toBe('flex');
    expect(frame.style.getPropertyValue('--frame-chat-width')).toBe('320px');
    expect(lane(frame, 'workbench').className).toContain('[display:var(--frame-workbench-display,flex)]');
    expect(lane(frame, 'chat').className).toContain('[display:var(--frame-chat-display,flex)]');
  });

  /* Review round 1: the pre-paint script's variables stay on <html> for the document's life, so a client navigation to
   * a project with no hint must set the defaults on the frame rather than inherit the first project's layout. */
  it('does not inherit the variables the pre-paint script left for another project', () => {
    document.documentElement.style.setProperty('--frame-workbench-display', 'none');
    try {
      const frame = renderFrame('/w/home/unknown');

      expect(frame.style.getPropertyValue('--frame-workbench-display')).toBe('flex');
    } finally {
      document.documentElement.style.removeProperty('--frame-workbench-display');
    }
  });

  it("draws no lanes under a failure that stands in the workspace's place, and keeps them under a live workspace alert", () => {
    const frame = renderFrame('/w/home/one');
    const lanes = frame.querySelector<HTMLElement>('[data-slot=workspace-frame-lanes]')!;
    const alert = document.createElement('div');
    alert.setAttribute('role', 'alert');
    frame.append(alert);

    expect(givesWay(lanes)).toBe(true);
    const workspace = document.createElement('section');
    workspace.dataset['projectWorkspace'] = '';
    workspace.append(alert);
    frame.append(workspace);
    expect(givesWay(lanes)).toBe(false);
  });

  /* Review round 2: the lanes follow the live layout's compact rule (under 1120 px), and the query container is the
   * lanes layer, so the content over the frame gains no container for its own queries. */
  it('switches to the compact lanes below 1120 px and gives the content no query container', () => {
    const frame = renderFrame('/w/home/one');

    expect(lane(frame, 'workbench').className).toContain('@max-[1120px]:');
    expect(lane(frame, 'chat').className).toContain('@max-[1120px]:');
    expect(frame).not.toHaveClass('@container');
    expect(frame.querySelector('[data-slot=workspace-frame-lanes]')).toHaveClass('@container');
  });

  it('renders no variables on the server, where the pre-paint script owns them', () => {
    writeWideFrameHint('home/one', workbenchClosed);
    const html = renderToString(frameAt('/w/home/one'));

    expect(html).toContain('data-slot="workspace-frame"');
    expect(html).not.toMatch(/style="[^"]*--frame-/u);
  });

  /* 20-run sample 4 of F15: a first frame painted before the parser reached the lanes drew none. */
  it('holds first paint on the server until the parser has reached the end of the lanes', () => {
    const html = renderToString(frameAt('/w/home/one'));

    expect(html).toContain(`<link rel="expect" href="#${workspaceFrameEndId}" blocking="render"/>`);
    const marker = html.indexOf(`id="${workspaceFrameEndId}"`);
    expect(marker).toBeGreaterThan(html.lastIndexOf('data-slot="workspace-lane"'));
    expect(marker).toBeLessThan(html.indexOf('<p>content</p>'));
  });

  /* Merge with main: the render-blocking marker moved the content's slot, so a non-project visit remounted it. */
  it('keeps the content node whether or not the frame is drawn', () => {
    globalThis.history.replaceState(null, '', '/w/home/one');
    const content = (isDrawn: boolean): React.JSX.Element => (
      <WorkspaceFrame isDrawn={isDrawn}>
        <input aria-label='Page input' />
      </WorkspaceFrame>
    );
    const view = render(content(true));
    const input = document.querySelector('input[aria-label="Page input"]');
    view.rerender(content(false));

    expect(document.querySelector('[data-slot=workspace-frame]')).toBeNull();
    expect(document.querySelector('input[aria-label="Page input"]')).toBe(input);
    view.rerender(content(true));
    expect(document.querySelector('input[aria-label="Page input"]')).toBe(input);
  });

  /*
   * Editor startup (Progressive Loading Policy rules 15 to 17 and 22): staging drew the chat lane alone for seconds,
   * with the viewer and the workbench blank. Each lane keeps its frame and draws its content's shape from the 300 ms
   * mark, on the open's clock; the viewer's status slot carries the open's one status, the pill, from 1,000 ms. Nothing
   * in the frame is live or exposed, and nothing has an entrance animation beyond the ladder's.
   */
  it('draws each lane as its frame with its content’s shape from 300 ms, and the open’s one pill in the viewer', () => {
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    const frame = renderFrame('/w/home/one');
    const lanes = frame.querySelector<HTMLElement>('[data-slot=workspace-frame-lanes]')!;

    expect(lanes).toHaveAttribute('aria-hidden', 'true');
    expect(frame).toHaveTextContent('content');
    expect(frame.querySelectorAll('[data-slot=workspace-lane]')).toHaveLength(3);
    for (const [name, shape] of [
      ['chat', 'Chat'],
      ['viewer', 'Viewer tabs'],
      ['workbench', 'Workbench tabs'],
      ['workbench', 'Workbench'],
    ] as const) {
      const region = lane(frame, name).querySelector<HTMLElement>(`[data-slot=project-wait][aria-label="${shape}"]`);
      expect(region, shape).not.toBeNull();
      expect(region, shape).toHaveAttribute('aria-busy', 'true');
      const bars = region!.querySelector<HTMLElement>('[data-slot=project-wait-skeleton]')!;
      expect(bars, shape).toHaveClass('wait-skeleton');
      /* The open began at this render (the clock reads 0 in jsdom's first client render): bars at 300 ms. */
      expect(bars.style.getPropertyValue('--wait-skeleton-delay'), shape).toMatch(/^-?\d+(?:\.\d+)?ms$/u);
      expect(region!.textContent, shape).toBe('');
    }
    const pill = lane(frame, 'viewer').querySelector<HTMLElement>('[data-slot=wait-indicator]')!;
    expect(pill).toHaveAttribute('data-state', 'waiting');
    expect(pill).toHaveTextContent('Opening project…');
    /* One status with words in the whole frame (rule 17): the pill. */
    expect(lanes.querySelectorAll('[data-slot=wait-indicator]')).toHaveLength(1);
    /* Not live: the route speaks for the open (rule 22). The composer box's own queue status is the hand-off's. */
    const phone = frame.querySelector<HTMLElement>('[data-slot=workspace-frame-phone]')!;
    for (const part of [lanes, phone]) {
      expect(part.querySelectorAll('[role=status], [role=alert], [aria-live]')).toHaveLength(0);
    }
    expect(frame.innerHTML).not.toMatch(/fade-in|slide-in|animate-in/u);
    expect(setTimeoutSpy).not.toHaveBeenCalled();
    setTimeoutSpy.mockRestore();
  });

  it('times the frame’s bars and pill from navigation start on the server, before any script runs', () => {
    globalThis.history.replaceState(null, '', '/w/home/one');
    const container = document.createElement('div');
    container.innerHTML = renderToString(frameAt('/w/home/one'));
    const bars = container.querySelector<HTMLElement>('[data-slot=project-wait-skeleton]')!;
    const pill = container.querySelector<HTMLElement>('[data-slot=wait-indicator-body]')!;

    expect(bars.style.getPropertyValue('--wait-skeleton-delay')).toBe('calc(300ms + var(--wait-offset, 0ms))');
    expect(pill.style.getPropertyValue('--wait-reveal-delay')).toBe('calc(1000ms + var(--wait-offset, 0ms))');
  });

  it('gives the regions under it the open’s start, and restarts it for another project', () => {
    const seen: Array<OpenWait | undefined> = [];
    function Probe(): undefined {
      seen.push(useContext(openWaitContext));
      return undefined;
    }
    let now = 2000;
    const clock = { now: (): number => now };
    globalThis.history.replaceState(null, '', '/w/home/one');
    const tree = (pathname: string): React.JSX.Element => (
      <WaitClockProvider clock={clock}>
        <WorkspaceFrame pathname={pathname}>
          <Probe />
        </WorkspaceFrame>
      </WaitClockProvider>
    );
    const view = render(tree('/w/home/one'));
    expect(seen.at(-1)).toEqual({ startedAt: 2000, isRevealed: false });
    now = 2600;
    view.rerender(tree('/w/home/one'));
    expect(seen.at(-1)?.startedAt).toBe(2000);
    now = 9000;
    globalThis.history.replaceState(null, '', '/w/home/two');
    view.rerender(tree('/w/home/two'));
    expect(seen.at(-1)?.startedAt).toBe(9000);
  });

  // ── PL6: the project composer's native input, in the frame's chat lane ──

  /* The chat lane's composer box takes text from first paint; the live composer adopts it at the reveal. Only that box
   * is exposed and takes pointer events: the lanes stay decorative. */
  it("serves the composer's native input in the chat lane's composer box, the one exposed part of the frame", () => {
    const frame = renderFrame('/w/home/one');

    const input = screen.getByRole('textbox', { name: 'Chat message' });
    expect(screen.getAllByRole('textbox')).toHaveLength(1);
    expect(input.closest('[aria-hidden=true]')).toBeNull();
    expect(frame.querySelector('[data-slot=workspace-frame-lanes]')).toHaveAttribute('aria-hidden', 'true');
    expect(frame.querySelector('[data-slot=workspace-frame-lanes] textarea')).toBeNull();
    /* Above the content, at the chat lane's place and width, and only its box takes pointer events. */
    const layer = frame.querySelector<HTMLElement>('[data-slot=workspace-frame-composer]');
    expect(layer).toHaveClass('pointer-events-none', 'z-10');
    expect(layer?.firstElementChild?.className).toContain('w-(--frame-chat-width,320px)');
    expect(layer?.firstElementChild?.className).toContain('[display:var(--frame-chat-display,flex)]');
    expect(input.closest('.pointer-events-auto')).not.toBeNull();
  });

  it('serves the input on the server, before the render-blocking marker, so it takes text at first paint', () => {
    const html = renderToString(frameAt('/w/home/one'));

    const input = html.indexOf('aria-label="Chat message"');
    expect(input).toBeGreaterThan(-1);
    expect(input).toBeLessThan(html.indexOf(`id="${workspaceFrameEndId}"`));
  });

  /* Review (r4586677545): the lanes can be laid out while the chat lane shows a gate's status instead of the composer
   * (chats loading, sync off, a failed load). The input must stay to be seen and edited until a composer adopts it, so
   * the box leaves on the composer's adoption, not on the lanes' layout. */
  it('keeps the composer box once the lanes are ready, and drops it when the composer adopts', () => {
    const frame = renderFrame('/w/home/one');

    expect(frame.className).not.toContain('[data-workspace-lanes=ready])>[data-slot=workspace-frame-composer]');
    screen.getByRole('textbox', { name: 'Chat message' }).focus();
    act(() => {
      handOffStore.adopt({ surface: 'project-composer', scope: 'home/one' });
    });

    expect(screen.queryByRole('textbox')).toBeNull();
    expect(frame.querySelector('[data-slot=workspace-frame-composer] .rounded-2xl')).toBeNull();
  });

  /* Where no composer can take the text, the box hides and the text stays in the store for a later adoption: a
   * failure in the workspace's place, or the chat lane closed in the live layout. */
  it('hides the composer box, keeping its text, under a failure or while the live chat lane is closed', () => {
    const frame = renderFrame('/w/home/one');
    const layer = frame.querySelector<HTMLElement>('[data-slot=workspace-frame-composer]')!;
    const content = document.createElement('section');
    frame.append(content);

    content.innerHTML = '<div role="alert"></div>';
    expect(givesWay(layer)).toBe(true);
    /* The phone workspace's own regions (its docks' assertive live region) are not a failure in its place: the box stays
     * (seen in the production build: the box hid and the typed input lost focus as the phone dock mounted). */
    content.innerHTML = '<div data-mobile-workspace="pending"><div role="alert"></div></div>';
    expect(givesWay(layer)).toBe(false);
    content.innerHTML = '<div data-chat-lane="hidden"></div>';
    expect(givesWay(layer)).toBe(true);
    expect(handOffStore.holds({ surface: 'project-composer', scope: 'home/one' })).toBe(true);
  });

  it('serves no input when this project remembers its chat lane closed', () => {
    writeWideFrameHint('home/one', { ...workbenchOpen, chatOpen: false });
    renderFrame('/w/home/one');

    expect(screen.queryByRole('textbox')).toBeNull();
    expect(document.querySelector('[data-slot=workspace-frame] textarea')).toBeNull();
  });

  /* A15b2 (F11): drawn for a project the route has not committed, the frame's layers show and the page being left is
   * hidden in place, so nothing of it shows over the lanes or the phone frame. */
  it('hides every child but the lanes and the phone frame while the route is pending', () => {
    globalThis.history.replaceState(null, '', '/w/home/one');
    const view = render(
      <WorkspaceFrame isPending>
        <p>home</p>
      </WorkspaceFrame>,
    );
    const frame = view.container.querySelector<HTMLElement>('[data-slot=workspace-frame]')!;

    expect(frame).toHaveAttribute('data-workspace-pending');
    expect(frame.className).toContain(
      '[&[data-workspace-pending]>:not([data-slot=workspace-frame-lanes]):not([data-slot=workspace-frame-phone]):not([data-slot=workspace-frame-composer])]:invisible',
    );
    expect(frame.querySelector(':scope > [data-slot=workspace-frame-lanes]')).not.toBeNull();
    expect(frame.querySelector(':scope > [data-slot=workspace-frame-phone]')).not.toBeNull();
    view.rerender(
      <WorkspaceFrame>
        <p>home</p>
      </WorkspaceFrame>,
    );
    expect(frame).not.toHaveAttribute('data-workspace-pending');
  });

  /* A15b2 review: drawn ahead of the route, the frame renders before the router pushes the URL, so it reads the
   * destination's hint from the shell's pathname, not the document's URL (still the page being left). */
  it("draws the destination's remembered layout while the URL is still the page being left's", () => {
    writeWideFrameHint('home/two', workbenchClosed);
    globalThis.history.replaceState(null, '', '/');
    const view = render(
      <WorkspaceFrame isPending pathname='/w/home/two'>
        <p>home</p>
      </WorkspaceFrame>,
    );
    const frame = view.container.querySelector<HTMLElement>('[data-slot=workspace-frame]')!;

    expect(frame.style.getPropertyValue('--frame-workbench-display')).toBe('none');
  });

  /* PL6 on A15b2: drawn ahead of the route, the composer box serves the destination's input, not the route's (still
   * the page being left's), so the destination's composer is the one that adopts it. */
  it("serves the destination's composer input while the route is still the page being left's", () => {
    globalThis.history.replaceState(null, '', '/w/home/one');
    render(
      <MemoryRouter initialEntries={['/w/home/one']}>
        <Routes>
          <Route
            path='/w/:workspace/:project'
            element={
              <WorkspaceFrame isPending pathname='/w/home/two'>
                <p>home</p>
              </WorkspaceFrame>
            }
          />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByRole('textbox', { name: 'Chat message' })).toBeInTheDocument();
    expect(handOffStore.holds({ surface: 'project-composer', scope: 'home/two' })).toBe(true);
    expect(handOffStore.holds({ surface: 'project-composer', scope: 'home/one' })).toBe(false);
    /* The pending rule hides the page being left, never the destination's composer box. */
    const frame = document.querySelector<HTMLElement>('[data-slot=workspace-frame]')!;
    expect(frame).toHaveAttribute('data-workspace-pending');
    expect(frame.className).toContain(':not([data-slot=workspace-frame-composer])]:invisible');
  });

  /* WP-12 with WP-07 step 5: a new project's first message, on its way from Home, takes the chat lane's feed from the
   * frame drawn ahead of the route, so Enter never blanks the person's words. */
  it("draws the destination's first message in the chat lane's feed while the route is still Home", () => {
    departFirstMessage('home/two', 'A wall bracket\nfor a pipe');
    globalThis.history.replaceState(null, '', '/w/home/one');
    render(
      <MemoryRouter initialEntries={['/w/home/one']}>
        <Routes>
          <Route
            path='/w/:workspace/:project'
            element={
              <WorkspaceFrame isPending pathname='/w/home/two'>
                <p>home</p>
              </WorkspaceFrame>
            }
          />
        </Routes>
      </MemoryRouter>,
    );

    const chatLane = document.querySelector<HTMLElement>('[data-slot=workspace-lane][data-lane=chat]')!;
    const departing = chatLane.querySelector('[data-slot=departing-first-message]');
    expect(departing).not.toBeNull();
    // Session replay blocks the stand-in as it blocks the transcript.
    expect(departing!.matches(replayContentSelector)).toBe(true);
    expect([...departing!.querySelectorAll('p')].map((row) => row.textContent)).toEqual([
      'A wall bracket',
      'for a pipe',
    ]);
    act(() => {
      arriveFirstMessage('home/two');
    });
    expect(chatLane.querySelector('[data-slot=departing-first-message]')).toBeNull();
  });

  it("draws the destination's first message in the phone frame's chat sheet too", () => {
    departFirstMessage('home/two', 'A wall bracket');
    globalThis.history.replaceState(null, '', '/w/home/one');
    render(
      <MemoryRouter initialEntries={['/w/home/one']}>
        <Routes>
          <Route
            path='/w/:workspace/:project'
            element={
              <WorkspaceFrame isPending pathname='/w/home/two'>
                <p>home</p>
              </WorkspaceFrame>
            }
          />
        </Routes>
      </MemoryRouter>,
    );

    const sheet = document.querySelector<HTMLElement>('[data-slot=workspace-frame-phone] [data-frame-part=sheet]')!;
    expect(sheet.querySelector('[data-slot=departing-first-message]')?.textContent).toBe('A wall bracket');
    act(() => {
      arriveFirstMessage('home/two');
    });
    expect(sheet.querySelector('[data-slot=departing-first-message]')).toBeNull();
  });

  it("does not draw another project's first message", () => {
    departFirstMessage('home/two', 'A wall bracket');
    renderFrame('/w/home/one');

    expect(document.querySelector('[data-slot=departing-first-message]')).toBeNull();
    arriveFirstMessage('home/two');
  });

  // ── A15c: the phone frame (blueprint P-h; C6) ──

  /*
   * C6: before any client render (the server's HTML, which a phone paints first), the frame already holds the phone
   * workspace's four parts, each a bare box: the top bar, the viewer's box, the sheet and the tab bar. Nothing in them is
   * a skeleton or animates in. The sheet's display and detent are the hint's variables, closed by default.
   */
  it('C6: the first render draws the phone top bar, viewer box, sheet and tab bar, with the viewer’s pill and the remembered surface’s shape', () => {
    globalThis.history.replaceState(null, '', '/w/home/one');
    const container = document.createElement('div');
    container.innerHTML = renderToString(frameAt('/w/home/one'));
    const phone = container.querySelector<HTMLElement>('[data-slot=workspace-frame-phone]');

    expect(phone).not.toBeNull();
    expect(phone).toHaveAttribute('aria-hidden', 'true');
    expect(phone!.hasAttribute('inert')).toBe(true);
    const parts = [...phone!.querySelectorAll<HTMLElement>('[data-frame-part]')].map(
      (part) => part.dataset['framePart'],
    );
    expect(parts).toEqual(['top-bar', 'viewer', 'sheet', 'tab-bar']);
    /* The viewer's box carries the open's one status; the sheet the shape of each surface it can open on, one shown
     * by the tab the pre-paint script selected. Nothing enters but on the ladder. */
    const viewer = phone!.querySelector<HTMLElement>('[data-frame-part=viewer]')!;
    expect(viewer.querySelector('[data-slot=wait-indicator]')).toHaveTextContent('Opening project…');
    expect(phone!.querySelectorAll('[data-slot=wait-indicator]')).toHaveLength(1);
    const shapes = [...phone!.querySelectorAll<HTMLElement>('[data-frame-part=sheet] [data-slot=project-wait]')];
    expect(shapes.map((shape) => shape.getAttribute('aria-label'))).toEqual(['Chat', 'Parameters', 'Workbench']);
    expect(shapes.slice(1).map((shape) => shape.className.includes('hidden'))).toEqual([true, true]);
    /* The chat's shape stands in the live chat surface's box, with its header's and resting composer's boxes, so its
     * bars do not move at the hand-over (staging re-check 3: 64 px, and 7 bars down to 4). */
    const chat = phone!.querySelector<HTMLElement>('[data-frame-chat=surface]')!;
    expect(chat.className).toContain('hidden');
    expect(chat.className).toContain('[[data-frame-tab=chat]_&]:flex');
    expect(chat.className).toContain(
      'h-[calc(var(--frame-sheet-height,0px)_-_var(--spacing)*2_-_var(--nav-offset)_-_1px)]',
    );
    expect(chat.contains(shapes[0]!)).toBe(true);
    expect(chat.querySelector('[data-frame-chat=header]')?.className).toContain('h-15');
    expect(chat.querySelector('[data-frame-chat=composer]')?.className).toContain('h-11');
    /* Staging re-check 7: a draft grows the composer box upwards, and the live transcript re-lays above it (4 bars to 3,
     * or 1 with two lines); the frame's kept 4, the last behind the box. Its transcript ends at the box's top. */
    expect(chat.querySelector('[data-frame-chat=header]')?.className).toContain('[anchor-name:--frame-chat-header]');
    expect(shapes[0]!.className).toContain(
      'supports-[anchor-name:--a]:bottom-[anchor(--frame-composer_top,calc(var(--nav-offset)_+_3.375rem))]',
    );
    expect(shapes[0]!.className).toContain('supports-[anchor-name:--a]:top-[anchor(--frame-chat-header_bottom)]');
    expect(phone!.innerHTML).not.toMatch(/fade-in|slide-in|animate-in/u);
    const sheet = phone!.querySelector<HTMLElement>('[data-frame-part=sheet]')!;
    expect(sheet.className).toContain('var(--frame-sheet-display,none)');
    expect(sheet.className).toContain('top-[calc(100dvh_-_var(--frame-sheet-height,0px))]');
    /* The tab bar names every destination, so a phone's first paint is contentful. */
    expect(phone!.querySelector('[data-frame-part=tab-bar]')).toHaveTextContent('ChatParametersModelAll');
    /* The server sets no variable: the pre-paint script's on `<html>` stand until the client renders. */
    expect(container.querySelector<HTMLElement>('[data-slot=workspace-frame]')!.getAttribute('style')).toBeNull();
  });

  it("C6: on the client the frame draws this project's remembered sheet and selects its tab", () => {
    writePhoneFrameHint('home/one', 'parameters');
    const frame = renderFrame('/w/home/one');

    expect(frame.style.getPropertyValue('--frame-sheet-display')).toBe('flex');
    expect(frame.style.getPropertyValue('--frame-sheet-height')).toBe('calc(0.5 * 100dvh - env(safe-area-inset-top))');
    expect(document.documentElement.getAttribute(frameTabAttribute)).toBe('parameters');
  });

  it("does not carry the document's first project's sheet or tab to a project with no phone hint", () => {
    /* The pre-paint script's values for the project the document loaded first. */
    document.documentElement.setAttribute(frameTabAttribute, 'chat');
    document.documentElement.style.setProperty('--frame-sheet-display', 'flex');
    const frame = renderFrame('/w/home/two');

    expect(frame.style.getPropertyValue('--frame-sheet-display')).toBe('none');
    expect(frame.style.getPropertyValue('--frame-sheet-height')).toBe('0px');
    expect(document.documentElement.getAttribute(frameTabAttribute)).toBe('model');
  });

  /* Staging QA 2026-11-27: the phone frame had no composer box, so a phone could not type until the live workspace
   * showed, 4 to 5 s after Create. The one native input is served on a phone too, at the chat sheet's foot above the
   * tab bar where the live composer rests (Progressive Loading Policy rule 20), and the live composer adopts it. */
  it("serves the composer's one native input at the phone chat sheet's foot, where the tab bar rests", () => {
    writePhoneFrameHint('home/one', 'chat');
    const frame = renderFrame('/w/home/one');

    expect(screen.getAllByRole('textbox', { name: 'Chat message' })).toHaveLength(1);
    const layer = frame.querySelector<HTMLElement>('[data-slot=workspace-frame-composer]')!;
    /* On a phone the layer shows only while the frame draws the chat sheet, and carries the hidden tab bar's contract. */
    expect(layer.className).not.toMatch(/(?:^|\s)max-md:hidden(?:\s|$)/u);
    expect(layer.className).toContain('max-md:[:root:not([data-frame-tab=chat])_&]:hidden');
    expect(layer.className).toContain('[--nav-offset:');
    /* Above the live sheet (z-40) until the live composer adopts the input, so the input never goes out of sight. */
    expect(layer.className).toContain('max-md:z-45');
    /* At rest it is the live phone composer's one row, so nothing moves at the hand-over. */
    const box = screen.getByRole('textbox', { name: 'Chat message' }).closest('.rounded-2xl')!;
    expect(box).toHaveAttribute('data-composer-rest');
    expect(box.className).toContain('composer-collapsed:min-h-0');
    expect(box.className).toContain(chatComposerCollapsedBoxClassName);
    /* At rest the box sets the values its parts read (app styling performance, S1). */
    expect(box.className).toContain(chatComposerRestBoxClassName);
    /* The phone frame's transcript ends at this box's top, so a draft that grows it moves the bars, as live. */
    expect(box.className).toContain('[anchor-name:--frame-composer]');
    /* Its row is drawn from the live composer's shared classes, so the placeholder lands where the live one does. */
    expect(box.querySelector('[data-hand-off]')?.className).toContain(chatComposerCollapsedEditorAreaClassName);
    expect(box.querySelector('textarea')?.className).toContain(chatComposerCollapsedEditorTextClassName);
    /* Its column is the sheet's foot: the composer rests `--nav-gap` above the screen bottom, where the bar would. */
    const column = layer.firstElementChild!;
    expect(column.className).toContain('max-md:fixed');
    expect(column.className).toContain('max-md:bottom-(--nav-gap)');
    /* Once the live phone workspace shows another surface, the box hides and its text waits in the store. */
    const workspace = document.createElement('section');
    workspace.dataset['mobileWorkspace'] = 'ready';
    workspace.dataset['mobileTab'] = 'parameters';
    frame.append(workspace);
    expect(givesWay(layer, { isPhone: true })).toBe(true);
    workspace.dataset['mobileTab'] = 'chat';
    expect(givesWay(layer, { isPhone: true })).toBe(false);
  });

  /* Operator decision 2026-12-02: on a phone return is a line break, so the placeholder's Send is how an early message
   * is sent; a tap on it queues the message for the live composer, as Enter does on a desktop. */
  it("queues the typed message on a tap on the phone placeholder's Send, the bar's one live control", () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)', media: query }));
    try {
      writePhoneFrameHint('home/one', 'chat');
      renderFrame('/w/home/one');
      const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Chat message' });
      const send = screen.getByRole('button', { name: 'Send' });
      expect(send.closest('[inert]')).toBeNull();
      expect(screen.getByRole('button', { name: 'Add context', hidden: true }).closest('[inert]')).not.toBeNull();

      input.value = 'Make a bracket.';
      input.dispatchEvent(new InputEvent('input', { bubbles: true }));
      act(() => {
        send.click();
      });

      expect(input.closest('[data-queued-send]')).not.toBeNull();
      expect(captureHandOff(input)).toMatchObject({
        text: 'Make a bracket.',
        submitQueued: true,
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('serves the phone input for a phone chat sheet even where the wide layout remembers the chat lane closed', () => {
    writeWideFrameHint('home/one', { ...workbenchOpen, chatOpen: false });
    writePhoneFrameHint('home/one', 'chat');
    renderFrame('/w/home/one');

    expect(screen.getAllByRole('textbox', { name: 'Chat message' })).toHaveLength(1);
  });

  it('gives each phone part way to the live one in its own box, and the whole phone frame to a failure or notice', () => {
    const frame = renderFrame('/w/home/one');
    const phone = frame.querySelector<HTMLElement>('[data-slot=workspace-frame-phone]')!;
    const part = (name: string): string => phone.querySelector<HTMLElement>(`[data-frame-part=${name}]`)!.className;

    /* Every part waits for the workspace's restored layout, and the viewer's box also waits for the live stage: each
     * reads the phone frame's hand-over property in its `display`, and the top bar in its `visibility`, so it keeps its
     * box. The computed styles are held in `workspace-frame.browser.test.tsx`. */
    expect(part('top-bar')).toContain('[visibility:var(--frame-phone-live-visibility,');
    expect(part('viewer')).toContain('[display:var(--frame-phone-stage-display,');
    expect(part('sheet')).toContain('[display:var(--frame-phone-live-display,');
    expect(part('tab-bar')).toContain(':[display:var(--frame-phone-live-display,');
    const notice = document.createElement('div');
    notice.dataset['slot'] = 'project-route-notice';
    frame.append(notice);
    expect(givesWay(phone)).toBe(true);
    expect(phone.className).toContain('md:hidden');
  });
});

/*
 * S1 characterization (app styling performance): which frame part gives way to which state of the content under it.
 * The rules are read from the parts' own classes and matched by a selector engine, so the hand-overs stay the same
 * whichever element a rule is written on.
 */
describe('WorkspaceFrame hand-overs', () => {
  beforeEach(() => {
    globalThis.localStorage.clear();
    resetHandOffStoreForTest();
  });

  afterEach(() => {
    globalThis.history.replaceState(null, '', '/');
    document.documentElement.removeAttribute('style');
    document.documentElement.removeAttribute(frameTabAttribute);
  });

  type Parts = Readonly<Record<'lanes' | 'composer' | 'phone' | 'top-bar' | 'viewer' | 'sheet' | 'tab-bar', boolean>>;

  const drawFrame = (content: React.ReactNode, { isPending = false } = {}): Record<keyof Parts, HTMLElement> => {
    writePhoneFrameHint('home/one', 'chat');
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
    const frame = document.querySelector('[data-slot=workspace-frame]')!;
    const slot = (name: string): HTMLElement =>
      frame.querySelector<HTMLElement>(`[data-slot=workspace-frame-${name}]`)!;
    const part = (name: string): HTMLElement => frame.querySelector<HTMLElement>(`[data-frame-part=${name}]`)!;
    return {
      lanes: slot('lanes'),
      composer: slot('composer'),
      phone: slot('phone'),
      'top-bar': part('top-bar'),
      viewer: part('viewer'),
      sheet: part('sheet'),
      'tab-bar': part('tab-bar'),
    };
  };

  const shown = (parts: Record<keyof Parts, HTMLElement>, isPhone: boolean): Parts =>
    Object.fromEntries(
      Object.entries(parts).map(([name, element]) => [name, !givesWay(element, { isPhone })]),
    ) as unknown as Parts;

  const all = (value: boolean): Parts => ({
    lanes: value,
    composer: value,
    phone: value,
    'top-bar': value,
    viewer: value,
    sheet: value,
    'tab-bar': value,
  });

  it.each<[string, React.ReactNode, { isPending?: boolean }, { wide: Partial<Parts>; phone: Partial<Parts> }]>([
    ['nothing ready yet', <p key='p'>content</p>, {}, { wide: {}, phone: {} }],
    [
      'the split view sized its panes',
      <main key='m'>
        <section data-workspace-lanes='ready' />
      </main>,
      {},
      { wide: { lanes: false }, phone: { lanes: false } },
    ],
    [
      "the split view sized its panes, as the frame's own child",
      <section key='s' data-workspace-lanes='ready' />,
      {},
      { wide: { lanes: false }, phone: { lanes: false } },
    ],
    [
      'the live layout closed the chat lane',
      <main key='m'>
        <section data-chat-lane='hidden' />
      </main>,
      {},
      { wide: { composer: false }, phone: { composer: false } },
    ],
    [
      "a failure in the workspace's place",
      <main key='m'>
        <div role='alert' />
      </main>,
      {},
      {
        wide: { lanes: false, composer: false, phone: false },
        phone: { lanes: false, composer: false, phone: false },
      },
    ],
    [
      "a failure as the frame's own child",
      <div key='a' role='alert' />,
      {},
      {
        wide: { lanes: false, composer: false, phone: false },
        phone: { lanes: false, composer: false, phone: false },
      },
    ],
    [
      'an alert inside the live desktop workspace',
      <section key='s' data-project-workspace=''>
        <div role='alert' />
      </section>,
      {},
      /* The phone frame's own rule spares only the phone workspace's alerts; it is not drawn at desktop width. */
      { wide: { phone: false }, phone: { phone: false } },
    ],
    [
      'an alert inside the live phone workspace',
      <section key='s' data-mobile-workspace='pending'>
        <div role='alert' />
      </section>,
      {},
      { wide: { lanes: false }, phone: { lanes: false } },
    ],
    [
      'a failure while the route is pending',
      <div key='a' role='alert' />,
      { isPending: true },
      { wide: {}, phone: {} },
    ],
    [
      "a notice in the workspace's place",
      <div key='n' data-slot='project-route-notice' />,
      {},
      { wide: { phone: false }, phone: { phone: false } },
    ],
    [
      'a notice while the route is pending',
      <div key='n' data-slot='project-route-notice' />,
      { isPending: true },
      { wide: {}, phone: {} },
    ],
    [
      'the phone workspace restored its layout on the chat sheet',
      <section key='s' data-mobile-workspace='ready' data-mobile-tab='chat' />,
      {},
      {
        wide: { 'top-bar': false, sheet: false, 'tab-bar': false },
        phone: { 'top-bar': false, sheet: false, 'tab-bar': false },
      },
    ],
    [
      'the phone workspace restored its layout on another surface',
      <div key='d'>
        <section data-mobile-workspace='ready' data-mobile-tab='parameters' />
      </div>,
      {},
      {
        wide: { 'top-bar': false, sheet: false, 'tab-bar': false },
        phone: { composer: false, 'top-bar': false, sheet: false, 'tab-bar': false },
      },
    ],
    [
      'the phone workspace drew its viewer stage',
      <section key='s' data-mobile-workspace='ready' data-mobile-tab='chat'>
        <div>
          <div data-slot='viewer-stage' />
        </div>
      </section>,
      {},
      {
        wide: { 'top-bar': false, viewer: false, sheet: false, 'tab-bar': false },
        phone: { 'top-bar': false, viewer: false, sheet: false, 'tab-bar': false },
      },
    ],
    [
      'a viewer stage before the phone workspace is ready',
      <section key='s' data-mobile-workspace='pending'>
        <div data-slot='viewer-stage' />
      </section>,
      {},
      { wide: {}, phone: {} },
    ],
  ])('with %s, the frame parts give way as before', (...[, content, options, expected]) => {
    const parts = drawFrame(content, options);

    expect(shown(parts, false)).toEqual({ ...all(true), ...expected.wide });
    expect(shown(parts, true)).toEqual({ ...all(true), ...expected.phone });
  });
});
