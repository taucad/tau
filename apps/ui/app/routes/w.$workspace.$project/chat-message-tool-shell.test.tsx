// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { ShellOutput, ToolInvocation } from '@taucad/chat';
import type { toolName } from '@taucad/chat/constants';
import { ChatMessageToolShell, formatShellDuration } from '#routes/w.$workspace.$project/chat-message-tool-shell.js';
import { admittedForTest } from '#routes/w.$workspace.$project/admitted-part.test-utils.js';

vi.mock('#components/chat/chat-tool-error.js', () => ({
  ChatToolError: ({ action, errorText }: { readonly action: string; readonly errorText: string }) => (
    <div data-testid='tool-error' data-action={action}>
      {errorText}
    </div>
  ),
}));
vi.mock('@taucad/files-ui/components/files/file-link', () => ({
  FileLink: ({ children }: { readonly children: React.ReactNode }) => <span>{children}</span>,
}));

type ShellInvocation = ToolInvocation<typeof toolName.shell>;

const stream = { text: '', bytes: 0, truncated: false, undecodable: false };

const ran = (output: ShellOutput): ShellInvocation => ({
  toolCallId: 'shell-1',
  state: 'output-available',
  input: { command: 'pnpm test', cwd: '' },
  output,
});

afterEach(cleanup);

describe('ChatMessageToolShell', () => {
  it('should rest closed and say Ran for a command that exited 0', () => {
    render(
      <ChatMessageToolShell
        part={admittedForTest(
          admittedForTest(ran({ status: 'completed', exitCode: 0, stdout: stream, stderr: stream, durationMs: 1 })),
        )}
      />,
    );

    expect(screen.getByRole('button', { name: 'Ran pnpm test' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('should say how a command that did not succeed ended, in the verb of its closed row', () => {
    const endings: ReadonlyArray<readonly [ShellOutput, string]> = [
      [
        { status: 'completed', exitCode: 2, stdout: stream, stderr: stream, durationMs: 1 },
        'Failed (exit 2) pnpm test',
      ],
      [
        // oxlint-disable-next-line tau-lint/no-time-unit-suffix -- the shell tool's wire field.
        { status: 'timed-out', timeoutMs: 30_000, stdout: stream, stderr: stream, durationMs: 30_004 },
        'Timed out pnpm test',
      ],
      [{ status: 'cancelled', stdout: stream, stderr: stream, durationMs: 1 }, 'Stopped pnpm test'],
      [
        { status: 'signalled', signal: 'SIGKILL', stdout: stream, stderr: stream, durationMs: 1 },
        'Ended by SIGKILL pnpm test',
      ],
    ];
    for (const [output, name] of endings) {
      const view = render(<ChatMessageToolShell part={admittedForTest(ran(output))} />);
      expect(screen.getByRole('button', { name })).toHaveAttribute('aria-expanded', 'false');
      view.unmount();
    }
  });

  it('should read a stop the person made as Stopped with the command, not a generic step', () => {
    render(
      <ChatMessageToolShell
        part={admittedForTest({
          toolCallId: 'shell-1',
          state: 'output-error',
          input: { command: 'pnpm test', cwd: '' },
          errorText: JSON.stringify({ errorCode: 'USER_INTERRUPTED', message: 'The person stopped the turn.' }),
        } as ShellInvocation)}
      />,
    );

    expect(screen.getByRole('button', { name: 'Stopped pnpm test' })).toBeVisible();
  });

  it('should read an error that is not a shell result as a failure to run the command, never as Interrupted', () => {
    render(
      <ChatMessageToolShell
        part={admittedForTest({
          toolCallId: 'shell-1',
          state: 'output-error',
          input: { command: 'npm test', cwd: '' },
          errorText: 'The host dropped the call before it ran.',
        } as ShellInvocation)}
      />,
    );

    expect(screen.getByTestId('tool-error')).toHaveAttribute('data-action', 'run npm test');
    expect(document.body.textContent).not.toMatch(/Interrupted/u);
  });

  it('should name the command generically when the gate cleared its input', () => {
    render(
      <ChatMessageToolShell
        part={admittedForTest({
          toolCallId: 'shell-1',
          state: 'output-error',
          input: undefined,
          errorText: 'Rejected by the gate.',
        } as unknown as ShellInvocation)}
      />,
    );

    expect(screen.getByTestId('tool-error')).toHaveAttribute('data-action', 'run the command');
  });

  it('should let a running command open, closed by default, to its whole text', async () => {
    const user = userEvent.setup();
    const command = 'pnpm test \\\n  --filter ui';
    render(
      <ChatMessageToolShell
        part={admittedForTest({
          toolCallId: 'shell-1',
          state: 'input-available',
          input: { command, cwd: '' },
        } as ShellInvocation)}
      />,
    );

    const header = screen.getByRole('button', { name: /^Running pnpm test/u });
    expect(header).toHaveAttribute('aria-expanded', 'false');
    await user.click(header);
    expect(screen.getByText(/--filter ui/u).tagName).toBe('PRE');
    expect(screen.getByText(/--filter ui/u).textContent).toBe(command);
  });

  it('should not offer to open a running command that has no text yet', () => {
    render(
      <ChatMessageToolShell
        part={admittedForTest({ toolCallId: 'shell-1', state: 'input-streaming', input: {} } as ShellInvocation)}
      />,
    );

    expect(screen.queryByRole('button')).toBeNull();
  });

  it('should say how long it ran once, in human units, and keep the whole command in the body', async () => {
    const user = userEvent.setup();
    render(
      <ChatMessageToolShell
        part={admittedForTest(
          ran({ status: 'completed', exitCode: 0, stdout: stream, stderr: stream, durationMs: 184_233 }),
        )}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Ran pnpm test' }));
    expect(screen.getByText('In the project folder · 3 min 4 s')).toBeVisible();
    // The header line truncates to its width, so the body always carries the command whole.
    expect(screen.getAllByText('pnpm test').map((element) => element.tagName)).toContain('PRE');
  });

  it('should say a time-out once, as the limit it hit', async () => {
    const user = userEvent.setup();
    render(
      <ChatMessageToolShell
        part={admittedForTest(
          // oxlint-disable-next-line tau-lint/no-time-unit-suffix -- the shell tool's wire field.
          ran({ status: 'timed-out', timeoutMs: 30_000, stdout: stream, stderr: stream, durationMs: 30_004 }),
        )}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Timed out pnpm test' }));
    expect(screen.getByText('In the project folder · after 30 s')).toBeVisible();
    expect(document.body.textContent).not.toMatch(/30004|ms/u);
  });

  it('should show a cut-off output from its end', async () => {
    const user = userEvent.setup();
    const scrolls: number[] = [];
    const descriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight');
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => 900 });
    try {
      render(
        <ChatMessageToolShell
          part={admittedForTest(
            ran({
              status: 'completed',
              exitCode: 0,
              stdout: { ...stream, text: 'line\n'.repeat(80), truncated: true },
              stderr: stream,
              durationMs: 1,
            }),
          )}
        />,
      );
      await user.click(screen.getByRole('button', { name: 'Ran pnpm test' }));
      scrolls.push(screen.getByText(/line/u).scrollTop);
    } finally {
      if (descriptor !== undefined) {
        Object.defineProperty(HTMLElement.prototype, 'scrollHeight', descriptor);
      }
    }

    expect(scrolls).toEqual([900]);
  });

  it.each([
    [1, '1 ms'],
    [2841, '2.8 s'],
    [30_004, '30 s'],
    [184_233, '3 min 4 s'],
    [120_000, '2 min'],
    [3_900_000, '1 h 5 min'],
  ])('should read %i ms as %s', (milliseconds, words) => {
    expect(formatShellDuration(milliseconds)).toBe(words);
  });

  it('should keep the refusal title for a command that never started', () => {
    render(
      <ChatMessageToolShell
        part={admittedForTest(admittedForTest(ran({ status: 'not-started', code: 'access-denied', message: 'No.' })))}
      />,
    );

    expect(screen.getByRole('button', { name: 'Access denied pnpm test' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('should not repeat the refusal in the opened facts', async () => {
    const user = userEvent.setup();
    render(
      <ChatMessageToolShell
        part={admittedForTest(ran({ status: 'not-started', code: 'access-denied', message: 'No.' }))}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Access denied pnpm test' }));
    expect(screen.getByText('In the project folder')).toBeVisible();
    expect(screen.getAllByText(/Access denied/u)).toHaveLength(1);
  });
});
