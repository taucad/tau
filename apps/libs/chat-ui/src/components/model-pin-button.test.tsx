import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { ModelPinButton, modelPinRowClass } from '#components/model-pin-button.js';

/** A row as both callers draw it: the row marker, and an unpinned pin that the row reveals. */
function Row(): React.JSX.Element {
  return (
    <TooltipProvider>
      <div data-testid='row' className={modelPinRowClass}>
        <ModelPinButton
          name='GPT'
          isOn={false}
          className='opacity-(--model-pin-reached-opacity,0)'
          onToggle={() => undefined}
        />
      </div>
    </TooltipProvider>
  );
}

describe('ModelPinButton in its row (S1, I7)', () => {
  it('should mark the row as the pin’s group and let the row, not the pin, test for keyboard focus', () => {
    render(<Row />);
    const row = screen.getByTestId('row');
    expect(row).toHaveClass(
      'group/row',
      'has-focus-visible:[--model-pin-reached-color:var(--color-neutral)]',
      'has-focus-visible:[--model-pin-reached-opacity:1]',
    );
  });

  it('should take its reached colour and reveal from the row’s properties, with no `group-has-*` rule of its own', () => {
    render(<Row />);
    const pin = screen.getByRole('button', { name: 'Pin GPT' });
    expect(pin).toHaveClass(
      'text-(--model-pin-reached-color,var(--color-border))',
      'opacity-(--model-pin-reached-opacity,0)',
    );
    expect(pin.className).not.toMatch(/(?:^|\s)(?:\S+:)?group-has-/u);
  });
});
