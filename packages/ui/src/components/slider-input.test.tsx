// @vitest-environment jsdom
import { Profiler } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SliderInput, snapToStep } from '#components/slider-input.js';
import type { SliderInputProperties } from '#components/slider-input.js';

const defaultProperties = {
  value: 50,
  min: 0,
  max: 100,
  step: 1,
  'aria-label': 'Amount',
} satisfies Pick<SliderInputProperties, 'aria-label' | 'max' | 'min' | 'step' | 'value'>;

const renderSlider = (properties: Partial<SliderInputProperties> = {}) =>
  render(<SliderInput {...defaultProperties} {...properties} />);

const setSliderWidth = (element: HTMLElement, width = 100): void => {
  Object.defineProperty(element, 'offsetWidth', {
    configurable: true,
    value: width,
  });
};

const fireSliderPointerEvent = (
  element: HTMLElement,
  type: 'pointercancel' | 'pointerdown' | 'pointermove' | 'pointerup',
  { button = 0, clientX, pointerId }: { button?: number; clientX: number; pointerId: number },
): void => {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button,
    clientX,
  });
  Object.defineProperty(event, 'pointerId', { value: pointerId });
  fireEvent(element, event);
};

const scrub = (
  element: HTMLElement,
  { pointerId = 1, startX = 0, endX = 25 }: { pointerId?: number; startX?: number; endX?: number } = {},
): void => {
  fireSliderPointerEvent(element, 'pointerdown', {
    clientX: startX,
    pointerId,
  });
  fireSliderPointerEvent(element, 'pointermove', { clientX: endX, pointerId });
};

describe('snapToStep', () => {
  it.each([
    { value: 0.299, step: 0.01, min: 0, expected: 0.3 },
    { value: 0.1 + 0.2, step: 0.1, min: 0, expected: 0.3 },
    { value: 17, step: 5, min: 0, expected: 15 },
    { value: 18, step: 5, min: 0, expected: 20 },
    { value: 0.16, step: 0.1, min: 0.05, expected: 0.15 },
    { value: 0.21, step: 0.1, min: 0.05, expected: 0.25 },
    { value: -0.299, step: 0.01, min: 0, expected: -0.3 },
    { value: 0.0029, step: 0.001, min: 0, expected: 0.003 },
    { value: 0.0000002, step: 0.0000001, min: 0, expected: 0.0000002 },
    { value: -0.0000002, step: 0.0000001, min: 0, expected: -0.0000002 },
  ])('snaps $value to the step grid', ({ value, step, min, expected }) => {
    expect(snapToStep(value, step, min)).toBe(expected);
  });

  it('returns the value unchanged for non-positive steps', () => {
    expect(snapToStep(0.123456, 0)).toBe(0.123456);
    expect(snapToStep(0.5, -1)).toBe(0.5);
  });
});

describe('SliderInput', () => {
  it('owns the shared outline and cursor states', () => {
    const { container, rerender } = renderSlider({ className: 'cursor-help ring-0' });
    const root = container.querySelector<HTMLElement>('[data-slot="slider-input"]')!;

    expect(root).toHaveClass('cursor-col-resize');
    // A clean edge: no ring around the field at rest or under the pointer.
    expect(root).not.toHaveClass('ring-1', 'ring-border/50', 'hover:ring-border');
    expect(root).not.toHaveClass('cursor-help');

    rerender(<SliderInput {...defaultProperties} isReadOnly />);
    expect(root).toHaveClass('cursor-default');
    expect(root).not.toHaveClass('cursor-col-resize');

    rerender(<SliderInput {...defaultProperties} disabled />);
    expect(root).toHaveClass('cursor-not-allowed');
    expect(root).not.toHaveClass('cursor-col-resize', 'cursor-default');
  });

  it('renders the controlled display, slots, accessible input, and proportional fill', () => {
    const { container } = renderSlider({
      displayValue: '50.0',
      leadingContent: <span>Leading</span>,
      trailingAdornment: <span>%</span>,
    });

    expect(screen.getByRole('spinbutton', { name: 'Amount' })).toHaveValue('50.0');
    expect(screen.getByText('Leading')).toBeInTheDocument();
    expect(screen.getByText('%')).toBeInTheDocument();
    expect(container.querySelector<HTMLElement>('[data-slot="slider-input-fill"]')).toHaveStyle({ width: '50%' });
    expect(container.querySelector<HTMLElement>('[data-slot="slider-input-adornment"]')).toHaveClass(
      'flex',
      'h-full',
      'items-center',
      'justify-center',
    );
  });

  it('should expose the field as a spin button with its value, limits and value text', () => {
    const { rerender } = renderSlider({ displayValue: '50.0' });
    const input = screen.getByRole('spinbutton', { name: 'Amount' });

    expect(input).toHaveAttribute('aria-valuenow', '50');
    expect(input).toHaveAttribute('aria-valuemin', '0');
    expect(input).toHaveAttribute('aria-valuemax', '100');
    expect(input).toHaveAttribute('aria-valuetext', '50.0');

    rerender(
      <SliderInput {...defaultProperties} value={60} aria-valuetext='60 mm' hasMinimum={false} hasMaximum={false} />,
    );
    expect(input).toHaveAttribute('aria-valuenow', '60');
    expect(input).toHaveAttribute('aria-valuetext', '60 mm');
    expect(input).not.toHaveAttribute('aria-valuemin');
    expect(input).not.toHaveAttribute('aria-valuemax');
  });

  it('should set the minimum and maximum with unmodified Home and End only', () => {
    const onInputCommit = vi.fn();
    const onParentKeyDown = vi.fn();
    render(
      <div onKeyDown={onParentKeyDown}>
        <SliderInput {...defaultProperties} onInputCommit={onInputCommit} />
      </div>,
    );
    const input = screen.getByRole('spinbutton', { name: 'Amount' });
    act(() => {
      input.focus();
    });

    // With a modifier the keys keep editing the text: not prevented, not committed, not stopped.
    for (const modifier of ['shiftKey', 'ctrlKey', 'altKey', 'metaKey'] as const) {
      expect(fireEvent.keyDown(input, { key: 'Home', [modifier]: true })).toBe(true);
      expect(fireEvent.keyDown(input, { key: 'End', [modifier]: true })).toBe(true);
    }
    expect(onInputCommit).not.toHaveBeenCalled();
    expect(onParentKeyDown).toHaveBeenCalledTimes(8);

    expect(fireEvent.keyDown(input, { key: 'End' })).toBe(false);
    expect(onInputCommit).toHaveBeenLastCalledWith(100);
    expect(fireEvent.keyDown(input, { key: 'Home' })).toBe(false);
    expect(onInputCommit).toHaveBeenLastCalledWith(0);
    expect(onParentKeyDown).toHaveBeenCalledTimes(8);
  });

  it('should leave Home and End to the text at an end that is no limit, and while read-only', () => {
    const onInputCommit = vi.fn();
    const { rerender } = renderSlider({ hasMaximum: false, onInputCommit });
    const input = screen.getByRole('spinbutton', { name: 'Amount' });
    act(() => {
      input.focus();
    });

    expect(fireEvent.keyDown(input, { key: 'End' })).toBe(true);
    expect(onInputCommit).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(input, { key: 'Home' })).toBe(false);
    expect(onInputCommit).toHaveBeenCalledExactlyOnceWith(0);

    rerender(<SliderInput {...defaultProperties} isReadOnly onInputCommit={onInputCommit} />);
    expect(fireEvent.keyDown(input, { key: 'Home' })).toBe(true);
    expect(fireEvent.keyDown(input, { key: 'End' })).toBe(true);
    expect(onInputCommit).toHaveBeenCalledOnce();
  });

  it('clamps fill width and handles a zero-width range', () => {
    const { container, rerender } = renderSlider({ value: -20 });
    const fill = container.querySelector<HTMLElement>('[data-slot="slider-input-fill"]');
    expect(fill).toHaveStyle({ width: '0%' });

    rerender(<SliderInput {...defaultProperties} value={120} />);
    expect(fill).toHaveStyle({ width: '100%' });

    rerender(<SliderInput {...defaultProperties} value={50} min={50} max={50} />);
    expect(container.querySelector('[data-slot="slider-input-fill"]')).not.toBeInTheDocument();
  });

  it('draws no fill and no marker without both limits: a scrub window is not a range', () => {
    const { container, rerender } = renderSlider({
      value: 14,
      max: 28,
      marker: 14,
      hasMinimum: false,
      hasMaximum: false,
    });
    expect(container.querySelector('[data-slot="slider-input-fill"]')).not.toBeInTheDocument();
    expect(container.querySelector('[data-slot="slider-input-marker"]')).not.toBeInTheDocument();

    rerender(<SliderInput {...defaultProperties} value={14} max={28} marker={14} hasMaximum={false} />);
    expect(container.querySelector('[data-slot="slider-input-fill"]')).not.toBeInTheDocument();
    expect(container.querySelector('[data-slot="slider-input-marker"]')).not.toBeInTheDocument();
  });

  it('marks a reference value inside the range, and none outside it', () => {
    const { container, rerender } = renderSlider({ value: 50, marker: 25 });
    expect(container.querySelector<HTMLElement>('[data-slot="slider-input-marker"]')).toHaveStyle({ left: '25%' });

    rerender(<SliderInput {...defaultProperties} value={50} marker={140} />);
    expect(container.querySelector('[data-slot="slider-input-marker"]')).not.toBeInTheDocument();
  });

  it('focuses and selects the text after a click below the drag threshold', () => {
    const { container } = renderSlider();
    const root = container.querySelector<HTMLElement>('[data-slot="slider-input"]')!;
    const input = screen.getByRole<HTMLInputElement>('spinbutton', {
      name: 'Amount',
    });
    setSliderWidth(root);

    fireSliderPointerEvent(root, 'pointerdown', { clientX: 20, pointerId: 1 });
    fireSliderPointerEvent(root, 'pointermove', { clientX: 23, pointerId: 1 });
    fireSliderPointerEvent(root, 'pointerup', { clientX: 23, pointerId: 1 });

    expect(input).toHaveFocus();
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(2);
  });

  it('enters editing through Tab while keeping leading and trailing content visible', async () => {
    const user = userEvent.setup();
    renderSlider({
      leadingContent: <span>Opacity</span>,
      trailingAdornment: <span>%</span>,
    });
    const input = screen.getByRole('spinbutton', { name: 'Amount' });

    await user.tab();

    expect(input).toHaveFocus();
    expect(input).toHaveClass('opacity-100');
    expect(screen.getByText('Opacity')).toBeVisible();
    expect(screen.getByText('%')).toBeVisible();
  });

  it('reports raw text and commits finite edited values on Enter', async () => {
    const user = userEvent.setup();
    const onInputChange = vi.fn();
    const onInputCommit = vi.fn();
    const onFocusChange = vi.fn();
    renderSlider({ onInputChange, onInputCommit, onFocusChange });
    const input = screen.getByRole('spinbutton', { name: 'Amount' });

    await user.click(input);
    await user.clear(input);
    await user.type(input, '42');
    await user.keyboard('{Enter}');

    expect(onInputChange).toHaveBeenLastCalledWith('42');
    expect(onInputCommit).toHaveBeenCalledWith(42);
    expect(onFocusChange).toHaveBeenNthCalledWith(1, true);
    expect(onFocusChange).toHaveBeenLastCalledWith(false);
    expect(input).not.toHaveFocus();
  });

  it('restores empty text and does not commit it on blur', async () => {
    const user = userEvent.setup();
    const onInputCommit = vi.fn();
    renderSlider({ onInputCommit });
    const input = screen.getByRole('spinbutton', { name: 'Amount' });

    await user.click(input);
    await user.clear(input);
    await user.tab();

    expect(input).toHaveValue('50');
    expect(onInputCommit).not.toHaveBeenCalled();
  });

  it('reverts to the pre-edit value on Escape', async () => {
    const user = userEvent.setup();
    const onInputCommit = vi.fn();
    renderSlider({ onInputCommit });
    const input = screen.getByRole('spinbutton', { name: 'Amount' });

    await user.click(input);
    await user.clear(input);
    await user.type(input, '90');
    await user.keyboard('{Escape}');

    expect(input).toHaveValue('50');
    expect(onInputCommit).toHaveBeenLastCalledWith(50);
    expect(input).not.toHaveFocus();
  });

  it('syncs idle controlled values without overwriting active user text', async () => {
    const user = userEvent.setup();
    const { rerender } = renderSlider();
    const input = screen.getByRole<HTMLInputElement>('spinbutton', {
      name: 'Amount',
    });

    rerender(<SliderInput {...defaultProperties} value={60} />);
    expect(input).toHaveValue('60');

    await user.click(input);
    await user.clear(input);
    await user.type(input, '77');
    rerender(<SliderInput {...defaultProperties} value={80} />);
    expect(input).toHaveValue('77');

    await user.tab();
    expect(input).toHaveValue('80');
  });

  it('shows an externally retained draft while idle', () => {
    renderSlider({ displayValue: '50', editingValue: 'invalid draft' });

    expect(screen.getByRole('spinbutton', { name: 'Amount' })).toHaveValue('invalid draft');
    expect(screen.getByText('invalid draft')).toBeVisible();
  });

  it('does not schedule a passive follow-up commit for an idle controlled value update', () => {
    let commitCount = 0;
    const onRender = (): void => {
      commitCount += 1;
    };
    const { rerender } = render(
      <Profiler id='slider-input' onRender={onRender}>
        <SliderInput {...defaultProperties} />
      </Profiler>,
    );
    const initialCommitCount = commitCount;

    rerender(
      <Profiler id='slider-input' onRender={onRender}>
        <SliderInput {...defaultProperties} value={60} />
      </Profiler>,
    );

    expect(commitCount - initialCommitCount).toBe(1);
    expect(screen.getByRole('spinbutton', { name: 'Amount' })).toHaveValue('60');
  });

  it('starts scrubbing only beyond the threshold and commits once on release', () => {
    const onScrubChange = vi.fn();
    const onScrubCommit = vi.fn();
    const { container } = renderSlider({ onScrubChange, onScrubCommit });
    const root = container.querySelector<HTMLElement>('[data-slot="slider-input"]')!;
    setSliderWidth(root);

    fireSliderPointerEvent(root, 'pointerdown', { clientX: 10, pointerId: 1 });
    fireSliderPointerEvent(root, 'pointermove', { clientX: 13, pointerId: 1 });
    expect(onScrubChange).not.toHaveBeenCalled();

    fireSliderPointerEvent(root, 'pointermove', { clientX: 24, pointerId: 1 });
    fireSliderPointerEvent(root, 'pointerup', { clientX: 24, pointerId: 1 });

    expect(onScrubChange).toHaveBeenLastCalledWith(64);
    expect(onScrubCommit).toHaveBeenCalledOnce();
    expect(onScrubCommit).toHaveBeenCalledWith(64);
  });

  it('supports a scrub beginning at clientX zero, min-anchored snapping, and range clamping', () => {
    const onScrubChange = vi.fn();
    const { container } = renderSlider({
      value: 0.05,
      min: 0.05,
      max: 1.05,
      step: 0.1,
      onScrubChange,
    });
    const root = container.querySelector<HTMLElement>('[data-slot="slider-input"]')!;
    setSliderWidth(root);

    scrub(root, { startX: 0, endX: 16 });
    expect(onScrubChange).toHaveBeenLastCalledWith(0.25);

    fireSliderPointerEvent(root, 'pointermove', { clientX: 200, pointerId: 1 });
    expect(onScrubChange).toHaveBeenLastCalledWith(1.05);
  });

  it('keeps repeated exponent-step scrubs finite, monotonic, and on-grid', () => {
    const onScrubChange = vi.fn<(value: number) => void>();
    const { container } = renderSlider({
      value: 0,
      min: -0.000001,
      max: 0.000001,
      step: 0.0000001,
      stepBase: 0,
      onScrubChange,
    });
    const root = container.querySelector<HTMLElement>('[data-slot="slider-input"]')!;
    setSliderWidth(root);

    scrub(root, { startX: 0, endX: 10 });
    fireSliderPointerEvent(root, 'pointermove', { clientX: 20, pointerId: 1 });

    expect(onScrubChange.mock.calls.map(([value]) => value)).toEqual([0.0000002, 0.0000004]);
    expect(onScrubChange.mock.calls.every(([value]) => Number.isFinite(value))).toBe(true);
  });

  it('should report a scrubbed value only when it differs from the last one reported', () => {
    const onScrubChange = vi.fn<(value: number) => void>();
    const onScrubCommit = vi.fn();
    const { container } = renderSlider({ onScrubChange, onScrubCommit });
    const root = container.querySelector<HTMLElement>('[data-slot="slider-input"]')!;
    setSliderWidth(root);

    fireSliderPointerEvent(root, 'pointerdown', { clientX: 0, pointerId: 1 });
    fireSliderPointerEvent(root, 'pointermove', { clientX: 10, pointerId: 1 });
    // Still within the step that 60 snaps to.
    fireSliderPointerEvent(root, 'pointermove', { clientX: 10.4, pointerId: 1 });
    fireSliderPointerEvent(root, 'pointermove', { clientX: 11, pointerId: 1 });
    fireSliderPointerEvent(root, 'pointermove', { clientX: 10, pointerId: 1 });
    // Past the maximum, twice: both clamp to 100.
    fireSliderPointerEvent(root, 'pointermove', { clientX: 80, pointerId: 1 });
    fireSliderPointerEvent(root, 'pointermove', { clientX: 90, pointerId: 1 });
    fireSliderPointerEvent(root, 'pointerup', { clientX: 90, pointerId: 1 });

    expect(onScrubChange.mock.calls.map(([value]) => value)).toEqual([60, 61, 60, 100]);
    expect(onScrubCommit).toHaveBeenCalledExactlyOnceWith(100);
  });

  it('should report nothing while a scrub stays on its starting value, and still commit it', () => {
    const onScrubChange = vi.fn();
    const onScrubCommit = vi.fn();
    const { container } = renderSlider({ step: 10, onScrubChange, onScrubCommit });
    const root = container.querySelector<HTMLElement>('[data-slot="slider-input"]')!;
    setSliderWidth(root);

    fireSliderPointerEvent(root, 'pointerdown', { clientX: 20, pointerId: 1 });
    // Past the drag threshold, but 54 snaps back to the starting 50.
    fireSliderPointerEvent(root, 'pointermove', { clientX: 24, pointerId: 1 });
    fireSliderPointerEvent(root, 'pointerup', { clientX: 24, pointerId: 1 });

    expect(onScrubChange).not.toHaveBeenCalled();
    expect(onScrubCommit).toHaveBeenCalledExactlyOnceWith(50);
  });

  it('ignores non-initiating pointers', () => {
    const onScrubChange = vi.fn();
    const onScrubCommit = vi.fn();
    const { container } = renderSlider({ onScrubChange, onScrubCommit });
    const root = container.querySelector<HTMLElement>('[data-slot="slider-input"]')!;
    setSliderWidth(root);

    fireSliderPointerEvent(root, 'pointerdown', { clientX: 0, pointerId: 1 });
    fireSliderPointerEvent(root, 'pointermove', { clientX: 40, pointerId: 2 });
    fireSliderPointerEvent(root, 'pointerup', { clientX: 40, pointerId: 2 });

    expect(onScrubChange).not.toHaveBeenCalled();
    expect(onScrubCommit).not.toHaveBeenCalled();
  });

  it('cancels the scrub and clears interaction on pointer cancel', () => {
    const onScrubChange = vi.fn();
    const onScrubCommit = vi.fn();
    const onScrubCancel = vi.fn();
    const { container } = renderSlider({
      onScrubChange,
      onScrubCommit,
      onScrubCancel,
    });
    const root = container.querySelector<HTMLElement>('[data-slot="slider-input"]')!;
    setSliderWidth(root);

    scrub(root, { startX: 0, endX: 25 });
    fireSliderPointerEvent(root, 'pointercancel', {
      clientX: 25,
      pointerId: 1,
    });
    fireSliderPointerEvent(root, 'pointermove', { clientX: 50, pointerId: 1 });

    expect(onScrubChange).toHaveBeenCalledOnce();
    expect(onScrubCommit).not.toHaveBeenCalled();
    expect(onScrubCancel).toHaveBeenCalledOnce();
  });

  it('steps and clamps Arrow keys without leaking consumed keys to a parent', () => {
    const onInputCommit = vi.fn();
    const onParentKeyDown = vi.fn();
    render(
      <div onKeyDown={onParentKeyDown}>
        <SliderInput {...defaultProperties} value={99} onInputCommit={onInputCommit} />
      </div>,
    );
    const input = screen.getByRole('spinbutton', { name: 'Amount' });
    act(() => {
      input.focus();
    });

    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(onInputCommit).toHaveBeenLastCalledWith(100);
    expect(onParentKeyDown).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: 'a' });
    expect(onParentKeyDown).toHaveBeenCalledOnce();
  });

  it('disables editing, scrubbing, keyboard mutation, and callbacks', async () => {
    const user = userEvent.setup();
    const onScrubChange = vi.fn();
    const onInputChange = vi.fn();
    const onInputCommit = vi.fn();
    const { container } = renderSlider({
      disabled: true,
      onScrubChange,
      onInputChange,
      onInputCommit,
    });
    const root = container.querySelector<HTMLElement>('[data-slot="slider-input"]')!;
    const input = screen.getByRole('spinbutton', { name: 'Amount' });
    setSliderWidth(root);

    scrub(root);
    fireSliderPointerEvent(root, 'pointerup', { clientX: 25, pointerId: 1 });
    await user.type(input, '2');
    fireEvent.keyDown(input, { key: 'ArrowUp' });

    expect(input).toBeDisabled();
    expect(input).not.toHaveFocus();
    expect(onScrubChange).not.toHaveBeenCalled();
    expect(onInputChange).not.toHaveBeenCalled();
    expect(onInputCommit).not.toHaveBeenCalled();
  });
});
