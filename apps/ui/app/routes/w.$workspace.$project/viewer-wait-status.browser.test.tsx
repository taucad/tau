import '#styles/global.css';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as SyncPlaceholder from '#routes/w.$workspace.$project/project-sync-placeholder.js';
import { ViewerWaitStatus } from '#routes/w.$workspace.$project/viewer-wait-status.js';

vi.mock('#hooks/use-project-availability.js', () => ({
  useFileCheckSlow: () => false,
  useLargeObjects: () => undefined,
}));

vi.mock('#routes/w.$workspace.$project/project-sync-placeholder.js', async (loadOriginal) => ({
  ...(await loadOriginal<typeof SyncPlaceholder>()),
  useIsOpenBoundWait: () => false,
  useProjectOpenRetry: () => () => undefined,
  useStageWaitStart: () => 0,
}));

/**
 * The stage's status cell with no wait running, and a stand-in for the pill's indicator in the given state: the
 * indicator times itself with CSS, so its hold is a `data-state` the shared status reads.
 */
function renderCell(indicatorState: 'holding' | 'idle' | undefined): HTMLElement {
  render(
    <ViewerWaitStatus wait={undefined}>
      <span>Build status</span>
    </ViewerWaitStatus>,
  );
  if (indicatorState !== undefined) {
    const indicator = document.createElement('div');
    indicator.dataset['slot'] = 'wait-indicator';
    indicator.dataset['state'] = indicatorState;
    document.querySelector('[data-slot=viewer-wait-status]')?.append(indicator);
  }
  return screen.getByText('Build status');
}

const visibilityOf = (element: Element): string => getComputedStyle(element).visibility;

describe('the stage’s other status while the pill holds (S1, I7)', () => {
  afterEach(() => {
    cleanup();
  });

  it('should show the build status with no pill', () => {
    expect(visibilityOf(renderCell(undefined))).toBe('visible');
  });

  it('should hide the build status while the pill holds its minimum', () => {
    expect(visibilityOf(renderCell('holding'))).toBe('hidden');
  });

  it('should show the build status again once the hold ends', () => {
    const status = renderCell('holding');
    const indicator = document.querySelector<HTMLElement>('[data-slot=wait-indicator]');
    if (indicator) {
      indicator.dataset['state'] = 'idle';
    }
    expect(visibilityOf(status)).toBe('visible');
  });

  it('should keep the build status hidden under a hidden stage, hold or none', () => {
    const status = renderCell(undefined);
    const stage = document.querySelector<HTMLElement>('[data-slot=viewer-wait-status]')?.parentElement?.parentElement;
    if (!stage) {
      throw new Error('No stage cell');
    }
    stage.style.visibility = 'hidden';
    expect(visibilityOf(status)).toBe('hidden');
  });
});
