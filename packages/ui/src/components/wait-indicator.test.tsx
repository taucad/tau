import { act, fireEvent, render, screen } from '@testing-library/react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { WaitIndicator } from '#components/wait-indicator.js';
import { WaitClockProvider, useWaitClockSource } from '#hooks/use-wait-clock.js';
import type { WaitIndicatorProps } from '#components/wait-indicator.js';

/** A clock that only moves when the test moves it. */
function createTestClock(start = 0): { now: () => number; set: (time: number) => void } {
  let time = start;
  return {
    now: () => time,
    set(next) {
      time = next;
    },
  };
}

function renderWithClock(clock: { now: () => number }, props: WaitIndicatorProps) {
  const view = render(
    <WaitClockProvider clock={clock}>
      <WaitIndicator {...props} />
    </WaitClockProvider>,
  );
  return {
    ...view,
    rerenderWith(next: Partial<WaitIndicatorProps>) {
      view.rerender(
        <WaitClockProvider clock={clock}>
          <WaitIndicator {...props} {...next} />
        </WaitClockProvider>,
      );
    },
  };
}

const slot = (): HTMLElement => document.querySelector<HTMLElement>('[data-slot=wait-indicator]')!;
const body = (): HTMLElement | undefined =>
  document.querySelector<HTMLElement>('[data-slot=wait-indicator-body]') ?? undefined;

/** The column of percentages the indicator slides behind its one-line window. */
const percent = (): HTMLElement | undefined =>
  document.querySelector<HTMLElement>('[data-slot=wait-indicator-percent] > span') ?? undefined;

describe('WaitIndicator', () => {
  it('should keep an empty status slot in the DOM while nothing is waiting', () => {
    renderWithClock(createTestClock(), { active: false, label: 'Loading chat' });

    expect(screen.getByRole('status')).toBe(slot());
    expect(slot()).toBeEmptyDOMElement();
    expect(slot().dataset['state']).toBe('idle');
  });

  it('should reveal its words 300 ms after the wait started, by an animation delay and no timer', () => {
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    const clock = createTestClock(0);
    renderWithClock(clock, { active: true, label: 'Loading chat' });

    expect(slot().dataset['state']).toBe('waiting');
    expect(body()).toHaveClass('wait-reveal');
    expect(body()!.style.getPropertyValue('--wait-reveal-delay')).toBe('300ms');
    expect(setTimeoutSpy).not.toHaveBeenCalled();
    setTimeoutSpy.mockRestore();
  });

  it('should measure a region that mounts 299 ms into the wait from the wait, so it shows 1 ms later', () => {
    renderWithClock(createTestClock(299), { active: true, label: 'Loading chat', startedAt: 0 });

    expect(body()!.style.getPropertyValue('--wait-reveal-delay')).toBe('1ms');
  });

  it('should show at once for a region that mounts after the delay', () => {
    renderWithClock(createTestClock(5000), { active: true, label: 'Loading chat', startedAt: 4500 });

    expect(body()!.style.getPropertyValue('--wait-reveal-delay')).toBe('-200ms');
  });

  it('should empty the slot when content arrives at 200 ms, before the indicator ever showed', () => {
    const clock = createTestClock(0);
    const view = renderWithClock(clock, { active: true, label: 'Loading chat' });
    clock.set(200);
    view.rerenderWith({ active: false });

    expect(slot().dataset['state']).toBe('idle');
    expect(slot()).toBeEmptyDOMElement();
  });

  it('should keep the indicator to 800 ms when content arrives at 400 ms', () => {
    const clock = createTestClock(0);
    const view = renderWithClock(clock, { active: true, label: 'Loading chat' });
    clock.set(400);
    view.rerenderWith({ active: false });

    expect(slot().dataset['state']).toBe('holding');
    expect(body()).toHaveClass('wait-hold');
    expect(body()!.style.getPropertyValue('--wait-hide-delay')).toBe('400ms');
  });

  it('should keep the same slot element across the hold, so the frame never moves', () => {
    const clock = createTestClock(0);
    const view = renderWithClock(clock, { active: true, label: 'Loading chat' });
    const before = slot();
    clock.set(400);
    view.rerenderWith({ active: false });

    expect(slot()).toBe(before);
  });

  it('should swap in the slow words and Try again at 10,000 ms', () => {
    const onRetry = vi.fn();
    renderWithClock(createTestClock(0), {
      active: true,
      label: 'Loading chat',
      slowLabel: 'Still loading chat',
      onRetry,
    });

    const slow = document.querySelector<HTMLElement>('[data-slot=wait-indicator-slow]')!;
    expect(slow).toHaveClass('wait-widen-slow');
    expect(document.querySelector('[data-slot=wait-indicator-label]')).toHaveClass('wait-until-slow');
    expect(body()!.style.getPropertyValue('--wait-slow-delay')).toBe('10000ms');
    expect(slow).toHaveTextContent('Still loading chat…');

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('should restart the slow mark each time the progress moves, so a wait that is moving is never called slow', () => {
    const clock = createTestClock(0);
    const view = renderWithClock(clock, {
      active: true,
      label: 'Opening project',
      slowLabel: 'Still opening project',
      onRetry: () => undefined,
      progress: 0.1,
    });
    const words = (): HTMLElement => document.querySelector<HTMLElement>('[data-slot=wait-indicator-label]')!;
    const firstBody = body();
    const firstWords = words();
    clock.set(9000);
    view.rerenderWith({ progress: 0.2 });

    // The swapped words are new elements with the slow mark 10 s after the progress; the reveal keeps its element.
    expect(body()).toBe(firstBody);
    expect(words()).not.toBe(firstWords);
    expect(body()!.style.getPropertyValue('--wait-slow-delay')).toBe('10000ms');
    expect(body()!.style.getPropertyValue('--wait-reveal-delay')).toBe('300ms');

    // No progress after that: slow from 19,000 ms. A re-render with the same progress keeps the swap's elements.
    const secondWords = words();
    clock.set(12_000);
    view.rerenderWith({ progress: 0.2 });
    expect(words()).toBe(secondWords);
    expect(body()!.style.getPropertyValue('--wait-slow-delay')).toBe('10000ms');
  });

  it('should restart the slow mark when its progress key moves while the percentage stands still', () => {
    const clock = createTestClock(0);
    const view = renderWithClock(clock, {
      active: true,
      label: 'Opening project',
      slowLabel: 'Still opening project',
      progress: 0.5,
      progressKey: 'downloading:1024',
    });
    const words = (): HTMLElement => document.querySelector<HTMLElement>('[data-slot=wait-indicator-label]')!;
    const first = words();
    clock.set(6000);
    view.rerenderWith({ progress: 0.5, progressKey: 'downloading:2048' });

    expect(words()).not.toBe(first);
    expect(body()!.style.getPropertyValue('--wait-slow-delay')).toBe('10000ms');
  });

  it('should keep the label through a hold that ends a wait whose progress moved inside the last 10 s', () => {
    // Mounted 9,800 ms in, so it holds from the settle at 10,100 ms; the progress at 9,900 ms kept it from being slow.
    const clock = createTestClock(9800);
    const view = renderWithClock(clock, {
      active: true,
      label: 'Opening project',
      slowLabel: 'Still opening project',
      onRetry: () => undefined,
      startedAt: 0,
      progress: 0.1,
    });
    clock.set(9900);
    view.rerenderWith({ progress: 0.9 });
    clock.set(10_100);
    view.rerenderWith({ active: false, progress: 0.9 });

    expect(document.querySelector('[data-slot=wait-indicator-slow]')).toHaveClass('hidden');
    expect(document.querySelector('[data-slot=wait-indicator-label]')).not.toHaveClass('hidden');
  });

  it('should always carry words, and a percentage when the fraction is known', () => {
    renderWithClock(createTestClock(), { active: true, label: 'Downloading model', progress: 0.424 });

    expect(slot()).toHaveTextContent('Downloading model…');
    expect(percent()?.style.getPropertyValue('--wait-progress-first')).toBe('42');
    /* Seen, never announced. */
    expect(percent()?.parentElement).toHaveAttribute('aria-hidden');
  });

  it('should climb through a step nobody can measure from the step’s own start, with no timer', () => {
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    const clock = createTestClock(2500);
    const progress = { from: 10, to: 30, startedAt: 2000, halfway: 1000 };
    const view = renderWithClock(clock, { active: true, label: 'Opening project', progress });
    const first = percent();

    expect(first).toHaveClass('wait-progress');
    expect(first?.style.getPropertyValue('--wait-progress-first')).toBe('10');
    expect(first?.style.getPropertyValue('--wait-progress-last')).toBe('29');
    expect(first?.style.getPropertyValue('--wait-progress-delay')).toBe('-500ms');

    /* The same step keeps its element, and so its climb; the next one is a new element. */
    clock.set(4000);
    view.rerenderWith({ progress: { ...progress } });
    expect(percent()).toBe(first);
    expect(percent()?.style.getPropertyValue('--wait-progress-delay')).toBe('-500ms');
    view.rerenderWith({ progress: { from: 30, to: 60, startedAt: 4000, halfway: 1000 } });
    expect(percent()).not.toBe(first);
    expect(percent()?.style.getPropertyValue('--wait-progress-delay')).toBe('0ms');
    expect(setTimeoutSpy).not.toHaveBeenCalled();
    setTimeoutSpy.mockRestore();
  });

  it('should be seen but not announced inside a route open', () => {
    renderWithClock(createTestClock(), { active: true, label: 'Loading chat', live: false });

    expect(screen.queryByRole('status')).toBeNull();
    expect(slot()).toHaveTextContent('Loading chat…');
  });

  it('should render on the server with delays from navigation start, and hydrate the same element', async () => {
    const html = renderToString(<WaitIndicator active label='Loading projects' />);
    expect(html).toContain('--wait-reveal-delay:calc(300ms + var(--wait-offset, 0ms))');
    expect(html).toContain('wait-reveal');

    const container = document.createElement('div');
    container.innerHTML = html;
    document.body.append(container);
    const serverBody = container.querySelector('[data-slot=wait-indicator-body]');
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const root = await act(async () =>
      hydrateRoot(container, <WaitIndicator active label='Loading projects' />, {
        onRecoverableError: (error) => {
          throw error;
        },
      }),
    );

    expect(container.querySelector('[data-slot=wait-indicator-body]')).toBe(serverBody);
    expect((serverBody as HTMLElement).style.getPropertyValue('--wait-reveal-delay')).toBe(
      'calc(300ms + var(--wait-offset, 0ms))',
    );
    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('should restart the animation on a new wait, such as a Retry that moves startedAt', () => {
    // Shown since it mounted at 11,000 ms; a Retry at 11,600 ms comes after its minimum, so the new wait starts hidden.
    const clock = createTestClock(11_000);
    const view = renderWithClock(clock, { active: true, label: 'Loading chat', startedAt: 0 });
    const first = body();
    clock.set(11_600);
    view.rerenderWith({ startedAt: 11_600 });

    expect(body()).not.toBe(first);
    expect(body()!.style.getPropertyValue('--wait-reveal-delay')).toBe('300ms');
    expect(body()!.style.getPropertyValue('--wait-slow-delay')).toBe('10000ms');
  });

  it('should hold a late-mounted indicator for its full minimum from when it showed', () => {
    const clock = createTestClock(1200);
    const view = renderWithClock(clock, { active: true, label: 'Loading chat', startedAt: 0 });
    clock.set(1300);
    view.rerenderWith({ active: false });

    expect(body()!.style.getPropertyValue('--wait-hide-delay')).toBe('400ms');
  });

  it('should settle once for a startedAt of NaN instead of rendering forever', () => {
    renderWithClock(createTestClock(), { active: true, label: 'Loading chat', startedAt: Number.NaN });

    expect(slot().dataset['state']).toBe('waiting');
  });

  it('should give an idle pill slot the height of the pill', () => {
    renderWithClock(createTestClock(), { active: false, label: 'Checking model files', variant: 'pill' });

    expect(slot()).toHaveClass('min-h-7');
  });

  it('should keep a hold when startedAt moves after the wait ended', () => {
    const clock = createTestClock(0);
    const view = renderWithClock(clock, { active: true, label: 'Loading chat', startedAt: 0 });
    clock.set(400);
    view.rerenderWith({ active: false, startedAt: 0 });
    clock.set(450);
    view.rerenderWith({ active: false, startedAt: 450 });

    expect(slot().dataset['state']).toBe('holding');
    expect(body()!.style.getPropertyValue('--wait-hide-delay')).toBe('400ms');
  });

  it('should keep a Retry indicator on screen for the rest of its minimum', () => {
    const clock = createTestClock(10_100);
    const view = renderWithClock(clock, {
      active: true,
      label: 'Loading chat',
      slowLabel: 'Still loading chat',
      onRetry: () => undefined,
      startedAt: 0,
    });
    clock.set(10_300);
    view.rerenderWith({ startedAt: 10_300 });

    // Shown from 10,100 ms, so it may not leave before 10,600 ms: the new wait starts revealed.
    expect(body()!.style.getPropertyValue('--wait-reveal-delay')).toBe('-150ms');
    clock.set(10_400);
    view.rerenderWith({ active: false, startedAt: 10_300 });
    expect(body()!.style.getPropertyValue('--wait-hide-delay')).toBe('200ms');
  });

  it('should keep showing when a wait starts again during a hold', () => {
    const clock = createTestClock(0);
    const view = renderWithClock(clock, { active: true, label: 'Loading chat', startedAt: 0 });
    clock.set(400);
    view.rerenderWith({ active: false });
    clock.set(500);
    view.rerenderWith({ active: true, startedAt: 500 });

    expect(body()!.style.getPropertyValue('--wait-reveal-delay')).toBe('-150ms');
  });

  it('should keep the slow words and Retry through a hold that starts after the slow mark', () => {
    const clock = createTestClock(9800);
    const view = renderWithClock(clock, {
      active: true,
      label: 'Loading chat',
      slowLabel: 'Still loading chat',
      onRetry: () => undefined,
      startedAt: 0,
    });
    clock.set(10_100);
    view.rerenderWith({ active: false });

    expect(document.querySelector('[data-slot=wait-indicator-label]')).toHaveClass('hidden');
    expect(document.querySelector('[data-slot=wait-indicator-slow]')).not.toHaveClass('hidden');
  });

  it('should draw no percentage for a progress that is not a number', () => {
    renderWithClock(createTestClock(), { active: true, label: 'Downloading model', progress: Number.NaN });

    expect(slot()).toHaveTextContent('Downloading model…');
    expect(percent()).toBeUndefined();
  });
});

describe('WaitIndicator hold end', () => {
  /** Ends `animationName` on `element`. The test DOM has no AnimationEvent; React reads the name from the native event. */
  function endAnimation(element: Element, animationName: string): void {
    act(() => {
      element.dispatchEvent(Object.assign(new Event('animationend', { bubbles: true }), { animationName }));
    });
  }

  /** A wait that settles at 400 ms, so its indicator holds to 800 ms. */
  function renderHolding() {
    const clock = createTestClock(0);
    const view = renderWithClock(clock, { active: true, label: 'Loading chat' });
    clock.set(400);
    view.rerenderWith({ active: false });
    expect(slot().dataset['state']).toBe('holding');
    return { clock, view };
  }

  it('should unmount the body and go idle once the hold conceals it', () => {
    renderHolding();

    endAnimation(body()!, 'wait-conceal');

    expect(body()).toBeUndefined();
    expect(slot().dataset['state']).toBe('idle');
    expect(slot()).toBeEmptyDOMElement();
  });

  it('should keep the hold when a conceal ends on an element inside the body', () => {
    renderHolding();
    const spinner = body()!.firstElementChild!;

    endAnimation(spinner, 'wait-conceal');

    expect(body()).toBeDefined();
    expect(slot().dataset['state']).toBe('holding');
  });

  it('should keep the hold when another animation ends on the body', () => {
    renderHolding();

    endAnimation(body()!, 'wait-held');

    expect(slot().dataset['state']).toBe('holding');
  });

  it('should start the next wait hidden for its full delay after a hold has ended', () => {
    const { clock, view } = renderHolding();
    endAnimation(body()!, 'wait-conceal');
    clock.set(2000);
    view.rerenderWith({ active: true, startedAt: 2000 });

    expect(slot().dataset['state']).toBe('waiting');
    expect(body()!.style.getPropertyValue('--wait-reveal-delay')).toBe('300ms');
  });
});

describe('useWaitClockSource', () => {
  it('reads the provided clock, and the performance timeline without one', () => {
    const clock = createTestClock(4200);
    function Reader(): React.JSX.Element {
      return <span data-testid='now'>{useWaitClockSource().now()}</span>;
    }
    const view = render(
      <WaitClockProvider clock={clock}>
        <Reader />
      </WaitClockProvider>,
    );
    expect(screen.getByTestId('now')).toHaveTextContent('4200');
    view.unmount();

    const now = vi.spyOn(performance, 'now').mockReturnValue(17);
    render(<Reader />);
    expect(screen.getByTestId('now')).toHaveTextContent('17');
    now.mockRestore();
  });
});
