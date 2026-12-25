import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { codeNotOnDeviceCopy, offlineRetryLabel } from '#lib/offline-copy.js';
import { errorCategory } from '@taucad/types/constants';
import type { ChatError as ChatErrorPayload } from '@taucad/types';
import type { CadAgentExecution } from '@taucad/chat';
import { desktopAgentHostId } from '@taucad/project-core/agent-host-id';
import type * as AgentHostModule from '@taucad/agent-host';
import type { CombinedChatState } from '#hooks/use-chat.js';
import { useChatSelector } from '#hooks/use-chat.js';
import { admissionCauseKey, chatTurnNotStartedCode, parseErrorForPersistence } from '@taucad/chat-ui/utils/error.utils';
import {
  ChatError as ChatErrorBanner,
  ChatErrorAnnouncement,
  resetFailureAnnouncementsForTest,
  selectVisibleChatErrorId,
} from '#routes/w.$workspace.$project/chat-error.js';
import { chatProjectionLogic } from '#machines/chat-projection.logic.js';
import { lifecycleRow, logRow } from '#machines/chat-projection.fixture.js';
import { createActor } from 'xstate';
import { ChatErrorTooLong } from '#routes/w.$workspace.$project/chat-error-too-long.js';
import { recordProviderUnavailableAutoResume, resetAutoResumes } from '@taucad/chat-ui/utils/run-auto-resume';
import { autoResumePlanOf, commandRefusalOf, refusalOfGesture } from '#utils/run-auto-resume-plan.js';
import type { AutoResumePlan } from '#utils/run-auto-resume-plan.js';
import { exampleId } from '@taucad/ids/testing';
import { commandIdSchema, storedRunIdSchema } from '@taucad/agent-host/wire';

const commandCmdNew = exampleId(commandIdSchema, 'cmd_new');

/* A funded deployment with the Cloud chunk loaded (adaptive app deployment mode W12). */
vi.mock('#cloud/use-deployment-mode.js', async () => {
  const fixture = await import('#cloud/funded-cloud.fixture.js');
  return fixture.fundedModeModule();
});
vi.mock('#cloud/cloud-entries.js', async () => {
  const fixture = await import('#cloud/funded-cloud.fixture.js');
  return fixture.loadedCloudEntries();
});

const continueChat = vi.fn();
const regenerate = vi.fn();
const resumableFailureOverrides = vi.hoisted(() => new Set<string>());
/* What the chat's session machine is waiting out, as the store offers it (audit R5): the card only presents it. */
const machine = vi.hoisted(() => ({ waiting: undefined as AutoResumePlan | undefined }));
const debug = vi.hoisted(() => ({ enabled: false }));
const composer = vi.hoisted(
  (): { execution: CadAgentExecution; setActiveExecution: (next: CadAgentExecution) => void } => ({
    execution: { kind: 'tau', model: 'openai-gpt-6-astra' },
    setActiveExecution: vi.fn<(next: CadAgentExecution) => void>(),
  }),
);
vi.mock('#flags/use-feature.js', () => ({ useFeature: () => debug.enabled }));

const googleInvalidArgumentBody = [
  {
    error: {
      code: 400,
      message: 'Request contains an invalid argument.',
      status: 'INVALID_ARGUMENT',
    },
  },
];

const googleInvalidArgumentByteList = [...new TextEncoder().encode(JSON.stringify(googleInvalidArgumentBody))].join(
  ',',
);

vi.mock('#hooks/use-chat.js', () => ({
  useChatActions: () => ({ continueChat, regenerate }),
  useChatContext: () => ({ activeChatId: 'chat_1', activeChatKey: { routeKey: 'project_1', chatId: 'chat_1' } }),
  useChatSelector: vi.fn(),
}));
/* The residual cards name a computer from the placement list and pair it in Settings; this suite lists none. */
const sessionStore = vi.hoisted((): { current: unknown } => ({ current: undefined }));
vi.mock('#hooks/chat-session-store-provider.js', () => ({ useOptionalChatSessionStore: () => sessionStore.current }));
vi.mock('#hooks/use-settings-dialog.js', () => ({ useSettingsDialog: () => ({ open: vi.fn() }) }));
vi.mock('#hooks/use-cad-agent-config.js', () => ({
  useAgentHostPlacements: () => ({ targets: [], loading: false, refresh: vi.fn() }),
}));

vi.mock('@taucad/agent-host', async (importOriginal) => {
  const actual = await importOriginal<typeof AgentHostModule>();
  return {
    ...actual,
    isResumableRunFailure: (failure: ChatErrorPayload) =>
      resumableFailureOverrides.has(failure.code ?? '') || actual.isResumableRunFailure(failure),
  };
});

/* The card's "Switch Model" action mounts the composer's own picker, which
 * reads the chat-scoped model resolver; this suite renders the banner alone. */
vi.mock('#components/chat/chat-agent-sheet-button.js', () => ({
  ChatAgentSheetButton: ({ children }: { readonly children: React.ReactNode }) => (
    <button type='button'>{children}</button>
  ),
}));

/* The shortfall copy resolves the denied route's display name through the
 * catalogue hook, which reads route loader data this suite does not mount. */
vi.mock('#hooks/use-models.js', () => ({
  useModels: () => ({ resolveModel: (id: string) => ({ id, name: id }) }),
}));

vi.mock('#routes/w.$workspace.$project/chat-error-agent-stop.js', () => ({
  ChatErrorAgentStop: ({ stop }: { readonly stop: { readonly failure: { readonly title: string } } }) => (
    <section aria-label='External agent stop'>{stop.failure.title}</section>
  ),
}));

vi.mock('@taucad/editor-ui/components/code/code-viewer', () => ({
  CodeViewer: ({ text }: { readonly text: string }) => <pre data-testid='code-viewer'>{text}</pre>,
}));

/* The "too long" notice creates its next chat through the project route's own
 * owners; this suite renders the banner alone. */
const openNewChat = vi.fn(async () => undefined);
vi.mock('#hooks/active-chat-provider.js', () => ({
  useChatComposer: () => ({ execution: composer }),
  useChatAutoResume: () => machine.waiting,
}));
vi.mock('#routes/w.$workspace.$project/use-open-new-chat.js', () => ({
  useOpenNewChat: () => ({ openNewChat, isReady: true }),
}));

const persisted = (error: ChatErrorPayload): void => {
  machine.waiting = undefined;
  vi.mocked(useChatSelector).mockImplementation((selector) =>
    selector({ persistedError: error } as unknown as CombinedChatState),
  );
};

const projectedFailure = (error: ChatErrorPayload): CombinedChatState => {
  const projection = createActor(chatProjectionLogic).start();
  projection.send({
    type: 'batch',
    answer: {
      status: 'batch',
      cursor: 0,
      nextCursor: 3,
      endCursor: 3,
      events: [
        lifecycleRow(0, 'admitted'),
        lifecycleRow(1, 'running'),
        logRow(2, {
          type: 'run.lifecycle',
          state: 'failed',
          attempt: 1,
          detail: {
            code: error.code,
            message: error.message,
            ...(error.httpStatus === undefined ? {} : { status: error.httpStatus }),
            ...(error.details === undefined ? {} : { details: error.details }),
          },
        }),
      ],
    },
  });
  const state = {
    persistedError: error,
    projection: projection.getSnapshot().context,
    attachmentStatus: 'attached',
  };
  projection.stop();
  return state as CombinedChatState;
};

/* A card promises Resume only for the caught-up log's current run, as the turn host admits it. */
const projected = (error: ChatErrorPayload): void => {
  const state = projectedFailure(error);
  /* The store offers the machine the wait the same facts allow. */
  machine.waiting = autoResumePlanOf(state, Date.now(), () => 0.5);
  vi.mocked(useChatSelector).mockImplementation((selector) => selector(state));
};

describe('ChatError', () => {
  beforeEach(() => {
    debug.enabled = false;
    resumableFailureOverrides.clear();
    resetFailureAnnouncementsForTest();
    vi.clearAllMocks();
  });

  it('offers compact Resume for a committed intentional Stop from the caught-up log', async () => {
    const projection = createActor(chatProjectionLogic).start();
    projection.send({
      type: 'batch',
      answer: {
        status: 'batch',
        cursor: 0,
        nextCursor: 4,
        endCursor: 4,
        events: [
          lifecycleRow(0, 'admitted'),
          lifecycleRow(1, 'running'),
          logRow(2, {
            type: 'turn.history-projection-committed',
            retainedMessageIds: [],
            message: { id: 'user_1', role: 'user', content: 'Work' },
            context: { version: 1, systemPrompt: '', initialMessages: [], postCompactionMessages: [] },
          }),
          logRow(3, {
            type: 'run.lifecycle',
            state: 'cancelled',
            detail: { code: 'USER_STOPPED', message: 'Stopped.' },
          }),
        ],
      },
    });
    vi.mocked(useChatSelector).mockImplementation((selector) =>
      selector({ projection: projection.getSnapshot().context, attachmentStatus: 'attached' } as CombinedChatState),
    );
    render(<ChatErrorBanner />);
    expect(screen.getByText('You stopped this turn')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(continueChat).toHaveBeenCalledTimes(1);
    expect(regenerate).not.toHaveBeenCalled();
    projection.stop();
  });

  /* Send now hands a running turn to the queued message: the old run ends as a handoff, never as the person's Stop. */
  it('shows no stopped card for a turn Send now handed over', () => {
    const projection = createActor(chatProjectionLogic).start();
    projection.send({
      type: 'batch',
      answer: {
        status: 'batch',
        cursor: 0,
        nextCursor: 4,
        endCursor: 4,
        events: [
          lifecycleRow(0, 'admitted'),
          lifecycleRow(1, 'running'),
          logRow(2, {
            type: 'turn.history-projection-committed',
            retainedMessageIds: [],
            message: { id: 'user_1', role: 'user', content: 'Work' },
            context: { version: 1, systemPrompt: '', initialMessages: [], postCompactionMessages: [] },
          }),
          logRow(3, {
            type: 'run.lifecycle',
            state: 'cancelled',
            detail: { code: 'TURN_SUPERSEDED', message: 'Your next message took over this turn.' },
          }),
        ],
      },
    });
    vi.mocked(useChatSelector).mockImplementation((selector) =>
      selector({ projection: projection.getSnapshot().context, attachmentStatus: 'attached' } as CombinedChatState),
    );
    const { container } = render(<ChatErrorBanner />);
    expect(screen.queryByText('You stopped this turn')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Resume' })).not.toBeInTheDocument();
    expect(container).toBeEmptyDOMElement();
    projection.stop();
  });

  /* PL7 staging defects FP10: the agent host's own code failed to load in every worker the page would start; sending
   * again meets the same failure, so the card offers Reload and never Try again. */
  it.each([
    ['its code', { code: 'WORKER_LOAD_FAILED', message: 'The agent-host worker failed to load: x' }],
    [
      "the browser's own wording",
      {
        message:
          'Agent host worker failed to load: Failed to fetch dynamically imported module: https://tau.new/assets/agent-host.impl-BuKhIGu5.js',
      },
    ],
  ])('offers Reload, never Try again, when the agent host could not load (%s)', async (_label, failure) => {
    const reload = vi.fn();
    vi.stubGlobal('location', { ...globalThis.location, reload });
    const projection = createActor(chatProjectionLogic).start();
    try {
      vi.mocked(useChatSelector).mockImplementation((selector) =>
        selector({
          persistedError: { category: errorCategory.generic, title: 'Something went wrong', ...failure },
          projection: projection.getSnapshot().context,
          // Before the host log catches up, as when the host never opened.
          attachmentStatus: 'lost',
        } as CombinedChatState),
      );

      render(<ChatErrorBanner />);

      expect(screen.getByText('Part of Tau did not finish loading')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /try again/iu })).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Reload' }));
      expect(reload).toHaveBeenCalledOnce();
    } finally {
      projection.stop();
      vi.unstubAllGlobals();
    }
  });

  it('says the code is not on this device offline with a disabled Try again, then Reload once online (WP4)', async () => {
    const reload = vi.fn();
    vi.stubGlobal('location', { ...globalThis.location, reload });
    vi.stubGlobal('navigator', { ...globalThis.navigator, onLine: false });
    const projection = createActor(chatProjectionLogic).start();
    try {
      vi.mocked(useChatSelector).mockImplementation((selector) =>
        selector({
          persistedError: {
            category: errorCategory.generic,
            title: 'Something went wrong',
            code: 'WORKER_LOAD_FAILED',
            message: 'The agent-host worker failed to load: x',
          },
          projection: projection.getSnapshot().context,
          attachmentStatus: 'lost',
        } as CombinedChatState),
      );

      render(<ChatErrorBanner />);

      expect(screen.getByText(codeNotOnDeviceCopy[0])).toBeInTheDocument();
      expect(screen.getByText(codeNotOnDeviceCopy[1])).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Reload' })).not.toBeInTheDocument();
      // Offline a new realm would load nothing new, so Try again waits for the network.
      expect(screen.getByRole('button', { name: offlineRetryLabel })).toBeDisabled();

      vi.stubGlobal('navigator', { ...globalThis.navigator, onLine: true });
      act(() => {
        globalThis.dispatchEvent(new Event('online'));
      });
      expect(screen.getByText('Part of Tau did not finish loading')).toBeInTheDocument();
      expect(screen.queryByText(codeNotOnDeviceCopy[0])).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Reload' }));
      expect(reload).toHaveBeenCalledOnce();
    } finally {
      projection.stop();
      vi.unstubAllGlobals();
    }
  });

  it('retires an untyped legacy connection card only after the current host log catches up', () => {
    const projection = createActor(chatProjectionLogic).start();
    const legacy: ChatErrorPayload = {
      category: errorCategory.generic,
      title: 'Something went wrong',
      message: 'Channel closed (local)',
    };
    let attachmentStatus: CombinedChatState['attachmentStatus'] = 'lost';
    vi.mocked(useChatSelector).mockImplementation((selector) =>
      selector({
        persistedError: legacy,
        projection: projection.getSnapshot().context,
        attachmentStatus,
      } as CombinedChatState),
    );
    const { rerender } = render(<ChatErrorBanner />);
    expect(screen.getByText('Channel closed (local)')).toBeInTheDocument();
    projection.send({
      type: 'batch',
      answer: { status: 'batch', cursor: 0, nextCursor: 0, endCursor: 0, events: [] },
    });
    attachmentStatus = 'attached';
    rerender(<ChatErrorBanner className='recovered' />);
    expect(screen.queryByText('Channel closed (local)')).not.toBeInTheDocument();
    projection.stop();
  });

  it('retires a refused Start after another device admits a later healthy run', () => {
    const projection = createActor(chatProjectionLogic).start();
    const oldRefusal: ChatErrorPayload = {
      category: errorCategory.generic,
      title: 'Start refused',
      message: 'Old request was refused',
      requestId: 'req_old',
    };
    vi.mocked(useChatSelector).mockImplementation((selector) =>
      selector({
        persistedError: oldRefusal,
        projection: projection.getSnapshot().context,
        attachmentStatus: 'attached',
      } as CombinedChatState),
    );
    const { rerender } = render(<ChatErrorBanner />);
    expect(screen.getByText('Old request was refused')).toBeInTheDocument();

    projection.send({
      type: 'batch',
      answer: { status: 'batch', cursor: 0, nextCursor: 0, endCursor: 0, events: [] },
    });
    rerender(<ChatErrorBanner className='caught-up-empty' />);
    expect(screen.getByText('Old request was refused')).toBeInTheDocument();

    projection.send({
      type: 'batch',
      answer: {
        status: 'batch',
        cursor: 0,
        nextCursor: 2,
        endCursor: 2,
        events: [lifecycleRow(0, 'admitted', 'req_new'), lifecycleRow(1, 'completed', 'req_new')],
      },
    });
    rerender(<ChatErrorBanner className='recovered' />);
    expect(screen.queryByText('Old request was refused')).not.toBeInTheDocument();
    projection.stop();
  });

  /** A failed run's projection, rebuilt from its log as a reload or a fresh attachment would. */
  const failedRunState = (runId: string, attempt = 1): CombinedChatState => {
    const projection = createActor(chatProjectionLogic).start();
    projection.send({
      type: 'batch',
      answer: {
        status: 'batch',
        cursor: 0,
        nextCursor: 3,
        endCursor: 3,
        events: [
          lifecycleRow(0, 'admitted', runId),
          lifecycleRow(1, 'running', runId),
          logRow(2, { runId, type: 'run.lifecycle', state: 'failed', attempt, detail: { message: 'Refused once.' } }),
        ],
      },
    });
    const state = {
      persistedError: undefined,
      projection: projection.getSnapshot().context,
      attachmentStatus: 'attached',
    } as unknown as CombinedChatState;
    projection.stop();
    return state;
  };
  const decisionIdOf = (container: HTMLElement): string | undefined =>
    container.querySelector<HTMLElement>('[data-decision=run-error]')?.dataset['decisionId'];

  it('should keep a failure one identity across a rerender, a remount and a rebuilt projection, and give Try again a new one (I5)', () => {
    let state = failedRunState('req_1');
    vi.mocked(useChatSelector).mockImplementation((selector) => selector(state));
    const first = render(<ChatErrorBanner />);
    const id = decisionIdOf(first.container);
    expect(id).toBe('run:req_1:1');
    first.rerender(<ChatErrorBanner className='again' />);
    expect(decisionIdOf(first.container)).toBe(id);
    first.unmount();

    // A reload rebuilds the projection from the log: new objects, the same failure.
    state = failedRunState('req_1');
    const remounted = render(<ChatErrorBanner />);
    expect(decisionIdOf(remounted.container)).toBe(id);
    remounted.unmount();

    // Try again starts a new run, whose failure is a new decision even in the same words.
    state = failedRunState('req_2');
    const retried = render(<ChatErrorBanner />);
    expect(decisionIdOf(retried.container)).toBe('run:req_2:1');
  });

  /* A refused send's turn leaves the transcript, so the chat's failure moves between the slot under the empty transcript
   * and the last turn. Staging re-check 5: the two copies never coexist (the first is replaced about 50 ms later), and
   * each became an alert, so the failure was said twice. The chat's one announcement says it once, and stays. */
  const Places = ({ hasTurn, hasEmpty }: { readonly hasTurn: boolean; readonly hasEmpty: boolean }): ReactNode => (
    <ChatErrorAnnouncement>
      {hasEmpty ? (
        <section data-testid='empty'>
          <ChatErrorBanner />
        </section>
      ) : null}
      {hasTurn ? (
        <div data-testid='turn'>
          <ChatErrorBanner />
        </div>
      ) : null}
    </ChatErrorAnnouncement>
  );
  /** Each time an alert gains words: inserted with them, or its words set. */
  const watchAlerts = (): { readonly said: string[]; readonly stop: () => void } => {
    const said: string[] = [];
    const alertOf = (node: Node): Element | undefined =>
      (node instanceof Element ? node : node.parentElement)?.closest('[role=alert]') ?? undefined;
    const observer = new MutationObserver((records) => {
      const changed = new Set<Element>();
      for (const record of records) {
        const alert = alertOf(record.target);
        if (alert !== undefined) {
          changed.add(alert);
        }
        for (const node of record.addedNodes) {
          if (node instanceof Element) {
            for (const inner of [node, ...node.querySelectorAll('[role=alert]')]) {
              if (inner.matches('[role=alert]')) {
                changed.add(inner);
              }
            }
          }
        }
      }
      for (const alert of changed) {
        if (alert.isConnected && alert.textContent !== '') {
          said.push(alert.textContent);
        }
      }
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
    return {
      said,
      stop: () => {
        observer.disconnect();
      },
    };
  };

  it('should say a failure once when its card moves between places in separate commits', async () => {
    const state = failedRunState('req_1');
    vi.mocked(useChatSelector).mockImplementation((selector) => selector(state));
    const alerts = watchAlerts();
    const view = render(<Places hasTurn={false} hasEmpty />);
    await act(async () => {
      await Promise.resolve();
    });
    view.rerender(<Places hasTurn={false} hasEmpty={false} />);
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 50);
      });
    });
    view.rerender(<Places hasTurn hasEmpty={false} />);
    await act(async () => {
      await Promise.resolve();
    });
    alerts.stop();

    expect(alerts.said).toHaveLength(1);
    const title = screen.getByTestId('turn').querySelector('p')?.textContent ?? '';
    expect(screen.getByRole('group', { name: title })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(title);
  });

  it('should not say a failure already said on this page again, and say a new one', () => {
    let state = failedRunState('req_7');
    vi.mocked(useChatSelector).mockImplementation((selector) => selector(state));
    const first = render(<Places hasTurn hasEmpty={false} />);
    expect(screen.getByRole('alert')).not.toBeEmptyDOMElement();
    first.unmount();

    const again = render(<Places hasTurn hasEmpty={false} />);
    expect(screen.getByRole('alert')).toBeEmptyDOMElement();
    again.unmount();

    state = failedRunState('req_8');
    render(<Places hasTurn hasEmpty={false} />);
    expect(screen.getByRole('alert')).not.toBeEmptyDOMElement();
  });

  /* HA5 (I2): a quiet refusal of a gesture outranks the run's failure but says nothing, so the run's card shows. */
  it.each(['HOST_CLOSED', 'LEADERSHIP_LOST', 'PEER_GONE'])(
    'should keep the run’s card over a Resume answered %s',
    (code) => {
      const state = failedRunState('req_quiet');
      const persistedError = refusalOfGesture(
        { category: errorCategory.generic, title: 'Something went wrong', message: 'Closed.', code },
        { kind: 'continue', projection: state.projection, createId: () => 'quiet' },
      );

      expect(selectVisibleChatErrorId({ ...state, persistedError })).toBe('run:req_quiet:1');
    },
  );

  /* NEW-1: a refused Start in a chat that already holds a run shows; only a run that begins after it retires it. */
  it('should show a refused Start over the completed run before it, in the shape the store saves', () => {
    const projection = createActor(chatProjectionLogic).start();
    projection.send({
      type: 'batch',
      answer: {
        status: 'batch',
        cursor: 0,
        nextCursor: 3,
        endCursor: 3,
        events: [
          lifecycleRow(0, 'admitted', 'run_1'),
          lifecycleRow(1, 'running', 'run_1'),
          lifecycleRow(2, 'completed', 'run_1'),
        ],
      },
    });
    const { context } = projection.getSnapshot();
    projection.stop();
    const persistedError = commandRefusalOf(
      {
        category: errorCategory.generic,
        title: 'Something went wrong',
        message: 'Old wire.',
        code: 'WIRE_VERSION_UNSUPPORTED',
      },
      {
        requestId: commandCmdNew,
        runId: exampleId(storedRunIdSchema, 'run_2'),
        commandType: 'start',
        kind: 'send',
        projection: context,
      },
    );

    expect(
      selectVisibleChatErrorId({
        persistedError,
        projection: context,
        attachmentStatus: 'attached',
      } as unknown as CombinedChatState),
    ).toBe(`refusal:${commandCmdNew}`);
  });

  it('should identify a refused command by its request (I5)', () => {
    const projection = createActor(chatProjectionLogic).start();
    projection.send({
      type: 'batch',
      answer: { status: 'batch', cursor: 0, nextCursor: 0, endCursor: 0, events: [] },
    });
    vi.mocked(useChatSelector).mockImplementation((selector) =>
      selector({
        persistedError: { category: errorCategory.generic, title: 'Start refused', message: 'No.', requestId: 'req_9' },
        projection: projection.getSnapshot().context,
        attachmentStatus: 'attached',
      } as CombinedChatState),
    );
    const { container } = render(<ChatErrorBanner />);
    expect(decisionIdOf(container)).toBe('refusal:req_9');
    projection.stop();
  });

  it('keeps a refused Resume only while its identified run is paused', () => {
    const projection = createActor(chatProjectionLogic).start();
    projection.send({
      type: 'batch',
      answer: {
        status: 'batch',
        cursor: 0,
        nextCursor: 2,
        endCursor: 2,
        events: [lifecycleRow(0, 'admitted', 'req_paused'), lifecycleRow(1, 'paused', 'req_paused')],
      },
    });
    vi.mocked(useChatSelector).mockImplementation((selector) =>
      selector({
        persistedError: {
          category: errorCategory.generic,
          title: 'Resume refused',
          message: 'Could not resume this run',
          requestId: 'cmd_resume',
          details: { runId: 'req_paused', commandType: 'resume' },
        },
        projection: projection.getSnapshot().context,
        attachmentStatus: 'attached',
      } as unknown as CombinedChatState),
    );
    render(<ChatErrorBanner />);
    expect(screen.getByText('Could not resume this run')).toBeInTheDocument();
    projection.stop();
  });

  /* F5: the rate-limit and service cards are routed by CATEGORY, so each also
     serves codes the host rules unrecoverable. `isResumableRunFailure` is the
     one decision, taken here and handed to the card, so no card can promise a
     resume the next click will not perform. */
  it('tells the customer when a funded-operation limit can be retried, without promising the turn', () => {
    persisted({
      category: errorCategory.rateLimit,
      title: 'Rate limit exceeded',
      message: 'The funded-operation failsafe is active.',
      code: 'FUNDED_OPERATION_LIMIT',
      httpStatus: 429,
      details: { retryAfterSeconds: 30 },
    });

    render(<ChatErrorBanner />);

    expect(screen.getByText('Try again in 30 seconds.')).toBeInTheDocument();
    expect(screen.getByText('Funded operation limit reached')).toBeInTheDocument();
    expect(screen.queryByText('Everything up to here is saved.')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /resume/iu })).not.toBeInTheDocument();
  });

  it('should promise the turn and say Resume for a rate limit the host does resume', () => {
    projected({
      category: errorCategory.rateLimit,
      title: 'Rate limit exceeded',
      message: 'The model provider asked Tau to wait.',
      code: 'RATE_LIMITED',
      httpStatus: 429,
      details: { retryAfterSeconds: 30 },
    });

    render(<ChatErrorBanner />);

    // A provider's transient pacing resumes on its own, counting down beside Resume.
    expect(screen.getByRole('timer')).toHaveTextContent('Resuming in 30 seconds');
    expect(screen.getByText('Everything up to here is saved.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resume' })).toBeInTheDocument();
  });

  it('should resume a provider outage pause on its own, counting down beside Resume', () => {
    projected({
      category: errorCategory.overloaded,
      title: 'Service Temporarily Unavailable',
      message: 'The model provider is temporarily unavailable.',
      code: 'PROVIDER_UNAVAILABLE',
      httpStatus: 503,
    });

    render(<ChatErrorBanner />);

    expect(screen.getByRole('timer')).toHaveTextContent('Resuming in 2 seconds');
    expect(screen.getByText('Everything up to here is saved.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resume' })).toBeInTheDocument();
  });

  it('should return a provider outage to the paused card once its automatic resume is spent', () => {
    resetAutoResumes();
    recordProviderUnavailableAutoResume(storedRunIdSchema.parse('run_1'), 1);
    projected({
      category: errorCategory.overloaded,
      title: 'Service Temporarily Unavailable',
      message: 'The model provider is temporarily unavailable.',
      code: 'PROVIDER_UNAVAILABLE',
      httpStatus: 503,
    });

    render(<ChatErrorBanner />);

    // The paused card, which carries the Tau Debug details, rather than the countdown card.
    expect(screen.queryByRole('timer')).not.toBeInTheDocument();
    expect(screen.queryByText('Service Temporarily Unavailable')).not.toBeInTheDocument();
    expect(screen.getByText('The model provider is temporarily unavailable.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resume' })).toBeInTheDocument();
    resetAutoResumes();
  });

  it('should keep Try again for a service refusal the host rules unrecoverable', () => {
    persisted({
      category: errorCategory.overloaded,
      title: 'Service Temporarily Unavailable',
      message: 'Tau is finalizing earlier work on this chat.',
      code: 'BILLING_RECOVERY_UNAVAILABLE',
      httpStatus: 503,
    });

    render(<ChatErrorBanner />);

    expect(screen.getByText('Finalizing earlier work')).toBeInTheDocument();
    expect(screen.queryByText('Everything up to here is saved.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  /* I1: a run whose server's billing mode is unknown made no model call; it resumes once the server answers. The host
   * names its own remedy when it has one (an unreadable recorded mode, a host that cannot fund the run). */
  it('should show the host instruction for a billing mode it could not confirm and offer Resume', () => {
    projected({
      category: errorCategory.generic,
      title: 'Error',
      message: 'This run was started under a billing mode this build cannot read; update Tau, then resume.',
      code: 'DEPLOYMENT_UNKNOWN',
    });

    render(<ChatErrorBanner />);

    expect(screen.getByText("Couldn't confirm how this server bills model calls")).toBeInTheDocument();
    expect(
      screen.getByText('This run was started under a billing mode this build cannot read; update Tau, then resume.'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Check your connection/)).not.toBeInTheDocument();
    expect(screen.queryByRole('timer')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resume' })).toBeInTheDocument();
  });

  it('should fall back to the connection copy for a billing mode refusal without a host instruction', () => {
    /* A projected failure always carries the host's sentence; a persisted card can arrive without one. */
    persisted({
      category: errorCategory.generic,
      title: 'Error',
      message: '',
      code: 'DEPLOYMENT_UNKNOWN',
    });

    render(<ChatErrorBanner />);

    expect(screen.getByText("Couldn't confirm how this server bills model calls")).toBeInTheDocument();
    expect(
      screen.getByText(
        'The app could not confirm how this Tau server bills model calls, so this attempt made none. Check your connection, then resume.',
      ),
    ).toBeInTheDocument();
  });

  /* The masked in-stream failure arrives on an HTTP 200, so its category reads
   * `generic`; only the code says the turn survived it (S1, S2, S7, S10). */
  it('should keep a lost connection concise and disclose the provider words only in Tau Debug', async () => {
    debug.enabled = true;
    const user = userEvent.setup();
    projected({
      category: errorCategory.generic,
      title: 'Error',
      message: 'server_error: The server had an error while processing your request.',
      code: 'NETWORK_ERROR',
      httpStatus: 200,
      raw: '{"code":"NETWORK_ERROR"}',
    });

    render(<ChatErrorBanner />);

    expect(screen.getByText('Connection lost')).toBeInTheDocument();
    expect(
      screen.queryByText('server_error: The server had an error while processing your request.'),
    ).not.toBeInTheDocument();
    expect(screen.getByText('Everything up to here is saved.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /try again/iu })).not.toBeInTheDocument();
    expect(screen.queryByTestId('code-viewer')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Debug details' }));
    expect(screen.getByTestId('code-viewer')).toHaveTextContent('server_error: The server had an error');

    await user.click(screen.getByRole('button', { name: 'Resume' }));
    expect(continueChat).toHaveBeenCalledTimes(1);
    expect(regenerate).not.toHaveBeenCalled();
  });

  it('should name a request Tau could not send and offer a model switch ahead of Resume', () => {
    projected({
      category: errorCategory.toolError,
      title: 'Processing Error',
      message: 'Vertex does not support xhigh reasoning effort.',
      code: 'INVALID_REQUEST',
      httpStatus: 400,
    });

    render(<ChatErrorBanner />);

    expect(screen.getByText('Tau could not send this request')).toBeInTheDocument();
    expect(screen.queryByText('The model refused this request')).not.toBeInTheDocument();
    expect(screen.queryByText('Processing error')).not.toBeInTheDocument();
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['Switch model', 'Resume']);
  });

  /* W6, IS3: an operator-paused route is worded by the page. Resuming would re-send to the same paused route, so the
   * card neither offers it nor promises the turn; the gateway's sentence and fields reach Tau Debug only. */
  it('should word a paused model route itself and offer a model switch without Resume', async () => {
    debug.enabled = true;
    const user = userEvent.setup();
    const gatewaySentence = "This model route is paused by Tau's operators.";
    projected({
      category: errorCategory.overloaded,
      title: 'Service Temporarily Unavailable',
      message: gatewaySentence,
      code: 'MODEL_ROUTE_PAUSED',
      httpStatus: 503,
      details: { routeId: 'fixture-route' },
    });

    render(<ChatErrorBanner />);

    const card = screen.getByRole('alert');
    expect(card).toHaveTextContent('This model is paused');
    expect(
      screen.getByText("Tau's operators have paused this model. Switch to another model to continue."),
    ).toBeInTheDocument();
    expect(card).not.toHaveTextContent(gatewaySentence);
    expect(card).not.toHaveTextContent('Service Temporarily Unavailable');
    expect(card).not.toHaveTextContent('Everything up to here is saved.');
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual([
      'Switch model',
      'Try again',
      'Debug details',
    ]);

    await user.click(screen.getByRole('button', { name: 'Debug details' }));
    expect(JSON.parse(screen.getByTestId('code-viewer').textContent)).toEqual({
      code: 'MODEL_ROUTE_PAUSED',
      message: gatewaySentence,
      httpStatus: 503,
      details: { routeId: 'fixture-route' },
    });

    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(regenerate).toHaveBeenCalledTimes(1);
    expect(continueChat).not.toHaveBeenCalled();
  });

  /* R10: an external agent that does not offer the chat's model now gets a path that works, its own default model. */
  it('should offer the agent default model when an external agent does not offer the chat model', async () => {
    const user = userEvent.setup();
    composer.execution = {
      kind: 'acp',
      hostId: desktopAgentHostId,
      agentId: 'claude',
      model: 'fable[1m]',
      config: { mode: 'auto' },
    };
    try {
      persisted({
        category: errorCategory.generic,
        title: 'Something went wrong',
        message: 'claude does not offer the model "fable[1m]". It offers: default, opus.',
        code: 'EXTERNAL_AGENT_MODEL_UNAVAILABLE',
      });

      render(<ChatErrorBanner />);

      const card = screen.getByRole('alert');
      expect(card).toHaveTextContent('This agent does not offer this model now');
      await user.click(screen.getByRole('button', { name: 'Use default model' }));
      expect(composer.setActiveExecution).toHaveBeenCalledExactlyOnceWith({
        kind: 'acp',
        hostId: desktopAgentHostId,
        agentId: 'claude',
        config: { mode: 'auto' },
      });
    } finally {
      composer.execution = { kind: 'tau', model: 'openai-gpt-6-astra' };
    }
  });

  /* A refused reasoning replay is worded by the page: resuming re-sends the same history to the same refusal, so the
   * card offers another model and the provider's sentence reaches Tau Debug only. */
  it('should word a refused reasoning replay itself and offer a model switch without Resume', () => {
    debug.enabled = true;
    const providerSentence =
      'Configured provider returned HTTP 400. messages.1.content.4: Invalid `signature` in `thinking` block.';
    projected({
      category: errorCategory.server,
      title: 'Server Error',
      message: providerSentence,
      code: 'REASONING_REPLAY_REJECTED',
      httpStatus: 502,
    });

    render(<ChatErrorBanner />);

    const card = screen.getByRole('alert');
    expect(card).toHaveTextContent('This model cannot continue this chat');
    expect(
      screen.getByText(
        'The model provider refused reasoning from earlier in this chat. Switch to another model to continue.',
      ),
    ).toBeInTheDocument();
    expect(card).not.toHaveTextContent(providerSentence);
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual([
      'Switch model',
      'Try again',
      'Debug details',
    ]);
  });

  /* W11a, IC5, OQ15: a restricted account is the account's, not the route's: support is the one recovery, the copy names
   * no case kind, and the gateway's sentence reaches Tau Debug only. */
  it('should point a restricted account to support without Resume or a model switch', async () => {
    debug.enabled = true;
    const user = userEvent.setup();
    const gatewaySentence = 'This Tau billing account is restricted.';
    projected({
      category: errorCategory.generic,
      title: 'Error',
      message: gatewaySentence,
      code: 'BILLING_ACCOUNT_RESTRICTED',
      httpStatus: 403,
    });

    render(<ChatErrorBanner />);

    const card = screen.getByRole('alert');
    expect(card).toHaveTextContent('This account needs attention');
    expect(
      screen.getByText(
        'Tau has paused spending on this account while we look at a billing issue. Contact support to continue.',
      ),
    ).toBeInTheDocument();
    expect(card).not.toHaveTextContent(gatewaySentence);
    expect(card).not.toHaveTextContent('Everything up to here is saved.');
    expect(screen.getByRole('link', { name: 'Contact support' })).toHaveAttribute('href', 'mailto:help@tau.new');
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['Debug details']);

    await user.click(screen.getByRole('button', { name: 'Debug details' }));
    expect(JSON.parse(screen.getByTestId('code-viewer').textContent)).toEqual({
      code: 'BILLING_ACCOUNT_RESTRICTED',
      message: gatewaySentence,
      httpStatus: 403,
    });
    expect(regenerate).not.toHaveBeenCalled();
    expect(continueChat).not.toHaveBeenCalled();
  });

  it.each([
    [
      'MODEL_OUTPUT_LIMIT',
      'The model repeatedly reached its response limit. Your progress is saved. Resume to continue, or choose another model.',
    ],
    [
      'TOOL_RESULT_PERSISTENCE_FAILED',
      'Tau could not save a tool result. Resume to check the current project before continuing.',
    ],
  ])('explains %s and resumes the saved run from its projected log', async (code, message) => {
    const user = userEvent.setup();
    resumableFailureOverrides.add(code);
    projected({ category: errorCategory.generic, title: 'Error', message, code });
    render(<ChatErrorBanner />);
    expect(screen.getByText(message)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Resume' }));
    expect(continueChat).toHaveBeenCalledTimes(1);
    expect(regenerate).not.toHaveBeenCalled();
  });

  it.each([
    {
      code: 'SESSION_LOG_INTEGRITY',
      title: 'Tau paused this turn',
      copy: 'This chat hit a problem while Tau was tidying its history.',
      actions: ['Resume', 'Try again'],
    },
    {
      code: 'SUMMARY_REQUIRED',
      title: 'Tau paused this turn',
      copy: 'This chat hit a problem while Tau was tidying its history.',
      actions: ['Resume', 'Try again'],
    },
    {
      code: 'NO_EVICTABLE_HISTORY',
      title: 'This chat is too long to continue',
      copy: 'Tau could not make room for the next step.',
      actions: ['Resume', 'Try again', 'New chat'],
    },
    {
      code: 'CIRCUIT_BREAKER_OPEN',
      title: 'This chat is too long to continue',
      copy: 'Tau could not make room for the next step.',
      actions: ['Resume', 'Try again', 'New chat'],
    },
  ])(
    'should offer Resume before Try again for resumable compaction failure $code',
    async ({ code, title, copy, actions }) => {
      const user = userEvent.setup();
      const rawMessage = `Internal host sentence for ${code}`;
      resumableFailureOverrides.add(code);
      projected({
        category: errorCategory.generic,
        title: 'Error',
        message: rawMessage,
        code,
      });

      render(<ChatErrorBanner />);

      expect(screen.getByText(title)).toBeInTheDocument();
      expect(screen.getByText(copy)).toBeInTheDocument();
      expect(screen.queryByText(rawMessage)).not.toBeInTheDocument();
      expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(actions);

      await user.click(screen.getByRole('button', { name: 'Resume' }));
      expect(continueChat).toHaveBeenCalledTimes(1);
      expect(regenerate).not.toHaveBeenCalled();

      await user.click(screen.getByRole('button', { name: 'Try again' }));
      expect(regenerate).toHaveBeenCalledTimes(1);
    },
  );

  it('should not offer Try again when a too-long run cannot resume', () => {
    render(<ChatErrorTooLong resumable={false} />);

    expect(screen.queryByRole('button', { name: 'Resume' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New chat' })).toBeInTheDocument();
  });

  it('should read a gateway REQUEST_TOO_LARGE as a chat that is too long, offering only New chat', () => {
    persisted({
      category: errorCategory.generic,
      title: 'Error',
      message: 'Model request is larger than Tau accepts.',
      code: 'REQUEST_TOO_LARGE',
      httpStatus: 413,
    });

    render(<ChatErrorBanner />);

    expect(screen.getByText('This chat is too long to continue')).toBeInTheDocument();
    expect(screen.queryByText('Tau paused this turn')).not.toBeInTheDocument();
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['New chat']);
  });

  it('should keep the host compaction sentence reachable in Tau Debug', async () => {
    debug.enabled = true;
    const user = userEvent.setup();
    const hostSentence = 'Model invocation attempt-overflow has no durable result; it will not be sent again.';
    resumableFailureOverrides.add('SUMMARY_REQUIRED');
    persisted({
      category: errorCategory.generic,
      title: 'Error',
      message: 'This chat hit a problem while Tau was tidying its history.',
      code: 'SUMMARY_REQUIRED',
      raw: hostSentence,
    });

    render(<ChatErrorBanner />);

    await user.click(screen.getByRole('button', { name: 'Debug details' }));
    expect(screen.getByTestId('code-viewer')).toHaveTextContent(hostSentence);
  });

  /* HA5 code table (HA-I8): a handoff or transport code is re-sent under "Reconnecting…"; the chat shows no card. */
  it.each(['LEADERSHIP_LOST', 'PEER_UNRESPONSIVE', 'CHANNEL_CLOSED', 'COMMAND_SUPERSEDED'])(
    'should show no card for %s',
    (code) => {
      persisted({ category: errorCategory.generic, title: 'Error', message: `The host said ${code}.`, code });

      const { container } = render(<ChatErrorBanner />);

      expect(container).toBeEmptyDOMElement();
    },
  );

  /* XD3: another device runs the chat; its run cannot be moved or stopped from here. */
  it('should state that another device is running the chat and offer nothing', () => {
    persisted({
      category: errorCategory.generic,
      title: 'Error',
      message: 'Chat chat_1 is running on another device; send this again once that run finishes.',
      code: 'RUN_ACTIVE_ON_ANOTHER_DEVICE',
    });

    render(<ChatErrorBanner />);

    expect(screen.getByText('This chat is running on your other device')).toBeInTheDocument();
    expect(screen.getByText('Send again here once it finishes.')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  /* XD3/XD4: the chat waits on sync from another device; nothing here can hurry it. */
  it.each([
    ['SEGMENTS_UNREADABLE', "Another device's copy of this chat could not be read."],
    ['BRANCH_UNAVAILABLE', 'The branch this chat ran on has not arrived on this device yet.'],
  ])('should say a %s chat is waiting on sync from another device and offer nothing', (code, message) => {
    persisted({ category: errorCategory.generic, title: 'Error', message, code });

    render(<ChatErrorBanner />);

    expect(screen.getByText('Waiting for changes from your other device')).toBeInTheDocument();
    expect(
      screen.getByText('This chat continues when the changes from your other device arrive. Send again then.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  /* The one restart that loses nothing: admission refused before a run existed. */
  it('should keep Try again for a turn that never started', async () => {
    const user = userEvent.setup();
    persisted({
      category: errorCategory.generic,
      title: 'Error',
      message: 'This chat is still holding a workspace from an earlier run. Reload the page to release it.',
      code: chatTurnNotStartedCode,
    });

    render(<ChatErrorBanner />);

    expect(screen.getByText('Tau could not start this turn')).toBeInTheDocument();
    expect(
      screen.getByText('This chat is still holding a workspace from an earlier run. Reload the page to release it.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /resume/iu })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(regenerate).toHaveBeenCalledTimes(1);
    expect(continueChat).not.toHaveBeenCalled();
  });

  /* HA5 review: a turn refused because its computer is out of reach leaves the chat to R1, so one card shows. */
  it.each([
    { r1: true, shown: false },
    { r1: false, shown: true },
  ])('should step the turn-not-started card aside for R1 only while R1 shows ($r1)', ({ r1, shown }) => {
    sessionStore.current = {
      subscribeProjection: () => () => undefined,
      getRemoteResidual: () => undefined,
      getUnreachableComputer: () => (r1 ? { hostId: 'device-a' } : undefined),
      pinnedElsewhereOf: () => undefined,
    };
    try {
      persisted({
        category: errorCategory.generic,
        title: 'Error',
        message: 'Tau can’t reach that computer yet.',
        code: chatTurnNotStartedCode,
        details: { [admissionCauseKey]: 'CHAT_PLACEMENT_UNAVAILABLE' },
      });

      render(<ChatErrorBanner />);

      expect(screen.queryByText('Tau could not start this turn') !== null).toBe(shown);
    } finally {
      sessionStore.current = undefined;
    }
  });

  /* T2-D11. A resume the host cannot honour is not a failure: the turn is
   * whole and nothing was spent. Left to the generic block it read as one —
   * a red banner with a collapsible stack trace over a message that says
   * there is nothing to continue. */
  it('should say a resume has nothing left to continue rather than report a failure', async () => {
    const user = userEvent.setup();
    persisted({
      category: errorCategory.generic,
      title: 'Error',
      message: 'This turn has nothing left to continue. Send it again to start a new one.',
      code: 'RESUME_UNAVAILABLE',
    });

    render(<ChatErrorBanner />);

    expect(screen.getByText('Nothing left to continue')).toBeInTheDocument();
    expect(screen.queryByTestId('code-viewer')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(regenerate).toHaveBeenCalledTimes(1);
    expect(continueChat).not.toHaveBeenCalled();
  });

  /* E1. A run whose document died is recorded abandoned, not failed by
   * anything the person did: the turn is saved and Resume continues it. Left
   * to the category it read as a generic error offering *Try again*. */
  it('should present an abandoned run as a paused turn that resumes', async () => {
    const user = userEvent.setup();
    projected({
      category: errorCategory.generic,
      title: 'Error',
      message: 'The host executing this run is gone. Resume the turn to continue it.',
      code: 'RUN_ABANDONED',
    });

    render(<ChatErrorBanner />);

    expect(screen.getByText('Chat paused')).toBeInTheDocument();
    expect(screen.getByText('Everything up to here is saved.')).toBeInTheDocument();
    expect(
      screen.queryByText('The host executing this run is gone. Resume the turn to continue it.'),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /details/iu })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /try again/iu })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Resume' }));
    expect(continueChat).toHaveBeenCalledTimes(1);
    expect(regenerate).not.toHaveBeenCalled();
  });

  /* Resume everywhere: an external agent left waiting for approval when Tau closed is abandoned resumably; the card
   * names that cause and Resume reattaches the session, where the agent asks again. */
  it('should offer Resume for an approval Tau closed on, saying the agent asks again', async () => {
    const user = userEvent.setup();
    projected({
      category: errorCategory.generic,
      title: 'Error',
      message: 'Tau closed while the agent waited for your approval. Resume the turn and the agent asks again.',
      code: 'RUN_ABANDONED',
      details: { cause: 'awaiting-approval' },
    });

    render(<ChatErrorBanner />);

    expect(screen.getByText('Tau closed while the agent waited for your approval')).toBeInTheDocument();
    expect(screen.getByText(/Resume and the agent asks for it again\./u)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Resume' }));
    expect(continueChat).toHaveBeenCalledTimes(1);
    expect(regenerate).not.toHaveBeenCalled();
  });

  /* XD4: a placement refused `wait` after the run was admitted ends it RUN_ABANDONED with the code kept (RA-R1): the
   * card says what it waits on, and Resume places it again once sync brings the branch. */
  it('should say an abandoned run waits on sync for its branch, and offer Resume', async () => {
    const user = userEvent.setup();
    projected({
      category: errorCategory.generic,
      title: 'Error',
      message: "This chat's branch is not on this device yet.",
      code: 'RUN_ABANDONED',
      details: { code: 'BRANCH_UNAVAILABLE' },
    });

    render(<ChatErrorBanner />);

    expect(screen.getByText('Waiting for changes from your other device')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Resume' }));
    expect(continueChat).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['RUN_UNREADABLE', 'Part of this chat was written by a newer version of Tau.', 'Reload'],
    ['HISTORY_INVALID', 'This chat’s saved history can’t be read.', 'New chat'],
    ['LINE_INVALID', 'This chat’s saved history can’t be read.', 'New chat'],
    ['STORAGE_NOT_WRITABLE', 'Tau couldn’t save to this chat’s files.', 'Reload'],
    ['LOG_POISONED', 'Tau couldn’t save to this chat’s files.', 'Reload'],
    ['WORKER_UNAVAILABLE', 'Part of Tau did not finish loading', 'Reload'],
    ['HOST_NOT_PAIRED', 'Pair that computer to keep working with it.', 'Pair'],
    ['EXTERNAL_AGENT_RECOVERY_UNKNOWN', "Tau couldn't reopen the agent's session", 'Try again'],
  ] as const)('shows the HA5 recovery card for %s with its one action', (code, title, action) => {
    persisted({ category: errorCategory.generic, title: 'Error', message: 'A coded refusal', code });

    render(<ChatErrorBanner />);

    /* N4: the pair line is a status, the same card above the composer and in the chat. */
    const card = screen.getByRole(code === 'HOST_NOT_PAIRED' ? 'status' : 'alert');
    expect(card).toHaveTextContent(title);
    expect(
      within(card)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual([action]);
  });

  it.each([
    ['SYNC_ACCESS_HANDLE_UNAVAILABLE', 'Tau can’t save chats in this browser.'],
    ['WIRE_VERSION_UNSUPPORTED', 'Update Tau on that computer to keep working with it.'],
    ['FRAME_UNREADABLE', 'Update Tau on that computer to keep working with it.'],
  ] as const)('shows the HA5 card for %s, which ends the send with nothing to press', (code, title) => {
    persisted({ category: errorCategory.generic, title: 'Error', message: 'A coded refusal', code });

    render(<ChatErrorBanner />);

    expect(screen.getByRole('alert')).toHaveTextContent(title);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  /* HA5 code table: a `wait` code with its own line says it as status, and the send stays queued. */
  it.each([
    [
      'LEADER_VERSION_MISMATCH',
      'Another tab has a different version of Tau open on this chat. Reload that tab, and your message sends.',
    ],
    ['WRITER_LOCKED', 'This chat is running in Tau on this computer.'],
    ['CHAT_RUN_LIVE', 'A turn is still running in this chat. Your message sends when it finishes.'],
    ['REVISIONS_UNAVAILABLE', "This project's history is still opening. Your message sends when it's ready."],
  ] as const)('shows the line of %s as status with nothing to press', (code, line) => {
    persisted({ category: errorCategory.generic, title: 'Error', message: 'A coded refusal', code });

    render(<ChatErrorBanner />);

    expect(screen.getByRole('status')).toHaveTextContent(line);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  /* AR3-11: HOST_FAULT is cause-aware. A run that ended on one is that turn's; any other is a command refused. */
  it('should word a run that ended on a host fault as the turn going wrong, with no promise of Resume', async () => {
    const user = userEvent.setup();
    projected({ category: errorCategory.generic, title: 'Error', message: 'boom', code: 'HOST_FAULT' });

    render(<ChatErrorBanner />);

    expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong running this turn.');
    expect(screen.queryByRole('button', { name: 'Resume' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(regenerate).toHaveBeenCalledTimes(1);
  });

  it('should word a refused command that met a host fault as one to try again', () => {
    persisted({ category: errorCategory.generic, title: 'Error', message: 'boom', code: 'HOST_FAULT' });

    render(<ChatErrorBanner />);

    expect(screen.getByRole('alert')).toHaveTextContent('Tau couldn’t do that just now.Try again.');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  /* HA5 (I1, I4): the store now persists a refused command with its code and request, so this branch is reachable. */
  it('should word a host fault the store persisted for a refused command, with its request, as one to try again', () => {
    persisted({
      category: errorCategory.generic,
      title: 'Something went wrong',
      message: 'boom',
      code: 'HOST_FAULT',
      requestId: 'cmd_start',
      details: { runId: 'req_1', commandType: 'start' },
    });

    render(<ChatErrorBanner />);

    expect(screen.getByRole('alert')).toHaveTextContent('Tau couldn’t do that just now.Try again.');
    expect(screen.queryByText('boom')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Resume' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  /* HA5 (STOP-SILENT): a refused Stop offers no Try again, which would start a turn; the composer offers Stop again. */
  it('should offer nothing for a host fault that refused a Stop', () => {
    persisted({
      category: errorCategory.generic,
      title: 'Something went wrong',
      message: 'boom',
      code: 'HOST_FAULT',
      requestId: 'cmd_cancel',
      details: { runId: 'req_1', commandType: 'cancel' },
    });

    render(<ChatErrorBanner />);

    expect(screen.getByRole('alert')).toHaveTextContent('Tau couldn’t do that just now.');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(regenerate).not.toHaveBeenCalled();
  });

  it('should offer nothing for an uncoded failure that refused a Stop', () => {
    persisted({
      category: errorCategory.generic,
      title: 'Error',
      message: 'Chat chat_1 has no live host connector.',
      requestId: 'cmd_cancel',
      details: { runId: 'req_1', commandType: 'cancel' },
    });

    render(<ChatErrorBanner />);

    expect(screen.getByRole('alert')).toHaveTextContent('Chat chat_1 has no live host connector.');
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect(regenerate).not.toHaveBeenCalled();
  });

  it("should route an external agent's usage limit to its stop notice instead of the generic block", () => {
    const quota: ChatErrorPayload = {
      category: errorCategory.rateLimit,
      title: 'Rate limit exceeded',
      message: "You've hit your usage limit.",
      code: 'EXTERNAL_AGENT_LIMIT_REACHED',
      details: {
        agentId: 'codex',
        failure: { category: 'limit', title: "You've hit your usage limit.", actions: [] },
      },
    };
    vi.mocked(useChatSelector).mockImplementation((selector) =>
      selector({ error: undefined, persistedError: quota } as unknown as CombinedChatState),
    );

    render(<ChatErrorBanner />);

    expect(screen.getByRole('region', { name: 'External agent stop' })).toHaveTextContent(
      "You've hit your usage limit.",
    );
    expect(screen.queryByText('Rate limit exceeded')).not.toBeInTheDocument();
  });

  /* The refusal arrives as `overloaded` (the 503 it mirrors); the code, not the
   * category, picks the provider-account card over the service-unavailable one. */
  it('should route a provider-account refusal to its own card ahead of the category', () => {
    const refusal: ChatErrorPayload = {
      category: errorCategory.overloaded,
      title: 'Service Temporarily Unavailable',
      message: "The model provider's account is unavailable.",
      code: 'PROVIDER_ACCOUNT_EXHAUSTED',
      details: { providerId: 'openai', providerCode: 'credit_balance_exhausted', accountOwner: 'tau' },
    };
    vi.mocked(useChatSelector).mockImplementation((selector) =>
      selector({ error: undefined, persistedError: refusal } as unknown as CombinedChatState),
    );

    render(<ChatErrorBanner />);

    expect(screen.getByRole('status', { name: 'OpenAI models are unavailable right now' })).toBeInTheDocument();
    expect(screen.queryByText('Service Temporarily Unavailable')).not.toBeInTheDocument();
  });

  it('should keep the generic fallback for an external failure whose details do not match the stop schema', () => {
    const malformed: ChatErrorPayload = {
      category: errorCategory.generic,
      title: 'Error',
      message: 'codex stopped unexpectedly: Internal error',
      code: 'EXTERNAL_AGENT_FAILED',
      details: { agentId: 'codex' },
    };
    vi.mocked(useChatSelector).mockImplementation((selector) =>
      selector({ error: undefined, persistedError: malformed } as unknown as CombinedChatState),
    );

    render(<ChatErrorBanner />);

    expect(screen.queryByRole('region', { name: 'External agent stop' })).not.toBeInTheDocument();
    expect(screen.getByText('codex stopped unexpectedly: Internal error')).toBeInTheDocument();
  });

  it('should use the shared recovery card for generic failures without exposing a diagnostic action', () => {
    persisted({
      category: errorCategory.generic,
      title: 'Error',
      message: 'The model could not finish this turn.',
      raw: '{"internal":"generic-trace"}',
    });

    const { container } = render(<ChatErrorBanner />);

    expect(container.querySelector('[data-slot="chat-error-card"]')).toHaveTextContent(
      'The model could not finish this turn.',
    );
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.queryByTestId('code-viewer')).not.toBeInTheDocument();
  });

  it('should disclose generic diagnostics only after Tau Debug is enabled and opened', async () => {
    debug.enabled = true;
    persisted({
      category: errorCategory.generic,
      title: 'Error',
      message: 'The model could not finish this turn.',
      raw: '{"internal":"generic-trace"}',
    });

    render(<ChatErrorBanner />);

    expect(screen.queryByTestId('code-viewer')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Debug details' }));
    expect(screen.getByTestId('code-viewer')).toHaveTextContent('generic-trace');
  });

  it('renders the network banner for a dropped request', () => {
    const networkError: ChatErrorPayload = {
      category: errorCategory.network,
      title: 'Connection Error',
      message: 'Unable to connect',
    };
    vi.mocked(useChatSelector).mockImplementation((selector) =>
      selector({
        persistedError: networkError,
      } as unknown as CombinedChatState),
    );

    render(<ChatErrorBanner />);
    expect(screen.getByText('Couldn’t reach Tau')).toBeInTheDocument();
  });

  it('should replay the server-category fallback when Try again is clicked', async () => {
    const user = userEvent.setup();
    const serverError: ChatErrorPayload = {
      category: errorCategory.server,
      title: 'Server Error',
      message: 'Upstream failure',
    };
    vi.mocked(useChatSelector).mockImplementation((selector) =>
      selector({
        persistedError: serverError,
      } as unknown as CombinedChatState),
    );

    render(<ChatErrorBanner />);
    await user.click(screen.getByRole('button', { name: /try again/i }));

    expect(regenerate).toHaveBeenCalledTimes(1);
    expect(continueChat).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /resume/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^retry$/i })).not.toBeInTheDocument();
  });

  it('should replay the generic fallback when Try again is clicked', async () => {
    const user = userEvent.setup();
    const genericError: ChatErrorPayload = {
      category: errorCategory.generic,
      title: 'Error',
      message: 'Something went wrong',
    };
    vi.mocked(useChatSelector).mockImplementation((selector) =>
      selector({
        persistedError: genericError,
      } as unknown as CombinedChatState),
    );

    render(<ChatErrorBanner />);

    await user.click(screen.getByRole('button', { name: /try again/i }));

    expect(regenerate).toHaveBeenCalledTimes(1);
    expect(continueChat).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /resume/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^retry$/i })).not.toBeInTheDocument();
  });

  it('should replay unknown fallback categories from Try again', async () => {
    const user = userEvent.setup();
    const unknownError = {
      category: 'unknown',
      title: 'Unknown Error',
      message: 'Something unusual happened',
    } as unknown as ChatErrorPayload;
    vi.mocked(useChatSelector).mockImplementation((selector) =>
      selector({
        persistedError: unknownError,
      } as unknown as CombinedChatState),
    );

    render(<ChatErrorBanner />);

    await user.click(screen.getByRole('button', { name: /try again/i }));

    expect(regenerate).toHaveBeenCalledTimes(1);
    expect(continueChat).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /resume/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^retry$/i })).not.toBeInTheDocument();
  });

  it('should show the paused shortfall from a projected credit failure', () => {
    const error: ChatErrorPayload = {
      category: errorCategory.credits,
      title: 'Credit Limit Reached',
      message: 'Insufficient Tau credit for this model request.',
      code: 'INSUFFICIENT_CREDIT',
      httpStatus: 402,
      details: {
        requiredCreditAtoms: '3084332',
        availableCreditAtoms: '2960000',
        routeId: 'openai-gpt-6-astra',
      },
    };
    const state = projectedFailure(error);
    vi.mocked(useChatSelector).mockImplementation((selector) => selector(state));

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<ChatErrorBanner />, {
      wrapper: ({ children }: { readonly children: ReactNode }) => (
        <MemoryRouter>
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        </MemoryRouter>
      ),
    });

    expect(
      screen.getByText(
        'This turn needs 13 more credits on openai-gpt-6-astra. Add credits or switch to a cheaper model, then resume.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resume' })).toBeInTheDocument();
  });

  /* W2 carries `details` from the 402 through the persisted ChatError even
   * before a host projection catches up. */
  it('should show the denial shortfall from a persisted credit error', () => {
    persisted({
      category: errorCategory.credits,
      title: 'Credit Limit Reached',
      message: 'Insufficient Tau credit for this model request.',
      details: {
        requiredCreditAtoms: '3084332',
        availableCreditAtoms: '2960000',
        routeId: 'openai-gpt-6-astra',
      },
    });

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<ChatErrorBanner />, {
      wrapper: ({ children }: { readonly children: ReactNode }) => (
        <MemoryRouter>
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        </MemoryRouter>
      ),
    });

    expect(screen.getByText('This message needs 13 more credits on openai-gpt-6-astra.')).toBeInTheDocument();
    expect(screen.getByText('Add credits to send this')).toBeInTheDocument();
    expect(screen.queryByText(/Tau paused this turn/iu)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Resume' })).not.toBeInTheDocument();
  });

  /* The useSyncExternalStore contract requires a cached snapshot. Parsing inside the selector
   * returned a fresh object with a nested `details` record on every read, which
   * looped the chat panel into "Maximum update depth exceeded". */
  it('should select stable snapshots for a structured runtime credit error', () => {
    const runtimeError = new Error(
      JSON.stringify({
        category: errorCategory.credits,
        title: 'Credit Limit Reached',
        message: 'Insufficient Tau credit for this model request.',
        code: 'INSUFFICIENT_CREDIT',
        httpStatus: 402,
        details: { requiredCreditAtoms: '3084332', availableCreditAtoms: '2960000', routeId: 'openai-gpt-6-astra' },
      }),
    );
    const state = { persistedError: parseErrorForPersistence(runtimeError) } as unknown as CombinedChatState;
    const snapshots: Array<[unknown, unknown]> = [];
    vi.mocked(useChatSelector).mockImplementation((selector) => {
      const value = selector(state);
      snapshots.push([value, selector(state)]);
      return value;
    });

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<ChatErrorBanner />, {
      wrapper: ({ children }: { readonly children: ReactNode }) => (
        <MemoryRouter>
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        </MemoryRouter>
      ),
    });

    expect(snapshots.length).toBeGreaterThan(0);
    for (const [first, second] of snapshots) {
      expect(Object.is(first, second)).toBe(true);
    }
    expect(screen.getByText('Add credits to send this')).toBeInTheDocument();
  });

  /* The funded boundary's own 402 copy is credit-denominated and reaches the
   * banner verbatim — the chat never restates a charge in dollars (B4 R2). */
  it('should keep an unretained credit refusal in the funding and send flow', async () => {
    const creditMessage = 'Insufficient Tau credit for this model request.';
    const creditError: ChatErrorPayload = {
      category: errorCategory.credits,
      title: 'Credit Limit Reached',
      message: creditMessage,
    };
    persisted(creditError);

    /* `ChatErrorCredits` reads live entitlements to choose its top-up route. */
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<ChatErrorBanner />, {
      wrapper: ({ children }: { readonly children: ReactNode }) => (
        <MemoryRouter>
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        </MemoryRouter>
      ),
    });

    expect(screen.getByText('Add credits to send this')).toBeInTheDocument();
    expect(screen.getByText(creditMessage)).toBeInTheDocument();
    expect(screen.queryByText(/\$/)).not.toBeInTheDocument();
    expect(screen.queryByText('Processing error')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /retry/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /try again/i })).not.toBeInTheDocument();

    expect(screen.queryByRole('button', { name: /resume/i })).not.toBeInTheDocument();
    expect(continueChat).not.toHaveBeenCalled();
    expect(regenerate).not.toHaveBeenCalled();
  });

  /* The state every seeded first turn and every queued send is admitted in: the host attached and the log read to its
   * end. The page's own credit refusal used to be hidden there as a legacy error (launch audit N-1, A-10). */
  it('should show the credits card for a turn refused at admission on a healthy, attached chat', () => {
    const projection = createActor(chatProjectionLogic).start();
    projection.send({ type: 'batch', answer: { status: 'batch', cursor: 0, nextCursor: 0, endCursor: 0, events: [] } });
    const { context } = projection.getSnapshot();
    projection.stop();
    const refusal = refusalOfGesture(
      {
        category: errorCategory.credits,
        title: 'Credit Limit Reached',
        message: 'Insufficient Tau credit for this model request.',
        code: 'INSUFFICIENT_CREDIT',
      },
      { kind: 'send', projection: context, createId: () => 'gesture-1' },
    );
    machine.waiting = undefined;
    vi.mocked(useChatSelector).mockImplementation((selector) =>
      selector({
        error: undefined,
        persistedError: refusal,
        projection: context,
        attachmentStatus: 'attached',
      } as unknown as CombinedChatState),
    );

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<ChatErrorBanner />, {
      wrapper: ({ children }: { readonly children: ReactNode }) => (
        <MemoryRouter>
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        </MemoryRouter>
      ),
    });

    expect(screen.getByText('Add credits to send this')).toBeInTheDocument();
  });

  it('renders decoded Google provider errors instead of opaque byte lists', () => {
    vi.mocked(useChatSelector).mockImplementation((selector) =>
      selector({
        persistedError: parseErrorForPersistence(
          new Error(`Google request failed with status code 400: ${googleInvalidArgumentByteList}`),
        ),
      } as unknown as CombinedChatState),
    );

    render(<ChatErrorBanner />);

    expect(screen.getByText('Request contains an invalid argument.')).toBeInTheDocument();
    expect(screen.queryByText(/91,123,10/)).not.toBeInTheDocument();
  });
});

// ── Abandoned while the gateway owned the model attempt (charter W3, D4) ──────────────────────────

describe('ChatError for a run abandoned on a pending model attempt', () => {
  /* The staging deploy cut's ending row: the host's lost-reply retry found the cut attempt still `pending` and the run
   * actor recorded its `wait` code under RUN_ABANDONED (RA-R1). */
  const incidentAttemptId = 'req_3rjXPO5xoJfZO7udW0vSk:1:5';
  const incidentMessage = `The gateway has not finished model request ${incidentAttemptId}; resume the turn once it has.`;
  const incidentEndingRow: ChatErrorPayload = {
    category: errorCategory.generic,
    title: 'Error',
    message: incidentMessage,
    code: 'RUN_ABANDONED',
    details: { attemptId: incidentAttemptId, code: 'MODEL_ATTEMPT_PENDING' },
  };
  const pendingTitle = 'Checking whether the last model call finished';
  const fetchAttempt = vi.fn<typeof globalThis.fetch>();
  const advance = async (milliseconds: number): Promise<void> => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(milliseconds);
    });
  };

  beforeEach(() => {
    debug.enabled = false;
    resumableFailureOverrides.clear();
    resetFailureAnnouncementsForTest();
    vi.clearAllMocks();
    resetAutoResumes();
    vi.useFakeTimers();
    vi.stubGlobal('fetch', fetchAttempt);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('should announce the approved pending card as busy status, not "Chat paused", and keep the raw failure in Tau Debug', async () => {
    debug.enabled = true;
    const user = userEvent.setup();
    projected(incidentEndingRow);

    render(<ChatErrorBanner />);

    const status = screen.getByRole('status', { name: pendingTitle });
    expect(status).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByText(pendingTitle)).toBeInTheDocument();
    expect(screen.queryByText('Chat paused')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Resume' })).not.toBeInTheDocument();
    expect(screen.queryByText(incidentMessage)).not.toBeInTheDocument();

    // Keyboard only: the one control is Tau Debug's disclosure, and it opens on Enter. Testing Library's async wrapper
    // waits on a real macrotask, so the clock is real for the keystrokes.
    vi.useRealTimers();
    await user.tab();
    const details = screen.getByRole('button', { name: 'Debug details' });
    expect(details).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(screen.getByTestId('code-viewer')).toHaveTextContent(incidentMessage);
  });

  it('should show the resumable pause card once the chat no longer waits on the attempt', async () => {
    const user = userEvent.setup();
    projected(incidentEndingRow);
    // Past the run's bound, or once the wait resumed the run, the machine waits on nothing.
    machine.waiting = undefined;

    render(<ChatErrorBanner />);

    expect(screen.queryByRole('status', { name: pendingTitle })).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Chat paused');
    expect(screen.getByText('Everything up to here is saved.')).toBeInTheDocument();
    expect(continueChat).not.toHaveBeenCalled();

    // Keyboard only: Resume is reachable by Tab and continues the turn on Enter.
    vi.useRealTimers();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Resume' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(continueChat).toHaveBeenCalledTimes(1);
    expect(regenerate).not.toHaveBeenCalled();
  });

  it('should never ask the attempt route or resume from the card itself', async () => {
    projected(incidentEndingRow);

    const first = render(<ChatErrorBanner />);
    await advance(10 * 60 * 1000);
    first.unmount();
    render(<ChatErrorBanner />);
    await advance(10 * 60 * 1000);

    expect(fetchAttempt).not.toHaveBeenCalled();
    expect(continueChat).not.toHaveBeenCalled();
    expect(screen.getByRole('status', { name: pendingTitle })).toBeInTheDocument();
  });
});
