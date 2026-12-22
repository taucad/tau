// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react';
import { WaitClockProvider } from '@taucad/ui/hooks/use-wait-clock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createOpenWaitRecord, openWaitContext } from '#hooks/use-wait-start.js';
import type { OpenWait } from '#hooks/use-wait-start.js';
import type * as SyncPlaceholder from '#routes/w.$workspace.$project/project-sync-placeholder.js';
import { ViewerWaitInline, ViewerWaitStatus } from '#routes/w.$workspace.$project/viewer-wait-status.js';
import type { ViewerBuild, ViewerWait } from '#routes/w.$workspace.$project/viewer-wait-status.js';

vi.mock('#hooks/use-project-availability.js', () => ({
  useFileCheckSlow: () => false,
  useLargeObjects: () => undefined,
}));
vi.mock('#routes/w.$workspace.$project/project-sync-placeholder.js', async (loadOriginal) => ({
  ...(await loadOriginal<typeof SyncPlaceholder>()),
  useIsOpenBoundWait: () => false,
  useProjectOpenRetry: () => () => undefined,
}));

const clock = { at: 0, now: (): number => clock.at };
const none: ViewerBuild = { step: undefined, openStep: undefined, isSettled: false };
const settled: ViewerBuild = { ...none, isSettled: true };

type Shown = Readonly<{ wait?: ViewerWait; build?: ViewerBuild }>;

function renderStatus(first: Shown, open?: OpenWait, isOpenAnnounced = true) {
  const tree = ({ wait, build = none }: Shown): React.JSX.Element => (
    <WaitClockProvider clock={clock}>
      <openWaitContext.Provider value={open}>
        <ViewerWaitStatus wait={wait} build={build} isOpenAnnounced={isOpenAnnounced}>
          <span>Outcome</span>
        </ViewerWaitStatus>
      </openWaitContext.Provider>
    </WaitClockProvider>
  );
  const view = render(tree(first));
  return {
    unmount: view.unmount,
    show(at: number, next: Shown) {
      clock.at = at;
      act(() => {
        view.rerender(tree(next));
      });
    },
  };
}

const openAt = (startedAt: number): OpenWait => ({ startedAt, isRevealed: true, record: createOpenWaitRecord() });
const indicators = (): readonly HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>('[data-slot=wait-indicator]'),
];
const body = (): HTMLElement | undefined =>
  document.querySelector<HTMLElement>('[data-slot=wait-indicator-body]') ?? undefined;
const revealDelay = (): string | undefined => body()?.style.getPropertyValue('--wait-reveal-delay');
const percent = (): number =>
  Number(
    document
      .querySelector<HTMLElement>('[data-slot=wait-indicator-percent] > span')
      ?.style.getPropertyValue('--wait-progress-first'),
  );

beforeEach(() => {
  clock.at = 0;
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('one pill for one open', () => {
  it('should keep one pill, on one clock, from the open’s first step to its drawn model, however long it takes', () => {
    const open = openAt(0);
    clock.at = 100;
    const status = renderStatus({ wait: 'connecting' }, open);
    const pill = body();
    expect(revealDelay()).toBe('200ms');
    const percentages = [percent()];
    const steps: ReadonlyArray<readonly [number, Shown, string]> = [
      [2000, { wait: 'downloading' }, 'Opening project…'],
      [9000, { wait: 'preparing' }, 'Opening project…'],
      [9500, { build: { ...none, openStep: 'opening' } }, 'Opening project…'],
      [14_000, { build: { ...none, step: 'starting' } }, 'Rendering…'],
      [16_000, { build: { ...none, step: 'evaluating' } }, 'Rendering…'],
      [31_000, { build: { ...none, step: 'viewing' } }, 'Rendering…'],
      [33_000, { build: { ...none, openStep: 'drawing' } }, 'Rendering…'],
    ];
    for (const [at, shown, label] of steps) {
      status.show(at, shown);
      expect(indicators(), label).toHaveLength(1);
      expect(body(), `${label} at ${at} ms keeps its element, so nothing blinks or spins again`).toBe(pill);
      expect(body()).toHaveTextContent(label);
      percentages.push(percent());
    }
    expect(percentages).toEqual(percentages.toSorted((left, right) => left - right));
    expect(open.record.isSettled()).toBe(false);

    status.show(34_000, { build: settled });
    expect(body()).toBeUndefined();
    expect(open.record.isSettled()).toBe(true);
  });

  it('should show the pill at once after a moment with nothing to wait for inside the open', () => {
    const status = renderStatus({ wait: 'connecting' }, openAt(0));
    status.show(2000, { build: none });
    expect(body()).toBeUndefined();
    status.show(2400, { build: { ...none, step: 'starting' } });

    expect(revealDelay()).toBe('-2100ms');
    expect(percent()).toBeGreaterThanOrEqual(10);
  });

  it('should count a build after the open from its own start, and wait for no frame of it', () => {
    const status = renderStatus({ build: { ...none, step: 'evaluating' } }, openAt(0));
    status.show(3000, { build: settled });
    status.show(9000, { build: { ...none, step: 'starting' } });
    expect(revealDelay()).toBe('300ms');
    expect(percent()).toBe(0);
    status.show(9100, { build: { ...none, openStep: 'drawing' } });
    expect(body()).toBeUndefined();
  });

  it('should carry the percentage on where another surface shows the open’s status', () => {
    const open = openAt(0);
    const status = renderStatus({ wait: 'downloading' }, open);
    status.show(4000, { wait: 'preparing' });
    const reached = percent();
    status.unmount();
    render(
      <WaitClockProvider clock={clock}>
        <openWaitContext.Provider value={open}>
          <ViewerWaitInline wait='preparing' />
        </openWaitContext.Provider>
      </WaitClockProvider>,
    );

    expect(reached).toBe(40);
    expect(percent()).toBe(40);
  });

  it('should say itself only where no route announces the open, and for a build a person started after it', () => {
    renderStatus({ wait: 'connecting' }, openAt(0)).unmount();
    const announced = renderStatus({ wait: 'connecting' }, openAt(0));
    expect(screen.queryByRole('status')).toBeNull();
    announced.unmount();

    const alone = renderStatus({ wait: 'connecting' }, openAt(0), false);
    expect(screen.getByRole('status')).toHaveTextContent('Opening project…');
    alone.show(2000, { build: settled });
    alone.show(5000, { build: { ...none, step: 'starting' } });
    expect(screen.queryByRole('status')).toBeNull();
    alone.show(6000, { build: settled });
    vi.stubGlobal('navigator', { ...globalThis.navigator, userActivation: { isActive: true } });
    alone.show(7000, { build: { ...none, step: 'starting' } });
    expect(screen.getByRole('status')).toHaveTextContent('Rendering…');
  });

  it('should drop the pill at once when the open fails: the stage’s failure says it', () => {
    const status = renderStatus({ wait: 'connecting' }, openAt(0));
    status.show(400, { wait: 'failed' });

    expect(indicators()).toHaveLength(0);
  });
});
