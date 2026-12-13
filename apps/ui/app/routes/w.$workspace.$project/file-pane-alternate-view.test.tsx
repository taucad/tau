import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  offerFilePaneAlternateView,
  useFilePaneAlternateView,
} from '#routes/w.$workspace.$project/file-pane-alternate-view.js';

describe('file pane alternate view', () => {
  it('should hand a hosted pane’s other view to its header until the pane withdraws it', () => {
    const { result } = renderHook(() => useFilePaneAlternateView('panel-readme'));
    expect(result.current).toBeUndefined();

    const select = vi.fn();
    let withdraw = (): void => undefined;
    act(() => {
      withdraw = offerFilePaneAlternateView('panel-readme', { label: 'View source', select });
    });
    expect(result.current?.label).toBe('View source');
    result.current?.select();
    expect(select).toHaveBeenCalledOnce();

    act(() => {
      withdraw();
    });
    expect(result.current).toBeUndefined();
  });

  it('should keep a newer offer when an older one for the same pane is withdrawn', () => {
    const { result } = renderHook(() => useFilePaneAlternateView('panel-notes'));
    let withdrawOlder = (): void => undefined;
    let withdrawNewer = (): void => undefined;
    act(() => {
      withdrawOlder = offerFilePaneAlternateView('panel-notes', { label: 'View source', select: vi.fn() });
      withdrawNewer = offerFilePaneAlternateView('panel-notes', { label: 'View preview', select: vi.fn() });
      withdrawOlder();
    });
    expect(result.current?.label).toBe('View preview');
    act(() => {
      withdrawNewer();
    });
    expect(result.current).toBeUndefined();
  });

  it('should answer only for the pane that offered', () => {
    const { result } = renderHook(() => useFilePaneAlternateView('panel-other'));
    let withdraw = (): void => undefined;
    act(() => {
      withdraw = offerFilePaneAlternateView('panel-readme', { label: 'View source', select: vi.fn() });
    });
    expect(result.current).toBeUndefined();
    act(() => {
      withdraw();
    });
  });
});
