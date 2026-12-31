/**
 * PicoVoxel kernel: PicoGK's OpenVDB voxel engine compiled to WebAssembly, authored in TypeScript.
 *
 * Dual path (blueprint D5/D6): the viewer renders in the `'fast'` lane on the host's artifact, and
 * every export replays the model in the `'exact'` lane on the serial L0 artifact through the
 * runtime's native-build replay. `export` stays a pure function of its handle.
 */

import type {
  CreatePicoOptions,
  CreatePicoRuntimeOptions,
  Mesh,
  Pico,
  PicoErrorCode,
  PicoRuntime,
  PicoWasmOverrides,
  Voxels,
} from 'picovoxel';
import type * as PicovoxelModule from 'picovoxel';
import picovoxelPackage from 'picovoxel/package.json' with { type: 'json' };
import { createExportFile, kernelIssueCodeValues } from '@taucad/runtime/types';
import { z } from 'zod';
import type { KernelIssue, KernelIssueCode, ResourceLimitDetails } from '@taucad/runtime/types';
import {
  asBuffer,
  checkAbort,
  compileWasmStreaming,
  createFrameClassifier,
  createKernelError,
  describeModuleParameters,
  defineKernel,
  deriveLocationFromFrames,
  enrichIssueLocation,
  extractDefaultParameters,
  isRecordObject,
  jsonSchemaFromJson,
  nonemptyExportFiles,
  parseStackTrace,
  quantityKinds,
  registerKernelModule,
  paramsKernelModule,
  resolveFileUrl,
  resolveSourcePath,
  toVmEntryPath,
} from '@taucad/runtime/kernel';
import type { KernelServices, RuntimeLogger, TessellationReport } from '@taucad/runtime/kernel';
import {
  readMechanismExport,
  resolveShapeName,
  validateGlbMaterial,
  validateGlbResources,
} from '@taucad/geometry-core';
import type { GlbMaterial, GlbResources } from '@taucad/geometry-core';

import { dropZeroAreaTriangles, handleBytes, hasArea, picovoxelToGlb, picovoxelToGltf } from '#picovoxel.geometry.js';
import {
  meshPicovoxelField,
  picovoxelMeshingReport,
  resolvePicovoxelMeshing,
  snapshotPicovoxelMeshingReport,
} from '#picovoxel-meshing.js';
import type { PicovoxelMeshing } from '#picovoxel-meshing.js';
import type { PicovoxelNativeHandle, PicovoxelShapeSnapshot } from '#picovoxel.geometry.js';
import {
  multiUnavailableReason,
  picovoxelExportSchemas,
  picovoxelOptionsSchema,
  picovoxelRegionSchema,
  picovoxelRenderSchema,
} from '#picovoxel.schemas.js';
import { picovoxelBuild } from '#picovoxel-build.js';
import { createOperationTier, residentSessionKey } from '#picovoxel-operation-tier.js';
import { createPartMemo, createPartRun, measureVoxels, memoizedStl } from '#picovoxel-part-memo.js';
import { beginBuildInterrupt, stoppedAsSuperseded } from '#picovoxel-interrupt.js';
import type { PartMemo, PartMemoInput } from '#picovoxel-part-memo.js';
import type { OperationTier, OperationTierBuild, OperationTierReport } from '#picovoxel-operation-tier.js';
import type { PicovoxelArtifact, PicovoxelLane, PicovoxelRegion } from '#picovoxel.schemas.js';

// =============================================================================
// Identity
// =============================================================================

/** Kernel version: mechanism/name-evidence/region handle semantics plus the PicoVoxel build it runs. */
const kernelVersion = `1.5.0+picovoxel.${picovoxelBuild.version}.serial-${picovoxelBuild.serial.slice(0, 12)}.multi-${picovoxelBuild.multi.slice(0, 12)}.scripts-${picovoxelBuild.scripts.slice(0, 12)}`;

/**
 * Explicit URLs of the assets each artifact loads (D20): the WebAssembly binary and, for the
 * pthread build, the glue every worker runs. Resolved through picovoxel's asset subpaths so hosts
 * emit and serve them as files (the runtime's asset plugin rewrites these expressions), never by
 * trusting a bundler to follow the glue's own `new URL(…, import.meta.url)` lookups.
 */
const picovoxelAssets = {
  serial: { wasm: new URL(import.meta.resolve('picovoxel/wasm')).href },
  multi: {
    wasm: new URL(import.meta.resolve('picovoxel/multi/wasm')).href,
    worker: new URL(import.meta.resolve('picovoxel/multi/worker')).href,
  },
} as const;

const kernelId = 'picovoxel';
const defaultVoxelSize = 0.5;

type PicovoxelSerializedHandle = Omit<PicovoxelNativeHandle, 'shapes'> & {
  shapes: Array<
    Omit<PicovoxelShapeSnapshot, 'vertices' | 'triangles'> & {
      vertices: Uint8Array<ArrayBuffer>;
      triangles: Uint8Array<ArrayBuffer>;
    }
  >;
};

// Match the runtime cache's loose issue envelope while retaining source-map and producer evidence.
const mechanismIssuesSchema = z.array(
  z
    .object({
      message: z.string(),
      code: z.enum(kernelIssueCodeValues),
      severity: z.literal('warning'),
    })
    .loose(),
);

/**
 * Native memory above which a render logs a warning.
 *
 * ponytail: the constant PicoVoxel itself warned at (1 GiB); replaced by the V0.15-T measurement.
 */
const memoryWarningBytes = 2 ** 30;

/**
 * Module specifiers PicoVoxel authors may import.
 *
 * `picovoxel/multi` and `picovoxel/raw` are deliberately absent: the kernel owns every session and
 * its lane, and the raw C ABI bypasses lane provenance and disposal. `picovoxel/three` is absent
 * until `three` declarations are mounted in the editor.
 *
 * @public
 */
export const picovoxelBuiltinModuleNames = [
  'picovoxel',
  'picovoxel/latticelibrary',
  'picovoxel/numerics',
  'picovoxel/shapekernel',
  'picovoxel/slicing',
] as const;

/**
 * Detects ESM, CommonJS, and dynamic `picovoxel` imports.
 * @public
 */
export const picovoxelDetectPattern =
  /import\s+.*from\s+["']picovoxel(?:\/[^"']*)?["']|require\s*\(\s*["']picovoxel(?:\/[^"']*)?["']\s*\)|import\s*\(\s*["']picovoxel(?:\/[^"']*)?["']\s*\)/;

// =============================================================================
// Artifacts and sessions
// =============================================================================

type PicovoxelRoot = typeof PicovoxelModule;
type PicovoxelArtifactModule = Pick<PicovoxelRoot, 'createPicoRuntime'>;

/** Anything author code can create through the `picovoxel` builtin and the kernel must release. */
type AuthorResource = { dispose(): void };

/** Modules, host policy and warm runtimes retained for the PicoVoxel render and export phases. @public */
export type PicovoxelContext = {
  /** The serial root: author builtin and pure STL serializer. */
  readonly root: PicovoxelRoot;
  /** The fast lane's artifact, resolved from the host's `wasm` option inside this worker. */
  readonly wasm: PicovoxelArtifact;
  /**
   * Memory above which an idle runtime is recycled after its render: its WebAssembly heap plus the bytes
   * PicoVoxel's grid pager holds in its far store outside the heap (I6b).
   *
   * Linear memory never shrinks, so a runtime that once built a fine model keeps its peak heap for the
   * worker's life, and grids the pager parked live in the far store instead of the heap. Origin: blueprint
   * D31's provisional 1.5 GiB (the option's default); a host option, not a model one, so a phone host can
   * recycle earlier (D-RT-03).
   */
  readonly recycleHeapBytes: number;
  /**
   * Warm runtimes by artifact (D31): the module is compiled and instantiated once, and the multi
   * pthread pool is spawned and warmed once; every render opens a fresh session on it. A runtime is
   * dropped after a WebAssembly trap or once its heap passes the recycle threshold. Only the fast lane's
   * artifact stays warm between renders; a serial runtime started beside the multi build is released
   * after its render (D-RT-18).
   */
  readonly runtimes: Map<PicovoxelArtifact, Promise<PicoRuntime>>;
  /**
   * Each warm runtime's Emscripten module, recorded from the sessions it opens: a `PicoRuntime` exposes no memory, but
   * every session's `module` is its runtime's. Read only by the observation heap hook; dropped with the runtime.
   */
  readonly heaps: Map<PicovoxelArtifact, Pick<Pico['module'], 'HEAPU8'>>;
  /** Sessions and runtimes author code created during the current render; disposed when it ends. */
  readonly authorResources: Set<AuthorResource>;
  /**
   * The live operation tier (BP-4): one resident session per artifact, lane and voxel size, whose voxel-producing
   * calls a later build answers when their keys repeat. Absent when the host turned `computeReuse` off; present, it
   * serves a build only while the runtime's compute reuse is on.
   */
  readonly tier: OperationTier | undefined;
  /**
   * The per-part memo (BP-5): each delivered part's mesh, report figures, packed GLB nodes and STL bytes, kept across
   * builds by the tier's name for its field. Absent with the tier; consulted only by a build the tier serves.
   */
  readonly partMemo: PartMemo | undefined;
};

/**
 * The artifact a session runs on. Exact is path-defined on the serial L0 artifact; the multi
 * artifact serves only the fast lane until it has promotion evidence (D6).
 *
 * @param lane - The session lane.
 * @param wasm - The fast lane's resolved artifact.
 * @returns The artifact to load.
 */
const artifactFor = (lane: PicovoxelLane, wasm: PicovoxelArtifact): PicovoxelArtifact =>
  lane === 'exact' ? 'serial' : wasm;

/**
 * The artifact's compiled WebAssembly module, compiled at most once per worker (D20, D31).
 *
 * A module the host compiled for this URL wins; otherwise the runtime's URL-keyed compile cache
 * holds it for the worker's life, so a recycled runtime instantiates the same module again instead
 * of recompiling it. On the pthread build the module is also what every worker instantiates.
 *
 * @param runtime - Kernel runtime, which holds any module the host compiled.
 * @param wasmUrl - The artifact's `.wasm` URL.
 * @returns The module every runtime of this artifact instantiates.
 */
const compiledModuleFor = async (runtime: KernelServices, wasmUrl: string): Promise<WebAssembly.Module> =>
  runtime.getCompiledWasmModule(wasmUrl) ?? compileWasmStreaming(wasmUrl);

/**
 * Emscripten overrides for an artifact (D20): its binary by explicit URL and, for the pthread
 * build, the worker script. Emscripten's Node branch spawns `worker_threads` from a filesystem path,
 * so a `file:` URL is converted there.
 *
 * @param artifact - `'serial'` or `'multi'`.
 * @returns The `wasm` overrides for `createPicoRuntime`.
 */
const emscriptenOverrides = async (artifact: PicovoxelArtifact): Promise<PicoWasmOverrides> => {
  const { wasm } = picovoxelAssets[artifact];
  const locateFile = (path: string, scriptDirectory: string): string =>
    path.endsWith('.wasm') ? wasm : `${scriptDirectory}${path}`;
  return artifact === 'multi'
    ? { locateFile, mainScriptUrlOrBlob: await resolveFileUrl(picovoxelAssets.multi.worker) }
    : { locateFile };
};

/**
 * Start an artifact's runtime; a runtime that fails to start is not kept, so the next render tries again.
 *
 * Any failure to load, compile or instantiate the artifact is a `PICO_WASM_INIT_FAILED`, so a
 * multi build that cannot start takes the D21 serial retry whatever step refused.
 *
 * @param context - Kernel context; its entry for `artifact` is removed on failure.
 * @param runtime - Kernel runtime.
 * @param artifact - `'serial'` or `'multi'`.
 * @returns The started runtime.
 */
const startRuntime = async (
  context: PicovoxelContext,
  runtime: KernelServices,
  artifact: PicovoxelArtifact,
): Promise<PicoRuntime> => {
  try {
    const artifactModule: PicovoxelArtifactModule =
      artifact === 'serial' ? context.root : await import('picovoxel/multi');
    const [wasmModule, wasm] = await Promise.all([
      compiledModuleFor(runtime, picovoxelAssets[artifact].wasm),
      emscriptenOverrides(artifact),
    ]);
    // PicoVoxel's grid pager is on by default at its 2 GiB budget, the 4 GiB heap's headroom: nothing parks below it,
    // and output is byte-identical either way. It parks to its RAM store, never to disk, so it leaves no scratch files.
    return await artifactModule.createPicoRuntime({ wasmModule, wasm });
  } catch (error) {
    context.runtimes.delete(artifact);
    if (isPicoError(error)) {
      throw error;
    }
    throw new context.root.PicoError(
      'PICO_WASM_INIT_FAILED',
      `PicoVoxel's ${artifact} build could not be loaded: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
};

/**
 * The warm runtime for an artifact, started on first use. Each artifact owns its promise, so a
 * multi failure never poisons serial.
 *
 * @param context - Kernel context.
 * @param runtime - Kernel runtime.
 * @param artifact - `'serial'` or `'multi'`.
 * @returns The warm runtime.
 */
const loadRuntime = async (
  context: PicovoxelContext,
  runtime: KernelServices,
  artifact: PicovoxelArtifact,
): Promise<PicoRuntime> => {
  let loading = context.runtimes.get(artifact);
  if (!loading) {
    loading = startRuntime(context, runtime, artifact);
    context.runtimes.set(artifact, loading);
  }
  return loading;
};

/**
 * Drop an artifact's runtime so the next render starts a fresh one, and release its memory and pool.
 *
 * @param context - Kernel context.
 * @param logger - Kernel logger.
 * @param recycle - The artifact whose runtime is recycled, and why (for the log).
 */
const recycleRuntime = async (
  context: PicovoxelContext,
  logger: RuntimeLogger,
  recycle: { readonly artifact: PicovoxelArtifact; readonly reason: string },
): Promise<void> => {
  const { artifact, reason } = recycle;
  const loading = context.runtimes.get(artifact);
  if (loading) {
    context.runtimes.delete(artifact);
    context.heaps.delete(artifact);
    // Resident sessions and their entries go before the runtime they live on.
    context.tier?.drop(artifact);
    try {
      const picoRuntime = await loading;
      picoRuntime.dispose();
    } catch (error) {
      // Dropping the reference is what matters; a broken module may refuse an orderly teardown.
      logger.debug(`PicoVoxel runtime teardown failed: ${String(error)}`);
    }
    logger.debug(`PicoVoxel recycled the ${artifact} runtime: ${reason}`);
  }
};

/**
 * Dispose the render's session and everything author code created, whatever happened.
 *
 * A dispose that throws means the module underneath is no longer sound (after a trap, for
 * instance); the caller recycles the runtime rather than letting the failure mask the render's own.
 *
 * @param pico - The kernel's session, when one was opened.
 * @param resources - Author-created sessions and runtimes; emptied.
 * @returns `false` when any dispose threw.
 */
const releaseRender = (pico: Pico | undefined, resources: Set<AuthorResource>): boolean => {
  let clean = true;
  for (const resource of [pico, ...resources]) {
    try {
      resource?.dispose();
    } catch {
      clean = false;
    }
  }
  resources.clear();
  return clean;
};

const isCallable = (value: unknown): value is (...arguments_: readonly unknown[]) => unknown =>
  typeof value === 'function';

const abortChecked = new WeakSet<Record<string, unknown>>();

/**
 * The PicoVoxel calls one build made, by `Facade.method`: in the author's `main()`, then in the kernel's own
 * normalization (trim, mesh, `gridHash`, mechanism). It is the build's executed set, which `picovoxel.run-main` and
 * the evaluation's `build.operations` report.
 */
type BuildCalls = {
  phase: 'main' | 'kernel';
  readonly main: Map<string, number>;
  readonly kernel: Map<string, number>;
};

/**
 * The calls of the build in progress, or `undefined` between builds. Each build creates its own record; builds in one
 * worker never overlap (the runtime serializes kernel operations), so one slot is enough. A facade object kept in
 * module state and called by a later build counts toward that later build.
 */
let currentBuild: BuildCalls | undefined;

/** The operation tier's handle for the build in progress, when the tier serves it. Same single slot as the calls. */
let currentTier: OperationTierBuild | undefined;

/** Each routed facade object's own methods, by name: a stand-in the tier serves delegates to its grid's own method. */
const unroutedMethods = new WeakMap<
  Readonly<Record<string, unknown>>,
  ReadonlyMap<string, (...arguments_: unknown[]) => unknown>
>();

/**
 * Start counting a build's calls.
 *
 * @returns The new build's record, now current.
 */
const startBuildCalls = (): BuildCalls => {
  currentBuild = { phase: 'main', main: new Map(), kernel: new Map() };
  return currentBuild;
};

/**
 * Total calls in one phase.
 *
 * @param counts - Calls by `Facade.method`.
 * @returns Their sum.
 */
const totalCalls = (counts: ReadonlyMap<string, number>): number => {
  let total = 0;
  for (const count of counts.values()) {
    total += count;
  }
  return total;
};

/**
 * A method only one facade has, and that facade's name, in the order they are tested. Every facade has `dispose`, so
 * the last entry names any facade a newer PicoVoxel adds before it is listed here.
 */
const facadeKinds: ReadonlyArray<readonly [method: string, kind: string]> = [
  ['createVoxels', 'Pico'],
  ['createPico', 'PicoRuntime'],
  ['streamMesh', 'Voxels'],
  ['shellVoxels', 'Mesh'],
  ['addBeam', 'Lattice'],
  ['addVertex', 'PolyLine'],
  ['getVoxels', 'VdbFile'],
  ['traverse', 'Field'],
  ['typeOf', 'Metadata'],
  ['dispose', 'Facade'],
];

/**
 * A stable name for a facade object, read from its methods only: a getter such as `vertices` copies out of wasm, so
 * the check never reads one.
 *
 * @param value - A facade object.
 * @returns Its facade name, such as `Voxels`.
 */
const facadeKind = (value: Readonly<Record<string, unknown>>): string =>
  facadeKinds.find(([method]) => isCallable(value[method]))![1];

/**
 * Admit one PicoVoxel call: throw if the render was superseded, otherwise count it toward the current build.
 *
 * @param operation - The call, as `Facade.method`.
 */
const admitCall = (operation: string): void => {
  checkAbort();
  if (currentBuild) {
    const counts = currentBuild[currentBuild.phase];
    counts.set(operation, (counts.get(operation) ?? 0) + 1);
  }
};

type SpanAttributes = Record<string, string | number | boolean>;

/** The kernel version in every operation key: the library release, both wasm digests and the script digest. */
const tierVersion = `${picovoxelBuild.version}|${picovoxelBuild.serial}|${picovoxelBuild.multi}|${picovoxelBuild.scripts}`;

/**
 * The operation tier's report as `picovoxel.run-main` attributes.
 *
 * @param report - The build's tier report.
 * @returns One `tier.{field}` attribute per report field, such as `tier.hits`.
 */
const tierAttributes = (report: OperationTierReport): SpanAttributes =>
  Object.fromEntries(Object.entries(report).map(([field, value]) => [`tier.${field}`, value]));

/**
 * A build's calls as span attributes, following the library summary's `{operation}.calls`: the totals `main.calls`
 * and `kernel.calls`, then one `main.{Facade.method}.calls` or `kernel.{Facade.method}.calls` per method called.
 *
 * @param calls - The build's record.
 * @returns The totals and the per-method counts, as flat numeric attributes.
 */
const callAttributes = (calls: BuildCalls): SpanAttributes => {
  const attributes: SpanAttributes = { 'main.calls': totalCalls(calls.main), 'kernel.calls': totalCalls(calls.kernel) };
  for (const phase of ['main', 'kernel'] as const) {
    for (const [operation, count] of calls[phase]) {
      attributes[`${phase}.${operation}.calls`] = count;
    }
  }
  return attributes;
};

/**
 * Run one phase of a build inside a span. The span ends with `outcome` `delivered` and what the phase reports, or
 * with `superseded` or `failed` and nothing else when the phase throws: a superseded build reports no counts.
 *
 * @param span - The phase's span, already started.
 * @param run - The phase.
 * @param report - The attributes of a delivered phase.
 * @returns The phase's value.
 */
const inSpan = async <Value>(
  span: ReturnType<KernelServices['tracer']['startSpan']>,
  run: () => Value | Promise<Value>,
  report: (value: Value) => SpanAttributes,
): Promise<Value> => {
  let value: Value;
  try {
    value = await run();
  } catch (error) {
    span.end({ outcome: isRenderAborted(error) ? 'superseded' : 'failed' });
    throw error;
  }
  span.end({ outcome: 'delivered', ...report(value) });
  return value;
};

/**
 * Make every method of a PicoVoxel facade object check for cancellation before it runs (D21).
 *
 * Methods are replaced on the object itself, not behind a proxy: PicoVoxel keys session ownership
 * and lane provenance by wrapper identity, so an operand passed to another method must stay the
 * same object. Returned facade objects (anything disposable) are checked the same way, so a render
 * abandoned by a newer one stops at its next PicoVoxel call. The check sits between native
 * operations, never inside one, and the kernel's `finally` frees the session.
 *
 * @param value - A facade object, or anything else (returned unchanged).
 * @returns The same value.
 */
const withAbortChecks = <Value>(value: Value): Value => {
  if (!isRecordObject(value) || !isCallable(value['dispose']) || abortChecked.has(value)) {
    return value;
  }
  abortChecked.add(value);
  const methods: Record<string, unknown> = value;
  const kind = facadeKind(value);
  const originals = new Map<string, (...arguments_: unknown[]) => unknown>();
  unroutedMethods.set(value, originals);
  for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
    const method: unknown = descriptor.value;
    if (key !== 'dispose' && isCallable(method)) {
      originals.set(key, method);
      methods[key] = routedMethod(value, `${kind}.${key}`, method);
    } else if ((key === 'metadata' || key === 'handle') && descriptor.get) {
      // A metadata facade can write its owner and a raw handle escapes the facade: the tier follows both.
      Object.defineProperty(value, key, { ...descriptor, get: routedGetter(value, key, descriptor.get) });
    }
  }
  return value;
};

/**
 * A facade method that checks for cancellation, counts the call, and runs it through the operation tier when one
 * serves the build.
 *
 * @param facade - The facade object the method belongs to.
 * @param operation - `Facade.method`.
 * @param method - The facade's own method.
 * @returns The replacement method.
 */
function routedMethod(
  facade: Record<string, unknown>,
  operation: string,
  method: (...arguments_: readonly unknown[]) => unknown,
): (...arguments_: unknown[]) => unknown {
  return function (this: unknown, ...arguments_: unknown[]): unknown {
    const invoke = (values: unknown[]): unknown => withAbortChecks(method.apply(this, values));
    const tier = currentTier;
    return stoppedAsSuperseded(() => {
      if (tier?.internal()) {
        // The tier's own work (a copy between sessions, a declined recompute) is neither the author's nor counted.
        return invoke(arguments_);
      }
      admitCall(operation);
      // A served call may return a stand-in, routed like any facade object.
      return tier === undefined
        ? invoke(arguments_)
        : withAbortChecks(tier.call({ operation, receiver: facade, arguments: arguments_, invoke }));
    });
  };
}

/**
 * A facade getter the operation tier follows: `metadata` binds the metadata facade to its owner, and `handle` hands
 * out a raw pointer the tier cannot see behind.
 *
 * @param facade - The facade object the getter belongs to.
 * @param name - `metadata` or `handle`.
 * @param getter - The facade's own getter.
 * @returns The replacement getter.
 */
function routedGetter(facade: Record<string, unknown>, name: string, getter: () => unknown): () => unknown {
  return function (this: unknown): unknown {
    const raw: unknown = getter.call(this);
    const read = withAbortChecks(raw);
    currentTier?.read(facade, name, read);
    return read;
  };
}

/**
 * The session a build runs on: the operation tier's resident session for its artifact, lane and voxel size, opened
 * and adopted on first use, or a fresh session when no tier serves the build. A tier build starts on it and becomes
 * the current one.
 *
 * @param context - Kernel context.
 * @param kernelRuntime - The Tau kernel runtime.
 * @param input - The tier that serves the build, if any, and the session's artifact, lane and voxel size.
 * @returns The session, and the tier's handle for the build when a tier serves it.
 */
const acquireSession = async (
  context: PicovoxelContext,
  kernelRuntime: KernelServices,
  input: {
    readonly tier: OperationTier | undefined;
    readonly artifact: PicovoxelArtifact;
    readonly lane: PicovoxelLane;
    readonly voxelSize: number;
  },
): Promise<{ readonly pico: Pico; readonly tierBuild: OperationTierBuild | undefined }> => {
  const { tier, ...session } = input;
  if (!tier) {
    return { pico: await openSession(context, kernelRuntime, session), tierBuild: undefined };
  }
  const key = residentSessionKey(session);
  let pico = tier.session(key);
  if (!pico) {
    pico = await openSession(context, kernelRuntime, session);
    tier.adopt(key, pico);
  }
  currentTier = tier.begin({ key, pico, lane: session.lane, version: tierVersion });
  return { pico, tierBuild: currentTier };
};

/**
 * Open one PicoVoxel session for one render on the artifact's warm runtime.
 *
 * @param context - Kernel context.
 * @param kernelRuntime - The Tau kernel runtime, which supplies host-compiled modules.
 * @param input - Session artifact, lane and voxel size.
 * @returns The session; the caller disposes it.
 */
const openSession = async (
  context: PicovoxelContext,
  kernelRuntime: KernelServices,
  input: { readonly artifact: PicovoxelArtifact; readonly lane: PicovoxelLane; readonly voxelSize: number },
): Promise<Pico> => {
  const runtime = await loadRuntime(context, kernelRuntime, input.artifact);
  // No explicit `fastRenorm` or `serialLattice`: the lane bundle decides both. `memoryWarningBytes: 0`
  // silences PicoVoxel's console warning; the kernel reports memory through its logger instead.
  const pico = await runtime.createPico({ voxelSize: input.voxelSize, lane: input.lane, memoryWarningBytes: 0 });
  context.heaps.set(input.artifact, pico.module);
  return pico;
};

/**
 * The runtime's memory: its linear memory, and the bytes PicoVoxel's grid pager parked in its far store outside it
 * (I6b). Both are runtime-wide, so every session on a runtime reports the same figures. Paged-out grids never show in
 * the heap, so a recycle decision that read the heap alone would not see them.
 *
 * @param pico - A session on the runtime.
 * @returns Heap and far-store bytes.
 */
const runtimeMemory = (pico: Pico): { readonly heapBytes: number; readonly farBytes: number } => {
  try {
    const { heapBytes, farBytes } = pico.footprint;
    return { heapBytes, farBytes };
  } catch {
    // Author code disposed the kernel's session, which then reports no footprint; the module's memory is still there.
    return { heapBytes: pico.module.HEAPU8.byteLength, farBytes: 0 };
  }
};

/**
 * Report the render's memory through the runtime logger instead of PicoVoxel's `console.warn`.
 *
 * @param logger - Kernel logger.
 * @param pico - The live session, read before it is disposed.
 * @param artifact - The artifact the session ran on.
 */
const logSessionMemory = (logger: RuntimeLogger, pico: Pico, artifact: PicovoxelArtifact): void => {
  const nativeBytes = pico.memory.total;
  const { heapBytes, farBytes } = runtimeMemory(pico);
  logger.debug(`PicoVoxel session memory native=${nativeBytes} heap=${heapBytes} far=${farBytes} variant=${artifact}`);
  if (nativeBytes > memoryWarningBytes) {
    logger.warn(
      `PicoVoxel held ${nativeBytes} bytes of native memory on the ${artifact} artifact. Increase voxelSize or shrink the model bounds to lower memory use.`,
      { data: { nativeBytes, heapBytes, farBytes, artifact } },
    );
  }
};

// =============================================================================
// Author module registration and execution
// =============================================================================

/**
 * The root builtin authors import. Sessions and runtimes that author code creates are tracked and
 * disposed when the render ends (D21), check for cancellation like the kernel's own session, and
 * report memory through the kernel logger rather than the console.
 *
 * @param root - The serial PicoVoxel root.
 * @param resources - The context's per-render resource set.
 * @returns The module namespace to register.
 */
const authorRoot = (root: PicovoxelRoot, resources: Set<AuthorResource>): PicovoxelRoot => ({
  ...root,
  async createPico(options?: CreatePicoOptions): Promise<Pico> {
    const pico = await root.createPico({ memoryWarningBytes: 0, ...options });
    resources.add(pico);
    return withAbortChecks(pico);
  },
  async createPicoRuntime(options?: CreatePicoRuntimeOptions): Promise<PicoRuntime> {
    const picoRuntime = await root.createPicoRuntime(options);
    resources.add(picoRuntime);
    const createSession = picoRuntime.createPico.bind(picoRuntime);
    return Object.assign(picoRuntime, {
      async createPico(sessionOptions?: Parameters<PicoRuntime['createPico']>[0]): Promise<Pico> {
        return withAbortChecks(await createSession({ memoryWarningBytes: 0, ...sessionOptions }));
      },
    });
  },
});

const registerPicovoxelModules = async (
  runtime: KernelServices,
  root: PicovoxelRoot,
  resources: Set<AuthorResource>,
): Promise<void> => {
  const subpaths = await Promise.all([
    import('picovoxel/latticelibrary'),
    import('picovoxel/numerics'),
    import('picovoxel/shapekernel'),
    import('picovoxel/slicing'),
  ]);
  registerKernelModule(runtime, paramsKernelModule);
  for (const [index, exports] of [authorRoot(root, resources), ...subpaths].entries()) {
    registerKernelModule(runtime, {
      name: picovoxelBuiltinModuleNames[index]!,
      exports,
      package: picovoxelPackage,
      globalName: `picovoxel${index}`,
    });
  }
};

const resolveModule = (value: unknown): Record<string, unknown> => {
  if (!isRecordObject(value)) {
    return {};
  }
  const defaultExport = value['default'];
  return defaultExport && !isCallable(defaultExport) && isRecordObject(defaultExport) ? defaultExport : value;
};

const runMain = async (
  module: Record<string, unknown>,
  pico: Pico,
  parameters: Record<string, unknown>,
): Promise<unknown> => {
  const main = module['default'];
  if (!isCallable(main)) {
    throw new TypeError('PicoVoxel source must default-export a main(pico, params) function.');
  }
  return main(pico, parameters);
};

const resolveVoxelSize = (parameters: Record<string, unknown>): number => {
  const voxelSize = parameters['voxelSize'] ?? defaultVoxelSize;
  if (typeof voxelSize !== 'number' || !Number.isFinite(voxelSize) || voxelSize <= 0) {
    const received = typeof voxelSize === 'number' ? String(voxelSize) : typeof voxelSize;
    throw new TypeError(`PicoVoxel voxelSize must be a positive finite number of millimetres; received ${received}.`);
  }
  return voxelSize;
};

// =============================================================================
// Result normalization
// =============================================================================

const isLane = (value: unknown): value is PicovoxelLane => value === 'exact' || value === 'fast';

const isMesh = (value: unknown): value is Mesh =>
  isRecordObject(value) &&
  value['vertices'] instanceof Float32Array &&
  value['triangles'] instanceof Uint32Array &&
  isCallable(value['toVoxels']);

const isVoxels = (value: unknown): value is Voxels =>
  isRecordObject(value) && isCallable(value['toMesh']) && typeof value['isEmpty'] === 'boolean';

const ownedFloat32 = (values: Float32Array): Float32Array<ArrayBuffer> =>
  values.buffer instanceof ArrayBuffer
    ? new Float32Array(values.buffer, values.byteOffset, values.length)
    : new Float32Array(values);

const ownedUint32 = (values: Uint32Array): Uint32Array<ArrayBuffer> =>
  values.buffer instanceof ArrayBuffer
    ? new Uint32Array(values.buffer, values.byteOffset, values.length)
    : new Uint32Array(values);

const snapshotBytes = (values: Float32Array<ArrayBuffer> | Uint32Array<ArrayBuffer>): Uint8Array<ArrayBuffer> =>
  new Uint8Array(values.buffer, values.byteOffset, values.byteLength).slice();

// oxlint-disable-next-line enforce-uint8array-arraybuffer/enforce-uint8array-arraybuffer -- Validated serialized views may have shared backing; restoration copies into an owned ArrayBuffer.
const restoredWords = (value: Uint8Array, index: number, field: 'vertices' | 'triangles'): ArrayBuffer => {
  if (value.byteLength % Uint32Array.BYTES_PER_ELEMENT !== 0) {
    throw new TypeError(`Invalid PicoVoxel serialized shape ${index}: ${field} byte length must be divisible by four.`);
  }
  return new Uint8Array(value).buffer;
};

/**
 * Validate one returned mesh and keep PicoVoxel's own JavaScript copy.
 *
 * The facade's `vertices`/`triangles` are fresh JS-owned copies read out of wasm once, so the kernel
 * adds no second copy; it only checks the trust boundary in indexed passes. Exactly-zero-area
 * triangles are dropped here, once, so the viewer and every export see the same mesh; an adaptive
 * build keeps the in-line seam triangles that stitch its merged cells (D36).
 *
 * @param mesh - A mesh `main()` returned, or the arrays meshed from returned voxels.
 * @param part - Resolved display name and zero-based output index.
 * @param session - The session the mesh was built in.
 * @param session.lane - The session's resolved lane, used when a mesh carries no lane.
 * @param session.adaptive - Whether the build meshes adaptively, which keeps in-line triangles.
 * @returns The durable snapshot.
 */
const snapshotMesh = (
  mesh: Pick<Mesh, 'vertices' | 'triangles' | 'lane'>,
  part: Readonly<{ index: number; name: string }>,
  session: Readonly<{ lane: PicovoxelLane; adaptive: boolean }>,
): PicovoxelShapeSnapshot => {
  const { name, index } = part;
  const label = `${name} (output ${index + 1})`;
  const vertices = ownedFloat32(mesh.vertices);
  const triangles = ownedUint32(mesh.triangles);
  const kept = validateMeshArrays({ vertices, triangles, label, keepInLine: session.adaptive });
  const meshLane: unknown = mesh.lane;
  return { name, vertices, triangles: kept, lane: isLane(meshLane) ? meshLane : session.lane };
};

const validateMeshArrays = ({
  vertices,
  triangles,
  label,
  keepInLine,
}: {
  vertices: Float32Array<ArrayBuffer>;
  triangles: Uint32Array<ArrayBuffer>;
  label: string;
  keepInLine: boolean;
}): Uint32Array<ArrayBuffer> => {
  if (vertices.length === 0 || triangles.length === 0) {
    throw new TypeError(`PicoVoxel ${label} is empty. Return [] for an empty scene.`);
  }
  if (vertices.length % 3 !== 0 || triangles.length % 3 !== 0) {
    throw new TypeError(`PicoVoxel ${label} must contain vertex and triangle triples.`);
  }
  // oxlint-disable-next-line typescript/prefer-for-of, unicorn-js/no-for-loop -- indexed scans; `for…of` over a typed array was measured 10x slower (picogk-mesh.ts).
  for (let offset = 0; offset < vertices.length; offset++) {
    if (!Number.isFinite(vertices[offset]!)) {
      throw new TypeError(`PicoVoxel ${label} contains a non-finite vertex coordinate.`);
    }
  }
  const vertexCount = vertices.length / 3;
  // oxlint-disable-next-line typescript/prefer-for-of, unicorn-js/no-for-loop -- see above.
  for (let offset = 0; offset < triangles.length; offset++) {
    if (triangles[offset]! >= vertexCount) {
      throw new TypeError(
        `PicoVoxel ${label} triangle index ${triangles[offset]} is outside its ${vertexCount} vertices.`,
      );
    }
  }
  const kept = dropZeroAreaTriangles(vertices, triangles, keepInLine);
  if (!hasArea(vertices, kept)) {
    // Checked after the D36 filter: a shape of zero-area triangles only is empty, not an index-less mesh.
    throw new TypeError(`PicoVoxel ${label} is empty: every triangle has zero area. Return [] for an empty scene.`);
  }
  return kept;
};

const describeValue = (value: unknown): string =>
  value === null ? 'null' : Array.isArray(value) ? 'an array' : typeof value;

/**
 * Own plain material metadata, omitting undefined object properties before the cache codec.
 * @param value - Material or resource metadata.
 * @returns Deeply owned JSON data.
 */
const snapshotJson = (value: unknown): unknown => {
  // oxlint-disable-next-line unicorn/prefer-structured-clone -- MessagePack restores undefined as null; JSON omission preserves optional fields.
  const snapshot: unknown = JSON.parse(
    JSON.stringify(value, (_key, child: unknown) => {
      if (
        (typeof child === 'number' && !Number.isFinite(child)) ||
        ['bigint', 'function', 'symbol'].includes(typeof child)
      ) {
        throw new TypeError('Material properties, extras and extensions must contain finite JSON values.');
      }
      return child;
    }),
  );
  return snapshot;
};

const snapshotResources = (value: unknown): GlbResources => {
  try {
    validateGlbResources(value);
    const snapshot: unknown = {
      ...(value.textures ? { textures: snapshotJson(value.textures) } : {}),
      ...(value.samplers ? { samplers: snapshotJson(value.samplers) } : {}),
      ...(value.images
        ? {
            images: value.images.map((image) => ({
              mimeType: image.mimeType,
              data: new Uint8Array(image.data),
              ...(image.name === undefined ? {} : { name: image.name }),
            })),
          }
        : {}),
    };
    validateGlbResources(snapshot);
    return snapshot;
  } catch (error) {
    throw new TypeError(`PicoVoxel model resources: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
};

const snapshotMaterial = (value: unknown, label: string, textureCount: number): GlbMaterial | undefined => {
  if (value === undefined) {
    return undefined;
  }
  try {
    if (!isRecordObject(value)) {
      throw new TypeError('material must be an object.');
    }
    const material: GlbMaterial = value;
    // The mapper generates UV0 and tangents for every mapped/anisotropic material.
    validateGlbMaterial(material, { textureCount, texCoordCount: 1, hasTangents: true });
    const snapshot = snapshotJson(material);
    if (!isRecordObject(snapshot)) {
      throw new TypeError('material must be an object.');
    }
    validateGlbMaterial(snapshot, { textureCount, texCoordCount: 1, hasTangents: true });
    return snapshot;
  } catch (error) {
    throw new TypeError(`PicoVoxel ${label}: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
};

/**
 * Largest field whose active voxels are counted for the cost report. `gridHash()` is the facade's only
 * count and deep-copies the grid, so a larger field reports its memory without the count rather than
 * doubling its memory for a report.
 */
const activeVoxelCountMaxBytes = 256 * 1024 * 1024;

/** One delivered shape and what producing its mesh cost. */
type MeasuredShape = Readonly<{
  shape: PicovoxelShapeSnapshot;
  /** Milliseconds. */
  elapsed: number;
  voxels?: Readonly<{ activeVoxels?: number; memoryBytes: number }>;
}>;

/**
 * Sum what the delivered meshes cost. Voxel figures cover the returned `Voxels` fields only; an
 * authored `Mesh` adds its triangles and vertices but no grid. `elapsed` is the meshing and
 * snapshot time, not the author's `main()`.
 *
 * @param measured - Delivered shapes with their meshing cost.
 * @param voxelSize - The session's voxel edge length in millimetres.
 * @param meshing - The adaptive meshing the Voxels fields were meshed with, when the view asked for one.
 * @returns The handle's tessellation report.
 */
const tessellationOf = (
  measured: readonly MeasuredShape[],
  voxelSize: number,
  meshing: PicovoxelMeshing | undefined,
): TessellationReport => {
  let triangles = 0;
  let vertices = 0;
  let elapsed = 0;
  let activeVoxels: number | undefined = 0;
  let memoryBytes: number | undefined;
  for (const { shape, elapsed: shapeElapsed, voxels } of measured) {
    triangles += shape.triangles.length / 3;
    vertices += shape.vertices.length / 3;
    elapsed += shapeElapsed;
    if (voxels) {
      memoryBytes = (memoryBytes ?? 0) + voxels.memoryBytes;
      // A partial sum would understate the grid, so one uncounted field drops the total.
      activeVoxels =
        activeVoxels === undefined || voxels.activeVoxels === undefined
          ? undefined
          : activeVoxels + voxels.activeVoxels;
    }
  }
  return {
    triangles,
    vertices,
    elapsed,
    voxelSize,
    ...(memoryBytes === undefined ? {} : { memoryBytes, ...(activeVoxels === undefined ? {} : { activeVoxels }) }),
    ...picovoxelMeshingReport(meshing),
  };
};

/**
 * Restore a serialized tessellation report at the snapshot trust boundary.
 *
 * @param value - The serialized report, or `undefined` for a handle written without one.
 * @returns The checked report.
 */
const snapshotTessellation = (value: unknown): TessellationReport | undefined => {
  if (value === undefined) {
    return undefined;
  }
  const count = (key: string, optional = false): number | undefined => {
    const field = isRecordObject(value) ? value[key] : undefined;
    if (field === undefined && optional) {
      return undefined;
    }
    if (typeof field !== 'number' || !Number.isFinite(field) || field < 0) {
      throw new TypeError(`Invalid PicoVoxel serialized tessellation: ${key} must be a nonnegative number.`);
    }
    return field;
  };
  const triangles = count('triangles')!;
  const vertices = count('vertices')!;
  const elapsed = count('elapsed')!;
  const voxelSize = count('voxelSize', true);
  const activeVoxels = count('activeVoxels', true);
  const memoryBytes = count('memoryBytes', true);
  return {
    triangles,
    vertices,
    elapsed,
    ...(voxelSize === undefined ? {} : { voxelSize }),
    ...(activeVoxels === undefined ? {} : { activeVoxels }),
    ...(memoryBytes === undefined ? {} : { memoryBytes }),
    ...snapshotPicovoxelMeshingReport(value),
  };
};

/**
 * Normalize `main()`'s result. `[]` is an empty scene (the geospec empty-scene convention).
 *
 * With a `region`, each Voxels part is trimmed to the box before meshing so it stays a closed shell,
 * and a part the box misses entirely is dropped. A Mesh part cannot be cropped without opening it,
 * so it is refused rather than delivered whole under a region.
 *
 * @param result - The value `main()` returned.
 * @param sessionLane - The session's resolved lane.
 * @param session - The session's voxel size and the build's crop box.
 * @param session.voxelSize - The session's voxel edge length in millimetres.
 * @param session.region - The crop box, when the build asked for one.
 * @param session.meshing - Adaptive meshing for Voxels parts, when the view asked for one.
 * @param session.memo - The per-part memo and the operation tier's names, when the tier serves the build (BP-5).
 * @returns The durable native handle, and how many Voxels parts it meshed and how many the memo answered.
 */
const normalizeResult = (
  result: unknown,
  sessionLane: PicovoxelLane,
  {
    voxelSize,
    region,
    meshing,
    memo,
  }: {
    readonly voxelSize: number;
    readonly region?: PicovoxelRegion;
    readonly meshing?: PicovoxelMeshing;
    readonly memo?: PartMemoInput;
  },
): { readonly handle: PicovoxelNativeHandle; readonly meshed: number; readonly reused: number } => {
  const session = { lane: sessionLane, adaptive: meshing !== undefined };
  const memoParts =
    memo === undefined
      ? undefined
      : createPartRun(memo, { voxelSize, region, meshing, session, hashMaxBytes: activeVoxelCountMaxBytes });
  const model = isRecordObject(result) && 'shapes' in result ? result : undefined;
  const modelShapes = model?.['shapes'];
  if (model && !Array.isArray(modelShapes)) {
    throw new TypeError('PicoVoxel model.shapes must be a flat array of Mesh, Voxels or part descriptors.');
  }
  const resources = model ? snapshotResources(model) : {};
  const values: readonly unknown[] = Array.isArray(modelShapes)
    ? modelShapes
    : Array.isArray(result)
      ? result
      : [result];
  const measured = values.map((value: unknown, index): MeasuredShape | undefined => {
    let shape = value;
    let name: string | undefined;
    let authoredMaterial: unknown;
    if (isRecordObject(value) && !isMesh(value) && !isVoxels(value)) {
      if ('children' in value) {
        throw new TypeError(
          `PicoVoxel main() result ${index + 1} cannot contain children. Return a flat array of parts.`,
        );
      }
      if (value['name'] !== undefined && typeof value['name'] !== 'string') {
        throw new TypeError(
          `PicoVoxel main() result ${index + 1} name must be a string. Omit it for a generated name.`,
        );
      }
      ({ name, shape } = value);
      authoredMaterial = value['material'];
    }
    const trimmedName = name?.trim();
    const authoredName = trimmedName?.length ? trimmedName : undefined;
    const part = { index, name: resolveShapeName({ index, name, source: 'authored' }) };
    const material = snapshotMaterial(
      authoredMaterial,
      `${part.name} (output ${index + 1})`,
      resources.textures?.length ?? 0,
    );
    const appearance = {
      ...(material === undefined ? {} : { material }),
      ...(authoredName === undefined ? {} : { authoredName }),
    };
    if (isMesh(shape)) {
      if (region !== undefined) {
        throw new TypeError(
          `PicoVoxel ${part.name} (output ${index + 1}) is a Mesh, which cannot be cropped to a region without opening its surface. Return Voxels (mesh.toVoxels()) for a region build, or omit region.`,
        );
      }
      const started = performance.now();
      const snapshot = { ...snapshotMesh(shape, part, session), ...appearance };
      return { shape: snapshot, elapsed: performance.now() - started };
    }
    if (isVoxels(shape)) {
      if (shape.isEmpty) {
        throw new TypeError(
          `PicoVoxel ${part.name} (output ${index + 1}) is an empty Voxels field. Return [] for an empty scene.`,
        );
      }
      return measureVoxels(shape, {
        part,
        appearance,
        region,
        memo: memoParts,
        hashMaxBytes: activeVoxelCountMaxBytes,
        mesh: (field) => snapshotMesh(meshPicovoxelField(field, meshing), part, session),
      });
    }
    throw new TypeError(
      `PicoVoxel main() result ${index + 1} must be Mesh, Voxels or { shape: Mesh | Voxels, name?: string, material?: Material }; received ${describeValue(shape)}.`,
    );
  });
  const delivered = measured.filter((entry) => entry !== undefined);
  return {
    handle: {
      shapes: delivered.map(({ shape }) => shape),
      ...resources,
      tessellation: tessellationOf(delivered, voxelSize, meshing),
      ...(region === undefined ? {} : { region: { min: [...region.min], max: [...region.max] } }),
    },
    // Only a Voxels part is meshed; an authored Mesh is delivered as it is. A part the memo answered was not meshed.
    meshed: delivered.filter(({ voxels }) => voxels !== undefined).length - (memoParts?.reused() ?? 0),
    reused: memoParts?.reused() ?? 0,
  };
};

/**
 * Safe export basenames are independent of display labels and payload-local identity.
 * @param shapes - Delivered part snapshots in output order.
 * @returns One safe unique filename per part.
 */
const stlFilenames = (shapes: readonly PicovoxelShapeSnapshot[]): string[] => {
  const used = new Set<string>();
  const encoder = new TextEncoder();
  return shapes.map(({ name }, index) => {
    // Replace path syntax and control characters; preserve safe Unicode in the actual filename.
    // oxlint-disable-next-line no-control-regex -- export filename trust boundary
    let stem = name.replaceAll(/[\u0000-\u001F\u007F-\u009F<>:"/\\|?*]/gu, '_').replace(/[. ]+$/u, '');
    if (/^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/iu.test(stem)) {
      stem = `_${stem}`;
    }
    let truncated = '';
    for (const point of stem) {
      if (encoder.encode(truncated + point).length > 120) {
        break;
      }
      truncated += point;
    }
    stem = truncated.replace(/[. ]+$/u, '') || resolveShapeName({ index });
    let candidate = stem;
    for (let suffix = 2; used.has(candidate.normalize('NFC').toLowerCase()); suffix++) {
      candidate = `${stem} ${suffix}`;
    }
    used.add(candidate.normalize('NFC').toLowerCase());
    return `${candidate}.stl`;
  });
};

// =============================================================================
// Issues
// =============================================================================

type PicoErrorLike = Error & { readonly code: PicoErrorCode };

/**
 * Whether a failure is a PicoVoxel error. The `PICO_` prefix is the runtime check; the typed code is
 * what ties every comparison below to picovoxel's exported `PicoErrorCode`, so a renamed code
 * breaks the build instead of silently falling through.
 *
 * @param error - The failure.
 * @returns `true` for a PicoVoxel error.
 */
const isPicoError = (error: unknown): error is PicoErrorLike => {
  if (!(error instanceof Error) || !('code' in error)) {
    return false;
  }
  const { code } = error;
  return typeof code === 'string' && code.startsWith('PICO_');
};

/**
 * Tau issue code for a PicoVoxel error code; the PicoVoxel code stays in `details.picoCode`.
 *
 * @param picoCode - The PicoVoxel error code, when the failure carried one.
 * @returns The Tau issue code.
 */
const issueCodeFor = (picoCode: PicoErrorCode | undefined): KernelIssueCode =>
  picoCode === 'PICO_OUT_OF_MEMORY'
    ? 'RESOURCE_LIMIT'
    : picoCode === 'PICO_LANE_LOOSENED'
      ? 'REPRESENTATION_UNSUPPORTED'
      : 'RUNTIME';

/**
 * PicoVoxel compiles an `SdfExpression` to a tape of at most a fixed number of instructions and refuses a longer one
 * with `PICO_INVALID_ARGUMENT`. The maximum it names is the only number the refusal carries; it stops counting at the
 * first instruction past it, so the demand is unknown.
 */
const tapeLimitPattern = /^Invalid SDF expression: more than (?<maximum>\d+) operations\./u;

/**
 * The capacity limit a PicoVoxel refusal names, when it is the tape-length refusal.
 *
 * @param picoCode - The PicoVoxel error code, when the failure carried one.
 * @param message - The failure's message.
 * @returns The limit details, or `undefined` for any other failure.
 */
const tapeLimitOf = (picoCode: PicoErrorCode | undefined, message: string): ResourceLimitDetails | undefined => {
  const maximum =
    picoCode === 'PICO_INVALID_ARGUMENT' ? tapeLimitPattern.exec(message)?.groups?.['maximum'] : undefined;
  return maximum === undefined
    ? undefined
    : {
        limit: 'picovoxel.tape.instructions',
        unit: '{instruction}',
        maximum: Number(maximum),
        demand: { kind: 'unknown' },
        origin: 'default',
      };
};

const outOfMemoryRemedy =
  ' PicoVoxel ran out of WebAssembly memory; increase voxelSize (cost grows with 1/voxelSize³) or shrink the model bounds.';

/**
 * PicoVoxel's own remedy for a loosened lane names session options Tau authors never see, so the
 * issue states Tau's: the kernel owns the lane, and exports replay the model exactly.
 */
const laneLoosenedMessage =
  "PicoVoxel refused fast-lane data in an exact build: this model reads geometry stamped LANE=fast (an STL or .vdb from a fast export) or asks for fastRenorm, and exact builds, which every export and GeoSpec check uses, never accept either. Regenerate the input with an exact export (lane: 'exact', the default) and remove fastRenorm (the lane decides it), or export this model with lane: 'fast' (STL only; the file is stamped LANE=fast).";

const messageFor = (picoCode: PicoErrorCode | undefined, message: string): string =>
  picoCode === 'PICO_OUT_OF_MEMORY'
    ? `${message}${outOfMemoryRemedy}`
    : picoCode === 'PICO_LANE_LOOSENED'
      ? laneLoosenedMessage
      : message;

type SessionFacts = { readonly lane: PicovoxelLane; readonly artifact: PicovoxelArtifact };

const buildIssue = (
  error: unknown,
  options: {
    readonly sourceMap: Parameters<typeof deriveLocationFromFrames>[1];
    readonly entryUrl: string;
    readonly session?: SessionFacts;
  },
): KernelIssue => {
  const stackFrames = parseStackTrace(error, {
    classifyFrame: createFrameClassifier(),
    sourceMap: options.sourceMap,
    resolveSourcePath,
    lastEntryName: options.entryUrl,
  });
  const picoCode = isPicoError(error) ? error.code : undefined;
  const message = error instanceof Error ? error.message : String(error);
  const tapeLimit = tapeLimitOf(picoCode, message);
  return {
    message: messageFor(picoCode, message),
    code: tapeLimit === undefined ? issueCodeFor(picoCode) : 'RESOURCE_LIMIT',
    type: 'runtime',
    severity: 'error',
    stackFrames,
    location: deriveLocationFromFrames(stackFrames, options.sourceMap, resolveSourcePath),
    details: {
      producer: { kernelId },
      ...(picoCode ? { picoCode } : {}),
      ...tapeLimit,
      ...(picoCode === 'PICO_LANE_LOOSENED' ? { refusal: 'PICOVOXEL_LANE_LOOSENED', picoMessage: message } : {}),
      ...options.session,
    },
  };
};

const multiUnavailableIssue = (reason: string): KernelIssue => ({
  message: `PicoVoxel's multi-threaded build cannot run in this worker (${reason}). Serve the app with COOP/COEP headers, or configure the kernel with wasm: 'auto' or 'serial'. Exact exports still work.`,
  code: 'KERNEL_CAPABILITY_MISSING',
  type: 'runtime',
  severity: 'error',
  details: { producer: { kernelId }, capability: 'PICOVOXEL_MULTI_UNAVAILABLE', reason },
});

const laneExportRefusal = (): KernelIssue => ({
  message:
    "PicoVoxel refuses a fast-lane GLB or glTF export: these formats have no slot to record the lane, so fast geometry would pass for exact. Export with lane: 'exact' (the default), or export STL, which is stamped LANE=fast.",
  code: 'REPRESENTATION_UNSUPPORTED',
  type: 'runtime',
  severity: 'error',
  details: { producer: { kernelId }, refusal: 'PICOVOXEL_LANE_EXPORT', lane: 'fast', format: 'glb' },
});

/**
 * The notice every export of a cropped handle carries, so a consumer can confirm the crop it asked for
 * and never read a region's bytes as the whole model.
 *
 * @param region - The box the handle was trimmed to.
 * @param format - The exported format.
 * @returns An informational issue naming the box.
 */
const regionNotice = (region: PicovoxelRegion, format: 'glb' | 'gltf' | 'stl'): KernelIssue => ({
  message: `PicoVoxel exported only the region min [${region.min.join(', ')}] max [${region.max.join(', ')}] mm of this model; geometry outside it was trimmed away.`,
  code: 'RESOURCE_LIMIT',
  type: 'runtime',
  severity: 'info',
  details: { producer: { kernelId }, region: { min: [...region.min], max: [...region.max] }, format },
});

const regionKey = (region: PicovoxelRegion | undefined): string =>
  region === undefined ? '' : JSON.stringify([region.min, region.max]);

/**
 * Refuse an export whose requested region differs from the one the handle was built with; the runtime
 * replays the export's region into the build, so a mismatch means the bytes would misreport the crop.
 *
 * @param requested - The export's region option.
 * @param built - The handle's region.
 * @returns A typed refusal.
 */
const regionMismatchRefusal = (
  requested: PicovoxelRegion | undefined,
  built: PicovoxelRegion | undefined,
): KernelIssue => ({
  message: `PicoVoxel refuses to export a handle built for ${built === undefined ? 'the whole model' : 'a different region'} as ${requested === undefined ? 'the whole model' : 'the requested region'}. Rebuild the model with the export's region.`,
  code: 'REPRESENTATION_UNSUPPORTED',
  type: 'runtime',
  severity: 'error',
  details: {
    producer: { kernelId },
    refusal: 'PICOVOXEL_REGION_MISMATCH',
    ...(requested === undefined ? {} : { requested: { min: [...requested.min], max: [...requested.max] } }),
    ...(built === undefined ? {} : { built: { min: [...built.min], max: [...built.max] } }),
  },
});

const noShapesIssue = (): KernelIssue => ({
  message: 'PicoVoxel has no shapes to export: main() returned an empty scene.',
  code: 'RENDER_ARTIFACT_MISSING',
  type: 'runtime',
  severity: 'error',
  details: { producer: { kernelId } },
});

/**
 * The visible warning when a fast render on the multi-threaded build failed for memory and was
 * rebuilt on the single-threaded build (D21). It is never silent: the result carries it.
 *
 * @param picoCode - The failure the multi build raised.
 * @returns The warning issue.
 */
const serialRetryIssue = (picoCode: PicoErrorCode): KernelIssue => ({
  message:
    picoCode === 'PICO_WASM_INIT_FAILED'
      ? "PicoVoxel's multi-threaded build could not start in this worker, so this render was rebuilt on the single-threaded build. The device may be short of memory for the shared heap; exports are unaffected."
      : "PicoVoxel's multi-threaded build ran out of WebAssembly memory, so this render was rebuilt on the single-threaded build. Increase voxelSize (cost grows with 1/voxelSize³) or shrink the model bounds to render multi-threaded again.",
  // A build that cannot start is a missing capability; one that ran out of memory hit a limit.
  code: picoCode === 'PICO_WASM_INIT_FAILED' ? 'KERNEL_CAPABILITY_MISSING' : 'RESOURCE_LIMIT',
  type: 'runtime',
  severity: 'warning',
  details: { producer: { kernelId }, picoCode, retry: 'PICOVOXEL_SERIAL_RETRY', from: 'multi', to: 'serial' },
});

/** Failures of a multi fast session that one serial rebuild may recover (D21). */
const serialRetryCodes: ReadonlySet<PicoErrorCode> = new Set<PicoErrorCode>([
  'PICO_OUT_OF_MEMORY',
  'PICO_WASM_INIT_FAILED',
]);

/**
 * Whether a failure leaves the runtime unusable: a WebAssembly trap (PicoVoxel maps a guarded one to
 * `PICO_OUT_OF_MEMORY`), after which the module is aborted and every later call would fail.
 *
 * @param error - The render failure.
 * @returns `true` when the runtime must be recycled.
 */
const isTrap = (error: unknown): boolean =>
  error instanceof WebAssembly.RuntimeError ||
  (error instanceof Error && error.cause instanceof WebAssembly.RuntimeError) ||
  (isPicoError(error) && error.code === 'PICO_OUT_OF_MEMORY');

/**
 * A superseded render's cancellation, which the framework recognises by name and must receive
 * unchanged (the realm-safe check `isRenderAbortedError` performs).
 *
 * @param error - The render failure.
 * @returns `true` for a cooperative abort.
 */
const isRenderAborted = (error: unknown): boolean => error instanceof Error && error.name === 'RenderAbortedError';

class PicovoxelBuildError extends Error {
  public readonly issues: readonly KernelIssue[];

  public constructor(issues: readonly KernelIssue[]) {
    super(issues.map((issue) => issue.message).join('; '));
    this.issues = issues;
  }
}

// =============================================================================
// Parameters
// =============================================================================

/**
 * Declare `voxelSize` as a length in millimetres so hosts show and convert it with a unit.
 *
 * @param schema - The JSON schema inferred from the defaults.
 * @returns The schema with the `voxelSize` claim.
 */
const declareVoxelSize = (schema: Readonly<{ properties?: unknown }>): Readonly<Record<string, unknown>> => {
  const { properties } = schema;
  if (!isRecordObject(properties) || !isRecordObject(properties['voxelSize'])) {
    return { ...schema };
  }
  return {
    ...schema,
    properties: {
      ...properties,
      voxelSize: {
        ...properties['voxelSize'],
        exclusiveMinimum: 0,
        description: 'Voxel edge length. Cost grows roughly with 1/voxelSize³; start coarse and refine.',
        'x-tau-unit': 'mm',
        'x-tau-quantity-kind': quantityKinds.length,
      },
    },
  };
};

// =============================================================================
// Kernel
// =============================================================================

/** PicoVoxel kernel capability. @public */
export const picovoxelKernel = defineKernel({
  id: kernelId,
  extensions: ['ts', 'js'],
  detectImport: picovoxelDetectPattern,
  builtinModuleNames: [...picovoxelBuiltinModuleNames],
  // Resolves through the bundler and reads model sources only as bundle output.
  sourceIdentity: 'bundle',
  builtinPackages: { picovoxel: picovoxelPackage },
  name: 'PicovoxelKernel',
  version: kernelVersion,
  optionsSchema: picovoxelOptionsSchema,
  // BP-1b: an exact build runs the serial artifact whatever the options; a fast build's bytes depend on its artifact.
  identityOptions: ({ wasm }, build) => (build?.lane === 'exact' ? {} : { wasm }),
  evaluateOptionsSchema: picovoxelRenderSchema,
  views: { model: { title: 'Model', mimeType: 'model/gltf-binary', content: ['includeEdges', 'includeTopology'] } },
  // D21: every PicoVoxel call checks for a newer render first, so a superseded build stops between
  // native operations instead of running to completion.
  cancellation: 'cooperative',
  exports: {
    glb: {
      title: 'glTF binary',
      mimeType: 'model/gltf-binary',
      extension: 'glb',
      optionsSchema: picovoxelExportSchemas.glb,
      content: ['includeEdges', 'includeTopology'],
    },
    gltf: {
      title: 'glTF JSON',
      mimeType: 'model/gltf+json',
      extension: 'gltf',
      optionsSchema: picovoxelExportSchemas.gltf,
      content: ['includeEdges', 'includeTopology'],
    },
    stl: { title: 'STL', mimeType: 'model/stl', extension: 'stl', optionsSchema: picovoxelExportSchemas.stl },
  },

  async initialize(options, runtime): Promise<PicovoxelContext> {
    const root = await import('picovoxel');
    const authorResources = new Set<AuthorResource>();
    await registerPicovoxelModules(runtime, root, authorResources);
    const unavailable = multiUnavailableReason();
    runtime.logger.log(
      unavailable === undefined
        ? `PicoVoxel fast-lane WASM variant: ${options.wasm}`
        : `PicoVoxel fast-lane WASM variant: ${options.wasm} (multi-threaded build unavailable: ${unavailable})`,
    );
    return {
      root,
      wasm: options.wasm,
      recycleHeapBytes: options.recycleHeapBytes,
      runtimes: new Map(),
      heaps: new Map(),
      authorResources,
      // Explicit off constructs nothing: no tier, no resident session, no key built.
      tier:
        options.computeReuse === false
          ? undefined
          : createOperationTier({
              capacity: options.computeReuseBytes ?? Math.floor(options.recycleHeapBytes / 2),
              unrouted: (facade, name) => unroutedMethods.get(facade)!.get(name)!,
            }),
      partMemo: options.computeReuse === false ? undefined : createPartMemo(),
    };
  },

  async resolve({ entryPath }, runtime) {
    return runtime.bundler.resolveDependencies(entryPath);
  },

  async describe({ entryPath }, runtime) {
    const relativeFilePath = toVmEntryPath(entryPath);
    try {
      const bundleResult = await runtime.bundler.bundle(entryPath);
      if (!bundleResult.success) {
        return createKernelError(enrichIssueLocation(bundleResult.issues, relativeFilePath));
      }
      const executeResult = await runtime.execute(bundleResult.code);
      if (!executeResult.success) {
        return createKernelError(enrichIssueLocation(executeResult.issues, relativeFilePath));
      }
      const defaultParameters = extractDefaultParameters(resolveModule(executeResult.value));
      const jsonSchema = declareVoxelSize(await jsonSchemaFromJson(defaultParameters));
      return await describeModuleParameters(
        {
          entryPath,
          defaults: defaultParameters,
          schema: jsonSchema,
          identity: { id: 'urn:taucad:picovoxel:parameters', name: 'PicovoxelParameters' },
        },
        runtime,
      );
    } catch (error) {
      return createKernelError([
        {
          message: error instanceof Error ? error.message : 'Failed to extract PicoVoxel parameters.',
          code: 'RUNTIME',
          type: 'runtime',
          severity: 'error',
          location: { fileName: relativeFilePath, startLineNumber: 1, startColumn: 1 },
        },
      ]);
    }
  },

  async evaluate({ entryPath, parameters, options }, runtime, context) {
    const relativeFilePath = toVmEntryPath(entryPath);
    const bundleResult = await runtime.bundler.bundle(entryPath);
    if (!bundleResult.success) {
      throw new PicovoxelBuildError(enrichIssueLocation(bundleResult.issues, relativeFilePath));
    }
    const executeResult = await runtime.execute(bundleResult.code);
    if (!executeResult.success) {
      throw new PicovoxelBuildError(enrichIssueLocation(executeResult.issues, relativeFilePath));
    }
    const issueContext = { sourceMap: bundleResult.sourceMap, entryUrl: executeResult.entryUrl ?? relativeFilePath };
    const module = resolveModule(executeResult.value);

    const { lane } = options;
    const meshingDecision = resolvePicovoxelMeshing(options, lane, picovoxelBuild.version);
    if ('refusal' in meshingDecision) {
      throw new PicovoxelBuildError([meshingDecision.refusal]);
    }
    const meshingOptions = meshingDecision;
    const artifact = artifactFor(lane, context.wasm);
    if (artifact === 'multi') {
      // An explicit multi request that cannot be honoured fails visibly; it never falls back.
      const unavailable = multiUnavailableReason();
      if (unavailable !== undefined) {
        throw new PicovoxelBuildError([multiUnavailableIssue(unavailable)]);
      }
    }

    const build = async (sessionArtifact: PicovoxelArtifact, calls: BuildCalls) => {
      let pico: Pico | undefined;
      let recycleReason: string | undefined;
      // The tier serves a build only while the runtime's compute reuse is on (the same rule as Replicad's).
      const tier = runtime.compute.status === 'on' ? context.tier : undefined;
      let tierBuild: OperationTierBuild | undefined;
      let tierReport: OperationTierReport | undefined;
      /**
       * End the tier's build once, on every path: it disposes what the build made that is not an entry.
       *
       * @returns The tier's report, when a tier served the build.
       */
      const endTier = (): OperationTierReport | undefined => {
        if (tierBuild && !tierReport) {
          tierReport = tierBuild.end();
        }
        currentTier = undefined;
        return tierReport;
      };
      try {
        // The span covers the session's open too, so an attempt whose runtime or session fails to start still ends one.
        const built = await inSpan(
          runtime.tracer.startSpan('picovoxel.run-main', { stage: 'voxels', lane, artifact: sessionArtifact }),
          async () => {
            const voxelSize = resolveVoxelSize(parameters);
            const acquired = await acquireSession(context, runtime, {
              tier,
              artifact: sessionArtifact,
              lane,
              voxelSize,
            });
            ({ tierBuild } = acquired);
            const session = acquired.pico;
            pico = session;
            // BP-8: the build's interruptible calls capture its own epoch, which its abort cancels. On shared words the
            // client cancels it too, from its own thread, which stops a call this thread is blocked in.
            const interrupt = beginBuildInterrupt(session, runtime.signal);
            if (interrupt.shared) {
              runtime.armInterrupt?.(interrupt);
            }
            runtime.logger.debug(
              `PicoVoxel session variant=${sessionArtifact} pthreads=${session.module.PThread?.runningWorkers.length ?? 0} lane=${session.lane}`,
            );
            const result = await runMain(module, withAbortChecks(session), parameters);
            calls.phase = 'kernel';
            tierBuild?.endMain();
            const { handle: nativeHandle } = await inSpan(
              runtime.tracer.startSpan('picovoxel.render-output', { stage: 'render-output', lane }),
              () =>
                normalizeResult(result, lane, {
                  voxelSize,
                  region: options.region,
                  ...meshingOptions,
                  ...(tierBuild && context.partMemo && tier
                    ? { memo: { parts: context.partMemo, identity: tier.identity } }
                    : {}),
                }),
              (output) => ({
                parts: output.handle.shapes.length,
                partsMeshed: output.meshed,
                partsReused: output.reused,
              }),
            );
            const { mechanism, issues } = await readMechanismExport({
              module,
              parameters,
              kernelId,
              formatError: (error) => {
                if (isRenderAborted(error)) {
                  throw error;
                }
                if (isTrap(error)) {
                  recycleReason = 'the mechanism trapped';
                }
                return buildIssue(error, { ...issueContext, session: { lane, artifact: sessionArtifact } });
              },
            });
            const report = endTier();
            return {
              handle: {
                ...nativeHandle,
                ...(mechanism === undefined ? {} : { mechanism }),
                ...(issues.length > 0 ? { mechanismIssues: issues } : {}),
              },
              issues,
              report,
            };
          },
          (value) => ({
            parts: value.handle.shapes.length,
            ...callAttributes(calls),
            ...(value.report === undefined ? {} : tierAttributes(value.report)),
          }),
        );
        logSessionMemory(runtime.logger, pico!, sessionArtifact);
        // A call the tier answered from an entry or served from a fast session was reused; every other one was computed.
        const reused = (built.report?.hits ?? 0) + (built.report?.served ?? 0);
        const handle: PicovoxelNativeHandle = built.handle;
        return {
          handle,
          issues: built.issues,
          build: { operations: { reused, computed: totalCalls(calls.main) - reused } },
          // BP-2: the publication guard charges a queued build for the snapshot its handle keeps alive.
          nativeHandleBytes: handleBytes(built.handle),
        };
      } catch (error) {
        if (isTrap(error)) {
          recycleReason = 'the build trapped';
        }
        throw error;
      } finally {
        currentBuild = undefined;
        endTier();
        // Read before the session is released: the heap never shrinks, and the far store holds what the pager parked.
        const { heapBytes, farBytes } = pico === undefined ? { heapBytes: 0, farBytes: 0 } : runtimeMemory(pico);
        // A resident session outlives the build; only a session the tier does not hold is released with it.
        if (!releaseRender(tier ? undefined : pico, context.authorResources)) {
          recycleReason ??= 'a session could not be disposed';
        }
        if (heapBytes + farBytes > context.recycleHeapBytes) {
          recycleReason ??=
            farBytes === 0
              ? `its heap reached ${heapBytes} bytes`
              : `its heap and far store reached ${heapBytes + farBytes} bytes (heap ${heapBytes}, far ${farBytes})`;
        }
        if (sessionArtifact !== context.wasm) {
          // D-RT-18: only the fast lane's artifact stays warm. When that is the multi build, the serial runtime
          // serves just exact renders, exports and the D21 retry, so it is released instead of holding its own
          // heap for the worker's life; the next exact render instantiates the module it already compiled.
          recycleReason ??= 'only the fast lane keeps its runtime warm';
        }
        if (recycleReason !== undefined) {
          await recycleRuntime(context, runtime.logger, { artifact: sessionArtifact, reason: recycleReason });
        }
      }
    };

    const fail = (
      error: unknown,
      { sessionArtifact, calls }: { readonly sessionArtifact: PicovoxelArtifact; readonly calls: BuildCalls },
      extra: readonly KernelIssue[] = [],
    ): never => {
      if (isRenderAborted(error)) {
        runtime.logger.debug(
          `PicoVoxel stopped a superseded build after ${totalCalls(calls.main) + totalCalls(calls.kernel)} PicoVoxel calls`,
        );
        throw error;
      }
      throw new PicovoxelBuildError([
        buildIssue(error, { ...issueContext, session: { lane, artifact: sessionArtifact } }),
        ...extra,
      ]);
    };

    const calls = startBuildCalls();
    try {
      return await build(artifact, calls);
    } catch (error) {
      if (artifact !== 'multi' || !isPicoError(error) || !serialRetryCodes.has(error.code)) {
        return fail(error, { sessionArtifact: artifact, calls });
      }
      // D21: one serial rebuild, surfaced as a warning on the result; never a silent fallback.
      const warning = serialRetryIssue(error.code);
      runtime.logger.warn(warning.message, { data: { picoCode: error.code } });
      // The retry is a build of its own: it reports only its own calls.
      const retryCalls = startBuildCalls();
      try {
        const result = await build('serial', retryCalls);
        return { ...result, issues: [...result.issues, warning] };
      } catch (retryError) {
        return fail(retryError, { sessionArtifact: 'serial', calls: retryCalls }, [warning]);
      }
    }
  },

  async render({ handle, content }, _runtime, context) {
    let issues: KernelIssue[] = [];
    return {
      content: picovoxelToGlb(handle, {
        includeTopology: content?.includeTopology === true,
        ...(context.partMemo ? { partMemo: context.partMemo } : {}),
        onMechanismIssues: (warnings) => {
          issues = warnings;
        },
      }),
      ...(handle.tessellation === undefined ? {} : { tessellation: handle.tessellation }),
      issues,
    };
  },

  async onDispose(context) {
    context.tier?.drop();
    const runtimes = await Promise.allSettled(context.runtimes.values());
    context.runtimes.clear();
    context.heaps.clear();
    // Author resources left by module top-level code, then every started runtime; a teardown that
    // throws never stops the rest.
    for (const settled of runtimes) {
      if (settled.status === 'fulfilled') {
        context.authorResources.add(settled.value);
      }
    }
    releaseRender(undefined, context.authorResources);
  },

  // Observation only (PR-1b): the linear memory of every warm runtime, summed; none before the first render or after
  // the last runtime is recycled. The recycle threshold above keeps reading the session's own heap.
  observedHeapBytes(context) {
    if (context.heaps.size === 0) {
      return undefined;
    }
    let bytes = 0;
    for (const module of context.heaps.values()) {
      bytes += module.HEAPU8.byteLength;
    }
    return bytes;
  },

  serializeHandle({ handle }): PicovoxelSerializedHandle {
    // MessagePack retains Uint8Array but restores other typed arrays as raw bytes.
    return {
      ...handle,
      shapes: handle.shapes.map((shape) => ({
        ...shape,
        vertices: snapshotBytes(shape.vertices),
        triangles: snapshotBytes(shape.triangles),
      })),
    };
  },

  deserializeHandle({ serialized }) {
    if (!isRecordObject(serialized) || !Array.isArray(serialized.shapes)) {
      throw new TypeError('Invalid PicoVoxel serialized handle: expected a shapes array.');
    }
    const resources = snapshotResources(serialized);
    const tessellation = snapshotTessellation(serialized.tessellation);
    return {
      ...resources,
      ...(serialized.region === undefined ? {} : { region: picovoxelRegionSchema.parse(serialized.region) }),
      ...(tessellation === undefined ? {} : { tessellation }),
      ...(serialized.mechanism === undefined ? {} : { mechanism: snapshotJson(serialized.mechanism) }),
      ...(serialized.mechanismIssues === undefined
        ? {}
        : {
            mechanismIssues: mechanismIssuesSchema.parse(snapshotJson(serialized.mechanismIssues)),
          }),
      shapes: serialized.shapes.map((value: unknown, index): PicovoxelShapeSnapshot => {
        if (
          !isRecordObject(value) ||
          typeof value['name'] !== 'string' ||
          !(value['vertices'] instanceof Uint8Array) ||
          !(value['triangles'] instanceof Uint8Array) ||
          !isLane(value['lane'])
        ) {
          throw new TypeError(
            `Invalid PicoVoxel serialized shape ${index}: expected name, Uint8Array vertex/triangle bytes and an exact/fast lane.`,
          );
        }
        const name = resolveShapeName({ index, name: value['name'], source: 'authored' });
        const authoredName: unknown = value['authoredName'];
        if (
          authoredName !== undefined &&
          (typeof authoredName !== 'string' || !authoredName.trim() || authoredName.trim() !== name)
        ) {
          throw new TypeError(
            `Invalid PicoVoxel serialized shape ${index}: authoredName must match its nonblank display name.`,
          );
        }
        // MessagePack byte views need not be four-byte aligned; own them before interpreting scalars.
        const vertices = new Float32Array(restoredWords(value['vertices'], index, 'vertices'));
        const triangles = new Uint32Array(restoredWords(value['triangles'], index, 'triangles'));
        if (value['vertices'].byteLength % 12 !== 0 || value['triangles'].byteLength % 12 !== 0) {
          throw new TypeError(
            `Invalid PicoVoxel serialized shape ${index}: vertex/triangle bytes must contain scalar triples.`,
          );
        }
        const kept = validateMeshArrays({
          vertices,
          triangles,
          label: `${name} (output ${index + 1})`,
          // A snapshot restores as it was built: an adaptive handle kept its in-line seam triangles.
          keepInLine: tessellation?.adaptivity !== undefined,
        });
        const material = snapshotMaterial(
          value['material'],
          `${name} (output ${index + 1})`,
          resources.textures?.length ?? 0,
        );
        return {
          name,
          vertices,
          triangles: kept,
          lane: value['lane'],
          ...(authoredName === undefined ? {} : { authoredName: name }),
          ...(material === undefined ? {} : { material }),
        };
      }),
    };
  },

  async export(input, _runtime, context) {
    const { shapes, region } = input.handle;
    if (regionKey(input.options.region) !== regionKey(region)) {
      throw new PicovoxelBuildError([regionMismatchRefusal(input.options.region, region)]);
    }
    const cropNotice: KernelIssue[] = region === undefined ? [] : [regionNotice(region, input.exportId)];
    switch (input.exportId) {
      case 'glb':
      case 'gltf': {
        // Checked against the handle too: fast provenance never passes for exact, whatever was asked.
        if (input.options.lane === 'fast' || shapes.some((shape) => shape.lane === 'fast')) {
          throw new PicovoxelBuildError([laneExportRefusal()]);
        }
        let issues: KernelIssue[] = [];
        const bytes = (input.exportId === 'gltf' ? picovoxelToGltf : picovoxelToGlb)(input.handle, {
          coordinateSystem: input.options.coordinateSystem,
          unit: input.options.unit,
          includeTopology: input.content?.includeTopology === true,
          ...(context.partMemo ? { partMemo: context.partMemo } : {}),
          onMechanismIssues: (warnings) => {
            issues = warnings;
          },
        });
        return {
          files: [createExportFile(input.exportId, `model.${input.exportId}`, asBuffer(bytes))],
          issues: [...(input.handle.mechanismIssues ?? []), ...issues, ...cropNotice],
        };
      }
      case 'stl': {
        if (shapes.length === 0) {
          throw new PicovoxelBuildError([noShapesIssue()]);
        }
        const { unit, scale, offset, lane } = input.options;
        const filenames = stlFilenames(shapes);
        return {
          files: nonemptyExportFiles(
            shapes.map((shape, index) =>
              createExportFile(
                'stl',
                filenames[index]!,
                // An explicit fast export is the consent: the header carries LANE=fast, as does any shape
                // with fast provenance. An exact export of an exact handle never stamps.
                // `acceptLane` is PicoVoxel's own form of that consent (rider R2).
                asBuffer(
                  memoizedStl(context.partMemo, {
                    part: context.partMemo?.keyOf(shape.vertices),
                    extra: JSON.stringify([unit, scale, offset, lane === 'fast' || shape.lane === 'fast']),
                    build: () =>
                      asBuffer(
                        lane === 'fast' || shape.lane === 'fast'
                          ? context.root.meshToStlBytes(
                              shape.vertices,
                              shape.triangles,
                              { unit, scale, offset, acceptLane: 'fast' },
                              'fast',
                            )
                          : context.root.meshToStlBytes(shape.vertices, shape.triangles, { unit, scale, offset }),
                      ),
                  }),
                ),
              ),
            ),
          ),
          issues: [...(input.handle.mechanismIssues ?? []), ...cropNotice],
        };
      }
      default: {
        const exhaustive: never = input;
        throw new PicovoxelBuildError([
          {
            message: `Unsupported PicoVoxel export format: ${String(exhaustive)}.`,
            code: 'KERNEL_CAPABILITY_MISSING',
            type: 'runtime',
            severity: 'error',
          },
        ]);
      }
    }
  },
});
