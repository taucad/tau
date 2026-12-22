// @vitest-environment node

/**
 * Offline corpus gate (blueprint `tscircuit-out-of-the-box-compatibility-blueprint` R8, R10, R19).
 *
 * Each board under `fixtures/corpus/boards/` is a Tau-authored tscircuit project that reproduces a
 * mechanism published tscircuit projects rely on. The test evaluates it through the kernel with the
 * network trapped and compares what it measures with the baseline recorded for the `@tscircuit/core`
 * version the kernel declares, `fixtures/corpus/baselines/core-<version>.json`.
 *
 * A baseline changes only on purpose. From `packages/plugins/tscircuit`, run
 *
 *   TAU_CORPUS_RECORD=1 npx vitest run src/corpus.test.ts
 *
 * (directly, so no Nx cache replays an earlier result), which rewrites the current engine's file,
 * keeping each board's settle-time budget, and review its diff. Without the variable a missing or
 * differing baseline fails the test. Other engines' files may hold pending upstream measurements
 * (`provenance: upstream-bun-probe`, from `scripts/acceptance.mts --record-pending`): evidence to
 * compare a later recording with, never a gate.
 */

import { existsSync } from 'node:fs';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { esbuildBundler } from '@taucad/esbuild';
import { createNodeIo } from '@taucad/geometry-core';
import { middleware } from '@taucad/middleware';
import { asKnownArtifact, defineRuntime } from '@taucad/runtime';
import { isRecordObject } from '@taucad/runtime/kernel';
import { createTestRuntimeClient } from '@taucad/runtime-testing';
import type { Node as GltfNode } from '@gltf-transform/core';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type * as GltfEngine from '#engine/gltf.js';
import { readElectricalGlb } from '#fixtures/electrical-glb.js';
import { measureBoard, measureCircuit, measureModelSources, measurePartAlignment } from '#fixtures/corpus/measure.js';
import type { BoardMeasurement, CircuitMeasurement, CorpusElement } from '#fixtures/corpus/measure.js';
import { tscircuitKernel } from '#tscircuit.kernel.js';

// =============================================================================
// Fixtures
// =============================================================================

const corpusDirectory = fileURLToPath(new URL('fixtures/corpus/', import.meta.url));
const boardsDirectory = join(corpusDirectory, 'boards');
const recording = process.env['TAU_CORPUS_RECORD'] === '1';

/** The entry of every corpus board: tscircuit's preview convention. */
const boardEntry = 'board.circuit.tsx';

/** Milliseconds. Settle-time budget a newly recorded board starts with; edit the baseline to change it. */
const defaultSettleBudget = 20_000;

type BoardBaseline = {
  /** Milliseconds the `pcb` view, which settles the circuit, may take. */
  readonly settleBudget: number;
  readonly circuit: CircuitMeasurement;
  readonly board: BoardMeasurement;
};

type EngineBaseline = {
  readonly engine: { readonly '@tscircuit/core': string };
  /** `tau-kernel`: recorded by this test. Anything else is evidence from another harness, never a gate. */
  readonly provenance: string;
  readonly note?: string;
  readonly boards: Record<string, BoardBaseline>;
};

/**
 * Parts whose model stands off its copper today, by board component name, and why. The gate fails on any other
 * misaligned part, even while recording. None is known: every pack model is placed from its own footprint's frame or
 * its pad fit's pairs (part-alignment audit A1, A2).
 */
const knownMisaligned: Readonly<Record<string, Readonly<Record<string, string>>>> = {};

/** The parts a board's alignment record calls misaligned. */
const misalignedParts = (alignment: Record<string, string> | undefined): string[] =>
  Object.entries(alignment ?? {})
    .filter(([, outcome]) => outcome.includes('misaligned'))
    .map(([name]) => name);

const coreVersion = tscircuitKernel().builtinDependencies?.['@tscircuit/core'];
const baselinePath = join(corpusDirectory, 'baselines', `core-${coreVersion ?? 'unknown'}.json`);

const readBoardFiles = async (directory: string): Promise<Record<string, string>> => {
  const entries = await readdir(directory, {
    recursive: true,
    withFileTypes: true,
  });
  const paths = entries.filter((item) => item.isFile()).map((item) => join(item.parentPath, item.name));
  const contents = await Promise.all(paths.map(async (path) => readFile(path, 'utf8')));
  return Object.fromEntries(paths.map((path, index) => [relative(directory, path), contents[index]!]));
};

const readBaseline = async (): Promise<EngineBaseline | undefined> => {
  if (!existsSync(baselinePath)) {
    return undefined;
  }
  const text = await readFile(baselinePath, 'utf8');
  return JSON.parse(text) as EngineBaseline;
};

// =============================================================================
// Test utilities
// =============================================================================

// The converter's input and output of the latest whole-board conversion: the model resolver's output, read for each
// part's model source, and the GLB it made, read for each part's alignment. The kernel converts again when a part drew
// no body or a checked model missed its copper, so the latest conversion is the one the board view shows.
const converterInputs = vi.hoisted(() => ({
  latest: undefined as readonly unknown[] | undefined,
  output: undefined as unknown,
}));
vi.mock('#engine/gltf.js', async (importOriginal) => {
  const original = await importOriginal<typeof GltfEngine>();
  return {
    ...original,
    convertCircuitJsonToGltf: async (...input: Parameters<typeof original.convertCircuitJsonToGltf>) => {
      const [circuitJson] = input;
      // A single-part probe (a passed-on model converted alone) is not the board.
      const output = await original.convertCircuitJsonToGltf(...input);
      if (circuitJson.some((element) => element.type === 'source_component')) {
        converterInputs.latest = circuitJson;
        converterInputs.output = output;
      }
      return output;
    },
  };
});

const fetchGuard = vi.fn((): never => {
  throw new Error('network access is not allowed during a tscircuit render');
});

const createRuntime = () =>
  defineRuntime({
    plugins: [middleware()],
    // The corpus gate runs locked (R8): remote models are placeholders.
    kernels: [tscircuitKernel({ parts: 'local' })],
    bundlers: [esbuildBundler()],
  });

type TestClient = ReturnType<typeof createTestRuntimeClient<ReturnType<typeof createRuntime>>>;
const clients = new Set<TestClient>();

const isElementArray = (value: unknown): value is CorpusElement[] =>
  Array.isArray(value) && value.every((element) => isRecordObject(element) && typeof element['type'] === 'string');

const hasMesh = (node: GltfNode): boolean =>
  node.getMesh() !== null || node.listChildren().some((child) => hasMesh(child));

/** Evaluates one board as the app does: the `pcb` view settles the circuit, then the `board` view converts it,
 * and the `schematic` view adds the warnings of its drawing. */
const measureCorpusBoard = async (files: Record<string, string>) => {
  const client = createTestRuntimeClient({ runtime: createRuntime(), files });
  clients.add(client);
  const document = client.open({ source: { path: boardEntry }, watch: false });
  converterInputs.latest = undefined;
  converterInputs.output = undefined;

  const started = performance.now();
  const pcbView = document.view('pcb');
  const pcb = await pcbView.rendering();
  pcbView.close();
  /** Milliseconds. */
  const settleTime = performance.now() - started;
  expect(pcb.superseded).toBe(false);

  const exported = await document.export('circuit');
  if (!exported.success) {
    throw new Error(exported.issues.map((issue) => issue.message).join('; '));
  }
  const parsed: unknown = JSON.parse(new TextDecoder().decode(exported.files[0].bytes));
  if (!isElementArray(parsed)) {
    throw new TypeError('Circuit JSON export is not an element array.');
  }

  const boardView = document.view('board');
  const outcome = await boardView.rendering();
  boardView.close();
  if (outcome.superseded) {
    throw new Error('Board render was superseded.');
  }
  const meshNodeNames = new Set<string>();
  const artifact = outcome.rendering.success ? asKnownArtifact(outcome.rendering.artifact) : undefined;
  if (artifact?.mimeType === 'model/gltf-binary') {
    // The final bytes carry valid part and electrical metadata: one component per designator and one for the board
    // (electronics viewer charter W2).
    const metadata = await readElectricalGlb(artifact.content);
    expect(metadata.issues).toEqual([]);
    const placed = new Set(
      parsed.filter(({ type }) => type === 'pcb_component').map((element) => element['source_component_id']),
    );
    const designators = parsed
      .filter((element) => element.type === 'source_component' && placed.has(element['source_component_id']))
      .map((element) => String(element['name']));
    const byName = (left: string, right: string): number => left.localeCompare(right);
    expect(metadata.topology?.components.map(({ name }) => name).toSorted(byName)).toEqual(
      ['Board', ...designators].toSorted(byName),
    );
    expect(metadata.electrical?.components).toHaveLength(designators.length);
    const io = await createNodeIo();
    const glb = await io.readBinary(artifact.content);
    for (const node of glb.getRoot().listNodes()) {
      if (hasMesh(node)) {
        meshNodeNames.add(node.getName());
      }
    }
  }
  // The schematic is drawn, and its warnings found, when a view first shows it: the board's own come with every view.
  const schematicView = document.view('schematic');
  const schematic = await schematicView.rendering();
  schematicView.close();
  if (schematic.superseded) {
    throw new Error('Schematic render was superseded.');
  }
  // Core quotes a component with the number of its render, which differs between the two halves' runs.
  const textOf = ({ message }: { readonly message: string }): string => message.replaceAll(/#\d+/gu, '');
  const boardIssues = new Set(outcome.rendering.issues.map((issue) => textOf(issue)));
  const schematicIssues = schematic.rendering.issues.filter((issue) => !boardIssues.has(textOf(issue)));
  document.close();
  const converterInput = converterInputs.latest;
  const converterOutput = converterInputs.output;
  if (!isElementArray(converterInput) || !(converterOutput instanceof ArrayBuffer)) {
    throw new TypeError('The board view did not convert the circuit.');
  }
  const io = await createNodeIo();
  const converterGlb = await io.readBinary(new Uint8Array(converterOutput));

  return {
    settleTime,
    circuit: await measureCircuit(parsed),
    board: measureBoard({
      circuitJson: parsed,
      rendered: artifact?.mimeType === 'model/gltf-binary',
      meshNodeNames,
      issueSeverities: [...outcome.rendering.issues, ...schematicIssues].map((issue) => issue.severity),
      modelSources: await measureModelSources(parsed, converterInput),
      alignment: measurePartAlignment(parsed, converterInput, converterGlb),
    }),
  };
};

beforeAll(() => {
  vi.stubGlobal('fetch', fetchGuard);
});

afterEach(async () => {
  await Promise.all([...clients].map(async (client) => client.shutdown()));
  clients.clear();
  expect(fetchGuard).not.toHaveBeenCalled();
});

afterAll(() => {
  vi.unstubAllGlobals();
});

// =============================================================================
// Tests
// =============================================================================

const boardEntries = await readdir(boardsDirectory, { withFileTypes: true });
const boardIds = boardEntries
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .toSorted();

describe(`tscircuit corpus on @tscircuit/core ${coreVersion ?? 'unknown'}`, () => {
  it('should declare the engine version its baselines are keyed by', () => {
    expect(coreVersion).toMatch(/^\d+\.\d+\.\d+$/);
    expect(boardIds.length).toBeGreaterThan(0);
  });

  it.each(boardIds)('should match the recorded baseline for %s', { timeout: 300_000 }, async (boardId) => {
    const files = await readBoardFiles(join(boardsDirectory, boardId));
    expect(Object.keys(files)).toContain(boardEntry);

    const measured = await measureCorpusBoard(files);
    // A new misalignment fails even a recording: it is a defect to fix, not a baseline to accept.
    expect(misalignedParts(measured.board.alignment).toSorted()).toEqual(
      Object.keys(knownMisaligned[boardId] ?? {}).toSorted(),
    );
    const baseline = await readBaseline();
    const recorded = baseline?.provenance === 'tau-kernel' ? baseline.boards[boardId] : undefined;

    if (recording) {
      const settleBudget = recorded?.settleBudget ?? defaultSettleBudget;
      const next: EngineBaseline = {
        engine: { '@tscircuit/core': coreVersion ?? 'unknown' },
        provenance: 'tau-kernel',
        note: 'Recorded by src/corpus.test.ts with TAU_CORPUS_RECORD=1; review the diff before committing.',
        boards: {
          ...(baseline?.provenance === 'tau-kernel' ? baseline.boards : {}),
          [boardId]: {
            settleBudget,
            circuit: measured.circuit,
            board: measured.board,
          },
        },
      };
      await writeFile(baselinePath, `${JSON.stringify(next, null, 2)}\n`);
      expect(await readBaseline()).toEqual(next);
      return;
    }

    if (!recorded) {
      const evidence =
        baseline && baseline.provenance !== 'tau-kernel'
          ? ` It holds ${baseline.provenance} evidence only: record, then compare the diff with it.`
          : '';
      throw new Error(
        `No Tau-recorded corpus baseline for board "${boardId}" on @tscircuit/core ${coreVersion ?? 'unknown'} ` +
          `(${relative(corpusDirectory, baselinePath)}). Record one with TAU_CORPUS_RECORD=1 and review it.${evidence}`,
      );
    }
    expect(measured.circuit).toEqual(recorded.circuit);
    // `componentsWithoutBody: []` asserts that every `cad_component` has a body (offline, remote
    // models get placeholder bodies).
    expect(measured.board).toEqual(recorded.board);
    expect(measured.settleTime).toBeLessThan(recorded.settleBudget);
  });
});
