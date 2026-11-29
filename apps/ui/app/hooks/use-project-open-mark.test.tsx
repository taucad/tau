// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import type { ProjectOpenTimedSpan } from '@taucad/ui-core/lib/project-open-performance';
import { useProjectOpenMark } from '#hooks/use-project-open-mark.js';
import { openWaitContext } from '#hooks/use-wait-start.js';

const recorded = vi.hoisted(() => [] as Array<readonly [string, ProjectOpenTimedSpan]>);
vi.mock('@taucad/ui-core/lib/project-open-performance', () => ({
  pageProjectOpenPerformance: () => ({
    record: (phase: string, span: ProjectOpenTimedSpan) => recorded.push([phase, span]),
  }),
}));

function Mark({ isReached }: { readonly isReached: boolean }): React.ReactNode {
  useProjectOpenMark('composer.usable', isReached);
  return undefined;
}

/* Two opens of the frame, from their starts on the page's clock. */
const opens = new Map([
  [100, { startedAt: 100, isRevealed: false }],
  [2000, { startedAt: 2000, isRevealed: false }],
]);

const opened = (startedAt: number | undefined, isReached: boolean): React.JSX.Element => {
  const open = startedAt === undefined ? undefined : opens.get(startedAt);
  return (
    <openWaitContext.Provider value={open}>
      <Mark isReached={isReached} />
    </openWaitContext.Provider>
  );
};

afterEach(() => {
  recorded.length = 0;
  vi.restoreAllMocks();
});

describe('useProjectOpenMark', () => {
  it('should measure the mark once per open, from its start to the commit its fact first holds', () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(900);
    const view = render(opened(100, false));
    expect(recorded).toEqual([]);
    view.rerender(opened(100, true));
    view.rerender(opened(100, false));
    view.rerender(opened(100, true));
    expect(recorded).toEqual([['composer.usable', { start: 100, end: 900, outcome: 'ok' }]]);

    now.mockReturnValue(2600);
    view.rerender(opened(2000, true));
    expect(recorded.at(-1)).toEqual(['composer.usable', { start: 2000, end: 2600, outcome: 'ok' }]);
    expect(recorded).toHaveLength(2);
  });

  it('should measure nothing outside a project open', () => {
    render(opened(undefined, true));
    expect(recorded).toEqual([]);
  });
});
