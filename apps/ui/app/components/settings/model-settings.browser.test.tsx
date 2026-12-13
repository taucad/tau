import '#styles/global.css';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { ModelPinButton, modelPinRowClass } from '@taucad/chat-ui/components/model-pin-button';
import { ModelSettings } from '#components/settings/model-settings.js';

const model = { id: 'gpt', name: 'GPT', provider: { name: 'OpenAI' }, details: { family: 'openai' } };

vi.mock('#hooks/use-models.js', () => ({
  useModels: () => ({
    data: [model],
    isLoading: false,
    recommendedModels: [model],
    overrides: {},
    isAvailable: () => true,
    setAvailable: () => undefined,
    resetAvailability: () => undefined,
    isPinningEnabled: true,
    isPinned: () => false,
    setPinned: () => undefined,
  }),
}));

/** The computed colour a theme text utility resolves to here. */
const colourOf = (className: string): string => {
  const probe = document.createElement('span');
  probe.className = className;
  document.body.append(probe);
  const { color } = getComputedStyle(probe);
  probe.remove();
  return color;
};

describe('a Models settings row’s pin under keyboard focus (S1, I7)', () => {
  afterEach(() => {
    cleanup();
  });

  it('should keep an unpinned row’s pin hidden and quiet at rest', () => {
    render(
      <TooltipProvider>
        <ModelSettings />
      </TooltipProvider>,
    );
    const pin = screen.getByRole('button', { name: 'Pin GPT' });
    expect(getComputedStyle(pin).opacity).toBe('0');
    expect(getComputedStyle(pin).color).toBe(colourOf('text-border'));
  });

  it('should reveal the pin in the neutral grey while the row’s switch has keyboard focus', () => {
    render(
      <TooltipProvider>
        <ModelSettings />
      </TooltipProvider>,
    );
    const toggle = screen.getByRole('switch');
    toggle.focus();
    expect(toggle.matches(':focus-visible')).toBe(true);
    const pin = screen.getByRole('button', { name: 'Pin GPT' });
    expect(getComputedStyle(pin).opacity).toBe('1');
    expect(getComputedStyle(pin).color).toBe(colourOf('text-neutral'));
  });
});

describe('a pinned model row of the agent sheet under keyboard focus (S1, I7)', () => {
  afterEach(() => {
    cleanup();
  });

  it('should colour the always-drawn pin of a pinned row neutral while the row holds keyboard focus', () => {
    render(
      <TooltipProvider>
        <div className={modelPinRowClass}>
          <button type='button'>Choose GPT</button>
          <ModelPinButton name='GPT' isOn tabIndex={-1} onToggle={() => undefined} />
        </div>
      </TooltipProvider>,
    );
    const pin = screen.getByRole('button', { name: 'Pin GPT' });
    expect(getComputedStyle(pin).color).toBe(colourOf('text-border'));
    screen.getByRole('button', { name: 'Choose GPT' }).focus();
    expect(getComputedStyle(pin).color).toBe(colourOf('text-neutral'));
  });
});
