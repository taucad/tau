// @vitest-environment jsdom
import { act, cleanup, render as renderElement, screen } from '@testing-library/react';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ToolInvocation } from '@taucad/chat';
import type { toolName } from '@taucad/chat/constants';
import { workbenchPaths } from '@taucad/workbench';
import type {
  WorkbenchLayoutController,
  WorkbenchLayoutSnapshot,
} from '#routes/w.$workspace.$project/workbench-layout-controller.js';
import { ChatMessageToolArrangeWorkbench } from '#routes/w.$workspace.$project/chat-message-tool-arrange-workbench.js';
import { admittedForTest } from '#routes/w.$workspace.$project/admitted-part.test-utils.js';

const controller = vi.hoisted(() => ({
  snapshot: vi.fn(),
  subscribe: vi.fn(),
  restorePreviousArrangement: vi.fn<WorkbenchLayoutController['restorePreviousArrangement']>(),
}));
vi.mock('#routes/w.$workspace.$project/project-workspace-context.js', () => ({
  useWorkbenchLayoutController: () => controller,
}));
let appliedWorkbenchRevisions = new Map<string, `sha256:${string}`>();
let appliedEntryRevisions = new Map<string, `sha256:${string}`>();
vi.mock('#hooks/use-project.js', () => ({ useProject: () => ({ appliedWorkbenchRevisions, appliedEntryRevisions }) }));

type Invocation = ToolInvocation<typeof toolName.arrangeWorkbench>;
const digest = `sha256:${'a'.repeat(64)}` as const;
const viewDigest = `sha256:${'b'.repeat(64)}` as const;
const entriesDigest = `sha256:${'c'.repeat(64)}` as const;
const output: Extract<Invocation, { state: 'output-available' }> = {
  toolCallId: 'arrange-1',
  state: 'output-available',
  input: { open: [{ kind: 'view', view: 'iso' }] },
  output: {
    status: 'written',
    revisions: [{ path: '.tau/workbench/layout.json', digest, previousDigest: 'missing' }],
    visible: [
      { kind: 'view', view: 'iso' },
      { kind: 'file', path: 'docs/review.md' },
    ],
  },
};
const layout: WorkbenchLayoutSnapshot['layout'] = {
  version: 1,
  lanes: { chat: true, workbench: true },
  viewer: { kind: 'group', tabs: [{ kind: 'view', view: 'iso' }] },
  workbench: { kind: 'group', tabs: [{ kind: 'file', path: 'docs/review.md' }] },
};

/* The Restore button explains itself in a tooltip, which needs the app's provider. */
const render = (ui: React.ReactElement): ReturnType<typeof renderElement> =>
  renderElement(ui, { wrapper: TooltipProvider });
const restoreButton = (): HTMLElement => screen.getByRole('button', { name: 'Restore previous layout' });
/** Open the card's row, so its grid and Restore button are in the page. */
const openCard = async (): Promise<void> => {
  await userEvent.click(screen.getByRole('button', { name: /^(?:Arranged|Unchanged)/u }));
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  appliedWorkbenchRevisions = new Map();
  appliedEntryRevisions = new Map();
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
    expect(await screen.findByRole('tooltip')).toHaveTextContent("This page hasn't shown this arrangement yet.");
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
    expect(screen.getByRole('alert')).toHaveTextContent('Telemetry could not be shown');
  });

  it('should keep a restore receipt visible when collapsed and disable an immediate toggle', async () => {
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
    expect(screen.getByText('Restored the previous layout.')).toBeVisible();
    await userEvent.click(header);
    expect(restoreButton()).toHaveAttribute('aria-disabled', 'true');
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
        views: [{ id: 'iso', name: 'Review' }],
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
    const closedDigest = `sha256:${'d'.repeat(64)}` as const;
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
    'VALIDATION_ERROR',
    'FILE_NOT_FOUND',
    'RECORD_CONFLICT',
    'INVALID_RECORD',
    'USER_INTERRUPTED',
    'CLIENT_DISCONNECTED',
    'TOOL_EXECUTION_TIMEOUT',
    'TOOL_OUTPUT_VALIDATION_FAILED',
  ] as const)('preserves the %s refusal and its message', async (code) => {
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
    expect(header).toHaveTextContent(`workbench arrangement · ${code} exact refusal`);
    await userEvent.click(header);
    expect(screen.getByText(`${code} exact refusal`, { selector: 'p' })).toBeVisible();
    expect(screen.queryByText(/"errorCode"/u)).not.toBeInTheDocument();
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
    const group = (view: string): { kind: 'group'; tabs: Array<{ kind: 'view'; view: string }> } => ({
      kind: 'group',
      tabs: [{ kind: 'view', view }],
    });
    const part: Extract<Invocation, { state: 'output-available' }> = {
      ...output,
      input: {
        views: [{ id: 'chair-profile', name: 'Chair profile', entryPath: 'models/chair.ts' }],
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
    await userEvent.click(screen.getByRole('button', { name: 'Arranging workbench' }));
    expect(document.querySelector('[data-slot="layout-grid"]')).toBeNull();
  });
});
