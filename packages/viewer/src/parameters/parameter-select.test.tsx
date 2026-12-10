// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { ParameterSelect, parameterFieldDensityClass } from '#parameters/parameter-select.jsx';

it('shows grouped material options with shaded swatches and keeps the text accessible', async () => {
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.hasPointerCapture = vi.fn(() => false);
  Element.prototype.setPointerCapture = vi.fn();
  const onChange = vi.fn();
  const user = userEvent.setup();
  render(
    <ParameterSelect
      label='Material'
      value='red'
      groups={[
        {
          label: 'Your presets',
          options: [{ value: 'red', label: 'A4 · PETG', secondary: '18 %', swatch: '#CC3311' }],
        },
        {
          label: 'System presets',
          options: [{ value: 'blue', label: 'A3 · PLA', secondary: '95 %', swatch: '#1133CC' }],
        },
      ]}
      onChange={onChange}
    />,
  );

  const trigger = screen.getByRole('combobox', { name: 'Material' });
  expect(trigger.textContent).toContain('A4 · PETG');
  await user.click(trigger);
  const group = screen.getByRole('group', { name: 'System presets' });
  const option = within(group).getByRole('option', { name: /A3 · PLA 95 %/u });
  const swatch = option.querySelector('[data-slot="material-swatch"]');
  expect(swatch?.getAttribute('aria-hidden')).toBe('true');
  expect(swatch?.classList.contains('rounded-full')).toBe(true);
  await user.keyboard('{ArrowDown}{Enter}');
  expect(onChange).toHaveBeenCalledExactlyOnceWith('blue');
});

it('sets the parameter field height for a mouse, a phone and a touch tablet in one class', () => {
  const classes = parameterFieldDensityClass.split(' ');
  // 24px with a mouse, 36px (`--control-size`) on a phone, 28px on a touch tablet (compact touch, Rule 10).
  expect(classes).toEqual(
    expect.arrayContaining([
      '[--param-field-h:1.5rem]',
      'max-md:pointer-coarse:[--param-field-h:var(--control-size)]',
      'md:pointer-coarse:[--param-field-h:1.75rem]',
      'pointer-coarse:[&_input]:text-base',
    ]),
  );
});
