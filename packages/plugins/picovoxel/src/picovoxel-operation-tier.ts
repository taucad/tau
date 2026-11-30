/* oxlint-disable no-bitwise -- cyrb128 mixes four 32-bit lanes. */
/**
 * The live operation tier (PicoVoxel compute-reuse blueprint BP-4): on a build miss, a voxel-producing facade call
 * whose receiver and operands carry lineage is answered from the build's resident session when its key repeats, so an
 * edit executes only the operations no earlier build in the worker produced.
 *
 * - **Key.** Operation name, canonical arguments (IEEE-exact numbers, `-0` kept apart, typed arrays hashed, `consume`
 *   removed), operand keys, the effective per-operation options, and the session's environment: kernel version and
 *   voxel size. Lane and artifact stay out (BP-6): the lane changes bytes only through the offset family's
 *   `fastRenorm` default, which is keyed as the effective option, and the artifact changes none (the determinism
 *   gate in `picovoxel.sharing.test.ts`). Provenance is a function of lineage, since every value-changing option is
 *   in an ancestor's key.
 * - **Builders by content.** `createMesh` is keyed by its arrays; a lattice's key advances with every `addBeam` and
 *   `addSphere`.
 * - **Effect table, default opaque.** {@link operationEffects} classifies every facade method. A method it does not
 *   name drops the identity of its receiver and of every facade argument, and evicts a live entry passed to it.
 * - **Residency.** One session per (artifact, lane, voxel size) stays open between builds. A hit returns the cached
 *   wrapper itself, an entry's `dispose` is a no-op while it is resident, `consume` on an entry runs the pure path, and
 *   every other facade object a build created is disposed when the build ends.
 * - **Fast-to-exact sharing (BP-6).** An exact-lane miss whose key a fast session holds with exact provenance is
 *   served from it: the call returns a stand-in at once, and the grid is materialized only when a call that runs
 *   consumes it or code reads it (the kernel reads every grid `main()` returns). Materializing copies the grid as VDB
 *   bytes when its recorded native time, with the deferred ancestors it stands for, exceeds the copy estimate
 *   (`memUsage` ÷ {@link copyThroughput}); otherwise it recomputes the call in the exact session and counts it
 *   as declined. VDB is the carrier only, never an identity: its bytes carry a fresh UUID.
 *
 * Builds in one worker never overlap (the runtime serializes kernel operations), so the tier holds one build at a
 * time.
 */
import type { Pico, Voxels } from 'picovoxel';

// =============================================================================
// Effect table
// =============================================================================

/**
 * What a facade method does to lineage:
 *
 * - `entry`: produces a `Voxels` and is pure in its receiver and operands; a tier entry.
 * - `keyed`: pure; its result is keyed but not cached (cheap, or not a grid). `Voxels.clone` keeps its receiver's key.
 * - `builder`: advances its receiver's content key and changes nothing else.
 * - `query`: reads; no key changes.
 * - `producer`: pure, but its result carries no lineage (an operand built from it is opaque).
 * - `mutator`: changes its receiver; the receiver loses its identity and, if it is an entry, is evicted.
 * - `owner-mutator`: changes the grid or field that owns its receiver (a metadata write); that owner is treated as a
 *   `mutator` receiver.
 * - `passthrough`: runs author code; its result keeps whatever key it has.
 */
export type OperationEffect =
  | 'entry'
  | 'keyed'
  | 'builder'
  | 'query'
  | 'producer'
  | 'mutator'
  | 'owner-mutator'
  | 'passthrough';

/**
 * Every facade method the PicoVoxel surface exposes, by `Facade.method` as the kernel names it. `dispose` is never
 * routed through the tier. A method absent from this table is opaque.
 */
export const operationEffects: Readonly<Record<string, OperationEffect>> = {
  'Pico.createVoxels': 'entry',
  'Pico.voxelsFromVdb': 'entry',
  'Pico.createMesh': 'keyed',
  'Pico.meshFromStl': 'keyed',
  'Pico.createLattice': 'keyed',
  'Pico.createPolyLine': 'producer',
  'Pico.createScalarField': 'producer',
  'Pico.createVectorField': 'producer',
  'Pico.createVdb': 'producer',
  'Pico.openVdb': 'producer',
  'Pico.scope': 'passthrough',
  'Pico.voxelToMm': 'query',
  'Pico.mmToVoxel': 'query',
  'Pico.vdbVoxelSize': 'query',
  'PicoRuntime.createPico': 'producer',
  'Voxels.union': 'entry',
  'Voxels.subtract': 'entry',
  'Voxels.intersect': 'entry',
  'Voxels.offset': 'entry',
  'Voxels.doubleOffset': 'entry',
  'Voxels.smoothen': 'entry',
  'Voxels.fillet': 'entry',
  'Voxels.shell': 'entry',
  'Voxels.trim': 'entry',
  'Voxels.projectZSlice': 'entry',
  'Voxels.withMesh': 'entry',
  'Voxels.withLattice': 'entry',
  'Voxels.withImplicit': 'entry',
  'Voxels.maskedByImplicit': 'entry',
  'Voxels.clone': 'keyed',
  'Voxels.toMesh': 'keyed',
  'Voxels.toScalarField': 'producer',
  'Voxels.densifyInterior': 'mutator',
  'Voxels.bounds': 'query',
  'Voxels.closestPointOnSurface': 'query',
  'Voxels.closestPointsOnSurface': 'query',
  'Voxels.dimensions': 'query',
  'Voxels.equals': 'query',
  'Voxels.getSlice': 'query',
  'Voxels.gridHash': 'query',
  'Voxels.isInside': 'query',
  'Voxels.properties': 'query',
  'Voxels.raycastBatch': 'query',
  'Voxels.raycastToSurface': 'query',
  'Voxels.sliceOrigin': 'query',
  'Voxels.streamMesh': 'query',
  'Voxels.streamStl': 'query',
  'Voxels.surfaceNormal': 'query',
  'Mesh.toVoxels': 'entry',
  'Mesh.shellVoxels': 'entry',
  'Mesh.merged': 'keyed',
  'Mesh.mirror': 'keyed',
  'Mesh.transform': 'keyed',
  'Mesh.bounds': 'query',
  'Mesh.measure': 'query',
  'Mesh.streamStl': 'query',
  'Mesh.toGlb': 'query',
  'Mesh.toStl': 'query',
  'Lattice.toVoxels': 'entry',
  'Lattice.addBeam': 'builder',
  'Lattice.addSphere': 'builder',
  'PolyLine.addVertex': 'mutator',
  'PolyLine.addVertices': 'mutator',
  'PolyLine.bounds': 'query',
  'VdbFile.add': 'mutator',
  'VdbFile.fields': 'query',
  'VdbFile.getScalarField': 'producer',
  'VdbFile.getVectorField': 'producer',
  'VdbFile.getVoxels': 'producer',
  'VdbFile.toBytes': 'query',
  'Field.bounds': 'query',
  'Field.dimensions': 'query',
  'Field.get': 'query',
  'Field.getSlice': 'query',
  'Field.signedDistanceAt': 'query',
  'Field.traverse': 'query',
  'Field.clone': 'producer',
  'Field.set': 'mutator',
  'Field.remove': 'mutator',
  'Metadata.get': 'query',
  'Metadata.names': 'query',
  'Metadata.typeOf': 'query',
  'Metadata.set': 'owner-mutator',
  'Metadata.remove': 'owner-mutator',
};

const offsetFamily = new Set([
  'Voxels.offset',
  'Voxels.doubleOffset',
  'Voxels.smoothen',
  'Voxels.fillet',
  'Voxels.shell',
]);
/** The offset family's engine flags, keyed through `effectiveOptions` instead of as written. */
const offsetEngineFlags = new Set(['fastRenorm', 'fastSweeping']);

/**
 * The pinned copy throughput of fast-to-exact sharing: `memUsage` bytes per millisecond for one grid's VDB encode in
 * the donor session plus its decode in the exact session, the slower end of 176–329 thousand measured on spheres and
 * beams at voxel sizes 0.25–0.75, serial and multi donors (BP-6 evidence). A grid is copied only when the native time
 * it stands for exceeds `memUsage / copyThroughput` milliseconds.
 */
export const copyThroughput = 200_000;

// =============================================================================
// Hashing (synchronous: facade calls are synchronous)
// =============================================================================

/**
 * Finish a 128-bit state into hexadecimal text (cyrb128's avalanche).
 *
 * @param state - The four 32-bit lanes.
 * @returns 32 hexadecimal characters.
 */
const finish = (state: readonly [number, number, number, number]): string => {
  let [h1, h2, h3, h4] = state;
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597_399_067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2_869_860_233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951_274_213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2_716_044_179);
  h1 ^= h2 ^ h3 ^ h4;
  h2 ^= h1;
  h3 ^= h1;
  h4 ^= h1;
  return [h1, h2, h3, h4].map((value) => (value >>> 0).toString(16).padStart(8, '0')).join('');
};

/**
 * A 128-bit hash of key text. Keys are not adversarial (a model only ever shares a worker with itself), so a fast
 * non-cryptographic hash bounds key length without a meaningful collision risk.
 *
 * @param text - The key text.
 * @returns 32 hexadecimal characters.
 */
const hashText = (text: string): string => {
  let h1 = 1_779_033_703;
  let h2 = 3_144_134_277;
  let h3 = 1_013_904_242;
  let h4 = 2_773_480_762;
  for (let index = 0; index < text.length; index++) {
    const code = text.codePointAt(index)!;
    h1 = h2 ^ Math.imul(h1 ^ code, 597_399_067);
    h2 = h3 ^ Math.imul(h2 ^ code, 2_869_860_233);
    h3 = h4 ^ Math.imul(h3 ^ code, 951_274_213);
    h4 = h1 ^ Math.imul(h4 ^ code, 2_716_044_179);
  }
  return finish([h1, h2, h3, h4]);
};

/**
 * A 128-bit hash of a byte range, over its 32-bit words, its length and its tail bytes.
 *
 * @param data - The bytes, as any view over them.
 * @returns 32 hexadecimal characters.
 */
const hashBytes = (data: ArrayBufferView): string => {
  const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  let h1 = 0x6a_09_e6_67 ^ bytes.byteLength;
  let h2 = 0xbb_67_ae_85;
  let h3 = 0x3c_6e_f3_72;
  let h4 = 0xa5_4f_f5_3a;
  const words = bytes.byteLength >>> 2;
  const view =
    bytes.byteOffset % 4 === 0
      ? new Uint32Array(bytes.buffer, bytes.byteOffset, words)
      : new Uint32Array(bytes.slice(0, words * 4).buffer);
  for (let index = 0; index < words; index += 4) {
    h1 = Math.imul(h1 ^ view[index]!, 597_399_067) ^ (h1 >>> 15);
    h2 = Math.imul(h2 ^ (view[index + 1] ?? 0x9e_37_79_b9), 2_869_860_233) ^ (h2 >>> 13);
    h3 = Math.imul(h3 ^ (view[index + 2] ?? 0x7f_4a_7c_15), 951_274_213) ^ (h3 >>> 16);
    h4 = Math.imul(h4 ^ (view[index + 3] ?? 0x94_d0_49_bb), 2_716_044_179) ^ (h4 >>> 14);
  }
  for (let index = words * 4; index < bytes.byteLength; index++) {
    h1 = Math.imul(h1 ^ bytes[index]!, 597_399_067);
  }
  return finish([h1 ^ h4, h2 ^ h1, h3 ^ h2, h4 ^ h3]);
};

// =============================================================================
// Canonical arguments
// =============================================================================

type Facade = Record<string | symbol, unknown>;

/** Keys of the facade objects the tier can name, by object. */
type Lineage = WeakMap<WeakKey, string>;

/**
 * Whether a value is a PicoVoxel facade object: every facade is disposable.
 *
 * @param value - Any value.
 * @returns True for a facade object.
 */
const isFacade = (value: unknown): value is Facade =>
  typeof value === 'object' && value !== null && typeof (value as { dispose?: unknown }).dispose === 'function';

const isTypedArray = (value: unknown): value is ArrayBufferView =>
  ArrayBuffer.isView(value) && !(value instanceof DataView);

/** Arrays of numbers at least this long are hashed as bytes instead of spelled out. */
const longArray = 16;
/** Nesting beyond this depth has no identity: an argument that deep is not a plain option object. */
const maxDepth = 8;

/**
 * Canonical text of one argument, or `undefined` when it has no identity: a function, a symbol, an unkeyed facade
 * object or a class instance. Numbers are exact (`String` round-trips a double) and `-0` is kept apart from `0`.
 *
 * @param value - The argument.
 * @param lineage - Keys of the facade objects the tier can name.
 * @param depth - Nesting depth of `value`.
 * @returns The canonical text, or `undefined`.
 */
const canon = (value: unknown, lineage: Lineage, depth = 0): string | undefined => {
  switch (typeof value) {
    case 'number': {
      return Object.is(value, -0) ? '-0' : String(value);
    }
    case 'string': {
      return JSON.stringify(value);
    }
    case 'boolean': {
      return value ? 't' : 'f';
    }
    case 'undefined': {
      return 'u';
    }
    case 'object': {
      break;
    }
    default: {
      return undefined;
    }
  }
  if (value === null) {
    return 'n';
  }
  if (isTypedArray(value)) {
    return `${value.constructor.name}#${hashBytes(value)}`;
  }
  if (isFacade(value)) {
    const key = lineage.get(value);
    return key === undefined ? undefined : `K${key}`;
  }
  if (depth > maxDepth) {
    return undefined;
  }
  return Array.isArray(value) ? canonList(value, lineage, depth) : canonRecord(value, lineage, depth);
};

/**
 * Canonical text of an array argument: a long run of numbers by its bytes' hash, anything else item by item.
 *
 * @param items - The array.
 * @param lineage - Keys of the facade objects the tier can name.
 * @param depth - Nesting depth of `items`.
 * @returns The canonical text, or `undefined` when an item has no identity.
 */
const canonList = (items: readonly unknown[], lineage: Lineage, depth: number): string | undefined => {
  if (items.length > longArray && items.every((item) => typeof item === 'number')) {
    return `A#${hashBytes(Float64Array.from(items))}`;
  }
  const parts: string[] = [];
  for (const item of items) {
    const part = canon(item, lineage, depth + 1);
    if (part === undefined) {
      return undefined;
    }
    parts.push(part);
  }
  return `[${parts.join(',')}]`;
};

/**
 * Canonical text of a plain option object, its keys sorted; a class instance has no identity.
 *
 * @param value - The object.
 * @param lineage - Keys of the facade objects the tier can name.
 * @param depth - Nesting depth of `value`.
 * @returns The canonical text, or `undefined`.
 */
const canonRecord = (value: WeakKey, lineage: Lineage, depth: number): string | undefined => {
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const parts: string[] = [];
  for (const key of Object.keys(record).sort()) {
    const part = canon(record[key], lineage, depth + 1);
    if (part === undefined) {
      return undefined;
    }
    parts.push(`${JSON.stringify(key)}:${part}`);
  }
  return `{${parts.join(',')}}`;
};

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !isFacade(value) && Object.getPrototypeOf(value) === Object.prototype;

/**
 * Remove `{ consume }` from the arguments: a consuming call writes the pure call's bytes (`ConsumeOptions`).
 *
 * @param arguments_ - The call's arguments.
 * @returns The arguments without `consume`, and whether any asked to consume.
 */
const withoutConsume = (
  arguments_: readonly unknown[],
): { readonly arguments_: unknown[]; readonly consumed: boolean } => {
  let consumed = false;
  const stripped = arguments_.map((argument) => {
    if (isPlainRecord(argument) && 'consume' in argument) {
      consumed ||= argument['consume'] === true;
      const { consume: _consume, ...rest } = argument;
      return rest;
    }
    return argument;
  });
  return { arguments_: stripped, consumed };
};

// =============================================================================
// Resident sessions
// =============================================================================

type LiveEntry = {
  readonly key: string;
  readonly voxels: Facade;
  readonly bytes: number;
  /** Native milliseconds the entry stands for: its call's own time, or what a copy into this session replaced. */
  readonly ms: number;
  readonly dispose: () => void;
  lastBuild: number;
};

type ResidentSession = {
  readonly pico: Pico;
  /** The lane and the voxel size spelled as in the session key: a fast session donates to an exact one of its size. */
  readonly lane: string;
  readonly voxelSize: string;
  /** The session's own `dispose`, which the tier calls when it drops the session. */
  readonly release: () => void;
  /** Entries by key, least recently used first. */
  readonly entries: Map<string, LiveEntry>;
  /** An entry's wrapper to its key. */
  readonly owned: WeakMap<WeakKey, string>;
  bytes: number;
};

const noop = (): void => undefined;

/**
 * An exact-lane call a fast session's entry answered: its stand-in, which every caller holds, and what materializing
 * it needs.
 */
type Deferred = {
  readonly key: string;
  /** The fast session's entry and that session. */
  readonly donor: { readonly session: ResidentSession; readonly entry: LiveEntry };
  /** Stand-ins among the call's receiver and operands: what a recompute would materialize first. */
  readonly operands: readonly Deferred[];
  /** Run the call in the exact session (the pure path), materializing any stand-in it receives. */
  readonly recompute: () => unknown;
  /** The object the author holds in place of the grid. */
  readonly stand: Facade;
  /** The exact session's grid, once materialized. */
  real: Facade | undefined;
  /** A mutation or a raw handle read reached it: its grid is never an entry. */
  tainted: boolean;
  /** Its build ended before anything materialized it. */
  retired: boolean;
};

/** What one build did through the tier, reported on its `picovoxel.run-main` span. */
export type OperationTierReport = {
  /** Voxel-producing calls answered from a resident entry. */
  readonly hits: number;
  /** Keyed voxel-producing calls that ran. */
  readonly misses: number;
  /** Misses whose key an earlier build in this worker already produced: evicted, or lost with a recycle. */
  readonly missesSeenBefore: number;
  /** Voxel-producing calls without lineage (an opaque operand or argument), always run. */
  readonly opaque: number;
  /**
   * Exact-lane misses a fast session held with exact provenance and that ran nowhere in this build: copied, or never
   * needed because only other served calls read them. `served + declined` is the untainted share of the exact lane.
   */
  readonly served: number;
  /** Exact-lane misses a fast session held, recomputed because a copy would cost more than the time they stand for. */
  readonly declined: number;
  /** Served grids copied into the exact session as VDB bytes. */
  readonly copied: number;
  /** VDB bytes those copies carried. */
  readonly copiedBytes: number;
  /** Keys a fast session held with fast provenance, run instead: always 0, since provenance follows lineage. */
  readonly refusedTainted: number;
  /** Entries resident in the build's session after it ended. */
  readonly entries: number;
  /** Estimated bytes every resident session's entries hold (`memUsage`), the figure the cap bounds. */
  readonly residentBytes: number;
  /** Entries evicted during the build: an entry it tainted, and those its end evicted to stay under the cap. */
  readonly evictions: number;
};

type BuildState = {
  readonly session: ResidentSession;
  readonly environment: string;
  readonly fastLane: boolean;
  readonly id: number;
  /** Facade objects the build created that are not entries: disposed when it ends. */
  readonly created: Set<Facade>;
  /** Metadata and field facades, to the grid or field whose content they change. */
  readonly owners: WeakMap<WeakKey, Facade>;
  hits: number;
  misses: number;
  missesSeenBefore: number;
  opaque: number;
  served: number;
  declined: number;
  copied: number;
  copiedBytes: number;
  refusedTainted: number;
  /** Stand-ins this build served, by key: a repeat of the key in the build returns the same one. */
  readonly deferred: Map<string, Deferred>;
  /** True while the author's `main()` runs; the kernel's own calls after it are never keyed. */
  active: boolean;
  /** Tier-internal facade reads (`memUsage`) in progress. */
  internal: number;
  /**
   * Facade calls in progress. PicoVoxel's own methods call one another (`shell` offsets and subtracts) and read their
   * operands' `handle`; what runs inside a call is that call's implementation, never the author's.
   */
  depth: number;
};

/** One facade call, as the kernel's wrapper hands it to the tier. */
export type FacadeCall = {
  /** `Facade.method`. */
  readonly operation: string;
  /** The facade object the method was called on. */
  readonly receiver: Facade;
  /** The call's arguments. */
  readonly arguments: unknown[];
  /** Runs the real method with the given arguments and wraps its result. */
  readonly invoke: (arguments_: unknown[]) => unknown;
};

/**
 * A facade object's own method, before the kernel routed it: a stand-in delegates to its grid's own method, so the
 * call is counted and routed once, as the stand-in's.
 */
export type UnroutedMethod = (
  facade: Readonly<Record<string, unknown>>,
  name: string,
) => (...arguments_: unknown[]) => unknown;

/** The tier's handle for one build, from {@link OperationTier.begin}. */
export type OperationTierBuild = {
  /**
   * Run one facade call through the tier.
   *
   * @param request - The call.
   * @returns The call's result, or a resident entry on a hit.
   */
  readonly call: (request: FacadeCall) => unknown;
  /**
   * Route a facade getter that hands out something the tier cannot follow: `handle` (a raw pointer) drops its owner's
   * identity, and `metadata` binds the metadata facade to its owner so a write evicts the owner.
   *
   * @param owner - The facade object whose getter ran.
   * @param name - The getter's name.
   * @param value - What the getter returned.
   */
  readonly read: (owner: Facade, name: string, value: unknown) => void;
  /** Mark the end of `main()`: later calls are the kernel's and are never keyed. */
  readonly endMain: () => void;
  /** Whether a tier-internal facade read is in progress (the kernel neither counts nor keys it). */
  readonly internal: () => boolean;
  /**
   * End the build: dispose every facade object it created that is not an entry, then evict until every resident
   * session together is under the cap: other sessions' entries first, least recently built first, then this
   * session's entries an earlier build used.
   *
   * @returns The build's report.
   */
  readonly end: () => OperationTierReport;
};

/** The live operation tier of one kernel instance: resident sessions and their entries. */
export type OperationTier = {
  /**
   * The resident session for a key, if one is open.
   *
   * @param key - From {@link residentSessionKey}.
   * @returns The session, or `undefined`.
   */
  readonly session: (key: string) => Pico | undefined;
  /**
   * Keep a newly opened session resident under its key.
   *
   * @param key - From {@link residentSessionKey}.
   * @param pico - The kernel's session.
   */
  readonly adopt: (key: string, pico: Pico) => void;
  /**
   * Dispose and forget the resident sessions on an artifact's runtime, which is being recycled, or every resident
   * session when the kernel is disposed. A session's entries go with it.
   *
   * @param artifact - The recycled artifact; omitted, every artifact.
   * @returns `false` when a session's dispose threw.
   */
  readonly drop: (artifact?: string) => boolean;
  /**
   * Start a build on a resident session.
   *
   * @param input - The session's key, the session as the author sees it (wrapped), and the key environment.
   * @returns The build's handle.
   */
  readonly begin: (input: {
    readonly key: string;
    readonly pico: Pico;
    readonly lane: string;
    readonly version: string;
  }) => OperationTierBuild;
  /**
   * Resident sessions and their entry counts, by session key.
   *
   * @returns One row per resident session.
   */
  readonly sessions: () => ReadonlyArray<{ readonly key: string; readonly entries: number; readonly bytes: number }>;
  /**
   * A resident session's entries by operation key, least recently used first: what the determinism gate digests.
   *
   * @param key - From {@link residentSessionKey}.
   * @returns One row per entry; none for a session that is not resident.
   */
  readonly entries: (key: string) => ReadonlyArray<{ readonly key: string; readonly voxels: Voxels }>;
  /**
   * The tier's name for a facade object: its lineage key, which every build that produces the same content in the
   * same environment repeats. A value the tier cannot name (opaque, tainted or not a facade object) has none.
   *
   * @param value - A value `main()` delivered.
   * @returns The lineage key, or `undefined`.
   */
  readonly identity: (value: unknown) => string | undefined;
};

/**
 * The resident session key: one session per artifact, lane and voxel size.
 *
 * @param input - The session's artifact, lane and voxel size.
 * @returns `artifact|lane|voxelSize`, the voxel size spelled exactly.
 */
export const residentSessionKey = (input: {
  readonly artifact: string;
  readonly lane: string;
  readonly voxelSize: number;
}): string => `${input.artifact}|${input.lane}|${canon(input.voxelSize, new WeakMap())}`;

/**
 * Create the live operation tier.
 *
 * @param options - `capacity`: the resident bytes the tier keeps across builds. `unrouted`: a facade method as it was
 *   before the kernel routed it; without one, the method the object carries.
 * @returns An empty tier: no resident session until one is adopted.
 */
export const createOperationTier = (options: {
  readonly capacity: number;
  readonly unrouted?: UnroutedMethod;
}): OperationTier => {
  const unrouted: UnroutedMethod =
    options.unrouted ?? ((facade, name) => (facade as Facade)[name] as (...arguments_: unknown[]) => unknown);
  const sessions = new Map<string, ResidentSession>();
  /** Every stand-in this worker handed out, to its record. */
  const stands = new WeakMap<WeakKey, Deferred>();
  /** Keys any build in this worker produced: the needed set is the keys no earlier build produced. */
  const seen = new Set<string>();
  /**
   * Keys of the facade objects the tier can name. Worker-wide: an entry a hit returns keeps its key in every later
   * build. Each session is `S`; its environment is in every key.
   */
  const lineage = new WeakMap<WeakKey, string>();
  let builds = 0;
  /** Entries evicted in this worker, by a taint or by the cap. */
  let evictions = 0;
  const residentBytes = (): number => {
    let total = 0;
    for (const session of sessions.values()) {
      total += session.bytes;
    }
    return total;
  };

  const evict = (session: ResidentSession, entry: LiveEntry, disposeNow: boolean): void => {
    session.entries.delete(entry.key);
    session.owned.delete(entry.voxels);
    session.bytes -= entry.bytes;
    evictions++;
    entry.voxels['dispose'] = entry.dispose;
    entry.voxels[Symbol.dispose] = entry.dispose;
    if (disposeNow) {
      entry.dispose();
    }
  };

  /**
   * The fast session holding `key` for an exact build at its voxel size, if any.
   *
   * @param own - The exact build's session.
   * @param key - The operation key.
   * @returns The donor session and its entry.
   */
  const findDonor = (
    own: ResidentSession,
    key: string,
  ): { readonly session: ResidentSession; readonly entry: LiveEntry } | undefined => {
    for (const session of sessions.values()) {
      const entry =
        session.lane === 'fast' && session.voxelSize === own.voxelSize ? session.entries.get(key) : undefined;
      if (entry) {
        return { session, entry };
      }
    }
    return undefined;
  };

  const begin: OperationTier['begin'] = (input) => {
    const session = sessions.get(input.key);
    if (!session) {
      throw new Error(`PicoVoxel operation tier: no resident session ${input.key}.`);
    }
    builds++;
    const state: BuildState = {
      session,
      environment: `${input.version}|${session.voxelSize}`,
      fastLane: input.lane === 'fast',
      id: builds,
      created: new Set(),
      owners: new WeakMap(),
      hits: 0,
      misses: 0,
      missesSeenBefore: 0,
      opaque: 0,
      served: 0,
      declined: 0,
      copied: 0,
      copiedBytes: 0,
      refusedTainted: 0,
      deferred: new Map(),
      active: true,
      internal: 0,
      depth: 0,
    };
    const startedEvictions = evictions;
    lineage.set(input.pico, 'S');

    /**
     * Run tier-internal facade work: the kernel neither counts, keys nor routes it.
     *
     * @param work - Facade calls the tier makes for itself: a copy, a recompute, a getter read.
     * @returns What `work` returns.
     */
    const internally = <Result>(work: () => Result): Result => {
      state.internal++;
      try {
        return work();
      } finally {
        state.internal--;
      }
    };

    /**
     * Drop a facade object's identity; a resident entry is evicted and disposed when the build ends. A stand-in passes
     * the taint on to its grid, and a grid materialized for it later is never an entry.
     *
     * @param value - Any value a call received or a getter handed out.
     */
    const taint = (value: unknown): void => {
      if (!isFacade(value)) {
        return;
      }
      lineage.delete(value);
      const stand = stands.get(value);
      if (stand) {
        stand.tainted = true;
        taint(stand.real);
        return;
      }
      const key = session.owned.get(value);
      const entry = key === undefined ? undefined : session.entries.get(key);
      if (entry) {
        evict(session, entry, false);
        state.created.add(value);
      }
    };

    const track = (value: unknown): void => {
      if (isFacade(value) && !session.owned.has(value)) {
        state.created.add(value);
      }
    };

    const effectiveOptions = (operation: string, arguments_: readonly unknown[]): string => {
      if (!offsetFamily.has(operation)) {
        return '';
      }
      const offsetOptions = isPlainRecord(arguments_[0]) ? arguments_[0] : {};
      const fastRenorm =
        typeof offsetOptions['fastRenorm'] === 'boolean' ? offsetOptions['fastRenorm'] : state.fastLane;
      return `fr=${String(fastRenorm)};fs=${String(offsetOptions['fastSweeping'] === true)}`;
    };

    const callKey = (operation: string, receiver: Facade, arguments_: readonly unknown[]): string | undefined => {
      const receiverKey = canon(receiver, lineage);
      // The offset family's engine flags enter the key as the effective options they resolve to, never as written: an
      // explicit flag equal to the lane's default is the same operation.
      const [first, ...rest] = arguments_;
      const keyed =
        offsetFamily.has(operation) && isPlainRecord(first)
          ? [Object.fromEntries(Object.entries(first).filter(([name]) => !offsetEngineFlags.has(name))), ...rest]
          : arguments_;
      const argumentText = receiverKey === undefined ? undefined : canon(keyed, lineage);
      return argumentText === undefined
        ? undefined
        : hashText(
            `${state.environment}|${operation}|${receiverKey}|${argumentText}|${effectiveOptions(operation, arguments_)}`,
          );
    };

    const admit = (key: string, result: Facade, ms: number): void => {
      const bytes = internally(() => (result as unknown as Voxels).memUsage);
      const dispose = (result['dispose'] as () => void).bind(result);
      result['dispose'] = noop;
      result[Symbol.dispose] = noop;
      session.entries.set(key, { key, voxels: result, bytes, ms, dispose, lastBuild: state.id });
      session.owned.set(result, key);
      session.bytes += bytes;
      state.created.delete(result);
    };

    /**
     * The native milliseconds a stand-in replaces: its own call's and those of every deferred ancestor a recompute
     * would also have to run, each counted once.
     *
     * @param deferred - The stand-in's record.
     * @returns Milliseconds.
     */
    const standsFor = (deferred: Deferred): number => {
      const counted = new Set<Deferred>();
      const visit = (node: Deferred): number => {
        if (counted.has(node) || node.real !== undefined) {
          return 0;
        }
        counted.add(node);
        return node.operands.reduce((total, operand) => total + visit(operand), node.donor.entry.ms);
      };
      return visit(deferred);
    };

    /**
     * Copy a fast session's entry into this session as VDB bytes. The donor holds exact provenance, so `toBytes`
     * needs no `acceptLane`.
     *
     * @param deferred - The stand-in's record.
     * @returns The exact session's grid.
     */
    const copy = (deferred: Deferred): Facade => {
      const file = (deferred.donor.session.pico as unknown as { createVdb: () => Facade }).createVdb();
      let bytes: Uint8Array<ArrayBuffer>;
      try {
        (file['add'] as (voxels: Facade) => number)(deferred.donor.entry.voxels);
        bytes = (file['toBytes'] as () => Uint8Array<ArrayBuffer>)();
      } finally {
        (file['dispose'] as () => void)();
      }
      state.copied++;
      state.copiedBytes += bytes.byteLength;
      return (input.pico as unknown as { voxelsFromVdb: (data: Uint8Array<ArrayBuffer>) => Facade }).voxelsFromVdb(
        bytes,
      );
    };

    /**
     * The exact session's grid for a stand-in: copied when the time it stands for exceeds the copy estimate,
     * recomputed (declined) otherwise. An untainted grid becomes an entry under the stand-in's key.
     *
     * @param deferred - The stand-in's record.
     * @returns The grid.
     */
    const materialize = (deferred: Deferred): Facade => {
      if (deferred.real !== undefined) {
        return deferred.real;
      }
      if (deferred.retired) {
        throw new Error(
          'PicoVoxel: a grid the operation tier served was used after its build ended. Keep no grid across builds.',
        );
      }
      const cost = standsFor(deferred);
      const started = performance.now();
      const real = internally((): Facade => {
        if (cost > deferred.donor.entry.bytes / copyThroughput) {
          return copy(deferred);
        }
        state.served--;
        state.declined++;
        return deferred.recompute() as Facade;
      });
      deferred.real = real;
      if (deferred.tainted) {
        track(real);
      } else {
        lineage.set(real, deferred.key);
        admit(deferred.key, real, Math.max(cost, performance.now() - started));
      }
      return real;
    };

    /**
     * Replace every stand-in among a call's arguments, in arrays and plain records too, by its grid. Values holding
     * none are returned as they are.
     *
     * @param value - An argument.
     * @param depth - Nesting depth of `value`.
     * @returns The argument a real call receives.
     */
    const substitute = (value: unknown, depth = 0): unknown => {
      const stand = isFacade(value) ? stands.get(value) : undefined;
      if (stand) {
        return materialize(stand);
      }
      if (depth > maxDepth || typeof value !== 'object' || value === null || isFacade(value)) {
        return value;
      }
      if (Array.isArray(value)) {
        const items = value.map((item: unknown) => substitute(item, depth + 1));
        return items.some((item, index) => item !== value[index]) ? items : value;
      }
      if (!isPlainRecord(value)) {
        return value;
      }
      const entries = Object.entries(value).map(([name, item]) => [name, substitute(item, depth + 1)] as const);
      return entries.some(([name, item]) => item !== value[name]) ? Object.fromEntries(entries) : value;
    };

    /**
     * A stand-in shaped like the donor's grid: each method delegates to the materialized grid's own method, each
     * getter reads the materialized grid, `lane` answers `exact` without materializing, and `dispose` is a no-op.
     *
     * @param deferred - The record, which the stand-in completes.
     * @param template - The donor's grid, whose members the stand-in mirrors.
     * @returns An object with the grid's members that the author holds in its place.
     */
    const standIn = (deferred: Omit<Deferred, 'stand'>, template: Facade): Facade => {
      const stand: Facade = {};
      for (const [name, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(template))) {
        if (name === 'lane') {
          Object.defineProperty(stand, name, { configurable: true, enumerable: true, get: () => 'exact' });
        } else if (descriptor.get) {
          Object.defineProperty(stand, name, {
            configurable: true,
            enumerable: true,
            get: () => {
              const real = materialize(deferred as Deferred);
              return internally(() => real[name]);
            },
          });
        } else if (name !== 'dispose' && typeof descriptor.value === 'function') {
          stand[name] = (...arguments_: unknown[]): unknown => {
            const real = materialize(deferred as Deferred);
            return unrouted(real, name).apply(real, arguments_);
          };
        }
      }
      stand['dispose'] = noop;
      stand[Symbol.dispose] = noop;
      return stand;
    };

    /**
     * Serve an exact-lane miss from a fast session's entry with exact provenance: a stand-in now, the grid when
     * something needs it.
     *
     * @param call - The call, its key, the pure arguments, the call's runner and whether the author consumed the
     *   receiver.
     * @returns The stand-in, or `undefined` when no fast session holds the key with exact provenance.
     */
    const serve = (call: {
      readonly key: string;
      readonly receiver: Facade;
      readonly pure: unknown[];
      readonly consumed: boolean;
      readonly invoke: (arguments_: unknown[]) => unknown;
    }): Facade | undefined => {
      const repeated = state.deferred.get(call.key);
      if (repeated && !repeated.tainted) {
        state.hits++;
        return repeated.stand;
      }
      const donor = findDonor(session, call.key);
      if (!donor) {
        return undefined;
      }
      if (internally(() => (donor.entry.voxels as unknown as Voxels).lane) !== 'exact') {
        state.refusedTainted++;
        return undefined;
      }
      donor.entry.lastBuild = state.id;
      const operands = [call.receiver, ...call.pure]
        .map((value) => (isFacade(value) ? stands.get(value) : undefined))
        .filter((value) => value !== undefined);
      const record: Omit<Deferred, 'stand'> = {
        key: call.key,
        donor,
        operands,
        recompute: () => call.invoke(call.pure),
        real: undefined,
        tainted: false,
        retired: false,
      };
      const deferred: Deferred = Object.assign(record, { stand: standIn(record, donor.entry.voxels) });
      stands.set(deferred.stand, deferred);
      lineage.set(deferred.stand, call.key);
      state.deferred.set(call.key, deferred);
      state.served++;
      seen.add(call.key);
      if (call.consumed && !session.owned.has(call.receiver) && !stands.has(call.receiver)) {
        // A recompute may still read the consumed receiver: release it with the build instead.
        state.created.add(call.receiver);
      }
      return deferred.stand;
    };

    const entryCall = ({ operation, receiver, arguments: arguments_, invoke }: FacadeCall): unknown => {
      const { arguments_: pure, consumed } = withoutConsume(arguments_);
      const key = callKey(operation, receiver, pure);
      if (key === undefined) {
        state.opaque++;
        const result = invoke(arguments_);
        track(result);
        return result;
      }
      const entry = session.entries.get(key);
      if (entry) {
        entry.lastBuild = state.id;
        session.entries.delete(key);
        session.entries.set(key, entry);
        state.hits++;
        if (consumed && !session.owned.has(receiver) && !stands.has(receiver)) {
          // The author consumed a receiver that is not an entry: release it as authored.
          (receiver['dispose'] as () => void)();
        }
        return entry.voxels;
      }
      const served = state.fastLane ? undefined : serve({ key, receiver, pure, consumed, invoke });
      if (served) {
        return served;
      }
      // A shared receiver is never consumed: the pure path writes equal bytes.
      const shared = session.owned.has(receiver) || stands.has(receiver);
      const started = performance.now();
      const result = invoke(shared ? pure : arguments_);
      const ms = performance.now() - started;
      state.misses++;
      if (seen.has(key)) {
        state.missesSeenBefore++;
      } else {
        seen.add(key);
      }
      if (isFacade(result) && !session.owned.has(result)) {
        lineage.set(result, key);
        admit(key, result, ms);
      }
      return result;
    };

    const call: OperationTierBuild['call'] = ({ operation, receiver, arguments: arguments_, invoke: outer }) => {
      if (state.depth > 0) {
        return outer(arguments_);
      }
      // Every call that runs receives grids, never stand-ins; a call the tier answers materializes nothing.
      const invoke = (values: unknown[]): unknown => {
        const real = values.map((value) => substitute(value));
        state.depth++;
        try {
          return outer(real);
        } finally {
          state.depth--;
        }
      };
      if (!state.active) {
        const result = invoke(arguments_);
        track(result);
        return result;
      }
      const effect = operationEffects[operation];
      switch (effect) {
        case 'entry': {
          return entryCall({ operation, receiver, arguments: arguments_, invoke });
        }
        case 'keyed': {
          const key = operation === 'Voxels.clone' ? lineage.get(receiver) : callKey(operation, receiver, arguments_);
          const result = invoke(arguments_);
          track(result);
          if (key !== undefined && isFacade(result)) {
            lineage.set(result, key);
          }
          return result;
        }
        case 'builder': {
          const receiverKey = lineage.get(receiver);
          const result = invoke(arguments_);
          const argumentText = receiverKey === undefined ? undefined : canon(arguments_, lineage);
          if (argumentText === undefined) {
            lineage.delete(receiver);
          } else {
            lineage.set(receiver, hashText(`${receiverKey}|${operation}|${argumentText}`));
          }
          return result;
        }
        case 'query':
        case 'producer':
        case 'passthrough': {
          const result = invoke(arguments_);
          track(result);
          return result;
        }
        case 'mutator': {
          taint(receiver);
          const result = invoke(arguments_);
          track(result);
          return result;
        }
        case 'owner-mutator': {
          taint(state.owners.get(receiver));
          taint(receiver);
          const result = invoke(arguments_);
          track(result);
          return result;
        }
        default: {
          // Opaque: the receiver and every facade argument lose their identity; the result has none.
          taint(receiver);
          for (const argument of arguments_) {
            taint(argument);
          }
          const result = invoke(arguments_);
          track(result);
          return result;
        }
      }
    };

    const read: OperationTierBuild['read'] = (owner, name, value) => {
      if (!state.active || state.depth > 0 || state.internal > 0) {
        return;
      }
      if (name === 'handle') {
        taint(owner);
      } else if (name === 'metadata' && isFacade(value)) {
        state.owners.set(value, owner);
      }
    };

    const end = (): OperationTierReport => {
      state.active = false;
      for (const deferred of state.deferred.values()) {
        // A stand-in nothing materialized has no grid in this session to outlive the build.
        if (deferred.real === undefined) {
          deferred.retired = true;
          lineage.delete(deferred.stand);
        }
      }
      for (const value of state.created) {
        (value['dispose'] as () => void)();
      }
      state.created.clear();
      // The cap covers every resident session: other sessions' entries go first, least recently built first, then
      // this session's entries an earlier build used. Entries this build used stay, even over the cap.
      let total = residentBytes();
      const others = [...sessions.values()]
        .filter((other) => other !== session)
        .flatMap((other) => [...other.entries.values()].map((entry) => ({ owner: other, entry })))
        .sort((left, right) => left.entry.lastBuild - right.entry.lastBuild);
      const own = [...session.entries.values()]
        .filter((entry) => entry.lastBuild !== state.id)
        .map((entry) => ({ owner: session, entry }));
      for (const { owner, entry } of [...others, ...own]) {
        if (total <= options.capacity) {
          break;
        }
        total -= entry.bytes;
        evict(owner, entry, true);
      }
      return {
        hits: state.hits,
        misses: state.misses,
        missesSeenBefore: state.missesSeenBefore,
        opaque: state.opaque,
        served: state.served,
        declined: state.declined,
        copied: state.copied,
        copiedBytes: state.copiedBytes,
        refusedTainted: state.refusedTainted,
        entries: session.entries.size,
        residentBytes: total,
        evictions: evictions - startedEvictions,
      };
    };

    const endMain = (): void => {
      state.active = false;
    };
    return { call, read, endMain, internal: () => state.internal > 0, end };
  };

  return {
    session: (key) => sessions.get(key)?.pico,
    adopt: (key, pico) => {
      // A resident session outlives every build, so an author's `dispose` on it is a no-op; the runtime's own
      // teardown on a recycle or on kernel disposal frees it.
      const facade = pico as unknown as Facade;
      const release = (facade['dispose'] as () => void).bind(pico);
      facade['dispose'] = noop;
      facade[Symbol.dispose] = noop;
      const [, lane = '', voxelSize = ''] = key.split('|');
      sessions.set(key, { pico, lane, voxelSize, release, entries: new Map(), owned: new WeakMap(), bytes: 0 });
    },
    drop: (artifact) => {
      let clean = true;
      for (const [key, session] of sessions) {
        if (artifact === undefined || key.startsWith(`${artifact}|`)) {
          sessions.delete(key);
          try {
            session.release();
          } catch {
            clean = false;
          }
        }
      }
      return clean;
    },
    begin,
    sessions: () =>
      [...sessions].map(([key, session]) => ({ key, entries: session.entries.size, bytes: session.bytes })),
    entries: (key) =>
      [...(sessions.get(key)?.entries.values() ?? [])].map((entry) => ({
        key: entry.key,
        voxels: entry.voxels as unknown as Voxels,
      })),
    // A primitive is never a WeakMap key, so it has no name either.
    identity: (value) => lineage.get(value as WeakKey),
  };
};
