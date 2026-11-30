// @vitest-environment jsdom
/**
 * E2c-2 (`admissionOrder` flag): the page admits the heavy units one at a time behind the urgent lanes' commit, each
 * reported from the commit it lands in, and a failed viewer chunk shows the viewer's failure, not a blank pane. The
 * layout stands in for a workspace layout (it reports the urgent outputs and ends `other`); the viewer pane is the real
 * one.
 */
import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createActor } from 'xstate';
import type { IDockviewPanelProps } from 'dockview-react';
import { admissionLogic, selectAdmissionOutputs, urgentKey } from '#machines/admission.logic.js';
import type { AdmissionContext, AdmissionFacts, AdmissionUnit } from '#machines/admission.logic.js';
import type { AdmissionRef } from '#runtime/project-runtime.admission.js';
import { useAdmissionCommitRef, useAdmissionGate } from '#hooks/use-admission.js';
import { ViewerPanel } from '#routes/w.$workspace.$project/chat-viewer-dockview.js';

const project = vi.hoisted(() => ({ admission: undefined as AdmissionRef | undefined }));

vi.mock('#hooks/use-project.js', () => ({
  useProject: () => ({
    projectRuntime: { actor: { getSnapshot: () => ({ context: { admissionRef: project.admission } }) } },
  }),
}));
vi.mock('#routes/w.$workspace.$project/chat-viewer.js', () => ({ ChatViewer: () => <div>Model</div> }));

/* The one panel the viewer pane is given: always visible. */
const panel = {
  params: { viewId: 'view_1', entryPath: 'main.ts' },
  api: { isVisible: true, onDidVisibilityChange: () => ({ dispose: () => undefined }) },
} as unknown as IDockviewPanelProps<{ viewId: string; entryPath: string }>;

const workbenchUnit = ['workbench'] as const;
const layoutUnits = ['other'] as const;

function Layout(): React.JSX.Element {
  const layoutRef = useAdmissionCommitRef(layoutUnits, true);
  const workbench = useAdmissionGate('workbench');
  const workbenchRef = useAdmissionCommitRef(workbenchUnit);
  return (
    <>
      {layoutRef === undefined ? null : <span hidden ref={layoutRef} />}
      {workbench === 'open' ? <div>Workbench</div> : null}
      {workbenchRef === undefined ? null : <span hidden ref={workbenchRef} />}
      <ViewerPanel properties={panel} profile='editor' />
    </>
  );
}

const running = (context: AdmissionContext): AdmissionUnit[] =>
  (['viewer', 'workbench', 'other'] as const).filter((unit) => context.units[unit] === 'running');

/* Every snapshot the fold produced: no two units ran at once, and each start was behind the committed urgent outputs. */
const follow = (admission: AdmissionRef) => {
  const trace = { starts: [] as AdmissionUnit[], violations: [] as string[] };
  let previous = admission.getSnapshot().context;
  admission.subscribe((snapshot) => {
    const { context } = snapshot;
    if (running(context).length > 1) {
      trace.violations.push(`ran together: ${running(context).join(', ')}`);
    }
    for (const unit of running(context)) {
      if (previous.units[unit] !== 'running') {
        trace.starts.push(unit);
        if (context.committed !== urgentKey(selectAdmissionOutputs(context))) {
          trace.violations.push(`${unit} started ahead of the urgent outputs`);
        }
      }
    }
    previous = context;
  });
  return trace;
};

const report = (admission: AdmissionRef, facts: Partial<AdmissionFacts>): void => {
  act(() => {
    admission.send({ type: 'admission.facts', facts });
  });
};

afterEach(() => {
  project.admission = undefined;
});

describe('admission order (E2c)', () => {
  it('should admit the units one at a time, each only behind the committed urgent outputs', async () => {
    const admission = createActor(admissionLogic).start();
    project.admission = admission;
    const trace = follow(admission);
    report(admission, { route: 'ok', chunk: 'loading', checkout: 'c1', readiness: 'entryReady' });
    /* The entry is readable, but no urgent outputs are on screen yet: nothing starts. */
    expect(running(admission.getSnapshot().context)).toEqual([]);

    render(<Layout />);
    /* The layout's commit reported the urgent outputs; the workbench ran and its commit ended it; `other` followed. */
    expect(screen.getByText('Workbench')).toBeDefined();
    expect(admission.getSnapshot().context.units).toEqual({
      viewer: 'waiting',
      workbench: 'committed',
      other: 'committed',
    });
    expect(screen.queryByText('Model')).toBeNull();

    report(admission, { chunk: 'ready' });
    expect(await screen.findByText('Model')).toBeDefined();
    expect(admission.getSnapshot().context.units.viewer).toBe('committed');
    expect(trace.starts).toEqual(['workbench', 'other', 'viewer']);
    expect(trace.violations).toEqual([]);
  });

  it('should show the viewer failure when its chunk failed, and go on with the other units', () => {
    const admission = createActor(admissionLogic).start();
    project.admission = admission;
    report(admission, { route: 'ok', chunk: 'failed', checkout: 'c1', readiness: 'entryReady' });

    render(<Layout />);
    expect(screen.getByRole('alert').textContent).toContain("Couldn't load the viewer");
    expect(screen.getByRole('button', { name: 'Reload' })).toBeDefined();
    expect(admission.getSnapshot().context.units).toEqual({
      viewer: 'chunkFailed',
      workbench: 'committed',
      other: 'committed',
    });
  });

  it('should mount every pane at once and report nothing without a fold (the flag off)', async () => {
    const { container } = render(<Layout />);
    expect(screen.getByText('Workbench')).toBeDefined();
    expect(await screen.findByText('Model')).toBeDefined();
    expect(container.querySelector('span[hidden]')).toBeNull();
  });
});
