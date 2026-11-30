/**
 * Compute reuse qualification, CI subset (audit R5; program invariant I1).
 *
 * Runs the qualification harness (`harness/qualify-arm.mts`) on the CI models in fresh processes and asserts
 * what is deterministic on any machine:
 * - reuse off renders the pinned output on every matrix step: the pinned GLB bytes on the platform they were captured
 *   on (`referencePlatform`), and the pinned shape everywhere else, meaning topology exactly and geometry within
 *   `shapeTolerance`. A model's transcendental `Math` calls may differ in the last bits across CPU architectures
 *   (ECMA-262 § 21.3.2; Tau Brain `research/cad-kernel-cross-platform-determinism.md`), so bytes are not portable,
 *   while topology and geometry are;
 * - reuse on renders the same bytes as reuse off on every step, after a back-to-back scrub, in the agent's
 *   fresh lifecycle and across ten randomized cache histories (memory and durable stores);
 * - the multi-thread WASM build renders the same bytes as the single-thread build;
 * - an edit that supersedes a running build (worker transport) renders the reuse-off bytes of the committed
 *   value; how long the superseded build kept running is recorded as data only;
 * - the work per step (model runs, tessellations, store writes) equals the pinned counts;
 * - PicoVoxel (PicoVoxel compute-reuse blueprint § 6, gate Q1): on sphere-minus-beams, lead-screw-stage and the
 *   layered fixture, every step of the four edit scripts and of the matrix runs the pinned builds, facade calls by
 *   method (the recompute set) and meshed parts read from the kernel's `picovoxel.run-main` and
 *   `picovoxel.render-output` spans, on every arm and on both fast-lane artifacts, and renders the reuse-off bytes.
 *   The reuse arms are pinned at today's counts, so each later package turns a pin in its own change. The operation
 *   tier (BP-4) adds gates Q11 (a back-to-back scrub ends on the off bytes, with the tier's resident bytes under its
 *   cap and no eviction) and Q12 (ten randomized cache histories per store render the off bytes per geometry).
 *   The per-part memo (BP-5) turns the meshed and reused parts of the reuse arms' pins: an edit meshes only the parts
 *   it changed, in both lanes and on both artifacts (the mesh-call clauses of Q2–Q4). Fast-to-exact sharing (BP-6)
 *   adds gate Q9: an export after a preview takes every untainted operation from the fast session (served or
 *   declined, a pinned sum) and runs only the tainted set, on the serial and the auto artifact, and no fast entry
 *   with fast provenance is ever matched by key.
 *
 * Timings are recorded by the full campaign (`pnpm nx compute-qualify runtime-e2e`) as data, never asserted
 * here. A change that moves a pinned hash or count fails this suite on purpose: it is updated only together
 * with the change that explains it, never regenerated to turn the suite green.
 */
import { readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { GlbShape, ShapeTolerance } from '#compute-baseline/harness/glb-shape.mts';
import { shapeDepartures } from '#compute-baseline/harness/glb-shape.mts';
import type {
  PicovoxelWork,
  QualifyCounts,
  QualifyOptions,
  QualifyReport,
} from '#compute-baseline/qualification-runner.js';
import { qualifyScratch, runQualifyArm } from '#compute-baseline/qualification-runner.js';

type ScenarioCounts = {
  readonly matrix?: readonly QualifyCounts[];
  readonly scrub?: readonly QualifyCounts[];
  readonly agent?: readonly QualifyCounts[];
};

type ModelPins = {
  readonly off: {
    readonly matrix: ReadonlyArray<{
      readonly token: string;
      readonly sha256: string;
      readonly triangles: number;
      readonly shape: GlbShape;
    }>;
    readonly scrub: ReadonlyArray<{
      readonly phase: string;
      readonly sha256: string;
      readonly shape: GlbShape;
    }>;
  };
  readonly counts: Readonly<Record<string, ScenarioCounts>>;
};

/** One step of a PicoVoxel scenario as pinned: its counts and what the kernel ran. */
type PicovoxelStepPin = { readonly counts: QualifyCounts; readonly work: PicovoxelWork };

/** The PicoVoxel scenarios pinned step by step; history runs are checked by their bytes alone. */
type PicovoxelPinnedScenario = 'edits' | 'matrix' | 'scrub';

type PicovoxelModelPins = {
  /** The serial reuse-off arm's bytes per step. */
  readonly off: Readonly<
    Record<PicovoxelPinnedScenario, ReadonlyArray<{ readonly token: string; readonly sha256: string }>>
  >;
  readonly counts: Readonly<
    Record<string, Readonly<Partial<Record<PicovoxelPinnedScenario, readonly PicovoxelStepPin[]>>>>
  >;
  /**
   * The auto artifact's edit scripts per arm. On a multi host each exact build starts on a fresh serial runtime
   * (D-RT-18), so with reuse on its operation tier misses what the serial artifact's resident exact session answers.
   */
  readonly autoCounts: Readonly<Record<string, { readonly edits: readonly PicovoxelStepPin[] }>>;
};

type Pins = {
  readonly campaign: string;
  /** `<platform>-<arch>` the pinned bytes were captured on. */
  readonly referencePlatform: string;
  readonly shapeTolerance: ShapeTolerance;
  readonly models: Readonly<Record<string, ModelPins>>;
  readonly picovoxelModels: Readonly<Record<string, PicovoxelModelPins>>;
};

const pins = JSON.parse(readFileSync(join(import.meta.dirname, 'qualification-baselines.json'), 'utf8')) as Pins;

/**
 * The cheap subset: a parameter-edit model and a pose-edit model of the seven-model matrix, and the
 * retained-operand fixture (booleans on operands the model keeps using) for the history gate.
 */
const ciModels = ['gridfinity-box', 'six-axis-arm', 'retained-operand'] as const;

const historyCount = 10;

/** Run arms two at a time: each is its own process with its own kernel. */
const runAll = async (options: readonly QualifyOptions[], workspace: string): Promise<QualifyReport[]> => {
  const reports: QualifyReport[] = [];
  for (let start = 0; start < options.length; start += 2) {
    // oxlint-disable-next-line no-await-in-loop -- bounded concurrency: two processes at a time.
    const batch = await Promise.all(
      options.slice(start, start + 2).map(async (option) => runQualifyArm(option, workspace)),
    );
    reports.push(...batch);
  }

  return reports;
};

const hashes = (report: QualifyReport): Array<string | undefined> => report.steps.map((step) => step.output?.sha256);

/** Whether this host is the one the pinned bytes were captured on. */
const onReferencePlatform = `${process.platform}-${process.arch}` === pins.referencePlatform;

/**
 * Check a reuse-off run against its pins. Every host checks each step's shape: topology exactly, geometry within
 * `shapeTolerance`. The reference platform also checks the bytes exactly, which is how a parser or pin drift in the
 * shape shows up before any other host runs. Byte parity within one host (reuse on against reuse off) is asserted
 * separately, on every host.
 */
const expectPinnedOutput = (
  report: QualifyReport,
  pinned: ReadonlyArray<{ readonly sha256: string; readonly shape: GlbShape }>,
): void => {
  if (onReferencePlatform) {
    expect(hashes(report)).toEqual(pinned.map((step) => step.sha256));
  }
  expect(report.steps).toHaveLength(pinned.length);
  const departures = report.steps.flatMap((step, index) =>
    step.output?.shape
      ? shapeDepartures(step.output.shape, pinned[index]!.shape, pins.shapeTolerance).map(
          (departure) => `step ${index} (${step.token}): ${departure}`,
        )
      : [`step ${index} (${step.token}): no rendered shape`],
  );
  expect(departures).toEqual([]);
};
const counts = (report: QualifyReport): QualifyCounts[] => report.steps.map((step) => step.counts);

describe.each(ciModels)('compute reuse qualification: %s', (model) => {
  const modelPins = pins.models[model]!;
  let workspace: string;
  let reports: Record<string, QualifyReport>;

  beforeAll(async () => {
    workspace = await qualifyScratch(model);
    const options: QualifyOptions[] = [
      { model, arm: 'off', scenario: 'matrix' },
      { model, arm: 'memory', scenario: 'matrix' },
      { model, arm: 'off', scenario: 'scrub' },
      { model, arm: 'memory', scenario: 'scrub' },
      { model, arm: 'off', scenario: 'agent' },
      { model, arm: 'memory', scenario: 'agent' },
      {
        model,
        arm: 'memory',
        scenario: 'history',
        histories: historyCount,
        seed: 1,
      },
      {
        model,
        arm: 'durable',
        scenario: 'history',
        histories: historyCount,
        seed: 2,
      },
      { model, arm: 'off', scenario: 'matrix', wasm: 'multi' },
      { model, arm: 'off', scenario: 'abort' },
      { model, arm: 'memory', scenario: 'abort' },
    ];
    const results = await runAll(options, workspace);
    reports = Object.fromEntries(
      results.map((report, index) => [
        `${report.scenario}.${report.arm}${options[index]!.wasm === 'multi' ? '.multi' : ''}`,
        report,
      ]),
    );
  }, 1_800_000);

  afterAll(async () => {
    if (workspace) {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  /** Reuse-off bytes per geometry, from the matrix run. */
  const offByGeometry = (): Map<string, string> => {
    const map = new Map<string, string>();
    for (const step of reports['matrix.off']!.steps) {
      if (step.geometry && step.output?.sha256) {
        map.set(step.geometry, step.output.sha256);
      }
    }

    return map;
  };

  it('should render the pinned reuse-off output on every matrix step', () => {
    expectPinnedOutput(reports['matrix.off']!, modelPins.off.matrix);
  });

  it('should render a comment-only edit as the base bytes and a literal edit as different bytes', () => {
    const { steps } = reports['matrix.off']!;
    const base = steps.find((step) => step.token === 'base')!.output!.sha256;
    expect(steps.find((step) => step.token === 'comment')!.output!.sha256).toBe(base);
    expect(steps.find((step) => step.token === 'literal')!.output!.sha256).not.toBe(base);
  });

  it('should render every matrix step with reuse on byte-equal to reuse off', () => {
    expect(hashes(reports['matrix.memory']!)).toEqual(hashes(reports['matrix.off']!));
  });

  it('should keep the GLB bytes independent of cache history in memory and durable stores', () => {
    const reference = offByGeometry();
    for (const arm of ['memory', 'durable']) {
      const report = reports[`history.${arm}`]!;
      const rendered = report.steps.filter((step) => step.output?.sha256);
      expect(new Set(rendered.map((step) => step.history)).size).toBe(historyCount);
      const mismatches = rendered
        .filter((step) => step.output!.sha256 !== reference.get(step.geometry!))
        .map((step) => `${arm} history ${step.history} ${step.phase} ${step.token}`);
      expect(mismatches).toEqual([]);
    }
  });

  it('should end a back-to-back scrub and its revisit on the pinned reuse-off output', () => {
    expectPinnedOutput(reports['scrub.off']!, modelPins.off.scrub);
    expect(hashes(reports['scrub.memory']!)).toEqual(hashes(reports['scrub.off']!));
  });

  it('should render the agent loop in the fresh lifecycle byte-equal to reuse off and to the live document', () => {
    expect(hashes(reports['agent.memory']!)).toEqual(hashes(reports['agent.off']!));
    const live = offByGeometry().get('base');
    const uiCalls = reports['agent.memory']!.steps.filter((step) => step.content === 'ui');
    expect(uiCalls.map((step) => step.output!.sha256)).toEqual(uiCalls.map(() => live));
  });

  it.each(['off', 'memory'])('should do the pinned work per step with reuse %s', (arm) => {
    const pinned = modelPins.counts[arm]!;
    expect(counts(reports[`matrix.${arm}`]!)).toEqual(pinned.matrix);
    expect(counts(reports[`scrub.${arm}`]!)).toEqual(pinned.scrub);
    expect(counts(reports[`agent.${arm}`]!)).toEqual(pinned.agent);
  });

  it('should render the multi-thread WASM build byte-equal to the single-thread build', () => {
    expect(hashes(reports['matrix.off.multi']!)).toEqual(hashes(reports['matrix.off']!));
  });

  it('should render the committed value of an edit that superseded a running build', () => {
    // Which build the supersede lands in depends on timing; the bytes of the committed value do not.
    expect(hashes(reports['abort.memory']!)).toEqual(hashes(reports['abort.off']!));
    const trials = reports['abort.off']!.steps.filter((step) => step.phase === 'supersede');
    expect(trials.length).toBeGreaterThan(0);
  });

  it('should start the committed edit soon after it superseded a running build or render', () => {
    // P9c, worker transport. The arm supersedes main() as it starts on odd trials and the render as its GLB pack starts
    // on even ones: the worker holds at the end of the phase before until the supersede is issued, so both phases are
    // sampled on every machine and the pack's first poll already sees the abort, even for a one-part model
    // (gridfinity-box). The pack makes no OCCT call and polls the abort word before each part and before writing:
    // without those polls the superseded render runs to its end and is delivered. The 500 ms bound is ten times the heavy-model worst case (16 to 49 ms on planetary-gear-system's
    // 20 s faceWidth build), below the 0.7 to 0.9 s a whole stale render adds there.
    const trials = ['abort.off', 'abort.memory'].flatMap((key) =>
      reports[key]!.steps.flatMap((step) => (step.phase === 'supersede' && step.abort ? [step.abort] : [])),
    );
    for (const target of ['main', 'pack'] as const) {
      const placed = trials.filter((trial) => trial.target === target);
      expect(placed.length, target).toBeGreaterThan(0);
      for (const trial of placed) {
        expect(trial.valid, JSON.stringify(trial)).toBe(true);
        expect(trial.nextBuildAfterIssue, JSON.stringify(trial)).toBeLessThan(500);
        if (target === 'pack') {
          expect(trial.supersededRender, JSON.stringify(trial)).toBe('cancelled');
        }
      }
    }
  });

  it('should do no compute store work with reuse off', () => {
    for (const scenario of ['matrix', 'scrub', 'agent']) {
      expect(reports[`${scenario}.off`]!.steps.every((step) => step.counts.storeWrites === 0)).toBe(true);
    }
  });
});

/**
 * Audit F12: with the text-BRep operation adapter on, spur-gearbox rendered different bytes from reuse off on every
 * rebuilt step, a comment-only edit included, and the bytes depended on what the cache held. The live tier replaced
 * the adapter and is on whenever compute reuse is, so reuse on must render the reuse-off bytes here as everywhere else.
 */
describe('compute reuse qualification: spur-gearbox matrix parity', () => {
  const model = 'spur-gearbox';
  let workspace: string;
  let off: QualifyReport;
  let memory: QualifyReport;

  beforeAll(async () => {
    workspace = await qualifyScratch(model);
    const results = await runAll(
      [
        { model, arm: 'off', scenario: 'matrix' },
        { model, arm: 'memory', scenario: 'matrix' },
      ],
      workspace,
    );
    off = results[0]!;
    memory = results[1]!;
  }, 1_800_000);

  afterAll(async () => {
    if (workspace) {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('should render the pinned reuse-off output on every matrix step', () => {
    expectPinnedOutput(off, pins.models[model]!.off.matrix);
  });

  it('should render every matrix step with reuse on byte-equal to reuse off', () => {
    expect(hashes(memory)).toEqual(hashes(off));
  });
});

/**
 * PicoVoxel gate Q1 (blueprint § 6.2) and the scenarios every later gate runs in: the four edit scripts on the off,
 * memory and durable arms, each on the serial and the auto fast-lane artifact, and the matrix (base, A, base, B, base,
 * a comment-only edit, a one-literal edit, the revert) on the off and memory arms. rover-wheel is campaign only (I3).
 */
const picovoxelCiModels = ['sphere-minus-beams', 'lead-screw-stage', 'picovoxel-layered'] as const;
/**
 * Gate Q9: each CI model's exact lane split into the operations a fast session keys apart (tainted: its `fastRenorm`
 * default reaches them) and those it keys equally (untainted), as the plugin's determinism gate pins them.
 */
const picovoxelExactSplit: Record<(typeof picovoxelCiModels)[number], { tainted: number; untainted: number }> = {
  'sphere-minus-beams': { tainted: 0, untainted: 5 },
  'lead-screw-stage': { tainted: 0, untainted: 15 },
  'picovoxel-layered': { tainted: 4, untainted: 23 },
};
const picovoxelArms = ['off', 'memory', 'durable'] as const;
const picovoxelArtifacts = ['serial', 'auto'] as const;

describe.each(picovoxelCiModels)('compute reuse qualification: PicoVoxel %s', (model) => {
  const modelPins = pins.picovoxelModels[model]!;
  let workspace: string;
  let reports: Record<string, QualifyReport>;

  beforeAll(async () => {
    workspace = await qualifyScratch(model);
    const options: QualifyOptions[] = [
      ...picovoxelArms.flatMap((arm) =>
        picovoxelArtifacts.map((wasm): QualifyOptions => ({ model, arm, scenario: 'edits', wasm })),
      ),
      { model, arm: 'off', scenario: 'matrix', wasm: 'serial' },
      { model, arm: 'memory', scenario: 'matrix', wasm: 'serial' },
      { model, arm: 'off', scenario: 'scrub', wasm: 'serial' },
      { model, arm: 'memory', scenario: 'scrub', wasm: 'serial' },
      { model, arm: 'memory', scenario: 'history', wasm: 'serial', histories: historyCount, seed: 1 },
      { model, arm: 'durable', scenario: 'history', wasm: 'serial', histories: historyCount, seed: 2 },
    ];
    const results = await runAll(options, workspace);
    reports = Object.fromEntries(
      results.map((report, index) => [`${report.scenario}.${report.arm}.${options[index]!.wasm}`, report]),
    );
  }, 1_800_000);

  afterAll(async () => {
    if (workspace) {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  /** A step's pinned record: what the kernel ran and the step's counts. */
  const work = (report: QualifyReport): PicovoxelStepPin[] =>
    report.steps.map((step) => ({ counts: step.counts, work: step.work! }));
  const tokens = (report: QualifyReport): string[] => report.steps.map((step) => step.token);

  it('should render the pinned reuse-off bytes on every step of the edit scripts, the matrix and the scrub', () => {
    for (const scenario of ['edits', 'matrix', 'scrub'] as const) {
      const report = reports[`${scenario}.off.serial`]!;
      expect(tokens(report)).toEqual(modelPins.off[scenario].map((step) => step.token));
      if (onReferencePlatform) {
        expect(hashes(report)).toEqual(modelPins.off[scenario].map((step) => step.sha256));
      }
    }
  });

  it.each(picovoxelArms)(
    'should run the pinned builds, calls by method and meshed parts per step with reuse %s',
    (arm) => {
      expect(work(reports[`edits.${arm}.serial`]!)).toEqual(modelPins.counts[arm]!.edits);
      if (arm !== 'durable') {
        expect(work(reports[`matrix.${arm}.serial`]!)).toEqual(modelPins.counts[arm]!.matrix);
        expect(work(reports[`scrub.${arm}.serial`]!)).toEqual(modelPins.counts[arm]!.scrub);
      }
    },
  );

  it.each(picovoxelArms)(
    'should run the pinned work and render the same bytes on the auto fast-lane artifact as on serial with reuse %s',
    (arm) => {
      const serial = reports[`edits.${arm}.serial`]!;
      const auto = reports[`edits.${arm}.auto`]!;
      expect(work(auto)).toEqual(modelPins.autoCounts[arm]!.edits);
      expect(hashes(auto)).toEqual(hashes(serial));
      // Only the exact lane's tier differs: the fast lane keeps its resident session on either artifact.
      const fastOnly = (report: QualifyReport): PicovoxelStepPin[] =>
        work(report).filter((step) => step.work.builds.exact === 0);
      expect(fastOnly(auto)).toEqual(fastOnly(serial));
      if (arm === 'off') {
        expect(work(auto)).toEqual(work(serial));
      }
    },
  );

  it.each(picovoxelArtifacts)(
    'should export after a preview on the %s artifact by running only the tainted set (gate Q9)',
    (wasm) => {
      const { tainted, untainted } = picovoxelExactSplit[model];
      for (const arm of ['memory', 'durable']) {
        const { steps } = reports[`edits.${arm}.${wasm}`]!;
        // The edit script opens a preview, then exports: the first exact build has nothing of its own resident.
        const exported = steps.find((step) => step.token === 'd-glb')!;
        expect(exported.work!.tier, `${arm} ${wasm}`).toEqual([`exact:${untainted}/${tainted}/0/0`]);
        // Every untainted call came from the fast session, served or declined: none was the exact lane's own.
        expect(exported.tierShare!.hits, `${arm} ${wasm}`).toBe(0);
        expect(exported.tierShare!.served + exported.tierShare!.declined, `${arm} ${wasm}`).toBe(untainted);
        expect(steps.map((step) => step.tierShare!.refused)).toEqual(steps.map(() => 0));
      }
    },
  );

  it('should render every step with reuse on byte-equal to reuse off', () => {
    const off = hashes(reports['edits.off.serial']!);
    for (const arm of ['memory', 'durable']) {
      for (const wasm of picovoxelArtifacts) {
        expect(hashes(reports[`edits.${arm}.${wasm}`]!), `${arm} ${wasm}`).toEqual(off);
      }
    }
    expect(hashes(reports['matrix.memory.serial']!)).toEqual(hashes(reports['matrix.off.serial']!));
  });

  it('should end a back-to-back scrub on the reuse-off bytes with the operation tier under its cap (gate Q11)', () => {
    expect(hashes(reports['scrub.memory.serial']!)).toEqual(hashes(reports['scrub.off.serial']!));
    const { steps } = reports['scrub.memory.serial']!;
    // The kernel's default cap: half of the 1.5 GiB recycle threshold.
    expect(Math.max(...steps.map((step) => step.tierResident ?? 0))).toBeLessThanOrEqual(0.75 * 2 ** 30);
    expect(steps.map((step) => step.work!.evictions)).toEqual(steps.map(() => 0));
    expect(reports['scrub.off.serial']!.steps.every((step) => step.tierResident === 0)).toBe(true);
  });

  it('should render the reuse-off bytes whatever the cache history, in memory and durable stores (gate Q12)', () => {
    const reference = new Map<string, string>();
    for (const step of reports['matrix.off.serial']!.steps) {
      if (step.geometry && step.output?.sha256) {
        reference.set(step.geometry, step.output.sha256);
      }
    }
    for (const arm of ['memory', 'durable']) {
      const report = reports[`history.${arm}.serial`]!;
      const rendered = report.steps.filter((step) => step.output?.sha256);
      expect(new Set(rendered.map((step) => step.history)).size).toBe(historyCount);
      const mismatches = rendered
        .filter((step) => step.output!.sha256 !== reference.get(step.geometry!))
        .map((step) => `${arm} history ${step.history} ${step.phase} ${step.token}`);
      expect(mismatches).toEqual([]);
    }
  });

  it('should render a comment-only edit as the base bytes and a literal edit as different bytes', () => {
    const { steps } = reports['matrix.off.serial']!;
    const base = steps.find((step) => step.token === 'base')!.output!.sha256;
    expect(steps.find((step) => step.token === 'comment')!.output!.sha256).toBe(base);
    expect(steps.find((step) => step.token === 'literal')!.output!.sha256).not.toBe(base);
  });

  it('should report every build it ran and none that a newer edit superseded', () => {
    for (const report of Object.values(reports)) {
      for (const step of report.steps) {
        // Every build that opened finished with a report: the in-process host supersedes nothing here.
        expect(step.work!.superseded, `${report.scenario} ${report.arm} ${step.token}`).toBe(0);
        expect(step.work!.calls, `${report.scenario} ${report.arm} ${step.token}`).toHaveLength(
          step.work!.builds.fast + step.work!.builds.exact,
        );
      }
    }
  });

  it('should do no compute store work with reuse off', () => {
    for (const key of ['edits.off.serial', 'edits.off.auto', 'matrix.off.serial', 'scrub.off.serial']) {
      expect(reports[key]!.steps.every((step) => step.counts.storeWrites === 0)).toBe(true);
    }
  });
});
