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
 * end `delivered` or `superseded`; the page leaves them through the Telemetry pane's Export trace download. The
 * `PicoVoxel session` console line counts the builds that started. Each arm is a reuse mode the page reads from its
 * stored preference; the off arm's calls equal the Node pins (`qualification-baselines.json`).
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
  /** Milliseconds from the step's action to a quiet console. */
  readonly wall: number;
  /** Builds that started, from the `PicoVoxel session` console line. */
  readonly builds: { fast: number; exact: number };
  /** `lane:main+kernel` of every delivered build, from its `picovoxel.run-main` span. */
  readonly calls: readonly string[];
  /** Builds a newer edit superseded before they finished. */
  readonly superseded: number;
  readonly output?: { readonly bytes: number; readonly sha256: string };
};

const kernelPrefix = '[Kernel:worker] ';
const kernelLines = async (since: number): Promise<{ readonly lines: string[]; readonly total: number }> => {
  const { consoleMessages } = await target.events();
  return {
    lines: consoleMessages
      .slice(since)
      .map(({ text }) => text)
      .filter((text) => text.startsWith(kernelPrefix))
      .map((text) => text.slice(kernelPrefix.length)),
    total: consoleMessages.length,
  };
};

/** Wait until the console has been quiet for `quietMs`, after at least `minimum` new kernel lines. */
const settle = async (since: number, minimum: number, quietMs = 2500): Promise<string[]> => {
  const deadline = Date.now() + 240_000;
  let seen = -1;
  let quietSince = Date.now();
  for (;;) {
    const { lines, total } = await kernelLines(since);
    if (total !== seen) {
      seen = total;
      quietSince = Date.now();
    } else if (lines.length >= minimum && Date.now() - quietSince >= quietMs) {
      return lines;
    }
    if (Date.now() > deadline) {
      throw new Error(`The console did not settle: ${lines.length} kernel lines after ${minimum} expected.`);
    }
    await target.delay(250);
  }
};

const buildsOf = (lines: readonly string[]): StepRecord['builds'] => {
  const builds = { fast: 0, exact: 0 };
  for (const line of lines) {
    const session = /^PicoVoxel session variant=\S+ pthreads=\d+ lane=(fast|exact)/u.exec(line);
    if (session) {
      builds[session[1] as 'fast' | 'exact'] += 1;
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
 * The `picovoxel.run-main` spans the page buffered since the previous read. The buffer is a bounded ring, so each
 * step downloads it and keeps the records it has not seen: a record serializes to the same line in every export.
 */
const runMainSpans = async (seen: Set<string>): Promise<SpanLine[]> => {
  await openCommand('Open telemetry');
  const exportTrace = selectors.getByRole('button', { name: 'Export trace' }).first();
  await target.expectVisible(exportTrace, 60_000);
  const file = await target.download(exportTrace);
  expect(file.suggestedFilename).toBe('tau-trace.jsonl');
  const fresh: SpanLine[] = [];
  for (const line of new TextDecoder().decode(base64ToUint8Array(file.base64)).split('\n')) {
    if (line === '' || seen.has(line)) {
      continue;
    }
    seen.add(line);
    const span = JSON.parse(line) as SpanLine;
    if (span.name === 'picovoxel.run-main') {
      fresh.push(span);
    }
  }
  return fresh;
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
    minimum: number,
    act: () => Promise<StepRecord['output'] | undefined>,
  ): Promise<void> => {
    const { total: mark } = await kernelLines(0);
    const started = performance.now();
    const output = await act();
    const lines = await settle(mark, minimum);
    const wall = Math.round(performance.now() - started);
    const spans = await runMainSpans(seen);
    const delivered = spans.filter(({ detail }) => detail?.['outcome'] === 'delivered');
    steps.push({
      step,
      wall,
      builds: buildsOf(lines),
      calls: delivered.map(
        ({ detail }) =>
          `${String(detail!['lane'])}:${String(detail!['main.calls'])}+${String(detail!['kernel.calls'])}`,
      ),
      superseded: spans.filter(({ detail }) => detail?.['outcome'] === 'superseded').length,
      ...(output ? { output } : {}),
    });
  };

  // (d) cold: open and render, then GLB and STL.
  await measure('open', 1, async () => {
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
  await measure('d-glb', 1, async () => exportFile('glb'));
  await measure('d-stl', 1, async () => exportFile('stl'));
  // (a) leaf parameter, its exact GLB, and the revert.
  await measure('a-preview', 1, async () => {
    await setParameter(fixture.leaf.label, fixture.leaf.to);
    return undefined;
  });
  await measure('a-exact', 1, async () => exportFile('glb'));
  await measure('a-revert', 1, async () => {
    await setParameter(fixture.leaf.label, fixture.leaf.from);
    return undefined;
  });
  // (b) unrelated edit and its exact GLB; a parameter edit is reverted too.
  const { unrelated } = fixture;
  if (unrelated.kind === 'param') {
    await measure('b-preview', 1, async () => {
      await setParameter(unrelated.label, unrelated.to);
      return undefined;
    });
  } else {
    const tree = await readWorkbenchTree();
    const original = tree[`/${fixture.mainFile}`];
    expect(original).toContain(unrelated.from);
    await measure('b-preview', 0, async () => {
      await writeWorkbenchFile(fixture.mainFile, original!.replace(unrelated.from, unrelated.to));
      return undefined;
    });
    const edited = await readWorkbenchTree();
    expect(edited[`/${fixture.mainFile}`]).toContain(unrelated.to);
  }
  await measure('b-exact', 1, async () => exportFile('glb'));
  if (unrelated.kind === 'param') {
    await measure('b-revert', 1, async () => {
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
    // Every build that started either delivered or was superseded by a newer edit.
    for (const step of steps) {
      expect(step.calls.length + step.superseded, step.step).toBe(step.builds.fast + step.builds.exact);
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
