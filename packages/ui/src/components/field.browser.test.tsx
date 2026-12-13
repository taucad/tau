import '#components/select.browser.css';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel } from '#components/field.js';

/* Characterization (app styling performance, S1): a checkbox or radio beside a field's content drops 1px to its first
   line, and a description in a field that holds a horizontal field balances its lines. */

afterEach(() => {
  cleanup();
});

beforeEach(async () => {
  await page.viewport(1280, 800);
});

const marginTop = (element: Element): string => getComputedStyle(element).marginTop;

function Control({ role }: { readonly role: 'checkbox' | 'radio' }): React.JSX.Element {
  return <button type='button' role={role} aria-checked='false' aria-label='Control' className='size-4' />;
}

describe('Field control offset beside its content (characterization)', () => {
  it.each(['checkbox', 'radio'] as const)(
    'drops a %s 1px beside field content in a horizontal field, in either tree order',
    (role) => {
      for (const isControlFirst of [true, false]) {
        render(
          <Field orientation='horizontal'>
            {isControlFirst ? <Control role={role} /> : undefined}
            <FieldContent>
              <FieldLabel>Label</FieldLabel>
            </FieldContent>
            {isControlFirst ? undefined : <Control role={role} />}
          </Field>,
        );
        expect(marginTop(screen.getByRole(role))).toBe('1px');
        cleanup();
      }
    },
  );

  it.each(['checkbox', 'radio'] as const)('keeps a %s flush beside a bare label', (role) => {
    render(
      <Field orientation='horizontal'>
        <Control role={role} />
        <FieldLabel>Label</FieldLabel>
      </Field>,
    );
    expect(marginTop(screen.getByRole(role))).toBe('0px');
  });

  it.each([
    { width: 600, value: '1px' },
    { width: 300, value: '0px' },
  ])('drops a responsive field’s checkbox by $value in a $width px field group', ({ width, value }) => {
    render(
      <div style={{ width }}>
        <FieldGroup>
          <Field orientation='responsive'>
            <FieldContent>
              <FieldLabel>Label</FieldLabel>
            </FieldContent>
            <Control role='checkbox' />
          </Field>
        </FieldGroup>
      </div>,
    );
    expect(marginTop(screen.getByRole('checkbox'))).toBe(value);
  });
});

describe('FieldDescription line balance (characterization)', () => {
  const wrapStyle = (element: Element): string => getComputedStyle(element).getPropertyValue('text-wrap-style');

  it('balances a description in a field that holds a horizontal field', () => {
    render(
      <Field>
        <FieldDescription>Outer description</FieldDescription>
        <Field orientation='horizontal'>
          <FieldLabel>Inner</FieldLabel>
        </Field>
      </Field>,
    );
    expect(wrapStyle(screen.getByText('Outer description'))).toBe('balance');
  });

  it('balances a description nested anywhere under such a field', () => {
    render(
      <Field>
        <Field orientation='horizontal'>
          <FieldContent>
            <FieldDescription>Inner description</FieldDescription>
          </FieldContent>
        </Field>
      </Field>,
    );
    expect(wrapStyle(screen.getByText('Inner description'))).toBe('balance');
  });

  it.each(['vertical', 'horizontal'] as const)(
    'inherits the wrap of its surroundings in a lone %s field',
    (orientation) => {
      render(
        <div style={{ textWrapStyle: 'pretty' }}>
          <Field orientation={orientation}>
            <FieldContent>
              <FieldDescription>Lone description</FieldDescription>
            </FieldContent>
          </Field>
        </div>,
      );
      expect(wrapStyle(screen.getByText('Lone description'))).toBe('pretty');
    },
  );
});
