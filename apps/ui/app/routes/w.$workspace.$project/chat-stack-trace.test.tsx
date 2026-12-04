// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { KernelIssue } from '@taucad/runtime';
import { chatTurnRequestSchema } from '@taucad/chat/schemas';
import type { CadAgentConfigInput, MyUIMessage } from '@taucad/chat';
import type { DesktopKernelPreparation, DesktopNativeKernelBridge } from '@taucad/types/desktop-native-kernels';

const {
  mockCreateChat,
  mockSubmit,
  mockSetFocusedChatId,
  mockEditorSend,
  mockReadFile,
  mockSetChatOpen,
  mockCadSend,
  mockNativeKernels,
} = vi.hoisted(() => ({
  mockCreateChat: vi.fn(),
  mockSubmit: vi.fn(),
  mockSetFocusedChatId: vi.fn(),
  mockEditorSend: vi.fn(),
  mockReadFile: vi.fn(),
  mockSetChatOpen: vi.fn(),
  mockCadSend: vi.fn(),
  mockNativeKernels: { current: undefined as DesktopNativeKernelBridge | undefined },
}));

const editorSnapshot = { context: { focusedChatId: 'chat-test' as string | undefined } };
/* Whether the session gate's provider has the focused chat's session in scope (STO-25 E2b). */
const session = { inScope: true };
/* Whether Shift is held: Fix in chat opens a new chat while it is. Reset per test so a shuffled order holds. */
const modifiers = { shift: true };
const editorRef = {
  send: mockEditorSend,
  getSnapshot: () => editorSnapshot,
  subscribe: () => ({ unsubscribe: () => undefined }),
};

let mockKernelIssues = new Map<string, KernelIssue[]>();
let mockLatestGeometryOutcome: 'success' | 'failure' | undefined;
let mockCadTags = new Set<string>();
let mockProjectRef = {};
let mockCadParentRef = mockProjectRef;
let mockCadId = 'cad-project_test-main.scad';
let mockHasCadActor = true;
let mockAgent: CadAgentConfigInput = {
  profile: 'cad',
  execution: { kind: 'tau', model: 'cookie-model' },
  kernel: 'openscad',
  mode: 'agent',
  toolChoice: 'auto',
  testingEnabled: true,
};

vi.mock('#hooks/use-project.js', () => ({
  useProject: () => ({
    getMainFilename: async () => 'main.scad',
    editorRef,
    projectId: 'project_test',
    projectRef: mockProjectRef,
    setFocusedChatId: mockSetFocusedChatId,
  }),
}));

vi.mock('#hooks/use-cad.js', () => ({
  useCad: () => (mockHasCadActor ? { id: mockCadId, send: mockCadSend } : undefined),
  useCadSelector: <S,>(selector: (state: unknown) => S, defaultValue: S): S =>
    mockHasCadActor
      ? selector({
          context: {
            parentRef: mockCadParentRef,
            entryPath: 'main.scad',
            kernelIssues: mockKernelIssues,
            latestRenderingOutcome: mockLatestGeometryOutcome,
          },
          hasTag: (tag: string) => mockCadTags.has(tag),
        })
      : defaultValue,
}));

vi.mock('@taucad/files-ui/filesystem/desktop-bridge', () => ({
  desktopNativeKernels: () => mockNativeKernels.current,
  desktopSandbox: () => undefined,
}));

vi.mock('#hooks/use-chats.js', () => ({
  useChats: () => ({ createChat: mockCreateChat }),
}));

vi.mock('#hooks/active-chat-provider.js', () => ({ useChatSessionInScope: () => session.inScope }));

vi.mock('#chat-clients/use-cad-chat-client.js', () => ({
  useCadChatClient: () => ({
    submit: mockSubmit,
    agent: mockAgent,
  }),
}));

// Production code now reads the entire per-request config via the
// chat-client — guard the legacy per-field hooks with throwing mocks so any
// regression that re-introduces them is caught immediately.
vi.mock('#hooks/use-chat.js', () => ({
  useChatActions: () => {
    throw new Error('chat-stack-trace should no longer call useChatActions — switch to useCadChatClient');
  },
}));

vi.mock('#hooks/use-models.js', () => ({
  useModels: () => {
    throw new Error('chat-stack-trace should no longer call useModels — switch to useCadChatClient');
  },
}));

vi.mock('#hooks/use-kernel.js', () => ({
  useKernel: () => {
    throw new Error('chat-stack-trace should no longer call useKernel — switch to useCadChatClient');
  },
}));

vi.mock('#hooks/use-chat-snapshot.js', () => ({
  useChatSnapshot: () => {
    throw new Error('chat-stack-trace should no longer call useChatSnapshot — switch to useCadChatClient');
  },
}));

vi.mock('@taucad/ui/components/keyboard', () => ({
  useModifiers: () => ({ shift: modifiers.shift }),
}));

vi.mock('#hooks/use-file-manager.js', () => ({
  useFileManager: () => ({ readFile: mockReadFile }),
}));

vi.mock('#routes/w.$workspace.$project/project-workspace-context.js', () => ({
  useProjectWorkspace: () => ({ setChatOpen: mockSetChatOpen }),
}));

vi.mock('@taucad/files-ui/components/files/file-link', () => ({
  FileLink: ({ children }: { readonly children: React.ReactNode }) => <span>{children}</span>,
}));

vi.mock('@taucad/editor-ui/components/markdown/markdown-viewer', () => ({
  MarkdownViewer: ({ children }: { readonly children: React.ReactNode }) => <span>{children}</span>,
}));

vi.mock('@taucad/ui/components/key-shortcut', () => ({
  KeyShortcut: ({ children }: { readonly children: React.ReactNode }) => <span>{children}</span>,
}));

vi.mock('@taucad/ui/components/tooltip', () => ({
  Tooltip: ({ children }: { readonly children: React.ReactNode }): React.ReactNode => children,
  TooltipTrigger: ({ children }: { readonly children: React.ReactNode }): React.ReactNode => children,
  TooltipContent: ({ children }: { readonly children: React.ReactNode }): React.ReactNode => children,
}));

vi.mock('@taucad/ui/components/collapsible', () => ({
  Collapsible: ({ children }: { readonly children: React.ReactNode }) => <div>{children}</div>,
  CollapsibleTrigger: ({ children }: { readonly children: React.ReactNode }) => <div>{children}</div>,
  CollapsibleContent: ({ children }: { readonly children: React.ReactNode }) => <div>{children}</div>,
}));

vi.mock('@taucad/ui/components/button', () => ({
  Button: ({
    children,
    ref,
    ...props
  }: React.ButtonHTMLAttributes<HTMLButtonElement> & { readonly ref?: React.Ref<HTMLButtonElement> }) => (
    <button
      ref={ref}
      type='button'
      onClick={props.onClick}
      onKeyDown={props.onKeyDown}
      aria-label={props['aria-label']}
      aria-expanded={props['aria-expanded']}
    >
      {children}
    </button>
  ),
}));

vi.mock('@taucad/ui-core/utils/filesystem.utils', () => ({
  decodeTextFile: (_bytes: Uint8Array<ArrayBuffer>) => 'cube(10);',
}));

const { ViewerIssues } = await import('#routes/w.$workspace.$project/chat-stack-trace.js');

type Notice = Parameters<typeof ViewerIssues>[0]['notice'];

function ViewerIssuesHost({ notice }: { readonly notice?: Notice }): React.JSX.Element {
  return (
    <ViewerIssues entryPath='main.scad' notice={notice}>
      {({ segment, list }) => (
        <>
          {list}
          {segment}
        </>
      )}
    </ViewerIssues>
  );
}

/** The segment toggling the list: "Issues: …", after "Build failed." when the build failed. */
const issuesSegment = (): HTMLElement => screen.getByRole('button', { name: /Issues:/ });

function renderOpen(notice?: Notice): ReturnType<typeof render> {
  const view = render(<ViewerIssuesHost notice={notice} />);
  if (!notice) {
    fireEvent.click(issuesSegment());
  }
  return view;
}

const issue: KernelIssue = {
  message: 'Boom',
  code: 'RUNTIME',
  severity: 'error',
  location: { fileName: 'main.scad', startLineNumber: 1, startColumn: 1 },
  stackFrames: [],
};

beforeEach(() => {
  session.inScope = true;
  modifiers.shift = true;
  editorSnapshot.context.focusedChatId = 'chat-test';
  mockProjectRef = {};
  mockCadParentRef = mockProjectRef;
  mockCadId = 'cad-project_test-main.scad';
  mockHasCadActor = true;
  mockLatestGeometryOutcome = undefined;
  mockCadTags = new Set();
  mockCadSend.mockClear();
});

describe('ViewerIssues — canonical issue selection', () => {
  const compileIssue: KernelIssue = {
    message: "The name 'MissingPicoGkSymbol' does not exist in the current context",
    code: 'RUNTIME',
    severity: 'error',
    type: 'compilation',
    details: { workerCode: 'CS0103', workerType: 'syntax' },
    location: { fileName: 'ShapeFactory.cs', startLineNumber: 14, startColumn: 80 },
  };

  it('shows the owned generated-ID CAD actor compilation issue and location', () => {
    mockCadId = 'x:42';
    mockKernelIssues = new Map([['main.scad', [compileIssue]]]);
    mockLatestGeometryOutcome = 'failure';

    renderOpen();

    expect(issuesSegment()).toHaveAccessibleName('Build failed. Issues: 1 error');
    expect(screen.getByText(compileIssue.message)).toBeInTheDocument();
    expect(screen.getByText('ShapeFactory.cs:14:80')).toBeInTheDocument();
  });

  it('hides a foreign parent even when the actor ID contains the current project ID', () => {
    mockCadParentRef = {};
    mockKernelIssues = new Map([['main.scad', [compileIssue]]]);

    render(<ViewerIssuesHost />);

    expect(screen.queryByRole('button', { name: /Issues:/ })).not.toBeInTheDocument();
  });

  it('hides previous-project issues during a project transition', () => {
    mockKernelIssues = new Map([['main.scad', [compileIssue]]]);
    const { rerender } = renderOpen();
    expect(screen.getByText(compileIssue.message)).toBeInTheDocument();

    mockProjectRef = {};
    rerender(<ViewerIssuesHost />);

    expect(screen.queryByText(compileIssue.message)).not.toBeInTheDocument();
  });

  it('remains safe while the CAD actor is absent', () => {
    mockHasCadActor = false;
    mockKernelIssues = new Map([['main.scad', [compileIssue]]]);

    render(<ViewerIssuesHost />);

    expect(screen.queryByRole('button', { name: /Issues:/ })).not.toBeInTheDocument();
  });

  it('shows connection failures selected by the CAD machine', () => {
    const connectionIssue = { ...issue, message: 'Desktop runtime connection failed' };
    mockKernelIssues = new Map([['__connection__', [connectionIssue]]]);
    mockCadTags = new Set(['cad-runtime-error']);

    renderOpen();

    expect(screen.getByText(connectionIssue.message)).toBeInTheDocument();
  });

  it('keeps non-fatal entry diagnostics visible after a successful render', () => {
    const warning: KernelIssue = { ...issue, message: 'Parameter is unused', severity: 'warning' };
    mockKernelIssues = new Map([['main.scad', [warning]]]);
    mockLatestGeometryOutcome = 'success';

    renderOpen();

    expect(issuesSegment()).toHaveAccessibleName('Issues: 1 warning');
    expect(screen.getByText(warning.message)).toBeInTheDocument();
  });
});

describe('ViewerIssues — disclosure', () => {
  const warning: KernelIssue = { ...issue, message: 'Parameter is unused', severity: 'warning' };
  const note: KernelIssue = { ...issue, message: 'Wall is thin', severity: 'info' };

  beforeEach(() => {
    mockKernelIssues = new Map([['main.scad', [note, warning, issue]]]);
  });

  it('starts closed, with the counts in the segment', () => {
    render(<ViewerIssuesHost />);

    expect(issuesSegment()).toHaveAttribute('aria-expanded', 'false');
    expect(issuesSegment()).toHaveAccessibleName('Issues: 1 error, 1 warning, 1 info');
    expect(screen.queryByRole('region', { name: 'Issues' })).not.toBeInTheDocument();
  });

  it('leaves the running phase to the top pill: no segment while the build renders', () => {
    mockKernelIssues = new Map();
    mockCadTags = new Set(['cad-loading']);
    render(<ViewerIssuesHost />);

    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Issues/ })).not.toBeInTheDocument();
  });

  it('lists errors first, then warnings, then notes', () => {
    renderOpen();

    const messages = screen.getAllByRole('listitem').map((item) => item.textContent);
    expect(messages.map((text) => text.includes(issue.message))).toEqual([true, false, false]);
    expect(messages[1]).toContain(warning.message);
    expect(messages[2]).toContain(note.message);
  });

  it('closes on Escape and returns focus to the segment', () => {
    renderOpen();

    fireEvent.keyDown(screen.getByRole('region', { name: 'Issues' }), { key: 'Escape' });

    expect(screen.queryByRole('region', { name: 'Issues' })).not.toBeInTheDocument();
    expect(issuesSegment()).toHaveFocus();
  });

  it('opens for a view notice and acts on it', () => {
    mockKernelIssues = new Map();
    const onAct = vi.fn();
    render(
      <ViewerIssuesHost
        notice={{ message: 'Saved view “drawing” is unavailable', actionLabel: 'Use default view', onAct }}
      />,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('Saved view “drawing” is unavailable');
    fireEvent.click(screen.getByRole('button', { name: 'Use default view' }));
    expect(onAct).toHaveBeenCalledOnce();
  });

  it('offers a retry for an engine the host could not deliver, and renders again on it', () => {
    const refused: KernelIssue = {
      message: 'cadmpeg could not load the sldprt engine from dependencies.taucad.dev: the host could not be reached.',
      code: 'KERNEL_BINDING_FAILED',
      type: 'kernel',
      severity: 'error',
      details: { producer: 'cadmpeg', engineFailure: 'unreachable', format: 'sldprt', host: 'dependencies.taucad.dev' },
    };
    mockKernelIssues = new Map([['main.scad', [refused]]]);
    mockLatestGeometryOutcome = 'failure';
    try {
      render(<ViewerIssuesHost />);

      expect(screen.getByRole('alert')).toHaveTextContent('Retry when dependencies.taucad.dev is reachable');
      expect(screen.getByText(refused.message)).toBeInTheDocument();
      expect(issuesSegment()).toHaveAccessibleName(/^Build failed\./);
      expect(mockCadSend).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      expect(mockCadSend).toHaveBeenCalledExactlyOnceWith({ type: 'initializeModel', entryPath: 'main.scad' });
    } finally {
      mockLatestGeometryOutcome = undefined;
    }
  });

  it('offers no retry while a retry renders, though the refusal stays listed', () => {
    mockKernelIssues = new Map([
      [
        'main.scad',
        [
          {
            message:
              'cadmpeg could not load the sldprt engine from dependencies.taucad.dev: the host answered HTTP 503.',
            code: 'KERNEL_BINDING_FAILED',
            severity: 'error',
            details: { producer: 'cadmpeg', engineFailure: 'status', status: 503, host: 'dependencies.taucad.dev' },
          },
        ],
      ],
    ]);
    mockCadTags = new Set(['cad-loading']);
    renderOpen();

    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('downloads a kernel the desktop has not prepared in place of its refusal, then renders again', async () => {
    const outcome = Promise.withResolvers<DesktopKernelPreparation>();
    const cancel = vi.fn(async () => undefined);
    mockNativeKernels.current = {
      prepare: vi.fn(async () => outcome.promise),
      cancel,
      subscribe: () => () => undefined,
    };
    mockLatestGeometryOutcome = 'failure';
    mockKernelIssues = new Map([
      [
        'main.scad',
        [
          {
            message: 'The build123d kernel is not prepared.',
            severity: 'error',
            type: 'runtime',
            code: 'KERNEL_NOT_PREPARED',
            details: { kernel: 'build123d', package: '@taucad/build123d', extension: '.py', byteLength: 314_572_800 },
          },
        ],
      ],
    ]);
    try {
      render(<ViewerIssuesHost />);

      const status = await screen.findByRole('status');
      expect(status).toHaveTextContent('Downloading the build123d kernel runtime (300.0 MB).');
      expect(screen.queryByText('The build123d kernel is not prepared.')).toBeNull();
      expect(screen.getByRole('progressbar', { name: 'Download progress' })).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(cancel).toHaveBeenCalledWith('build123d');

      outcome.resolve({ status: 'ready', kernel: 'build123d', byteLength: 314_572_800 });
      await waitFor(() => {
        expect(mockCadSend).toHaveBeenCalledWith({ type: 'initializeModel', entryPath: 'main.scad' });
      });
    } finally {
      mockNativeKernels.current = undefined;
      mockLatestGeometryOutcome = undefined;
    }
  });
});

/* For one pass after the chat id arrives, the panes render with it set and no session in scope; Fix in chat reads the
 * session, so it waits for it, and the issues keep their mount when it arrives (STO-25 E2b). */
describe('ViewerIssues — the chat id before its session', () => {
  beforeEach(() => {
    mockKernelIssues = new Map([['main.scad', [issue]]]);
  });

  it('should offer no Fix in chat while the chat id is known and no session is in scope', () => {
    session.inScope = false;
    renderOpen();

    expect(screen.getByText('Boom')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Fix in/ })).not.toBeInTheDocument();
  });

  it('should keep the issues mounted when the focused chat and its session arrive', () => {
    session.inScope = false;
    editorSnapshot.context.focusedChatId = undefined;
    const view = renderOpen();
    const message = screen.getByText('Boom');

    session.inScope = true;
    editorSnapshot.context.focusedChatId = 'chat-test';
    view.rerender(<ViewerIssuesHost />);

    expect(screen.getByText('Boom')).toBe(message);
    expect(screen.getAllByRole('button', { name: /Fix in/ }).length).toBeGreaterThan(0);
  });
});

/** Fix in chat is named for what Shift does: a new chat while it is held. */
const fixLabel = (): string => (modifiers.shift ? 'Fix in new chat' : 'Fix in chat');

describe('ViewerIssues — new-chat (shift held) path', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockReadFile.mockResolvedValue(new Uint8Array([1, 2, 3]));
    mockCreateChat.mockResolvedValue({ id: 'chat_new' });
    mockKernelIssues = new Map([['main.scad', [issue]]]);
    mockAgent = {
      profile: 'cad',
      execution: { kind: 'tau', model: 'cookie-model' },
      kernel: 'openscad',
      mode: 'agent',
      toolChoice: 'auto',
      testingEnabled: true,
    };
  });

  it('seeds activeExecution and activeKernel on the new chat from the chat-client agent', async () => {
    renderOpen();
    fireEvent.click(await screen.findByRole('button', { name: fixLabel() }));

    await waitFor(() => {
      expect(mockCreateChat).toHaveBeenCalledOnce();
    });

    const callArgs = mockCreateChat.mock.calls[0]?.[0] as {
      activeExecution?: CadAgentConfigInput['execution'];
      activeKernel?: string;
    };
    expect(callArgs.activeExecution).toEqual({ kind: 'tau', model: 'cookie-model' });
    expect(callArgs.activeKernel).toBe('openscad');
    expect(mockSetChatOpen).toHaveBeenCalledWith(true);
  });

  it('focuses the newly created chat after seeding', async () => {
    renderOpen();
    fireEvent.click(await screen.findByRole('button', { name: fixLabel() }));

    await waitFor(() => {
      expect(mockSetFocusedChatId).toHaveBeenCalledWith('chat_new');
    });
  });

  // The pending user message itself should only carry `status: pending` —
  // the wire body's `agent` payload is composed by the chat-client at
  // regenerate time, not from this metadata block. This guards against the
  // legacy "stamp kernel/model into metadata" pattern that the chat-metadata-
  // first-class-architecture refactor removes.
  it('seeds the pending user message without per-field metadata stamping', async () => {
    mockAgent = { ...mockAgent, execution: { kind: 'tau', model: 'chat-local-model' }, kernel: 'manifold' };

    renderOpen();
    fireEvent.click(await screen.findByRole('button', { name: fixLabel() }));

    await waitFor(() => {
      expect(mockCreateChat).toHaveBeenCalledOnce();
    });

    const callArgs = mockCreateChat.mock.calls[0]?.[0] as {
      activeExecution?: CadAgentConfigInput['execution'];
      activeKernel?: string;
      messages?: Array<{ id: string; metadata?: Record<string, unknown> }>;
      startupRequest?: {
        id: string;
        kind: string;
        messageId: string;
        message?: { id: string; metadata?: Record<string, unknown> };
        source: string;
        createdAt: number;
      };
    };
    expect(callArgs.activeExecution).toEqual({ kind: 'tau', model: 'chat-local-model' });
    expect(callArgs.activeKernel).toBe('manifold');
    expect(callArgs.messages?.[0]?.metadata?.['status']).toBe('pending');
    expect(callArgs.startupRequest?.id).toMatch(/^req_/);
    expect(callArgs.startupRequest?.kind).toBe('regenerate-tail');
    expect(callArgs.startupRequest?.messageId).toBe(callArgs.messages?.[0]?.id);
    expect(callArgs.startupRequest?.message).toEqual(callArgs.messages?.[0]);
    expect(callArgs.startupRequest?.source).toBe('fix-with-ai-new-chat');
    expect(typeof callArgs.startupRequest?.createdAt).toBe('number');
  });
});

describe('ViewerIssues — in-place (shift not held) path', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockReadFile.mockResolvedValue(new Uint8Array([1, 2, 3]));
    mockKernelIssues = new Map([['main.scad', [issue]]]);
    mockAgent = {
      profile: 'cad',
      execution: { kind: 'tau', model: 'chat-local-model' },
      kernel: 'manifold',
      mode: 'plan',
      toolChoice: 'auto',
      testingEnabled: false,
    };

    // Release Shift for this describe block so the in-place chat-client submit fires.
    modifiers.shift = false;
  });

  it('routes the fix prompt through cadChat.submit (no inline metadata stamping)', async () => {
    renderOpen();
    fireEvent.click(await screen.findByRole('button', { name: fixLabel() }));

    await waitFor(() => {
      expect(mockSubmit).toHaveBeenCalledOnce();
    });

    const submitArgs = mockSubmit.mock.calls[0]?.[0] as { text: string };
    expect(typeof submitArgs.text).toBe('string');
    expect(submitArgs.text).toContain('error');
    expect(mockCreateChat).not.toHaveBeenCalled();
  });

  // Wire-format invariant — the captured agent identity must produce a body
  // that satisfies the shared chatTurnRequestSchema. Regression coverage for
  // the original Fix-in-chat missing-kernel / missing-mode / missing-
  // testingEnabled bug — all three fields previously needed to be hand-
  // stamped on the user message metadata and frequently drifted.
  it('produces a wire body satisfying chatTurnRequestSchema for the Fix-in-chat in-place path', async () => {
    renderOpen();
    fireEvent.click(await screen.findByRole('button', { name: fixLabel() }));

    await waitFor(() => {
      expect(mockSubmit).toHaveBeenCalledOnce();
    });

    const submitArgs = mockSubmit.mock.calls[0]?.[0] as { text: string };
    const userMessage: MyUIMessage = {
      id: 'msg_test',
      role: 'user',
      parts: [{ type: 'text', text: submitArgs.text }],
    };
    const wireBody = {
      id: 'chat_test',
      projectId: 'project_test',
      messages: [userMessage],
      agent: mockAgent,
      admission: { version: 1, idempotencyKey: 'request_0000000001' },
      execution: { hostId: 'host_test', workspaceId: 'workspace_test', baseRevisionId: 'rev_test' },
    };

    const parsed = chatTurnRequestSchema.parse(wireBody);
    if (parsed.agent.profile !== 'cad') {
      throw new Error(`expected cad profile, got ${parsed.agent.profile}`);
    }
    expect(parsed.agent.kernel).toBe('manifold');
    expect(parsed.agent.mode).toBe('plan');
    expect(parsed.agent.toolChoice).toBe('auto');
    expect(parsed.agent.testingEnabled).toBe(false);
  });

  it('sends every issue in one prompt with Fix all', async () => {
    const second: KernelIssue = { ...issue, message: 'Second failure', location: undefined };
    mockKernelIssues = new Map([['main.scad', [issue, second]]]);
    renderOpen();

    fireEvent.click(screen.getByRole('button', { name: /Fix all 2 in chat/ }));

    await waitFor(() => {
      expect(mockSubmit).toHaveBeenCalledOnce();
    });
    const submitArgs = mockSubmit.mock.calls[0]?.[0] as { text: string };
    expect(submitArgs.text).toContain("I'm getting 2 issues");
    expect(submitArgs.text).toContain(issue.message);
    expect(submitArgs.text).toContain(second.message);
  });

  /* The message is Tau's copy in the person's voice (agent user-facing prose blueprint, U4): under the human prose
   * style it asks for a plain answer, so a person who pressed a button is not given a code lesson. */
  const firstParagraphOfFix = async (): Promise<string | undefined> => {
    renderOpen();
    fireEvent.click(await screen.findByRole('button', { name: fixLabel() }));
    await waitFor(() => {
      expect(mockSubmit).toHaveBeenCalledOnce();
    });
    const submitArgs = mockSubmit.mock.calls[0]?.[0] as { text: string };
    return submitArgs.text.split('\n\n')[0];
  };

  it('should ask for a plain-words answer in the first paragraph under the human prose style', async () => {
    mockAgent = { ...mockAgent, proseStyle: 'human' };

    await expect(firstParagraphOfFix()).resolves.toBe(
      "I'm getting an error in my manifold code and need help fixing it. Fix it and tell me in plain words what was wrong.",
    );
  });

  it.each([undefined, 'standard'] as const)(
    'should keep the message as it was for the %s prose style',
    async (proseStyle) => {
      mockAgent = { ...mockAgent, ...(proseStyle === undefined ? {} : { proseStyle }) };

      await expect(firstParagraphOfFix()).resolves.toBe(
        "I'm getting an error in my manifold code and need help fixing it.",
      );
    },
  );

  it('should ask for every issue to be fixed and explained in plain words under the human prose style', async () => {
    const second: KernelIssue = { ...issue, message: 'Second failure', location: undefined };
    mockKernelIssues = new Map([['main.scad', [issue, second]]]);
    mockAgent = { ...mockAgent, proseStyle: 'human' };
    renderOpen();

    fireEvent.click(screen.getByRole('button', { name: /Fix all 2 in chat/ }));

    await waitFor(() => {
      expect(mockSubmit).toHaveBeenCalledOnce();
    });
    const submitArgs = mockSubmit.mock.calls[0]?.[0] as { text: string };
    expect(submitArgs.text.split('\n\n')[0]).toBe(
      "I'm getting 2 issues in my manifold code and need help fixing them. Fix them and tell me in plain words what was wrong.",
    );
  });
});
