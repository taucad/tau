/**
 * P5 C6/SG-0/SG-1 arm: one process = one PicoGK fixture x arm x geometry-cache setting x repetition, driven through
 * Tau's public runtime client (in-process transport, as C6's `c6-arm.mts` and `qualify-arm.mts` do), the real
 * desktop `picogk()` kernel launched from the checked-in manifest's pinned linux-x64 closure, and (gc=on) the UI's
 * middleware preset. Nothing in Tau is patched. Observations:
 *   - runtime telemetry (`picogk.build` carries the worker's own stage timings: libraryInitialize includes the compute
 *     hydrate, meshConstruction is VolumeToMesh of displayed Voxels, meshExtraction the readback; `kernel.compute.*`);
 *   - the kernel's debug log, which carries the worker's stderr, including the `[p5]` probe lines (fixtures.mts);
 *   - a read-only hook on `node:fs/promises` (`writeFile`, `rm`): it times the compute transport's preload writes and
 *     copies the preload and result manifests (JSON only) of each `compute-<uuid>/` request directory before the
 *     transport deletes it;
 *   - the dotnet worker's RSS, sampled from /proc every 50 ms (the build runs in that child process).
 *
 * P6 PicoGK: P5-MEM4's p5-arm.mts plus one field per output, `glbSha256`: the SHA-256 of a GLB with its `asset.generator`
 *   string removed (the JSON chunk re-serialized without it, then the binary chunk). The generator names the
 *   @taucad/geometry-core package version, which differs between the trees by release only; `sha256` stays the raw digest.
 * P5-MEM4: also the process's cgroup memory files (limit, usage, inactive file cache) in hostMemory.
 * P5-MEM3 additions: host memory as #3342's budget reads it (os.freemem, process.availableMemory, constrainedMemory)
 * at start and before each step, and a ps-based worker RSS sampler where /proc is missing (Darwin).
 *
 * Usage (from a directory whose node_modules resolves @taucad/picogk and @taucad/runtime):
 *   node --import <oxc-node register> p5-arm.mts --fixture rover-wheel --arm memory --gc on --scenario edits \
 *     --closure closure.json --tau /home/user/wt/p5c6 --out x.json [--pristine] [--rep 0]
 *
 * --arm      off (compute off: the reference) | memory (the UI default) | durable (node:sqlite store)
 * --gc       on: the UI middleware preset incl. geometryCache | off: no middleware, so every step is a kernel build and
 *            operation reuse is measured alone
 * --scenario edits    open+render, GLB, STL; (a) preview, exact, revert; (b) preview, exact, revert; (c) on a fresh
 *                     document, preview, exact, revert; warm render+GLB+STL; then a second revisit of (c) and base
 *            restore  durable only: host 1 renders, GLB, STL, shuts down; host 2 (new client, same store) does it again
 *            single   one cold render+GLB+STL of the base model (or of --variant a|b|c), for empty-store references
 */
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import fsPromises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { cpus, freemem, loadavg, tmpdir, totalmem } from 'node:os';
import { execFile } from 'node:child_process';
import { dirname, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fixtures, probeFile, type Edit, type SourceEdit } from './fixtures.mts';

const { values } = parseArgs({
  options: {
    fixture: { type: 'string' },
    arm: { type: 'string', default: 'memory' },
    gc: { type: 'string', default: 'on' },
    scenario: { type: 'string', default: 'edits' },
    variant: { type: 'string', default: 'base' },
    pristine: { type: 'boolean', default: false },
    rep: { type: 'string', default: '0' },
    out: { type: 'string' },
    closure: { type: 'string' },
    tau: { type: 'string', default: '/home/user/wt/p5c6' },
    store: { type: 'string' },
    requestTimeout: { type: 'string', default: '900000' },
  },
});
const fixture = fixtures[values.fixture ?? ''];
if (!fixture) throw new Error(`unknown fixture ${values.fixture}; known: ${Object.keys(fixtures).join(', ')}`);
const arm = values.arm as 'off' | 'memory' | 'durable';
if (!['off', 'memory', 'durable'].includes(arm)) throw new Error(`unknown arm ${arm}`);
const scenario = values.scenario as 'edits' | 'restore' | 'single';
if (!['edits', 'restore', 'single'].includes(scenario)) throw new Error(`unknown scenario ${scenario}`);
if (scenario === 'restore' && arm !== 'durable') throw new Error('restore needs the durable arm');
const gc = values.gc === 'on';

// ---- read-only fs hook: preload write time and request manifests, before the transport deletes them ----
type ComputeRequest = {
  at: number;
  preload: { records: number; bytes: number; nativeBytes: number; operations: Record<string, number> } | undefined;
  preloadWriteMs: number;
  preloadWrites: number;
  result:
    | {
        records: number;
        bytes: number;
        nativeBytes: number;
        computeMs: number;
        operations: Record<string, number>;
        digests: Array<{ op: string; action: string; content: string; size: number; native: number; ms: number }>;
      }
    | undefined;
  resultMtimeMs: number | undefined;
  rmAtMs: number;
};
const requests: ComputeRequest[] = [];
const pending = new Map<string, { writeMs: number; writes: number }>();
const requestDirectory = /\/compute-[0-9a-f-]{36}$/u;
const realWriteFile = fsPromises.writeFile;
const realRm = fsPromises.rm;
(fsPromises as any).writeFile = async (path: any, data: any, options: any) => {
  const text = typeof path === 'string' ? path : '';
  const directory = dirname(text);
  if (!requestDirectory.test(directory)) return realWriteFile(path, data, options);
  const start = performance.now();
  try {
    return await realWriteFile(path, data, options);
  } finally {
    const entry = pending.get(directory) ?? { writeMs: 0, writes: 0 };
    entry.writeMs += performance.now() - start;
    entry.writes += 1;
    pending.set(directory, entry);
  }
};
const summarizeManifest = (path: string, withDigests: boolean) => {
  if (!existsSync(path)) return undefined;
  const manifest = JSON.parse(readFileSync(path, 'utf8')) as { records: any[] };
  const operations: Record<string, number> = {};
  let bytes = 0;
  let nativeBytes = 0;
  let computeMs = 0;
  const digests = [];
  for (const record of manifest.records) {
    operations[record.action.operation] = (operations[record.action.operation] ?? 0) + 1;
    bytes += record.size;
    nativeBytes += record.nativeBytes;
    computeMs += record.computeDuration;
    if (withDigests)
      digests.push({
        op: record.action.operation,
        action: record.actionDigest,
        content: record.contentDigest,
        size: record.size,
        native: record.nativeBytes,
        ms: +record.computeDuration.toFixed(3),
      });
  }
  return { records: manifest.records.length, bytes, nativeBytes, computeMs: +computeMs.toFixed(2), operations, digests };
};
(fsPromises as any).rm = async (path: any, options: any) => {
  const text = typeof path === 'string' ? path : '';
  if (requestDirectory.test(text)) {
    try {
      const io = pending.get(text) ?? { writeMs: 0, writes: 0 };
      pending.delete(text);
      const preload = summarizeManifest(join(text, 'preload.json'), false);
      const resultPath = join(text, 'result.json');
      requests.push({
        at: Date.now(),
        preload: preload && { records: preload.records, bytes: preload.bytes, nativeBytes: preload.nativeBytes, operations: preload.operations },
        preloadWriteMs: +io.writeMs.toFixed(2),
        preloadWrites: io.writes,
        result: summarizeManifest(resultPath, true),
        resultMtimeMs: existsSync(resultPath) ? statSync(resultPath).mtimeMs : undefined,
        rmAtMs: Date.now(),
      });
    } catch (error) {
      process.stderr.write(`[p5] hook error ${String(error)}\n`);
    }
  }
  return realRm(path, options);
};
syncBuiltinESMExports();

const { asKnownArtifact, createRuntimeClient } = await import('@taucad/runtime/client');
const { inProcessTransport } = await import('@taucad/runtime/transport/in-process');
const { fromNodeFs } = await import('@taucad/runtime/filesystem/node');
const { createSqliteComputeEngine, fromSqlite } = await import('@taucad/runtime/node');
const { geometryCache, gltfEdgeDetection, parameterFileResolver, parameterUnits } = await import('@taucad/middleware');
const { picogk } = await import('@taucad/picogk');
const { defineRuntime } = await import('@taucad/runtime/worker');

// ---- scratch project ----
const tau = resolve(values.tau!);
const scratch = mkdtempSync(join(tmpdir(), `p5-${fixture.name}-${arm}-`));
const project = join(scratch, 'project');
mkdirSync(project, { recursive: true });
const copyCs = (root: string, directory: string) => {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) copyCs(root, path);
    else if (entry.name.endsWith('.cs')) {
      const target = join(project, relative(root, path));
      mkdirSync(dirname(target), { recursive: true });
      cpSync(path, target);
    }
  }
};
for (const source of fixture.copy) {
  const root = join(tau, source.from);
  if (source.csOnly) copyCs(root, root);
  else cpSync(root, project, { recursive: true });
}
const replaceOnce = (text: string, edit: SourceEdit): string => {
  const first = text.indexOf(edit.from);
  if (first < 0 || text.indexOf(edit.from, first + 1) >= 0)
    throw new Error(`edit for ${edit.file} must match exactly once: ${edit.from.slice(0, 80)}`);
  return text.slice(0, first) + edit.to + text.slice(first + edit.from.length);
};
const read = (file: string) => readFileSync(join(project, file), 'utf8');
const write = (file: string, text: string) => writeFileSync(join(project, file), text);
if (!values.pristine) {
  for (const edit of fixture.probe) write(edit.file, replaceOnce(read(edit.file), edit));
  write('P5Probe.cs', probeFile);
}
const original = new Map<string, string>();
const remember = (file: string) => original.has(file) || original.set(file, read(file));

// ---- observation ----
const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
// P6: GLB digest without asset.generator (the package version string); undefined for anything that is not GLB.
const glbSha256 = (bytes: Uint8Array): string | undefined => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67) return undefined;
  const jsonLength = view.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)));
  if (json.asset) delete json.asset.generator;
  return createHash('sha256').update(JSON.stringify(json)).update(bytes.subarray(20 + jsonLength)).digest('hex');
};
const state = { telemetry: [] as any[], logs: [] as string[], probe: [] as string[], requestsFrom: 0 };

// Worker RSS sampler (the build runs in the dotnet child of this process).
const rss = { peakKiB: 0, current: 0 };
const workerPids = (): number[] => {
  // Every descendant of this process (sh -> bwrap -> ... -> dotnet), from /proc.
  const children = new Map<number, number[]>();
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/u.test(name)) continue;
    try {
      const stat = readFileSync(`/proc/${name}/stat`, 'utf8');
      const ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
      const list = children.get(ppid) ?? [];
      list.push(Number(name));
      children.set(ppid, list);
    } catch {}
  }
  const out: number[] = [];
  const queue = [process.pid];
  while (queue.length) for (const child of children.get(queue.pop()!) ?? []) (out.push(child), queue.push(child));
  return out;
};
const sampleRss = () => {
  let total = 0;
  for (const pid of workerPids()) {
    try {
      const status = readFileSync(`/proc/${pid}/status`, 'utf8');
      const match = /VmRSS:\s+(\d+) kB/u.exec(status);
      if (match) total += Number(match[1]);
    } catch {}
  }
  rss.current = total;
  rss.peakKiB = Math.max(rss.peakKiB, total);
};
// Darwin has no /proc: sum ps RSS over this process's descendants, asynchronously, every 200 ms.
const hasProc = existsSync('/proc/self/status');
let psBusy = false;
const samplePs = () => {
  if (psBusy) return;
  psBusy = true;
  execFile('ps', ['-A', '-o', 'pid=,ppid=,rss='], (error, stdout) => {
    psBusy = false;
    if (error) return;
    const children = new Map<number, number[]>();
    const rssOf = new Map<number, number>();
    for (const line of stdout.split('\n')) {
      const [pid, ppid, kib] = line.trim().split(/\s+/u).map(Number);
      if (!pid) continue;
      rssOf.set(pid, kib);
      const list = children.get(ppid) ?? [];
      list.push(pid);
      children.set(ppid, list);
    }
    let total = 0;
    const queue = [process.pid];
    while (queue.length) for (const child of children.get(queue.pop()!) ?? []) (total += rssOf.get(child) ?? 0, queue.push(child));
    rss.current = total;
    rss.peakKiB = Math.max(rss.peakKiB, total);
  });
};
// P5-MEM4: the process's cgroup v1/v2 memory files, so the corrected reader's input is on record beside #3342's.
const cgroupMemory = () => {
  try {
    const lines = readFileSync('/proc/self/cgroup', 'utf8').split('\n');
    const v1 = lines.find((line) => line.split(':')[1]?.split(',').includes('memory'));
    const dir = v1 ? `/sys/fs/cgroup/memory${v1.split(':').slice(2).join(':')}` : `/sys/fs/cgroup${lines.find((l) => l.startsWith('0::'))?.slice(3) ?? ''}`;
    const num = (file: string) => { try { return Number(readFileSync(`${dir}/${file}`, 'utf8').trim()); } catch { return undefined; } };
    const stat = (() => { try { return readFileSync(`${dir}/memory.stat`, 'utf8'); } catch { return ''; } })();
    const field = (name: string) => { const m = new RegExp(`^${name} (\\d+)$`, 'mu').exec(stat); return m ? Number(m[1]) : undefined; };
    return v1
      ? { cgLimit: num('memory.limit_in_bytes'), cgUsage: num('memory.usage_in_bytes'), cgInactiveFile: field('total_inactive_file'), cgCache: field('total_cache') }
      : { cgLimit: num('memory.max'), cgUsage: num('memory.current'), cgInactiveFile: field('inactive_file'), cgCache: field('file') };
  } catch {
    return {};
  }
};
const hostMemory = () => ({
  ...(process.platform === 'linux' ? cgroupMemory() : {}),
  freemem: freemem(),
  availableMemory: process.availableMemory(),
  constrainedMemory: process.constrainedMemory(),
  totalmem: totalmem(),
});
const sampler = setInterval(hasProc ? sampleRss : samplePs, hasProc ? 100 : 200);
sampler.unref();

const closure = JSON.parse(readFileSync(resolve(values.closure!), 'utf8')).options;
const middleware = gc ? [parameterFileResolver(), parameterUnits(), geometryCache(), gltfEdgeDetection()] : [];
const runtime = defineRuntime({
  plugins: [picogk({ kernels: { default: { closure, requestTimeout: Number(values.requestTimeout) } } } as any)],
  middleware,
} as any);

const storeDirectory = values.store ? resolve(values.store) : join(scratch, 'compute');
let engine: any;
const openClient = () => {
  if (arm === 'durable') engine = createSqliteComputeEngine({ directory: storeDirectory });
  const compute: any =
    arm === 'durable' ? { mode: 'durable', store: fromSqlite({ store: engine, workspace: project }) } : { mode: arm };
  const client = createRuntimeClient({
    transport: inProcessTransport({ runtime, fileSystem: fromNodeFs(project), compute } as any),
  });
  client.on('telemetry', (batch: any) => state.telemetry.push(...batch.entries));
  client.on('log', (entry: any) => {
    const message = String(entry.message);
    for (const line of message.split('\n')) {
      const at = line.indexOf('[p5] ');
      if (at >= 0) state.probe.push(line.slice(at + 5));
    }
    state.logs.push(`${entry.level}: ${message.slice(0, 2000)}`);
  });
  return client;
};

const detailOf = (entry: any) => entry.detail ?? entry.attributes ?? {};
const parseProbe = (line: string) => {
  const [kind, ...rest] = line.split(' ');
  const out: Record<string, unknown> = { kind };
  for (const part of rest) {
    const eq = part.indexOf('=');
    if (eq < 0) out['tag'] = part;
    else {
      const key = part.slice(0, eq);
      const value = part.slice(eq + 1);
      out[key] = /^-?\d+(\.\d+)?$/u.test(value) ? Number(value) : value;
    }
  }
  return out;
};
const summarize = () => {
  const spans: Record<string, { count: number; ms: number }> = {};
  const publications: Record<string, number> = {};
  for (const entry of state.telemetry) {
    const span = (spans[entry.name] ??= { count: 0, ms: 0 });
    span.count += 1;
    span.ms += entry.duration ?? 0;
    if (entry.name === 'kernel.compute.publication') {
      const detail = detailOf(entry);
      const key = detail.reason === undefined ? String(detail.status) : `${detail.status}:${detail.reason}`;
      publications[key] = (publications[key] ?? 0) + 1;
    }
  }
  for (const span of Object.values(spans)) span.ms = +span.ms.toFixed(1);
  const cache: Record<string, number> = {};
  for (const line of state.logs) {
    const hit = /Geometry (build|mesh|export) cache (\S+) for/u.exec(line);
    if (hit) cache[`${hit[1]}.${hit[2]}`] = (cache[`${hit[1]}.${hit[2]}`] ?? 0) + 1;
  }
  const builds = state.telemetry
    .filter((entry) => entry.name === 'picogk.build')
    .map((entry) => ({ duration: +(entry.duration ?? 0).toFixed(1), ...detailOf(entry) }));
  const reuseScopes = state.telemetry.filter((entry) => entry.name === 'kernel.compute.reuse').map(detailOf);
  const warnings = state.logs
    .filter((line) => line.startsWith('warn') || line.startsWith('error') || line.includes('bypass'))
    .map((l) => l.slice(0, 400));
  const compute = requests.slice(state.requestsFrom);
  state.requestsFrom = requests.length;
  return {
    builds,
    buildCount: builds.length,
    cache,
    publications,
    reuseScopes,
    computeRequests: compute,
    probe: state.probe.map(parseProbe),
    spans,
    memory: {
      workerPeakRssBytes: rss.peakKiB * 1024,
      hostRssBytes: process.memoryUsage().rss,
      hostMaxRssBytes: process.resourceUsage().maxRSS * 1024,
    },
    warnings,
  };
};

const report: any = {
  fixture: fixture.name,
  arm,
  gc,
  scenario,
  variant: values.variant,
  pristine: values.pristine,
  rep: Number(values.rep),
  host: { node: process.version, platform: process.platform, arch: process.arch, cpu: cpus()[0]?.model, cpus: cpus().length, ...hostMemory() },
  closure: { worker: closure.workerSha256, resources: closure.resourceFiles.map((file: any) => [file.label, file.sha256]) },
  started: new Date().toISOString(),
  steps: [] as any[],
};
const save = () => {
  if (!values.out) return;
  mkdirSync(dirname(resolve(values.out)), { recursive: true });
  writeFileSync(resolve(values.out), JSON.stringify(report, null, 1));
};

const settle = async () => {
  for (let quiet = 0, seen = -1, waited = 0; quiet < 300 && waited < 20_000; waited += 25) {
    await new Promise((done) => setTimeout(done, 25));
    quiet = state.telemetry.length === seen ? quiet + 25 : 0;
    seen = state.telemetry.length;
  }
};
const measure = async (step: string, fields: Record<string, unknown>, act: () => Promise<any>, options: { idle?: boolean; reset?: boolean } = {}) => {
  if (options.reset !== false) {
    state.telemetry.length = 0;
    state.logs.length = 0;
    state.probe.length = 0;
    rss.peakKiB = rss.current;
  }
  const load = loadavg()[0];
  const memoryBefore = hostMemory();
  const startEpochMs = Date.now();
  const start = performance.now();
  const output = await act();
  const wallMs = +(performance.now() - start).toFixed(1);
  const endEpochMs = Date.now();
  if (hasProc) sampleRss();
  else await new Promise((done) => setTimeout(done, 250));
  if (options.idle !== false) await settle();
  const entry = { step, ...fields, wallMs, startEpochMs, endEpochMs, load, memoryBefore, output, ...summarize() };
  report.steps.push(entry);
  save();
  const counters = entry.probe.filter((p: any) => p.kind === 'end').map((p: any) => `H${p.Hits}/N${p.NativeCalls}/C${p.Clones}/B${p.Bypasses}`);
  process.stderr.write(
    `[p5] ${fixture.name} ${arm}/gc-${values.gc} ${step}: ${wallMs.toFixed(0)} ms builds=${entry.buildCount} cache=${JSON.stringify(entry.cache)} counters=${counters.join(',')} out=${JSON.stringify(output).slice(0, 120)}\n`,
  );
  return entry;
};

const renderOf = async (view: any) => {
  const outcome = await view.rendering();
  if (outcome.superseded) throw new Error('render superseded');
  if (!outcome.rendering.success) throw new Error(`render failed: ${JSON.stringify(outcome.rendering.issues).slice(0, 1500)}`);
  const artifact = asKnownArtifact(outcome.rendering.artifact);
  if (artifact?.mimeType !== 'model/gltf-binary') throw new Error(`expected GLB, got ${artifact?.mimeType}`);
  return { bytes: artifact.content.byteLength, sha256: sha256(artifact.content), glbSha256: glbSha256(artifact.content) };
};
const exportOf = async (document: any, format: 'glb' | 'stl') => {
  const result = await document.export(format);
  // No GLB-to-STL transcoder is composed (as in the desktop kernel alone): STL exists only as the model's own file.
  if (!result.success && format === 'stl' && result.issues?.[0]?.code === 'EXPORT_UNKNOWN') return { skipped: 'no-stl-export' };
  if (!result.success) throw new Error(`${format} export failed: ${JSON.stringify(result.issues).slice(0, 1500)}`);
  const hash = createHash('sha256');
  let bytes = 0;
  const files = [];
  for (const file of result.files) {
    hash.update(file.name);
    hash.update(file.bytes);
    bytes += file.bytes.byteLength;
    files.push({ name: file.name, bytes: file.bytes.byteLength, sha256: sha256(file.bytes), glbSha256: glbSha256(file.bytes) });
  }
  return { files, bytes, sha256: hash.digest('hex'), glbSha256: files.length === 1 ? files[0]!.glbSha256 : undefined };
};

const params = (extra: Record<string, unknown> = {}) => ({ ...fixture.base, ...extra });
const content = { content: { includeEdges: true } };
const openOptions = (parameters: Record<string, unknown>) => ({
  source: { path: fixture.mainFile },
  ...(Object.keys(parameters).length === 0 ? {} : { parameters }),
  watch: false,
});
const update = async (document: any, change: Record<string, unknown>) => {
  const outcome = await document.update(change);
  if (outcome?.superseded) throw new Error('update superseded');
};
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
const stageChange = (edit: Edit, revert = false) =>
  edit.kind === 'param'
    ? { parameters: params(revert ? {} : edit.parameters) }
    : { stage: revert ? revertSource(edit) : applySource(edit), ...(Object.keys(fixture.base).length ? { parameters: params() } : {}) };

const editsScenario = async () => {
  const client = openClient();
  await client.connect();
  const document: any = client.open(openOptions(params()) as any);
  const view = document.view('model', content);
  try {
    await measure('open', { edit: 'd', phase: 'preview', version: 'base' }, () => renderOf(view));
    await measure('d-glb', { edit: 'd', phase: 'export', version: 'base' }, () => exportOf(document, 'glb'));
    await measure('d-stl', { edit: 'd', phase: 'export', version: 'base' }, () => exportOf(document, 'stl'));
    for (const edit of [fixture.leaf, fixture.unrelated]) {
      if (!edit) continue;
      await measure(`${edit.id}-preview`, { edit: edit.id, phase: 'preview', version: edit.id }, async () => {
        await update(document, stageChange(edit));
        return renderOf(view);
      });
      await measure(`${edit.id}-exact`, { edit: edit.id, phase: 'exact', version: edit.id }, () => exportOf(document, 'glb'));
      await measure(`${edit.id}-revert`, { edit: edit.id, phase: 'revisit', version: 'base' }, async () => {
        await update(document, stageChange(edit, true));
        return renderOf(view);
      });
    }
    view.close();
    document.close();
    // (c) agent lifecycle: edit_file writes the file, then a fresh document renders and exports it.
    const agent = fixture.agent as Edit & { kind: 'source' };
    for (const round of ['', '-again']) {
      applySource(agent);
      let agentDocument: any;
      await measure(`c-preview${round}`, { edit: 'c', phase: round ? 'revisit' : 'preview', version: 'c' }, async () => {
        agentDocument = client.open(openOptions(params()) as any);
        return renderOf(agentDocument.view('model', content));
      });
      await measure(`c-exact${round}`, { edit: 'c', phase: round ? 'revisit' : 'exact', version: 'c' }, () => exportOf(agentDocument, 'glb'));
      agentDocument.close();
      revertSource(agent);
      let warm: any;
      await measure(`c-revert${round}`, { edit: 'c', phase: 'revisit', version: 'base' }, async () => {
        warm = client.open(openOptions(params()) as any);
        return renderOf(warm.view('model', content));
      });
      await measure(`d-warm-glb${round}`, { edit: 'd', phase: 'export', version: 'base' }, () => exportOf(warm, 'glb'));
      await measure(`d-warm-stl${round}`, { edit: 'd', phase: 'export', version: 'base' }, () => exportOf(warm, 'stl'));
      warm.close();
    }
  } finally {
    await client.shutdown({ drain: true } as any);
  }
};

const variantSetup = () => {
  if (values.variant === 'base') return params();
  const edit = values.variant === 'a' ? fixture.leaf : values.variant === 'b' ? fixture.unrelated : fixture.agent;
  if (!edit) throw new Error(`fixture has no variant ${values.variant}`);
  if (edit.kind === 'param') return params(edit.parameters);
  applySource(edit);
  return params();
};

const singleScenario = async () => {
  const parameters = variantSetup();
  const client = openClient();
  await client.connect();
  const document: any = client.open(openOptions(parameters) as any);
  const view = document.view('model', content);
  try {
    await measure('single-preview', { version: values.variant }, () => renderOf(view));
    await measure('single-glb', { version: values.variant }, () => exportOf(document, 'glb'));
    await measure('single-stl', { version: values.variant }, () => exportOf(document, 'stl'));
  } finally {
    view.close();
    document.close();
    await client.shutdown({ drain: true } as any);
  }
};

const restoreScenario = async () => {
  const parameters = variantSetup();
  for (const host of ['host-1', 'host-2']) {
    const client = openClient();
    await client.connect();
    const document: any = client.open(openOptions(parameters) as any);
    const view = document.view('model', content);
    try {
      await measure(`${host}-preview`, { host, version: values.variant }, () => renderOf(view));
      await measure(`${host}-glb`, { host, version: values.variant }, () => exportOf(document, 'glb'));
      await measure(`${host}-stl`, { host, version: values.variant }, () => exportOf(document, 'stl'));
    } finally {
      view.close();
      document.close();
      state.telemetry.length = 0;
      state.logs.length = 0;
      await client.shutdown({ drain: true } as any);
      await settle();
    }
    const control = await engine.control({ workspace: project });
    const { entries } = await control.inspect({});
    report.steps.at(-1).storeEntriesAfterShutdown = entries;
    report.steps.at(-1).shutdownDrain = summarize().publications;
    save();
    await engine.dispose();
  }
};

try {
  if (scenario === 'edits') await editsScenario();
  else if (scenario === 'single') await singleScenario();
  else await restoreScenario();
  report.ok = true;
} catch (error) {
  report.ok = false;
  report.error = String((error as Error)?.stack ?? error);
  report.lastLogs = state.logs.slice(-40);
  process.stderr.write(`${report.error}\n`);
  process.exitCode = 1;
} finally {
  report.finished = new Date().toISOString();
  save();
  clearInterval(sampler);
}
