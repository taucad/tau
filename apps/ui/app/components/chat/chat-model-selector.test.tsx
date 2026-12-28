// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { Model, ResolvedModel } from '#hooks/use-models.js';
import { resolveKernel } from '@taucad/types/constants';
import { modelRouteIdSchema } from '@taucad/project-core/model-route-id';
import type { ChatComposerContextValue } from '#hooks/active-chat-provider.js';

// The chat model selector reads AND writes through the unified composer
// context (`useChatComposer().model`). The active provider's strategy
// (composer-only → cookie; session-backed → chat row + cookie dual-write)
// decides whether the patch hits the chat row. Tests here lock the
// component's contract: it must never touch raw cookie state directly,
// even when the composer's `setActiveModel` is invoked.

const stubModel: ResolvedModel = {
  id: 'cookie-model',
  name: 'Cookie Model',
  family: 'gpt',
  provider: { id: 'openai', name: 'OpenAI' },
  isResolved: true,
  isNamePending: false,
};

const chatModelState: { current: ResolvedModel } = { current: stubModel };
const setActiveModel = vi.fn();
const setSelectedModelId = vi.fn();

const useChatComposerMock = vi.fn(
  (): ChatComposerContextValue =>
    ({
      draftActorRef: { send: vi.fn() },
      model: {
        modelId: chatModelState.current.id,
        model: chatModelState.current,
        setActiveModel,
      },
      kernel: {
        kernelId: 'openscad',
        kernel: resolveKernel('openscad'),
        setActiveKernel: vi.fn(),
        preference: 'openscad',
        setActivePreference: vi.fn(),
      },
      status: 'ready',
      stop: () => undefined,
      contextUsage: undefined,
      session: undefined,
    }) as unknown as ChatComposerContextValue,
);

vi.mock('#hooks/active-chat-provider.js', () => ({
  useChatComposer: () => useChatComposerMock(),
}));

const openSettingsDialogMock = vi.hoisted(() => vi.fn());
vi.mock('#hooks/use-settings-dialog.js', () => ({
  useSettingsDialog: () => ({ isOpen: false, section: 'general', open: openSettingsDialogMock, close: vi.fn() }),
}));

// `details.cost` is required by the catalog schema; the hover card renders it.
const stubCost = { inputTokens: 1, outputTokens: 1, cacheReadTokens: 1, cacheWriteTokens: 1 };

const modelCatalogue: Model[] = [
  {
    id: 'cookie-model',
    name: 'Cookie Model',
    description: '',
    providerKind: 'tau-hosted',
    provider: { id: 'openai', name: 'OpenAI' },
    details: { cost: stubCost, family: 'gpt' },
  } as unknown as Model,
  {
    id: 'next-model',
    name: 'Next Model',
    description: '',
    providerKind: 'tau-hosted',
    provider: { id: 'openai', name: 'OpenAI' },
    details: { cost: stubCost, family: 'gpt' },
  } as unknown as Model,
  {
    id: 'chat-local-model',
    name: 'Chat Local Model',
    description: '',
    providerKind: 'tau-hosted',
    provider: { id: 'openai', name: 'OpenAI' },
    details: { cost: stubCost, family: 'gpt' },
  } as unknown as Model,
  {
    id: 'xai-grok-4.6',
    name: 'Grok 4.6',
    description: '',
    providerKind: 'tau-hosted',
    provider: { id: 'xai', name: 'xAI' },
    details: { cost: stubCost, family: 'grok' },
  } as unknown as Model,
  {
    id: 'openai-gpt-6.2-astra',
    name: 'Astra',
    description: '',
    providerKind: 'tau-hosted',
    provider: { id: 'openai', name: 'OpenAI' },
    details: { cost: { ...stubCost, outputTokens: 50 }, family: 'gpt' },
  } as unknown as Model,
  {
    id: 'anthropic-claude-sonnet-5',
    name: 'Sonnet 5',
    description: '',
    providerKind: 'tau-hosted',
    provider: { id: 'anthropic', name: 'Anthropic' },
    details: { cost: { ...stubCost, outputTokens: 10 }, family: 'claude' },
  } as unknown as Model,
  {
    id: 'together-kimi-k3',
    name: 'Kimi K3',
    description: '',
    providerKind: 'tau-hosted',
    provider: { id: 'together', name: 'Together AI' },
    details: { cost: stubCost, family: 'kimi' },
  } as unknown as Model,
];

// The selector must NOT read selectedModel/setSelectedModelId from
// useModels anymore — only the catalogue. A getter-trap on those keys
// makes any regression fail loudly with a clear message.
const trappedKeys = new Set(['selectedModel', 'selectedModelId', 'setSelectedModelId']);
const useModelsBacking: { data: Model[]; availableModels: Model[] } = {
  data: modelCatalogue,
  availableModels: modelCatalogue,
};
vi.mock('#hooks/use-models.js', () => ({
  useModels: () =>
    new Proxy(useModelsBacking, {
      get(target, key) {
        if (typeof key === 'string' && trappedKeys.has(key)) {
          throw new Error(
            `chat-model-selector should no longer read \`${key}\` from useModels — switch to useChatComposer().model`,
          );
        }
        // oxlint-disable-next-line @typescript-eslint/no-unsafe-return -- proxy passthrough on a typed backing object
        return Reflect.get(target, key);
      },
    }),
}));

// Capture the props passed to ComboBoxResponsive so we can drive its
// onSelect callback in tests without rendering a real popover.
const capturedComboBox: {
  groupedItems?: Array<{ name: string; items: Model[] }>;
  onSelect?: (id: string) => void;
  renderLabel?: (item: Model, selectedItem?: Model) => React.ReactNode;
  value?: unknown;
  actions?: ReadonlyArray<{ id: string; actions: ReadonlyArray<{ label: string; onSelect: () => void }> }>;
} = {};
vi.mock('@taucad/ui/components/combobox-responsive', () => ({
  ComboBoxResponsive: (properties: {
    readonly groupedItems?: Array<{ name: string; items: Model[] }>;
    readonly onSelect?: (id: string) => void;
    readonly renderLabel?: (item: Model, selectedItem?: Model) => React.ReactNode;
    readonly value?: unknown;
    readonly actions?: ReadonlyArray<{ id: string; actions: ReadonlyArray<{ label: string; onSelect: () => void }> }>;
    readonly children?: React.ReactNode;
  }): React.JSX.Element => {
    capturedComboBox.actions = properties.actions;
    capturedComboBox.groupedItems = properties.groupedItems;
    capturedComboBox.onSelect = properties.onSelect;
    capturedComboBox.renderLabel = properties.renderLabel;
    capturedComboBox.value = properties.value;
    return <div data-testid='combobox'>{properties.children}</div>;
  },
}));

vi.mock('@taucad/ui-kit/icons/svg-icon', () => ({
  SvgIcon: ({ id }: { readonly id?: string }) => <span data-testid='svg-icon'>{id}</span>,
}));

vi.mock('@taucad/ui/components/badge', () => ({
  Badge: ({ children }: { readonly children: React.ReactNode }) => <span>{children}</span>,
}));

vi.mock('@taucad/ui/components/hover-card', () => ({
  HoverCard: ({ children }: { readonly children: React.ReactNode }) => <div>{children}</div>,
  HoverCardTrigger: ({ children }: { readonly children: React.ReactNode }) => <div>{children}</div>,
  HoverCardContent: ({ children }: { readonly children: React.ReactNode }) => <div>{children}</div>,
}));

const { ChatModelSelector } = await import('#components/chat/chat-model-selector.funded.js');

function renderSelector(onSelect?: (id: string) => void) {
  return render(
    <ChatModelSelector onSelect={onSelect}>
      {({ selectedModel }) => <span data-testid='child'>{selectedModel.id}</span>}
    </ChatModelSelector>,
  );
}

describe('ChatModelSelector — chat-scoped read + dual-write', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    chatModelState.current = stubModel;
    capturedComboBox.onSelect = undefined;
    capturedComboBox.renderLabel = undefined;
    capturedComboBox.value = undefined;
  });

  it('renders the selected model from useChatComposer().model (not useModels)', () => {
    renderSelector();
    expect(useChatComposerMock).toHaveBeenCalled();
    expect((capturedComboBox.value as Model | undefined)?.id).toBe('cookie-model');
  });

  it('reflects the chat-local active model when it diverges from the cookie default', () => {
    const chatLocal: ResolvedModel = {
      id: 'chat-local-model',
      name: 'Chat Local Model',
      family: 'gpt',
      provider: { id: 'openai', name: 'OpenAI' },
      isResolved: true,
      isNamePending: false,
    };
    chatModelState.current = chatLocal;

    renderSelector();
    expect((capturedComboBox.value as Model | undefined)?.id).toBe('chat-local-model');
  });

  it('routes the picked model id through setActiveModel (dual-write to chat + cookie)', () => {
    const onSelect = vi.fn();
    renderSelector(onSelect);

    capturedComboBox.onSelect?.('next-model');

    expect(setActiveModel).toHaveBeenCalledTimes(1);
    expect(setActiveModel).toHaveBeenCalledWith('next-model');
    expect(onSelect).toHaveBeenCalledWith('next-model');
    // The selector must NOT call the raw cookie setter directly anymore —
    // dual-write happens inside the provider's strategy.
    expect(setSelectedModelId).not.toHaveBeenCalled();
  });

  it('ignores selections that do not resolve to a known model id', () => {
    renderSelector();
    capturedComboBox.onSelect?.('does-not-exist');
    expect(setActiveModel).not.toHaveBeenCalled();
  });

  it('renders the Grok family icon for xAI models', () => {
    renderSelector();
    const grok = capturedComboBox.groupedItems
      ?.flatMap((group) => group.items)
      .find((model) => model.id === modelRouteIdSchema.parse('xai-grok-4.6'));

    if (!grok) {
      throw new Error('Expected Grok model in selector items');
    }
    const label = capturedComboBox.renderLabel?.(grok, undefined);
    if (!label) {
      throw new Error('Expected Grok model label renderer output');
    }
    render(label);

    expect(screen.getAllByTestId('svg-icon').map((icon) => icon.textContent)).toContain('grok');
  });

  it('renders the Kimi family icon for Together models', () => {
    renderSelector();
    const kimi = capturedComboBox.groupedItems
      ?.flatMap((group) => group.items)
      .find((model) => model.id === modelRouteIdSchema.parse('together-kimi-k3'));

    if (!kimi) {
      throw new Error('Expected Kimi model in selector items');
    }
    const label = capturedComboBox.renderLabel?.(kimi, undefined);
    if (!label) {
      throw new Error('Expected Kimi model label renderer output');
    }
    render(label);

    expect(screen.getAllByTestId('svg-icon').map((icon) => icon.textContent)).toContain('kimi');
  });
});

describe('ChatModelSelector — groups', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    chatModelState.current = stubModel;
  });

  const renderLabelFor = (modelId: string): void => {
    renderSelector();
    const model = capturedComboBox.groupedItems?.flatMap((group) => group.items).find((item) => item.id === modelId);
    if (!model) {
      throw new Error(`Expected ${modelId} in selector items`);
    }
    const label = capturedComboBox.renderLabel?.(model, undefined);
    if (!label) {
      throw new Error(`Expected a label renderer for ${modelId}`);
    }
    render(label);
  };

  it('groups as the agent sheet does: by maker, in catalog order', () => {
    renderSelector();

    expect(capturedComboBox.groupedItems?.map((group) => group.name)).toEqual([
      'OpenAI',
      'xAI',
      'Anthropic',
      'Moonshot AI',
    ]);
    const groupOf = (modelId: string): string | undefined =>
      capturedComboBox.groupedItems?.find((group) => group.items.some((item) => item.id === modelId))?.name;
    expect(groupOf('anthropic-claude-sonnet-5')).toBe('Anthropic');
    expect(groupOf('openai-gpt-6.2-astra')).toBe('OpenAI');
  });

  it('shows no credit estimate on any row (operator ruling, 2026-09-23)', () => {
    renderLabelFor('openai-gpt-6.2-astra');

    expect(screen.queryByText(/credits/i)).not.toBeInTheDocument();
  });
});

describe('ChatModelSelector — actions', () => {
  it('offers Add models as the list’s own action, opening the models settings', () => {
    renderSelector();

    const actions = capturedComboBox.actions?.flatMap((group) => group.actions) ?? [];
    expect(actions.map((action) => action.label)).toEqual(['Add models']);
    actions[0]?.onSelect();
    expect(openSettingsDialogMock).toHaveBeenCalledWith('models');
  });
});
