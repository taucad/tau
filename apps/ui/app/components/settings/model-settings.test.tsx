import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { ModelSettings as Settings } from '#components/settings/model-settings.js';
import { settingsNeedConnectionCopy } from '#lib/offline-copy.js';
import { SettingsHeaderEndProvider, SettingsSheetHeader } from '#components/settings/settings-header.js';
import { useState } from 'react';

/** The phone Settings header around the page, as `SettingsSurface` draws it. */
function PhoneModelSettings(): React.JSX.Element {
  const [slot, setSlot] = useState<HTMLElement>();
  return (
    <TooltipProvider>
      <SettingsSheetHeader
        close={() => undefined}
        endSlotRef={(element) => {
          setSlot(element ?? undefined);
        }}
      >
        Models
      </SettingsSheetHeader>
      <SettingsHeaderEndProvider value={slot}>
        <Settings />
      </SettingsHeaderEndProvider>
    </TooltipProvider>
  );
}

const manyModels = (count: number): unknown[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `model-${index}`,
    name: `Model ${index}`,
    provider: { name: 'Provider' },
    details: { family: 'openai' },
  }));

/* The pin's tooltip needs the provider the app root supplies. */
function ModelSettings(): React.JSX.Element {
  return (
    <TooltipProvider>
      <Settings />
    </TooltipProvider>
  );
}

const mockState = vi.hoisted(() => {
  const overrides: Record<string, boolean> = {};
  return {
    models: {
      data: [] as unknown[],
      isLoading: false,
      recommendedModels: [] as unknown[],
      overrides,
      isAvailable: () => true,
      setAvailable: vi.fn(),
      resetAvailability: vi.fn(),
      isPinningEnabled: true,
      isPinned: () => false,
      setPinned: vi.fn(),
    },
  };
});

vi.mock('#hooks/use-models.js', () => ({ useModels: () => mockState.models }));

const model = {
  id: 'gpt',
  name: 'GPT',
  provider: { name: 'OpenAI' },
  details: { family: 'openai' },
};

describe('ModelSettings', () => {
  beforeEach(() => {
    mockState.models = {
      ...mockState.models,
      data: [],
      isLoading: false,
      recommendedModels: [],
      overrides: {},
      setAvailable: vi.fn(),
      resetAvailability: vi.fn(),
      isPinningEnabled: true,
      setPinned: vi.fn(),
    };
  });

  it('should show a loading state while the catalog loads', () => {
    mockState.models = { ...mockState.models, isLoading: true };
    render(<ModelSettings />);

    expect(screen.getByText('Loading models')).toBeInTheDocument();
  });

  it('should offer the full catalog when no model is recommended', () => {
    mockState.models = { ...mockState.models, data: [model] };
    render(<ModelSettings />);

    expect(screen.getByText('No recommended models')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'View all models' }));
    expect(screen.getByText('GPT')).toBeInTheDocument();
  });

  it('should offer to clear a search that matches nothing', () => {
    mockState.models = { ...mockState.models, data: [model], recommendedModels: [model] };
    render(<ModelSettings />);

    fireEvent.change(screen.getByLabelText('Search models'), { target: { value: 'claude' } });
    const emptyState = screen.getByText('No models match “claude”').closest('[data-slot="panel-empty-state"]');
    fireEvent.click(within(emptyState as HTMLElement).getByRole('button', { name: 'Clear search' }));
    expect(screen.getByText('GPT')).toBeInTheDocument();
  });

  it('should pin a model without flipping its switch', () => {
    mockState.models = { ...mockState.models, data: [model], recommendedModels: [model] };
    render(<ModelSettings />);

    const pin = screen.getByRole('button', { name: 'Pin GPT' });
    expect(pin).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(pin);
    expect(mockState.models.setPinned).toHaveBeenCalledWith(model, true);
    expect(mockState.models.setAvailable).not.toHaveBeenCalled();
  });

  it('should offer no pin while the pinning flag is off', () => {
    mockState.models = { ...mockState.models, data: [model], recommendedModels: [model], isPinningEnabled: false };
    render(<ModelSettings />);

    expect(screen.getByText('GPT')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Pin GPT' })).toBeNull();
  });

  it('should offer a reset only once a model has been toggled', () => {
    mockState.models = { ...mockState.models, data: [model], recommendedModels: [model] };
    const { rerender } = render(<ModelSettings />);
    expect(screen.queryByRole('button', { name: 'Reset to recommended' })).toBeNull();

    mockState.models = { ...mockState.models, overrides: { gpt: false } };
    rerender(<ModelSettings />);
    fireEvent.click(screen.getByRole('button', { name: 'Reset to recommended' }));
    expect(mockState.models.resetAvailability).toHaveBeenCalledOnce();
  });

  describe('offline', () => {
    beforeEach(() => {
      vi.stubGlobal('navigator', { ...globalThis.navigator, onLine: false });
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('should keep the catalog the shell carries usable, since every choice saves on this device', () => {
      mockState.models = { ...mockState.models, data: [model], recommendedModels: [model] };
      render(<ModelSettings />);

      expect(screen.queryByText(settingsNeedConnectionCopy[1])).toBeNull();
      fireEvent.click(screen.getByRole('switch', { name: 'GPT' }));
      expect(mockState.models.setAvailable).toHaveBeenCalledWith(model, expect.any(Boolean));
    });

    it('should say it is offline when there is no catalog to choose from', () => {
      render(<ModelSettings />);

      expect(screen.getByRole('status')).toHaveTextContent(settingsNeedConnectionCopy.join(''));
      expect(screen.queryByLabelText('Search models')).toBeNull();
    });
  });

  describe('under the phone Settings header (OP92)', () => {
    it('should draw no search field or magnifier with 8 or fewer searchable rows', () => {
      const models = manyModels(5);
      mockState.models = { ...mockState.models, data: models, recommendedModels: models };
      render(<PhoneModelSettings />);

      expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Search models' })).not.toBeInTheDocument();
    });

    it('should put a magnifier in the header above 8 searchable rows, opening a focused field that filters', async () => {
      const models = manyModels(9);
      mockState.models = { ...mockState.models, data: models, recommendedModels: models };
      render(<PhoneModelSettings />);

      expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
      const magnifier = await screen.findByRole('button', { name: 'Search models' });
      expect(magnifier.closest('header')).not.toBeNull();
      fireEvent.click(magnifier);

      const field = screen.getByRole('searchbox', { name: 'Search models' });
      expect(field).toHaveFocus();
      fireEvent.change(field, { target: { value: 'Model 3' } });
      expect(screen.getByText('Model 3')).toBeInTheDocument();
      expect(screen.queryByText('Model 4')).not.toBeInTheDocument();
    });
  });
});
