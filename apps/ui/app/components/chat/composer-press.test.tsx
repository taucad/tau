// @vitest-environment jsdom
import { createPortal } from 'react-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { focusTextOnPress } from '#components/chat/composer-press.js';

afterEach(cleanup);

const renderBox = (): ReturnType<typeof vi.fn<() => void>> => {
  const focusText = vi.fn<() => void>();
  render(
    <div
      data-testid='box'
      onMouseDown={(event) => {
        focusTextOnPress(event, focusText);
      }}
    >
      <span>Gap</span>
      <button type='button'>
        <span>Send</span>
      </button>
      <textarea aria-label='Message' />
      <div data-testid='scroller' />
      {createPortal(<p>Menu text</p>, document.body)}
    </div>,
  );
  return focusText;
};

describe('focusTextOnPress', () => {
  it('should focus the text from the box and from anything in it that is not a control', () => {
    const focusText = renderBox();

    /* `fireEvent` answers false when the default was prevented: the press must not move focus itself. */
    expect(fireEvent.mouseDown(screen.getByTestId('box'))).toBe(false);
    expect(fireEvent.mouseDown(screen.getByText('Gap'))).toBe(false);

    expect(focusText).toHaveBeenCalledTimes(2);
  });

  it('should leave presses on controls, in the text and in portalled menus alone', () => {
    const focusText = renderBox();

    expect(fireEvent.mouseDown(screen.getByText('Send'))).toBe(true);
    expect(fireEvent.mouseDown(screen.getByRole('textbox'))).toBe(true);
    expect(fireEvent.mouseDown(screen.getByText('Menu text'))).toBe(true);

    expect(focusText).not.toHaveBeenCalled();
  });

  it('should leave a secondary press alone', () => {
    const focusText = renderBox();

    expect(fireEvent.mouseDown(screen.getByTestId('box'), { button: 2 })).toBe(true);

    expect(focusText).not.toHaveBeenCalled();
  });

  it('should leave a press on a scrollbar to scrolling', () => {
    const focusText = renderBox();
    const scroller = screen.getByTestId('scroller');
    /* The jsdom environment lays nothing out: every client size is 0, so any offset is past the content box. */
    Object.defineProperty(scroller, 'scrollHeight', { value: 100 });

    expect(fireEvent.mouseDown(scroller)).toBe(true);

    expect(focusText).not.toHaveBeenCalled();
  });
});
