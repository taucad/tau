#!/usr/bin/env -S node --import @oxc-node/core/register
/**
 * Acceptance check for tscircuit compatibility: renders tscircuit's published
 * `standard-jst-programmer` board (or a corpus board) and prints the corpus gate's measurements.
 *
 * Blueprint `tscircuit-out-of-the-box-compatibility-blueprint`, WP2 (R8, R10, R19). The project is
 * fetched at the release and commit pinned in `acceptance-project.json`, every file checked against
 * its SHA-256 there, into a cache directory outside the repository: its source embeds vendor-derived
 * footprint geometry, so it is never committed. Files come from tscircuit's registry API, with
 * GitHub raw at the pinned commit as the fallback. Not part of any test run: it needs the network.
 *
 * Modes:
 *   (default)          Render through Tau's kernel in-process under the locked acquisition profile
 *                      (`parts: 'local'`, an empty asset store): settle time, error counts by type, traces,
 *                      vias, route hash, sheets and the `board` view's bodies and issues.
 *   --acquisition open Render with the kernel's default `parts: 'online'` instead: 3D models on tscircuit's
 *                      model CDN are downloaded into an in-memory asset store that ends with the run, so no
 *                      vendor bytes are written. `models` reports the placeholder bodies left.
 *   --upstream <dir>   Settle the same project with the upstream tscircuit install in <dir> under
 *                      bun (scripts/acceptance-upstream.mts), placement gate off unless
 *                      --placement-gate, and compare with the pinned upstream measurement.
 *   --board <id>       Use src/fixtures/corpus/boards/<id> instead of the fetched project (offline).
 *   --record-pending   With --upstream and --board: write the measurement as the pending baseline
 *                      src/fixtures/corpus/baselines/core-<version>.json, provenance
 *                      `upstream-bun-probe`, unless a Tau-recorded baseline exists there.
 *   --out <file>       Also write the JSON result to <file>.
 *   --acquisition <p>  `locked` (default) or `open`, as above; the pinned circuit expectation holds for both.
 *
 * Optional env vars:
 *   TAU_ACCEPTANCE_CACHE   Where fetched files are kept (default: <os tmpdir>/tau-tscircuit-acceptance)
 *
 * Usage:
 *   node --import @oxc-node/core/register packages/plugins/tscircuit/scripts/acceptance.mts
 *   node --import @oxc-node/core/register packages/plugins/tscircuit/scripts/acceptance.mts --upstream /path/to/tscircuit-install
 *
 * Exit codes:
 *   0  Measured; any pinned expectation for this engine matched
 *   1  Bad arguments or a render failure
 *   2  Network failure or a file whose hash does not match the manifest
 *   3  Missing dependency (bun for --upstream)
 *   4  Measured, but differs from the pinned expectation for this engine
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import process from 'node:process';
import { parseArgs } from 'node:util';

import { esbuildBundler } from '@taucad/esbuild';
import { createNodeIo } from '@taucad/geometry-core';
import { middleware } from '@taucad/middleware';
import { asKnownArtifact, defineRuntime } from '@taucad/runtime';
import { createRuntimeClient } from '@taucad/runtime/client';
import { fromMemoryFs } from '@taucad/runtime/filesystem';
import { assertRootedPath, isRecordObject } from '@taucad/runtime/kernel';
import { inProcessTransport } from '@taucad/runtime/transport/in-process';
import type { Node as GltfNode } from '@gltf-transform/core';

import { measureBoard, measureCircuit, probeRouteSha256 } from '#fixtures/corpus/measure.js';
import type { CircuitMeasurement, CorpusElement } from '#fixtures/corpus/measure.js';
import { tscircuitKernel } from '#tscircuit.kernel.js';

const packageRoot = resolve(import.meta.dirname, '..');
const repoRoot = resolve(packageRoot, '../../..');
const corpusDirectory = join(packageRoot, 'src/fixtures/corpus');
const registryApi = 'https://registry-api.tscircuit.com';

/** A failure that maps to one of the documented exit codes. */
class ExitError extends Error {
  public readonly code: number;

  public constructor(message: string, code: number) {
    super(message);
    this.code = code;
  }
}

type Expectation = Partial<CircuitMeasurement> & {
  readonly probeRouteSha256?: string;
  readonly evidence?: string;
};

type Manifest = {
  readonly project: string;
  readonly packageReleaseId: string;
  readonly commit: string;
  readonly entry: string;
  readonly files: Record<string, { readonly sha256: string; readonly bytes: number }>;
  readonly expected: {
    readonly upstream: Record<string, Expectation>;
    readonly tau: Record<string, Expectation>;
  };
};

type Measurement = {
  readonly [key: string]: unknown;
  readonly engine: string;
  /** Milliseconds the circuit took to settle. */
  readonly settleTime: number;
  readonly circuit: CircuitMeasurement;
  readonly probeRouteSha256: string;
  readonly firstErrors: readonly string[];
};

const sha256 = (bytes: Uint8Array<ArrayBuffer>): string => createHash('sha256').update(bytes).digest('hex');

// =============================================================================
// Sources
// =============================================================================

const fetchVerified = async (manifest: Manifest, path: string): Promise<Uint8Array<ArrayBuffer>> => {
  const { sha256: expected } = manifest.files[path]!;
  const attempts: Array<[source: string, load: () => Promise<Uint8Array<ArrayBuffer>>]> = [
    [
      'registry',
      async () => {
        const query = new URLSearchParams([
          ['package_release_id', manifest.packageReleaseId],
          ['file_path', path],
        ]);
        const response = await fetch(`${registryApi}/package_files/get?${query.toString()}`);
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }
        const body: unknown = await response.json();
        const file = isRecordObject(body) ? body['package_file'] : undefined;
        const text = isRecordObject(file) ? file['content_text'] : undefined;
        if (typeof text !== 'string') {
          throw new TypeError('no content_text');
        }
        return new TextEncoder().encode(text);
      },
    ],
    [
      'github',
      async () => {
        const response = await fetch(
          `https://raw.githubusercontent.com/${manifest.project}/${manifest.commit}/${path}`,
        );
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }
        return new Uint8Array(await response.arrayBuffer());
      },
    ],
  ];
  const failures: string[] = [];
  for (const [source, load] of attempts) {
    try {
      // oxlint-disable-next-line eslint/no-await-in-loop -- GitHub is a fallback, tried only after the registry fails.
      const bytes = await load();
      if (sha256(bytes) === expected) {
        return bytes;
      }
      failures.push(`${source}: SHA-256 ${sha256(bytes)} does not match the manifest`);
    } catch (error) {
      failures.push(`${source}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  throw new ExitError(`Could not fetch ${path}: ${failures.join('; ')}`, 2);
};

/** Fetches the pinned project into the cache, reusing files whose hash still matches. */
const fetchProject = async (manifest: Manifest): Promise<string> => {
  const cacheRoot = resolve(process.env['TAU_ACCEPTANCE_CACHE'] ?? join(tmpdir(), 'tau-tscircuit-acceptance'));
  if (!relative(repoRoot, cacheRoot).startsWith('..')) {
    throw new ExitError(`TAU_ACCEPTANCE_CACHE must be outside the repository: ${cacheRoot}`, 1);
  }
  const directory = join(cacheRoot, manifest.commit);
  await Promise.all(
    Object.entries(manifest.files).map(async ([path, { sha256: expected }]) => {
      const target = join(directory, path);
      if (existsSync(target) && sha256(new Uint8Array(await readFile(target))) === expected) {
        return;
      }
      const bytes = await fetchVerified(manifest, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, bytes);
    }),
  );
  return directory;
};

const readProjectFiles = async (directory: string): Promise<Record<string, string>> => {
  const entries = await readdir(directory, {
    recursive: true,
    withFileTypes: true,
  });
  const paths = entries
    .filter((item) => item.isFile() && /\.(?:tsx?|json)$/u.test(item.name))
    .map((item) => join(item.parentPath, item.name));
  const contents = await Promise.all(paths.map(async (path) => readFile(path, 'utf8')));
  return Object.fromEntries(paths.map((path, index) => [relative(directory, path), contents[index]!]));
};

// =============================================================================
// Measurement
// =============================================================================

/** A view that did not render fails the run (exit 1), naming its issues. */
const renderFailure = (view: string, issues: ReadonlyArray<{ readonly message: string }>): ExitError =>
  new ExitError(`The ${view} view failed to render: ${issues.map((issue) => issue.message).join('; ')}`, 1);

const isElementArray = (value: unknown): value is CorpusElement[] =>
  Array.isArray(value) && value.every((element) => isRecordObject(element) && typeof element['type'] === 'string');

const hasMesh = (node: GltfNode): boolean =>
  node.getMesh() !== null || node.listChildren().some((child) => hasMesh(child));

const measureThroughKernel = async (
  directory: string,
  entry: string,
  acquisition: 'open' | 'locked',
): Promise<Measurement> => {
  const files = await readProjectFiles(directory);
  const runtime = defineRuntime({
    plugins: [middleware()],
    kernels: [tscircuitKernel({ parts: acquisition === 'open' ? 'online' : 'local' })],
    bundlers: [esbuildBundler()],
  });
  const client = createRuntimeClient({
    transport: inProcessTransport({
      runtime,
      fileSystem: fromMemoryFs(
        Object.fromEntries(Object.entries(files).map(([path, content]) => [assertRootedPath(path), content])),
      ),
    }),
  });
  try {
    const document = client.open({ source: { path: entry }, watch: false });
    const started = performance.now();
    const pcbView = document.view('pcb');
    const pcb = await pcbView.rendering();
    pcbView.close();
    const settleTime = Math.round(performance.now() - started);
    if (pcb.superseded) {
      throw new ExitError('The pcb render was superseded.', 1);
    }
    if (!pcb.rendering.success) {
      throw renderFailure('pcb', pcb.rendering.issues);
    }

    const exported = await document.export('circuit');
    if (!exported.success) {
      throw new ExitError(`Circuit export failed: ${exported.issues.map((issue) => issue.message).join('; ')}`, 1);
    }
    const circuitJson: unknown = JSON.parse(new TextDecoder().decode(exported.files[0].bytes));
    if (!isElementArray(circuitJson)) {
      throw new ExitError('Circuit JSON export is not an element array.', 1);
    }

    const boardStarted = performance.now();
    const boardView = document.view('board');
    const board = await boardView.rendering();
    boardView.close();
    /** Milliseconds the 3D conversion took. */
    const boardTime = Math.round(performance.now() - boardStarted);
    if (board.superseded) {
      throw new ExitError('The board render was superseded.', 1);
    }
    if (!board.rendering.success) {
      throw renderFailure('board', board.rendering.issues);
    }
    const artifact = asKnownArtifact(board.rendering.artifact);
    const meshNodeNames = new Set<string>();
    if (artifact?.mimeType === 'model/gltf-binary') {
      const io = await createNodeIo();
      const glb = await io.readBinary(artifact.content);
      for (const node of glb.getRoot().listNodes()) {
        if (hasMesh(node)) {
          meshNodeNames.add(node.getName());
        }
      }
    }
    document.close();
    const pcbMessages = new Set(pcb.rendering.issues.map((issue) => issue.message));
    const placeholderReasons = board.rendering.issues.flatMap((issue) =>
      isRecordObject(issue.details) && issue.details['kind'] === 'model-placeholder'
        ? [String(issue.details['cause'] ?? issue.details['reason'])]
        : [],
    );

    return {
      engine: tscircuitKernel().builtinDependencies?.['@tscircuit/core'] ?? 'unknown',
      settleTime,
      circuit: await measureCircuit(circuitJson),
      probeRouteSha256: await probeRouteSha256(circuitJson),
      firstErrors: circuitJson
        .filter((element) => element.type.endsWith('_error'))
        .slice(0, 8)
        .map((element) => `${element.type}: ${String(element['message']).slice(0, 240)}`),
      pcbIssues: pcb.rendering.issues.length,
      boardTime,
      board: measureBoard({
        circuitJson,
        rendered: artifact?.mimeType === 'model/gltf-binary',
        meshNodeNames,
        issueSeverities: board.rendering.issues.map((issue) => issue.severity),
      }),
      models: {
        acquisition,
        placeholders: placeholderReasons.length,
        placeholderReasons: Object.fromEntries(
          [...new Set(placeholderReasons)].map((reason) => [
            reason,
            placeholderReasons.filter((entry) => entry === reason).length,
          ]),
        ),
      },
      // The board view repeats the evaluation's issues; these are the ones only the 3D conversion adds.
      boardOnlyIssues: board.rendering.issues
        .filter((issue) => !pcbMessages.has(issue.message))
        .map((issue) => `${issue.severity}: ${issue.message}`),
    };
  } finally {
    await client.shutdown();
  }
};

const measureUpstream = async ({
  directory,
  entry,
  installDirectory,
  placementGate,
}: {
  readonly directory: string;
  readonly entry: string;
  readonly installDirectory: string;
  readonly placementGate: boolean;
}): Promise<Measurement> => {
  if (spawnSync('bun', ['--version']).status !== 0) {
    throw new ExitError('bun is required for --upstream', 3);
  }
  if (!existsSync(join(installDirectory, 'node_modules/@tscircuit/core/package.json'))) {
    throw new ExitError(`No @tscircuit/core under ${installDirectory}/node_modules`, 1);
  }
  // The project resolves `react` and its JSX runtime from the upstream install.
  const work = await mkdtemp(join(tmpdir(), 'tau-tscircuit-upstream-'));
  try {
    await cp(directory, work, { recursive: true });
    await symlink(join(installDirectory, 'node_modules'), join(work, 'node_modules'), 'dir');
    const result = spawnSync(
      'bun',
      [
        join(import.meta.dirname, 'acceptance-upstream.mts'),
        installDirectory,
        work,
        entry,
        ...(placementGate ? ['--placement-gate'] : []),
      ],
      { cwd: packageRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
    );
    if (result.status !== 0) {
      throw new ExitError(`Upstream run failed:\n${result.stderr.slice(-4000)}`, 1);
    }
    const line = result.stdout.trim().split('\n').at(-1) ?? '';
    return JSON.parse(line) as Measurement;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
};

/** Fields of `expected` whose value differs from the measurement. */
const compare = (measurement: Measurement, expected: Expectation | undefined): string[] => {
  if (!expected) {
    return [];
  }
  const actual: Record<string, unknown> = {
    ...measurement.circuit,
    probeRouteSha256: measurement.probeRouteSha256,
  };
  return Object.entries(expected)
    .filter(([key]) => key !== 'evidence')
    .filter(([key, value]) => JSON.stringify(actual[key]) !== JSON.stringify(value))
    .map(([key, value]) => `${key}: expected ${JSON.stringify(value)}, measured ${JSON.stringify(actual[key])}`);
};

/** Writes an upstream measurement of a corpus board as the pending baseline for its engine. */
const recordPendingBaseline = async (board: string, measurement: Measurement): Promise<void> => {
  const baselinePath = join(corpusDirectory, 'baselines', `core-${measurement.engine}.json`);
  const existing: unknown = existsSync(baselinePath) ? JSON.parse(await readFile(baselinePath, 'utf8')) : undefined;
  if (isRecordObject(existing) && existing['provenance'] === 'tau-kernel') {
    throw new ExitError(`${baselinePath} is Tau-recorded; not overwriting it with upstream evidence`, 1);
  }
  const boards = isRecordObject(existing) && isRecordObject(existing['boards']) ? existing['boards'] : {};
  const pending = {
    engine: { '@tscircuit/core': measurement.engine },
    provenance: 'upstream-bun-probe',
    note:
      'Pending: measured upstream with scripts/acceptance.mts --upstream --record-pending (bun, Tau platform ' +
      'object plus placementDrcChecksDisabled), not through Tau. The corpus test never gates on it; when the ' +
      'kernel moves to this engine, re-record with TAU_CORPUS_RECORD=1 and compare the diff with these numbers.',
    platform: measurement['platform'],
    boards: { ...boards, [board]: { circuit: measurement.circuit } },
  };
  await writeFile(baselinePath, `${JSON.stringify(pending, null, 2)}\n`);
};

// =============================================================================
// Entry point
// =============================================================================

const main = async (): Promise<number> => {
  const { values } = parseArgs({
    options: {
      upstream: { type: 'string' },
      acquisition: { type: 'string', default: 'locked' },
      board: { type: 'string' },
      out: { type: 'string' },
      'placement-gate': { type: 'boolean', default: false },
      'record-pending': { type: 'boolean', default: false },
    },
  });
  if (values['record-pending'] && !(values.upstream && values.board && !values['placement-gate'])) {
    throw new ExitError('--record-pending needs --upstream and --board, without --placement-gate', 1);
  }
  const { acquisition } = values;
  if (acquisition !== 'open' && acquisition !== 'locked') {
    throw new ExitError('--acquisition is open or locked', 1);
  }
  const manifest = JSON.parse(await readFile(join(import.meta.dirname, 'acceptance-project.json'), 'utf8')) as Manifest;

  const directory = values.board ? join(corpusDirectory, 'boards', values.board) : await fetchProject(manifest);
  const entry = values.board ? 'board.circuit.tsx' : manifest.entry;
  if (!existsSync(join(directory, entry))) {
    throw new ExitError(`No entry ${entry} in ${directory}`, 1);
  }

  const mode = values.upstream ? 'upstream' : 'tau';
  const measurement = values.upstream
    ? await measureUpstream({
        directory,
        entry,
        installDirectory: resolve(values.upstream),
        placementGate: values['placement-gate'],
      })
    : await measureThroughKernel(directory, entry, acquisition);
  // Pinned expectations describe the acceptance project with the placement gate off.
  const expected =
    values.board === undefined && !values['placement-gate'] ? manifest.expected[mode][measurement.engine] : undefined;
  const differences = compare(measurement, expected);

  const result = {
    mode,
    source: values.board
      ? { corpusBoard: values.board }
      : {
          project: manifest.project,
          packageReleaseId: manifest.packageReleaseId,
          commit: manifest.commit,
          entry,
        },
    ...measurement,
    expectation: expected
      ? {
          evidence: expected.evidence,
          matches: differences.length === 0,
          differences,
        }
      : null,
  };
  const text = `${JSON.stringify(result, null, 2)}\n`;
  process.stdout.write(text);
  if (values.out) {
    await writeFile(values.out, text);
  }

  if (values['record-pending'] && values.board) {
    await recordPendingBaseline(values.board, measurement);
  }
  return differences.length === 0 ? 0 : 4;
};

try {
  process.exit(await main());
} catch (error) {
  console.error('acceptance failed:', error instanceof Error ? error.message : error);
  process.exit(error instanceof ExitError ? error.code : 1);
}
