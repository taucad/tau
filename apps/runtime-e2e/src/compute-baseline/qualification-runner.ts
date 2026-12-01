/**
 * Spawn one arm of the compute-reuse qualification harness (`harness/qualify-arm.mts`) and return its report.
 *
 * Every arm runs in its own process, so arms never share a kernel, a WASM heap or a compute store. A non-zero
 * exit or an incomplete report rejects, so a broken arm can never be summarised as a result (Q5).
 */
import { spawn } from 'node:child_process';
import { mkdtemp, readFile } from 'node:fs/promises';
import { loadavg, tmpdir } from 'node:os';
import { join, resolve as resolvePath } from 'node:path';
import type { GlbShape } from '#compute-baseline/harness/glb-shape.mts';

const harness = resolvePath(import.meta.dirname, 'harness');
const repoRoot = resolvePath(import.meta.dirname, '../../../..');

/** Deterministic work counts of one step. */
export type QualifyCounts = {
  readonly modelRuns: number;
  readonly tessellations: number;
  readonly storeWrites: number;
};

/** What the PicoVoxel kernel ran in one step (`picovoxelWorkOf` in `harness/qualify-arm.mts`). */
export type PicovoxelWork = {
  /** `picovoxel.run-main` spans by lane, delivered or superseded. */
  readonly builds: { readonly fast: number; readonly exact: number };
  /** One `lane:main+kernel` per delivered build: its facade calls in the author's `main()` and in the kernel. */
  readonly calls: readonly string[];
  /** Per delivered build, its `main()` calls by `Facade.method` as sorted `Facade.method=count` pairs. */
  readonly main: readonly string[];
  /** Voxels parts the delivered builds meshed. */
  readonly meshed: number;
  /** Parts the delivered builds took from an earlier build. */
  readonly reused: number;
  /** Builds a newer edit stopped; they report no counts. */
  readonly superseded: number;
  /**
   * Per delivered build the operation tier served: `lane:hits/misses/missesSeenBefore/opaque`, where `hits` includes
   * the exact lane's calls a fast session held with exact provenance, served or declined (BP-6; split in `tierShare`).
   */
  readonly tier: readonly string[];
  /** Entries the step's builds evicted. */
  readonly evictions: number;
};

export type QualifyStep = {
  readonly index: number;
  readonly token: string;
  readonly geometry?: string;
  readonly phase?: string;
  readonly history?: number;
  readonly call?: number;
  readonly action?: string;
  readonly content?: string;
  /**
   * Stop-latency trial outcome. Its timings are data the summarizer reports, except `nextBuildAfterIssue`, which CI
   * bounds, and the superseded render's outcome, which CI requires to be `cancelled` for a pack trial.
   */
  readonly abort?: {
    /** The phase the supersede was placed on: the superseded build's `main()`, or its render's GLB pack. */
    readonly target?: 'main' | 'pack';
    readonly valid: boolean;
    /** The superseded render's operation outcome, for a pack trial. */
    readonly supersededRender?: string;
    /** Parts the superseded render packed into its GLB, for a pack trial. */
    readonly packParts?: number;
    /** Milliseconds from the supersede to the start of the committed edit's `main()`. */
    readonly nextBuildAfterIssue?: number;
  };
  readonly counts: QualifyCounts;
  /** What the PicoVoxel kernel ran in the step, from its spans; PicoVoxel models only. */
  readonly work?: PicovoxelWork;
  /** PicoVoxel: the largest resident byte estimate of the operation tier after a build of the step. */
  readonly tierResident?: number;
  /** PicoVoxel: how the tier's hits split between resident and shared calls, what was copied and refused (data). */
  readonly tierShare?: {
    readonly hits: number;
    readonly served: number;
    readonly declined: number;
    readonly copied: number;
    readonly copiedBytes: number;
    /** Fast entries matched by key that carried fast provenance: always 0, since provenance follows lineage. */
    readonly refused: number;
  };
  readonly output?: {
    readonly sha256?: string;
    readonly triangles?: number;
    /** Files of an export step (`edits`); the hash covers each file's name and bytes, in order. */
    readonly files?: number;
    readonly evaluated?: boolean;
    /** Topology and geometry of the rendered GLB, compared across hosts where bytes may differ. */
    readonly shape?: GlbShape;
  };
};

export type QualifyReport = {
  readonly model: string;
  readonly arm: string;
  readonly scenario: string;
  readonly complete?: boolean;
  readonly error?: string;
  readonly steps: readonly QualifyStep[];
};

export type QualifyOptions = {
  readonly model: string;
  readonly arm: 'off' | 'memory' | 'durable';
  readonly scenario: 'matrix' | 'scrub' | 'agent' | 'history' | 'abort' | 'edits';
  /** `single` is PicoVoxel's `serial`; `auto` selects PicoVoxel's multi artifact for its fast lane on Node. */
  readonly wasm?: 'single' | 'serial' | 'multi' | 'auto';
  readonly steps?: readonly string[];
  readonly histories?: number;
  readonly seed?: number;
  /** Milliseconds the arm may run before it is killed and fails with its label; 10 minutes by default. */
  readonly armTimeout?: number;
};

/** An arm's whole run, well inside the 30-minute `beforeAll` that waits for a batch of them. */
const defaultArmTimeout = 600_000;

/** A scratch directory for the reports of one test file. */
export const qualifyScratch = async (name: string): Promise<string> =>
  mkdtemp(join(tmpdir(), `compute-qualify-${name}-`));

/** Run one arm to completion. */
export const runQualifyArm = async (options: QualifyOptions, workspace: string): Promise<QualifyReport> => {
  const label = `${options.model}-${options.scenario}-${options.arm}-${options.wasm ?? 'single'}`;
  const out = join(workspace, `${label}.json`);
  const argv = [
    '--import',
    '@oxc-node/core/register',
    join(harness, 'qualify-arm.mts'),
    '--model',
    options.model,
    '--arm',
    options.arm,
    '--scenario',
    options.scenario,
    '--out',
    out,
    ...(options.wasm ? ['--wasm', options.wasm] : []),
    ...(options.steps ? ['--steps', options.steps.join(',')] : []),
    ...(options.histories === undefined ? [] : ['--histories', String(options.histories)]),
    ...(options.seed === undefined ? [] : ['--seed', String(options.seed)]),
  ];
  const child = spawn(process.execPath, argv, {
    cwd: repoRoot,
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    stderr += chunk;
  });
  const armTimeout = options.armTimeout ?? defaultArmTimeout;
  // Read after the child closes; a plain `let` narrows to its initial value across the callback.
  const killed = { byTimer: false };
  const timer = setTimeout(() => {
    killed.byTimer = true;
    child.kill('SIGKILL');
  }, armTimeout);
  const code = await new Promise<number>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (status) => {
      resolve(status ?? -1);
    });
  }).finally(() => {
    clearTimeout(timer);
  });
  if (killed.byTimer) {
    throw new Error(
      `qualification arm ${label} did not finish within ${armTimeout} ms (load ${loadavg()[0]!.toFixed(2)}):\n${stderr.slice(-4000)}`,
    );
  }
  if (code !== 0) {
    throw new Error(
      `qualification arm ${label} exited ${code} (load ${loadavg()[0]!.toFixed(2)}):\n${stderr.slice(-4000)}`,
    );
  }

  const report = JSON.parse(await readFile(out, 'utf8')) as QualifyReport;
  if (report.complete !== true) {
    throw new Error(`qualification arm ${label} is incomplete: ${report.error ?? 'no error recorded'}`);
  }

  return report;
};
