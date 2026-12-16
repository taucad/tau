// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { agentHostIdSchema, desktopAgentHostId } from '@taucad/project-core/agent-host-id';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Drawer, DrawerContent, DrawerTitle } from '@taucad/ui/components/drawer';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import type { ExternalAgentDescriptor } from '@taucad/agent-host/wire';
import type { Model, ResolvedModel } from '#hooks/use-models.js';
import type { ChatComposerContextValue } from '#hooks/active-chat-provider.js';
import type { AgentHostPlacementTarget } from '#lib/agent-host-placement.js';
import type { AgentConfig } from '#components/chat/use-agent-config.js';

/* The cmdk list scrolls the highlighted row into view; jsdom has no layout. */
Element.prototype.scrollIntoView = vi.fn();

const viewport = vi.hoisted(() => ({ isMobile: false }));
vi.mock('@taucad/ui/hooks/use-mobile', () => ({ useIsMobile: () => viewport.isMobile }));

const cost = { inputTokens: 5, outputTokens: 25, cacheReadTokens: 0, cacheWriteTokens: 0 };
const fable = {
  id: 'anthropic-claude-fable-5.1',
  providerKind: 'tau-hosted',
  name: 'Fable 5.1',
  provider: { id: 'anthropic', name: 'Anthropic' },
  details: { family: 'claude', cost, contextWindow: 1_000_000 },
  configuration: { streaming: true, thinking: { type: 'adaptive' }, outputConfig: { effort: 'high' } },
  support: { reasoning: { levels: ['low', 'medium', 'high', 'xhigh'] } },
} as unknown as Model;
const haiku = {
  id: 'anthropic-claude-haiku-5.5',
  providerKind: 'tau-hosted',
  name: 'Haiku 5.5',
  provider: { id: 'anthropic', name: 'Anthropic' },
  details: { family: 'claude', cost: { ...cost, outputTokens: 5 }, contextWindow: 200_000 },
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Anthropic wire key
  configuration: { streaming: true, thinking: { type: 'enabled', budget_tokens: 4000 } },
} as unknown as Model;
const catalog = [haiku, fable];

const resolved = (model: Model): ResolvedModel => ({
  id: model.id,
  name: model.name,
  family: model.details.family,
  provider: model.provider,
  isResolved: true,
  isNamePending: false,
  model,
});

const state: {
  execution: ChatComposerContextValue['execution']['execution'];
  model: Model;
  effort: ChatComposerContextValue['model']['effort'];
  placements: readonly AgentHostPlacementTarget[];
  canSelectExecution: boolean;
  /** The catalog has not named the model yet. */
  isNamePending: boolean;
} = {
  execution: { kind: 'tau', model: fable.id },
  model: fable,
  effort: 'high',
  placements: [],
  canSelectExecution: true,
  isNamePending: false,
};

const pending = (id: string): ResolvedModel => ({
  id,
  name: id,
  family: 'unknown',
  provider: { id: 'unknown', name: 'Unknown' },
  isResolved: false,
  isNamePending: true,
});
const setActiveModel = vi.fn();
const setActiveEffort = vi.fn();
const setActiveExecution = vi.fn();

vi.mock('#hooks/active-chat-provider.js', () => ({
  useChatComposer: () => ({
    model: {
      modelId: state.model.id,
      model: state.isNamePending ? pending(state.model.id) : resolved(state.model),
      effort: state.effort,
      setActiveModel,
      setActiveEffort,
    },
    execution: { execution: state.execution, setActiveExecution },
    canSelectExecution: state.canSelectExecution,
  }),
}));

const models: {
  defaultExecution: ChatComposerContextValue['execution']['execution'];
  catalog: { status: 'loading' } | { status: 'unavailable' } | { status: 'loaded'; models: Model[] };
  isPinningEnabled: boolean;
  pinnedIds: string[];
} = {
  defaultExecution: { kind: 'tau', model: fable.id, effort: 'low' },
  catalog: { status: 'loaded', models: catalog },
  isPinningEnabled: true,
  pinnedIds: [],
};
const setPinned = vi.fn();
vi.mock('#hooks/use-models.js', () => ({
  useModels: () => ({
    data: catalog,
    availableModels: catalog,
    defaultExecution: models.defaultExecution,
    lastTauExecution: { kind: 'tau', model: fable.id, effort: 'low' },
    catalog: models.catalog,
    isPinningEnabled: models.isPinningEnabled,
    pinnedIds: models.pinnedIds,
    setPinned,
  }),
}));

vi.mock('#hooks/use-cad-agent-config.js', () => ({
  useBrowserAgentHostProjectAvailability: () => ({ status: 'available' }),
}));

const keybindings = vi.hoisted(() => new Map<string, () => void>());
vi.mock('@taucad/ui/components/keyboard', () => ({
  useKeybinding: (combination: { key: string }, callback: () => void) => {
    keybindings.set(combination.key, callback);
    return { formattedKeyCombination: '⌘/' };
  },
}));

const openSettings = vi.hoisted(() => vi.fn());
vi.mock('#hooks/use-settings-dialog.js', () => ({
  useSettingsDialog: () => ({ open: openSettings }),
}));

vi.mock('@taucad/ui-kit/icons/svg-icon', () => ({
  SvgIcon: ({ id }: { readonly id?: string }) => <span data-testid='svg-icon' data-icon={id} />,
}));

const { ChatAgentSheet } = await import('#components/chat/chat-agent-sheet.js');

const noConfig: AgentConfig = { options: [], valueOf: () => '', select: vi.fn() };

const codex = (refusal?: ExternalAgentDescriptor['refusal'], fixCommand?: string): AgentHostPlacementTarget => ({
  hostId: desktopAgentHostId,
  rung: 'in-process',
  label: 'This Mac',
  workspaceRoot: '',
  online: true,
  externalAgents: [
    {
      id: 'codex',
      displayName: 'Codex',
      models: refusal ? [] : [{ id: 'gpt-5.6-sol', name: 'GPT-5.6-Sol' }],
      ...(refusal ? { refusal } : { defaultModel: 'gpt-5.6-sol' }),
      ...(fixCommand === undefined ? {} : { fixCommand }),
    },
  ],
});

const renderSheet = (focusEditor = vi.fn(), agentConfig: AgentConfig = noConfig) => {
  return {
    focusEditor,
    ...render(
      <TooltipProvider>
        <ChatAgentSheet agentConfig={agentConfig} placements={state.placements} focusEditor={focusEditor} />
      </TooltipProvider>,
    ),
  };
};

/** Codex's options as it sends them to a client without boolean config options. */
const codexConfig = (values: { readonly mode: string; readonly fast: string }, select = vi.fn()): AgentConfig => ({
  options: [
    {
      type: 'select',
      id: 'collaboration_mode',
      name: 'Collaboration mode',
      category: 'collaboration_mode',
      currentValue: values.mode,
      options: [
        { value: 'default', name: 'Default' },
        { value: 'plan', name: 'Plan', description: 'Plan before making changes' },
      ],
    },
    {
      type: 'select',
      id: 'fast-mode',
      name: 'Fast mode',
      description: '1.5x speed, increased usage',
      category: 'model_config',
      currentValue: values.fast,
      options: [
        { value: 'off', name: 'Off' },
        { value: 'on', name: 'On' },
      ],
    },
  ],
  valueOf: (option) => option.currentValue,
  select,
});

const openSheet = async (): Promise<void> => {
  await userEvent.click(screen.getByRole('button', { name: /^Agent and model/u }));
};

describe('ChatAgentSheet', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    keybindings.clear();
    state.execution = { kind: 'tau', model: fable.id };
    state.model = fable;
    state.effort = 'high';
    state.placements = [];
    state.canSelectExecution = true;
    state.isNamePending = false;
    models.defaultExecution = { kind: 'tau', model: fable.id, effort: 'low' };
    models.catalog = { status: 'loaded', models: catalog };
    models.isPinningEnabled = true;
    models.pinnedIds = [];
  });

  it('names the trigger with the model and its level, and shows the model’s own glyph', () => {
    renderSheet();

    const trigger = screen.getByRole('button', { name: 'Agent and model: Fable 5.1, effort High' });
    expect(within(trigger).getByTestId('svg-icon')).toHaveAttribute('data-icon', 'claude');
    expect(trigger).toHaveTextContent('High');
    /* Recommended is shown only inside the sheet, never on the closed trigger (OP77). */
    expect(within(trigger).queryByText('Recommended')).toBeNull();
  });

  it('holds a fixed-width placeholder, never the raw id or an empty label, until the catalog names the model', () => {
    state.isNamePending = true;
    renderSheet();

    const trigger = screen.getByRole('button', { name: 'Agent and model: Model' });
    expect(trigger).not.toHaveTextContent(fable.id);
    expect(trigger.querySelector('[data-slot="trigger-model-placeholder"]')).toHaveClass('w-20');
    // Cut like the name when the bar is narrow, so the bar's collapse sees it overflow (never squeezed under 24px).
    expect(trigger.querySelector('[data-slot="trigger-model-placeholder"]')).toHaveClass('min-w-0', 'overflow-hidden');
    expect(trigger.querySelector('[data-slot="trigger-model"]')).toBeNull();
  });

  it('opens with focus on the Model row and shows the level in an Effort row', async () => {
    renderSheet();
    await openSheet();

    expect(screen.getByRole('button', { name: 'Model: Fable 5.1. Change' })).toHaveFocus();
    const effortRow = screen.getByRole('button', { name: 'Effort for Fable 5.1: High, recommended. Change' });
    expect(effortRow).toMatchTextContent(/^EffortRecommendedHigh$/u);
    expect(within(effortRow).getByText('Recommended')).toHaveAttribute('data-slot', 'sheet-effort-recommended');
    /* OP81: the value never truncates; the label gives way; the badge is the muted one (A11). */
    expect(within(effortRow).getByText('High')).toHaveClass('shrink-0', 'whitespace-nowrap');
    expect(within(effortRow).getByText('High')).not.toHaveClass('truncate');
    expect(within(effortRow).getByText('Effort')).toHaveClass('min-w-0', 'truncate');
    expect(within(effortRow).getByText('Recommended')).toHaveClass('bg-muted', 'text-muted-foreground');
  });

  it('chooses a level on the effort page, Recommended on the model’s default and the lede after the last level', async () => {
    renderSheet();
    await openSheet();
    await userEvent.click(screen.getByRole('button', { name: /^Effort for Fable 5\.1/u }));

    const levels = screen.getAllByRole('option');
    expect(levels.map((level) => level.getAttribute('aria-label'))).toEqual([
      'Low',
      'Medium',
      'High, recommended',
      'Extra high',
    ]);
    expect(screen.getByRole('option', { name: 'High, recommended' })).toHaveAttribute('aria-selected', 'true');
    expect(within(screen.getByRole('listbox')).getAllByText('Recommended')).toHaveLength(1);
    const lede = screen.getByText(/^Higher effort means more thorough responses/u);
    expect(lede).toHaveTextContent('uses your credits faster.');
    expect(levels.at(-1)?.compareDocumentPosition(lede)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

    await userEvent.click(screen.getByRole('option', { name: 'Medium' }));
    expect(setActiveEffort).toHaveBeenCalledWith('medium');
    expect(screen.getByRole('button', { name: /^Effort for Fable 5\.1/u })).toHaveFocus();
  });

  it('steps back from the effort page on Backspace, to the Effort row', async () => {
    renderSheet();
    await openSheet();
    await userEvent.click(screen.getByRole('button', { name: /^Effort for Fable 5\.1/u }));
    await userEvent.keyboard('{Backspace}');

    expect(screen.getByRole('button', { name: /^Effort for Fable 5\.1/u })).toHaveFocus();
    expect(setActiveEffort).not.toHaveBeenCalled();
  });

  it('shows no reasoning section, and no level on the trigger, for a model with none to choose', async () => {
    state.model = haiku;
    state.effort = undefined;
    state.execution = { kind: 'tau', model: haiku.id };
    renderSheet();

    const trigger = screen.getByRole('button', { name: 'Agent and model: Haiku 5.5' });
    await userEvent.click(trigger);
    expect(screen.queryByRole('button', { name: /^Effort/u })).toBeNull();
    expect(screen.getByRole('button', { name: 'Model: Haiku 5.5. Change' })).toHaveFocus();
  });

  it('drills into the model list and returns to the sheet with the chosen model', async () => {
    renderSheet();
    await userEvent.click(screen.getByRole('button', { name: /^Agent and model/u }));
    await userEvent.click(screen.getByRole('button', { name: 'Model: Fable 5.1. Change' }));

    expect(screen.getByRole('group', { name: 'Anthropic' })).toBeInTheDocument();
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Haiku 5.5',
      'Fable 5.1High',
      'Add models',
    ]);
    await userEvent.click(screen.getByRole('option', { name: /Haiku/u }));

    expect(setActiveModel).toHaveBeenCalledWith(haiku.id);
    expect(screen.getByRole('button', { name: 'Model: Fable 5.1. Change' })).toBeInTheDocument();
  });

  it('offers Add models as the model list’s own action row, after its choices, opening the models settings', async () => {
    renderSheet();
    await userEvent.click(screen.getByRole('button', { name: /^Agent and model/u }));
    await userEvent.click(screen.getByRole('button', { name: 'Model: Fable 5.1. Change' }));

    const addModels = screen.getByRole('option', { name: 'Add models' });
    expect(addModels.closest('[data-combobox-part=actions]')).not.toBeNull();
    expect(addModels.closest('[data-slot=command-list]')).toBe(screen.getByRole('listbox'));
    await userEvent.click(addModels);

    expect(openSettings).toHaveBeenCalledWith('models');
  });

  it('draws the phone sheet as a responsive combobox’s sheet list, as tall as its rows, so the drawer scrolls them', async () => {
    viewport.isMobile = true;
    try {
      renderSheet();
      await userEvent.click(screen.getByRole('button', { name: /^Agent and model/u }));
      fireEvent.click(screen.getByRole('button', { name: 'Model: Fable 5.1. Change' }));

      const sheetList = screen.getByRole('listbox').closest('[data-slot=drawer-list]');
      /* The drawer list sets the sheet tier's row type on every command row: a model row never keeps a popover's size. */
      expect(sheetList).toHaveAttribute('data-density', 'sheet');
      expect(sheetList).toHaveClass('drawer-command-cards', 'drawer-command-actions', 'block');
      /* No popover cap in a drawer: a capped list would let the rows under it run beneath Add models. */
      expect(screen.getByRole('listbox').closest('[data-slot=sheet-models]')).not.toHaveClass(
        'max-h-[min(25rem,70vh)]',
      );
    } finally {
      viewport.isMobile = false;
    }
  });

  it('offers no Agent row when Tau is the only agent', async () => {
    renderSheet();
    await userEvent.click(screen.getByRole('button', { name: /^Agent and model/u }));

    expect(screen.queryByRole('button', { name: /^Agent: /u })).toBeNull();
  });

  it('chooses the agent in a row of its own, listing each host’s agents under that host', async () => {
    state.placements = [
      codex(),
      { ...codex('EXTERNAL_AGENT_AUTH_REQUIRED'), hostId: agentHostIdSchema.parse('studio'), label: 'studio', rung: 2 },
    ];
    renderSheet();
    await userEvent.click(screen.getByRole('button', { name: /^Agent and model/u }));
    const agentRow = screen.getByRole('button', { name: 'Agent: Tau. Change' });
    await userEvent.click(agentRow);

    expect(screen.getByPlaceholderText('Search agents…')).toHaveFocus();
    expect(screen.getAllByRole('option').map((option) => option.getAttribute('aria-label'))).toEqual([
      'Tau, in use',
      'Codex · This Mac',
      'Codex · studio, unavailable',
    ]);
    /* The host is the heading, so each row keeps the agent's own name. */
    expect(within(screen.getByRole('group', { name: 'On this computer' })).getByRole('option')).toMatchTextContent(
      /^Codex$/u,
    );
    expect(within(screen.getByRole('group', { name: 'On studio' })).getByRole('option')).toHaveTextContent(
      "CodexCan't start",
    );
    expect(within(screen.getByRole('option', { name: 'Tau, in use' })).getByText('Fable 5.1')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Back to settings' }));
    expect(screen.getByRole('button', { name: 'Agent: Tau. Change' })).toHaveFocus();
  });

  it('leaves the keyboard down when a phone opens the model and agent lists', async () => {
    viewport.isMobile = true;
    state.placements = [codex()];
    try {
      renderSheet();
      await userEvent.click(screen.getByRole('button', { name: /^Agent and model/u }));
      // In a drawer the sheet's hairlines are inset and its lists take the drawer's row geometry.
      expect(document.querySelector('[data-slot=agent-sheet]')?.parentElement).toHaveClass(
        'drawer-inset-hairlines',
        'drawer-row-dividers',
        'drawer-command-rows',
      );
      /* A click, not a pointer sequence: vaul reads drag geometry jsdom does not lay out. */
      fireEvent.click(screen.getByRole('button', { name: /^Model: .*Change$/u }));
      /* Eight models or fewer: no magnifier, and nothing that raises the keyboard (R3-4). */
      expect(screen.queryByRole('button', { name: 'Search' })).toBeNull();
      expect(screen.queryByPlaceholderText('Search models…')).toBeNull();

      fireEvent.click(screen.getByRole('button', { name: 'Back to settings' }));
      fireEvent.click(screen.getByRole('button', { name: 'Agent: Tau. Change' }));
      expect(screen.getByPlaceholderText('Search agents…')).not.toHaveFocus();
    } finally {
      viewport.isMobile = false;
    }
  });

  it('draws a phone drawer as every menu drawer: a Close header, cards of drawer rows, no row lit as it opens', async () => {
    viewport.isMobile = true;
    state.placements = [codex()];
    try {
      renderSheet();
      await userEvent.click(screen.getByRole('button', { name: /^Agent and model/u }));
      const drawer = document.querySelector<HTMLElement>('[data-slot=drawer-content]')!;
      // Rule 6a: Close at the header's start and the title centred.
      const close = within(drawer).getByRole('button', { name: 'Close' });
      expect(close.closest('[data-slot=header-bar-start]')).not.toBeNull();
      expect(within(drawer).getByRole('heading', { name: 'Agent and model' })).toHaveClass('text-center');
      expect(document.querySelector('[data-slot=agent-sheet]')?.parentElement).toHaveClass('drawer-command-cards');
      // Rule 5: the rows are drawer rows in a card on the drawer's ground, lit only while pressed or keyboard-focused.
      const model = screen.getByRole('button', { name: /^Model: .*Change$/u });
      expect(model).toHaveAttribute('data-drawer-row');
      expect(model.closest('[data-slot=sheet-rows]')).toHaveClass('bg-(--drawer-card)');
      expect(model).not.toHaveClass('focus:bg-menu-highlight');
      expect(model).toHaveClass('focus-visible:bg-menu-highlight');

      // A view under the root brings a drawer header with Back, and the root's Close header leaves.
      fireEvent.click(screen.getByRole('button', { name: /^Effort for .*Change$/u }));
      const back = screen.getByRole('button', { name: 'Back to settings' });
      expect(back.closest('[data-slot=header-bar-start]')).not.toBeNull();
      expect(within(drawer).queryByRole('button', { name: 'Close' })).toBeNull();
    } finally {
      viewport.isMobile = false;
    }
  });

  it('pushes the sheet as a page of the docked chat drawer on a phone, never a second drawer', async () => {
    viewport.isMobile = true;
    state.placements = [codex()];
    const focusEditor = vi.fn();
    try {
      render(
        <TooltipProvider>
          <Drawer open modal={false}>
            <DrawerContent placement='docked' aria-describedby={undefined}>
              <DrawerTitle>Chat</DrawerTitle>
              <ChatAgentSheet agentConfig={noConfig} placements={state.placements} focusEditor={focusEditor} />
            </DrawerContent>
          </Drawer>
        </TooltipProvider>,
      );
      const trigger = screen.getByRole('button', { name: /^Agent and model/u });
      fireEvent.click(trigger);
      const page = await screen.findByRole('region', { name: 'Agent and model' });
      expect(document.querySelectorAll('[data-slot=drawer-content]')).toHaveLength(1);
      expect(page.closest('[data-slot=drawer-content]')).toHaveAttribute('data-pushed');
      expect(trigger).toHaveAttribute('aria-expanded', 'true');
      /* The first view takes the page's Back; a view under it brings its own, and Back steps to the first view. */
      expect(within(page).getByRole('button', { name: 'Back' })).toBeInTheDocument();
      fireEvent.click(within(page).getByRole('button', { name: 'Agent: Tau. Change' }));
      expect(within(page).queryByRole('button', { name: 'Back' })).toBeNull();
      fireEvent.click(within(page).getByRole('button', { name: 'Back to settings' }));
      expect(screen.getByRole('region', { name: 'Agent and model' })).toBeInTheDocument();

      fireEvent.click(within(page).getByRole('button', { name: 'Back' }));
      await waitFor(() => {
        expect(screen.queryByRole('region', { name: 'Agent and model' })).toBeNull();
      });
      expect(document.querySelectorAll('[data-slot=drawer-content]')).toHaveLength(1);
      expect(document.querySelector('[data-slot=drawer-content]')).not.toHaveAttribute('data-pushed');
      expect(focusEditor).toHaveBeenCalled();
    } finally {
      viewport.isMobile = false;
    }
  });

  it('moves the chat to another agent at its own defaults when one of its models is chosen', async () => {
    state.placements = [codex()];
    renderSheet();
    await userEvent.click(screen.getByRole('button', { name: /^Agent and model/u }));
    await userEvent.click(screen.getByRole('button', { name: 'Agent: Tau. Change' }));
    await userEvent.click(screen.getByRole('option', { name: 'Codex' }));
    /* Browsing an agent changes nothing, and the way back is to the agents. */
    expect(setActiveExecution).not.toHaveBeenCalled();
    /* One model: no search field (R3-4), so the list takes focus and the keyboard drives its rows. */
    expect(screen.getByRole('listbox').closest('[cmdk-root]')).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Back to agents' })).toMatchTextContent(/^Back$/u);
    await userEvent.click(screen.getByRole('option', { name: 'GPT-5.6-Sol' }));

    expect(setActiveExecution).toHaveBeenCalledWith({
      kind: 'acp',
      hostId: desktopAgentHostId,
      agentId: 'codex',
      model: 'gpt-5.6-sol',
    });
  });

  it('returns from an external agent to the last Tau level, even when the new-chat default is that agent', async () => {
    const acp = { kind: 'acp', hostId: desktopAgentHostId, agentId: 'codex', model: 'gpt-5.6-sol' } as const;
    state.execution = acp;
    models.defaultExecution = acp;
    state.placements = [codex()];
    renderSheet();
    await userEvent.click(screen.getByRole('button', { name: /^Agent and model/u }));
    await userEvent.click(screen.getByRole('button', { name: /^Agent: Codex/u }));
    await userEvent.click(screen.getByRole('option', { name: /^Tau/u }));
    await userEvent.click(screen.getByRole('option', { name: /^Haiku 5\.5/u }));

    expect(setActiveExecution).toHaveBeenCalledWith({ kind: 'tau', model: haiku.id, effort: 'low' });
  });

  it('should let a saved Codex chat switch to Tau when its host is absent from discovery', async () => {
    state.execution = { kind: 'acp', hostId: desktopAgentHostId, agentId: 'codex', model: 'gpt-6-sol' };
    renderSheet();
    await openSheet();

    expect(setActiveExecution).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: /^Agent: codex/u }));
    await userEvent.click(screen.getByRole('option', { name: /^Tau/u }));
    await userEvent.click(screen.getByRole('option', { name: /^Haiku 5\.5/u }));

    expect(setActiveExecution).toHaveBeenCalledExactlyOnceWith({ kind: 'tau', model: haiku.id, effort: 'low' });
  });

  it('should hide agent switching for a read-only saved Codex chat', async () => {
    state.execution = { kind: 'acp', hostId: desktopAgentHostId, agentId: 'codex', model: 'gpt-6-sol' };
    state.canSelectExecution = false;
    renderSheet();
    await openSheet();

    expect(screen.queryByRole('button', { name: /^Agent:/u })).not.toBeInTheDocument();
    expect(setActiveExecution).not.toHaveBeenCalled();
  });

  it('says before send that Tau cannot start while its model list is unreachable', async () => {
    models.catalog = { status: 'unavailable' };
    renderSheet();
    await userEvent.click(screen.getByRole('button', { name: /^Agent and model/u }));

    expect(screen.getByText(/can't reach its model list/u)).toBeInTheDocument();
  });

  it('still offers an agent whose model probe came back empty, on its own default model', async () => {
    const placement = codex();
    state.placements = [{ ...placement, externalAgents: [{ id: 'codex', displayName: 'Codex', models: [] }] }];
    renderSheet();
    await userEvent.click(screen.getByRole('button', { name: /^Agent and model/u }));
    await userEvent.click(screen.getByRole('button', { name: 'Agent: Tau. Change' }));
    await userEvent.click(screen.getByRole('option', { name: 'Codex' }));
    await userEvent.click(screen.getByRole('option', { name: 'Default model' }));

    expect(setActiveExecution).toHaveBeenCalledWith({ kind: 'acp', hostId: desktopAgentHostId, agentId: 'codex' });
  });

  it('lists an agent its host cannot start, with the reason, the fix and the code — never as a choice', async () => {
    state.placements = [codex('EXTERNAL_AGENT_AUTH_REQUIRED', 'codex login')];
    renderSheet();
    await userEvent.click(screen.getByRole('button', { name: /^Agent and model/u }));
    await userEvent.click(screen.getByRole('button', { name: 'Agent: Tau. Change' }));
    await userEvent.click(screen.getByRole('option', { name: 'Codex, unavailable' }));

    expect(screen.getByText("Codex can't start on this computer")).toBeInTheDocument();
    expect(screen.getByText('codex login')).toBeInTheDocument();
    expect(screen.getByText('EXTERNAL_AGENT_AUTH_REQUIRED')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy command' })).toBeInTheDocument();
    expect(screen.queryByRole('option')).toBeNull();
  });

  it('keeps Back on a refused agent’s view in a drawer, which has no models header', async () => {
    viewport.isMobile = true;
    state.placements = [codex('EXTERNAL_AGENT_AUTH_REQUIRED')];
    try {
      renderSheet();
      await userEvent.click(screen.getByRole('button', { name: /^Agent and model/u }));
      fireEvent.click(screen.getByRole('button', { name: 'Agent: Tau. Change' }));
      fireEvent.click(screen.getByRole('option', { name: 'Codex, unavailable' }));
      expect(screen.getByText("Codex can't start on this computer")).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: /^Back to agents/u }));
      expect(screen.getByRole('option', { name: 'Codex, unavailable' })).toBeInTheDocument();
    } finally {
      viewport.isMobile = false;
    }
  });

  it('asks for a fresh listing each time it opens, so a fixed agent can clear', async () => {
    /* Its own copy says "then reopen this menu": reopening is the trigger. */
    state.placements = [codex('EXTERNAL_AGENT_UNAVAILABLE')];
    const onOpen = vi.fn();
    render(
      <TooltipProvider>
        <ChatAgentSheet agentConfig={noConfig} placements={state.placements} focusEditor={vi.fn()} onOpen={onOpen} />
      </TooltipProvider>,
    );

    await openSheet();
    expect(onOpen).toHaveBeenCalledOnce();

    await userEvent.keyboard('{Escape}');
    act(() => {
      keybindings.get('/')?.();
    });
    expect(onOpen).toHaveBeenCalledTimes(2);
  });

  it('shows the fix command the host put on a refused Grok row', async () => {
    state.placements = [
      {
        ...codex(),
        hostId: agentHostIdSchema.parse('studio'),
        label: 'studio',
        rung: 2,
        workspaceRoot: String.raw`C:\Users\tau\work`,
        externalAgents: [
          { id: 'grok', displayName: 'Grok Build', models: [], refusal: 'CLI_NOT_FOUND', fixCommand: 'grok login' },
        ],
      },
    ];
    renderSheet();
    await userEvent.click(screen.getByRole('button', { name: /^Agent and model/u }));
    await userEvent.click(screen.getByRole('button', { name: 'Agent: Tau. Change' }));
    await userEvent.click(screen.getByRole('option', { name: 'Grok Build, unavailable' }));

    expect(screen.getByText('grok login')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy command' })).toBeInTheDocument();
  });

  it('shows only the reason and the code when the host gave a refused row no fix command', async () => {
    state.placements = [codex('EXTERNAL_AGENT_AUTH_REQUIRED')];
    renderSheet();
    await userEvent.click(screen.getByRole('button', { name: /^Agent and model/u }));
    await userEvent.click(screen.getByRole('button', { name: 'Agent: Tau. Change' }));
    await userEvent.click(screen.getByRole('option', { name: 'Codex, unavailable' }));

    expect(screen.getByText("Codex can't start on this computer")).toBeInTheDocument();
    expect(screen.getByText(/You are not logged in to it on that host/u)).toBeInTheDocument();
    expect(screen.getByText('EXTERNAL_AGENT_AUTH_REQUIRED')).toBeInTheDocument();
    expect(screen.queryByText('codex login')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Copy command' })).toBeNull();
  });

  it('reads an external agent’s reasoning from its own thought level, and hides its “Default”', () => {
    state.execution = { kind: 'acp', hostId: desktopAgentHostId, agentId: 'codex' };
    state.placements = [codex()];
    const agentConfig: AgentConfig = {
      options: [
        {
          type: 'select',
          id: 'thought_level',
          name: 'Thinking',
          category: 'thought_level',
          currentValue: 'default',
          options: [
            { value: 'default', name: 'Default' },
            { value: 'high', name: 'High' },
          ],
        },
        { type: 'boolean', id: 'fast_mode', name: 'Fast mode', currentValue: true },
      ],
      valueOf: (option) => option.currentValue,
      select: vi.fn(),
    };
    renderSheet(vi.fn(), agentConfig);

    expect(screen.getByRole('button', { name: 'Agent and model: Codex, GPT-5.6-Sol, Fast mode' })).toBeInTheDocument();
  });

  it('keeps a sole level choosable while the agent’s “Default” names none', async () => {
    state.execution = { kind: 'acp', hostId: desktopAgentHostId, agentId: 'codex' };
    state.placements = [codex()];
    const select = vi.fn();
    renderSheet(vi.fn(), {
      options: [
        {
          type: 'select',
          id: 'thought_level',
          name: 'Thinking',
          category: 'thought_level',
          currentValue: 'default',
          options: [
            { value: 'default', name: 'Default' },
            { value: 'high', name: 'High' },
          ],
        },
      ],
      valueOf: (option) => option.currentValue,
      select,
    });
    await userEvent.click(screen.getByRole('button', { name: /^Agent and model: Codex/u }));
    await userEvent.click(screen.getByRole('button', { name: /^Effort for Codex.*not set/u }));
    await userEvent.click(screen.getByRole('option', { name: 'High' }));
    expect(select).toHaveBeenCalledWith('thought_level', 'high');
  });

  it('hands focus to the model row once the sole level is taken and its row goes', async () => {
    state.execution = { kind: 'acp', hostId: desktopAgentHostId, agentId: 'codex' };
    state.placements = [codex()];
    let current = 'default';
    const config = (): AgentConfig => ({
      options: [
        {
          type: 'select',
          id: 'thought_level',
          name: 'Thinking',
          category: 'thought_level',
          currentValue: current,
          options: [
            { value: 'default', name: 'Default' },
            { value: 'high', name: 'High' },
          ],
        },
      ],
      valueOf: (option) => option.currentValue,
      select: vi.fn(),
    });
    const { rerender } = renderSheet(vi.fn(), config());
    await userEvent.click(screen.getByRole('button', { name: /^Agent and model: Codex/u }));
    await userEvent.click(screen.getByRole('button', { name: /^Effort for Codex.*not set/u }));
    await userEvent.click(screen.getByRole('option', { name: 'High' }));
    /* The agent answers the choice after the sheet is back on its settings. */
    current = 'high';
    rerender(
      <TooltipProvider>
        <ChatAgentSheet agentConfig={config()} placements={state.placements} focusEditor={vi.fn()} />
      </TooltipProvider>,
    );
    expect(screen.queryByRole('button', { name: /^Effort for Codex/u })).toBeNull();
    expect(screen.getByRole('button', { name: /^Model: .*\. Change$/u })).toHaveFocus();
  });

  it('leaves focus where the person moved it when the sole level is taken later', async () => {
    state.execution = { kind: 'acp', hostId: desktopAgentHostId, agentId: 'codex' };
    state.placements = [codex()];
    let current = 'default';
    const config = (): AgentConfig => ({
      options: [
        {
          type: 'select',
          id: 'thought_level',
          name: 'Thinking',
          category: 'thought_level',
          currentValue: current,
          options: [
            { value: 'default', name: 'Default' },
            { value: 'high', name: 'High' },
          ],
        },
      ],
      valueOf: (option) => option.currentValue,
      select: vi.fn(),
    });
    const { rerender } = renderSheet(vi.fn(), config());
    await userEvent.click(screen.getByRole('button', { name: /^Agent and model: Codex/u }));
    await userEvent.click(screen.getByRole('button', { name: /^Effort for Codex.*not set/u }));
    await userEvent.click(screen.getByRole('option', { name: 'High' }));
    /* The person moves on from the effort row with Shift+Tab, past the model row to the agent row, before the agent
     * answers: the model row is where the fallback would send focus, so it must not be where the person stopped. */
    expect(screen.getByRole('button', { name: /^Effort for Codex/u })).toHaveFocus();
    await userEvent.tab({ shift: true });
    await userEvent.tab({ shift: true });
    const moved = screen.getByRole('button', { name: /^Agent: Codex\. Change$/u });
    expect(moved).toHaveFocus();
    current = 'high';
    rerender(
      <TooltipProvider>
        <ChatAgentSheet agentConfig={config()} placements={state.placements} focusEditor={vi.fn()} />
      </TooltipProvider>,
    );
    expect(screen.queryByRole('button', { name: /^Effort for Codex/u })).toBeNull();
    expect(moved).toHaveFocus();
  });

  it('shows and changes a discovered ACP reasoning option before the first session', async () => {
    state.execution = { kind: 'acp', hostId: desktopAgentHostId, agentId: 'codex' };
    state.placements = [codex()];
    const select = vi.fn();
    renderSheet(vi.fn(), {
      options: [
        {
          type: 'select',
          id: 'thought_level',
          name: 'Thinking',
          category: 'thought_level',
          currentValue: 'medium',
          options: [
            { value: 'low', name: 'Low' },
            { value: 'medium', name: 'Medium' },
            { value: 'high', name: 'High' },
          ],
        },
      ],
      valueOf: (option) => option.currentValue,
      select,
    });
    await userEvent.click(screen.getByRole('button', { name: /Codex.*effort Medium/u }));
    await userEvent.click(screen.getByRole('button', { name: /^Effort for Codex/u }));
    expect(screen.getByText(/uses your Codex limits faster\.$/u)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('option', { name: 'High' }));
    expect(select).toHaveBeenCalledWith('thought_level', 'high');
  });

  it('orders Grok reasoning from low to extra high while preserving the selected wire value', async () => {
    state.execution = { kind: 'acp', hostId: desktopAgentHostId, agentId: 'grok' };
    state.placements = [
      {
        ...codex(),
        externalAgents: [
          {
            id: 'grok',
            displayName: 'Grok Build',
            defaultModel: 'grok-4.7',
            models: [{ id: 'grok-4.7', name: 'Grok 4.7' }],
          },
        ],
      },
    ];
    const select = vi.fn();
    renderSheet(vi.fn(), {
      options: [
        {
          type: 'select',
          id: 'reasoning_effort',
          name: 'Reasoning effort',
          category: 'thought_level',
          currentValue: 'high',
          options: [
            { value: 'xhigh', name: 'Extra High' },
            { value: 'high', name: 'High', description: 'Thorough reasoning and quality. Recommended.' },
            { value: 'medium', name: 'Medium' },
            { value: 'low', name: 'Low' },
          ],
        },
      ],
      valueOf: (option) => option.currentValue,
      select,
    });
    await userEvent.click(screen.getByRole('button', { name: /Grok Build.*effort High/u }));
    await userEvent.click(screen.getByRole('button', { name: /^Effort for Grok Build/u }));
    expect(screen.getAllByRole('option').map((option) => option.getAttribute('aria-label'))).toEqual([
      'Low',
      'Medium',
      'High, recommended, Thorough reasoning and quality.',
      'Extra High',
    ]);
    expect(screen.getByRole('option', { name: /^High/u })).toHaveAttribute('aria-selected', 'true');
    /* The agent's "Recommended." leaves its words and becomes the badge. */
    expect(screen.getByText('Thorough reasoning and quality.')).toBeInTheDocument();
    expect(within(screen.getByRole('listbox')).getByText('Recommended')).toHaveAttribute(
      'data-slot',
      'effort-recommended',
    );
    await userEvent.click(screen.getByRole('option', { name: 'Extra High' }));
    expect(select).toHaveBeenCalledWith('reasoning_effort', 'xhigh');
  });

  it('clears a previous model’s reasoning choice when choosing another ACP model', async () => {
    state.execution = {
      kind: 'acp',
      hostId: desktopAgentHostId,
      agentId: 'codex',
      model: 'gpt-5.6-sol',
      config: {
        // eslint-disable-next-line @typescript-eslint/naming-convention -- ACP retains the adapter's wire option id.
        reasoning_effort: 'ultra',
      },
    };
    const placement = codex();
    state.placements = [
      {
        ...placement,
        externalAgents: [
          {
            id: 'codex',
            displayName: 'Codex',
            defaultModel: 'gpt-5.6-sol',
            models: [
              { id: 'gpt-5.6-sol', name: 'GPT-5.6-Sol' },
              { id: 'gpt-5.5-sol', name: 'GPT-5.5-Sol' },
            ],
          },
        ],
      },
    ];
    renderSheet(vi.fn(), {
      options: [
        {
          type: 'select',
          id: 'reasoning_effort',
          name: 'Reasoning effort',
          category: 'thought_level',
          currentValue: 'medium',
          options: [{ value: 'ultra', name: 'Ultra' }],
        },
      ],
      valueOf: (option) => option.currentValue,
      select: vi.fn(),
    });
    await userEvent.click(screen.getByRole('button', { name: /^Agent and model/u }));
    await userEvent.click(screen.getByRole('button', { name: /^Model: .*Change$/u }));
    /* GPT-5.5-Sol is an older Sol: it sits behind More models. */
    expect(screen.queryByRole('option', { name: 'GPT-5.5-Sol' })).toBeNull();
    await userEvent.click(screen.getByRole('option', { name: 'More models' }));
    await userEvent.click(screen.getByRole('option', { name: 'GPT-5.5-Sol' }));

    expect(setActiveExecution).toHaveBeenCalledWith({
      kind: 'acp',
      hostId: desktopAgentHostId,
      agentId: 'codex',
      model: 'gpt-5.5-sol',
    });
  });

  it('lines up Claude Code as its own picker does: the default resolved, older models under More, Medium recommended', async () => {
    state.execution = { kind: 'acp', hostId: desktopAgentHostId, agentId: 'claude' };
    const effort: NonNullable<ExternalAgentDescriptor['thoughtLevel']> = {
      type: 'select',
      id: 'effort',
      name: 'Effort',
      category: 'thought_level',
      currentValue: 'default',
      options: [
        { value: 'default', name: 'Default' },
        { value: 'low', name: 'Low' },
        { value: 'medium', name: 'Medium' },
        { value: 'high', name: 'High' },
      ],
    };
    state.placements = [
      {
        ...codex(),
        externalAgents: [
          {
            id: 'claude',
            displayName: 'Claude Code',
            defaultModel: 'default',
            thoughtLevel: effort,
            models: [
              { id: 'default', name: 'Default (recommended)', description: 'Opus 5.5' },
              { id: 'opus', name: 'Opus 5.5' },
              { id: 'sonnet', name: 'Sonnet 5.5' },
              { id: 'claude-opus-5', name: 'Opus 5' },
            ],
          },
        ],
      },
    ];
    renderSheet(vi.fn(), { options: [effort], valueOf: (option) => option.currentValue, select: vi.fn() });

    await userEvent.click(
      screen.getByRole('button', { name: 'Agent and model: Claude Code, Opus 5.5, effort Medium' }),
    );
    await userEvent.click(screen.getByRole('button', { name: /^Model: .*Change$/u }));
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Opus 5.5Medium',
      'Sonnet 5.5',
      'More models',
    ]);
    await userEvent.click(screen.getByRole('option', { name: 'More models' }));
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['Opus 5']);
    await userEvent.click(screen.getByRole('button', { name: 'Back to models' }));
    await userEvent.click(screen.getByRole('button', { name: 'Back to settings' }));
    await userEvent.click(screen.getByRole('button', { name: /^Effort for Claude Code/u }));
    expect(screen.getAllByRole('option').map((option) => option.getAttribute('aria-label'))).toEqual([
      'Low',
      'Medium, recommended',
      'High',
    ]);
    expect(screen.getByRole('option', { name: 'Medium, recommended' })).toHaveAttribute('aria-selected', 'true');
  });

  it('steps back one view on Escape, and closes only from the settings', async () => {
    const { focusEditor } = renderSheet();
    await userEvent.click(screen.getByRole('button', { name: /^Agent and model/u }));
    await userEvent.click(screen.getByRole('button', { name: /^Model: .*Change$/u }));
    expect(screen.getByRole('button', { name: 'Back to settings' })).toBeInTheDocument();

    await userEvent.keyboard('{Escape}');
    expect(screen.getByRole('button', { name: /^Model: .*Change$/u })).toHaveFocus();
    expect(focusEditor).not.toHaveBeenCalled();

    await userEvent.keyboard('{Escape}');
    expect(focusEditor).toHaveBeenCalled();
  });

  it('hands focus back to the editor when it closes, and opens from its shortcut', async () => {
    const { focusEditor } = renderSheet();
    act(() => {
      keybindings.get('/')?.();
    });
    expect(await screen.findByRole('button', { name: /^Effort for Fable 5\.1/u })).toBeInTheDocument();

    await userEvent.keyboard('{Escape}');
    expect(focusEditor).toHaveBeenCalled();
  });

  it('keeps the agent’s options on a Settings page behind a row that names what is not at its default', async () => {
    state.execution = { kind: 'acp', hostId: desktopAgentHostId, agentId: 'codex' };
    state.placements = [codex()];
    renderSheet(vi.fn(), codexConfig({ mode: 'plan', fast: 'on' }));
    await openSheet();

    const settings = screen.getByRole('button', { name: 'Settings: Plan · Fast mode. Change' });
    expect(settings).toHaveTextContent('Plan · Fast mode');
    expect(screen.queryByRole('switch', { name: 'Fast mode' })).toBeNull();

    await userEvent.click(settings);
    expect(screen.getByRole('button', { name: 'Back to settings' })).toMatchTextContent(/^Back$/u);
    /* Focus lands on the first control: the chosen Collaboration mode. */
    expect(
      within(screen.getByRole('radiogroup', { name: 'Collaboration mode' })).getByRole('radio', { name: 'Plan' }),
    ).toHaveFocus();
    expect(screen.getByRole('switch', { name: 'Fast mode' })).toBeChecked();
    expect(screen.getByText('Plan before making changes')).toBeInTheDocument();

    await userEvent.keyboard('{Escape}');
    expect(screen.getByRole('button', { name: /^Settings/u })).toHaveFocus();
  });

  it('should draw a value choice as a radio group, never as tabs, and write the pressed value', async () => {
    state.execution = { kind: 'acp', hostId: desktopAgentHostId, agentId: 'codex' };
    state.placements = [codex()];
    const select = vi.fn();
    renderSheet(vi.fn(), codexConfig({ mode: 'default', fast: 'off' }, select));
    await openSheet();
    await userEvent.click(screen.getByRole('button', { name: /^Settings/u }));

    const mode = screen.getByRole('radiogroup', { name: 'Collaboration mode' });
    expect(within(mode).getByRole('radio', { name: 'Default' })).toBeChecked();
    expect(within(mode).getByRole('radio', { name: 'Plan' })).not.toBeChecked();
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.queryByRole('tab')).toBeNull();

    await userEvent.click(within(mode).getByRole('radio', { name: 'Plan' }));
    expect(select).toHaveBeenCalledWith('collaboration_mode', 'plan');
    /* A press on the chosen value keeps it: a value control always holds one. */
    select.mockClear();
    await userEvent.click(within(mode).getByRole('radio', { name: 'Default' }));
    expect(select).not.toHaveBeenCalledWith('collaboration_mode', '');
  });

  it('draws an Off/On choice as a switch row, writes the agent’s own values and marks the trigger', async () => {
    state.execution = { kind: 'acp', hostId: desktopAgentHostId, agentId: 'codex' };
    state.placements = [codex()];
    const select = vi.fn();
    renderSheet(vi.fn(), codexConfig({ mode: 'default', fast: 'off' }, select));
    await openSheet();
    await userEvent.click(screen.getByRole('button', { name: /^Settings/u }));

    const fast = screen.getByRole('switch', { name: 'Fast mode' });
    expect(fast).toHaveAccessibleDescription('1.5x speed, increased usage');
    await userEvent.click(screen.getByText('1.5x speed, increased usage'));
    expect(select).toHaveBeenCalledWith('fast-mode', 'on');
    expect(screen.queryByRole('radio', { name: 'On' })).toBeNull();
  });

  it('draws a phone drawer’s switches as drawer rows in one card, and a tap on the row writes the value', async () => {
    viewport.isMobile = true;
    state.execution = { kind: 'acp', hostId: desktopAgentHostId, agentId: 'codex' };
    state.placements = [codex()];
    const select = vi.fn();
    try {
      renderSheet(vi.fn(), codexConfig({ mode: 'default', fast: 'off' }, select));
      await userEvent.click(screen.getByRole('button', { name: /^Agent and model/u }));
      /* A click, not a pointer sequence: vaul reads drag geometry jsdom does not lay out. */
      fireEvent.click(screen.getByRole('button', { name: /^Settings/u }));

      const fast = screen.getByRole('switch', { name: 'Fast mode' });
      const row = fast.closest('[data-slot=switch-row]');
      expect(row).toHaveAttribute('data-drawer-row');
      expect(row?.parentElement).toHaveAttribute('data-slot', 'agent-switches');
      expect(document.querySelector('[data-slot=agent-switch]')).toBeNull();

      fireEvent.click(screen.getByText('1.5x speed, increased usage'));
      expect(select).toHaveBeenCalledWith('fast-mode', 'on');
    } finally {
      viewport.isMobile = false;
    }
  });

  it('names Codex Fast mode on the trigger when its Off/On choice is on', () => {
    state.execution = { kind: 'acp', hostId: desktopAgentHostId, agentId: 'codex' };
    state.placements = [codex()];
    renderSheet(vi.fn(), codexConfig({ mode: 'default', fast: 'on' }));

    expect(screen.getByRole('button', { name: 'Agent and model: Codex, GPT-5.6-Sol, Fast mode' })).toBeInTheDocument();
  });

  it('offers no Settings row to an agent without options, and no credential note', async () => {
    state.execution = { kind: 'acp', hostId: desktopAgentHostId, agentId: 'codex' };
    state.placements = [codex()];
    renderSheet();
    await openSheet();

    expect(screen.queryByRole('button', { name: /^Settings/u })).toBeNull();
    expect(screen.queryByText(/Runs with your local/u)).toBeNull();
  });

  it('puts Runs on under Settings and keeps an offline host’s notice on the sheet', async () => {
    state.execution = { kind: 'tau', model: fable.id, hostId: agentHostIdSchema.parse('workshop') };
    state.placements = [
      {
        hostId: agentHostIdSchema.parse('workshop'),
        rung: 2,
        label: 'Workshop',
        workspaceRoot: '/srv/tau',
        online: false,
      },
    ];
    renderSheet();
    await openSheet();

    expect(screen.getByText('Workshop is offline')).toBeInTheDocument();
    expect(screen.queryByRole('radiogroup', { name: 'Runs on' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /^Settings/u }));
    expect(screen.getByRole('radiogroup', { name: 'Runs on' })).toBeInTheDocument();
  });

  it('should list a daemon handed over by URL under Runs on, and place the chat on it (X54)', async () => {
    state.placements = [
      {
        hostId: agentHostIdSchema.parse('loopback:http://127.0.0.1:7180'),
        rung: 5,
        label: 'studio-mini',
        workspaceRoot: '/Users/x/lamp',
        online: true,
      },
    ];
    renderSheet();
    await openSheet();
    await userEvent.click(screen.getByRole('button', { name: /^Settings/u }));

    const runsOn = screen.getByRole('radiogroup', { name: 'Runs on' });
    await userEvent.click(within(runsOn).getByRole('radio', { name: 'studio-mini' }));

    expect(setActiveExecution).toHaveBeenCalledWith({
      kind: 'tau',
      model: fable.id,
      hostId: agentHostIdSchema.parse('loopback:http://127.0.0.1:7180'),
    });
  });

  /* Choosing the browser drops the host; choosing a listed host keeps its parsed id (X54 above). */
  it('should return a chat placed on a listed host to this browser', async () => {
    const studio = agentHostIdSchema.parse('loopback:http://127.0.0.1:7180');
    state.execution = { kind: 'tau', model: fable.id, hostId: studio };
    state.placements = [
      { hostId: studio, rung: 5, label: 'studio-mini', workspaceRoot: '/Users/x/lamp', online: true },
    ];
    renderSheet();
    await openSheet();
    await userEvent.click(screen.getByRole('button', { name: /^Settings/u }));

    const runsOn = screen.getByRole('radiogroup', { name: 'Runs on' });
    await userEvent.click(within(runsOn).getByRole('radio', { name: 'This browser' }));

    expect(setActiveExecution).toHaveBeenLastCalledWith({ kind: 'tau', model: fable.id });
  });

  it('draws the model as one row, without its provider line', async () => {
    renderSheet();
    await openSheet();

    const row = screen.getByRole('button', { name: 'Model: Fable 5.1. Change' });
    expect(row).toMatchTextContent(/^ModelFable 5\.1$/u);
  });

  it('sizes the model list to its rows and opens it on the model in use', async () => {
    renderSheet();
    await openSheet();
    await userEvent.click(screen.getByRole('button', { name: 'Model: Fable 5.1. Change' }));

    const list = screen.getByRole('listbox').closest('[data-slot=sheet-models]');
    expect(list).toHaveClass('max-h-[min(25rem,70vh)]');
    expect(list).not.toHaveClass('h-[25rem]');
    expect(screen.getByRole('option', { name: /^Fable 5\.1/u })).toHaveAttribute('aria-selected', 'true');
  });

  it('heads an external agent’s single list with neither a host heading nor, at eight models or fewer, a search field', async () => {
    state.placements = [codex()];
    renderSheet();
    await openSheet();
    await userEvent.click(screen.getByRole('button', { name: 'Agent: Tau. Change' }));
    await userEvent.click(screen.getByRole('option', { name: 'Codex' }));

    expect(screen.queryByPlaceholderText('Search Codex models…')).toBeNull();
    expect(screen.queryByRole('group', { name: 'Codex' })).toBeNull();
  });

  it('searches an agent’s models only above eight, inline on a desktop and behind a magnifier on a phone (R3-4)', async () => {
    const nine = Array.from({ length: 9 }, (_, index) => ({ id: `gpt-5.${index}`, name: `GPT-5.${index}` }));
    const manyCodex = (): AgentHostPlacementTarget => {
      const target = codex();
      return { ...target, externalAgents: [{ ...target.externalAgents![0]!, models: nine, defaultModel: 'gpt-5.0' }] };
    };
    state.placements = [manyCodex()];
    renderSheet();
    await openSheet();
    await userEvent.click(screen.getByRole('button', { name: 'Agent: Tau. Change' }));
    await userEvent.click(screen.getByRole('option', { name: 'Codex' }));
    expect(screen.getByPlaceholderText('Search Codex models…')).toHaveFocus();
    cleanup();

    viewport.isMobile = true;
    try {
      renderSheet();
      await userEvent.click(screen.getByRole('button', { name: /^Agent and model/u }));
      fireEvent.click(screen.getByRole('button', { name: 'Agent: Tau. Change' }));
      fireEvent.click(screen.getByRole('option', { name: 'Codex' }));
      /* The sheet's header holds the title and a magnifier; the field opens, focused, only on a tap. */
      expect(screen.queryByPlaceholderText('Search Codex models…')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Search' }));
      expect(screen.getByPlaceholderText('Search Codex models…')).toHaveFocus();
      fireEvent.click(screen.getByRole('button', { name: 'Close search' }));
      expect(screen.getByRole('button', { name: 'Search' })).toHaveFocus();
    } finally {
      viewport.isMobile = false;
    }
  });

  describe('pinned models', () => {
    it('lists pinned models first, and pins from the row without choosing the model', async () => {
      models.pinnedIds = [fable.id];
      renderSheet();
      await openSheet();
      await userEvent.click(screen.getByRole('button', { name: 'Model: Fable 5.1. Change' }));

      expect(within(screen.getByRole('group', { name: 'Pinned' })).getByRole('option')).toMatchTextContent(
        /^Fable 5\.1/u,
      );
      expect(within(screen.getByRole('group', { name: 'Anthropic' })).getByRole('option')).toMatchTextContent(
        /^Haiku 5\.5/u,
      );
      expect(screen.getByRole('button', { name: 'Pin Fable 5.1' })).toHaveAttribute('aria-pressed', 'true');

      const pin = screen.getByRole('button', { name: 'Pin Haiku 5.5' });
      expect(pin).toHaveAttribute('aria-pressed', 'false');
      expect(pin).toHaveAttribute('tabindex', '-1');
      await userEvent.click(pin);
      expect(setPinned).toHaveBeenCalledWith(haiku, true);
      expect(setActiveModel).not.toHaveBeenCalled();
    });

    it('toggles the highlighted model’s pin on Shift+Enter, while Enter still chooses', async () => {
      renderSheet();
      await openSheet();
      await userEvent.click(screen.getByRole('button', { name: 'Model: Fable 5.1. Change' }));

      await userEvent.keyboard('{Shift>}{Enter}{/Shift}');
      expect(setPinned).toHaveBeenCalledWith(fable, true);
      expect(setActiveModel).not.toHaveBeenCalled();

      await userEvent.keyboard('{ArrowUp}{Enter}');
      expect(setActiveModel).toHaveBeenCalledWith(haiku.id);
    });

    it('offers no pin, and Shift+Enter pins nothing, while the pinning flag is off', async () => {
      models.isPinningEnabled = false;
      renderSheet();
      await openSheet();
      await userEvent.click(screen.getByRole('button', { name: 'Model: Fable 5.1. Change' }));

      expect(screen.queryByRole('button', { name: /^Pin / })).toBeNull();
      expect(screen.queryByRole('group', { name: 'Pinned' })).toBeNull();
      await userEvent.keyboard('{Shift>}{Enter}{/Shift}');
      expect(setPinned).not.toHaveBeenCalled();
    });

    it('offers no pin on an external agent’s models', async () => {
      state.placements = [codex()];
      renderSheet();
      await openSheet();
      await userEvent.click(screen.getByRole('button', { name: 'Agent: Tau. Change' }));
      await userEvent.click(screen.getByRole('option', { name: 'Codex' }));

      expect(screen.getByRole('option', { name: 'GPT-5.6-Sol' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^Pin /u })).toBeNull();
    });
  });
});
