/**
 * The Terminal pane while Tau's Windows sandbox waits for its setup (Windows sandbox target state, W3; UX03, renderer
 * half). The pane shows the charter's administrator message in place. Set up runs main's action once per click, never
 * the Terminal's open, and a cancelled or failed setup leaves the same message with nothing raised again.
 */
import { KeyboardProvider } from '@taucad/ui/components/keyboard';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { windowsSandboxAdministratorMessage } from '@taucad/types/desktop-sandbox';
import type { DesktopSandboxBridge, WindowsSandboxSetUpOutcome } from '@taucad/types/desktop-sandbox';
import type { DesktopTerminalBridge, DesktopTerminalSession, TerminalHostFrame } from '@taucad/types/desktop-terminal';
import { TerminalPane } from '#components/terminal/terminal-pane.js';
import type { TerminalRendererLoader } from '#components/terminal/terminal-view-options.js';
import type { TerminalRendererView } from '#components/terminal/terminal-renderer.js';

const recovery = "The shell and the Terminal are off on this PC until Tau's sandbox is set up.";
const notProvisioned: TerminalHostFrame = {
  type: 'refused',
  code: 'provisioning-required',
  message: windowsSandboxAdministratorMessage,
  recovery,
};

const session: DesktopTerminalSession = {
  input: vi.fn(),
  resize: vi.fn(),
  ack: vi.fn(),
  requestAccess: vi.fn(),
  decideAccess: vi.fn(),
  close: vi.fn(),
};

const view: TerminalRendererView = {
  renderer: () => 'webgl',
  write: vi.fn(),
  onData: () => () => undefined,
  fit: () => ({ columns: 80, rows: 24 }),
  focus: vi.fn(),
  setScreenReaderMode: vi.fn(),
  setTheme: vi.fn(),
  search: vi.fn(() => true),
  clearFind: vi.fn(),
  dispose: vi.fn(),
};
const loadRenderer: TerminalRendererLoader = async () => view;

/** A pane whose every start the host refuses while the sandbox is not set up, and a stand-in for main's action. */
const renderPane = (setUp: () => Promise<WindowsSandboxSetUpOutcome>) => {
  let listener: ((frame: TerminalHostFrame) => void) | undefined;
  const open = vi.fn((_request: unknown, next: (frame: TerminalHostFrame) => void) => {
    listener = next;
    return session;
  });
  const sandbox: DesktopSandboxBridge = { setUp: vi.fn(setUp) };
  const pane = (projectRoot: string) => (
    <TerminalPane
      availability={{ status: 'available', projectRoot, bridge: { open } as unknown as DesktopTerminalBridge }}
      loadRenderer={loadRenderer}
      sandbox={sandbox}
    />
  );
  const { rerender } = render(pane('/home/me/Tau/project-1'), { wrapper: KeyboardProvider });
  const moveTo = (projectRoot: string): void => {
    rerender(pane(projectRoot));
  };
  const emit = (frame: TerminalHostFrame): void => {
    act(() => {
      listener?.(frame);
    });
  };
  return { open, sandbox, emit, moveTo };
};

const message = `${windowsSandboxAdministratorMessage} ${recovery}`;

describe('TerminalPane, Windows sandbox not set up (UX03)', () => {
  it('shows the administrator message in place, and starting the Terminal asks for no setup', async () => {
    const { open, sandbox, emit } = renderPane(async () => ({ status: 'set-up' }));
    await act(async () => undefined);
    emit(notProvisioned);

    expect(screen.getByText(message)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: "Set up Tau's sandbox" })).toHaveTextContent('Set up');
    expect(open.mock.calls.map(([request]) => request)).toStrictEqual([
      { projectRoot: '/home/me/Tau/project-1', size: { columns: 80, rows: 24 } },
    ]);
    expect(sandbox.setUp).not.toHaveBeenCalled();
  });

  it('runs the action once per click, and after a cancel shows the same message and raises nothing more', async () => {
    const answer = Promise.withResolvers<WindowsSandboxSetUpOutcome>();
    const { open, sandbox, emit } = renderPane(async () => answer.promise);
    await act(async () => undefined);
    emit(notProvisioned);

    const button = screen.getByRole('button', { name: "Set up Tau's sandbox" });
    await userEvent.click(button);
    expect(button).toBeDisabled();
    expect(button).toHaveTextContent('Setting up…');
    await userEvent.click(button);
    await act(async () => {
      answer.resolve({ status: 'not-set-up', reason: 'cancelled', message: 'The operation was canceled by the user.' });
      await answer.promise;
    });

    expect(sandbox.setUp).toHaveBeenCalledOnce();
    expect(screen.getByText(message)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: "Set up Tau's sandbox" })).toBeEnabled();
    /* No retry, no second prompt and no new start until the next click. */
    await act(async () => undefined);
    expect(sandbox.setUp).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledOnce();
  });

  it('starts the Terminal, with a plain open, once the action reports the sandbox set up', async () => {
    const { open, sandbox, emit } = renderPane(async () => ({ status: 'set-up' }));
    await act(async () => undefined);
    emit(notProvisioned);

    await userEvent.click(screen.getByRole('button', { name: "Set up Tau's sandbox" }));
    await act(async () => undefined);

    expect(sandbox.setUp).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledTimes(2);
    expect(open.mock.calls[1]?.[0]).toStrictEqual({
      projectRoot: '/home/me/Tau/project-1',
      size: { columns: 80, rows: 24 },
    });
  });

  it('starts nothing for the old project when the pane moves to another one while setup runs', async () => {
    const answer = Promise.withResolvers<WindowsSandboxSetUpOutcome>();
    const { open, emit, moveTo } = renderPane(async () => answer.promise);
    await act(async () => undefined);
    emit(notProvisioned);

    await userEvent.click(screen.getByRole('button', { name: "Set up Tau's sandbox" }));
    moveTo('/home/me/Tau/project-2');
    await act(async () => undefined);
    await act(async () => {
      answer.resolve({ status: 'set-up' });
      await answer.promise;
    });

    expect(open.mock.calls.map(([request]) => (request as { projectRoot: string }).projectRoot)).toStrictEqual([
      '/home/me/Tau/project-1',
      '/home/me/Tau/project-2',
    ]);
  });
});
