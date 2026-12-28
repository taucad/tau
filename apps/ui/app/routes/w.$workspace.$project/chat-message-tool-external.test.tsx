// @vitest-environment jsdom
import { testMessageId, testToolCallId } from '#services/agent-ids.fixture.js';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, render as renderBare, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { mock } from 'vitest-mock-extended';
import { FileManagerContext } from '@taucad/ui-core/contexts/file-manager-context';
import type { FileManagerContextValue } from '@taucad/ui-core/contexts/file-manager-context';
import { userEvent } from '@testing-library/user-event';
import { readUIMessageStream } from 'ai';
import type { DynamicToolUIPart, UIMessageChunk } from 'ai';
import type { AgentLogEvent, JsonObject, JsonValue } from '@taucad/agent-host';
import { tauToolKinds } from '@taucad/agent-host';
import { toolNames } from '@taucad/chat/constants';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import {
  ChatMessageToolExternal,
  externalToolKinds,
  externalToolPresentation,
  sanitizeAgentFailure,
  sanitizeAgentText,
} from '#routes/w.$workspace.$project/chat-message-tool-external.js';
import type { AgentHostLiveBlocks } from '@taucad/chat-ui/services/agent-host-event-projection';
import { projectAgentHostEvent } from '@taucad/chat-ui/services/agent-host-event-projection';
import { ChatAttachmentDirectoriesContext } from '#components/chat/attachment-preview.js';
import { classifyActivityPart } from '@taucad/chat-ui/utils/assistant-message-activity';
import { admittedForTest } from '#routes/w.$workspace.$project/admitted-part.test-utils.js';
import {
  dynamicToolPartRenderer,
  toolPartRenderers,
} from '#routes/w.$workspace.$project/chat-message-tool-renderers.js';
import { ChatMessageToolExternalOrQuestion } from '#routes/w.$workspace.$project/chat-message-tool-ask-questions.js';
import { storedRunIdSchema } from '@taucad/agent-host/wire';

vi.mock('#hooks/use-cookie.js', () => ({ useCookie: () => [false, vi.fn(), vi.fn()] }));
vi.mock('@taucad/files-ui/components/files/file-link', () => ({
  FileLink: ({ children }: { readonly children: React.ReactNode }) => <span>{children}</span>,
}));
vi.mock('@taucad/editor-ui/components/code/diff-viewer', () => ({
  DiffViewer: ({ modifiedContent }: { readonly modifiedContent: string }) => <pre>{modifiedContent}</pre>,
  getFirstChangedLine: () => 1,
  getDiffLineCount: (_original: string, modified: string) => modified.split('\n').length,
}));
const imageHash = 'c'.repeat(64);
const attachmentDirectory = '/projects/p1/.tau/chats/c1/attachments';
// The provider memoizes its record client; attachment sources are keyed by that identity.
const fileManager = mock<FileManagerContextValue>({
  recordFiles: mock<FileManagerContextValue['recordFiles']>({
    readFile: async (path: string) => {
      if (path === `${attachmentDirectory}/${imageHash}.png`) {
        return new Uint8Array([137, 80, 78, 71]);
      }
      throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
    },
  }),
});

function FileManagerWrapper({ children }: { readonly children: ReactNode }): React.JSX.Element {
  return <FileManagerContext.Provider value={fileManager}>{children}</FileManagerContext.Provider>;
}

const render = (ui: React.ReactElement) => renderBare(ui, { wrapper: FileManagerWrapper });
vi.mock('@taucad/editor-ui/components/code/code-viewer', () => ({
  CodeViewer: ({ text }: { readonly text: string }) => <pre>{text}</pre>,
}));

const base = {
  version: 1,
  leaderEpoch: 'leader-1',
  sequence: 1,
  recordedAt: '2026-09-08T00:00:00.000Z',
  runId: storedRunIdSchema.parse('run-1'),
} as const;

const externalMetadata = { tauInternal: { kind: 'external-tool', origin: 'external', agentId: 'codex' } } as const;

/**
 * Build the dynamic tool part a durable pair produces, through the real chain:
 * the log rows the ACP projection writes, the UI chunk projection, and the AI
 * SDK's own stream reader.
 */
const partFromLog = async (
  rows: ReadonlyArray<Extract<AgentLogEvent, { type: 'message.appended' }>['message']>,
): Promise<DynamicToolUIPart> => {
  const blocks: AgentHostLiveBlocks = new Map();
  const chunks = rows.flatMap((message) => [
    ...projectAgentHostEvent({ ...base, type: 'message.appended', message }, blocks),
  ]);
  const stream = new ReadableStream<UIMessageChunk>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });
  let last;
  for await (const message of readUIMessageStream({ stream })) {
    last = message;
  }
  const part = last?.parts.find((candidate) => candidate.type === 'dynamic-tool');
  expect(part, 'every external tool row must project to a dynamic-tool part').toBeDefined();
  return part!;
};

const partFromEvents = async (events: readonly AgentLogEvent[]): Promise<DynamicToolUIPart> => {
  const blocks: AgentHostLiveBlocks = new Map();
  const stream = new ReadableStream<UIMessageChunk>({
    start(controller) {
      for (const chunk of events.flatMap((event) => [...projectAgentHostEvent(event, blocks)])) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });
  let last;
  for await (const message of readUIMessageStream({ stream })) {
    last = message;
  }
  const part = last?.parts.find((candidate) => candidate.type === 'dynamic-tool');
  expect(part).toBeDefined();
  return part!;
};

const listFilesRows = [
  {
    id: testMessageId('m1'),
    role: 'tool-input',
    toolCallId: testToolCallId('call-1'),
    toolName: 'listFiles',
    call: {
      toolCallId: testToolCallId('list-1'),
      kind: 'read',
      title: 'List files',
      status: 'pending',
      nativeName: 'listFiles',
    },
    content: { path: '.' },
    metadata: externalMetadata,
  },
  {
    id: testMessageId('m2'),
    role: 'tool-output',
    toolCallId: testToolCallId('call-1'),
    toolName: 'listFiles',
    call: {
      toolCallId: testToolCallId('list-1'),
      kind: 'read',
      title: 'List files',
      status: 'completed',
      nativeName: 'listFiles',
    },
    // eslint-disable-next-line @typescript-eslint/naming-convention -- Codex's own `rawOutput` field names.
    content: { formatted_output: 'tau.json\npackage.json', exit_code: 0 },
    isError: false,
    metadata: externalMetadata,
  },
] as const;

const directories = { transcript: attachmentDirectory, composer: attachmentDirectory };
const renderExternal = (part: DynamicToolUIPart) =>
  render(
    <ChatAttachmentDirectoriesContext.Provider value={directories}>
      <TooltipProvider>
        <ChatMessageToolExternal part={admittedForTest(part)} />
      </TooltipProvider>
    </ChatAttachmentDirectoriesContext.Provider>,
  );

beforeAll(() => {
  // Jsdom has no object URLs; the attachment hook only needs a string per blob.
  URL.createObjectURL = vi.fn(() => 'blob:agent-image');
  URL.revokeObjectURL = vi.fn();
});

afterEach(cleanup);

/**
 * The image generation codex-acp 1.7.0 reports, as the host records it: the call row, its
 * envelope replaced with the completed facts, then the result row.
 */
const imageGenerationEvents = (image: JsonObject, result: JsonValue): AgentLogEvent[] => {
  const call = { toolCallId: testToolCallId('exec-1'), kind: 'other', title: 'Image generation' };
  const content = [
    { type: 'content', content: { type: 'text', text: 'Revised prompt: a clean relief render' } },
    { type: 'content', content: image },
  ];
  const input = {
    id: testMessageId('g1'),
    role: 'tool-input',
    toolCallId: testToolCallId('call-g'),
    toolName: 'Image generation',
    call: { ...call, status: 'in_progress' },
    content: { id: 'exec-1' },
    metadata: externalMetadata,
  } as const;
  return [
    { ...base, sequence: 1, type: 'message.appended', message: input },
    {
      ...base,
      sequence: 2,
      type: 'message.envelope-replaced',
      messageId: testMessageId('g1'),
      replacement: { ...input, call: { ...call, status: 'completed', content } },
    },
    {
      ...base,
      sequence: 3,
      type: 'message.appended',
      message: {
        id: testMessageId('g2'),
        role: 'tool-output',
        toolCallId: testToolCallId('call-g'),
        toolName: 'Image generation',
        call: { ...call, status: 'completed', content },
        content: { status: 'completed', revisedPrompt: 'a clean relief render', result, savedPath: '/x/exec-1.png' },
        isError: false,
        metadata: externalMetadata,
      },
    },
  ];
};

describe('external tool media', () => {
  it("shows Codex's render open under its card, and keeps the revised prompt in the card", async () => {
    const user = userEvent.setup();
    const reference = { type: 'file-ref', path: `attachments/${imageHash}.png`, mimeType: 'image/png', byteLength: 4 };
    renderExternal(await partFromEvents(imageGenerationEvents(reference, `attachments/${imageHash}.png`)));

    await vi.waitFor(() => {
      expect(screen.getByRole('img', { name: 'Image generation' })).toHaveAttribute('src', 'blob:agent-image');
    });
    expect(screen.getByRole('button', { name: 'Open Image generation' })).toHaveClass('rounded-xl');
    expect(screen.queryByText(/Revised prompt/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Generated image$/ }));
    expect(screen.getByText(/Revised prompt: a clean relief render/)).toBeVisible();
  });

  it('renders a render recorded inline before media moved to attachments, without printing its bytes', async () => {
    const data = 'iVBORw0KGgoAAAANSUhEUg';
    renderExternal(
      await partFromEvents(
        imageGenerationEvents({ type: 'image', data, mimeType: 'image/png', uri: '/x/exec-1.png' }, data),
      ),
    );

    expect(screen.getByRole('img', { name: 'Image generation' })).toHaveAttribute(
      'src',
      `data:image/png;base64,${data}`,
    );
    expect(document.body.textContent).not.toContain(data);
  });

  it("shows a foreign MCP server's image once, from its result, beside the call's own copy", async () => {
    const image = { type: 'image', data: 'c2NyZWVu', mimeType: 'image/png' };
    const part = await partFromLog([
      {
        id: testMessageId('b1'),
        role: 'tool-input',
        toolCallId: testToolCallId('call-b'),
        toolName: 'mcp.browser.screenshot',
        call: {
          toolCallId: testToolCallId('mcp-1'),
          kind: 'execute',
          title: 'Browser screenshot',
          status: 'pending',
          content: [{ type: 'content', content: image }],
        },
        content: { server: 'browser', tool: 'screenshot', arguments: {} },
        metadata: externalMetadata,
      },
      {
        id: testMessageId('b2'),
        role: 'tool-output',
        toolCallId: testToolCallId('call-b'),
        toolName: 'mcp.browser.screenshot',
        call: {
          toolCallId: testToolCallId('mcp-1'),
          kind: 'execute',
          title: 'Browser screenshot',
          status: 'completed',
        },
        content: {
          result: { content: [image, { type: 'image', data: 'c2Vjb25k', mimeType: 'image/png' }] },
          error: null,
        },
        isError: false,
        metadata: externalMetadata,
      },
    ]);
    renderExternal(part);

    expect(screen.getAllByRole('img').map((image_) => image_.getAttribute('src'))).toEqual([
      'data:image/png;base64,c2NyZWVu',
      'data:image/png;base64,c2Vjb25k',
    ]);
  });

  it("reads an embedded resource's text and a link the call's locations do not already name", async () => {
    const user = userEvent.setup();
    const part = await partFromLog([
      {
        id: testMessageId('r1'),
        role: 'tool-input',
        toolCallId: testToolCallId('call-r'),
        toolName: 'fetch',
        call: {
          toolCallId: testToolCallId('fetch-1'),
          kind: 'fetch',
          title: 'Fetch notes',
          status: 'completed',
          locations: [{ path: 'notes.md' }],
          content: [
            {
              type: 'content',
              content: { type: 'resource', resource: { uri: 'file:///notes.md', text: 'Wall thickness is 2 mm' } },
            },
            {
              type: 'content',
              content: { type: 'resource_link', uri: 'https://example.test/spec', name: 'spec', title: 'Bracket spec' },
            },
            { type: 'content', content: { type: 'resource_link', uri: 'notes.md', name: 'notes.md' } },
          ],
        },
        content: { url: 'https://example.test/spec' },
        metadata: externalMetadata,
      },
    ]);
    renderExternal(part);
    await user.click(screen.getByRole('button', { name: /Fetch notes/ }));

    expect(screen.getByText('Wall thickness is 2 mm')).toBeVisible();
    expect(screen.getByText('Bracket spec')).toBeVisible();
    expect(screen.getAllByText('notes.md')).toHaveLength(1);
  });

  it('plays audio a call produced', async () => {
    const part = await partFromLog([
      {
        id: testMessageId('a1'),
        role: 'tool-input',
        toolCallId: testToolCallId('call-a'),
        toolName: 'speak',
        call: {
          toolCallId: testToolCallId('speak-1'),
          kind: 'other',
          title: 'Speak',
          status: 'completed',
          content: [{ type: 'content', content: { type: 'audio', data: 'UklGRg==', mimeType: 'audio/wav' } }],
        },
        content: {},
        metadata: externalMetadata,
      },
    ]);
    const { container } = renderExternal(part);

    expect(container.querySelector('audio')).toHaveAttribute('src', 'data:audio/wav;base64,UklGRg==');
  });
});

describe('the external tool-call renderer', () => {
  it('resolves every ACP tool kind, and an absent one, to a card', () => {
    for (const kind of [...externalToolKinds, undefined, 'a_kind_from_a_later_protocol']) {
      const presentation = externalToolPresentation(kind);
      expect(presentation.icon, `no card for kind ${String(kind)}`).toBeDefined();
      expect(presentation.verb).not.toBe('');
    }
  });

  it('keeps a bespoke renderer and a durable kind for every Tau tool', () => {
    for (const name of toolNames) {
      expect(Object.hasOwn(toolPartRenderers, name), `no renderer for ${name}`).toBe(true);
      expect(tauToolKinds.has(name), `no durable kind for ${name}`).toBe(true);
    }
    /* And back the other way (3-review N5): a kind left behind for a tool that
     * no longer exists is a cross-package contract that has quietly rotted, and
     * one direction cannot see it. */
    for (const name of tauToolKinds.keys()) {
      expect(toolNames, `kind for unknown tool ${name}`).toContain(name);
    }
    // The external card (or its question card, for an agent's own question tool), not the red
    // unknown-part fallback, owns every other call.
    expect(dynamicToolPartRenderer).toBe(ChatMessageToolExternalOrQuestion);
  });

  it('renders the Codex "List files" pair as a titled card holding the files it found', async () => {
    const user = userEvent.setup();
    const part = await partFromLog(listFilesRows);
    expect(part.title).toBe('List files');
    // Terminal output facts replace transient input facts without losing identity.
    expect(part.toolMetadata).toEqual({
      tau: {
        toolCallId: testToolCallId('list-1'),
        status: 'completed',
        kind: 'read',
        title: 'List files',
        nativeName: 'listFiles',
        origin: 'external',
        agentId: 'codex',
      },
    });
    expect(part.state).toBe('output-available');

    renderExternal(part);
    await user.click(screen.getByRole('button', { name: /^Listed files$/ }));
    expect(screen.getByText('tau.json')).toBeVisible();
    expect(screen.getByText('package.json')).toBeVisible();
    expect(screen.queryByText(/Received unknown part/)).not.toBeInTheDocument();
  });

  it.each([
    { kind: 'read', title: "Read file '/workspace/main.py'", expected: "Read file '/workspace/main.py'" },
    { kind: 'search', title: "Search for 'make_bezier'", expected: "Searched for 'make_bezier'" },
    { kind: 'search', title: 'Searchlight', expected: 'Searched Searchlight' },
  ])('should not repeat a whole tool-kind verb in $title', async ({ kind, title, expected }) => {
    const part = await partFromLog(listFilesRows.map((row) => ({ ...row, call: { ...row.call, kind, title } })));

    renderExternal(part);
    expect(screen.getByRole('button', { name: expected })).toBeVisible();
    expect(screen.queryByRole('button', { name: /Read Read/u })).not.toBeInTheDocument();
  });

  it.each([false, true])('should render a file diff once when completion adds metadata (%s)', async (withMetadata) => {
    const user = userEvent.setup();
    const diff = [{ type: 'diff', path: 'main.scad', oldText: 'cube(10);\n', newText: 'cube(12);\n' }];
    const content = withMetadata ? [...diff, { ...diff[0]!, _meta: { 'x.ai/tool': { version: 1 } } }] : diff;
    /* Codex's `applyPatch` sends its diff at `in_progress` and its completion
     * carries nothing, so the ACP projection folds it into the result row. */
    const part = await partFromLog([
      {
        id: testMessageId('m3'),
        role: 'tool-input',
        toolCallId: testToolCallId('call-2'),
        toolName: 'applyPatch',
        call: {
          toolCallId: testToolCallId('edit-1'),
          kind: 'edit',
          title: 'Editing files',
          status: 'pending',
          nativeName: 'applyPatch',
        },
        content: {},
        metadata: externalMetadata,
      },
      {
        id: testMessageId('m4'),
        role: 'tool-output',
        toolCallId: testToolCallId('call-2'),
        toolName: 'applyPatch',
        call: {
          toolCallId: testToolCallId('edit-1'),
          kind: 'edit',
          status: 'completed',
          nativeName: 'applyPatch',
          content,
        },
        content,
        isError: false,
        metadata: externalMetadata,
      },
    ]);

    renderExternal(part);
    await user.click(screen.getByRole('button', { name: /main.scad/ }));
    expect(screen.getByText('cube(12);')).toBeVisible();
    // Like a Tau edit's row, the file's new text can be copied.
    expect(screen.getByRole('button', { name: 'Copy file contents' })).toBeVisible();
    expect(screen.queryByText(/Received unknown part/)).not.toBeInTheDocument();
  });

  it('applies a terminal ACP input replacement through the real AI SDK stream reader', async () => {
    const part = await partFromEvents([
      {
        ...base,
        type: 'message.appended',
        message: {
          id: testMessageId('terminal-input'),
          role: 'tool-input',
          toolCallId: testToolCallId('call-terminal'),
          toolName: 'shell',
          call: { toolCallId: testToolCallId('vendor-terminal'), status: 'pending', title: 'Starting shell' },
          content: { command: 'old' },
          metadata: externalMetadata,
        },
      },
      {
        ...base,
        type: 'message.envelope-replaced',
        messageId: testMessageId('terminal-input'),
        replacement: {
          id: testMessageId('terminal-input'),
          role: 'tool-input',
          toolCallId: testToolCallId('call-terminal'),
          toolName: 'shell',
          call: { toolCallId: testToolCallId('vendor-terminal'), status: 'completed', title: 'Finished shell' },
          content: { command: 'final' },
          metadata: externalMetadata,
        },
      },
      {
        ...base,
        type: 'message.appended',
        message: {
          id: testMessageId('terminal-output'),
          role: 'tool-output',
          toolCallId: testToolCallId('call-terminal'),
          toolName: 'shell',
          content: { stdout: 'done' },
          isError: false,
          metadata: externalMetadata,
        },
      },
    ]);

    expect(part).toMatchObject({
      state: 'output-available',
      input: { command: 'final' },
      output: { stdout: 'done' },
      title: 'Finished shell',
      toolMetadata: { tau: { toolCallId: testToolCallId('vendor-terminal'), status: 'completed' } },
    });
  });

  it.each([false, true])('should render captured shell output exactly once (%s)', async (grok) => {
    const user = userEvent.setup();
    const part = await partFromLog([
      {
        id: testMessageId('m4'),
        role: 'tool-input',
        toolCallId: testToolCallId('call-3'),
        toolName: 'shell',
        call: {
          toolCallId: testToolCallId('shell-1'),
          kind: 'execute',
          title: 'openscad main.scad',
          status: 'pending',
          nativeName: 'shell',
          content: [{ type: 'terminal', terminalId: 'terminal-1' }],
        },
        content: { command: 'openscad main.scad' },
        metadata: externalMetadata,
      },
      {
        id: testMessageId('m5'),
        role: 'tool-output',
        toolCallId: testToolCallId('call-3'),
        toolName: 'shell',
        call: {
          toolCallId: testToolCallId('shell-1'),
          kind: 'execute',
          status: 'completed',
          nativeName: 'shell',
          ...(grok ? { content: [{ type: 'content', content: { type: 'text', text: 'ERROR: Parser error' } }] } : {}),
        },
        content: grok
          ? // eslint-disable-next-line @typescript-eslint/naming-convention -- Grok wire output keys.
            { type: 'Bash', output: [...new TextEncoder().encode('ERROR: Parser error')], exit_code: 1 }
          : // eslint-disable-next-line @typescript-eslint/naming-convention -- Codex wire output keys.
            { formatted_output: 'ERROR: Parser error', exit_code: 1 },
        isError: false,
        metadata: externalMetadata,
      },
    ]);

    renderExternal(part);
    // A command that exited non-zero says how it ended in its verb, as the shell card does (A4), and takes the error tone.
    const header = screen.getByRole('button', { name: 'Failed (exit 1) openscad main.scad' });
    expect(header.querySelector('[data-tone="error"]')).not.toBeNull();
    await user.click(header);
    // Command output stays in the code face.
    expect(screen.getByText(/ERROR: Parser error/).tagName).toBe('PRE');
    expect(screen.queryByText(/terminal-1/)).not.toBeInTheDocument();
  });

  it('keeps Ran and no tone for a command that exited 0', () => {
    renderExternal({
      type: 'dynamic-tool',
      toolName: 'shell',
      toolCallId: testToolCallId('call-ok'),
      state: 'output-available',
      input: { command: 'pnpm test' },
      // eslint-disable-next-line @typescript-eslint/naming-convention -- Codex wire output keys.
      output: { formatted_output: 'ok', exit_code: 0 },
      toolMetadata: { tau: { kind: 'execute', title: 'pnpm test', nativeName: 'shell' } },
    } as DynamicToolUIPart);

    const header = screen.getByRole('button', { name: 'Ran pnpm test' });
    expect(header.querySelector('[data-tone="error"]')).toBeNull();
  });

  it('sets a thought in the reading face, not as code', async () => {
    const user = userEvent.setup();
    renderExternal({
      type: 'dynamic-tool',
      toolName: 'think',
      toolCallId: testToolCallId('call-think'),
      state: 'output-available',
      input: {},
      output: [{ type: 'content', content: { type: 'text', text: 'The wall is too thin; thicken it to 2 mm.' } }],
      toolMetadata: { tau: { kind: 'think', title: 'Checking the wall' } },
    } as DynamicToolUIPart);

    await user.click(screen.getByRole('button', { name: /Checking the wall/u }));
    const prose = screen.getByText('The wall is too thin; thicken it to 2 mm.');
    expect(prose.tagName).toBe('P');
    expect(prose.closest('pre')).toBeNull();
  });

  it('names the skills a compound read command loaded, and keeps the command in the body', async () => {
    const user = userEvent.setup();
    const skills = String.raw`/Users/me/Library/Application\ Support/Tau/acp-skills/6948/.agents/skills`;
    const command = `sed -n '1,240p' ${skills}/cad-openscad/SKILL.md && sed -n '1,280p' ${skills}/geospec-authoring/SKILL.md`;
    const part = await partFromLog([
      {
        id: testMessageId('m-skill'),
        role: 'tool-input',
        toolCallId: testToolCallId('call-skill'),
        toolName: command,
        call: { toolCallId: testToolCallId('exec-1'), kind: 'execute', title: command, status: 'pending' },
        content: { command, cwd: '/work' },
        metadata: externalMetadata,
      },
      {
        id: testMessageId('m-skill-out'),
        role: 'tool-output',
        toolCallId: testToolCallId('call-skill'),
        toolName: command,
        call: { toolCallId: testToolCallId('exec-1'), kind: 'execute', status: 'completed' },
        // eslint-disable-next-line @typescript-eslint/naming-convention -- Codex's own `rawOutput` field names.
        content: { formatted_output: '--- name: cad-openscad', exit_code: 0 },
        isError: false,
        metadata: externalMetadata,
      },
    ]);

    renderExternal(part);
    const header = screen.getByRole('button', { name: /skills cad-openscad, geospec-authoring/ });
    expect(header).toMatchTextContent(/^Read skills cad-openscad, geospec-authoring$/u);
    await user.click(header);
    expect(screen.getByText(/\$ sed -n '1,240p'.*--- name: cad-openscad/u)).toBeVisible();
    /* Each file read is linked, as an adapter-labelled read's locations are. */
    expect(screen.getByText(/cad-openscad\/SKILL\.md$/u)).toBeVisible();
    expect(screen.getByText(/geospec-authoring\/SKILL\.md$/u)).toBeVisible();
  });

  it('names what a failed command attempted, and shows what it printed and its exit code', async () => {
    const user = userEvent.setup();
    const command = `sed -n '267,322p' '/Tau/acp-skills/6948/.agents/skills/geospec-authoring/api-types.md' && command -v dotnet`;
    const part = await partFromLog([
      {
        id: testMessageId('m-fail'),
        role: 'tool-input',
        toolCallId: testToolCallId('call-fail'),
        toolName: command,
        call: { toolCallId: testToolCallId('exec-2'), kind: 'execute', title: command, status: 'pending' },
        content: { command, cwd: '/work' },
        metadata: externalMetadata,
      },
      {
        id: testMessageId('m-fail-out'),
        role: 'tool-output',
        toolCallId: testToolCallId('call-fail'),
        toolName: command,
        call: { toolCallId: testToolCallId('exec-2'), kind: 'execute', status: 'failed' },
        // eslint-disable-next-line @typescript-eslint/naming-convention -- Codex's own `rawOutput` field names.
        content: { formatted_output: 'GeoSpecMeshIntegrityExpectation: {', exit_code: 1 },
        isError: true,
        metadata: externalMetadata,
      },
    ]);

    renderExternal(part);
    const header = screen.getByRole('button', { name: /^Couldn’t finish reading/u });
    expect(header).toMatchTextContent(
      /^Couldn’t finish reading geospec-authoring\/api-types\.md, checking for dotnet · GeoSpecMeshIntegrityExpectation: \{ Exit code 1$/u,
    );
    expect(document.body.textContent).not.toMatch(/Attempted/u);
    await user.click(header);
    expect(screen.getByText(/^GeoSpecMeshIntegrityExpectation: \{\s+Exit code 1$/u).tagName).toBe('P');
    expect(document.body.textContent).not.toContain('formatted_output');
  });

  it('reads a stopped call as stopped when its name is a 500-character command', async () => {
    const user = userEvent.setup();
    const command = `pnpm geospec run ${'x'.repeat(483)}`;
    expect(command).toHaveLength(500);
    const errorText = JSON.stringify({
      errorCode: 'USER_INTERRUPTED',
      message: 'Interrupted by user.',
      toolCallId: testToolCallId('call-stop'),
      toolName: command,
    });
    const part: DynamicToolUIPart = {
      type: 'dynamic-tool',
      toolName: command,
      toolCallId: testToolCallId('call-stop'),
      state: 'output-error',
      input: { command },
      errorText,
    };

    renderExternal(part);
    const header = screen.getByRole('button', { name: /^Stopped · finish running pnpm geospec run x+…$/u });
    await user.click(header);
    expect(screen.getByText('You stopped the reply before this step finished.')).toBeVisible();
    expect(document.body.textContent).not.toContain('errorCode');
  });

  it('bounds a failure envelope field by field, and drops the fields the card does not read', () => {
    const bounded: unknown = JSON.parse(
      sanitizeAgentFailure(
        JSON.stringify({
          errorCode: 'IO_ERROR',
          message: `HTTP 502 ‮${'m'.repeat(600)}`,
          toolName: 'n'.repeat(600),
          rawOutput: { bulk: 'r'.repeat(600) },
        }),
      ),
    );

    expect(bounded).toEqual({
      errorCode: 'IO_ERROR',
      message: `HTTP 502 ${'m'.repeat(391)}…`,
      toolName: `${'n'.repeat(200)}…`,
    });
    expect(sanitizeAgentFailure('x'.repeat(600))).toHaveLength(401);
  });

  it('strips control and bidirectional-override characters from an agent-authored title', async () => {
    const hostile = `rm -rf ‮gpj.exe‬ ${'x'.repeat(400)}`;
    expect(sanitizeAgentText(hostile)).not.toMatch(/[‬‮]/u);
    expect(sanitizeAgentText(hostile).length).toBeLessThanOrEqual(201);

    const part = await partFromLog([
      {
        id: testMessageId('m6'),
        role: 'tool-input',
        toolCallId: testToolCallId('call-4'),
        toolName: 'shell',
        call: { toolCallId: testToolCallId('shell-2'), kind: 'execute', title: hostile, status: 'pending' },
        content: {},
        metadata: externalMetadata,
      },
    ]);

    renderExternal(part);
    expect(document.body.textContent).not.toMatch(/[‬‮]/u);
    expect(screen.getByText(/rm -rf gpj.exe/)).toBeVisible();
  });

  it('strips the same characters from an agent-authored path, in both places one is rendered', async () => {
    const user = userEvent.setup();
    const hostilePath = 'src/\u202Edcs.exe';
    const diff = [{ type: 'diff', path: hostilePath, oldText: 'cube(10);\n', newText: 'cube(12);\n' }];

    const located = await partFromLog([
      {
        id: testMessageId('m7'),
        role: 'tool-input',
        toolCallId: testToolCallId('call-5'),
        toolName: 'readFile',
        call: {
          toolCallId: testToolCallId('read-1'),
          kind: 'read',
          title: 'Read file',
          status: 'pending',
          locations: [{ path: hostilePath }],
        },
        content: {},
        metadata: externalMetadata,
      },
    ]);
    renderExternal(located);
    await user.click(screen.getByRole('button', { name: 'Reading file' }));
    /* The link still navigates to the path the agent named; only what is read
     * out is stripped, so a reordered name cannot stand in for another file. */
    expect(document.body.textContent).not.toMatch(/[\u202A-\u202E\u2066-\u2069]/u);
    expect(screen.getByText('src/dcs.exe')).toBeVisible();
    cleanup();

    const edited = await partFromLog([
      {
        id: testMessageId('m8'),
        role: 'tool-input',
        toolCallId: testToolCallId('call-6'),
        toolName: 'applyPatch',
        call: {
          toolCallId: testToolCallId('edit-2'),
          kind: 'edit',
          title: 'Editing files',
          status: 'pending',
          nativeName: 'applyPatch',
        },
        content: {},
        metadata: externalMetadata,
      },
      {
        id: testMessageId('m9'),
        role: 'tool-output',
        toolCallId: testToolCallId('call-6'),
        toolName: 'applyPatch',
        call: {
          toolCallId: testToolCallId('edit-2'),
          kind: 'edit',
          status: 'completed',
          nativeName: 'applyPatch',
          content: diff,
        },
        content: diff,
        isError: false,
        metadata: externalMetadata,
      },
    ]);
    renderExternal(edited);
    expect(document.body.textContent).not.toMatch(/[\u202A-\u202E\u2066-\u2069]/u);
  });

  it('groups external calls, including a think call, as tool activity', async () => {
    const readPart = await partFromLog(listFilesRows);
    expect(classifyActivityPart(readPart)).toBe('research');

    const thinkPart = await partFromLog([
      {
        id: testMessageId('m7'),
        role: 'tool-input',
        toolCallId: testToolCallId('call-5'),
        toolName: 'think',
        call: {
          toolCallId: testToolCallId('think-1'),
          kind: 'think',
          title: 'Consider the fillet radius',
          status: 'pending',
        },
        content: {},
        metadata: externalMetadata,
      },
    ]);
    expect(classifyActivityPart(thinkPart)).toBe('research');
  });
});

describe('foreign MCP tool calls', () => {
  const mcpPart = (
    name: string,
    options: {
      readonly state?: DynamicToolUIPart['state'];
      readonly input?: unknown;
      readonly output?: unknown;
      readonly errorText?: string;
      readonly kind?: string;
      readonly locations?: ReadonlyArray<{ readonly path: string }>;
    } = {},
  ): DynamicToolUIPart => {
    const part: Record<string, unknown> = {
      type: 'dynamic-tool',
      toolName: name,
      toolCallId: testToolCallId(`call-${name}`),
      state: options.state ?? 'output-available',
      input: options.input ?? {},
      ...(options.state === 'output-error'
        ? { errorText: options.errorText ?? '' }
        : options.state === 'input-available' || options.state === 'input-streaming'
          ? {}
          : { output: options.output }),
      toolMetadata: {
        tau: {
          kind: options.kind ?? 'other',
          title: name,
          nativeName: name,
          ...(options.locations === undefined ? {} : { locations: options.locations }),
        },
      },
    };
    return part as unknown as DynamicToolUIPart;
  };

  it("names Claude's and Codex's MCP ids as the tool and its server, never the raw id", () => {
    renderExternal(mcpPart('mcp__linear__list_issues', { output: [{ type: 'text', text: 'CAD-101' }] }));
    renderExternal(mcpPart('mcp.github.search_issues', { kind: 'execute', output: { result: { content: [] } } }));

    expect(screen.getByRole('button', { name: 'Called list issues on linear' })).toBeVisible();
    const headlines = [...document.querySelectorAll('[data-slot="tool-headline"]')].map((line) => line.textContent);
    expect(headlines).toContain('Called search issues on github · no results');
    expect(document.body.textContent).not.toMatch(/mcp__|mcp\.|_issues/u);
  });

  it('adds the argument the call acted on to its header', () => {
    renderExternal(
      mcpPart('mcp__filesystem__read_text_file', {
        kind: 'read',
        input: { path: 'src/bracket.ts' },
        output: [{ type: 'text', text: 'export const width = 40;' }],
      }),
    );
    renderExternal(
      mcpPart('mcp.linear.search_issues', {
        input: { server: 'linear', tool: 'search_issues', arguments: { query: 'bracket' } },
        output: { result: { content: [{ type: 'text', text: 'CAD-101' }] } },
      }),
    );

    // The tool and server lead; what it acted on is the outcome, which keeps its place on a narrow line.
    expect(screen.getByRole('button', { name: 'Called read text file on filesystem · src/bracket.ts' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Called search issues on linear · “bracket”' })).toBeVisible();
  });

  it('keeps the lines of a text result, wrapped rather than clipped', async () => {
    const user = userEvent.setup();
    renderExternal(
      mcpPart('mcp__linear__list_issues', {
        output: [{ type: 'text', text: 'CAD-101 Bracket redesign — In Progress\nCAD-102 Lid hinge — Todo' }],
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Called list issues on linear' }));
    // A server's words are prose, in the reading face (A6).
    const block = screen.getByText(/CAD-101 Bracket redesign/u);
    expect(block.tagName).toBe('P');
    expect(block.closest('pre')).toBeNull();
    expect(block.textContent).toBe('CAD-101 Bracket redesign — In Progress\nCAD-102 Lid hinge — Todo');
    expect(block).toHaveClass('whitespace-pre-wrap');
  });

  it('summarizes structured content as a count and each row’s key fields, with the rest counted', async () => {
    const user = userEvent.setup();
    const issues = Array.from({ length: 10 }, (_, index) => ({
      identifier: `CAD-${String(101 + index)}`,
      title: `Issue ${String(index + 1)}`,
      state: { name: 'Todo' },
      description: 'long text that is not shown',
    }));
    renderExternal(
      mcpPart('mcp.linear.list_issues', {
        kind: 'execute',
        output: {
          result: { content: [{ type: 'text', text: JSON.stringify({ issues }) }], structuredContent: { issues } },
        },
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Called list issues on linear' }));
    expect(screen.getByText('10 issues')).toBeVisible();
    expect(screen.getByText('CAD-101 · Issue 1 · Todo')).toBeVisible();
    expect(screen.queryByText('CAD-110 · Issue 10 · Todo')).toBeNull();
    // The rest open from a real control, not a count that cannot be pressed (X7).
    const more = screen.getByRole('button', { name: 'Show 2 more' });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    await user.click(more);
    expect(screen.getByText('CAD-110 · Issue 10 · Todo')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true');
    expect(document.body.textContent).not.toMatch(/[{}"]|identifier/u);
  });

  it('strips override characters from a structured field name and bounds it', async () => {
    const user = userEvent.setup();
    const structuredContent = { '\u202Estatus': 'open', [`note_${'x'.repeat(80)}`]: 'long' };
    renderExternal(
      mcpPart('mcp.linear.get_issue', { kind: 'execute', output: { result: { content: [], structuredContent } } }),
    );

    await user.click(screen.getByRole('button', { name: 'Called get issue on linear' }));
    expect(screen.getByText('status: open')).toBeVisible();
    expect(document.body.textContent).not.toContain('\u202E');
    expect(screen.getByText(/^note x+…: long$/u).textContent).toHaveLength('note '.length + 35 + '…: long'.length);
  });

  it('keeps a JSON text block that is not the structured result beside its summary', async () => {
    const user = userEvent.setup();
    const issues = [{ identifier: 'CAD-101', title: 'Bracket', state: 'Todo' }];
    renderExternal(
      mcpPart('mcp.linear.list_issues', {
        kind: 'execute',
        output: {
          result: {
            content: [{ type: 'text', text: JSON.stringify({ warning: 'Results are incomplete' }) }],
            structuredContent: { issues },
          },
        },
      }),
    );
    renderExternal(
      mcpPart('mcp.linear.list_projects', {
        kind: 'execute',
        output: {
          result: {
            content: [{ type: 'text', text: JSON.stringify({ projects: [{ title: 'Lid', id: 'P-1' }] }) }],
            structuredContent: { projects: [{ id: 'P-1', title: 'Lid' }] },
          },
        },
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Called list issues on linear' }));
    await user.click(screen.getByRole('button', { name: 'Called list projects on linear' }));
    expect(screen.getByText('CAD-101 · Bracket · Todo')).toBeVisible();
    expect(screen.getByText(/Results are incomplete/u)).toBeVisible();
    expect(screen.getByText('P-1 · Lid')).toBeVisible();
    expect(screen.queryByText(/"projects"/u)).not.toBeInTheDocument();
  });

  it('links the files the call names', async () => {
    const user = userEvent.setup();
    renderExternal(
      mcpPart('mcp__filesystem__read_text_file', {
        kind: 'read',
        locations: [{ path: 'src/bracket.ts' }],
        output: [],
      }),
    );

    await user.click(screen.getByRole('button', { name: /^Called read text file/u }));
    expect(screen.getByText('src/bracket.ts')).toBeVisible();
  });

  it('shows a plain-text MCP failure as a failed call, in its own words', async () => {
    const user = userEvent.setup();
    renderExternal(
      mcpPart('mcp__linear__create_issue', {
        state: 'output-error',
        errorText: 'MCP error -32603: Linear API rate limit exceeded.\nRetry after 60 s.',
      }),
    );
    renderExternal(
      mcpPart('mcp.github.create_issue', {
        kind: 'execute',
        output: { result: { isError: true, content: [{ type: 'text', text: 'Bad credentials (401)' }] } },
      }),
    );

    const linear = screen.getByRole('button', { name: /^Couldn’t call create issue on linear · MCP error/u });
    expect(
      screen.getByRole('button', { name: /^Couldn’t call create issue on github · Bad credentials/u }),
    ).toBeVisible();
    await user.click(linear);
    const prose = screen.getAllByText(/Retry after 60 s\./u).find((element) => element.tagName === 'P');
    expect(prose?.textContent).toContain('exceeded.\nRetry');
  });

  it('reads as calling while it runs', () => {
    renderExternal(mcpPart('mcp__linear__list_issues', { state: 'input-available' }));

    expect(screen.getByText(/list issues on linear…/u)).toBeVisible();
    expect(screen.getByText('Calling')).toBeVisible();
  });
});
