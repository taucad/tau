/* oxlint-disable no-await-in-loop -- the edit script is sequential by definition: each step reads the state the previous one left. */
import { expect, inject, test } from 'vitest';
import { page as selectors } from 'vitest/browser';
import { base64ToUint8Array } from 'uint8array-extras';
import * as target from '#support/external-target.js';
import { readWorkbenchTree, writeWorkbenchFile } from '#support/workbench-files.js';

/*
 * PicoVoxel compute reuse, browser leg (BP-0): drive the Node qualification's edit scripts through the editor — (d)
 * render then export, (a) a leaf parameter and (b) an unrelated edit — and read what each step ran from the kernel's
 * own telemetry. `picovoxel.run-main` spans carry the facade calls of every build (`main.calls`, `kernel.calls`) and
 * end `delivered`, `superseded` or `failed`; the page leaves them through the Telemetry pane's Export trace download.
 * A span covers its attempt from the session's open, and it ends inside the operation root that ran it, so a step ends
 * when its own root is the last one the trace holds, ended `succeeded`: every build the step started has ended its span
 * by then. Each arm is a reuse mode the page reads from its stored preference; the off arm's calls equal the Node pins
 * (`qualification-baselines.json`).
 */
type Arm = 'off' | 'memory' | 'durable';
type Fixture = {
  readonly locator: string;
  readonly mainFile: string;
  readonly leaf: { readonly label: string; readonly from: string; readonly to: string };
  readonly unrelated:
    | { readonly kind: 'param'; readonly label: string; readonly from: string; readonly to: string }
    | { readonly kind: 'source'; readonly from: string; readonly to: string };
};
const fixtures: Record<string, Fixture> = {
  'sphere-minus-beams': {
    locator: 'picovoxel.sphere-minus-beams',
    mainFile: 'main.ts',
    leaf: { label: 'Bore Radius', from: '3.5', to: '3' },
    unrelated: {
      kind: 'source',
      from: 'export default function main',
      to: '// Bores along every axis.\nexport default function main',
    },
  },
  'lead-screw-stage': {
    locator: 'picovoxel.lead-screw-stage',
    mainFile: 'main.ts',
    leaf: { label: 'Carriage Position', from: '10', to: '12' },
    unrelated: { kind: 'param', label: 'Lead', from: '4', to: '5' },
  },
};

type StepRecord = {
  readonly step: string;
  /** Milliseconds from the step's action to its end (see `settle`). */
  readonly wall: number;
  /** Build attempts by lane, from their `picovoxel.run-main` spans whatever their outcome. */
  readonly builds: { fast: number; exact: number };
  /** `lane:main+kernel` of every delivered build, from its `picovoxel.run-main` span. */
  readonly calls: readonly string[];
  /** Builds a newer edit superseded before they finished. */
  readonly superseded: number;
  /**
   * Attempts that ended `failed`, such as a multi-threaded runtime that ran out of memory before the kernel retried on
   * the serial one.
   */
  readonly failed: number;
  /** The outcome of the step's last `picovoxel.run-main` span, when it ran any. */
  readonly last?: string;
  readonly output?: { readonly bytes: number; readonly sha256: string };
};

const buildsOf = (runs: readonly SpanLine[]): StepRecord['builds'] => {
  const builds = { fast: 0, exact: 0 };
  for (const { detail } of runs) {
    const lane = detail?.['lane'];
    if (lane === 'fast' || lane === 'exact') {
      builds[lane] += 1;
    }
  }
  return builds;
};

const openCommand = async (name: string): Promise<void> => {
  await target.click(selectors.getByRole('button', { name: 'Search', exact: true }));
  await target.fill(selectors.getByPlaceholder('Search projects, chats, and actions…'), name);
  await target.click(selectors.getByRole('option', { name: new RegExp(`^${name}(?:\\s|$)`, 'u') }));
};

type SpanLine = { readonly name: string; readonly detail?: Readonly<Record<string, string | number | boolean>> };

/**
 * The ended spans the page buffered since the previous read. The buffer is a bounded ring, so each read downloads it
 * and keeps the records it has not seen: a record serializes to the same line in every export.
 */
const exportTrace = selectors.getByRole('button', { name: 'Export trace' }).first();
const freshSpans = async (seen: Set<string>): Promise<SpanLine[]> => {
  if (!(await target.isVisible(exportTrace))) {
    await openCommand('Open telemetry');
  }
  await target.expectVisible(exportTrace, 60_000);
  const file = await target.download(exportTrace);
  expect(file.suggestedFilename).toBe('tau-trace.jsonl');
  const fresh: SpanLine[] = [];
  for (const line of new TextDecoder().decode(base64ToUint8Array(file.base64)).split('\n')) {
    if (line === '' || seen.has(line)) {
      continue;
    }
    seen.add(line);
    fresh.push(JSON.parse(line) as SpanLine);
  }
  return fresh;
};

/** The operation root a step's action ends with: an edit's render, or the export it downloads. */
type StepRoot = 'kernel.render' | 'kernel.export';
/** The client operations a step's action can start; each ends one root span (`operation-root.ts`). */
const operationRoots = new Set(['kernel.evaluate', 'kernel.render', 'kernel.export']);

/**
 * Wait until every build the step started has ended: the last operation root the trace holds since the action is the
 * step's own (`root`), ended `succeeded`. A `picovoxel.run-main` span ends inside the root that ran it, so every build
 * of the step's operations is in the trace by then; a source edit that reaches the kernel only after the action
 * returns is waited for, and an edit render a newer one superseded ends `cancelled`, so it never ends the step.
 *
 * @returns The step's `picovoxel.run-main` spans.
 */
const settle = async (root: StepRoot, seen: Set<string>): Promise<SpanLine[]> => {
  const deadline = Date.now() + 240_000;
  const spans: SpanLine[] = [];
  for (;;) {
    spans.push(...(await freshSpans(seen)));
    const last = spans.findLast(({ name }) => operationRoots.has(name));
    if (last?.name === root && last.detail?.['operation.outcome'] === 'succeeded') {
      return spans.filter(({ name }) => name === 'picovoxel.run-main');
    }
    if (Date.now() > deadline) {
      throw new Error(
        `The step did not end: the last root is ${last?.name ?? 'none'} ${String(last?.detail?.['operation.outcome'])}, not ${root} succeeded.`,
      );
    }
    await target.delay(500);
  }
};

const sha256 = async (bytes: Uint8Array<ArrayBuffer>): Promise<string> =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');

const exportFile = async (format: 'stl' | 'glb'): Promise<{ bytes: number; sha256: string }> => {
  await openCommand('Export');
  const panel = selectors.getByCss('[data-slot="export-panel-body"]');
  await target.expectVisible(panel, 15_000);
  const picker = panel.getByRole('button', { name: 'Export format' });
  await target.expectVisible(picker, 15_000);
  await target.click(picker);
  await target.click(selectors.getByCss(`[cmdk-item][data-value="${format}"]`));
  const file = await target.download(panel.getByRole('button', { name: new RegExp(`^Export ${format}$`, 'iu') }));
  // A multi-part STL export downloads as one zip of per-part files.
  expect(file.suggestedFilename).toMatch(new RegExp(`\\.(?:${format}|zip)$`, 'u'));
  const bytes = base64ToUint8Array(file.base64);
  return { bytes: bytes.byteLength, sha256: await sha256(new Uint8Array(bytes)) };
};

const setParameter = async (label: string, value: string): Promise<void> => {
  await openCommand('Open parameters');
  const input = selectors.getByLabelText(`Input for ${label}`).first();
  await target.expectVisible(input, 60_000);
  await target.fill(input, value);
  await target.press(input, 'Enter');
};

const runEditScript = async (name: string, arm: Arm, steps: StepRecord[]): Promise<void> => {
  const fixture = fixtures[name]!;
  await target.addInitScript((mode: Arm) => {
    globalThis.localStorage.setItem('tau-compute-reuse-mode', mode);
  }, arm);
  const seen = new Set<string>();
  const measure = async (
    step: string,
    root: StepRoot,
    act: () => Promise<StepRecord['output'] | undefined>,
  ): Promise<void> => {
    if (steps.length > 0) {
      // Every record so far belongs to an earlier step, which settled; this step reads only what its action makes.
      await freshSpans(seen);
    }
    const started = performance.now();
    const output = await act();
    const runs = await settle(root, seen);
    const wall = Math.round(performance.now() - started);
    const outcomeCount = (outcome: string) => runs.filter(({ detail }) => detail?.['outcome'] === outcome).length;
    const last = runs.at(-1)?.detail?.['outcome'];
    steps.push({
      step,
      wall,
      builds: buildsOf(runs),
      calls: runs
        .filter(({ detail }) => detail?.['outcome'] === 'delivered')
        .map(
          ({ detail }) =>
            `${String(detail!['lane'])}:${String(detail!['main.calls'])}+${String(detail!['kernel.calls'])}`,
        ),
      superseded: outcomeCount('superseded'),
      failed: outcomeCount('failed'),
      ...(last === undefined ? {} : { last: String(last) }),
      ...(output ? { output } : {}),
    });
  };

  // (d) cold: open and render, then GLB and STL.
  await measure('open', 'kernel.render', async () => {
    await target.navigate(`/__e2e/example-fixture?locator=${fixture.locator}`);
    await target.expectUrl(/\/w\/[^/]+\/[^/]+/u, 60_000);
    await target.expectVisible(selectors.getByTestId('cad-viewer-canvas-region').getByCss('canvas').first(), 120_000);
    await target
      .click(selectors.getByRole('button', { name: /^decline$/iu }), { timeout: 5000 })
      .catch(() => undefined);
    await target.expectGeometryFramed();
    return undefined;
  });
  expect(await target.evaluate(() => globalThis.localStorage.getItem('tau-compute-reuse-mode'))).toBe(arm);
  await measure('d-glb', 'kernel.export', async () => exportFile('glb'));
  await measure('d-stl', 'kernel.export', async () => exportFile('stl'));
  // (a) leaf parameter, its exact GLB, and the revert.
  await measure('a-preview', 'kernel.render', async () => {
    await setParameter(fixture.leaf.label, fixture.leaf.to);
    return undefined;
  });
  await measure('a-exact', 'kernel.export', async () => exportFile('glb'));
  await measure('a-revert', 'kernel.render', async () => {
    await setParameter(fixture.leaf.label, fixture.leaf.from);
    return undefined;
  });
  // (b) unrelated edit and its exact GLB; a parameter edit is reverted too.
  const { unrelated } = fixture;
  if (unrelated.kind === 'param') {
    await measure('b-preview', 'kernel.render', async () => {
      await setParameter(unrelated.label, unrelated.to);
      return undefined;
    });
  } else {
    const tree = await readWorkbenchTree();
    const original = tree[`/${fixture.mainFile}`];
    expect(original).toContain(unrelated.from);
    await measure('b-preview', 'kernel.render', async () => {
      await writeWorkbenchFile(fixture.mainFile, original!.replace(unrelated.from, unrelated.to));
      return undefined;
    });
    const edited = await readWorkbenchTree();
    expect(edited[`/${fixture.mainFile}`]).toContain(unrelated.to);
  }
  await measure('b-exact', 'kernel.export', async () => exportFile('glb'));
  if (unrelated.kind === 'param') {
    await measure('b-revert', 'kernel.render', async () => {
      await setParameter(unrelated.label, unrelated.from);
      return undefined;
    });
  }
};

const offCalls = inject('picovoxelReuseOffCalls');

for (const [name, arm] of [
  ['sphere-minus-beams', 'off'],
  ['sphere-minus-beams', 'memory'],
  ['sphere-minus-beams', 'durable'],
  ['lead-screw-stage', 'off'],
  ['lead-screw-stage', 'memory'],
  ['lead-screw-stage', 'durable'],
] as const) {
  test(`runs the ${name} edit script on the ${arm} arm and reports each build's PicoVoxel calls`, async () => {
    const steps: StepRecord[] = [];
    try {
      await runEditScript(name, arm, steps);
    } finally {
      await target.writeArtifact(`picovoxel-edits-${name}-${arm}.json`, `${JSON.stringify(steps, undefined, 1)}\n`);
    }
    for (const step of steps) {
      // Every attempt ended exactly one way.
      expect(step.calls.length + step.superseded + step.failed, step.step).toBe(step.builds.fast + step.builds.exact);
      // A failed attempt counts only when a later attempt in the step recovered it (the serial retry after a multi
      // runtime ran out of memory); a step whose last attempt failed stays a failure.
      expect(step.last, step.step).not.toBe('failed');
    }
    if (arm === 'off') {
      // A superseded build is not pinned: whether an intermediate value starts one depends on input timing.
      const pins = offCalls[name]!;
      expect(Object.fromEntries(steps.map(({ step, calls }) => [step, calls]))).toEqual(
        Object.fromEntries(steps.map(({ step }) => [step, pins[step]])),
      );
    }
  });
}
