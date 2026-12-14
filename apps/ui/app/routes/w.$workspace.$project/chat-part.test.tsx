// @vitest-environment jsdom
/**
 * The chat's part ring (`ChatPart`) and its boundary, reporting through the real reporter, the real SDK with its
 * `beforeSend` (`beforeSendSentryEvent`, `applyErrorDetails`) and the root error hooks (`react-root-errors`): only
 * delivery is replaced. TPI-4 (T-REPORT) and TPI-5 (T-PRIVACY) end to end through the chat's own boundary.
 */
/* eslint-disable @typescript-eslint/naming-convention -- Sentry envelopes and environment keys are wire contracts. */
import { testChatId } from '#services/agent-ids.fixture.js';
import type * as SentryReact from '@sentry/react';
import type { BrowserOptions } from '@sentry/react';
import type { ReactNode } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { MyMessagePart } from '@taucad/chat';
import type * as ChatPartModule from '#routes/w.$workspace.$project/chat-part.js';

const delivery = vi.hoisted(() => ({ events: [] as unknown[], captureException: vi.fn() }));
const flags = vi.hoisted(() => ({ tauDebug: false }));
vi.mock('#flags/use-feature.js', () => ({ useFeature: (flag: 'tauDebug') => flags[flag] }));
vi.mock('#environment.config.js', () => ({
  ENV: { SENTRY_DSN: 'https://public@o0.ingest.sentry.io/42', NODE_ENV: 'test' },
}));
vi.mock('#lib/observability-harness-context.js', () => ({
  isObservabilityHarnessDirect: () => false,
  observabilityHarnessTags: () => ({}),
}));
vi.mock('@sentry/react', async (importOriginal) => {
  const sentry = await importOriginal<typeof SentryReact>();
  return {
    ...sentry,
    captureException: (...parameters: Parameters<typeof sentry.captureException>) => {
      delivery.captureException(...parameters);
      return sentry.captureException(...parameters);
    },
    init: (options: BrowserOptions) =>
      sentry.init({
        ...options,
        transport: () => ({
          send: async ([, items]) => {
            for (const [header, payload] of items) {
              if (header.type === 'event') {
                delivery.events.push(payload);
              }
            }
            return { statusCode: 200 };
          },
          flush: async () => true,
        }),
      }),
  };
});

const sentinel = 'SENTINEL-chat-content-7f3a';

type TodosPart = Extract<MyMessagePart, { type: 'tool-update_todos' }>;
type TodosState = 'input-available' | 'output-available';

/**
 * An `update_todos` part as a part settled before its input arrived holds it: `note` stands in for any string the
 * input carries, and `items` is missing.
 */
const todosPart = (state: TodosState, note = 'n'): TodosPart =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- intentionally invalid input: the malformed part under test.
  ({ type: 'tool-update_todos', toolCallId: 'call_1', state, input: { note } }) as unknown as TodosPart;

const inputOf = (part: TodosPart): Readonly<{ note: string; items?: readonly unknown[] }> =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- the malformed input the part under test carries.
  part.input as unknown as Readonly<{ note: string; items?: readonly unknown[] }>;

/** A card that assumes `items` (a TypeError on the incident's part). */
function ItemsCard({ part }: { readonly part: TodosPart }): React.JSX.Element {
  return <p data-testid='todos-card'>{inputOf(part).items!.length}</p>;
}

/** A card that parses its input as JSON (a SyntaxError whose message quotes it). */
function ParsingCard({ part }: { readonly part: TodosPart }): React.JSX.Element {
  return <p>{String(JSON.parse(inputOf(part).note))}</p>;
}

let chatPart: typeof ChatPartModule;

/*
 * React logs every caught render error; the assertions are on what the boundary and the reporter do with it. The
 * console is silenced for the whole file, not spied per test: the SDK wraps `console.error` once per process, and a
 * restored spy would take its wrapper, and the console breadcrumbs T-PRIVACY checks, with it.
 */
const consoleError = console.error;
beforeAll(() => {
  console.error = () => undefined;
});
afterAll(() => {
  console.error = consoleError;
});

/*
 * Each test re-imports the part and the reporter after `resetModules`. The first import in a cold worker transforms
 * the Sentry SDK and the chat modules, which burn-in observed past the 10 s default (1 of 10 shuffled runs); later
 * ones take milliseconds.
 */
const coldImportTimeout = 30_000;

beforeEach(async () => {
  vi.resetModules();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  chatPart = await import('#routes/w.$workspace.$project/chat-part.js');
  const { startErrorReporting } = await import('#lib/error-reporting.js');
  await startErrorReporting();
}, coldImportTimeout);

afterEach(async () => {
  cleanup();
  const sentry = await import('@sentry/react');
  await sentry.close();
  delivery.events.length = 0;
  delivery.captureException.mockClear();
  vi.restoreAllMocks();
});

const renderPart = async <Part extends MyMessagePart>(
  card: (props: { readonly part: Part }) => ReactNode,
  part: Part,
  partIndex = 2,
) => {
  const { reactRootErrorHooks } = await import('#lib/react-root-errors.js');
  const { ChatPart } = chatPart;
  const Card = card;
  const ui = (current: Part): ReactNode => (
    <ChatPart part={current} identity={{ chatId: testChatId('chat_1'), messageId: 'msg_1', partKey: 'key', partIndex }}>
      <Card part={current} />
    </ChatPart>
  );
  const view = render(ui(part), { onCaughtError: reactRootErrorHooks.onCaughtError });
  return {
    ...view,
    rerenderPart: (next: Part): void => {
      view.rerender(ui(next));
    },
  };
};

const flush = async (): Promise<void> => {
  const sentry = await import('@sentry/react');
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
  await sentry.flush(2000);
};

describe('ChatPart', () => {
  it('should show the failed step in place, never its message, and its error name only in debug details', async () => {
    flags.tauDebug = false;
    await renderPart(ItemsCard, todosPart('output-available', sentinel));

    const step = screen.getByRole('button', { name: 'Couldn’t show this step' });
    fireEvent.click(step);
    expect(screen.getByText('Tau couldn’t show this step.')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('TypeError');
    expect(screen.queryByTestId('todos-card')).not.toBeInTheDocument();
    // The thrown message ("Cannot read properties of undefined …") and the part's content never reach the page.
    expect(document.body.textContent).not.toMatch(/Cannot read properties/u);
    expect(document.body.textContent).not.toContain(sentinel);
  });

  it('should offer Retry as the failed row’s own control, beside its line and never inside it', async () => {
    await renderPart(ItemsCard, todosPart('output-available', sentinel));

    const step = screen.getByRole('button', { name: 'Couldn’t show this step' });
    const retry = screen.getByRole('button', { name: 'Retry' });
    expect(retry.closest('[data-slot="tool-card-actions"]')).not.toBeNull();
    expect(retry).toHaveAttribute('data-row-action');
    expect(step).not.toContainElement(retry);
    expect(retry.closest('[data-slot="chat-row"]')).toBe(step.closest('[data-slot="chat-row"]'));
  });

  it('should keep the error name for Tau’s debug setting', async () => {
    flags.tauDebug = true;
    await renderPart(ItemsCard, todosPart('output-available', sentinel));

    fireEvent.click(screen.getByRole('button', { name: 'Couldn’t show this step' }));
    expect(screen.getByText('Details').closest('details')).toHaveTextContent('TypeError');
    expect(document.body.textContent).not.toContain(sentinel);
    flags.tauDebug = false;
  });

  it('should report one throwing part once across its retry, re-renders and the root hook (T-REPORT)', async () => {
    const part = todosPart('output-available');
    const view = await renderPart(ItemsCard, part);

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const retry = screen.queryByRole('button', { name: 'Retry' });
      if (retry !== null) {
        fireEvent.click(retry);
      }
      // A new part object in the same state, as each streamed fold presents it.
      view.rerenderPart({ ...part });
      // oxlint-disable-next-line no-await-in-loop -- each retry settles before the next, as a person's clicks do.
      await flush();
    }
    await flush();

    // The one retry was spent and failed again: Retry is gone.
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    expect(delivery.captureException).toHaveBeenCalledOnce();
    expect(delivery.events).toHaveLength(1);
    expect(delivery.events[0]).toMatchObject({
      level: 'error',
      fingerprint: ['chat.tool_part_failed', 'update_todos', 'TypeError'],
      tags: {
        tau_event: 'chat.tool_part_failed',
        tool: 'update_todos',
        tool_kind: 'static',
        part_state: 'output-available',
        boundary: 'part',
        surface: 'transcript',
        error_name: 'TypeError',
      },
      contexts: {
        tau_chat_part: { message_id: 'msg_1', tool_call_id: 'call_1', part_index: 2 },
        react: { componentStack: expect.stringContaining('ItemsCard') as unknown },
      },
      exception: {
        values: [{ type: 'ToolPartRenderError', value: 'Tool part failed to render: update_todos/output-available' }],
      },
    });
  });

  it('should report the part again when it recovers and fails in a new state, never twice in one state', async () => {
    const view = await renderPart(ItemsCard, todosPart('input-available'));
    await flush();
    view.rerenderPart(todosPart('input-available'));
    await flush();
    view.rerenderPart(todosPart('output-available'));
    await flush();
    view.rerenderPart(todosPart('output-available'));
    await flush();

    expect(delivery.events).toHaveLength(2);
    expect(delivery.events.map((event) => (event as { tags?: { part_state?: string } }).tags?.part_state)).toEqual([
      'input-available',
      'output-available',
    ]);
  });

  it('should send no part content when a card throws JSON.parse on its input (T-PRIVACY)', async () => {
    // V8 quotes about ten characters of the text it failed to parse: a short sentinel is quoted whole.
    const quoted = 'Zq7xK3';
    const sentry = await import('@sentry/react');
    const breadcrumbs: unknown[] = [];
    sentry.addEventProcessor((event) => {
      breadcrumbs.push(...(event.breadcrumbs ?? []));
      return event;
    });
    await renderPart(ParsingCard, todosPart('output-available', `${quoted} {"items": ["private"]}`));
    await flush();

    expect(delivery.events).toHaveLength(1);
    expect(delivery.events[0]).toMatchObject({
      fingerprint: ['chat.tool_part_failed', 'update_todos', 'SyntaxError'],
      tags: { error_name: 'SyntaxError' },
    });
    // The console breadcrumbs the logged error left ride on the event, scrubbed to the error's name.
    expect(breadcrumbs).toContainEqual(expect.objectContaining({ category: 'console', level: 'error' }));
    expect(JSON.stringify(breadcrumbs)).toContain('SyntaxError');
    expect(JSON.stringify(breadcrumbs)).not.toContain(quoted);
    expect(JSON.stringify(delivery.events)).not.toContain(quoted);
  });

  it('should send no part content when a card throws a string (T-PRIVACY)', async () => {
    function ThrowingTextCard({ part }: { readonly part: TodosPart }): React.JSX.Element {
      // oxlint-disable-next-line no-throw-literal, typescript/only-throw-error -- a thrown primitive is the case under test.
      throw inputOf(part).note;
    }
    await renderPart(ThrowingTextCard, todosPart('output-available', sentinel));
    await flush();

    expect(delivery.events.length).toBeGreaterThan(0);
    expect(delivery.events[0]).toMatchObject({ fingerprint: ['chat.tool_part_failed', 'update_todos', 'NonError'] });
    expect(JSON.stringify(delivery.events)).not.toContain(sentinel);
  });

  it('should report a failing non-tool part under its part label, with no state and no call id', async () => {
    const text: MyMessagePart = { type: 'text', text: sentinel, state: 'done' };
    function TextCard({ part }: { readonly part: MyMessagePart }): React.JSX.Element {
      throw new RangeError(part.type === 'text' ? part.text : 'no text');
    }
    await renderPart(TextCard, text, 0);
    await flush();

    expect(delivery.events).toHaveLength(1);
    expect(delivery.events[0]).toMatchObject({
      fingerprint: ['chat.tool_part_failed', 'part:text', 'RangeError'],
      tags: { tool: 'part:text', tool_kind: 'part', part_state: 'unknown', boundary: 'part' },
      contexts: { tau_chat_part: { message_id: 'msg_1', part_index: 0 } },
    });
    expect(JSON.stringify(delivery.events)).not.toContain('tool_call_id');
    expect(JSON.stringify(delivery.events)).not.toContain(sentinel);
  });

  it('should render the card and drop the fallback when a new part object with valid data arrives', async () => {
    const view = await renderPart(ItemsCard, todosPart('output-available'));
    expect(screen.getByRole('button', { name: 'Couldn’t show this step' })).toBeInTheDocument();

    // oxlint-disable-next-line typescript/consistent-type-assertions -- the card reads `items` only.
    view.rerenderPart({
      ...todosPart('output-available'),
      input: { note: 'n', items: [1, 2] },
    } as unknown as TodosPart);
    await flush();

    expect(screen.getByTestId('todos-card')).toHaveTextContent('2');
    expect(screen.queryByRole('button', { name: 'Couldn’t show this step' })).not.toBeInTheDocument();
    expect(delivery.events).toHaveLength(1);
  });
});

describe('PartBoundary', () => {
  it('should keep the failed fallback when the same part object renders again', () => {
    const { PartBoundary } = chatPart;
    const part = todosPart('output-available');
    const onError = vi.fn();
    const fallback = vi.fn(() => <p>failed</p>);
    const view = render(
      <PartBoundary resetKey={part} onError={onError} fallback={fallback}>
        <ItemsCard part={part} />
      </PartBoundary>,
    );
    view.rerender(
      <PartBoundary resetKey={part} onError={onError} fallback={fallback}>
        <ItemsCard part={part} />
      </PartBoundary>,
    );

    expect(screen.getByText('failed')).toBeInTheDocument();
    expect(onError).toHaveBeenCalledOnce();
  });

  it('should hand every failure to onError, its retry included: the reporter dedupes, not the boundary', () => {
    const { PartBoundary } = chatPart;
    const part = todosPart('output-available');
    const onError = vi.fn();
    render(
      <PartBoundary
        resetKey={part}
        onError={onError}
        fallback={({ retry }) =>
          retry === undefined ? (
            <p>spent</p>
          ) : (
            <button type='button' onClick={retry}>
              Retry
            </button>
          )
        }
      >
        <ItemsCard part={part} />
      </PartBoundary>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(screen.getByText('spent')).toBeInTheDocument();
    expect(onError).toHaveBeenCalledTimes(2);
  });

  it('should render its children again on Retry and show them once they no longer throw', () => {
    const { PartBoundary } = chatPart;
    let isFailing = true;
    function FailsFirstMount(): React.JSX.Element {
      if (isFailing) {
        throw new RangeError('first mount');
      }
      return <p>recovered</p>;
    }
    render(
      <PartBoundary
        resetKey='same'
        onError={vi.fn()}
        fallback={({ retry }) => (
          <button type='button' disabled={retry === undefined} onClick={retry}>
            Retry
          </button>
        )}
      >
        <FailsFirstMount />
      </PartBoundary>,
    );

    isFailing = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(screen.getByText('recovered')).toBeInTheDocument();
  });
});
