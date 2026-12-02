// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useRetained } from '#hooks/use-retained.js';

describe('useRetained', () => {
  it('returns undefined until a value has been defined', () => {
    const { result } = renderHook(() => useRetained<string>(undefined));

    expect(result.current).toBeUndefined();
  });

  it('returns the live value while it is defined', () => {
    const { result, rerender } = renderHook(({ value }) => useRetained(value), { initialProps: { value: 'alpha' } });
    expect(result.current).toBe('alpha');

    rerender({ value: 'beta' });

    expect(result.current).toBe('beta');
  });

  it('keeps the last defined value once the live one becomes undefined', () => {
    const { result, rerender } = renderHook(({ value }: { value: string | undefined }) => useRetained(value), {
      initialProps: { value: 'alpha' as string | undefined },
    });
    rerender({ value: 'beta' });

    rerender({ value: undefined });
    expect(result.current).toBe('beta');
    rerender({ value: undefined });
    expect(result.current).toBe('beta');
  });

  it('follows a new defined value after a retained one', () => {
    const { result, rerender } = renderHook(({ value }: { value: string | undefined }) => useRetained(value), {
      initialProps: { value: 'alpha' as string | undefined },
    });
    rerender({ value: undefined });

    rerender({ value: 'gamma' });

    expect(result.current).toBe('gamma');
  });
});
