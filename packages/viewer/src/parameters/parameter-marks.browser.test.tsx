import '#test/browser.css';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { commands, page, userEvent } from 'vitest/browser';
import type { ParameterManifest } from '@taucad/parameters';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { Parameters } from '#parameters/parameters.jsx';
import { ParameterPreviewMark } from '#parameters/parameter-preview-mark.jsx';
import type { ParameterCommit, ParameterLevel } from '#parameters/rjsf-context.js';

/*
 * The level markers and the preview mark as Chromium lays them out: neither moves anything around it, a row that
 * follows a drag at once shows its marker only on hover or focus, and touch, which has no hover, always shows it.
 */

const levels: Readonly<Record<string, ParameterLevel>> = {
  '/width': { level: 'exact', reason: 'lifted' },
  '/holes': { level: 'structural', reason: 'count' },
  '/cornerRadius': { level: 'first-order', reason: 'no-guard' },
  '/lid': { level: 'structural', reason: 'toggle' },
};

const manifest = { bindings: {}, bindingDeclarations: {}, provenance: {} } as unknown as ParameterManifest;

/** A unit whose levels arrive after its rows, as the program's do. */
const levelledCommit = () => {
  let isKnown = false;
  let blocked: ParameterLevel['blocked'];
  let current = levels;
  const listeners = new Set<() => void>();
  const commit: ParameterCommit = {
    target: { authority: 'test', root: '', entry: 'main.ts' },
    group: 'default',
    draft: () => undefined,
    setDraft: () => undefined,
    subscribeDrafts: () => () => undefined,
    commit: async () => undefined,
    setValue: async () => undefined,
    levels: {
      level: (pointer) => (isKnown ? current[pointer] : undefined),
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  };
  return {
    commit,
    /** The levels as they stand once a program arrives, or while something keeps it from being used. */
    arrive(reason?: ParameterLevel['blocked']) {
      act(() => {
        isKnown = true;
        blocked = reason;
        current = Object.fromEntries(
          Object.entries(levels).map(([pointer, level]) => [
            pointer,
            level.level === 'exact' && blocked !== undefined ? { ...level, blocked } : level,
          ]),
        );
        for (const listener of listeners) {
          listener();
        }
      });
    },
  };
};

function Workspace({
  commit,
  isPreviewed,
  isNarrow = false,
}: {
  readonly commit: ParameterCommit;
  readonly isPreviewed: boolean;
  /** A docked pane whose rows are under the 240px a name column of its own needs. */
  readonly isNarrow?: boolean;
}): React.JSX.Element {
  return (
    <TooltipProvider>
      <div className='flex min-h-dvh bg-background text-foreground max-md:flex-col [&_*]:border-border'>
        <div data-testid='stage' className='relative flex-1 bg-muted max-md:h-40 max-md:flex-none'>
          <p className='pt-28 pl-2'>Model</p>
          <ParameterPreviewMark preview={isPreviewed ? 'unconfirmed' : undefined} />
        </div>
        <div data-testid='panel' className={isNarrow ? 'w-60' : 'w-75 max-md:w-full'}>
          <Parameters
            parameters={{ holes: 6 }}
            defaultParameters={{ width: 40, holes: 4, cornerRadius: 3, lid: true }}
            jsonSchema={{
              type: 'object',
              properties: {
                width: { type: 'number', title: 'Width' },
                holes: { type: 'integer', title: 'Holes' },
                cornerRadius: { type: 'number', title: 'Corner radius' },
                lid: { type: 'boolean', title: 'Lid' },
              },
            }}
            units={{ length: { displaySymbol: 'mm' } }}
            parameterManifest={manifest}
            parameterEdit={{ kind: 'authoritative', commit }}
            enableSearch={false}
            onParametersChange={vi.fn()}
          />
        </div>
      </div>
    </TooltipProvider>
  );
}

/** Every box but the marks' own, to compare before and after. */
const boxes = (): string[] =>
  [...document.querySelectorAll('[data-slot=parameter-field], input, [role=switch], [data-testid]')].map((element) => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return [x, y, width, height].join(' ');
  });

const instant = () => screen.getByRole('button', { name: 'Width: updates instantly while dragging' });
const rebuilt = () => screen.getByRole('button', { name: 'Holes: rebuilds the model' });

afterEach(async () => {
  cleanup();
  document.documentElement.classList.remove('dark');
  await page.viewport(1440, 900);
});

describe('parameter marks', () => {
  it.each([
    ['light', 1024],
    ['dark', 1024],
    ['light', 375],
    ['dark', 375],
  ] as const)('should move nothing when the levels and the preview mark appear (%s, %i px)', async (theme, width) => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    await page.viewport(width, 520);
    const { commit, arrive } = levelledCommit();
    const { rerender } = render(<Workspace commit={commit} isPreviewed={false} />);
    const before = boxes();
    expect(before.length).toBeGreaterThan(8);

    arrive();
    rerender(<Workspace commit={commit} isPreviewed />);
    expect(rebuilt()).toBeVisible();
    expect(screen.getByRole('status').textContent).toBe('Unconfirmed preview. The model is not rebuilt yet.');
    expect(boxes()).toEqual(before);

    const mark = screen.getByRole('status').firstElementChild!.getBoundingClientRect();
    const stage = screen.getByTestId('stage').getBoundingClientRect();
    expect(mark.right).toBeLessThanOrEqual(stage.right);
    expect(mark.bottom).toBeLessThanOrEqual(stage.bottom);
    await page.screenshot({
      path: `../../../../out/test-results/viewer/parameter-marks/${theme}-${String(width)}.png`,
    });

    if (width === 1024) {
      await userEvent.hover(rebuilt());
      await page.screenshot({
        path: `../../../../out/test-results/viewer/parameter-marks/${theme}-${String(width)}-reason.png`,
      });
    }
  });

  it('should keep every row and name in place in a narrow docked pane, where the value gives the marker its room', async () => {
    await page.viewport(800, 520);
    const { commit, arrive } = levelledCommit();
    render(<Workspace commit={commit} isPreviewed isNarrow />);
    const places = (): string[] =>
      [...document.querySelectorAll('[data-slot=parameter-field], [role=group][aria-label^="Parameter:"]')].map(
        (element) => {
          const { x, y, width, height } = element.getBoundingClientRect();
          return [x, y, width, height].join(' ');
        },
      );
    const before = places();
    expect(before).toHaveLength(8);
    arrive();
    expect(places()).toEqual(before);
    // A source edit or a commit: the program goes and comes back, and no box moves, the value fields' included.
    const settled = boxes();
    arrive('no-program');
    expect(screen.getByRole('button', { name: 'Width: no quick preview right now' })).toBeInTheDocument();
    expect(boxes()).toEqual(settled);
    arrive('other-view');
    expect(boxes()).toEqual(settled);
    arrive();
    expect(boxes()).toEqual(settled);
    const panel = screen.getByTestId('panel').getBoundingClientRect();
    for (const input of screen.getAllByLabelText(/^Input for/)) {
      expect(input.getBoundingClientRect().width).toBeGreaterThan(32);
      expect(input.getBoundingClientRect().right).toBeLessThanOrEqual(panel.right);
    }
    await page.screenshot({ path: '../../../../out/test-results/viewer/parameter-marks/narrow-pane.png' });
  });

  it('should show an instant row its marker on hover and on focus, and a rebuilt row always', async () => {
    const { commit, arrive } = levelledCommit();
    render(<Workspace commit={commit} isPreviewed={false} />);
    arrive();
    const opacityOf = (element: HTMLElement) => () => getComputedStyle(element.parentElement!).opacity;
    expect(opacityOf(rebuilt())()).toBe('1');
    await userEvent.hover(screen.getByText('Model'));
    await expect.poll(opacityOf(instant())).toBe('0');

    await userEvent.hover(screen.getByRole('group', { name: 'Parameter: Width' }));
    await expect.poll(opacityOf(instant())).toBe('1');
    await userEvent.hover(screen.getByText('Model'));
    await expect.poll(opacityOf(instant())).toBe('0');

    instant().focus();
    await expect.poll(opacityOf(instant())).toBe('1');
    const reason = await screen.findByRole('tooltip');
    expect(reason.textContent).toContain('Tau knows how the faces follow this value');
  });

  it('should open a marker’s reason on a tablet’s tap, and close it on the next', async () => {
    await commands.emulateCoarsePointer(true);
    try {
      await page.viewport(1024, 768);
      const { commit, arrive } = levelledCommit();
      render(<Workspace commit={commit} isPreviewed={false} />);
      arrive();
      const name = 'Holes: rebuilds the model';
      await commands.tapButton(name);
      const reason = await screen.findByRole('tooltip');
      expect(reason.textContent).toContain('It sets how many of something there are');
      await commands.tapButton(name);
      await expect.poll(() => screen.queryByRole('tooltip')).toBeNull();
    } finally {
      await commands.emulateCoarsePointer(false);
    }
  });

  it('should show touch every marker, with a target clear of the reset button and the value field', async () => {
    await commands.emulateCoarsePointer(true);
    try {
      await page.viewport(375, 700);
      const { commit, arrive } = levelledCommit();
      render(<Workspace commit={commit} isPreviewed={false} />);
      arrive();
      expect(getComputedStyle(instant().parentElement!).opacity).toBe('1');

      const target = (44 - rebuilt().getBoundingClientRect().width) / 2;
      const { left, right } = rebuilt().getBoundingClientRect();
      const reset = screen.getByRole('button', { name: 'Reset Holes' }).getBoundingClientRect();
      const field = screen.getByLabelText('Input for Holes').getBoundingClientRect();
      expect(left - target).toBeGreaterThanOrEqual(reset.right);
      expect(right + target).toBeLessThanOrEqual(field.left);
      await page.screenshot({ path: '../../../../out/test-results/viewer/parameter-marks/touch-375.png' });
    } finally {
      await commands.emulateCoarsePointer(false);
    }
  });
});
