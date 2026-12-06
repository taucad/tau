// @vitest-environment jsdom
/**
 * Chat part reports with the real SDK, its event processors and `beforeSend` (`beforeSendSentryEvent`,
 * `applyErrorDetails`), the root error hooks (`react-root-errors`) and a minimal part boundary standing in for the
 * chat's own: only delivery is replaced. TPI-4 (T-REPORT) and TPI-5 (T-PRIVACY).
 */
/* eslint-disable @typescript-eslint/naming-convention -- Sentry envelopes and environment keys are wire contracts. */
import type * as SentryReact from '@sentry/react';
import type { BrowserOptions } from '@sentry/react';
import { Component } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type * as ChatPartReporting from '#lib/chat-part-reporting.js';

const delivery = vi.hoisted(() => ({ events: [] as unknown[], captureException: vi.fn() }));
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

type TodosPart = Readonly<{
  type: 'tool-update_todos';
  toolCallId: string;
  state: 'output-available';
  input: Readonly<{ note: string; items?: readonly string[] }>;
}>;

type BoundaryProps = Readonly<{ part: TodosPart; messageId: string; partIndex: number; children: ReactNode }>;

/** The part ring as the chat's boundary will be: it reports from componentDidCatch and offers a retry. */
class TestPartBoundary extends Component<BoundaryProps, { failed: boolean }> {
  public static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  public override state = { failed: false };

  public override componentDidCatch(error: Error, info: ErrorInfo): void {
    const { part, messageId, partIndex } = this.props;
    const { tool, toolKind } = reporting.toolPartLabel(part);
    void reporting.reportToolPartFailure(error, {
      tool,
      toolKind,
      partState: part.state,
      boundary: 'part',
      surface: 'transcript',
      chatId: 'chat_1',
      messageId,
      toolCallId: part.toolCallId,
      partIndex,
      ...(info.componentStack ? { componentStack: info.componentStack } : {}),
    });
  }

  public override render(): ReactNode {
    if (this.state.failed) {
      return (
        <button
          type='button'
          onClick={() => {
            this.setState({ failed: false });
          }}
        >
          Try again
        </button>
      );
    }
    return this.props.children;
  }
}

/** A card that assumes `items` (TypeError on the incident's part). */
const ItemsCard = ({ part }: Readonly<{ part: TodosPart }>): ReactNode => <p>{part.input.items!.length}</p>;

/** A card that parses its input as JSON (SyntaxError quoting it). */
const ParsingCard = ({ part }: Readonly<{ part: TodosPart }>): ReactNode => (
  <p>{String(JSON.parse(part.input.note))}</p>
);

let reporting: typeof ChatPartReporting;

beforeEach(async () => {
  vi.resetModules();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  reporting = await import('#lib/chat-part-reporting.js');
  const { startErrorReporting } = await import('#lib/error-reporting.js');
  await startErrorReporting();
});

afterEach(async () => {
  cleanup();
  const sentry = await import('@sentry/react');
  await sentry.close();
  delivery.events.length = 0;
  delivery.captureException.mockClear();
  vi.restoreAllMocks();
});

const renderPart = async (card: (props: Readonly<{ part: TodosPart }>) => ReactNode, part: TodosPart) => {
  const { reactRootErrorHooks } = await import('#lib/react-root-errors.js');
  const Card = card;
  const ui = (current: TodosPart): ReactNode => (
    <TestPartBoundary part={current} messageId='msg_1' partIndex={2}>
      <Card part={current} />
    </TestPartBoundary>
  );
  const view = render(ui(part), { onCaughtError: reactRootErrorHooks.onCaughtError });
  return {
    ...view,
    rerenderPart: (next: TodosPart): void => {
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

it('should report one throwing part once across retries, re-renders and the root hook (T-REPORT)', async () => {
  const part: TodosPart = {
    type: 'tool-update_todos',
    toolCallId: 'call_1',
    state: 'output-available',
    input: { note: 'n' },
  };
  const view = await renderPart(ItemsCard, part);

  for (let attempt = 0; attempt < 5; attempt += 1) {
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    // A new message object for the same part, as each streamed fold presents it.
    view.rerenderPart({ ...part, input: { ...part.input } });
    // oxlint-disable-next-line no-await-in-loop -- each retry settles before the next, as a person's clicks do.
    await flush();
  }
  await flush();

  expect(delivery.captureException).toHaveBeenCalledOnce();
  expect(delivery.events).toHaveLength(1);
  expect(delivery.events[0]).toMatchObject({
    level: 'error',
    fingerprint: ['chat.tool_part_failed', 'update_todos', 'TypeError'],
    tags: { tau_event: 'chat.tool_part_failed', tool: 'update_todos', error_name: 'TypeError', boundary: 'part' },
    contexts: { tau_chat_part: { message_id: 'msg_1', tool_call_id: 'call_1', part_index: 2 } },
    exception: {
      values: [{ type: 'ToolPartRenderError', value: 'Tool part failed to render: update_todos/output-available' }],
    },
  });
});

it('should send no part content when a card throws JSON.parse on its input (T-PRIVACY)', async () => {
  const part: TodosPart = {
    type: 'tool-update_todos',
    toolCallId: 'call_2',
    state: 'output-available',
    input: { note: `${sentinel} {"items": ["private"]}` },
  };
  await renderPart(ParsingCard, part);
  await flush();

  expect(delivery.events).toHaveLength(1);
  expect(delivery.events[0]).toMatchObject({
    fingerprint: ['chat.tool_part_failed', 'update_todos', 'SyntaxError'],
    tags: { error_name: 'SyntaxError' },
  });
  expect(JSON.stringify(delivery.events)).not.toContain(sentinel);
});
