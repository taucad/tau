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
/* What the export row reads to download and export again; the row's controls are what the X10 gate looks at. */
vi.mock('#hooks/use-project.js', () => ({
  useProject: () => ({ geometryUnits: new Map(), projectRef: { send: vi.fn(), getSnapshot: vi.fn() } }),
}));
vi.mock('#hooks/use-file-manager.js', () => ({
  useFileManager: () => ({ readRawBytes: vi.fn() }),
  /* The delivery card stats its files on mount; with no manager it shows each file as sent. */
  useOptionalFileManager: () => undefined,
}));
vi.mock('#hooks/use-analytics.js', () => ({ useAnalytics: () => ({ capture: vi.fn() }) }));
vi.mock('#routes/w.$workspace.$project/project-workspace-context.js', () => ({
  useProjectWorkspace: () => ({ openPanel: vi.fn() }),
}));
vi.mock('@taucad/files-ui/components/files/use-export-to-disk', () => ({
  useExportToDisk: () => ({ exportToDisk: vi.fn(), isExporting: false }),
}));

/*
 * Blueprint R4: a row draws the error tone if and only if its step counts in "· N failed". Each fixture renders through
 * the seam's renderer map inside a settled activity group, as the transcript draws it, and the row's
 * `[data-tone='error']` must agree with `failedOutcomeOf`.
 *
 * The same fixtures hold the row-rhythm gate (X10, R15): a control in a header's `actions` is a `ChatToolRowAction`
 * (`data-row-action`), and no card's root carries a block margin, because the answer's stack owns the space between
 * blocks.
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

const sendFiles = (paths: readonly string[]): Step => ({
  type: 'tool-send_files',
  input: { caption: 'Bracket, ready to print', files: paths.map((path) => ({ path })) },
});
const exportStl = { type: 'tool-export_model', input: { targetFile: 'bracket.ts', to: 'stl' } } as const;
const bracketStl = {
  name: 'bracket.stl',
  artifactPath: '.tau/artifacts/call-1__bracket-stl/bracket.stl',
  mimeType: 'model/stl',
  byteLength: 48_000,
};

const fixtures: readonly Fixture[] = [
  errored('read error', { type: 'tool-read_file', input: { targetFile: 'lid.scad' } }, notFound),
  errored('read stopped', { type: 'tool-read_file', input: { targetFile: 'lid.scad' } }, stopped),
  errored('grep error', { type: 'tool-grep', input: { pattern: 'wall' } }, notFound),
  errored('glob error', { type: 'tool-glob_search', input: { pattern: '*.scad' } }, notFound),
  errored('list error', { type: 'tool-list_directory', input: { path: 'enclosure' } }, notFound),
  errored('task list error', { type: 'tool-update_todos', input: {} }, notFound),
  errored('shell envelope error', { type: 'tool-shell', input: { command: 'npm test' } }, notFound),
  errored('shell plain error', { type: 'tool-shell', input: { command: 'npm test' } }, 'spawn npm ENOENT'),
  settled(
    'install refused',
    { type: 'tool-install_packages', input: { add: { 'simplex-noise': '^9.0.0' } } },
    {
      manifestChanged: false,
      lockChanged: false,
      packages: [],
      issues: [{ code: 'no-matching-version', name: 'simplex-noise', message: 'No version of simplex-noise matches.' }],
    },
  ),
  settled(
    'install added',
    { type: 'tool-install_packages', input: { add: { 'simplex-noise': '^4.0.0' } } },
    {
      manifestChanged: true,
      lockChanged: true,
      packages: [{ name: 'simplex-noise', version: '4.0.3' }],
      issues: [],
    },
  ),
  settled(
    'export with warnings',
    { type: 'tool-export_model', input: { targetFile: 'main.tsx', to: 'netlist' } },
    {
      to: 'netlist',
      exportId: 'netlist',
      files: [
        { name: 'netlist.txt', artifactPath: '.tau/artifacts/netlist.txt', mimeType: 'text/plain', byteLength: 1024 },
      ],
      warnings: [{ code: 'UNKNOWN', severity: 'warning', message: 'Port pin1 on LED1 is missing a trace' }],
    },
  ),
  settled('export', exportStl, { to: 'stl', exportId: 'stl', files: [bracketStl] }),
  errored('export error', exportStl, notFound),
  errored('export stopped', exportStl, stopped),
  errored(
    'send validation error',
    sendFiles(['parts']),
    JSON.stringify({
      success: false,
      errorCode: 'VALIDATION_ERROR',
      message: 'parts is a folder. Name its files or send an archive.',
    }),
  ),
  errored('send not found', sendFiles(['bracket.stl']), notFound),
  errored('send stopped', sendFiles(['bracket.stl']), stopped),
  settled('send one file', sendFiles([bracketStl.artifactPath]), {
    files: [{ path: bracketStl.artifactPath, name: 'bracket.stl', mimeType: 'model/stl', byteLength: 48_000 }],
  }),
  settled('send a set', sendFiles([bracketStl.artifactPath, 'notes/assembly.txt']), {
    files: [
      { path: bracketStl.artifactPath, name: 'bracket.stl', mimeType: 'model/stl', byteLength: 48_000 },
      { path: 'notes/assembly.txt', name: 'assembly.txt', mimeType: 'text/plain', byteLength: 900 },
    ],
  }),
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

  it('covers failed and settled steps alike, and a row with its own controls', () => {
    expect(fixtures.filter(({ part }) => failedOutcomeOf(part)).length).toBeGreaterThan(10);
    expect(fixtures.filter(({ part }) => !failedOutcomeOf(part)).length).toBeGreaterThan(8);
  });
});

/** A class that puts space outside a block's own box: the stack's gap is the only space between blocks (R15). */
const blockMargin = /(?:^|\s)-?m[ytb]-/u;

describe('the stack owns the space between blocks, and a row’s controls are its own (X10)', () => {
  it.each(fixtures.map(({ name, part }) => [name, part] as const))('%s', (_name, part) => {
    const { container } = render(<Row part={part} />);

    for (const control of container.querySelectorAll('[data-slot="tool-card-actions"] button')) {
      expect(control).toHaveAttribute('data-row-action');
    }
    const root = container.firstElementChild;
    expect(root).not.toBeNull();
    expect(root!.getAttribute('class') ?? '').not.toMatch(blockMargin);
  });

  it('keeps an export row bare until it is opened, then gives it one quiet Download (R5, R6)', async () => {
    for (const name of ['export', 'export with warnings']) {
      const { container, unmount } = render(<Row part={fixtures.find((each) => each.name === name)!.part} />);

      expect(container.querySelectorAll('[data-row-action]')).toHaveLength(0);
      // oxlint-disable-next-line no-await-in-loop -- one row at a time, each opened before it is read
      await userEvent.click(screen.getByRole('button', { name: /^Exported/u }));
      const controls = container.querySelectorAll('[data-row-action]');
      expect(controls).toHaveLength(1);
      expect(controls[0]).toHaveAccessibleName(/^Download /u);
      unmount();
    }
  });

  it('draws every Download of a delivery card as a row action, the set’s "Download all" first (D3)', () => {
    const downloadsOf = (container: HTMLElement): HTMLElement[] =>
      [...container.querySelectorAll<HTMLElement>('button')].filter((button) =>
        (button.getAttribute('aria-label') ?? '').startsWith('Download'),
      );

    const set = render(<Row part={fixtures.find(({ name }) => name === 'send a set')!.part} />);
    const setDownloads = downloadsOf(set.container);
    expect(setDownloads.map((button) => button.getAttribute('aria-label'))).toEqual([
      'Download all 2 files',
      'Download bracket.stl, 46.9 KB',
      'Download assembly.txt, 900 B',
    ]);
    for (const button of setDownloads) {
      expect(button).toHaveAttribute('data-row-action');
    }
    set.unmount();

    /* One file has no control of its own: its format is the control. */
    const one = render(<Row part={fixtures.find(({ name }) => name === 'send one file')!.part} />);
    const oneDownloads = downloadsOf(one.container);
    expect(oneDownloads.map((button) => button.getAttribute('aria-label'))).toEqual(['Download bracket.stl, 46.9 KB']);
    expect(oneDownloads[0]).toHaveAttribute('data-row-action');
  });
});
