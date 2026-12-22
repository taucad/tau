// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { createOpenWaitRecord, isInOpen, useSettleOpenWait, openWaitContext } from '#hooks/use-wait-start.js';
import type { OpenWait } from '#hooks/use-wait-start.js';

const openAt = (isRevealed: boolean): OpenWait => ({ startedAt: 0, isRevealed, record: createOpenWaitRecord() });

describe('the project open a region waits in', () => {
  it('should last until its model is drawn, however long that takes, and hold no region that waits after it', () => {
    const open = openAt(true);
    expect(isInOpen(open)).toBe(true);

    open.record.settle();
    expect(isInOpen(open)).toBe(false);
  });

  it('should hold every region while the frame still stands, and none where no project opens', () => {
    const open = openAt(false);
    open.record.settle();

    expect(isInOpen(open)).toBe(true);
    expect(isInOpen(undefined)).toBe(false);
  });

  it('should end once a viewer has its outcome, not before', () => {
    const open = openAt(true);
    const Viewer = ({ isSettled }: { readonly isSettled: boolean }): React.JSX.Element => {
      useSettleOpenWait(isSettled);
      return <p>Model</p>;
    };
    const tree = (isSettled: boolean): React.JSX.Element => (
      <openWaitContext.Provider value={open}>
        <Viewer isSettled={isSettled} />
      </openWaitContext.Provider>
    );
    const view = render(tree(false));
    expect(open.record.isSettled()).toBe(false);

    view.rerender(tree(true));
    expect(screen.getByText('Model')).toBeVisible();
    expect(open.record.isSettled()).toBe(true);
  });
});
