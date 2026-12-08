// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { ReactNode } from 'react';
import type { MyMessagePart } from '@taucad/chat';
import { ChatActivityGroup, ChatActivityRow } from '@taucad/chat-ui/components/chat-activity-group';
import { browseFailurePrefix, failedOutcomeOf } from '@taucad/chat-ui/utils/tool-outcome';
import {
  dynamicToolPartRenderer,
  toolPartRenderers,
} from '#routes/w.$workspace.$project/chat-message-tool-renderers.js';

vi.mock('#hooks/use-cookie.js', () => ({ useCookie: () => [false, vi.fn(), vi.fn()] }));
vi.mock('#flags/use-feature.js', () => ({ useFeature: () => false }));
vi.mock('#hooks/use-chat.js', () => ({
  useChatSelector: (selector: (state: { status: string }) => unknown) => selector({ status: 'idle' }),
}));
vi.mock('@taucad/files-ui/components/files/file-link', () => ({
  FileLink: ({ children }: { children: ReactNode }) => <a href='#file'>{children}</a>,
}));
vi.mock('@taucad/files-ui/components/files/viewer-link', () => ({
  ViewerLink: ({ children }: { children: ReactNode }) => <a href='#viewer'>{children}</a>,
}));
vi.mock('#components/files/directory-link.js', () => ({
  DirectoryLink: ({ children }: { children: ReactNode }) => <a href='#directory'>{children}</a>,
}));
vi.mock('@taucad/editor-ui/components/markdown/markdown-viewer', () => ({
  MarkdownViewer: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));

/*
 * Blueprint R4: a row draws the error tone if and only if its step counts in "· N failed". Each fixture renders through
 * the seam's renderer map inside a settled activity group, as the transcript draws it, and the row's
 * `[data-tone='error']` must agree with `failedOutcomeOf`.
 *
 * WP-0 part B adds the fixtures whose cards land in WP-2 (a refused install) and WP-4 (a shell error that is not JSON).
 */

type Fixture = Readonly<{ name: string; part: MyMessagePart }>;

const fixture = (name: string, part: Record<string, unknown>): Fixture => ({
  name,
  // oxlint-disable-next-line typescript/consistent-type-assertions -- fixtures stand in for parts the gate admitted.
  part: { toolCallId: `call-${name}`, ...part } as unknown as MyMessagePart,
});

type Step = Readonly<{ type: string; input: Record<string, unknown> }>;

const errored = (name: string, { type, input }: Step, errorText: string): Fixture =>
  fixture(name, { type, state: 'output-error', input, errorText });

const settled = (name: string, { type, input }: Step, output: unknown): Fixture =>
  fixture(name, { type, state: 'output-available', input, output });

const notFound = JSON.stringify({ success: false, errorCode: 'FILE_NOT_FOUND', message: 'File not found' });
const stopped = JSON.stringify({ errorCode: 'USER_INTERRUPTED', message: 'Stopped.' });
const job = (state: string): Record<string, unknown> => ({
  job: {
    jobId: 'job-1',
    machineId: 'workshop-x1c',
    state,
    program: { name: 'pyramid.gcode.3mf', facts: { process: 'fff', layers: 150 } },
  },
  machineName: 'Workshop X1C',
});
const program = { name: 'pyramid.gcode.3mf', estimatedDuration: 3_900_000, facts: { process: 'fff', layers: 125 } };
const propose = {
  action: 'propose',
  targetFile: 'main.scad',
  requestId: 'req-1',
  expected: { manifestRevision: 'rev-1' },
  pressure: 'final',
  operation: { kind: 'native-value', group: 'Default', pointer: '/height', value: 900 },
};

const fixtures: readonly Fixture[] = [
  errored('read error', { type: 'tool-read_file', input: { targetFile: 'lid.scad' } }, notFound),
  errored('read stopped', { type: 'tool-read_file', input: { targetFile: 'lid.scad' } }, stopped),
  errored('grep error', { type: 'tool-grep', input: { pattern: 'wall' } }, notFound),
  errored('glob error', { type: 'tool-glob_search', input: { pattern: '*.scad' } }, notFound),
  errored('list error', { type: 'tool-list_directory', input: { path: 'enclosure' } }, notFound),
  errored('task list error', { type: 'tool-update_todos', input: {} }, notFound),
  errored('shell envelope error', { type: 'tool-shell', input: { command: 'npm test' } }, notFound),
  settled(
    'render error verdict',
    { type: 'tool-evaluate_model', input: { targetFile: 'main.scad' } },
    { status: 'error' },
  ),
  settled('render ready', { type: 'tool-evaluate_model', input: { targetFile: 'main.scad' } }, { status: 'ready' }),
  settled(
    'test failed requirement',
    { type: 'tool-test_model', input: {} },
    {
      passes: [],
      failures: [
        { id: 'r1', requirement: 'wall', reason: 'Too thin.', suggestion: 'Thicken it.', targetFile: 'main.scad' },
      ],
      passed: 2,
      total: 3,
    },
  ),
  settled('test passed', { type: 'tool-test_model', input: {} }, { passes: [], failures: [], passed: 3, total: 3 }),
  settled('browse unread', { type: 'tool-web_browser', input: { urls: ['https://example.com'] } }, [
    { url: 'https://example.com', content: `${browseFailurePrefix} HTTP 404 Not Found.` },
  ]),
  settled('browse read', { type: 'tool-web_browser', input: { urls: ['https://example.com'] } }, [
    { url: 'https://example.com', content: '# Example\nText.' },
  ]),
  settled(
    'parameter change rejected',
    { type: 'tool-apply_parameter_operation', input: propose },
    { outcome: { status: 'rejected', requestId: 'req-1', code: 'OUT_OF_RANGE', message: 'Too tall.' } },
  ),
  settled(
    'parameter change committed',
    { type: 'tool-apply_parameter_operation', input: propose },
    { outcome: { status: 'committed', requestId: 'req-1', revision: { manifestRevision: 'rev-2' }, write: 'applied' } },
  ),
  settled(
    'parameter read unresolved',
    { type: 'tool-get_parameters', input: { targetFile: 'main.scad' } },
    {
      status: 'unresolved',
      diagnostics: [
        {
          code: 'INVALID_RECORD',
          message: 'The saved parameter values could not be read.',
          severity: 'error',
          resource: 'main.scad.params.json',
          schemaPointer: '',
        },
      ],
    },
  ),
  settled(
    'job rejected',
    { type: 'tool-request_job', input: { machineId: 'workshop-x1c', targetFile: 'main.scad' } },
    job('rejected'),
  ),
  settled(
    'job failed',
    { type: 'tool-request_job', input: { machineId: 'workshop-x1c', targetFile: 'main.scad' } },
    job('failed'),
  ),
  settled(
    'job started',
    { type: 'tool-request_job', input: { machineId: 'workshop-x1c', targetFile: 'main.scad' } },
    job('started'),
  ),
  settled(
    'check refused',
    { type: 'tool-check_job', input: { machineId: 'workshop-x1c', targetFile: 'main.scad' } },
    { status: 'refused', message: 'Workshop X1C refused the program: The model is too tall. (TOO_TALL)' },
  ),
  settled(
    'check ready',
    { type: 'tool-check_job', input: { machineId: 'workshop-x1c', targetFile: 'main.scad' } },
    { status: 'ready', simulated: false, program },
  ),
  settled(
    'machine action rejected',
    {
      type: 'tool-machine_action',
      input: { componentId: 'chamber-light', action: 'switch.set', parameters: { on: true } },
    },
    { status: 'rejected', message: 'Workshop X1C refused it.' },
  ),
  settled(
    'machine action done',
    {
      type: 'tool-machine_action',
      input: { componentId: 'chamber-light', action: 'switch.set', parameters: { on: true } },
    },
    { status: 'done', message: 'Workshop X1C shows it done.' },
  ),
  settled(
    'stop rejected',
    { type: 'tool-stop_machine', input: { machineId: 'workshop-x1c' } },
    { status: 'rejected', code: 'MACHINE_OFFLINE', message: 'Workshop X1C refused the stop: offline.' },
  ),
  settled(
    'command exited 2',
    { type: 'tool-shell', input: { command: 'npm test' } },
    { status: 'completed', exitCode: 2, stdout: { text: '' }, stderr: { text: 'boom' } },
  ),
  settled(
    'command passed',
    { type: 'tool-shell', input: { command: 'npm test' } },
    { status: 'completed', exitCode: 0, stdout: { text: 'ok' }, stderr: { text: '' } },
  ),
  fixture('mcp error', {
    type: 'dynamic-tool',
    toolName: 'mcp__github__create_issue',
    state: 'output-available',
    input: {},
    output: { result: { isError: true, content: [{ type: 'text', text: 'Bad credentials' }] } },
    toolMetadata: { tau: { nativeName: 'mcp__github__create_issue', origin: 'external' } },
  }),
];

/** The card the seam mounts for a part. */
function Row({ part }: { readonly part: MyMessagePart }): ReactNode {
  if (part.type === 'dynamic-tool') {
    const Renderer = dynamicToolPartRenderer;
    // oxlint-disable-next-line typescript/consistent-type-assertions -- the fixture stands in for an admitted part.
    return <Renderer part={part as Parameters<typeof Renderer>[0]['part']} />;
  }
  const name = part.type.slice('tool-'.length) as keyof typeof toolPartRenderers;
  // oxlint-disable-next-line typescript/consistent-type-assertions -- one renderer per name; the fixture matches it.
  const Renderer = toolPartRenderers[name] as (props: { readonly part: unknown }) => ReactNode;
  return <Renderer part={part} />;
}

describe('tone and count are one fact (R4)', () => {
  it.each(fixtures.map(({ name, part }) => [name, part] as const))('%s', async (_name, part) => {
    render(
      <ChatActivityGroup summary='Steps' isSettled>
        <ChatActivityRow>
          <Row part={part} />
        </ChatActivityRow>
      </ChatActivityGroup>,
    );
    await userEvent.click(screen.getByRole('button', { name: /^Steps/u }));

    const row = document.querySelector('[data-slot="activity-row"]');
    expect(row).not.toBeNull();
    expect(row!.querySelector('[data-tone="error"]') !== null).toBe(failedOutcomeOf(part));
  });

  it('covers failed and settled steps alike', () => {
    expect(fixtures.filter(({ part }) => failedOutcomeOf(part)).length).toBeGreaterThan(10);
    expect(fixtures.filter(({ part }) => !failedOutcomeOf(part)).length).toBeGreaterThan(8);
  });
});
