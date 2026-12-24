// @vitest-environment jsdom
import type { WorkbenchViewId } from '@taucad/workbench';
import { act, cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ToolInvocation } from '@taucad/chat';
import type { toolName } from '@taucad/chat/constants';
import { workbenchPaths, workbenchViewIdSchema } from '@taucad/workbench';
import type {
  WorkbenchLayoutController,
  WorkbenchLayoutSnapshot,
} from '#routes/w.$workspace.$project/workbench-layout-controller.js';
import { ChatMessageToolArrangeWorkbench } from '#routes/w.$workspace.$project/chat-message-tool-arrange-workbench.js';
import { admittedForTest } from '#routes/w.$workspace.$project/admitted-part.test-utils.js';
import { contentDigestSchema } from '@taucad/cache-core';
import type { ContentDigest } from '@taucad/cache-core';

const controller = vi.hoisted(() => ({
  snapshot: vi.fn(),
  subscribe: vi.fn(),
  restorePreviousArrangement: vi.fn<WorkbenchLayoutController['restorePreviousArrangement']>(),
  requestViewerFile: vi.fn<(entryPath: string) => void>(),
}));
const openPanel = vi.hoisted(() => vi.fn<(panel: string) => void>());
vi.mock('#routes/w.$workspace.$project/project-workspace-context.js', () => ({
  useWorkbenchLayoutController: () => controller,
  useProjectWorkspace: () => ({ openPanel, layoutController: controller }),
}));
let appliedWorkbenchRevisions = new Map<string, ContentDigest>();
let appliedEntryRevisions = new Map<string, ContentDigest>();
const editorRef = vi.hoisted(() => ({ send: vi.fn<(event: unknown) => void>() }));
vi.mock('#hooks/use-project.js', () => ({
  useProject: () => ({ appliedWorkbenchRevisions, appliedEntryRevisions, editorRef }),
}));
let isMobile = false;
vi.mock('@taucad/ui/hooks/use-mobile', () => ({ useIsMobile: () => isMobile }));

type Invocation = ToolInvocation<typeof toolName.arrangeWorkbench>;
const digest = contentDigestSchema.parse(`sha256:${'a'.repeat(64)}`);
const viewDigest = contentDigestSchema.parse(`sha256:${'b'.repeat(64)}`);
const entriesDigest = contentDigestSchema.parse(`sha256:${'c'.repeat(64)}`);
const output: Extract<Invocation, { state: 'output-available' }> = {
  toolCallId: 'arrange-1',
  state: 'output-available',
  input: { open: [{ kind: 'view', view: workbenchViewIdSchema.parse('iso') }] },
  output: {
    status: 'written',
    revisions: [{ path: '.tau/workbench/layout.json', digest, previousDigest: 'missing' }],
    visible: [
      { kind: 'view', view: workbenchViewIdSchema.parse('iso') },
      { kind: 'file', path: 'docs/review.md' },
    ],
  },
};
const layout: WorkbenchLayoutSnapshot['layout'] = {
  version: 1,
  lanes: { chat: true, workbench: true },
  viewer: { kind: 'group', tabs: [{ kind: 'view', view: workbenchViewIdSchema.parse('iso') }] },
  workbench: { kind: 'group', tabs: [{ kind: 'file', path: 'docs/review.md' }] },
};

const restoreButton = (): HTMLElement => screen.getByRole('button', { name: 'Restore previous layout' });
/** Open the card's row, so its grid and Restore button are in the page. */
const openCard = async (): Promise<void> => {
  await userEvent.click(screen.getByRole('button', { name: /^(?:Arranged|Unchanged)/u }));
};
/** The words that describe the Restore button, as assistive technology reads them. */
const restoreReason = (): string | undefined => {
  const id = restoreButton().getAttribute('aria-describedby');
  return id === null ? undefined : (document.querySelector(`[id="${id}"]`)?.textContent ?? undefined);
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  appliedWorkbenchRevisions = new Map();
  appliedEntryRevisions = new Map();
  isMobile = false;
});

describe('ChatMessageToolArrangeWorkbench', () => {
  it('should hide routine details until the compact row is expanded', async () => {
    controller.snapshot.mockReturnValue(undefined);
    controller.subscribe.mockReturnValue(() => undefined);
    render(<ChatMessageToolArrangeWorkbench part={admittedForTest(admittedForTest(output))} />);
    const header = screen.getByRole('button', { name: 'Arranged 1 view, 1 file' });
    expect(header).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: 'Restore previous layout' })).not.toBeInTheDocument();
    await userEvent.click(header);
    /* The arrangement reads as a grid of what it shows, never as its request's JSON. */
    expect(document.querySelectorAll('[data-slot="layout-tile"]')).toHaveLength(2);
    expect(screen.getByText('review.md')).toBeVisible();
    expect(screen.queryByText(/"open"/u)).not.toBeInTheDocument();
    expect(screen.queryByText(/Adoption|records were written/u)).not.toBeInTheDocument();
    expect(restoreButton()).toHaveAttribute('aria-disabled', 'true');
    /* The reason is text beside the button, for touch as for keyboard, and not part of its name. */
    expect(screen.getByText('This page hasn’t shown this arrangement yet.')).toBeVisible();
    expect(restoreReason()).toBe('This page hasn’t shown this arrangement yet.');
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('should preserve disclosure and focus while adoption and refusal update', async () => {
    let current: WorkbenchLayoutSnapshot | undefined;
    let listener: (() => void) | undefined;
    controller.snapshot.mockImplementation(() => current);
    controller.subscribe.mockImplementation((next: () => void) => {
      listener = next;
      return () => {
        listener = undefined;
      };
    });
    const rendered = render(
      <ChatMessageToolArrangeWorkbench
        part={admittedForTest(
          admittedForTest({ toolCallId: output.toolCallId, state: 'input-available', input: output.input }),
        )}
      />,
    );
    const header = screen.getByRole('button', { name: 'Arranging workbench' });
    header.focus();
    await userEvent.keyboard('{Enter}');
    expect(header).toHaveAttribute('aria-expanded', 'true');
    rendered.rerender(<ChatMessageToolArrangeWorkbench part={admittedForTest(admittedForTest(output))} />);
    expect(header).toHaveAttribute('aria-expanded', 'true');
    expect(header).toHaveFocus();
    expect(restoreButton()).toHaveAttribute('aria-disabled', 'true');
    act(() => {
      current = { layout, layoutDigest: digest, refused: [], restoreTarget: 'prior' };
      listener?.();
    });
    expect(restoreButton()).toHaveAttribute('aria-disabled', 'true');
    // Written but not yet shown is not a changed layout; the button keeps focus, so its reason reaches the keyboard.
    act(() => {
      restoreButton().focus();
    });
    expect(restoreButton()).toHaveFocus();
    expect(restoreReason()).toBe('This page hasn’t shown this arrangement yet.');
    await userEvent.click(restoreButton());
    expect(controller.restorePreviousArrangement).not.toHaveBeenCalled();
    act(() => {
      restoreButton().blur();
      header.focus();
    });
    // The layout acknowledges the digest once its adapters show it (A8b: the snapshot carries it).
    act(() => {
      current = { layout, layoutDigest: digest, appliedDigest: digest, refused: [], restoreTarget: 'prior' };
      listener?.();
    });
    expect(restoreButton()).toHaveAttribute('aria-disabled', 'false');
    expect(restoreButton()).not.toHaveAttribute('aria-describedby');
    act(() => {
      current = {
        layout,
        layoutDigest: digest,
        appliedDigest: digest,
        refused: [{ tab: { kind: 'pane', pane: 'kernel' }, reason: 'debug-only' }],
      };
      listener?.();
    });
    await userEvent.keyboard(' ');
    expect(header).toHaveAttribute('aria-expanded', 'false');
    /* What could not be shown is the header's outcome; its names wait in the body, and nothing is announced. */
    expect(header).toHaveAccessibleName('Arranged 1 view, 1 file · 1 not shown');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText(/Telemetry/u)).not.toBeInTheDocument();
    await userEvent.keyboard(' ');
    expect(screen.getByText('Telemetry can’t be shown while debug mode is off.')).toBeVisible();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('should keep a restore receipt in the body and disable an immediate toggle', async () => {
    const shown: WorkbenchLayoutSnapshot = {
      layout,
      layoutDigest: digest,
      appliedDigest: digest,
      refused: [],
      restoreTarget: 'prior',
    };
    const unknown: WorkbenchLayoutSnapshot = { ...shown, appliedDigest: undefined };
    let current = shown;
    controller.snapshot.mockImplementation(() => current);
    controller.subscribe.mockReturnValue(() => undefined);
    const gate = Promise.withResolvers<boolean>();
    controller.restorePreviousArrangement.mockReturnValue(gate.promise);
    const rendered = render(<ChatMessageToolArrangeWorkbench part={admittedForTest(admittedForTest(output))} />);
    const header = screen.getByRole('button', { name: /Arranged/u });
    await userEvent.click(header);
    const restore = screen.getByRole('button', { name: 'Restore previous layout' });
    await userEvent.dblClick(restore);
    expect(controller.restorePreviousArrangement).toHaveBeenCalledOnce();
    const [submitted] = controller.restorePreviousArrangement.mock.calls[0]!;
    expect(submitted.layoutDigest).toBe(digest);
    expect(submitted.target).toBe('prior');
    expect(submitted.eligible()).toBe(true);
    current = unknown;
    rendered.rerender(<ChatMessageToolArrangeWorkbench part={admittedForTest(admittedForTest(output))} />);
    expect(submitted.eligible()).toBe(false);
    current = shown;
    rendered.rerender(<ChatMessageToolArrangeWorkbench part={admittedForTest(admittedForTest(output))} />);
    expect(restore).toHaveAttribute('aria-busy', 'true');
    await userEvent.click(header);
    await act(async () => {
      gate.resolve(true);
    });
    /* Folded, nothing of the card shows outside its disclosure. */
    expect(screen.queryByText('Restored the previous layout.')).not.toBeInTheDocument();
    await userEvent.click(header);
    expect(screen.getByRole('status')).toHaveTextContent('Restored the previous layout.');
    expect(restoreButton()).toHaveAttribute('aria-disabled', 'true');
    expect(restoreReason()).toBe('Restored the previous layout.');
  });

  it('should render safe empty and unchanged summaries without inferring adoption', () => {
    controller.snapshot.mockReturnValue(undefined);
    controller.subscribe.mockReturnValue(() => undefined);
    const part = {
      ...output,
      output: {
        ...output.output,
        visible: [],
        revisions: [{ path: workbenchPaths.layout, digest, previousDigest: digest }],
      },
    };
    const rendered = render(<ChatMessageToolArrangeWorkbench part={admittedForTest(admittedForTest(part))} />);
    expect(screen.getByRole('button')).toHaveTextContent('Unchanged workbench');
    rendered.rerender(
      <ChatMessageToolArrangeWorkbench
        part={admittedForTest(
          admittedForTest({ ...part, output: { ...part.output, revisions: output.output.revisions } }),
        )}
      />,
    );
    expect(screen.getByRole('button')).toHaveTextContent('Arranged workbench');
  });

  it.each(['approval-requested', 'approval-responded', 'output-denied'] as const)(
    'should present %s without duplicate approval controls',
    (state) => {
      controller.snapshot.mockReturnValue(undefined);
      controller.subscribe.mockReturnValue(() => undefined);
      render(
        <ChatMessageToolArrangeWorkbench
          part={admittedForTest(
            state === 'approval-requested'
              ? { toolCallId: 'approval', input: output.input, state, approval: { id: 'a' } }
              : { toolCallId: 'approval', input: output.input, state, approval: { id: 'a', approved: false } },
          )}
        />,
      );
      expect(screen.queryByRole('button', { name: /Approve/u })).not.toBeInTheDocument();
      expect(screen.getByRole('button')).toHaveTextContent(
        state === 'output-denied' ? 'Denied' : state === 'approval-requested' ? 'Awaiting approval' : 'Awaiting result',
      );
    },
  );

  it('waits for both a view and an entry owner even when the layout digest is unchanged', async () => {
    controller.snapshot.mockReturnValue({
      layout,
      layoutDigest: digest,
      appliedDigest: digest,
      refused: [],
      restoreTarget: 'prior',
    });
    controller.subscribe.mockReturnValue(() => undefined);
    const part: Extract<Invocation, { state: 'output-available' }> = {
      ...output,
      input: {
        views: [{ id: workbenchViewIdSchema.parse('iso'), name: 'Review' }],
        entries: [
          { path: 'model/main.ts', renderTimeout: 15_000 },
          { path: 'model/other.ts', renderTimeout: 30_000 },
        ],
      },
      output: {
        ...output.output,
        revisions: [
          { path: workbenchPaths.view('iso'), digest: viewDigest, previousDigest: 'missing' },
          { path: workbenchPaths.entries, digest: entriesDigest, previousDigest: 'missing' },
          { path: workbenchPaths.layout, digest, previousDigest: digest },
        ],
      },
    };
    const rendered = render(<ChatMessageToolArrangeWorkbench part={admittedForTest(admittedForTest(part))} />);
    await openCard();
    expect(restoreButton()).toHaveAttribute('aria-disabled', 'true');

    appliedEntryRevisions = new Map([['model/main.ts', entriesDigest]]);
    rendered.rerender(<ChatMessageToolArrangeWorkbench part={admittedForTest(admittedForTest(part))} />);
    expect(restoreButton()).toHaveAttribute('aria-disabled', 'true');

    appliedEntryRevisions = new Map([
      ['model/main.ts', entriesDigest],
      ['model/other.ts', entriesDigest],
    ]);
    rendered.rerender(<ChatMessageToolArrangeWorkbench part={admittedForTest(admittedForTest(part))} />);
    expect(restoreButton()).toHaveAttribute('aria-disabled', 'true');

    appliedWorkbenchRevisions = new Map([[workbenchPaths.view('iso'), entriesDigest]]);
    rendered.rerender(<ChatMessageToolArrangeWorkbench part={admittedForTest(admittedForTest(part))} />);
    expect(restoreButton()).toHaveAttribute('aria-disabled', 'true');

    appliedWorkbenchRevisions = new Map([[workbenchPaths.view('iso'), viewDigest]]);
    rendered.rerender(<ChatMessageToolArrangeWorkbench part={admittedForTest(admittedForTest(part))} />);
    expect(restoreButton()).toHaveAttribute('aria-disabled', 'false');

    appliedEntryRevisions = new Map([
      ['model/main.ts', viewDigest],
      ['model/other.ts', entriesDigest],
    ]);
    rendered.rerender(<ChatMessageToolArrangeWorkbench part={admittedForTest(admittedForTest(part))} />);
    expect(restoreButton()).toHaveAttribute('aria-disabled', 'true');

    appliedEntryRevisions = new Map([
      ['model/main.ts', entriesDigest],
      ['model/other.ts', entriesDigest],
    ]);
    rendered.rerender(<ChatMessageToolArrangeWorkbench part={admittedForTest(admittedForTest(part))} />);
    expect(restoreButton()).toHaveAttribute('aria-disabled', 'false');
  });

  it('waits for the matching acknowledged layout and a removed view to leave that layout', async () => {
    const closedDigest = contentDigestSchema.parse(`sha256:${'d'.repeat(64)}`);
    const closedLayout: WorkbenchLayoutSnapshot['layout'] = { ...layout, viewer: { kind: 'group', tabs: [] } };
    const part: Extract<Invocation, { state: 'output-available' }> = {
      ...output,
      output: {
        ...output.output,
        revisions: [
          { path: workbenchPaths.view('iso'), digest: 'missing', previousDigest: viewDigest },
          { path: workbenchPaths.layout, digest: closedDigest, previousDigest: digest },
        ],
        visible: [{ kind: 'file', path: 'docs/review.md' }],
      },
    };
    controller.subscribe.mockReturnValue(() => undefined);
    controller.snapshot.mockReturnValue({
      layout,
      layoutDigest: closedDigest,
      appliedDigest: digest,
      refused: [],
      restoreTarget: 'prior',
    });
    const rendered = render(<ChatMessageToolArrangeWorkbench part={admittedForTest(admittedForTest(part))} />);
    await openCard();
    expect(restoreButton()).toHaveAttribute('aria-disabled', 'true');

    controller.snapshot.mockReturnValue({
      layout,
      layoutDigest: closedDigest,
      appliedDigest: closedDigest,
      refused: [],
      restoreTarget: 'prior',
    });
    rendered.rerender(<ChatMessageToolArrangeWorkbench part={admittedForTest(admittedForTest(part))} />);
    expect(restoreButton()).toHaveAttribute('aria-disabled', 'true');

    controller.snapshot.mockReturnValue({
      layout: closedLayout,
      layoutDigest: closedDigest,
      appliedDigest: closedDigest,
      refused: [],
      restoreTarget: 'prior',
    });
    rendered.rerender(<ChatMessageToolArrangeWorkbench part={admittedForTest(admittedForTest(part))} />);
    expect(restoreButton()).toHaveAttribute('aria-disabled', 'false');
  });

  it.each([
    [
      'VALIDATION_ERROR',
      'VALIDATION_ERROR exact refusal',
      'The arrangement that was asked for wasn’t valid. Nothing changed.',
    ],
    ['FILE_NOT_FOUND', 'not found', 'A file in the arrangement doesn’t exist.'],
    [
      'RECORD_CONFLICT',
      'RECORD_CONFLICT exact refusal',
      'The workbench changed while it was being arranged. Part of the arrangement may already be in place.',
    ],
    [
      'INVALID_RECORD',
      'INVALID_RECORD exact refusal',
      'A saved workbench record couldn’t be read, so it was left as it was.',
    ],
    [
      'CLIENT_DISCONNECTED',
      'connection lost',
      'It isn’t clear whether the arrangement was applied. Part of it may already be in place.',
    ],
    [
      'TOOL_EXECUTION_TIMEOUT',
      'timed out',
      'It isn’t clear whether the arrangement was applied. Part of it may already be in place.',
    ],
    [
      'TOOL_OUTPUT_VALIDATION_FAILED',
      'unreadable result',
      'It isn’t clear whether the arrangement was applied. Part of it may already be in place.',
    ],
  ] as const)('says a %s failure as a failed arrangement, in the person’s words', async (code, reason, explanation) => {
    controller.snapshot.mockReturnValue(undefined);
    controller.subscribe.mockReturnValue(() => undefined);
    render(
      <ChatMessageToolArrangeWorkbench
        part={admittedForTest({
          toolCallId: output.toolCallId,
          input: output.input,
          state: 'output-error',
          errorText: JSON.stringify({ errorCode: code, message: `${code} exact refusal`, validationErrors: [] }),
        })}
      />,
    );
    const header = screen.getByRole('button');
    expect(header).toHaveTextContent(`Couldn’t arrange the workbench · ${reason}`);
    expect(document.querySelector('[data-tone="error"]')).not.toBeNull();
    /* The advice is the card's, inside its disclosure: nothing shows folded, and nothing is announced. */
    expect(screen.queryByText(explanation)).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await userEvent.click(header);
    expect(screen.getByText(explanation)).toBeVisible();
    expect(screen.queryByText(/before retrying|"errorCode"/u)).not.toBeInTheDocument();
  });

  it('says a stopped arrangement as a stop, not a failure', async () => {
    controller.snapshot.mockReturnValue(undefined);
    controller.subscribe.mockReturnValue(() => undefined);
    render(
      <ChatMessageToolArrangeWorkbench
        part={admittedForTest({
          toolCallId: output.toolCallId,
          input: output.input,
          state: 'output-error',
          errorText: JSON.stringify({ errorCode: 'USER_INTERRUPTED', message: 'Stopped.', validationErrors: [] }),
        })}
      />,
    );
    const header = screen.getByRole('button');
    expect(header).toHaveTextContent('Stopped · arrange the workbench');
    expect(document.querySelector('[data-tone="error"]')).toBeNull();
    await userEvent.click(header);
    expect(screen.getByText('You stopped the reply before this step finished.')).toBeVisible();
  });

  it('keeps a reloaded transcript silent: no alert and no status for a failed or a restored arrangement', () => {
    controller.snapshot.mockReturnValue({ layout, layoutDigest: digest, appliedDigest: digest, refused: [] });
    controller.subscribe.mockReturnValue(() => undefined);
    const { container } = render(
      <>
        <ChatMessageToolArrangeWorkbench
          part={admittedForTest({
            toolCallId: 'failed',
            input: output.input,
            state: 'output-error',
            errorText: JSON.stringify({ errorCode: 'RECORD_CONFLICT', message: 'Conflict.', validationErrors: [] }),
          })}
        />
        <ChatMessageToolArrangeWorkbench
          part={admittedForTest(
            admittedForTest({
              ...output,
              output: {
                ...output.output,
                revisions: [{ path: workbenchPaths.layout, digest: viewDigest, previousDigest: digest }],
              },
            }),
          )}
        />
      </>,
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(container.textContent).toBe('Couldn’t arrange the workbench · ConflictArranged 1 view, 1 file');
  });

  it.each(['false', 'reject'] as const)('reports a %s Restore outcome and enables retry', async (outcome) => {
    controller.snapshot.mockReturnValue({
      layout,
      layoutDigest: digest,
      appliedDigest: digest,
      refused: [],
      restoreTarget: 'prior',
    });
    controller.subscribe.mockReturnValue(() => undefined);
    if (outcome === 'false') {
      controller.restorePreviousArrangement.mockResolvedValue(false);
    } else {
      controller.restorePreviousArrangement.mockRejectedValue(new Error('storage offline'));
    }
    render(<ChatMessageToolArrangeWorkbench part={admittedForTest(admittedForTest(output))} />);
    await userEvent.click(screen.getByRole('button', { name: /Arranged/u }));
    const restore = screen.getByRole('button', { name: 'Restore previous layout' });
    await userEvent.click(restore);
    expect(await screen.findByRole('alert')).toHaveTextContent('The previous layout could not be restored.');
    expect(restore).toHaveAttribute('aria-disabled', 'false');
  });

  it('draws a requested split as tiles placed and named as the lane will show them', async () => {
    controller.snapshot.mockReturnValue(undefined);
    controller.subscribe.mockReturnValue(() => undefined);
    const group = (view: string): { kind: 'group'; tabs: Array<{ kind: 'view'; view: WorkbenchViewId }> } => ({
      kind: 'group',
      tabs: [{ kind: 'view', view: workbenchViewIdSchema.parse(view) }],
    });
    const part: Extract<Invocation, { state: 'output-available' }> = {
      ...output,
      input: {
        views: [
          { id: workbenchViewIdSchema.parse('chair-profile'), name: 'Chair profile', entryPath: 'models/chair.ts' },
        ],
        viewer: {
          kind: 'split',
          direction: 'column',
          children: [
            { kind: 'split', direction: 'row', children: [group('v-c474914e'), group('floor-plan')] },
            { kind: 'split', direction: 'row', size: 2, children: [group('reading-chair'), group('chair-profile')] },
          ],
        },
      },
    };
    render(<ChatMessageToolArrangeWorkbench part={admittedForTest(admittedForTest(part))} />);
    await openCard();
    const [viewerGrid, workbenchGrid] = document.querySelectorAll('[data-slot="layout-grid"]');
    const tiles = [...viewerGrid!.querySelectorAll('[data-slot="layout-tile"]')].map((tile) => tile.textContent);
    // The workbench lane was left as it is, so its grid draws the tab the result shows there.
    expect(screen.getByText('Viewer')).toBeVisible();
    expect(workbenchGrid).toHaveTextContent('review.md');
    // A generated id has no words to show; a word id reads as words; a sent name and file read as sent.
    expect(tiles).toEqual(['View', 'Floor plan', 'Reading chair', 'Chair profilechair.ts']);
    const outer = document.querySelector('[data-slot="layout-grid"] > [data-slot="layout-split"]');
    expect(outer).toHaveAttribute('data-direction', 'column');
    const rows = outer!.querySelectorAll(':scope > div');
    // Sizes are relative weights, normalised so the split is filled whatever they sum to.
    const grows = [...rows].map((row) => Number((row as HTMLElement).style.flexGrow));
    expect(grows[0]).toBeCloseTo(1 / 3);
    expect(grows[1]).toBeCloseTo(2 / 3);
  });

  it('draws only what has fully arrived while the call streams', async () => {
    controller.snapshot.mockReturnValue(undefined);
    controller.subscribe.mockReturnValue(() => undefined);
    render(
      <ChatMessageToolArrangeWorkbench
        part={admittedForTest(
          admittedForTest({
            toolCallId: 'streaming',
            state: 'input-streaming',
            input: { viewer: { kind: 'split', direction: 'row', children: [{ kind: 'group' }] } },
          } as unknown as Invocation),
        )}
      />,
    );
    /* Nothing has arrived to draw, so the pending row promises nothing: no button and no chevron. */
    expect(screen.getByText('Arranging').parentElement).toHaveTextContent('Arranging workbench');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(document.querySelector('[data-slot="layout-grid"]')).toBeNull();
  });

  describe('on a phone', () => {
    const phonePart: Extract<Invocation, { state: 'output-available' }> = {
      ...output,
      input: {
        views: [
          { id: workbenchViewIdSchema.parse('chair-profile'), name: 'Chair profile', entryPath: 'models/chair.ts' },
        ],
        viewer: {
          kind: 'split',
          direction: 'row',
          children: [
            { kind: 'group', tabs: [{ kind: 'view', view: workbenchViewIdSchema.parse('chair-profile') }] },
            { kind: 'group', tabs: [{ kind: 'view', view: workbenchViewIdSchema.parse('chair-profile') }] },
          ],
        },
        workbench: {
          kind: 'split',
          direction: 'row',
          children: [
            { kind: 'group', tabs: [{ kind: 'pane', pane: 'parameters' }] },
            { kind: 'group', tabs: [{ kind: 'file', path: 'docs/review.md' }] },
          ],
        },
      },
    };

    it('should list what was opened as rows, once each, with no layout diagram', async () => {
      isMobile = true;
      controller.snapshot.mockReturnValue(undefined);
      controller.subscribe.mockReturnValue(() => undefined);
      render(<ChatMessageToolArrangeWorkbench part={admittedForTest(admittedForTest(phonePart))} />);
      await openCard();

      expect(document.querySelector('[data-slot="layout-grid"]')).toBeNull();
      const opened = screen.getByRole('group', { name: 'Opened' });
      const rows = [...opened.querySelectorAll('button')].map((row) => row.textContent);
      expect(rows).toEqual(['Chair profilechair.ts', 'Parameters', 'review.md']);
    });

    it('should open each surface from its row', async () => {
      isMobile = true;
      controller.snapshot.mockReturnValue(undefined);
      controller.subscribe.mockReturnValue(() => undefined);
      render(<ChatMessageToolArrangeWorkbench part={admittedForTest(admittedForTest(phonePart))} />);
      await openCard();

      await userEvent.click(screen.getByRole('button', { name: 'Parameters' }));
      expect(openPanel).toHaveBeenCalledWith('parameters');

      await userEvent.click(screen.getByRole('button', { name: 'review.md' }));
      expect(editorRef.send).toHaveBeenCalledWith({ type: 'openFile', path: 'docs/review.md', source: 'user' });

      await userEvent.click(screen.getByRole('button', { name: /^Chair profile/u }));
      expect(controller.requestViewerFile).toHaveBeenCalledWith('models/chair.ts');
      expect(editorRef.send).toHaveBeenLastCalledWith({
        type: 'setPanelState',
        panelState: { mobileActiveTab: 'viewer' },
      });
    });

    it('should keep the layout diagram from md up', async () => {
      controller.snapshot.mockReturnValue(undefined);
      controller.subscribe.mockReturnValue(() => undefined);
      render(<ChatMessageToolArrangeWorkbench part={admittedForTest(admittedForTest(phonePart))} />);
      await openCard();

      expect(document.querySelectorAll('[data-slot="layout-grid"]')).toHaveLength(2);
      expect(screen.queryByRole('group', { name: 'Opened' })).toBeNull();
    });
  });
});
