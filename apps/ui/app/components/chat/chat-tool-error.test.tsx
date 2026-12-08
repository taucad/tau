import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { TriangleAlert } from 'lucide-react';
import type { ToolExecutionError } from '@taucad/chat';
import { ChatToolError } from '#components/chat/chat-tool-error.js';

vi.mock('#hooks/use-cookie.js', () => ({
  useCookie: (_name: string, defaultValue: boolean) => [defaultValue, vi.fn(), vi.fn()],
}));

const defaultNoun = 'file read';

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

const renderParsed = (error: ToolExecutionError, noun = defaultNoun): ReturnType<typeof render> =>
  render(<ChatToolError errorText={JSON.stringify(error)} icon={TriangleAlert} noun={noun} />);

describe('ChatToolError parsed errors', () => {
  it('should not apply destructive tone on the leading icon for TOOL_EXECUTION_ERROR', () => {
    renderParsed(createError('TOOL_EXECUTION_ERROR'));

    const trigger = screen.getByRole('button');
    expect(trigger.className).not.toContain('text-destructive');

    const icon = trigger.querySelector('svg');
    expect(icon?.getAttribute('class') ?? '').not.toContain('text-destructive');
  });

  it('should render Attempted with caller noun for TOOL_EXECUTION_ERROR', () => {
    renderParsed(createError('TOOL_EXECUTION_ERROR'), 'web visit');

    expect(screen.getByText('Attempted')).toBeInTheDocument();
    expect(screen.getByText('web visit')).toBeInTheDocument();
    expect(screen.queryByText('web_browser')).not.toBeInTheDocument();
  });

  it('should render with muted card status and no destructive icon for TOOL_NO_RESULTS', () => {
    renderParsed(createError('TOOL_NO_RESULTS'));

    const trigger = screen.getByRole('button');
    expect(trigger.className).not.toContain('text-destructive');

    const icon = trigger.querySelector('svg');
    expect(icon?.getAttribute('class') ?? '').not.toContain('text-destructive');
    expect(screen.getByText('No results from')).toBeInTheDocument();
  });

  it('should render Stopped for USER_INTERRUPTED without destructive icon', () => {
    renderParsed(createError('USER_INTERRUPTED'));

    expect(screen.getByText('Stopped')).toBeInTheDocument();
    const icon = screen.getByRole('button').querySelector('svg');
    expect(icon?.getAttribute('class') ?? '').not.toContain('text-destructive');
  });

  it('should render Stream interrupted during for STREAM_ERROR', () => {
    renderParsed(createError('STREAM_ERROR'));

    expect(screen.getByText('Stream interrupted during')).toBeInTheDocument();
    const icon = screen.getByRole('button').querySelector('svg');
    expect(icon?.getAttribute('class') ?? '').not.toContain('text-destructive');
  });

  it('should render Connection lost during for CLIENT_DISCONNECTED', () => {
    renderParsed(createError('CLIENT_DISCONNECTED'));

    expect(screen.getByText('Connection lost during')).toBeInTheDocument();
  });

  it('should render every error inside a collapsible (trigger present, body initially closed)', () => {
    renderParsed(createError('TOOL_NO_RESULTS'));

    expect(screen.getByRole('button')).toBeInTheDocument();
    expect(screen.queryByText('Test error message')).not.toBeInTheDocument();
  });

  it('should render verb and noun in the header with proper inline spacing via ChatToolLabel', () => {
    renderParsed(createError('TOOL_EXECUTION_ERROR'), 'web visit');

    const verb = screen.getByText('Attempted');
    const labelWrapper = verb.parentElement;
    expect(labelWrapper).not.toBeNull();
    expect(labelWrapper?.tagName).toBe('SPAN');

    const description = screen.getByText('web visit');
    expect(description).toHaveClass('text-muted-foreground');
    expect(description.className).not.toContain('font-mono');

    expect(labelWrapper?.textContent).toBe('Attempted web visit · Test error message');
  });

  it('names why a generic failure failed on the closed line, and holds the whole message in the body', async () => {
    const message = `Cannot read file "main.scad" (IO_ERROR: HTTP 502)\n${'detail '.repeat(40)}`;
    renderParsed(createError('TOOL_EXECUTION_ERROR', { message }));

    const trigger = screen.getByRole('button');
    expect(trigger).toMatchTextContent(
      /^Attempted file read · Cannot read file "main\.scad" \(IO_ERROR: HTTP 502\) detail/u,
    );
    expect(trigger.textContent).toHaveLength('Attempted file read · '.length + 121);
    expect(trigger.textContent.endsWith('…')).toBe(true);
    expect(screen.queryByText(/detail detail$/u)).not.toBeInTheDocument();

    await userEvent.click(trigger);

    expect(screen.getByText(/detail detail$/u).tagName).toBe('P');
  });

  it('drops the reason from the header once the card is open, where the body holds it', () => {
    renderParsed(createError('TOOL_EXECUTION_ERROR'));

    expect(screen.getByText('· Test error message')).toHaveClass('group-data-[state=open]/chat-tool-trigger:hidden');
  });

  it.each(['TOOL_EXECUTION_TIMEOUT', 'USER_INTERRUPTED', 'CLIENT_DISCONNECTED'] as const)(
    'leaves the closed line of a %s failure to its verb',
    (errorCode) => {
      renderParsed(createError(errorCode));

      expect(screen.getByRole('button').textContent).not.toContain('·');
      expect(screen.getByRole('button').textContent).not.toContain('Test error message');
    },
  );

  it('should render the validation errors block inside the body when expanded', async () => {
    const error = createError('TOOL_INPUT_VALIDATION_FAILED', {
      validationErrors: [{ path: 'input.name', message: 'Required' }],
    });
    renderParsed(error);

    expect(screen.queryByText('Validation errors:')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button'));

    expect(screen.getByText('Validation errors:')).toBeInTheDocument();
    expect(screen.getByText('input.name')).toBeInTheDocument();
    expect(screen.getByText(/Required/)).toBeInTheDocument();
  });
});

describe('ChatToolError unparseable fallback', () => {
  it('should display the persisted amplifier refusal without losing the chat', async () => {
    const errorText = JSON.stringify({
      errorCode: 'TOOL_INPUT_VALIDATION_FAILED',
      message: '✖ Unrecognized key: "toolCallId"',
    });
    render(<ChatToolError errorText={errorText} icon={TriangleAlert} noun='model export' />);
    expect(screen.getByText('Attempted')).toBeInTheDocument();
    expect(screen.queryByText(/tool input validation failed/u)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button'));
    expect(screen.getByText('✖ Unrecognized key: "toolCallId"')).toBeInTheDocument();
    expect(screen.queryByText(errorText)).not.toBeInTheDocument();
  });

  it.each([['UNKNOWN'], ['AUTHENTICATION_ERROR'], ['IO_ERROR'], ['MCP_TRANSPORT_ERROR']])(
    'shows the preserved %s failure by its message, never its code, on the tool row',
    (errorCode) => {
      render(
        <ChatToolError
          errorText={JSON.stringify({ errorCode, message: 'Failed.' })}
          icon={TriangleAlert}
          noun='screenshot'
        />,
      );
      expect(screen.getByRole('button')).toHaveTextContent('Attempted screenshot · Failed.');
      expect(screen.getByRole('button')).not.toHaveTextContent(errorCode.replaceAll('_', ' ').toLowerCase());
    },
  );

  it('names a failed action with its object and a known host code in words', async () => {
    render(
      <ChatToolError
        errorText={JSON.stringify({ success: false, errorCode: 'FILE_NOT_FOUND', message: 'File not found: lid.scad' })}
        icon={TriangleAlert}
        noun='file read'
        action='read lid.scad'
      />,
    );
    expect(screen.getByRole('button')).toMatchTextContent(/^Couldn’t read lid\.scad · not found$/u);
    await userEvent.click(screen.getByRole('button'));
    expect(screen.getByText('File not found: lid.scad')).toBeInTheDocument();
    expect(screen.queryByText(/errorCode/u)).not.toBeInTheDocument();
  });

  it('keeps a transport failure’s own verb when an action is named', () => {
    render(
      <ChatToolError
        errorText={JSON.stringify(createError('TOOL_EXECUTION_TIMEOUT'))}
        icon={TriangleAlert}
        noun='file read'
        action='read lid.scad'
      />,
    );
    expect(screen.getByText('Timed out')).toBeInTheDocument();
  });

  it('keeps a recovered connection loss’s own verb when an action is named', () => {
    render(
      <ChatToolError
        errorText={JSON.stringify({
          status: 'interrupted',
          errorCode: 'CLIENT_DISCONNECTED',
          message: 'The prior host stopped before this tool returned.',
        })}
        icon={TriangleAlert}
        noun='file read'
        action='read lid.scad'
      />,
    );
    expect(screen.getByRole('button')).toMatchTextContent(
      /^Connection lost during read lid\.scad · The prior host stopped before this tool returned\.$/u,
    );
  });

  it('names a tool-reported failure as the action that failed', () => {
    render(
      <ChatToolError
        errorText={JSON.stringify(createError('TOOL_EXECUTION_ERROR', { message: 'No kernel for `.foo` files.' }))}
        icon={TriangleAlert}
        noun='kernel render'
        action='render part.foo'
      />,
    );
    expect(screen.getByRole('button')).toHaveTextContent('Couldn’t render part.foo');
  });

  it('sets backticked words in a failure’s message as code', async () => {
    render(
      <ChatToolError
        errorText={JSON.stringify({ errorCode: 'IO_ERROR', message: 'No kernel for `.foo` files.' })}
        icon={TriangleAlert}
        noun='kernel render'
      />,
    );
    await userEvent.click(screen.getByRole('button'));
    expect(screen.getByText('.foo').tagName).toBe('CODE');
  });

  it('should render Attempted with caller noun in the header', () => {
    render(<ChatToolError errorText='not json at all' icon={TriangleAlert} noun='file read' />);

    expect(screen.getByText('Attempted')).toBeInTheDocument();
    expect(screen.getByText('file read')).toBeInTheDocument();
  });

  it('should not apply destructive tone on the icon', () => {
    render(<ChatToolError errorText='not json at all' icon={TriangleAlert} noun='file read' />);

    const trigger = screen.getByRole('button');
    expect(trigger.className).not.toContain('text-destructive');

    const icon = trigger.querySelector('svg');
    expect(icon?.getAttribute('class') ?? '').not.toContain('text-destructive');
  });

  it('should render the fallback inside a collapsible whose closed line carries the plain text', () => {
    render(<ChatToolError errorText='raw error blob' icon={TriangleAlert} noun='file read' />);

    expect(screen.getByRole('button')).toMatchTextContent(/^Attempted file read · raw error blob$/u);
    expect(screen.queryByText('raw error blob')).not.toBeInTheDocument();
  });

  it.each(['{"detail":"not an envelope"}', '[{"type":"text","text":"x"}]', ''])(
    'keeps structured or empty text %j off the closed line',
    (errorText) => {
      render(<ChatToolError errorText={errorText} icon={TriangleAlert} noun='file read' />);

      expect(screen.getByRole('button')).toMatchTextContent(/^Attempted file read$/u);
    },
  );

  it('should reveal the raw errorText in the body after expanding the fallback', async () => {
    render(<ChatToolError errorText='raw error blob' icon={TriangleAlert} noun='file read' />);

    await userEvent.click(screen.getByRole('button'));

    expect(screen.getByText('raw error blob')).toBeInTheDocument();
  });
});
