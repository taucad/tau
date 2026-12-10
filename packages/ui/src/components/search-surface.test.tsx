// @vitest-environment jsdom
import { createRef } from 'react';
import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Command, CommandInput } from '#components/command.js';
import { SearchInput } from '#components/search-input.js';
import { focusSearchField, searchSurfaceFrame, useSearchSurface } from '#components/search-surface.js';

/*
 * A search surface's shared behaviour (Mobile UI Policy, Rule 5): its field focuses without a reveal scroll, and the
 * surface publishes the visual viewport on itself, so a viewport change restyles the surface and nothing else.
 */

function Surface({ isFieldShown = true }: { readonly isFieldShown?: boolean }): React.JSX.Element {
  const surfaceReference = useSearchSurface<HTMLDivElement>();
  return (
    <div ref={surfaceReference} data-testid='surface' className={searchSurfaceFrame()}>
      {isFieldShown ? <SearchInput aria-label='Search' onClear={() => undefined} /> : null}
    </div>
  );
}

/** Every element in the document that carries an inline viewport variable. */
const viewportWriters = (): Element[] =>
  [document.documentElement, ...document.querySelectorAll('*')].filter(
    (element) =>
      element instanceof HTMLElement &&
      (element.style.getPropertyValue('--visual-viewport-height') !== '' ||
        element.style.getPropertyValue('--visual-viewport-top') !== ''),
  );

const spyOnFocus = () => vi.spyOn(HTMLElement.prototype, 'focus');

describe('search surface', () => {
  let focus: ReturnType<typeof spyOnFocus>;

  beforeEach(() => {
    vi.stubGlobal('visualViewport', Object.assign(new EventTarget(), { height: 400, offsetTop: 300, scale: 1 }));
    focus = spyOnFocus();
  });

  afterEach(() => {
    focus.mockRestore();
    vi.unstubAllGlobals();
  });

  it('should focus an autoFocus CommandInput once, with preventScroll', () => {
    const { rerender } = render(
      <Command label='Search'>
        <CommandInput autoFocus placeholder='Search projects' />
      </Command>,
    );
    const field = screen.getByPlaceholderText('Search projects');

    expect(field).toHaveFocus();
    expect(focus.mock.contexts.filter((element) => element === field)).toHaveLength(1);
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });

    rerender(
      <Command label='Search'>
        <CommandInput autoFocus placeholder='Search projects' />
      </Command>,
    );

    expect(focus.mock.contexts.filter((element) => element === field)).toHaveLength(1);
  });

  it('should not focus a CommandInput without autoFocus, and still forward its ref', () => {
    const reference = createRef<HTMLInputElement>();
    render(
      <Command label='Search'>
        <CommandInput ref={reference} placeholder='Search projects' />
      </Command>,
    );

    expect(reference.current).toBe(screen.getByPlaceholderText('Search projects'));
    expect(reference.current).not.toHaveFocus();
  });

  it('should focus an autoFocus SearchInput with preventScroll and keep its forwarded ref', () => {
    const reference = createRef<HTMLInputElement>();
    render(<SearchInput ref={reference} autoFocus aria-label='Search settings' onClear={() => undefined} />);
    const field = screen.getByRole('searchbox', { name: 'Search settings' });

    expect(field).toHaveFocus();
    expect(reference.current).toBe(field);
    expect(focus.mock.calls.every(([options]) => options?.preventScroll === true)).toBe(true);
  });

  it('should write nothing for a search field outside a surface', () => {
    const { unmount } = render(<SearchInput aria-label='Search' onClear={() => undefined} />);

    expect(viewportWriters()).toEqual([]);
    expect(document.documentElement.getAttribute('style')).toBeNull();

    unmount();
  });

  it('should publish the visual viewport on the surface while it is mounted, and nowhere else', () => {
    const { unmount } = render(<Surface />);
    const surface = screen.getByTestId('surface');

    expect(surface.style.getPropertyValue('--visual-viewport-height')).toBe('400px');
    expect(surface.style.getPropertyValue('--visual-viewport-top')).toBe('300px');
    expect(viewportWriters()).toEqual([surface]);

    unmount();

    expect(surface.style.getPropertyValue('--visual-viewport-height')).toBe('');
    expect(surface.style.getPropertyValue('--visual-viewport-top')).toBe('');
  });

  it('should focus with preventScroll from the helper and ignore a missing field', () => {
    const input = document.createElement('input');
    document.body.append(input);

    focusSearchField(input);
    focusSearchField(undefined);

    expect(input).toHaveFocus();
    expect(focus).toHaveBeenCalledTimes(1);
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    input.remove();
  });

  it('should frame a surface by the visual viewport, below the safe area when asked', () => {
    expect(searchSurfaceFrame()).toContain('top-[var(--visual-viewport-top,0px)]!');
    expect(searchSurfaceFrame()).toContain('h-[var(--visual-viewport-height,100dvh)]!');
    expect(searchSurfaceFrame('safe-area')).toContain(
      'top-[calc(var(--visual-viewport-top,0px)+env(safe-area-inset-top))]!',
    );
  });
});
