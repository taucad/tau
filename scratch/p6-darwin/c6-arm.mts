/**
 * C6 baseline arm: one process = one fixture x arm x wasm x repetition, driven through Tau's public runtime client
 * (in-process transport, as `createNodeClient` and `qualify-arm.mts` do), the real PicoVoxel kernel, esbuild and the
 * UI's production middleware preset. Nothing in Tau is patched: every count comes from runtime telemetry, the
 * geometry-cache middleware's debug logs, the kernel's own session logs, and (traced arm only) `[c6]` lines the
 * scratch copy of the model prints around each feature.
 *
 * Usage (from a directory whose node_modules resolves @taucad/*, e.g. /tmp/claude-0/c6 -> apps/runtime-e2e):
 *   node --import file:///home/user/tau/node_modules/@oxc-node/core/register.mjs c6-arm.mts \
 *     --fixture lead-screw-stage --arm memory --wasm serial [--trace] [--scenario edits|restore] --out x.json
 *
 * --arm      off (compute off: the recompute reference) | memory (the UI default) | durable (node:sqlite store)
 * --scenario edits    the edit script: open, (d) GLB+STL, (a), (b), (c), warm (d)
 *            restore  durable only: host 1 renders then exports GLB and STL and shuts down, host 2 (a new client on
 *                     the same store) does the same; counts what host 2 recomputed (the taucad/tau#342 pattern)
 */
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { cpus, loadavg, totalmem, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { asKnownArtifact, createRuntimeClient } from '@taucad/runtime/client';
import { inProcessTransport } from '@taucad/runtime/transport/in-process';
import { fromNodeFs } from '@taucad/runtime/filesystem/node';
import { createSqliteComputeEngine, fromSqlite } from '@taucad/runtime/node';
import { esbuild } from '@taucad/esbuild';
import { geometryCache, gltfEdgeDetection, parameterFileResolver, parameterUnits } from '@taucad/middleware';
import { picovoxel } from '@taucad/picovoxel';
import { defineRuntime } from '@taucad/runtime/worker';
import { fixtures, traceMain, traceSuffix, type Edit, type SourceEdit } from './fixtures.mts';

const { values } = parseArgs({
  options: {
    fixture: { type: 'string' },
    arm: { type: 'string', default: 'memory' },
    wasm: { type: 'string', default: 'serial' },
    scenario: { type: 'string', default: 'edits' },
    trace: { type: 'boolean', default: false },
    /** restore only: issue render, GLB and STL back to back without the idle gap between steps (the #342 burst). */
    burst: { type: 'boolean', default: false },
    rep: { type: 'string', default: '0' },
    out: { type: 'string' },
    /** Kernel option (C3 N5): a host memory policy that should not change geometry identity. */
    recycleHeapBytes: { type: 'string' },
    /** JSON merged over the fixture's base parameters (e.g. a finer voxelSize). */
    params: { type: 'string' },
  },
});
const fixture = fixtures[values.fixture ?? ''];
if (!fixture) throw new Error(`unknown fixture ${values.fixture}; known: ${Object.keys(fixtures).join(', ')}`);
const arm = values.arm as 'off' | 'memory' | 'durable';
if (!['off', 'memory', 'durable'].includes(arm)) throw new Error(`unknown arm ${arm}`);
const scenario = values.scenario as 'edits' | 'restore' | 'revisit';
if (!['edits', 'restore', 'revisit'].includes(scenario)) throw new Error(`unknown scenario ${scenario}`);
if (scenario === 'restore' && arm !== 'durable') throw new Error('restore needs the durable arm');

const examples = `${process.env.TAU_ROOT ?? '/home/user/tau'}/libs/tau-examples/src/kernels/picovoxel`;
const scratch = mkdtempSync(join(tmpdir(), `c6-${fixture.name}-${arm}-`));
const project = join(scratch, 'project');
cpSync(join(examples, fixture.example), project, { recursive: true });

const replaceOnce = (text: string, edit: SourceEdit): string => {
  const first = text.indexOf(edit.from);
  if (first < 0 || text.indexOf(edit.from, first + 1) >= 0)
    throw new Error(`edit for ${edit.file} must match exactly once: ${edit.from.slice(0, 80)}`);
  return text.slice(0, first) + edit.to + text.slice(first + edit.from.length);
};
const read = (file: string) => readFileSync(join(project, file), 'utf8');
const write = (file: string, text: string) => writeFileSync(join(project, file), text);

if (values.trace) {
  const touched = new Set<string>();
  for (const edit of fixture.trace) {
    write(edit.file, replaceOnce(read(edit.file), edit));
    touched.add(edit.file);
  }
  const main = read(fixture.mainFile);
  if (!traceMain.pattern.test(main)) throw new Error('main signature not found');
  write(fixture.mainFile, main.replace(traceMain.pattern, `$1 ${traceMain.insert}`));
  touched.add(fixture.mainFile);
  for (const file of touched) write(file, read(file) + traceSuffix);
}
const original = new Map<string, string>();
const remember = (file: string) => original.has(file) || original.set(file, read(file));

// ---- observation ----
const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const state = { telemetry: [] as any[], logs: [] as string[], trace: [] as string[] };
const consoleLog = console.log.bind(console);
console.log = (...args: unknown[]) => {
  const line = args.map(String).join(' ');
  if (line.startsWith('[c6] ')) state.trace.push(line.slice(5));
  else consoleLog(...args);
};

const store =
  arm === 'durable' ? { directory: join(scratch, 'compute'), engine: undefined as any } : undefined;
const runtime = defineRuntime({
  plugins: [
    picovoxel({
      kernels: {
        default: {
          wasm: values.wasm as any,
          ...(values.recycleHeapBytes ? { recycleHeapBytes: Number(values.recycleHeapBytes) } : {}),
        },
      },
    }),
    esbuild(),
  ],
  middleware: [parameterFileResolver(), parameterUnits(), geometryCache(), gltfEdgeDetection()],
} as any);

const openClient = () => {
  if (store) store.engine = createSqliteComputeEngine({ directory: store.directory });
  const compute: any =
    arm === 'durable'
      ? { mode: 'durable', store: fromSqlite({ store: store!.engine, workspace: project }) }
      : { mode: arm };
  const client = createRuntimeClient({
    transport: inProcessTransport({ runtime, fileSystem: fromNodeFs(project), compute } as any),
  });
  client.on('telemetry', (batch: any) => state.telemetry.push(...batch.entries));
  client.on('log', (entry: any) => state.logs.push(`${entry.level}: ${String(entry.message)}`));
  return client;
};

const summarize = () => {
  const spans: Record<string, { count: number; ms: number }> = {};
  const publications: Record<string, number> = {};
  for (const entry of state.telemetry) {
    const span = (spans[entry.name] ??= { count: 0, ms: 0 });
    span.count += 1;
    span.ms += entry.duration ?? 0;
    if (entry.name === 'kernel.compute.publication') {
      const detail = entry.detail ?? entry.attributes ?? {};
      const key = detail.reason === undefined ? String(detail.status) : `${detail.status}:${detail.reason}`;
      publications[key] = (publications[key] ?? 0) + 1;
    }
  }
  for (const span of Object.values(spans)) span.ms = +span.ms.toFixed(1);
  const cache: Record<string, number> = {};
  const keys: string[] = [];
  const builds = { fast: 0, exact: 0 };
  let nativeBytes = 0;
  let heapBytes = 0;
  const recycles: string[] = [];
  for (const line of state.logs) {
    const hit = /Geometry (build|mesh|export) cache (\S+) for/u.exec(line);
    if (hit) cache[`${hit[1]}.${hit[2]}`] = (cache[`${hit[1]}.${hit[2]}`] ?? 0) + 1;
    const key = /Geometry (build|mesh|export) cache (\S+) for (\S+)/u.exec(line);
    if (key) keys.push(`${key[1]}:${key[2]}:${key[3]}`);
    const session = /PicoVoxel session variant=\S+ pthreads=\d+ lane=(fast|exact)/u.exec(line);
    if (session) builds[session[1] as 'fast' | 'exact'] += 1;
    const memory = /PicoVoxel session memory native=(\d+) heap=(\d+)/u.exec(line);
    if (memory) {
      nativeBytes = Math.max(nativeBytes, Number(memory[1]));
      heapBytes = Math.max(heapBytes, Number(memory[2]));
    }
    if (line.includes('PicoVoxel recycled')) recycles.push(line);
  }
  const warnings = state.logs.filter((line) => line.startsWith('warn') || line.startsWith('error')).map((l) => l.slice(0, 300));
  const pick = (name: string) => spans[name] ?? { count: 0, ms: 0 };
  return {
    builds,
    cache,
    keys,
    publicationDetails: state.telemetry
      .filter((entry) => entry.name === 'kernel.compute.publication')
      .map((entry) => {
        const { status, reason, duration, actionDigest } = entry.detail ?? entry.attributes ?? {};
        return { status, reason, duration, actionDigest };
      }),
    publications,
    phases: {
      bundle: pick('kernel.bundle'),
      compute: pick('kernel.compute'),
      execute: pick('kernel.execute'),
      meshCompute: pick('kernel.mesh-compute'),
      mesh: pick('kernel.mesh'),
      exportCompute: pick('kernel.export-compute'),
      evaluate: pick('kernel.evaluate'),
      render: pick('kernel.render'),
      export: pick('kernel.export'),
    },
    tessellation: state.telemetry
      .filter((entry) => entry.name === 'kernel.mesh')
      .map((entry) => (entry.detail ?? entry.attributes ?? {})['tessellation.effective.triangles']),
    trace: [...state.trace],
    memory: {
      sessionNativeBytes: nativeBytes,
      sessionHeapBytes: heapBytes,
      rssBytes: process.memoryUsage().rss,
      maxRssBytes: process.resourceUsage().maxRSS * 1024,
    },
    recycles,
    warnings,
    tierSpans: state.telemetry
      .filter((entry) => Object.keys(entry.detail ?? entry.attributes ?? {}).some((k) => k.startsWith('tier.')))
      .map((entry) => {
        const detail = entry.detail ?? entry.attributes ?? {};
        return {
          name: entry.name,
          duration: entry.duration,
          ...Object.fromEntries(Object.entries(detail).filter(([k]) => k.startsWith('tier.') || /lane|variant|outcome|main\.calls|kernel\.calls/u.test(k))),
        };
      }),
  };
};

const report: any = {
  fixture: fixture.name,
  arm,
  wasm: values.wasm,
  scenario: values.burst ? `${scenario}-burst` : scenario,
  traced: values.trace,
  rep: Number(values.rep),
  host: { node: process.version, cpu: cpus()[0]?.model, cpus: cpus().length, totalmem: totalmem() },
  steps: [] as any[],
};
const save = () => {
  if (!values.out) return;
  mkdirSync(dirname(resolve(values.out)), { recursive: true });
  writeFileSync(resolve(values.out), JSON.stringify(report, null, 1));
};

const settle = async () => {
  // Publications settle after the result: wait for 300 ms of quiet telemetry (at most 10 s), outside the wall time.
  for (let quiet = 0, seen = -1, waited = 0; quiet < 300 && waited < 10_000; waited += 25) {
    await new Promise((done) => setTimeout(done, 25));
    quiet = state.telemetry.length === seen ? quiet + 25 : 0;
    seen = state.telemetry.length;
  }
};
const measure = async (
  step: string,
  fields: Record<string, unknown>,
  act: () => Promise<any>,
  options: { idle?: boolean; reset?: boolean } = {},
) => {
  if (options.reset !== false) {
    state.telemetry.length = 0;
    state.logs.length = 0;
    state.trace.length = 0;
  }
  const load = loadavg()[0];
  const start = performance.now();
  const output = await act();
  const wallMs = +(performance.now() - start).toFixed(1);
  if (options.idle !== false) await settle();
  const entry = { step, ...fields, wallMs, load, output, ...summarize() };
  report.steps.push(entry);
  save();
  process.stderr.write(
    `[c6] ${fixture.name} ${arm}/${values.wasm}${values.trace ? '/trace' : ''} ${step}: ${wallMs.toFixed(0)} ms builds=${JSON.stringify(entry.builds)} cache=${JSON.stringify(entry.cache)} pub=${JSON.stringify(entry.publications)}\n`,
  );
  return entry;
};

const renderOf = async (view: any) => {
  const outcome = await view.rendering();
  if (outcome.superseded) throw new Error('render superseded');
  if (!outcome.rendering.success) throw new Error(`render failed: ${JSON.stringify(outcome.rendering.issues).slice(0, 800)}`);
  const artifact = asKnownArtifact(outcome.rendering.artifact);
  if (artifact?.mimeType !== 'model/gltf-binary') throw new Error(`expected GLB, got ${artifact?.mimeType}`);
  return { bytes: artifact.content.byteLength, sha256: sha256(artifact.content) };
};
const exportOf = async (document: any, format: 'glb' | 'stl') => {
  const result = await document.export(format);
  if (!result.success) throw new Error(`${format} export failed: ${JSON.stringify(result.issues).slice(0, 800)}`);
  const hash = createHash('sha256');
  let bytes = 0;
  for (const file of result.files) {
    hash.update(file.name);
    hash.update(file.bytes);
    bytes += file.bytes.byteLength;
  }
  return { files: result.files.length, bytes, sha256: hash.digest('hex') };
};

const overrides = values.params ? (JSON.parse(values.params) as Record<string, unknown>) : {};
const params = (extra: Record<string, unknown> = {}) => ({ ...fixture.base, ...overrides, ...extra });
const content = { content: { includeEdges: true, includeTopology: true } };

const applySource = (edit: Edit & { kind: 'source' }) => {
  const stage: Record<string, string> = {};
  for (const change of edit.edits) {
    remember(change.file);
    const next = replaceOnce(read(change.file), change);
    write(change.file, next);
    stage[change.file] = next;
  }
  return stage;
};
const revertSource = (edit: Edit & { kind: 'source' }) => {
  const stage: Record<string, string> = {};
  for (const change of edit.edits) {
    const text = original.get(change.file)!;
    write(change.file, text);
    stage[change.file] = text;
  }
  return stage;
};

const editsScenario = async () => {
  const client = openClient();
  await client.connect();
  const document: any = client.open({ source: { path: fixture.mainFile }, parameters: params(), watch: false } as any);
  const view = document.view('model', content);
  const update = async (change: Record<string, unknown>) => {
    const outcome = await document.update(change);
    if (outcome?.superseded) throw new Error('update superseded');
  };
  try {
    // (d) cold: render, then export GLB and STL back to back (the #342 burst).
    await measure('open', { edit: 'd', phase: 'preview' }, () => renderOf(view));
    await measure('d-glb', { edit: 'd', phase: 'export' }, () => exportOf(document, 'glb'));
    await measure('d-stl', { edit: 'd', phase: 'export' }, () => exportOf(document, 'stl'));
    // (a) leaf parameter edit.
    if (fixture.leaf?.kind === 'param') {
      const leaf = fixture.leaf;
      await measure('a-preview', { edit: 'a', phase: 'preview' }, async () => {
        await update({ parameters: params(leaf.parameters) });
        return renderOf(view);
      });
      await measure('a-exact', { edit: 'a', phase: 'exact' }, () => exportOf(document, 'glb'));
      await measure('a-revert', { edit: 'a', phase: 'revisit' }, async () => {
        await update({ parameters: params() });
        return renderOf(view);
      });
    }
    // (b) unrelated edit, on the live document (the editor's path).
    const unrelated = fixture.unrelated;
    await measure('b-preview', { edit: 'b', phase: 'preview' }, async () => {
      await update(
        unrelated.kind === 'param'
          ? { parameters: params(unrelated.parameters) }
          : { stage: applySource(unrelated), parameters: params() },
      );
      return renderOf(view);
    });
    await measure('b-exact', { edit: 'b', phase: 'exact' }, () => exportOf(document, 'glb'));
    await measure('b-revert', { edit: 'b', phase: 'revisit' }, async () => {
      await update(
        unrelated.kind === 'param' ? { parameters: params() } : { stage: revertSource(unrelated), parameters: params() },
      );
      return renderOf(view);
    });
    view.close();
    document.close();
    // (c) agent-style source edit: edit_file writes the file, then a fresh document (the agent's lifecycle) renders
    // and exports it.
    const agent = fixture.agent as Edit & { kind: 'source' };
    applySource(agent);
    let agentDocument: any;
    await measure('c-preview', { edit: 'c', phase: 'preview' }, async () => {
      agentDocument = client.open({ source: { path: fixture.mainFile }, parameters: params(), watch: false } as any);
      return renderOf(agentDocument.view('model', content));
    });
    await measure('c-exact', { edit: 'c', phase: 'exact' }, () => exportOf(agentDocument, 'glb'));
    agentDocument.close();
    revertSource(agent);
    // (d) warm: the base model again on a fresh document: render, GLB, STL.
    let warm: any;
    await measure('c-revert', { edit: 'c', phase: 'revisit' }, async () => {
      warm = client.open({ source: { path: fixture.mainFile }, parameters: params(), watch: false } as any);
      return renderOf(warm.view('model', content));
    });
    await measure('d-warm-glb', { edit: 'd', phase: 'export' }, () => exportOf(warm, 'glb'));
    await measure('d-warm-stl', { edit: 'd', phase: 'export' }, () => exportOf(warm, 'stl'));
    warm.close();
  } finally {
    await client.shutdown({ drain: true } as any);
  }
};

const restoreScenario = async () => {
  for (const host of ['host-1', 'host-2']) {
    const client = openClient();
    await client.connect();
    const document: any = client.open({ source: { path: fixture.mainFile }, parameters: params(), watch: false } as any);
    const view = document.view('model', content);
    try {
      // Burst: no idle gap and no counter reset between the three, so the last step carries the burst's counts.
      const burst = values.burst ? { idle: false } : {};
      await measure(`${host}-preview`, { host }, () => renderOf(view), burst);
      await measure(`${host}-glb`, { host }, () => exportOf(document, 'glb'), { ...burst, ...(values.burst ? { reset: false } : {}) });
      await measure(`${host}-stl`, { host }, () => exportOf(document, 'stl'), values.burst ? { reset: false } : {});
    } finally {
      view.close();
      document.close();
      state.telemetry.length = 0;
      state.logs.length = 0;
      await client.shutdown({ drain: true } as any);
      await settle();
    }
    const control = await store!.engine.control({ workspace: project });
    const { entries } = await control.inspect({});
    report.steps.at(-1).storeEntriesAfterShutdown = entries;
    // Shutdown drains the deferred publications; record what that drain published.
    report.steps.at(-1).shutdownDrain = summarize().publications;
    save();
    process.stderr.write(`[c6] ${host} entries after shutdown: ${entries}\n`);
    await store!.engine.dispose();
  }
};

/** Render, GLB, STL, then the same three on a fresh document: does the second round hit? */
const revisitScenario = async () => {
  const client = openClient();
  await client.connect();
  try {
    for (const round of ['first', 'revisit']) {
      const document: any = client.open({ source: { path: fixture.mainFile }, parameters: params(), watch: false } as any);
      const view = document.view('model', content);
      await measure(`${round}-preview`, { round }, () => renderOf(view));
      await measure(`${round}-glb`, { round }, () => exportOf(document, 'glb'));
      await measure(`${round}-stl`, { round }, () => exportOf(document, 'stl'));
      view.close();
      document.close();
    }
  } finally {
    await client.shutdown({ drain: true } as any);
  }
};

report.options = { recycleHeapBytes: values.recycleHeapBytes, params: overrides };
try {
  if (scenario === 'edits') await editsScenario();
  else if (scenario === 'revisit') await revisitScenario();
  else await restoreScenario();
  report.ok = true;
} catch (error) {
  report.ok = false;
  report.error = String((error as Error)?.stack ?? error);
  process.stderr.write(`${report.error}\n`);
  process.exitCode = 1;
} finally {
  save();
}
