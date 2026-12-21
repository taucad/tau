// @vitest-environment jsdom
import type { Editor } from '@tiptap/core';
import { desktopAgentHostId } from '@taucad/project-core/agent-host-id';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { cookieName } from '@taucad/ui-core/constants/cookie.constants';
import { store as preferences } from '#hooks/use-cookie.js';
import { metaConfig } from '#constants/meta.constants.js';
import userEvent from '@testing-library/user-event';
import type { captureDictation } from '#components/dictation/dictation-capture.js';
import type { transcribeDictation } from '#components/dictation/dictation-client.js';
import type { AcpSessionData } from '@taucad/chat';
import type { CadReference } from '@taucad/chat/references';
import type { EarlyChatInput } from '#components/chat/chat-early-input.js';
import type { PaintedSendVerdict } from '#components/chat/chat-textarea-desktop.js';
import { settleQueuedSend } from '#lib/queued-send-outcome.js';
import { kernelConfigurations } from '@taucad/types/constants';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import type { ChatComposerContextValue } from '#hooks/active-chat-provider.js';
import type { AgentHostPlacementTarget } from '#lib/agent-host-placement.js';
import type { AgentConfig } from '#components/chat/use-agent-config.js';

const dictationDependencies = vi.hoisted(() => ({
  available: false,
  capture: vi.fn<typeof captureDictation>(),
  transcribe: vi.fn<typeof transcribeDictation>(),
}));
vi.mock('#components/dictation/dictation-capture.js', () => ({ captureDictation: dictationDependencies.capture }));
vi.mock('#components/dictation/dictation-client.js', () => ({
  fetchDictationStatus: async () => ({ available: dictationDependencies.available }),
  transcribeDictation: dictationDependencies.transcribe,
}));

afterEach(() => {
  vi.restoreAllMocks();
});

const manifoldKernel = kernelConfigurations.find((k) => k.id === 'manifold')!;
const execution: { current: ChatComposerContextValue['execution']['execution'] } = {
  current: { kind: 'tau', model: 'm' },
};
const setActiveExecution = vi.fn();
/* The chat whose draft the composer edits; the composer stays mounted when the person moves to another chat. */
const draftOwner: { current: unknown } = { current: undefined };
const placements: { current: readonly AgentHostPlacementTarget[] } = { current: [] };

vi.mock('#hooks/active-chat-provider.js', () => ({
  useChatComposer: () => ({
    kernel: {
      kernelId: manifoldKernel.id,
      kernel: manifoldKernel,
      setActiveKernel: vi.fn(),
      preference: manifoldKernel.id,
      setActivePreference: vi.fn(),
    },
    execution: { execution: execution.current, setActiveExecution },
    draftActorRef: draftOwner.current,
    contextUsage: undefined,
  }),
}));

const keybindings = vi.hoisted(() => new Map<string, { callback: () => void; enabled: () => boolean }>());
vi.mock('@taucad/ui/components/keyboard', () => ({
  useKeybinding: (
    combination: { key: string },
    callback: () => void,
    options?: { enabled?: boolean | (() => boolean) },
  ) => {
    const enabled = options?.enabled ?? true;
    keybindings.set(combination.key, {
      callback,
      enabled: () => (typeof enabled === 'function' ? enabled() : enabled),
    });
    return { formattedKeyCombination: '⌘.' };
  },
}));

/* The trigger's name, or its placeholder while the catalog has not named the model. */
const triggerName = vi.hoisted(() => ({ slot: 'trigger-model' as 'trigger-model' | 'trigger-model-placeholder' }));

/* The sheet has its own suite; here it only has to sit beside Send. */
vi.mock('#components/chat/chat-agent-sheet.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ChatAgentSheet: ({ agentConfig }: { readonly agentConfig: AgentConfig }) => (
    <button
      type='button'
      data-slot='agent-trigger'
      data-reasoning={agentConfig.options.find((option) => option.category === 'thought_level')?.currentValue}
    >
      <span data-slot={triggerName.slot}>Agent and model</span>
    </button>
  ),
}));

/* The + menu has its own tests (`chat-add-menu.test.tsx`); here it is the bar's first control, and it hands the
   chat's permission mode to the menu's Permission row (OP5), drawn here as one button per mode. */
vi.mock('#components/chat/chat-add-menu.js', () => ({
  ChatAddMenu: ({
    permission,
  }: {
    readonly permission?: {
      readonly current: { readonly name: string };
      readonly options: ReadonlyArray<{ readonly value: string; readonly name: string }>;
      readonly select: (value: string) => void;
    };
  }) => (
    <>
      <button type='button' aria-label='Add context'>
        +
      </button>
      {permission ? (
        <ul aria-label={`Permission: ${permission.current.name}`} data-slot='permission-rows'>
          {permission.options.map((option) => (
            <li key={option.value}>
              <button
                type='button'
                onClick={() => {
                  permission.select(option.value);
                }}
              >
                {option.name}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  ),
}));

vi.mock('@taucad/ui-kit/icons/svg-icon', () => ({
  SvgIcon: ({ id }: { readonly id?: string }) => <span data-testid='svg-icon' data-icon={id} />,
}));

const catalogHealth = vi.hoisted(() => ({
  status: 'ready' as 'registering' | 'ready' | 'error' | 'closed',
  retry: vi.fn(),
}));
vi.mock('#hooks/use-skills-catalog.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useSkillsCatalog: () => [],
  useSkillsCatalogState: () => ({ commands: [], prompt: [], status: catalogHealth.status, retry: catalogHealth.retry }),
}));

vi.mock('#hooks/use-cad-agent-config.js', () => ({
  useAgentHostPlacements: () => ({ targets: placements.current, loading: false }),
}));

const { ChatTextareaBar, ChatTextareaDesktop, acpCommandToSlashCommand } =
  await import('#components/chat/chat-textarea-desktop.js');

const noop = (): void => undefined;
const asyncNoop = async (): Promise<void> => undefined;

const codexSession: AcpSessionData = {
  type: 'acp-session',
  id: 'state',
  agentId: 'codex',
  hostId: desktopAgentHostId,
  commands: [],
  configOptions: [
    {
      type: 'select',
      id: 'mode',
      name: 'Approval',
      category: 'mode',
      currentValue: 'read-only',
      options: [
        { value: 'read-only', name: 'Ask for approval' },
        { value: 'agent', name: 'Approve for me' },
      ],
    },
  ],
};

const renderBar = (
  options: {
    readonly acpSessionData?: AcpSessionData;
    readonly enableContextActions?: boolean;
    readonly attachmentInputSupported?: boolean;
    readonly sendRefusal?: string;
    readonly handleFileSelect?: () => void;
    readonly handleAtButtonClick?: () => void;
  } = {},
) =>
  render(
    <TooltipProvider>
      <ChatTextareaBar
        composerMode='main'
        containerReference={{ current: null }}
        enableContextActions={options.enableContextActions ?? true}
        enableKernelSelector
        acpSessionData={options.acpSessionData}
        status='ready'
        focusEditor={noop}
        handleAtButtonClick={options.handleAtButtonClick ?? noop}
        handleFileSelect={options.handleFileSelect ?? noop}
        attachmentInputSupported={options.attachmentInputSupported ?? true}
        fileInputReference={{ current: null }}
        attachmentAccept='image/png,application/pdf'
        handleFileChange={noop}
        isSubmitting={false}
        sendRefusal={options.sendRefusal}
        describedBy={undefined}
        formattedCancelKeyCombination='⇧⌘⌫'
        handleSubmit={asyncNoop}
        handleCancelClick={noop}
      />
    </TooltipProvider>,
  );

describe('ChatTextareaBar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    keybindings.clear();
    execution.current = { kind: 'tau', model: 'm' };
    placements.current = [];
  });

  it('lays out [+][model pill] … [Send], with no mode control in the bar (D6, OP5, OP24, Q11, Q16)', () => {
    const { container } = renderBar();

    const left = container.querySelector('[data-slot=composer-left]')!;
    const right = container.querySelector('[data-slot=composer-right]')!;
    expect(
      [...left.querySelectorAll('button')].map((button) => button.getAttribute('aria-label') ?? button.textContent),
    ).toEqual(['Add context', 'Agent and model']);
    expect(screen.queryByRole('button', { name: 'Add' })).toBeNull();
    expect([...right.querySelectorAll('button')].map((button) => button.textContent || button.ariaLabel)).toEqual([
      'Send',
    ]);
    expect(screen.queryByRole('button', { name: /branch/iu })).toBeNull();
    expect(screen.queryByRole('button', { name: /credits/iu })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Mode/u })).toBeNull();
  });

  it('gives Send its refusal while staying focusable (F14)', () => {
    renderBar({ sendRefusal: 'Write a message first' });

    expect(screen.getByRole('button', { name: 'Send' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('shows an external agent’s permission mode as the + menu’s Permission row, and steps it with ⌘. (C5, OP5)', () => {
    execution.current = { kind: 'acp', hostId: desktopAgentHostId, agentId: 'codex' };
    renderBar({ acpSessionData: codexSession });

    expect(screen.queryByRole('button', { name: /^Mode/u })).toBeNull();
    expect(screen.getByRole('list', { name: 'Permission: Ask for approval' })).toBeInTheDocument();
    act(() => {
      const binding = keybindings.get('.');
      if (binding?.enabled()) {
        binding.callback();
      }
    });
    expect(setActiveExecution).toHaveBeenLastCalledWith({
      kind: 'acp',
      hostId: 'desktop',
      agentId: 'codex',
      config: { mode: 'agent' },
    });
  });

  it('should offer discovered Grok permissions before the first turn and store the selected execution', async () => {
    // JSDOM omits the browser scrolling primitive used by the real command menu.
    globalThis.HTMLElement.prototype.scrollIntoView = vi.fn();
    execution.current = { kind: 'acp', hostId: desktopAgentHostId, agentId: 'grok' };
    placements.current = [
      {
        hostId: desktopAgentHostId,
        rung: 'in-process',
        label: 'This Mac',
        workspaceRoot: '',
        online: true,
        externalAgents: [
          {
            id: 'grok',
            displayName: 'Grok Build',
            models: [],
            configOptions: [
              {
                type: 'select',
                id: 'tau.grok.permissions',
                category: 'mode',
                name: 'Permissions',
                currentValue: 'ask',
                options: [
                  { value: 'ask', name: 'Ask' },
                  { value: 'always-approve', name: 'Always approve' },
                ],
              },
            ],
          },
        ],
      },
    ];
    renderBar();
    const rows = await screen.findByRole('list', { name: 'Permission: Ask' });
    await userEvent.click(within(rows).getByRole('button', { name: 'Always approve' }));
    expect(setActiveExecution).toHaveBeenLastCalledWith({
      kind: 'acp',
      hostId: 'desktop',
      agentId: 'grok',
      config: { 'tau.grok.permissions': 'always-approve' },
    });
  });

  it('passes the host-discovered reasoning option to the pre-project agent control', () => {
    execution.current = { kind: 'acp', hostId: desktopAgentHostId, agentId: 'codex', model: 'gpt-6-astra' };
    placements.current = [
      {
        hostId: desktopAgentHostId,
        rung: 'in-process',
        label: 'This Mac',
        workspaceRoot: '',
        online: true,
        externalAgents: [
          {
            id: 'codex',
            displayName: 'Codex',
            defaultModel: 'gpt-6-sol',
            models: [
              { id: 'gpt-6-sol', name: 'Sol' },
              {
                id: 'gpt-6-astra',
                name: 'Astra',
                thoughtLevel: {
                  type: 'select',
                  id: 'reasoning_effort',
                  name: 'Reasoning effort',
                  category: 'thought_level',
                  currentValue: 'medium',
                  options: [
                    { value: 'medium', name: 'Medium' },
                    { value: 'high', name: 'High' },
                  ],
                },
              },
            ],
          },
        ],
      },
    ];
    renderBar();
    expect(screen.getByRole('button', { name: 'Agent and model' })).toHaveAttribute('data-reasoning', 'medium');
  });

  it('leaves ⌘. and ⌘/ to an edit box that has focus (F6)', () => {
    execution.current = { kind: 'acp', hostId: desktopAgentHostId, agentId: 'codex' };
    renderBar({ acpSessionData: codexSession });
    const edit = document.createElement('div');
    edit.dataset['chatComposer'] = 'edit';
    const input = document.createElement('input');
    edit.append(input);
    document.body.append(edit);
    input.focus();

    expect(keybindings.get('.')?.enabled()).toBe(false);
    edit.remove();
  });
});

describe('ACP slash commands', () => {
  it('preserves dollar-prefixed skills and adds the native slash only to ordinary commands', () => {
    expect(acpCommandToSlashCommand({ name: '$brep-design', description: 'BRep' }, 'codex')).toMatchObject({
      id: '$brep-design',
      label: '$brep-design',
      group: 'Commands',
      source: 'codex',
    });
    expect(acpCommandToSlashCommand({ name: 'compact', description: 'Compact' }, 'codex')).toMatchObject({
      id: '/compact',
      label: '/compact',
    });
  });
});

describe('ChatTextareaDesktop draft rehydration', () => {
  beforeEach(() => {
    dictationDependencies.available = false;
    catalogHealth.status = 'ready';
    catalogHealth.retry.mockClear();
  });
  const renderComposer = (
    inputText: string,
    acpSessionData: AcpSessionData,
    options: {
      canResume?: boolean;
      hasCommentWords?: boolean;
      handleSubmit?: (
        text?: string,
        references?: readonly CadReference[],
        options?: Readonly<{ signal?: AbortSignal; sendNow?: boolean }>,
      ) => Promise<void>;
      useTauSkills?: boolean;
      status?: 'ready' | 'submitted' | 'streaming';
      /** A turn holds the chat, so Stop replaces Send. */
      canStop?: boolean;
      isSubmitting?: boolean;
      /** Read at each render, as the composer's submit hook would flip it while its submit is in flight. */
      submitting?: { current: boolean };
      handleCancelClick?: () => void;
      mode?: 'main' | 'edit';
      enableAutoFocus?: boolean;
      enableMobileCollapse?: boolean;
      isFocused?: boolean;
      earlyInput?: EarlyChatInput;
      setDraftText?: (text: string) => void;
      isSubmitDisabled?: boolean;
      /** Read at each render, so a row can change the verdict between renders. */
      paintedSendVerdict?: { current: PaintedSendVerdict | undefined };
    } = {},
  ) => {
    const { canResume = false, handleSubmit = asyncNoop } = options;
    const element = (
      session: AcpSessionData,
      text = inputText,
      isSubmitDisabled = options.isSubmitDisabled,
    ): React.JSX.Element => (
      <TooltipProvider>
        <ChatTextareaDesktop
          earlyInput={options.earlyInput}
          paintedSendVerdict={options.paintedSendVerdict?.current}
          isSubmitDisabled={isSubmitDisabled}
          enableAutoFocus={options.enableAutoFocus ?? false}
          mode={options.mode}
          enableMobileCollapse={options.enableMobileCollapse}
          isFocused={options.isFocused}
          dragKind={undefined}
          isSubmitting={options.submitting?.current ?? options.isSubmitting ?? false}
          isAttaching={false}
          hasCommentWords={options.hasCommentWords}
          canResume={canResume}
          inputText={text}
          attachments={[]}
          attachmentDirectory={undefined}
          sendBlockReason={undefined}
          attachmentAccept='image/png'
          attachmentInputSupported
          status={options.status ?? 'ready'}
          canStop={options.canStop ?? false}
          formattedCancelKeyCombination='⇧⌘⌫'
          treeService={undefined}
          chats={[]}
          setDraftText={options.setDraftText ?? noop}
          acpAgentId={options.useTauSkills ? undefined : 'codex'}
          acpSessionData={session}
          fileInputReference={{ current: null }}
          containerReference={{ current: null }}
          focusEditorRef={{ current: undefined }}
          addContextChipsRef={{ current: undefined }}
          addContextReferencesRef={{ current: undefined }}
          handleSubmit={handleSubmit}
          handleCancelClick={options.handleCancelClick ?? noop}
          handleDragOver={noop}
          handleDragLeave={noop}
          handleDrop={asyncNoop}
          handlePaste={() => false}
          handleFileSelect={noop}
          handleFileChange={noop}
          handleAddImage={noop}
          onScreenshotAction={noop}
          handleTextareaBlur={noop}
          removeAttachment={noop}
        />
      </TooltipProvider>
    );
    const view = render(element(acpSessionData));
    return {
      ...view,
      rerenderWith: (session: AcpSessionData, text?: string, isSubmitDisabled?: boolean): void => {
        view.rerender(element(session, text, isSubmitDisabled));
      },
    };
  };

  it.each(['main', 'edit'] as const)(
    'should focus the %s draft after rehydration without moving an edit to its end',
    async (mode) => {
      // The jsdom environment supplies selection, but not the layout methods ProseMirror uses to scroll it.
      const createRange = document.createRange.bind(document);
      vi.spyOn(document, 'createRange').mockImplementation(() =>
        Object.assign(createRange(), {
          getClientRects: () => [],
          getBoundingClientRect: () => new DOMRect(),
        }),
      );
      const text = 'A restored message with several words';
      renderComposer(text, codexSession, { mode, enableAutoFocus: true });

      await waitFor(() => {
        const selection = globalThis.getSelection();
        expect(screen.getByRole('textbox')).toHaveFocus();
        expect(selection?.anchorNode?.textContent).toBe(text);
        expect(selection?.anchorOffset).toBe(mode === 'edit' ? 0 : text.length);
      });
    },
  );

  /* Review round 2: a painted draft's selection is carried, as an edit's is (P-a). */
  it("should carry a painted draft's selection into the editor", async () => {
    const createRange = document.createRange.bind(document);
    vi.spyOn(document, 'createRange').mockImplementation(() =>
      Object.assign(createRange(), {
        getClientRects: () => [],
        getBoundingClientRect: () => new DOMRect(),
      }),
    );
    renderComposer('Make a gear', codexSession, {
      earlyInput: {
        text: 'Make a gear',
        edited: false,
        focused: true,
        focusUnclaimed: false,
        start: 0,
        end: 11,
        direction: 'none',
        scrollTop: 0,
        submitQueued: false,
        prefilled: true,
      },
    });
    await waitFor(() => {
      expect(screen.getByRole('textbox')).toHaveFocus();
      expect(globalThis.getSelection()?.toString()).toBe('Make a gear');
    });
  });

  /* R11: Home's native input held focus, with the composer's outline, until this replaced it. The editor
   * takes focus in the same commit, so no frame paints the box unfocused and no key typed during the
   * handover lands on the page. */
  it('should hand focus to the editor in the commit that replaces a focused native input', () => {
    const createRange = document.createRange.bind(document);
    vi.spyOn(document, 'createRange').mockImplementation(() =>
      Object.assign(createRange(), {
        getClientRects: () => [],
        getBoundingClientRect: () => new DOMRect(),
      }),
    );
    renderComposer('', codexSession, {
      enableAutoFocus: true,
      earlyInput: {
        text: '',
        edited: false,
        focused: true,
        focusUnclaimed: false,
        start: 0,
        end: 0,
        direction: 'none',
        scrollTop: 0,
        submitQueued: false,
      },
    });
    // No waiting: a frame's delay is where typed keys were lost.
    expect(screen.getByRole('textbox')).toHaveFocus();
    const box = screen.getByRole('textbox').closest<HTMLElement>(String.raw`.group\/chat-textarea`)!;
    // The editor's own focus outline has taken over from the handover outline.
    expect(box).not.toHaveClass('focus-outline');
    expect(box).toHaveClass('has-[.tiptap:focus-visible]:focus-outline');
  });

  it('should leave focus where it moved and drop the handover outline', () => {
    const other = document.createElement('button');
    document.body.append(other);
    other.focus();
    try {
      renderComposer('', codexSession, {
        earlyInput: {
          text: '',
          edited: false,
          focused: true,
          focusUnclaimed: false,
          start: 0,
          end: 0,
          direction: 'none',
          scrollTop: 0,
          submitQueued: false,
        },
      });
      const box = screen.getByRole('textbox').closest<HTMLElement>(String.raw`.group\/chat-textarea`)!;
      expect(box).not.toHaveClass('focus-outline');
      expect(other).toHaveFocus();
    } finally {
      other.remove();
    }
  });

  /* P4: Enter in the native input before the editor existed is one send, made once it holds the adopted text. */
  describe('a submit queued in the native input', () => {
    const queued = (text: string): EarlyChatInput => ({
      text,
      edited: true,
      focused: true,
      focusUnclaimed: false,
      start: text.length,
      end: text.length,
      direction: 'none',
      scrollTop: 0,
      submitQueued: true,
    });
    beforeEach(() => {
      const createRange = document.createRange.bind(document);
      vi.spyOn(document, 'createRange').mockImplementation(() =>
        Object.assign(createRange(), {
          getClientRects: () => [],
          getBoundingClientRect: () => new DOMRect(),
        }),
      );
    });

    it('should send once, after adoption', async () => {
      const submit = vi.fn(async (_text?: string) => undefined);
      const view = renderComposer('Make a bracket.', codexSession, {
        handleSubmit: submit,
        earlyInput: queued('Make a bracket.'),
      });
      await vi.waitFor(() => {
        expect(submit).toHaveBeenCalledOnce();
      });
      view.rerenderWith(codexSession);
      await act(async () => {
        await Promise.resolve();
      });
      expect(submit).toHaveBeenCalledOnce();
    });

    /* The draft the composer last knew can still be the previous one when the queued send runs: the adopted text
     * travels with the send instead of being read back from the parent. */
    it('should send the adopted text, not the previous draft', async () => {
      const submit = vi.fn(async (_text?: string) => undefined);
      renderComposer('An older draft.', codexSession, {
        handleSubmit: submit,
        earlyInput: queued('Make a bracket.'),
      });
      await vi.waitFor(() => {
        expect(submit).toHaveBeenCalledOnce();
      });
      expect(submit.mock.calls[0]?.[0]).toBe('Make a bracket.');
    });

    /* A first visit has no model until the catalog answers, and a send then is refused: the queued one waits for it. */
    it('should keep the send queued until the chat has a model to send with', async () => {
      const submit = vi.fn(async (_text?: string) => undefined);
      execution.current = { kind: 'tau', model: '' };
      const view = renderComposer('Make a bracket.', codexSession, {
        handleSubmit: submit,
        earlyInput: queued('Make a bracket.'),
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(submit).not.toHaveBeenCalled();

      execution.current = { kind: 'tau', model: 'm' };
      view.rerenderWith(codexSession);

      await vi.waitFor(() => {
        expect(submit).toHaveBeenCalledOnce();
      });
      expect(submit.mock.calls[0]?.[0]).toBe('Make a bracket.');
    });

    /* STO-25 SP5: the composer mounts and takes the native input before the catalog names a model; only the send
     * waits for it. */
    it('should mount the editor with the queued text before the catalog names a model, and send only once it has', async () => {
      const submit = vi.fn(async (_text?: string) => undefined);
      execution.current = { kind: 'tau', model: '' };
      try {
        const view = renderComposer('Make a bracket.', codexSession, {
          handleSubmit: submit,
          earlyInput: queued('Make a bracket.'),
        });
        expect(await screen.findByRole('textbox')).toHaveTextContent('Make a bracket.');
        await act(async () => {
          await Promise.resolve();
        });
        expect(submit).not.toHaveBeenCalled();

        execution.current = { kind: 'tau', model: 'm' };
        view.rerenderWith(codexSession);

        await vi.waitFor(() => {
          expect(submit).toHaveBeenCalledOnce();
        });
      } finally {
        execution.current = { kind: 'tau', model: 'm' };
      }
    });

    /* Any edit after the Enter cancels it, as in the native input: an edit undone back to the same text included. */
    it('should drop the queued send after an edit, even one undone back to the queued text', async () => {
      const submit = vi.fn(async (_text?: string) => undefined);
      const view = renderComposer('Make a bracket.', codexSession, {
        handleSubmit: submit,
        isSubmitDisabled: true,
        earlyInput: queued('Make a bracket.'),
      });
      const editor = view.container.querySelector<HTMLElement & { editor?: Editor }>('.ProseMirror')?.editor;
      expect(editor).toBeDefined();
      act(() => {
        editor!.commands.insertContent('!');
      });
      act(() => {
        editor!.commands.undo();
      });
      expect(editor!.getText()).toBe('Make a bracket.');

      view.rerenderWith(codexSession, undefined, false);
      await act(async () => {
        await Promise.resolve();
      });

      expect(submit).not.toHaveBeenCalled();
    });

    /* The composer stays mounted when the person moves to another chat: the Enter was for the chat it was pressed in. */
    it('should drop the queued send when the composer moves to another chat', async () => {
      const submit = vi.fn(async (_text?: string) => undefined);
      draftOwner.current = { chat: 'one' };
      onTestFinished(() => {
        draftOwner.current = undefined;
      });
      const view = renderComposer('Make a bracket.', codexSession, {
        handleSubmit: submit,
        isSubmitDisabled: true,
        earlyInput: queued('Make a bracket.'),
      });
      await act(async () => {
        await Promise.resolve();
      });

      draftOwner.current = { chat: 'two' };
      view.rerenderWith(codexSession, 'The other chat draft.', true);
      await act(async () => {
        await Promise.resolve();
      });
      view.rerenderWith(codexSession, 'The other chat draft.', false);
      await act(async () => {
        await Promise.resolve();
      });

      expect(submit).not.toHaveBeenCalled();
    });

    /* Send while dictating stops the recording first and sends its words; the queued send cannot, so it waits. */
    it('should keep the send queued while dictation is running', async () => {
      dictationDependencies.available = true;
      dictationDependencies.capture.mockResolvedValue({
        finish: async () => new Blob([], { type: 'audio/wav' }),
        cancel: noop,
      });
      const submit = vi.fn(async (_text?: string) => undefined);
      const view = renderComposer('Make a bracket.', codexSession, {
        handleSubmit: submit,
        isSubmitDisabled: true,
        earlyInput: queued('Make a bracket.'),
      });
      await userEvent.click(await screen.findByRole('button', { name: 'Dictate' }));
      await screen.findByRole('button', { name: 'Stop dictation' });

      view.rerenderWith(codexSession, undefined, false);
      await act(async () => {
        await Promise.resolve();
      });

      expect(submit).not.toHaveBeenCalled();
    });

    /* A send that is not permitted yet stays queued; the gesture is spent only when it is sent. */
    it('should keep the send queued while sending is not permitted, then send once', async () => {
      const submit = vi.fn(async (_text?: string) => undefined);
      const view = renderComposer('Make a bracket.', codexSession, {
        handleSubmit: submit,
        isSubmitDisabled: true,
        earlyInput: queued('Make a bracket.'),
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(submit).not.toHaveBeenCalled();
      view.rerenderWith(codexSession, undefined, false);
      await vi.waitFor(() => {
        expect(submit).toHaveBeenCalledOnce();
      });
      expect(submit.mock.calls[0]?.[0]).toBe('Make a bracket.');
      view.rerenderWith(codexSession, undefined, false);
      await act(async () => {
        await Promise.resolve();
      });
      expect(submit).toHaveBeenCalledOnce();
    });
  });

  /* One editor serves every chat, so its undo history has to end where the draft it edits ends. */
  describe('undo after the composer moves to another chat', () => {
    const editorOf = (container: HTMLElement): Editor => {
      const editor = container.querySelector<HTMLElement & { editor?: Editor }>('.ProseMirror')?.editor;
      expect(editor).toBeDefined();
      return editor!;
    };
    const settle = async (): Promise<void> => {
      await act(async () => {
        await Promise.resolve();
      });
    };
    /* The history plugin groups steps made within 500 ms; a chat switch comes long after the last keystroke. */
    const later = (): void => {
      vi.setSystemTime(Date.now() + 2000);
    };
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      draftOwner.current = { chat: 'one' };
    });
    afterEach(() => {
      vi.useRealTimers();
      draftOwner.current = undefined;
    });

    it("should not bring the previous chat's draft back over this chat's", async () => {
      const setDraftText = vi.fn<(text: string) => void>();
      const view = renderComposer('', codexSession, { setDraftText });
      const editor = editorOf(view.container);
      act(() => {
        editor.commands.insertContent('A plan for chat one');
      });
      view.rerenderWith(codexSession, 'A plan for chat one');
      await settle();
      setDraftText.mockClear();
      later();

      draftOwner.current = { chat: 'two' };
      view.rerenderWith(codexSession, 'The other chat draft.');
      await settle();
      later();
      act(() => {
        editor.commands.undo();
      });

      expect(editor.getText()).toBe('The other chat draft.');
      expect(setDraftText).not.toHaveBeenCalled();
    });

    it("should not bring the previous chat's draft into an empty chat", async () => {
      const setDraftText = vi.fn<(text: string) => void>();
      const view = renderComposer('', codexSession, { setDraftText });
      const editor = editorOf(view.container);
      act(() => {
        editor.commands.insertContent('A plan for chat one');
      });
      view.rerenderWith(codexSession, 'A plan for chat one');
      await settle();
      setDraftText.mockClear();
      later();

      draftOwner.current = { chat: 'two' };
      view.rerenderWith(codexSession, '');
      await settle();
      later();
      act(() => {
        editor.commands.undo();
      });

      expect(editor.getText()).toBe('');
      expect(setDraftText).not.toHaveBeenCalled();
    });

    it('should not bring back text the person deleted in the previous chat when both drafts are empty', async () => {
      const setDraftText = vi.fn<(text: string) => void>();
      const view = renderComposer('', codexSession, { setDraftText });
      const editor = editorOf(view.container);
      act(() => {
        editor.commands.insertContent('A plan for chat one');
      });
      later();
      act(() => {
        editor.commands.clearContent(true);
      });
      view.rerenderWith(codexSession, '');
      await settle();
      setDraftText.mockClear();
      later();

      draftOwner.current = { chat: 'two' };
      view.rerenderWith(codexSession, '');
      await settle();
      later();
      act(() => {
        editor.commands.undo();
      });

      expect(editor.getText()).toBe('');
      expect(setDraftText).not.toHaveBeenCalled();
    });

    /* The chat moved to can report its draft after the switch: empty first, then the text its draft restores. */
    it('should not undo a draft that arrives after the switch back to empty', async () => {
      const setDraftText = vi.fn<(text: string) => void>();
      const view = renderComposer('', codexSession, { setDraftText });
      const editor = editorOf(view.container);
      act(() => {
        editor.commands.insertContent('A plan for chat one');
      });
      view.rerenderWith(codexSession, 'A plan for chat one');
      await settle();
      later();

      draftOwner.current = { chat: 'two' };
      view.rerenderWith(codexSession, '');
      await settle();
      later();
      view.rerenderWith(codexSession, 'The restored draft.');
      await settle();
      setDraftText.mockClear();
      later();
      act(() => {
        editor.commands.undo();
      });

      expect(editor.getText()).toBe('The restored draft.');
      expect(setDraftText).not.toHaveBeenCalled();
    });

    it('should still undo an edit made in the chat the composer moved to', async () => {
      const view = renderComposer('', codexSession);
      const editor = editorOf(view.container);
      draftOwner.current = { chat: 'two' };
      view.rerenderWith(codexSession, 'The other chat draft.');
      await settle();
      later();
      act(() => {
        editor.commands.focus('end');
        editor.commands.insertContent(' More.');
      });
      expect(editor.getText()).toBe('The other chat draft. More.');

      act(() => {
        editor.commands.undo();
      });

      expect(editor.getText()).toBe('The other chat draft.');
    });
  });

  it('should not draw a focus outline when the native input was not focused', () => {
    renderComposer('', codexSession, {
      earlyInput: {
        text: '',
        edited: false,
        focused: false,
        focusUnclaimed: true,
        start: 0,
        end: 0,
        direction: 'none',
        scrollTop: 0,
        submitQueued: false,
      },
    });
    const box = screen.getByRole('textbox').closest<HTMLElement>(String.raw`.group\/chat-textarea`)!;
    expect(box).not.toHaveClass('focus-outline');
  });

  /* A15d (C10, H-f, F7): Enter pressed before this composer was here is replayed once, through the submit Enter calls. */
  /* Mod+Enter during a turn sends the draft now (stopping the turn) even while Queue follow-ups holds Enter's sends. */
  it.each([
    { canStop: true, mode: 'main', isFocused: true, enabled: true },
    { canStop: false, mode: 'main', isFocused: true, enabled: false },
    { canStop: true, mode: 'edit', isFocused: true, enabled: false },
    { canStop: true, mode: 'main', isFocused: false, enabled: false },
  ] as const)(
    'should offer the send-now chord ($enabled) with a turn $canStop in a $mode composer focused $isFocused',
    async ({ canStop, mode, isFocused, enabled }) => {
      /* Focus lets ProseMirror scroll the selection into view on a later tick, which measures a range jsdom lacks. */
      const createRange = document.createRange.bind(document);
      vi.spyOn(document, 'createRange').mockImplementation(() =>
        Object.assign(createRange(), {
          getClientRects: () => [],
          getBoundingClientRect: () => new DOMRect(),
        }),
      );
      const handleSubmit = vi.fn(asyncNoop);
      renderComposer('Make it hyper realistic', codexSession, { handleSubmit, canStop, mode, status: 'streaming' });
      const editor = await screen.findByRole('textbox');
      if (isFocused) {
        act(() => {
          editor.focus();
        });
      }
      const chord = keybindings.get('Enter');
      expect(chord?.enabled()).toBe(enabled);
      if (!enabled) {
        return;
      }
      act(() => {
        chord?.callback();
      });
      await waitFor(() => {
        expect(handleSubmit).toHaveBeenCalledOnce();
      });
      expect(handleSubmit.mock.calls[0]).toEqual([undefined, undefined, { sendNow: true }]);
    },
  );

  it('should replay a queued send once, through the submit Enter calls', async () => {
    const handleSubmit = vi.fn(asyncNoop);
    const earlyInput: EarlyChatInput = {
      text: 'Make a bracket.',
      edited: true,
      focused: true,
      focusUnclaimed: false,
      start: 15,
      end: 15,
      direction: 'none',
      scrollTop: 0,
      submitQueued: true,
    };
    const view = renderComposer('Make a bracket.', codexSession, { earlyInput, handleSubmit });
    await waitFor(() => {
      expect(handleSubmit).toHaveBeenCalledOnce();
    });
    view.rerenderWith(codexSession);
    await Promise.resolve();
    expect(handleSubmit).toHaveBeenCalledOnce();
  });

  const queuedEarlyInput: EarlyChatInput = {
    text: 'Make a bracket.',
    edited: true,
    focused: true,
    focusUnclaimed: false,
    start: 15,
    end: 15,
    direction: 'none',
    scrollTop: 0,
    submitQueued: true,
  };

  /* Ruling 2026-11-17T03:28Z: an Enter on a painted draft nobody edited queued visibly; it is replayed only when the chat's
   * record holds that text, and otherwise cancelled with the record's text shown and a status saying why. */
  describe('an Enter queued on a painted draft', () => {
    const paintedQueued: EarlyChatInput = {
      text: 'Fillet it',
      edited: false,
      focused: true,
      focusUnclaimed: false,
      start: 9,
      end: 9,
      direction: 'none',
      scrollTop: 0,
      submitQueued: true,
      prefilled: true,
    };

    it('should hold it, shown as queued, while the record is unread, and send it once the record holds the same text', async () => {
      const handleSubmit = vi.fn(async (_text?: string) => undefined);
      const verdict: { current: PaintedSendVerdict | undefined } = { current: { kind: 'wait' } };
      const view = renderComposer('Fillet it', codexSession, {
        earlyInput: paintedQueued,
        handleSubmit,
        paintedSendVerdict: verdict,
      });
      await waitFor(() => {
        expect(view.container.querySelector('[data-queued-send]')).not.toBeNull();
      });
      /* Staging QA 2026-11-27 (recheck 3): the served input already said the queued send; adopting it says nothing
       * again. Send's pending state still shows it. */
      expect(screen.getByRole('status')).toBeEmptyDOMElement();
      await act(async () => {
        await Promise.resolve();
      });
      expect(handleSubmit).not.toHaveBeenCalled();

      verdict.current = { kind: 'send' };
      view.rerenderWith(codexSession, 'Fillet it');
      await waitFor(() => {
        expect(handleSubmit).toHaveBeenCalledOnce();
      });
      expect(handleSubmit.mock.calls[0]?.[0]).toBe('Fillet it');
    });

    it('should cancel it when the record holds another text, show that text, and say why', async () => {
      const handleSubmit = vi.fn(asyncNoop);
      const setDraftText = vi.fn();
      const verdict: { current: PaintedSendVerdict | undefined } = { current: { kind: 'wait' } };
      const view = renderComposer('Fillet it', codexSession, {
        earlyInput: paintedQueued,
        handleSubmit,
        setDraftText,
        paintedSendVerdict: verdict,
      });
      await waitFor(() => {
        expect(view.container.querySelector('[data-queued-send]')).not.toBeNull();
      });

      /* A record with no draft at all: the painted text is not the record's, so it goes too. */
      verdict.current = { kind: 'cancel', recordText: '' };
      view.rerenderWith(codexSession, 'Fillet it');
      await waitFor(() => {
        expect(screen.getByRole('status')).toHaveTextContent('Queued send cancelled: the saved draft differs.');
      });
      expect(view.container.querySelector('[data-queued-send]')).toBeNull();
      const editor = view.container.querySelector<HTMLElement & { editor?: Editor }>('.ProseMirror')?.editor;
      expect(editor!.getText()).toBe('');
      expect(setDraftText).toHaveBeenLastCalledWith('');
      await act(async () => {
        await Promise.resolve();
      });
      expect(handleSubmit).not.toHaveBeenCalled();
    });

    /* Review round 21: Home's record can still be unread at adoption; one that loads another text before the send is
     * permitted replaces the painted draft, and the queued Enter must not send that text. */
    it('should cancel it with the notice when the draft changes to another text before the send is permitted', async () => {
      const handleSubmit = vi.fn(asyncNoop);
      const view = renderComposer('Fillet it', codexSession, {
        earlyInput: paintedQueued,
        handleSubmit,
        isSubmitDisabled: true,
      });
      await waitFor(() => {
        expect(view.container.querySelector('[data-queued-send]')).not.toBeNull();
      });
      view.rerenderWith(codexSession, 'A hinge for the door', true);
      await act(async () => {
        await Promise.resolve();
      });
      view.rerenderWith(codexSession, 'A hinge for the door', false);
      await waitFor(() => {
        expect(screen.getByRole('status')).toHaveTextContent('Queued send cancelled: the saved draft differs.');
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(handleSubmit).not.toHaveBeenCalled();
      expect(view.container.querySelector('[data-queued-send]')).toBeNull();
    });

    /* Home decides at adoption (ruling 2026-11-17T03:43Z): its early input carries the cancellation and the record's text. */
    it('should cancel it with the same notice when the early input says the record holds another text', async () => {
      const handleSubmit = vi.fn(asyncNoop);
      const view = renderComposer('A hinge for the door', codexSession, {
        earlyInput: { ...paintedQueued, paintedSendCancelled: { recordText: 'A hinge for the door' } },
        handleSubmit,
      });
      await waitFor(() => {
        expect(screen.getByRole('status')).toHaveTextContent('Queued send cancelled: the saved draft differs.');
      });
      expect(view.container.querySelector('[data-queued-send]')).toBeNull();
      await act(async () => {
        await Promise.resolve();
      });
      expect(handleSubmit).not.toHaveBeenCalled();
    });
  });

  /* Home's creation location can still be loading at adoption (H-f): the queued send waits, shown on Send. */
  it('should hold a queued send, shown as queued, until nothing refuses it', async () => {
    const handleSubmit = vi.fn(asyncNoop);
    const view = renderComposer('Make a bracket.', codexSession, {
      earlyInput: queuedEarlyInput,
      handleSubmit,
      isSubmitDisabled: true,
    });
    await waitFor(() => {
      expect(view.container.querySelector('[data-queued-send]')).not.toBeNull();
    });
    expect(handleSubmit).not.toHaveBeenCalled();
    view.rerenderWith(codexSession, 'Make a bracket.', false);
    await waitFor(() => {
      expect(handleSubmit).toHaveBeenCalledOnce();
    });
    expect(view.container.querySelector('[data-queued-send]')).toBeNull();
  });

  it.each([
    {
      name: 'an edit in the editor',
      cancel: (view: ReturnType<typeof renderComposer>): void => {
        const editor = view.container.querySelector<HTMLElement & { editor?: Editor }>('.ProseMirror')?.editor;
        act(() => {
          editor!.commands.insertContent(' Twice');
        });
      },
    },
    {
      name: 'Escape',
      cancel: (_view: ReturnType<typeof renderComposer>, box: Element): void => {
        fireEvent.keyDown(box, { key: 'Escape' });
      },
    },
  ])('should cancel a held queued send on $name', async ({ cancel }) => {
    const handleSubmit = vi.fn(asyncNoop);
    const view = renderComposer('Make a bracket.', codexSession, {
      earlyInput: queuedEarlyInput,
      handleSubmit,
      isSubmitDisabled: true,
    });
    const box = await waitFor(() => {
      const queued = view.container.querySelector('[data-queued-send]');
      expect(queued).not.toBeNull();
      return queued!;
    });
    cancel(view, box);
    expect(view.container.querySelector('[data-queued-send]')).toBeNull();
    view.rerenderWith(codexSession, 'Make a bracket.', false);
    await Promise.resolve();
    expect(handleSubmit).not.toHaveBeenCalled();
  });

  /* Staging re-check 4: Escape emptied the status, and an emptied region says nothing. It says the cancellation once,
   * and the next edit clears it. */
  it('should say a queued send cancelled on Escape, and clear the words on the next edit', async () => {
    const view = renderComposer('Make a bracket.', codexSession, {
      earlyInput: queuedEarlyInput,
      handleSubmit: vi.fn(asyncNoop),
      isSubmitDisabled: true,
    });
    const box = await waitFor(() => {
      const queued = view.container.querySelector('[data-queued-send]');
      expect(queued).not.toBeNull();
      return queued!;
    });
    expect(screen.getByRole('status')).toBeEmptyDOMElement();

    fireEvent.keyDown(box, { key: 'Escape' });

    expect(screen.getByRole('status')).toHaveTextContent('Send cancelled.');
    const editor = view.container.querySelector<HTMLElement & { editor?: Editor }>('.ProseMirror')?.editor;
    act(() => {
      editor!.commands.insertContent(' Twice');
    });
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  /* Staging re-check 5: the adopted queued send was replayed as the composer mounted, and its send waited about 2.5 s
   * on the opening project; Escape found no queued send to cancel, and the send went out. The send the composer
   * replays stays the person's to cancel until it has been handed to the chat. */
  it('should cancel an adopted queued send whose replay is still on its way, keep the draft and say so', async () => {
    const handed = Promise.withResolvers<void>();
    const handleSubmit = vi.fn(
      async (_text?: string, _references?: readonly CadReference[], _options?: Readonly<{ signal?: AbortSignal }>) =>
        handed.promise,
    );
    const view = renderComposer('Make a bracket.', codexSession, { earlyInput: queuedEarlyInput, handleSubmit });
    await waitFor(() => {
      expect(handleSubmit).toHaveBeenCalledOnce();
    });
    const box = view.container.querySelector('[data-queued-send]');
    expect(box).not.toBeNull();

    fireEvent.keyDown(box!, { key: 'Escape' });

    const signal = handleSubmit.mock.calls[0]?.[2]?.signal;
    expect(signal?.aborted).toBe(true);
    /* The chat decides (staging re-check 7): until it has, the send stays shown as queued and nothing is said. */
    expect(view.container.querySelector('[data-queued-send]')).not.toBeNull();
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    await act(async () => {
      settleQueuedSend(signal, 'cancelled');
      handed.resolve();
      await handed.promise;
    });
    expect(view.container.querySelector('[data-queued-send]')).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('Send cancelled.');
    const editor = view.container.querySelector<HTMLElement & { editor?: Editor }>('.ProseMirror')?.editor;
    expect(editor!.getText()).toBe('Make a bracket.');
    expect(handleSubmit).toHaveBeenCalledOnce();
  });

  /* Staging re-check 7: under load the chat had already taken the send when Escape came, and the page said "Send
   * cancelled." and then sent it. A send the chat reports as gone is never called cancelled. */
  it('should say nothing for a send the chat reports as already gone', async () => {
    const handed = Promise.withResolvers<void>();
    const handleSubmit = vi.fn(
      async (_text?: string, _references?: readonly CadReference[], _options?: Readonly<{ signal?: AbortSignal }>) =>
        handed.promise,
    );
    const view = renderComposer('Make a bracket.', codexSession, { earlyInput: queuedEarlyInput, handleSubmit });
    await waitFor(() => {
      expect(handleSubmit).toHaveBeenCalledOnce();
    });
    const box = view.container.querySelector('[data-queued-send]')!;
    const signal = handleSubmit.mock.calls[0]?.[2]?.signal;

    fireEvent.keyDown(box, { key: 'Escape' });
    await act(async () => {
      settleQueuedSend(signal, 'sent');
      handed.resolve();
      await handed.promise;
    });

    expect(view.container.querySelector('[data-queued-send]')).toBeNull();
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  /* Staging re-check 6: the replay's submit locked the editor (`isSubmitting`) as it adopted the focused input, so it
   * mounted non-editable, focus fell to the page, a click left it there and Escape reached nothing; the send went out
   * and keys typed meanwhile were lost. The replayed send leaves the editor editable and focused. */
  describe('a queued send replayed while the submit is in flight', () => {
    const renderReplaying = () => {
      const submitting = { current: false };
      const handed = Promise.withResolvers<void>();
      const setDraftText = vi.fn();
      const handleSubmit = vi.fn(
        async (
          _text?: string,
          _references?: readonly CadReference[],
          _options?: Readonly<{ signal?: AbortSignal }>,
        ) => {
          submitting.current = true;
          return handed.promise;
        },
      );
      const view = renderComposer('Make a bracket.', codexSession, {
        earlyInput: queuedEarlyInput,
        handleSubmit,
        submitting,
        setDraftText,
      });
      return { view, handed, handleSubmit, setDraftText };
    };
    const editorOf = (view: ReturnType<typeof renderComposer>) =>
      view.container.querySelector<HTMLElement & { editor?: Editor }>('.ProseMirror')!;

    it('should keep the adopted focus in an editable editor, and cancel the send on Escape', async () => {
      const { view, handed, handleSubmit } = renderReplaying();
      await waitFor(() => {
        expect(handleSubmit).toHaveBeenCalledOnce();
      });
      view.rerenderWith(codexSession, 'Make a bracket.');

      const editor = editorOf(view);
      expect(editor).toHaveAttribute('contenteditable', 'true');
      expect(document.activeElement).toBe(editor);

      fireEvent.keyDown(document.activeElement!, { key: 'Escape' });

      const signal = handleSubmit.mock.calls[0]?.[2]?.signal;
      expect(signal?.aborted).toBe(true);
      await act(async () => {
        settleQueuedSend(signal, 'cancelled');
        handed.resolve();
        await handed.promise;
      });
      expect(screen.getByRole('status')).toHaveTextContent('Send cancelled.');
      expect(view.container.querySelector('[data-queued-send]')).toBeNull();
      expect(handleSubmit).toHaveBeenCalledOnce();
      expect(editor.editor!.getText()).toBe('Make a bracket.');
      view.unmount();
    });

    it('should take keys typed meanwhile into the draft, cancelling the send as an edit does', async () => {
      const { view, handed, handleSubmit, setDraftText } = renderReplaying();
      await waitFor(() => {
        expect(handleSubmit).toHaveBeenCalledOnce();
      });
      view.rerenderWith(codexSession, 'Make a bracket.');

      act(() => {
        editorOf(view).editor!.commands.insertContent(' Twice');
      });

      expect(setDraftText).toHaveBeenLastCalledWith('Make a bracket. Twice');
      const signal = handleSubmit.mock.calls[0]?.[2]?.signal;
      expect(signal?.aborted).toBe(true);
      /* Queued until the chat settles it (staging re-check 7: the mark went while the send still went out). */
      expect(view.container.querySelector('[data-queued-send]')).not.toBeNull();
      await act(async () => {
        settleQueuedSend(signal, 'cancelled');
        handed.resolve();
        await handed.promise;
      });
      expect(view.container.querySelector('[data-queued-send]')).toBeNull();
      /* An edit's cancellation is not said, as in the native input. */
      expect(screen.getByRole('status')).toBeEmptyDOMElement();
      view.unmount();
    });
  });

  /* Whatever locks the editor at adoption (Home's long submit), the adopted focus stays in the composer, where Escape
   * still cancels the queued send. */
  it('should hand focus to the composer box when the editor is locked at adoption, and cancel on Escape there', async () => {
    const handleSubmit = vi.fn(asyncNoop);
    const view = renderComposer('Make a bracket.', codexSession, {
      earlyInput: queuedEarlyInput,
      handleSubmit,
      isSubmitting: true,
    });
    await waitFor(() => {
      expect(view.container.querySelector('[data-queued-send]')).not.toBeNull();
    });
    const box = view.container.querySelector<HTMLElement>('[data-queued-send]')!;
    expect(view.container.querySelector('.ProseMirror')).toHaveAttribute('contenteditable', 'false');
    /* A browser drops focus from an element that stops being editable (jsdom keeps it): the box takes it, as a click on
     * the locked editor also gives it. */
    expect(document.activeElement).toBe(box);
    expect(box).toHaveAttribute('tabindex', '-1');

    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });

    expect(screen.getByRole('status')).toHaveTextContent('Send cancelled.');
    expect(view.container.querySelector('[data-queued-send]')).toBeNull();
    expect(handleSubmit).not.toHaveBeenCalled();
    view.unmount();
  });

  it('should not send for an early input that queued none', async () => {
    const handleSubmit = vi.fn(asyncNoop);
    renderComposer('Make a bracket.', codexSession, {
      handleSubmit,
      earlyInput: {
        text: 'Make a bracket.',
        edited: true,
        focused: false,
        focusUnclaimed: true,
        start: 0,
        end: 0,
        direction: 'none',
        scrollTop: 0,
        submitQueued: false,
      },
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
    expect(handleSubmit).not.toHaveBeenCalled();
  });

  /* The project route's served input is handed over once its lane is revealed, after this editor exists (F7). */
  it('should take an edit handed over after the editor exists, as an edit, with its caret and focus', async () => {
    const createRange = document.createRange.bind(document);
    vi.spyOn(document, 'createRange').mockImplementation(() =>
      Object.assign(createRange(), {
        getClientRects: () => [],
        getBoundingClientRect: () => new DOMRect(),
      }),
    );
    const setDraftText = vi.fn();
    const adopted = vi.fn();
    /* Stable across renders, as the route's are: the draft rehydration effect re-runs on a new list. */
    const chats: never[] = [];
    const attachments: never[] = [];
    const props = (earlyInput?: EarlyChatInput): React.ComponentProps<typeof ChatTextareaDesktop> => ({
      earlyInput,
      onEarlyInputAdopted: earlyInput === undefined ? undefined : adopted,
      enableAutoFocus: false,
      dragKind: undefined,
      isSubmitting: false,
      isAttaching: false,
      canResume: false,
      inputText: '',
      attachments,
      attachmentDirectory: undefined,
      sendBlockReason: undefined,
      attachmentAccept: 'image/png',
      attachmentInputSupported: true,
      status: 'ready',
      formattedCancelKeyCombination: '⇧⌘⌫',
      treeService: undefined,
      chats,
      setDraftText,
      acpAgentId: 'codex',
      acpSessionData: codexSession,
      fileInputReference: { current: null },
      containerReference: { current: null },
      focusEditorRef: { current: undefined },
      addContextChipsRef: { current: undefined },
      addContextReferencesRef: { current: undefined },
      handleSubmit: asyncNoop,
      handleCancelClick: noop,
      handleDragOver: noop,
      handleDragLeave: noop,
      handleDrop: asyncNoop,
      handlePaste: () => false,
      handleFileSelect: noop,
      handleFileChange: noop,
      handleAddImage: noop,
      onScreenshotAction: noop,
      handleTextareaBlur: noop,
      removeAttachment: noop,
    });
    const view = render(
      <TooltipProvider>
        <ChatTextareaDesktop {...props()} />
      </TooltipProvider>,
    );
    await waitFor(() => {
      expect(screen.getByRole('textbox')).toHaveAttribute('contenteditable', 'true');
    });
    view.rerender(
      <TooltipProvider>
        <ChatTextareaDesktop
          {...props({
            text: 'abc',
            edited: true,
            focused: true,
            focusUnclaimed: false,
            start: 3,
            end: 3,
            direction: 'none',
            scrollTop: 0,
            submitQueued: false,
          })}
        />
      </TooltipProvider>,
    );
    expect(screen.getByRole('textbox')).toHaveTextContent('abc');
    expect(screen.getByRole('textbox')).toHaveFocus();
    expect(globalThis.getSelection()?.anchorOffset).toBe(3);
    expect(setDraftText).toHaveBeenLastCalledWith('abc');
    expect(adopted).toHaveBeenCalledOnce();
  });

  /* Review round 6: a painted draft handed over to an editor that holds nothing stays in the box, not as an edit (P-a). */
  it('should keep a painted draft handed over after the editor exists, not as an edit', async () => {
    const createRange = document.createRange.bind(document);
    vi.spyOn(document, 'createRange').mockImplementation(() =>
      Object.assign(createRange(), {
        getClientRects: () => [],
        getBoundingClientRect: () => new DOMRect(),
      }),
    );
    const setDraftText = vi.fn();
    const adopted = vi.fn(() => true);
    /* Stable across renders, as the route's are: the draft rehydration effect re-runs on a new list. */
    const chats: never[] = [];
    const attachments: never[] = [];
    const props = (earlyInput?: EarlyChatInput): React.ComponentProps<typeof ChatTextareaDesktop> => ({
      earlyInput,
      onEarlyInputAdopted: earlyInput === undefined ? undefined : adopted,
      enableAutoFocus: false,
      dragKind: undefined,
      isSubmitting: false,
      isAttaching: false,
      canResume: false,
      inputText: '',
      attachments,
      attachmentDirectory: undefined,
      sendBlockReason: undefined,
      attachmentAccept: 'image/png',
      attachmentInputSupported: true,
      status: 'ready',
      formattedCancelKeyCombination: '⇧⌘⌫',
      treeService: undefined,
      chats,
      setDraftText,
      acpAgentId: 'codex',
      acpSessionData: codexSession,
      fileInputReference: { current: null },
      containerReference: { current: null },
      focusEditorRef: { current: undefined },
      addContextChipsRef: { current: undefined },
      addContextReferencesRef: { current: undefined },
      handleSubmit: asyncNoop,
      handleCancelClick: noop,
      handleDragOver: noop,
      handleDragLeave: noop,
      handleDrop: asyncNoop,
      handlePaste: () => false,
      handleFileSelect: noop,
      handleFileChange: noop,
      handleAddImage: noop,
      onScreenshotAction: noop,
      handleTextareaBlur: noop,
      removeAttachment: noop,
    });
    const view = render(
      <TooltipProvider>
        <ChatTextareaDesktop {...props()} />
      </TooltipProvider>,
    );
    await waitFor(() => {
      expect(screen.getByRole('textbox')).toHaveAttribute('contenteditable', 'true');
    });
    view.rerender(
      <TooltipProvider>
        <ChatTextareaDesktop
          {...props({
            text: 'Fillet it',
            edited: false,
            focused: true,
            focusUnclaimed: false,
            start: 3,
            end: 3,
            direction: 'none',
            scrollTop: 0,
            submitQueued: false,
            prefilled: true,
          })}
        />
      </TooltipProvider>,
    );
    expect(screen.getByRole('textbox')).toHaveTextContent('Fillet it');
    expect(screen.getByRole('textbox')).toHaveFocus();
    expect(globalThis.getSelection()?.anchorOffset).toBe(3);
    /* The draft takes it from the handover (`onEarlyInputAdopted`), open to the record: no edit is written. */
    expect(setDraftText).not.toHaveBeenCalled();
    expect(adopted).toHaveBeenCalledOnce();
  });

  /* Review round 10: the record was read with the painted text before the handover; the caret is still carried. */
  it('should carry a painted caret when the record already holds the painted text at the handover', async () => {
    const createRange = document.createRange.bind(document);
    vi.spyOn(document, 'createRange').mockImplementation(() =>
      Object.assign(createRange(), {
        getClientRects: () => [],
        getBoundingClientRect: () => new DOMRect(),
      }),
    );
    const setDraftText = vi.fn();
    const adopted = vi.fn(() => false);
    /* Stable across renders, as the route's are: the draft rehydration effect re-runs on a new list. */
    const chats: never[] = [];
    const attachments: never[] = [];
    const props = (earlyInput?: EarlyChatInput, inputText = ''): React.ComponentProps<typeof ChatTextareaDesktop> => ({
      earlyInput,
      onEarlyInputAdopted: earlyInput === undefined ? undefined : adopted,
      enableAutoFocus: false,
      dragKind: undefined,
      isSubmitting: false,
      isAttaching: false,
      canResume: false,
      inputText,
      attachments,
      attachmentDirectory: undefined,
      sendBlockReason: undefined,
      attachmentAccept: 'image/png',
      attachmentInputSupported: true,
      status: 'ready',
      formattedCancelKeyCombination: '⇧⌘⌫',
      treeService: undefined,
      chats,
      setDraftText,
      acpAgentId: 'codex',
      acpSessionData: codexSession,
      fileInputReference: { current: null },
      containerReference: { current: null },
      focusEditorRef: { current: undefined },
      addContextChipsRef: { current: undefined },
      addContextReferencesRef: { current: undefined },
      handleSubmit: asyncNoop,
      handleCancelClick: noop,
      handleDragOver: noop,
      handleDragLeave: noop,
      handleDrop: asyncNoop,
      handlePaste: () => false,
      handleFileSelect: noop,
      handleFileChange: noop,
      handleAddImage: noop,
      onScreenshotAction: noop,
      handleTextareaBlur: noop,
      removeAttachment: noop,
    });
    const view = render(
      <TooltipProvider>
        <ChatTextareaDesktop {...props()} />
      </TooltipProvider>,
    );
    await waitFor(() => {
      expect(screen.getByRole('textbox')).toHaveAttribute('contenteditable', 'true');
    });
    view.rerender(
      <TooltipProvider>
        <ChatTextareaDesktop
          {...props(
            {
              text: 'Fillet it',
              edited: false,
              focused: true,
              focusUnclaimed: false,
              start: 3,
              end: 3,
              direction: 'none',
              scrollTop: 0,
              submitQueued: false,
              prefilled: true,
            },
            'Fillet it',
          )}
        />
      </TooltipProvider>,
    );
    expect(screen.getByRole('textbox')).toHaveTextContent('Fillet it');
    expect(screen.getByRole('textbox')).toHaveFocus();
    expect(globalThis.getSelection()?.anchorOffset).toBe(3);
    /* The record holds it already: no edit is written, and the caret is not moved to the end after the commit. */
    await act(async () => {
      await Promise.resolve();
    });
    expect(globalThis.getSelection()?.anchorOffset).toBe(3);
    expect(setDraftText).not.toHaveBeenCalled();
    expect(adopted).toHaveBeenCalledOnce();
  });

  describe('enableMobileCollapse', () => {
    const composerBox = (): HTMLElement =>
      screen.getByRole('textbox').closest<HTMLElement>(String.raw`.group\/chat-textarea`)!;

    it('should rest collapsed while empty and unfocused', () => {
      renderComposer('', codexSession, { enableMobileCollapse: true });
      expect(composerBox()).toHaveAttribute('data-collapsed');
      // Only the controls a collapsed row keeps stay outside the collapsible groups.
      for (const group of document.querySelectorAll('[data-slot=composer-collapsible]')) {
        expect(group).not.toContainElement(screen.getByRole('button', { name: 'Add context' }));
      }
    });

    it.each([
      ['focused', '', { isFocused: true }],
      ['holding a draft', 'A draft', {}],
      ['sending', '', { isSubmitting: true }],
    ] as const)('should unfold while %s', (_label, text, options) => {
      renderComposer(text, codexSession, { enableMobileCollapse: true, ...options });
      expect(composerBox()).not.toHaveAttribute('data-collapsed');
    });

    it('should never collapse without the flag', () => {
      renderComposer('', codexSession);
      expect(composerBox()).not.toHaveAttribute('data-collapsed');
    });

    /** The bar's controls a collapsed row keeps: those outside the collapsible groups, in order. */
    const restingControls = (): string[] =>
      [...document.querySelectorAll<HTMLButtonElement>('[data-slot=composer-bar] button')]
        /* The mock + menu draws its Permission rows inline; the real ones live in the menu's popup, not the bar. */
        .filter((button) => !button.closest('[data-slot=composer-collapsible], [data-slot=permission-rows]'))
        .map((button) => button.ariaLabel ?? '');

    it('should rest as + / microphone / Send, with the model selector folded away (D14, D18)', async () => {
      dictationDependencies.available = true;
      renderComposer('', codexSession, { enableMobileCollapse: true });
      await screen.findByRole('button', { name: 'Dictate' });

      expect(composerBox()).toHaveAttribute('data-collapsed');
      expect(restingControls()).toEqual(['Add context', 'Dictate', 'Send']);
      const agent = document.querySelector('[data-slot=agent-trigger]')!;
      expect(agent.closest('[data-slot=composer-collapsible]')).toHaveClass('in-composer-collapsed:invisible');
    });

    it('should unfold to [+][model pill] … [microphone][Send] once focused (D18, OP24)', async () => {
      dictationDependencies.available = true;
      const view = renderComposer('', codexSession, { enableMobileCollapse: true, isFocused: true });
      await screen.findByRole('button', { name: 'Dictate' });

      expect(composerBox()).not.toHaveAttribute('data-collapsed');
      const labels = (cluster: string): Array<string | undefined> =>
        [...view.container.querySelectorAll<HTMLButtonElement>(`[data-slot=${cluster}] button`)]
          /* The mock + menu's inline Permission rows are the menu's popup, not the bar. */
          .filter((button) => !button.closest('[data-slot=permission-rows]'))
          .map((button) =>
            button.dataset['slot'] === 'agent-trigger'
              ? 'agent-trigger'
              : (button.getAttribute('aria-label') ?? undefined),
          );
      expect(labels('composer-left')).toEqual(['Add context', 'agent-trigger']);
      expect(labels('composer-right')).toEqual(['Dictate', 'Send']);
    });

    it('should keep the resting row while a turn streams, with Stop in Send’s place ending it', async () => {
      dictationDependencies.available = true;
      const cancel = vi.fn();
      const submit = vi.fn().mockResolvedValue(undefined);
      renderComposer('', codexSession, {
        enableMobileCollapse: true,
        status: 'streaming',
        handleCancelClick: cancel,
        handleSubmit: submit,
      });
      await screen.findByRole('button', { name: 'Dictate' });

      expect(composerBox()).toHaveAttribute('data-collapsed');
      expect(restingControls()).toEqual(['Add context', 'Dictate', 'Stop']);
      expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
      await userEvent.click(screen.getByRole('button', { name: 'Stop' }));
      expect(cancel).toHaveBeenCalledOnce();
      expect(submit).not.toHaveBeenCalled();
    });

    /* Add's tooltip is the + menu's (`chat-add-menu.test.tsx`). */
    it.each([
      ['Dictate', 'ready'],
      ['Send', 'ready'],
      ['Stop', 'streaming'],
    ] as const)(
      'should give %s the same words in its tooltip as its name, its key hint hidden from touch (I6, I7)',
      async (name, status) => {
        dictationDependencies.available = true;
        renderComposer('A draft', codexSession, { enableMobileCollapse: true, status });
        const control = await screen.findByRole('button', { name });

        await userEvent.hover(control);
        const tooltip = await screen.findByRole('tooltip');
        // KeyShortcut chips, the only spans that set letter tracking.
        const hints = [...tooltip.querySelectorAll('span')].filter((span) => span.className.includes('tracking-'));
        expect(hints).toHaveLength(name === 'Send' || name === 'Stop' ? 1 : 0);
        for (const hint of hints) {
          expect(hint).toHaveClass('pointer-coarse:hidden');
        }
        let words = tooltip.textContent;
        for (const hint of hints) {
          words = words.replace(hint.textContent, '');
        }
        expect(words.trim()).toBe(name);
      },
    );

    it('should space every cluster 8 px apart with its reach, + and the model pill closer under a mouse, and hold no hit-area inset of its own (OP23, F11)', () => {
      renderComposer('', codexSession, { enableMobileCollapse: true });
      const bar = document.querySelector('[data-slot=composer-bar]')!;

      // One gap everywhere, its reach from the same number (A1); the geometry is the browser test's.
      for (const cluster of bar.querySelectorAll(
        '[data-slot=composer-left], [data-slot=composer-right], [data-slot=composer-collapsible]',
      )) {
        expect(cluster).toHaveClass('touch-gap-2', 'touch-reach-y-2');
      }
      // Under a fine pointer + and the model pill are unfilled, so their own insets are the space between them.
      expect(bar.querySelector('[data-slot=composer-left]')).toHaveClass('pointer-fine:touch-gap-0');
      expect(bar.querySelector('[data-slot=composer-right]')).not.toHaveClass('pointer-fine:touch-gap-0');
      const classes = [bar, ...bar.querySelectorAll('[data-slot^=composer-]')].flatMap((element) => [
        ...element.classList,
      ]);
      expect(classes.filter((name) => name.includes('after:') || /(^|:)gap-\d/u.test(name))).toEqual([]);
      // Every control is a Button host on the composer's card surface (Rule 1): Send is solid at every width.
      expect(screen.getByRole('button', { name: 'Send' })).toHaveClass('touch-target', 'bg-foreground');
    });
  });

  it.each(['closed', 'error'] as const)(
    'should offer skill recovery inside the bar after the catalog %s',
    async (status) => {
      catalogHealth.status = status;
      renderComposer('Keep this draft', codexSession, { useTauSkills: true });
      expect(screen.getByRole('status')).toHaveTextContent('Skill updates unavailable');
      const retry = screen.getByRole('button', { name: 'Retry skill updates' });
      // A control in the bar, not a row of its own: the composer keeps its height.
      expect(retry.closest('[data-slot=composer-bar]')).not.toBeNull();
      await userEvent.click(retry);
      expect(catalogHealth.retry).toHaveBeenCalledOnce();
      expect(screen.getByRole('textbox')).toHaveTextContent('Keep this draft');
    },
  );

  it('should show no skill recovery while the catalog has not started', () => {
    catalogHealth.status = 'registering';
    renderComposer('', codexSession, { useTauSkills: true });
    expect(screen.queryByText('Skill updates unavailable')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry skill updates' })).not.toBeInTheDocument();
  });

  it('should keep the same bar and editor when the catalog becomes ready', async () => {
    catalogHealth.status = 'registering';
    const view = renderComposer('Keep this draft', codexSession, { useTauSkills: true });
    const bar = view.container.querySelector('[data-slot=composer-bar]');
    const editor = screen.getByRole('textbox');
    await waitFor(() => {
      expect(editor).toHaveTextContent('Keep this draft');
    });
    catalogHealth.status = 'ready';
    view.rerenderWith(codexSession);
    expect(view.container.querySelector('[data-slot=composer-bar]')).toBe(bar);
    expect(screen.getByRole('textbox')).toBe(editor);
    expect(editor).toHaveTextContent('Keep this draft');
  });

  /* When tokens arrive mid-typing, a render can still carry a text the editor reported a keystroke ago.
   * Writing that back deleted what was typed since. */
  it('should not write back an older text the editor itself reported', async () => {
    const reported: string[] = [];
    const view = renderComposer('', codexSession, {
      setDraftText(text) {
        reported.push(text);
      },
    });
    const editor = view.container.querySelector<HTMLElement & { editor?: Editor }>('.ProseMirror')?.editor;
    expect(editor).toBeDefined();
    act(() => {
      editor!.commands.insertContent('A');
    });
    act(() => {
      editor!.commands.insertContent('B');
    });
    expect(reported).toEqual(['A', 'AB']);
    // The parent has rendered only the first report, and the agent's commands arrive with it.
    view.rerenderWith({ ...codexSession, commands: [{ name: '$imagegen', description: 'Generate images' }] }, 'A');
    await act(async () => {
      await Promise.resolve();
    });
    expect(editor!.getText()).toBe('AB');
    view.rerenderWith({ ...codexSession, commands: [{ name: '$imagegen', description: 'Generate images' }] }, 'AB');
    expect(editor!.getText()).toBe('AB');
  });

  it('should offer Resume through the full composer without the empty-message refusal', () => {
    renderComposer('', codexSession, { canResume: true });

    const resume = screen.getByRole('button', { name: 'Resume' });
    expect(resume).toHaveTextContent('Resume');
    expect(resume).toHaveAttribute('aria-disabled', 'false');
  });

  it('keeps one editor scroll region above controls that take layout space', () => {
    const view = renderComposer('', codexSession);
    const editorContent = view.container.querySelector('.tiptap')?.parentElement;
    const editorScroller = editorContent?.parentElement;
    const bar = view.container.querySelector('[data-slot=composer-bar]');

    expect(editorScroller).toHaveClass('overflow-y-auto', 'max-h-[min(12rem,30cqh)]');
    expect(editorContent).not.toHaveClass('overflow-y-auto');
    expect(bar?.parentElement).toBe(editorScroller?.parentElement);
    expect(bar).not.toHaveClass('absolute');
  });

  /* Review round 9: a painted draft enters the editor as plain text; its tokens are chipped once the draft holds it. */
  it("chips a painted draft's $skill the agent already advertises, without changing the draft text", async () => {
    execution.current = { kind: 'acp', hostId: desktopAgentHostId, agentId: 'codex' };
    const text = 'Make a render of this using $imagegen';
    const view = renderComposer(
      text,
      { ...codexSession, commands: [{ name: '$imagegen', description: 'Generate images' }] },
      {
        earlyInput: {
          text,
          edited: false,
          focused: false,
          focusUnclaimed: false,
          start: 0,
          end: 0,
          direction: 'none',
          scrollTop: 0,
          submitQueued: false,
          prefilled: true,
        },
      },
    );

    await vi.waitFor(() => {
      expect(view.container.querySelector('.ProseMirror svg')).not.toBeNull();
    });
    expect(view.container.querySelector('.ProseMirror')).toHaveTextContent(text);
  });

  it('chips a restored $skill once the agent advertises it, without changing the draft text', async () => {
    execution.current = { kind: 'acp', hostId: desktopAgentHostId, agentId: 'codex' };
    const view = renderComposer('Make a render of this using $imagegen', codexSession);

    await vi.waitFor(() => {
      expect(view.container.querySelector('.ProseMirror')).toHaveTextContent('Make a render of this using $imagegen');
    });
    /* A chip is the only thing in the editor that draws an icon. */
    expect(view.container.querySelector('.ProseMirror svg')).toBeNull();

    view.rerenderWith({ ...codexSession, commands: [{ name: '$imagegen', description: 'Generate images' }] });

    await vi.waitFor(() => {
      expect(view.container.querySelector('.ProseMirror svg')).not.toBeNull();
    });
    expect(view.container.querySelector('.ProseMirror')).toHaveTextContent('Make a render of this using $imagegen');
  });
  it.each(['submitted', 'streaming'] as const)(
    'should dictate into the draft while a chat is %s without sending or stopping it',
    async (status) => {
      const createRange = document.createRange.bind(document);
      vi.spyOn(document, 'createRange').mockImplementation(() =>
        Object.assign(createRange(), {
          getClientRects: () => [],
          getBoundingClientRect: () => new DOMRect(),
        }),
      );
      dictationDependencies.available = true;
      dictationDependencies.capture.mockResolvedValue({
        finish: async () => new Blob([], { type: 'audio/wav' }),
        cancel: noop,
      });
      dictationDependencies.transcribe.mockResolvedValue('Make the corners round.');
      const submit = vi.fn().mockResolvedValue(undefined);
      const cancelChat = vi.fn();
      renderComposer('Existing draft.', codexSession, {
        status,
        isSubmitting: status === 'submitted',
        handleSubmit: submit,
        handleCancelClick: cancelChat,
      });
      const dictate = await screen.findByRole('button', { name: 'Dictate' });
      expect(dictate).toHaveAttribute('aria-disabled', 'false');
      await userEvent.click(dictate);
      await userEvent.click(await screen.findByRole('button', { name: 'Stop dictation' }));
      await waitFor(() => {
        expect(screen.getByRole('textbox')).toHaveTextContent('Existing draft. Make the corners round.');
      });
      expect(submit).not.toHaveBeenCalled();
      expect(cancelChat).not.toHaveBeenCalled();
      await userEvent.click(screen.getByRole('button', { name: 'Stop' }));
      expect(cancelChat).toHaveBeenCalledOnce();
    },
  );

  it.each(['submitted', 'streaming'] as const)(
    'should offer Send instead of a second Stop while dictating a follow-up as a chat is %s',
    async (status) => {
      const createRange = document.createRange.bind(document);
      vi.spyOn(document, 'createRange').mockImplementation(() =>
        Object.assign(createRange(), {
          getClientRects: () => [],
          getBoundingClientRect: () => new DOMRect(),
        }),
      );
      dictationDependencies.available = true;
      dictationDependencies.capture.mockResolvedValue({
        finish: async () => new Blob([], { type: 'audio/wav' }),
        cancel: noop,
      });
      dictationDependencies.transcribe.mockResolvedValue('Then fillet the edges.');
      const submit = vi.fn().mockResolvedValue(undefined);
      const cancelChat = vi.fn();
      renderComposer('', codexSession, {
        status,
        isSubmitting: status === 'submitted',
        handleSubmit: submit,
        handleCancelClick: cancelChat,
      });
      await userEvent.click(await screen.findByRole('button', { name: 'Dictate' }));
      await screen.findByRole('button', { name: 'Stop dictation' });
      // The pill's stop square is the only stop: the turn's Stop yields to the follow-up (Send now, Queue follow-ups
      // being off) while dictating.
      expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
      const send = screen.getByRole('button', { name: 'Send now' });
      if (status === 'submitted') {
        // A send still in flight refuses the next one until it lands.
        expect(send).toHaveAttribute('aria-disabled', 'true');
        await userEvent.click(screen.getByRole('button', { name: 'Stop dictation' }));
      } else {
        await userEvent.click(send);
        await waitFor(() => {
          expect(submit).toHaveBeenCalledExactlyOnceWith('Then fillet the edges.');
        });
      }
      expect(cancelChat).not.toHaveBeenCalled();
      // Once dictation ends, the running turn offers Stop again.
      expect(await screen.findByRole('button', { name: 'Stop' })).toBeVisible();
    },
  );

  it('should name the follow-up a send makes during a turn from the Queue follow-ups setting', async () => {
    renderComposer('Then fillet the edges', codexSession, { status: 'streaming', canStop: true });
    expect(await screen.findByRole('button', { name: 'Send now' })).toHaveAttribute('data-follow-up', 'steer');
    expect(screen.getByRole('button', { name: 'Stop' })).toBeVisible();
    cleanup();

    const preferenceName = `${metaConfig.cookiePrefix}${cookieName.chatQueueFollowUps}`;
    preferences.update(preferenceName, true);
    try {
      renderComposer('Then fillet the edges', codexSession, { status: 'streaming', canStop: true });
      expect(await screen.findByRole('button', { name: 'Queue' })).toHaveAttribute('data-follow-up', 'queue');
      expect(screen.queryByRole('button', { name: 'Send now' })).toBeNull();
    } finally {
      preferences.remove(preferenceName);
    }
  });

  it('should send a draft that holds only a comment, from Send and from Enter', async () => {
    const submit = vi.fn().mockResolvedValue(undefined);
    renderComposer('', codexSession, { handleSubmit: submit, hasCommentWords: true });
    const send = await screen.findByRole('button', { name: 'Send' });
    expect(send).toHaveAttribute('aria-disabled', 'false');
    await userEvent.click(send);
    await waitFor(() => {
      expect(submit).toHaveBeenCalledOnce();
    });
  });

  it('should refuse an empty draft with no comment words', async () => {
    renderComposer('', codexSession, { hasCommentWords: false });
    expect(await screen.findByRole('button', { name: 'Send' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('should place the microphone beside Send and send the final transcript exactly once after recording', async () => {
    const createRange = document.createRange.bind(document);
    vi.spyOn(document, 'createRange').mockImplementation(() =>
      Object.assign(createRange(), {
        getClientRects: () => [],
        getBoundingClientRect: () => new DOMRect(),
      }),
    );
    const microphone = Promise.withResolvers<{ finish: () => Promise<Blob>; cancel: () => void }>();
    const transcription = Promise.withResolvers<string>();
    let preview: ((text: string) => void) | undefined;
    dictationDependencies.available = true;
    dictationDependencies.capture.mockReturnValue(microphone.promise);
    dictationDependencies.transcribe.mockImplementation(async (_wav, options) => {
      preview = options.onPreview;
      return transcription.promise;
    });
    const submit = vi.fn().mockResolvedValue(undefined);
    const view = renderComposer('Existing draft.', codexSession, { handleSubmit: submit });
    const dictate = await screen.findByRole('button', { name: 'Dictate' });
    expect(
      [...view.container.querySelectorAll('[data-slot=composer-right] button')]
        .slice(-2)
        .map((button) => button.ariaLabel),
    ).toEqual(['Dictate', 'Send']);
    await userEvent.click(dictate);
    await screen.findByRole('button', { name: 'Requesting microphone…' });
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    act(() => {
      screen.getByRole('textbox').focus();
    });
    await userEvent.keyboard('{Enter}');
    expect(submit).not.toHaveBeenCalled();
    await act(async () => {
      microphone.resolve({ finish: async () => new Blob([], { type: 'audio/wav' }), cancel: noop });
      await microphone.promise;
    });
    await screen.findByRole('button', { name: 'Stop dictation' });
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => {
      expect(preview).toBeDefined();
    });
    act(() => {
      preview?.('Build a');
    });
    expect(view.container.querySelector('[data-slot=dictation-transcript]')).toHaveTextContent('Build a');
    expect(submit).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Send' })).toHaveAttribute('aria-disabled', 'true');
    await act(async () => {
      transcription.resolve('Build a bracket.');
    });
    await waitFor(() => {
      expect(submit).toHaveBeenCalledExactlyOnceWith('Existing draft. Build a bracket.');
    });
  });
});

describe('composer bar measurement lifecycle', () => {
  const observers = new Map<Element, { callback: ResizeObserverCallback; observer: ResizeObserver }>();
  let width = 200;
  let height = 40;
  let requiredWidth = 260;
  let reads: string[] = [];
  let fonts: ReturnType<typeof Promise.withResolvers<FontFaceSet>>;
  let originalFonts: PropertyDescriptor | undefined;

  beforeEach(() => {
    width = 200;
    height = 40;
    requiredWidth = 260;
    reads = [];
    triggerName.slot = 'trigger-model';
    observers.clear();
    originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts');
    fonts = Promise.withResolvers<FontFaceSet>();
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: { status: 'loading', ready: fonts.promise },
    });
    vi.stubGlobal(
      'ResizeObserver',
      class implements ResizeObserver {
        readonly #callback: ResizeObserverCallback;
        public constructor(callback: ResizeObserverCallback) {
          this.#callback = callback;
        }
        public observe(target: Element): void {
          observers.set(target, { callback: this.#callback, observer: this });
        }
        public unobserve(target: Element): void {
          observers.delete(target);
        }
        public disconnect(): void {
          for (const [target, entry] of observers) {
            if (entry.observer === this) {
              observers.delete(target);
            }
          }
        }
      },
    );
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
      if (this.dataset['slot'] !== triggerName.slot) {
        return 0;
      }
      const bar = this.closest('[data-slot=composer-bar]')!;
      reads.push(['mode', 'level'].filter((label) => bar.hasAttribute(`data-hide-${label}`)).join(','));
      return requiredWidth;
    });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      if (this.dataset['slot'] !== triggerName.slot) {
        return 0;
      }
      const bar = this.closest('[data-slot=composer-bar]')!;
      return width + ['mode', 'level'].filter((label) => bar.hasAttribute(`data-hide-${label}`)).length * 30;
    });
  });

  afterEach(() => {
    if (originalFonts) {
      Object.defineProperty(document, 'fonts', originalFonts);
    }
    vi.unstubAllGlobals();
  });

  const notify = (bar: Element): void => {
    const current = observers.get(bar);
    if (!current) {
      throw new Error('The actual composer observer is missing.');
    }
    current.callback(
      [
        {
          target: bar,
          contentRect: new DOMRectReadOnly(0, 0, width, height),
          borderBoxSize: [],
          contentBoxSize: [],
          devicePixelContentBoxSize: [],
        },
      ],
      current.observer,
    );
  };

  it('should fit labels in order and restore them when widened', () => {
    const { container } = renderBar();
    const bar = container.querySelector<HTMLElement>('[data-slot=composer-bar]')!;
    expect(reads.slice(0, 2)).toEqual(['', 'level']);
    act(() => {
      notify(bar);
    });
    width = 400;
    act(() => {
      notify(bar);
    });
    expect(Object.hasOwn(bar.dataset, 'hideLevel')).toBe(false);
  });

  it('should fit labels in order while the model name is still a placeholder', () => {
    triggerName.slot = 'trigger-model-placeholder';
    const { container } = renderBar();
    const bar = container.querySelector<HTMLElement>('[data-slot=composer-bar]')!;
    expect(reads.slice(0, 2)).toEqual(['', 'level']);
    expect(Object.hasOwn(bar.dataset, 'hideLevel')).toBe(true);
  });

  it('should refit genuine height and live font changes even when width is unchanged', async () => {
    const { container } = renderBar();
    const bar = container.querySelector<HTMLElement>('[data-slot=composer-bar]')!;
    act(() => {
      notify(bar);
    });
    reads = [];
    height = 60;
    act(() => {
      notify(bar);
    });
    expect(reads.length).toBeGreaterThan(0);
    reads = [];
    requiredWidth = 290;
    await act(async () => {
      fonts.resolve(document.fonts);
      await fonts.promise;
    });
    expect(reads).toEqual(['', 'level']);
    expect(Object.hasOwn(bar.dataset, 'hideLevel')).toBe(true);
  });

  /* The mode left the bar for the + menu (OP5): the model's name is the one label that decides the fit. */
  it.each(['model'])('should refit a changed %s label without a resize', async (label) => {
    execution.current = { kind: 'acp', hostId: desktopAgentHostId, agentId: 'codex' };
    const { container } = renderBar({ acpSessionData: codexSession });
    const bar = container.querySelector<HTMLElement>('[data-slot=composer-bar]')!;
    act(() => {
      notify(bar);
    });
    reads = [];
    requiredWidth = 290;
    const target = bar.querySelector(`[data-slot=trigger-${label}]`);
    if (!target) {
      throw new Error('The actual composer label is missing.');
    }
    await act(async () => {
      target.append(document.createTextNode(' changed label'));
    });
    expect(reads.length).toBeGreaterThan(0);
    expect(Object.hasOwn(bar.dataset, 'hideLevel')).toBe(true);
  });

  it('should ignore late font completion after the actual bar unmounts', async () => {
    const { unmount } = renderBar();
    unmount();
    reads = [];
    await act(async () => {
      fonts.resolve(document.fonts);
      await fonts.promise;
    });
    expect(reads).toHaveLength(0);
  });
});
