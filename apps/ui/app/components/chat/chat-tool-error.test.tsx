import { afterEach, describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { ToolExecutionError } from '@taucad/chat';
import { RotateCcw, XCircle } from 'lucide-react';
import { ChatToolRowAction } from '@taucad/chat-ui/components/chat-tool-card';
import { ChatToolError } from '#components/chat/chat-tool-error.js';

const flags = vi.hoisted(() => ({ tauDebug: false }));
vi.mock('#flags/use-feature.js', () => ({ useFeature: (flag: 'tauDebug') => flags[flag] }));
vi.mock('#hooks/use-cookie.js', () => ({
  useCookie: (_name: string, defaultValue: boolean) => [defaultValue, vi.fn(), vi.fn()],
}));

afterEach(() => {
  flags.tauDebug = false;
});

const createError = (
  errorCode: ToolExecutionError['errorCode'],
  overrides: Partial<ToolExecutionError> = {},
): ToolExecutionError => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- test factory for discriminated union
  return {
    errorCode,
    message: 'Test error message',
    toolName: 'read_file',
    toolCallId: 'call-1',
    ...overrides,
  } as ToolExecutionError;
};

/** A host result envelope, as a tool returns it: `{ success: false, errorCode, message }`. */
const envelope = (errorCode: string, message = 'Host words for the model.'): string =>
  JSON.stringify({ success: false, errorCode, message });

const trigger = (): HTMLElement => screen.getByRole('button');
const icon = (): Element | undefined => trigger().querySelector('svg') ?? undefined;

describe('ChatToolError failure sentence', () => {
  it.each([
    ['FILE_NOT_FOUND', 'not found', 'There’s nothing at that path. It may have been moved, renamed or deleted.'],
    ['PERMISSION_DENIED', 'permission denied', 'That path isn’t open to this chat.'],
    ['RESULT_TOO_LARGE', 'too large', 'The file is too large to read in one go, so it is read in parts.'],
    [
      'CONTEXT_NOT_FOUND',
      'text not found',
      'The text to replace isn’t in the file as written. The file may have changed since it was last read.',
    ],
    [
      'AMBIGUOUS_MATCH',
      'text found more than once',
      'The text to replace appears more than once, so the edit could have landed in the wrong place. Nothing was changed.',
    ],
    ['FILE_EXISTS', 'already exists', 'A file with that name is already there. Nothing was changed.'],
    [
      'EDIT_CONFLICT',
      'file changed meanwhile',
      'The file changed while it was being edited, so the edit wasn’t applied.',
    ],
    ['SKILL_NOT_FOUND', 'no such skill', 'There’s no skill with that name.'],
    ['TOOL_EXECUTION_TIMEOUT', 'timed out', 'The step took too long and was stopped.'],
    ['OPERATION_TIMEOUT', 'timed out', 'The step took too long and was stopped.'],
    [
      'CLIENT_DISCONNECTED',
      'connection lost',
      'The connection dropped while this step was running, so its result never arrived.',
    ],
    [
      'NO_CLIENT_CONNECTION',
      'not connected',
      'This project wasn’t open anywhere the step could run. Reload the page, then ask again.',
    ],
    [
      'TOOL_INPUT_VALIDATION_FAILED',
      'invalid request',
      'The step was sent a request it couldn’t use. This is usually corrected on the next try.',
    ],
    ['TOOL_OUTPUT_VALIDATION_FAILED', 'unreadable result', 'The step finished, but its result couldn’t be read.'],
    ['STREAM_ERROR', 'reply cut off', 'The reply ended before this step finished.'],
    ['ORPHANED_TOOL_CALL', 'reply cut off', 'The reply ended before this step finished.'],
    ['TOOL_NO_RESULTS', 'nothing came back', 'The step finished but returned nothing.'],
  ])('reads %s as “Couldn’t <action> · %s” and opens to Tau’s sentence', async (code, reason, sentence) => {
    render(<ChatToolError errorText={envelope(code)} action='read lid.scad' />);

    expect(trigger()).toHaveAccessibleName(`Couldn’t read lid.scad · ${reason}`);
    await userEvent.click(trigger());
    expect(screen.getByText(sentence)).toBeInTheDocument();
    expect(screen.queryByText('Host words for the model.')).not.toBeInTheDocument();
  });

  it('reads a structured tool error of a listed code the same way', async () => {
    render(<ChatToolError errorText={JSON.stringify(createError('TOOL_EXECUTION_TIMEOUT'))} action='read lid.scad' />);

    expect(trigger()).toHaveAccessibleName('Couldn’t read lid.scad · timed out');
    await userEvent.click(trigger());
    expect(screen.getByText('The step took too long and was stopped.')).toBeInTheDocument();
    expect(screen.queryByText('Test error message')).not.toBeInTheDocument();
  });

  it.each([['UNKNOWN'], ['AUTHENTICATION_ERROR'], ['IO_ERROR'], ['MCP_TRANSPORT_ERROR']])(
    'reads an unlisted %s failure by its first sentence, never its code, and opens to its message',
    async (errorCode) => {
      render(
        <ChatToolError
          errorText={JSON.stringify({ errorCode, message: 'Failed. The server said no.' })}
          action='capture the view'
        />,
      );
      expect(trigger()).toHaveAccessibleName('Couldn’t capture the view · Failed');
      expect(trigger()).not.toHaveTextContent(errorCode);
      await userEvent.click(trigger());
      expect(screen.getByText('Failed. The server said no.')).toBeInTheDocument();
    },
  );

  it('cuts a long first sentence at 60 characters and keeps the whole message in the body', async () => {
    const message = `Cannot read file "main.scad" (IO_ERROR: HTTP 502) ${'detail '.repeat(40)}`;
    render(
      <ChatToolError
        errorText={JSON.stringify(createError('TOOL_EXECUTION_ERROR', { message }))}
        action='read main.scad'
      />,
    );

    const outcome = trigger().querySelector('[data-slot="tool-headline-outcome"]');
    expect(outcome?.textContent).toHaveLength(' · '.length + 60);
    expect(outcome?.textContent.endsWith('…')).toBe(true);
    await userEvent.click(trigger());
    expect(screen.getByText(/detail detail\s*$/u).tagName).toBe('P');
  });

  it('reads plain text by its own words, and structured or empty text with no reason', () => {
    const { unmount } = render(<ChatToolError errorText='raw error blob' action='read lid.scad' />);
    expect(trigger()).toHaveAccessibleName('Couldn’t read lid.scad · raw error blob');
    unmount();

    for (const errorText of ['{"detail":"not an envelope"}', '[{"type":"text","text":"x"}]', '']) {
      const view = render(<ChatToolError errorText={errorText} action='read lid.scad' />);
      expect(trigger()).toHaveAccessibleName('Couldn’t read lid.scad');
      view.unmount();
    }
  });

  it('says the step failed without saying why when there are no words at all', async () => {
    render(<ChatToolError errorText='' action='read lid.scad' />);

    await userEvent.click(trigger());
    expect(screen.getByText('The step failed without saying why.')).toBeInTheDocument();
  });

  it('sets backticked words of a failure’s message as code', async () => {
    render(
      <ChatToolError
        errorText={JSON.stringify({ errorCode: 'IO_ERROR', message: 'No kernel for `.foo` files.' })}
        action='render part.foo'
      />,
    );
    await userEvent.click(trigger());
    expect(screen.getByText('.foo').tagName).toBe('CODE');
  });

  it('requires the action, so no row can read “Attempted” or a default', () => {
    const errorText = JSON.stringify(createError('TOOL_EXECUTION_ERROR'));
    // @ts-expect-error -- `action` is required: the step's own words name what failed.
    render(<ChatToolError errorText={errorText} />);
    // @ts-expect-error -- the caller's icon is gone: every failure draws `XCircle`.
    expect(<ChatToolError errorText={errorText} action='read lid.scad' icon={XCircle} />).toBeDefined();
    // @ts-expect-error -- the noun is gone: the action names the step.
    expect(<ChatToolError errorText={errorText} action='read lid.scad' noun='file read' />).toBeDefined();

    expect(document.body.textContent).not.toMatch(/Attempted|finish this step/u);
  });
});

describe('ChatToolError tone and header', () => {
  it('draws XCircle in the error tone for every failure, never the caller’s icon or destructive red', () => {
    render(<ChatToolError errorText={envelope('FILE_NOT_FOUND')} action='read lid.scad' />);

    expect(icon()).toHaveClass('lucide-circle-x');
    expect(icon()).toHaveAttribute('data-tone', 'error');
    expect(icon()).toHaveClass('text-feature');
    expect(trigger().className).not.toContain('text-destructive');
    expect(icon()?.getAttribute('class') ?? '').not.toContain('text-destructive');
  });

  it('keeps the header’s name and reason identical open and closed', async () => {
    render(<ChatToolError errorText={envelope('FILE_NOT_FOUND')} action='read lid.scad' />);

    const closed = trigger().textContent;
    expect(trigger()).toHaveAccessibleName('Couldn’t read lid.scad · not found');
    await userEvent.click(trigger());
    expect(trigger()).toHaveAttribute('aria-expanded', 'true');
    expect(trigger()).toHaveAccessibleName('Couldn’t read lid.scad · not found');
    expect(trigger().textContent).toBe(closed);
  });

  it('holds the opened sentence in a ruled card body', async () => {
    render(<ChatToolError errorText={envelope('FILE_NOT_FOUND')} action='read lid.scad' />);

    await userEvent.click(trigger());
    expect(screen.getByText(/^There’s nothing at that path/u).closest('[data-slot="tool-card-body"]')).toHaveAttribute(
      'data-variant',
      'ruled',
    );
  });

  it('reads a stop as “Stopped · <action>” with CircleStop and no tone', async () => {
    render(<ChatToolError errorText={JSON.stringify(createError('USER_INTERRUPTED'))} action='read lid.scad' />);

    expect(trigger()).toHaveAccessibleName('Stopped · read lid.scad');
    expect(icon()).toHaveClass('lucide-circle-stop');
    expect(icon()).not.toHaveAttribute('data-tone');
    await userEvent.click(trigger());
    expect(screen.getByText('You stopped the reply before this step finished.')).toBeInTheDocument();
  });

  it('reads a call interrupted with its host as a stop, as the activity count does, and says why', async () => {
    render(
      <ChatToolError
        errorText={JSON.stringify({
          status: 'interrupted',
          errorCode: 'CLIENT_DISCONNECTED',
          message: 'The prior host stopped before this tool returned.',
        })}
        action='read lid.scad'
      />,
    );

    expect(trigger()).toHaveAccessibleName('Stopped · read lid.scad');
    expect(icon()).not.toHaveAttribute('data-tone');
    await userEvent.click(trigger());
    expect(
      screen.getByText('The connection dropped while this step was running, so its result never arrived.'),
    ).toBeInTheDocument();
  });
});

describe('ChatToolError caller words', () => {
  it('takes the caller’s reason for a code, and an empty one leaves the line without a reason', () => {
    const { unmount } = render(
      <ChatToolError
        errorText={envelope('FILE_NOT_FOUND')}
        action='search for “wall” in enclosure/old'
        // eslint-disable-next-line @typescript-eslint/naming-convention -- error code
        reasons={{ FILE_NOT_FOUND: 'folder not found' }}
      />,
    );
    expect(trigger()).toHaveAccessibleName('Couldn’t search for “wall” in enclosure/old · folder not found');
    unmount();

    render(
      <ChatToolError
        errorText={envelope('RENDER_FAILED', 'TypeError')}
        action='show this step'
        // eslint-disable-next-line @typescript-eslint/naming-convention -- error code
        reasons={{ RENDER_FAILED: '' }}
      />,
    );
    expect(trigger()).toHaveAccessibleName('Couldn’t show this step');
  });

  it('opens to the caller’s explanation in place of the shared sentence', async () => {
    render(
      <ChatToolError
        errorText={envelope('FILE_NOT_FOUND')}
        action='arrange the workbench'
        explanation='A file in the arrangement doesn’t exist.'
      />,
    );

    await userEvent.click(trigger());
    expect(screen.getByText('A file in the arrangement doesn’t exist.')).toBeInTheDocument();
    expect(screen.queryByText(/There’s nothing at that path/u)).not.toBeInTheDocument();
  });
});

describe('ChatToolError debug details', () => {
  const contextNotFound = envelope(
    'CONTEXT_NOT_FOUND',
    'oldString was not found in main.scad. Read the file again and copy a larger exact context.',
  );

  it('keeps the host’s words for the model out of the card while the debug setting is off', async () => {
    render(<ChatToolError errorText={contextNotFound} action='edit main.scad' />);

    await userEvent.click(trigger());
    expect(document.body.textContent).not.toContain('oldString');
    expect(document.body.textContent).not.toContain('Read the file again');
    expect(screen.queryByText('Details')).not.toBeInTheDocument();
  });

  it('holds the code and the host’s raw message in “Details” with the debug setting on', async () => {
    flags.tauDebug = true;
    render(<ChatToolError errorText={contextNotFound} action='edit main.scad' />);

    await userEvent.click(trigger());
    const details = screen.getByText('Details').closest('details');
    expect(details).toHaveTextContent('CONTEXT_NOT_FOUND');
    expect(details).toHaveTextContent('oldString');
    expect(details).toHaveTextContent('Read the file again');
  });

  it('holds validation errors and raw output under their own labels', async () => {
    flags.tauDebug = true;
    const error = createError('TOOL_OUTPUT_VALIDATION_FAILED', {
      validationErrors: [{ path: 'input.name', message: 'Required' }],
      rawOutput: { value: 42 },
    });
    render(<ChatToolError errorText={JSON.stringify(error)} action='read lid.scad' />);

    await userEvent.click(trigger());
    expect(screen.getByText('The step finished, but its result couldn’t be read.')).toBeInTheDocument();
    const details = screen.getByText('Details').closest('details');
    expect(details).toHaveTextContent('Validation errors');
    expect(details).toHaveTextContent('input.name: Required');
    expect(details).toHaveTextContent('Raw output');
    expect(details).toHaveTextContent('"value": 42');
  });
});

describe('ChatToolError actions', () => {
  it('puts the row’s own control beside the trigger, never inside it, and pressing it leaves the row closed', async () => {
    const retry = vi.fn();
    render(
      <ChatToolError
        errorText={envelope('FILE_NOT_FOUND')}
        action='read lid.scad'
        actions={
          <ChatToolRowAction onClick={retry}>
            <RotateCcw />
            Retry
          </ChatToolRowAction>
        }
      />,
    );
    const row = screen.getByRole('button', { name: 'Couldn’t read lid.scad · not found' });
    const control = screen.getByRole('button', { name: 'Retry' });

    expect(control.closest('[data-slot="tool-card-actions"]')).not.toBeNull();
    expect(control).toHaveAttribute('data-row-action');
    expect(row.contains(control)).toBe(false);
    expect(control.closest('[data-slot="chat-row"]')).toBe(row.closest('[data-slot="chat-row"]'));

    await userEvent.click(control);

    expect(retry).toHaveBeenCalledOnce();
    expect(row).toHaveAttribute('aria-expanded', 'false');
  });
});
