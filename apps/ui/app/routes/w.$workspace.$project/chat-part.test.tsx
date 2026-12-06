// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { MyMessagePart } from '@taucad/chat';
import { ChatPart, PartBoundary } from '#routes/w.$workspace.$project/chat-part.js';

const reportUiError = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('#lib/error-reporting.js', () => ({ reportUiError }));

type ReadFilePart = Extract<MyMessagePart, { type: 'tool-read_file'; state: 'output-available' }>;

const sentinel = 'secret-path-in-chat-content';

/** A part whose card throws while its input is missing, as a part settled before its input arrived did. */
const brokenPart = (): ReadFilePart => ({
  type: 'tool-read_file',
  toolCallId: 'call-read-1',
  state: 'output-available',
  // oxlint-disable-next-line typescript/consistent-type-assertions -- intentionally invalid input: the malformed part under test.
  input: undefined as unknown as ReadFilePart['input'],
  output: { content: sentinel, size: 1, contentKind: 'text', totalLines: 1 },
});

const validPart = (): ReadFilePart => ({
  type: 'tool-read_file',
  toolCallId: 'call-read-1',
  state: 'output-available',
  input: { targetFile: 'main.ts' },
  output: { content: 'ok', size: 2, contentKind: 'text', totalLines: 1 },
});

/** A card that reads its input without a guard, the way cards treat states they consider unreachable. */
function ReadCard({ part }: { readonly part: ReadFilePart }): React.JSX.Element {
  return <div data-testid='read-card'>{part.input.targetFile.toUpperCase()}</div>;
}

const renderPart = (part: ReadFilePart): ReturnType<typeof render> =>
  render(
    <ChatPart part={part} identity={{ messageId: 'msg-1', partKey: part.toolCallId }}>
      <ReadCard part={part} />
    </ChatPart>,
  );

let consoleError: MockInstance<typeof console.error>;
beforeEach(() => {
  // React logs every caught render error; the assertions below are on what the boundary does with it.
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  consoleError.mockRestore();
  reportUiError.mockClear();
});

describe('ChatPart', () => {
  it('should show the failed step in place with the error name only, never its message', () => {
    renderPart(brokenPart());

    const failed = screen.getByText(/Tau couldn't show this step\. \(TypeError\)/u);
    expect(failed).toBeInTheDocument();
    expect(screen.queryByTestId('read-card')).not.toBeInTheDocument();
    // The thrown message ("Cannot read properties of undefined …") and the part's content never reach the page.
    expect(document.body.textContent).not.toMatch(/Cannot read properties/u);
    expect(document.body.textContent).not.toContain(sentinel);
  });

  it('should report the failure once with the part boundary tag and the component stack', () => {
    renderPart(brokenPart());

    expect(reportUiError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: 'TypeError' }), {
      contexts: { react: { componentStack: expect.stringContaining('ReadCard') as unknown } },
      tags: { boundary: 'part' },
    });
  });

  it('should offer one Retry and hide it after the retry fails again, without reporting twice', async () => {
    renderPart(brokenPart());

    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(screen.getByText(/Tau couldn't show this step\./u)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    expect(reportUiError).toHaveBeenCalledOnce();
  });

  it('should render the card and drop the fallback when a new part object with valid data arrives', () => {
    const view = renderPart(brokenPart());
    expect(screen.getByText(/Tau couldn't show this step\./u)).toBeInTheDocument();

    const next = validPart();
    view.rerender(
      <ChatPart part={next} identity={{ messageId: 'msg-1', partKey: next.toolCallId }}>
        <ReadCard part={next} />
      </ChatPart>,
    );

    expect(screen.getByTestId('read-card')).toHaveTextContent('MAIN.TS');
    expect(screen.queryByText(/Tau couldn't show this step\./u)).not.toBeInTheDocument();
    expect(reportUiError).toHaveBeenCalledOnce();
  });
});

describe('PartBoundary', () => {
  it('should keep the failed fallback when the same part object renders again', () => {
    const part = brokenPart();
    const onError = vi.fn();
    const fallback = vi.fn(() => <p>failed</p>);
    const view = render(
      <PartBoundary resetKey={part} onError={onError} fallback={fallback}>
        <ReadCard part={part} />
      </PartBoundary>,
    );
    view.rerender(
      <PartBoundary resetKey={part} onError={onError} fallback={fallback}>
        <ReadCard part={part} />
      </PartBoundary>,
    );

    expect(screen.getByText('failed')).toBeInTheDocument();
    expect(onError).toHaveBeenCalledOnce();
  });

  it('should render its children again on Retry and show them once they no longer throw', async () => {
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
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(screen.getByText('recovered')).toBeInTheDocument();
  });
});
