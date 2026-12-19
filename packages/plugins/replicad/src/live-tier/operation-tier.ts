/**
 * Live operation tier: the resident cache behind Replicad's operation cache seam (audit R6, R7).
 *
 * Replicad routes every public operation that user code calls through the installed `OperationCache`
 * (`setOperationCache`). This tier keys each call by its lineage — the operation, its receiver's identity
 * and its canonical arguments — qualified by occurrence: the n-th call with one lineage in a build is its
 * own entry, so a build with the tier hands user code exactly the geometry a build without it computes
 * (byte parity, audit Q2). A hit hands user code a fresh alias (`clone()`) of the entry's retained alias;
 * OCCT reference-counts the shared `TShape`, so no ownership bookkeeping exists here.
 *
 * Retention: every entry records the generation (successful build) that last used it. An entry unused for
 * `decayGenerations` builds is evicted. The entry count and the entries' estimated resident bytes are capped:
 * under pressure the least recently used entries without live dependents go first (`entry-cost.ts`). Evicting
 * deletes the alias the entry owns, exactly once. A worker recycle remains the backstop for memory (audit Q5).
 *
 * @internal
 */
import type * as ReplicadModule from 'replicad';
import type { OperationCache, OperationRequest, OperationStep } from 'replicad';
import { isWebAssemblyException } from '@taucad/runtime/kernel';
import { sha256BytesSync, sha256StringSync } from '@taucad/utils/hash';
import { createEntryCost } from '#live-tier/entry-cost.js';
import { isUseAfterRelease } from '#build-epochs.js';

type ReplicadLibrary = typeof ReplicadModule;

/** What the tier keeps for one lineage: a retained alias or a reusable failure. */
type Retained =
  | { readonly kind: 'value'; readonly value: unknown }
  | { readonly kind: 'failure'; readonly error: unknown };
/**
 * A kept lineage: what it retains, its estimated resident bytes, the build that last used it, and the entries whose
 * results it was made from.
 */
type Entry = {
  readonly retained: Retained;
  readonly bytes: number;
  generation: number;
  readonly parents: ReadonlySet<string>;
};
type Frame = {
  partial: string;
  pending: boolean;
  stepKey?: string;
  parents: Set<string>;
  /** Values the tier made for the library while the operation ran (a replayed clause's plane), deleted after it. */
  created: Array<{ delete(): void }>;
};
type ElementGroup = {
  readonly ownerId: string;
  readonly kind: string;
  readonly ordinals: () => readonly number[] | undefined;
  /** Ordinals once read; `false` when an element is not part of its owner. */
  resolved?: readonly number[] | false;
};

/**
 * The seam's clause log of a finder instance: each clause's name, the arguments it ran with and, from the rev5 B1
 * fix on, the finder's filter count after it ran.
 */
type FinderClauseLog = ReadonlyArray<readonly [name: string, args: readonly unknown[], filters?: number]>;
type FinderClauseSeam = {
  readonly finderClauseLog: (finder: unknown) => FinderClauseLog | undefined;
};

/** A finder callback as the library calls it: the finder, then the shape it searches. */
type FinderCallback = (finder: unknown, shape: unknown) => unknown;

/** Sentinel for a finder instance its clause log cannot describe. */
const opaqueFinder = Symbol('opaque finder');

/** Sentinel for a callback argument the library keys after it ran (a step). */
const callbackArgument = Symbol('callback');
type Canonical = string | typeof callbackArgument | undefined;

/** A finder callback recorded as clauses: its key, and a callback that calls those clauses on the finder it is given. */
type RecordedFinder = { readonly key: string; readonly replay: FinderCallback };

/** Sentinel for a value that is not plain data: an accessor, a symbol key or an unexpected prototype. */
const notPlain = Symbol('not plain');
const missing = Symbol('missing');

/** An own data property's value, without running a getter. */
const dataOf = (object: unknown, key: PropertyKey): unknown => {
  const descriptor = Object.getOwnPropertyDescriptor(object as Readonly<Record<PropertyKey, unknown>>, key);
  return descriptor !== undefined && 'value' in descriptor ? (descriptor.value as unknown) : missing;
};

/** Whether an array is plain data: `Array.prototype`, dense, data elements and no other own keys. */
const isPlainArray = (value: readonly unknown[]): boolean => {
  if (Object.getPrototypeOf(value) !== Array.prototype || Reflect.ownKeys(value).length !== value.length + 1) {
    return false;
  }
  for (let index = 0; index < value.length; index += 1) {
    if (dataOf(value, index) === missing) {
      return false;
    }
  }
  return true;
};

/** Whether a plain object holds only string-keyed data properties. */
const isPlainRecord = (value: unknown): boolean =>
  Reflect.ownKeys(value as Readonly<Record<PropertyKey, unknown>>).every(
    (key) => typeof key === 'string' && dataOf(value, key) !== missing,
  );

/** A recorded clause's `Plane` argument, by value: the library is given a new plane with the same vectors. */
type PlaneValue = {
  readonly origin: readonly number[];
  readonly xDirection: readonly number[];
  readonly zDirection: readonly number[];
};
/** The `PlaneValue`s the tier made, so that no argument passes for one. */
const planeValues = new WeakSet<PlaneValue>();
const isPlaneValue = (value: unknown): value is PlaneValue => planeValues.has(value as PlaneValue);

/** The entry key an identity starts with: a lineage token and its occurrence (`t1f@2` in `t1f@2[0].wire`). */
const entryOfId = /^t[\da-z]+(?:@\d+)?/u;

/** Text operations read the font registered under a family name, which `loadFont(..., true)` can replace. */
const fontOperations = new Set(['drawText', 'sketchText', 'textBlueprints']);

/** Strings above this length are keyed by digest, so a large import never becomes a key. */
const longStringLength = 256;

/** Retention bounds of one tier. @internal */
export type OperationTierOptions = {
  readonly library: ReplicadLibrary;
  /** Successful builds an entry survives unused (generation decay). */
  readonly decayGenerations?: number;
  /** Entries kept at most; beyond it the least recently used goes first. */
  readonly entryCap?: number;
  /**
   * Estimated resident bytes kept at most, shared by every document's tier of a kernel; beyond it the least recently
   * used entries without live dependents go first. Unbounded when omitted.
   */
  readonly byteBudget?: ByteBudget;
  /** Estimated resident bytes of a retained value; defaults to the topology estimate of `entry-cost.ts`. */
  readonly estimateBytes?: (value: unknown) => number;
  /** Interned lineages kept at most; beyond it the table restarts and old entries decay. */
  readonly lineageCap?: number;
};

/** A byte budget the tiers of one kernel share: its limit and the estimated bytes their entries hold. @internal */
export type ByteBudget = { readonly limit: number; used: number };

/** Counters of the current build and the tier's size. @internal */
export type OperationTierStats = {
  calls: number;
  keyed: number;
  hits: number;
  misses: number;
  stored: number;
  failureHits: number;
  failuresStored: number;
  opaque: number;
  pending: number;
  evicted: number;
  entries: number;
  /** Estimated resident bytes of every entry. */
  bytes: number;
  /** Most frequent reasons a call could not be keyed. */
  opaqueReasons: Record<string, number>;
};

/** Why a trace replay stopped without an answer for every operation (charter D33, G2 ruling 10). @internal */
export type ReplayRefusalReason = 'trace-diverged' | 'parity-unavailable';

/**
 * Thrown inside user code when a replay asks for what the tier cannot answer without running a cacheable operation.
 * The tier keeps the first refusal, so a model that catches it still ends refused.
 * @internal
 */
export class ReplayRefusal extends Error {
  public readonly reason: ReplayRefusalReason;
  public constructor(reason: ReplayRefusalReason, detail: string) {
    super(`Trace replay refused (${reason}): ${detail}`);
    this.name = 'ReplayRefusal';
    this.reason = reason;
  }
}

/** What a replay found. @internal */
export type ReplayOutcome = {
  /** The first refusal, if any. */
  readonly refusal?: {
    readonly reason: ReplayRefusalReason;
    readonly detail: string;
  };
  /** Keyed operations and steps the replay asked for. */
  readonly keyed: number;
  /** Answered from a kept entry (value or failure). */
  readonly hits: number;
  /** Run because the tier never keeps their result (builders, aliases, mutations, results that are not shapes). */
  readonly computed: number;
};

/** One document's live operation tier. @internal */
export type OperationTier = {
  /** The cache to install with `setOperationCache` while this document's user code runs. */
  readonly cache: OperationCache;
  /** Starts a build: occurrences restart and the counters reset. */
  beginBuild(): void;
  /** Ends a build. A delivered build advances the generation and decays unused entries; a failed one evicts nothing but the cap. */
  endBuild(outcome: 'delivered' | 'failed'): void;
  /** Counters of the build in progress or last ended. */
  stats(): OperationTierStats;
  /** Identity the tier gave a value, if any. */
  idOf(value: unknown): string | undefined;
  /** Evicts this tier's least recently used entries while the shared byte budget is exceeded. */
  relieve(): void;
  /** Deletes everything the tier owns. */
  dispose(): void;
  /**
   * Whether the last build was delivered with this tier and its operation stream is kept for a replay. A replay
   * needs the stream of the build it replays, so a later build or a failed one ends it.
   */
  canReplay(): boolean;
  /**
   * Starts a replay of the last delivered build (charter D33): occurrences restart, and until `endReplay` an
   * operation the tier would have to compute and could keep is refused with `ReplayRefusal` instead of run. Nothing
   * is admitted, evicted or aged.
   */
  beginReplay(): void;
  /** Ends a replay; the operation stream must equal the build's, in order. */
  endReplay(): ReplayOutcome;
  /**
   * The seam resolver of a traced replay: a recorded finder clause's values are keyed as the clause would resolve
   * them. Undefined outside a replay.
   */
  setTraceResolver(resolve: ((value: unknown, site: { op: string; index: number }) => unknown) | undefined): void;
};

const freshStats = (): OperationTierStats => ({
  calls: 0,
  keyed: 0,
  hits: 0,
  misses: 0,
  stored: 0,
  failureHits: 0,
  failuresStored: 0,
  opaque: 0,
  pending: 0,
  evicted: 0,
  entries: 0,
  bytes: 0,
  opaqueReasons: {},
});

type Deletable = { delete(): void };
type CloneableShape = Deletable & { clone(): unknown };
type ExceptionRefcount = {
  incrementExceptionRefcount?: (error: unknown) => void;
  decrementExceptionRefcount?: (error: unknown) => void;
};

/**
 * Whether a failure of an operation whose errors are deterministic may be reused: an OpenCASCADE exception
 * (raw or decoded) or Replicad's own plain `Error`. Resource exhaustion, cancellation, traps, a use of a
 * deleted value (it depends on what was released, not on the inputs) and anything else are never reused.
 * @param error - The thrown value.
 * @returns True when the failure is a function of the operation's inputs.
 */
const reusableFailure = (error: unknown): boolean => {
  if (isWebAssemblyException(error)) {
    return true;
  }
  if (!(error instanceof Error) || isUseAfterRelease(error)) {
    return false;
  }
  if (error.name === 'OcKernelError') {
    const { typeName } = error as Error & { typeName?: unknown };
    return !/outofmemory|memory/iu.test(`${String(typeName)} ${error.message}`);
  }
  return Object.getPrototypeOf(error) === Error.prototype;
};

/**
 * A reused failure with a stack captured where it is thrown again, so source locations follow the code.
 * @param error - The kept failure.
 * @returns The value to throw.
 */
const replayFailure = (error: unknown): unknown => {
  if (!(error instanceof Error)) {
    return error;
  }
  const prototype: unknown = Object.getPrototypeOf(error);
  const fresh = Object.create(prototype as Error) as Error;
  Object.defineProperties(fresh, Object.getOwnPropertyDescriptors(error));
  (
    Error as {
      captureStackTrace?: (target: Error, constructor?: unknown) => void;
    }
  ).captureStackTrace?.(fresh, replayFailure);
  return fresh;
};

/**
 * Create one document's live operation tier.
 * @param options - The Replicad library and the retention bounds.
 * @returns The tier.
 * @internal
 */
export const createOperationTier = (options: OperationTierOptions): OperationTier => {
  const { library } = options;
  const decayGenerations = options.decayGenerations ?? 3;
  const entryCap = options.entryCap ?? 16_384;
  const byteBudget = options.byteBudget ?? {
    limit: Number.POSITIVE_INFINITY,
    used: 0,
  };
  const estimateBytes = options.estimateBytes ?? createEntryCost(library);
  const lineageCap = options.lineageCap ?? 65_536;
  const { finderClauses } = library;
  const valueClauses = new Set<string>(finderClauses.value);
  const combinatorClauses = new Set<string>(finderClauses.combinator);
  /** The kind of a finder a clause log can describe, by its exact prototype. */
  const finderKinds = new Map<unknown, string>([
    [library.EdgeFinder.prototype, 'E'],
    [library.FaceFinder.prototype, 'F'],
    [library.CornerFinder.prototype, 'C'],
  ]);
  /** The own keys such a finder may have. */
  const finderKeys = new Set<PropertyKey>(['filters', '_resources']);
  /** The seam's clause log of a finder instance (Replicad 1.2.1-taulabs.3); absent from earlier releases. */
  const { finderClauseLog } = library as Partial<FinderClauseSeam>;

  const ids = new WeakMap<WeakKey, string>();
  const elementOf = new WeakMap<WeakKey, { readonly group: ElementGroup; readonly index: number }>();
  const entries = new Map<string, Entry>();
  let bytes = 0;
  /** Live entries made from each entry. An entry with live dependents is never evicted alone (see `evict`). */
  const dependents = new Map<string, Set<string>>();
  /** Entries the arguments of the call being keyed refer to. */
  let referenced = new Set<string>();
  const fontIds = new WeakMap<WeakKey, string>();
  let fontSequence = 0;
  /**
   * Entries a value with no entry of its own was made from, by its key: the result of a builder or a routed
   * constructor (`new Sketch(wire)`) keeps the entries its arguments came from as the parents of what it makes.
   * It grows by one set for each `mutates` call within a build and is cleared by `beginBuild` and `beginReplay`, so
   * it is bounded by one build.
   */
  const derived = new Map<string, ReadonlySet<string>>();
  /** Adds the entry an identity starts with, and the entries it was made from, to `into`. */
  const addParents = (into: Set<string>, id: string): void => {
    const entry = entryOfId.exec(id)?.[0];
    if (entry === undefined) {
      return;
    }
    into.add(entry);
    for (const parent of derived.get(entry) ?? []) {
      into.add(parent);
    }
  };
  const lineages = new Map<string, string>();
  const occurrences = new Map<string, number>();
  const frames: Frame[] = [];
  let lineageSequence = 0;
  let generation = 0;
  let active = false;
  let stats = freshStats();
  let reason = '';
  /** A replay's seam resolver, for finder clause values the recorder sees before the library does. */
  let traceResolver: ((value: unknown, site: { op: string; index: number }) => unknown) | undefined;
  /** The build being recorded: its key stream, and the keys it computed whose results the tier does not keep. */
  type BuildRecord = {
    readonly keys: string[];
    readonly known: Set<string>;
    readonly unkept: Set<string>;
  };
  let recording: BuildRecord | undefined;
  let lastBuild: BuildRecord | undefined;
  type Replay = {
    readonly keys: string[];
    refusal?: { readonly reason: ReplayRefusalReason; readonly detail: string };
    keyed: number;
    hits: number;
    computed: number;
  };
  let replay: Replay | undefined;
  const refuse = (refusalReason: ReplayRefusalReason, detail: string): never => {
    if (replay) {
      replay.refusal ??= { reason: refusalReason, detail };
    }
    throw new ReplayRefusal(refusalReason, detail);
  };

  const internal = <T>(run: () => T): T => library.bypassOperationCache(run);
  /** The finder callback the last `canonical(value, true)` recorded, for `operationIn` to replay. */
  let recordedFinder: RecordedFinder | undefined;
  const takeRecordedFinder = (): RecordedFinder | undefined => {
    const taken = recordedFinder;
    recordedFinder = undefined;
    return taken;
  };
  /** Where a replay puts the values it makes for the library: the current operation's frame. */
  let createdValues: Array<{ delete(): void }> = [];

  // ---------------------------------------------------------------- identity

  const idOf = (value: WeakKey): string | undefined => {
    const known = ids.get(value);
    if (known !== undefined) {
      return known;
    }
    const element = elementOf.get(value);
    if (!element) {
      return undefined;
    }
    const { group } = element;
    if (group.resolved === undefined) {
      try {
        group.resolved = internal(() => group.ordinals()) ?? false;
      } catch {
        // The owner was consumed (deleted) before the element was first keyed: the element has no identity.
        group.resolved = false;
      }
    }
    if (group.resolved === false) {
      return undefined;
    }
    const id = `${group.ownerId}/${group.kind}#${String(group.resolved[element.index])}`;
    ids.set(value, id);
    return id;
  };

  const assign = (value: unknown, id: string): void => {
    if (value === null || typeof value !== 'object') {
      return;
    }
    if (Array.isArray(value)) {
      for (const [index, entry] of value.entries()) {
        assign(entry, `${id}[${index}]`);
      }
      return;
    }
    ids.set(value, id);
    elementOf.delete(value);
    if (value instanceof library.Sketch) {
      ids.set(value.wire, `${id}.wire`);
    } else if (value instanceof library.CompoundSketch || value instanceof library.Sketches) {
      for (const [index, entry] of (value.sketches as readonly unknown[]).entries()) {
        assign(entry, `${id}.s${index}`);
      }
    }
  };

  const forget = (value: unknown): void => {
    if (value !== null && typeof value === 'object') {
      ids.delete(value);
      elementOf.delete(value);
    }
  };

  // ---------------------------------------------------------------- retained values

  const cacheable = (value: unknown): boolean =>
    Array.isArray(value)
      ? value.length > 0 && value.every((entry) => cacheable(entry))
      : value instanceof library.Shape ||
        value instanceof library.Drawing ||
        value instanceof library.Sketch ||
        value instanceof library.CompoundSketch ||
        value instanceof library.Sketches;

  const cloneValue = (value: unknown): unknown => {
    if (Array.isArray(value)) {
      return value.map((entry) => cloneValue(entry));
    }
    if (value instanceof library.CompoundSketch) {
      return new library.CompoundSketch(value.sketches.map((entry) => entry.clone()));
    }
    if (value instanceof library.Sketches) {
      return new library.Sketches(
        value.sketches.map((entry) => cloneValue(entry) as InstanceType<typeof library.Sketch>),
      );
    }
    return (value as CloneableShape).clone();
  };

  const deleteValue = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const entry of value) {
        deleteValue(entry);
      }
      return;
    }
    if (value instanceof library.Sketches) {
      for (const entry of value.sketches) {
        entry.delete();
      }
      return;
    }
    if (value instanceof library.Drawing) {
      // A drawing has no `delete`; its blueprint owns the native curves (a blueprint list frees them on collection).
      (value as unknown as { innerShape?: Partial<Deletable> }).innerShape?.delete?.();
      return;
    }
    (value as Deletable).delete();
  };

  const exceptionRefcount = (): ExceptionRefcount => library.getOC() as unknown as ExceptionRefcount;

  const release = (entry: Entry): void => {
    stats.evicted += 1;
    internal(() => {
      if (entry.retained.kind === 'value') {
        deleteValue(entry.retained.value);
      } else if (isWebAssemblyException(entry.retained.error)) {
        exceptionRefcount().decrementExceptionRefcount?.(entry.retained.error);
      }
    });
  };

  /**
   * Removes an entry from the table before deleting what it owns, so nothing is deleted twice. Results share
   * native sub-shapes with the results they were made from, so an entry with live dependents stays: evicting it
   * alone would let a recomputed parent meet kept dependents that share nothing with it, which reuse off never does.
   */
  const evictable = (key: string): boolean => (dependents.get(key)?.size ?? 0) === 0;
  const evict = (key: string, entry: Entry): void => {
    entries.delete(key);
    bytes -= entry.bytes;
    byteBudget.used -= entry.bytes;
    dependents.delete(key);
    for (const parent of entry.parents) {
      dependents.get(parent)?.delete(key);
    }
    release(entry);
  };

  /** Evicts least recently used entries without live dependents until the table is within its cap and budget. */
  const evictToCap = (): void => {
    const over = (): boolean => entries.size > entryCap || byteBudget.used > byteBudget.limit;
    for (let progress = true; progress && over(); ) {
      progress = false;
      for (const [key, entry] of entries) {
        if (!over()) {
          return;
        }
        if (evictable(key)) {
          evict(key, entry);
          progress = true;
          // Evicting a dependent can free an older parent: rescan from the least recently used.
          if (entry.parents.size > 0) {
            break;
          }
        }
      }
    }
  };

  const admit = (key: string, retained: Retained, parents: ReadonlySet<string>): void => {
    const kept = new Set([...parents].filter((parent) => entries.has(parent) && parent !== key));
    const cost = retained.kind === 'value' ? internal(() => estimateBytes(retained.value)) : 0;
    entries.set(key, { retained, bytes: cost, generation, parents: kept });
    bytes += cost;
    byteBudget.used += cost;
    for (const parent of kept) {
      let children = dependents.get(parent);
      if (!children) {
        children = new Set();
        dependents.set(parent, children);
      }
      children.add(key);
    }
    evictToCap();
  };

  // ---------------------------------------------------------------- canonical arguments

  const digestBytes = (value: ArrayBufferView): string => {
    const bytes = new Uint8Array(value.byteLength);
    bytes.set(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
    return `bytes:${value.constructor.name}:${sha256BytesSync(bytes)}`;
  };

  /**
   * A value a recorded clause runs with, read once: a number, string, boolean, `undefined` or `null` as it is; an
   * array or a plain object copied (plain data only); a `Vector` as its coordinates and a `Plane` as a
   * `PlaneValue`; anything else (a shape) by reference, for `canonical` to key or refuse. `notPlain` for an array or
   * object with an accessor or an unexpected prototype, and for a subclass of `Vector` or `Plane`.
   */
  const materialize = (value: unknown): unknown => {
    if (value === null || typeof value !== 'object') {
      return value;
    }
    if (Array.isArray(value)) {
      if (!isPlainArray(value)) {
        return notPlain;
      }
      const items = value.map((_, index) => materialize(dataOf(value, index)));
      return items.includes(notPlain) ? notPlain : items;
    }
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype === Object.prototype || prototype === null) {
      if (!isPlainRecord(value)) {
        return notPlain;
      }
      const entries = Object.keys(value).map((key) => [key, materialize(dataOf(value, key))] as const);
      return entries.some(([, entry]) => entry === notPlain) ? notPlain : Object.fromEntries(entries);
    }
    if (prototype === library.Vector.prototype) {
      return internal(() => (value as InstanceType<typeof library.Vector>).toTuple());
    }
    if (prototype === library.Plane.prototype) {
      const plane = value as InstanceType<typeof library.Plane>;
      const [origin, xDirection, zDirection] = internal(() =>
        [plane.origin, plane.xDir, plane.zDir].map((vector) => vector.toTuple()),
      );
      const taken: PlaneValue = { origin: origin!, xDirection: xDirection!, zDirection: zDirection! };
      planeValues.add(taken);
      return taken;
    }
    if (value instanceof library.Vector || value instanceof library.Plane) {
      return notPlain;
    }
    return value;
  };

  /** A recorded value as the library takes it: a `PlaneValue` becomes a plane, deleted once the operation ran. */
  const libraryValue = (value: unknown, created: Array<{ delete(): void }>): unknown => {
    if (isPlaneValue(value)) {
      return internal(() => {
        const [origin, xDirection, zDirection] = [value.origin, value.xDirection, value.zDirection].map(
          (coordinates) => [...coordinates] as [number, number, number],
        );
        const plane = new library.Plane(origin!, xDirection, zDirection);
        created.push(plane);
        // The library reads a plane's directions as they are: keep them exact rather than normalized again.
        plane.xDir.delete();
        plane.xDir = new library.Vector(xDirection);
        plane.zDir.delete();
        plane.zDir = new library.Vector(zDirection);
        return plane;
      });
    }
    if (Array.isArray(value)) {
      return value.map((entry) => libraryValue(entry, created));
    }
    if (value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map(([key, entry]) => [key, libraryValue(entry, created)]),
      );
    }
    return value;
  };

  /**
   * A declarative finder callback recorded against a recording finder: its key, and a replay of the clauses it
   * called. Undefined when it is not declarative.
   *
   * The callback runs here, once. The caller hands the library the replay in its place (see `operationIn`), so the
   * library selects with exactly the recorded clauses and values, and a callback whose clauses depend on state it
   * changes (`directions.shift()`) still runs once, as with no tier. A callback that reads the shape the library
   * passes as its second argument, calls a predicate (`when`), passes a value that is not plain data, throws or
   * returns something else is not recorded; the library's step keys its selection after it ran instead.
   */
  const recordFinder = (callback: FinderCallback, created: Array<{ delete(): void }>): RecordedFinder | undefined => {
    let declarative = true as boolean;
    const reads = (): never => {
      declarative = false;
      throw new TypeError('A recorded finder callback read its shape.');
    };
    // Any use of the shape argument makes the callback impure for recording.
    const shape = new Proxy(
      {},
      {
        get: reads,
        has: reads,
        ownKeys: reads,
        getPrototypeOf: reads,
        apply: reads,
        set: reads,
      },
    );
    type Recorded = { readonly log: unknown[]; readonly apply: (finder: unknown) => unknown };
    const call = (finder: unknown, property: string, values: readonly unknown[]): void => {
      (finder as Record<string, (...values: unknown[]) => unknown>)[property]!(...values);
    };
    const record = (run: FinderCallback): Recorded | undefined => {
      const log: unknown[] = [];
      const steps: Array<(finder: unknown) => void> = [];
      const recorder: Record<string, unknown> = new Proxy(
        {},
        {
          get(_target, property) {
            if (typeof property !== 'string' || property === 'then') {
              return undefined;
            }
            if (valueClauses.has(property)) {
              return (...values: unknown[]) => {
                // A traced replay's clause values are scalars: key what the clause would run with.
                const taken = values.map((entry, index) =>
                  materialize(
                    traceResolver
                      ? traceResolver(entry, {
                          op: `Finder.${property}`,
                          index,
                        })
                      : entry,
                  ),
                );
                const parts = taken.map((entry) => (entry === notPlain ? undefined : canonical(entry)));
                if (parts.some((part) => typeof part !== 'string')) {
                  declarative = false;
                }
                log.push([property, parts]);
                steps.push((finder) => {
                  call(
                    finder,
                    property,
                    taken.map((entry) => libraryValue(entry, created)),
                  );
                });
                return recorder;
              };
            }
            if (combinatorClauses.has(property)) {
              return (argument: unknown) => {
                const listed = Array.isArray(argument);
                if (listed && !isPlainArray(argument)) {
                  declarative = false;
                }
                const list: readonly unknown[] = listed ? (argument as readonly unknown[]) : [argument];
                const nested = list.map((entry) =>
                  typeof entry === 'function' ? record(entry as FinderCallback) : undefined,
                );
                if (nested.includes(undefined)) {
                  declarative = false;
                }
                log.push([property, nested.map((entry) => entry?.log)]);
                const callbacks = nested.map((entry) => (finder: unknown) => entry?.apply(finder));
                steps.push((finder) => {
                  call(finder, property, [listed ? callbacks : callbacks[0]]);
                });
                return recorder;
              };
            }
            // A predicate (`when`) or an unknown member: the selection is keyed after it ran.
            declarative = false;
            return () => recorder;
          },
        },
      );
      let returned: unknown;
      try {
        returned = internal(() => run(recorder, shape));
      } catch {
        declarative = false;
        return undefined;
      }
      if (returned !== recorder) {
        declarative = false;
        return undefined;
      }
      return {
        log,
        apply: (finder) => {
          for (const step of steps) {
            step(finder);
          }
          return finder;
        },
      };
    };
    const recorded = record(callback);
    return declarative && recorded !== undefined
      ? { key: JSON.stringify(recorded.log), replay: (finder) => recorded.apply(finder) }
      : undefined;
  };

  /**
   * Canonical form of one argument: a string; `callbackArgument` for a callback the library keys after it
   * ran; undefined when it cannot be described (`reason` says why).
   */
  const canonical = (value: unknown, finder = false): Canonical => {
    switch (typeof value) {
      case 'number': {
        return Object.is(value, -0) ? '-0' : String(value);
      }
      case 'string': {
        return value.length > longStringLength ? `s#${sha256StringSync(value)}` : JSON.stringify(value);
      }
      case 'boolean': {
        return value ? 'T' : 'F';
      }
      case 'undefined': {
        return 'u';
      }
      case 'function': {
        if (finder) {
          const recorded = recordFinder(value as FinderCallback, createdValues);
          if (recorded !== undefined) {
            recordedFinder = recorded;
            return `rec${recorded.key}`;
          }
        }
        return callbackArgument;
      }
      case 'object': {
        break;
      }
      default: {
        reason = `type ${typeof value}`;
        return undefined;
      }
    }
    if (value === null) {
      return 'n';
    }
    const id = idOf(value);
    if (id !== undefined) {
      addParents(referenced, id);
      return `#${id}`;
    }
    if (ArrayBuffer.isView(value)) {
      return digestBytes(value);
    }
    if (Array.isArray(value)) {
      // An accessor or an unexpected prototype could give the library other values than the key's.
      if (!isPlainArray(value)) {
        reason = 'array not plain data';
        return undefined;
      }
      const parts: string[] = [];
      for (const entry of value) {
        const part = canonical(entry);
        if (typeof part !== 'string') {
          if (part === callbackArgument) {
            reason = 'function in array';
          }
          return undefined;
        }
        parts.push(part);
      }
      return `[${parts.join(',')}]`;
    }
    if (value instanceof library.Vector) {
      // Read as the library: a tracing cache reports user reads of a vector's components.
      const [x, y, z] = internal(() => [value.x, value.y, value.z]);
      return `V(${String(canonical(x))},${String(canonical(y))},${String(canonical(z))})`;
    }
    if (value instanceof library.Plane) {
      const [origin, xDirection, zDirection] = internal(() => [value.origin, value.xDir, value.zDir]);
      return `P(${String(canonical(origin))};${String(canonical(xDirection))};${String(canonical(zDirection))})`;
    }
    if (isPlaneValue(value)) {
      const { origin, xDirection, zDirection } = value;
      return `P(${String(canonical(origin))};${String(canonical(xDirection))};${String(canonical(zDirection))})`;
    }
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype === Object.prototype || prototype === null) {
      if (!isPlainRecord(value)) {
        reason = 'object not plain data';
        return undefined;
      }
      const parts: string[] = [];
      for (const key of Object.keys(value).sort()) {
        const part = canonical((value as Record<string, unknown>)[key]);
        if (typeof part !== 'string') {
          if (part === callbackArgument) {
            reason = 'function in object';
          }
          return undefined;
        }
        parts.push(`${JSON.stringify(key)}:${part}`);
      }
      return `{${parts.join(',')}}`;
    }
    const finderInstance = describeFinder(value);
    if (finderInstance === opaqueFinder) {
      return undefined;
    }
    if (finderInstance !== undefined) {
      return finderInstance;
    }
    reason = `untracked ${String((value as { constructor?: { name?: string } }).constructor?.name ?? 'object')}`;
    return undefined;
  };

  /**
   * A finder instance passed in an argument or an option (`fillet({ filter: new EdgeFinder().inDirection('Z') })`),
   * keyed by the clauses the seam logged for it, never by its identity. The tier answers the whole call from the key,
   * and no selection runs, so the key must describe the selection the finder makes now. It does only for a log
   * proven complete: each clause carries the finder's filter count after it ran (Replicad 1.2.1-taulabs.3 with the
   * rev5 B1 fix), and the last count equals the finder's filter count now. An earlier seam's log, without counts,
   * could miss a clause called inside another finder's combinator callback, so it is opaque.
   *
   * In a proven log, value clauses are keyed by their values and `not` and `either` by the logs of the finders their
   * callbacks built, captured as each callback returned. A combinator that still carries its callbacks is opaque:
   * running them again here would read whatever their closure holds now. So is a `Plane` or `Vector` argument, which
   * user code can change after the clause ran; the seam logs both by value.
   *
   * Unlike `recordFinder`, no `traceResolver` is applied: the seam logs the values the clause wrapper received, which
   * a tracer has already resolved while no tracer models `Finder.*` (see the seam's `finderClauseLog`).
   *
   * `opaqueFinder`, with `reason`, for a finder its log cannot describe; undefined for a value that is not a finder
   * or a seam without clause logs.
   */
  const describeFinder = (value: unknown): string | typeof opaqueFinder | undefined => {
    if (
      !(
        value instanceof library.EdgeFinder ||
        value instanceof library.FaceFinder ||
        value instanceof library.CornerFinder
      )
    ) {
      return undefined;
    }
    if (finderClauseLog === undefined) {
      return undefined;
    }
    // Exactly a library finder with no member of its own: a subclass or an own `shouldKeep` selects otherwise.
    const prototype: unknown = Object.getPrototypeOf(value);
    const kind = finderKinds.get(prototype);
    if (
      kind === undefined ||
      !Reflect.ownKeys(value).every((key) => finderKeys.has(key) && dataOf(value, key) !== missing)
    ) {
      reason = 'finder not a plain finder';
      return opaqueFinder;
    }
    const clauses = finderClauseLog(value);
    if (clauses === undefined) {
      reason = 'finder not declarative';
      return opaqueFinder;
    }
    const filters = dataOf(value, 'filters');
    const logged = clauses.length === 0 ? 0 : clauses.at(-1)?.[2];
    if (!Array.isArray(filters) || filters.length !== logged) {
      reason = 'finder log unproven';
      return opaqueFinder;
    }
    const described = describeClauses(clauses);
    if (described === undefined) {
      return opaqueFinder;
    }
    return `finder:${kind}${described}`;
  };

  /**
   * Whether a logged argument holds a `Plane` or `Vector` the seam did not snapshot. The rev5 B1 seam and later log
   * both by value, so this never holds for them; it guards a seam that logs them by reference.
   */
  const holdsLiveValue = (value: unknown): boolean => {
    if (value instanceof library.Plane || value instanceof library.Vector) {
      return true;
    }
    if (Array.isArray(value)) {
      return value.some((entry) => holdsLiveValue(entry));
    }
    if (typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype) {
      return Object.values(value).some((entry) => holdsLiveValue(entry));
    }
    return false;
  };

  /** The key of a proven clause log (see `describeFinder`), or undefined with `reason`. */
  const describeClauses = (clauses: FinderClauseLog): string | undefined => {
    const parts: unknown[] = [];
    for (const clause of clauses) {
      // A combinator argument from a seam without the rev5 B1 fix is a callback, or a list of them, not a log.
      if (!Array.isArray(clause) || typeof clause[0] !== 'string' || !Array.isArray(clause[1])) {
        reason = 'finder combinator';
        return undefined;
      }
      const [name, args, filters] = clause;
      if (typeof filters !== 'number') {
        reason = 'finder log unproven';
        return undefined;
      }
      let described: Canonical[];
      if (combinatorClauses.has(name)) {
        // Each argument is the log of a finder the combinator's callback built; a callback is not.
        const nested: Canonical[] = [];
        for (const entry of args) {
          if (!Array.isArray(entry)) {
            reason = 'finder combinator';
            return undefined;
          }
          const part = describeClauses(entry as FinderClauseLog);
          if (part === undefined) {
            return undefined;
          }
          nested.push(part);
        }
        described = nested;
      } else if (valueClauses.has(name)) {
        if (args.some((entry) => holdsLiveValue(entry))) {
          reason = 'finder argument not a snapshot';
          return undefined;
        }
        described = args.map((entry) => canonical(entry));
      } else {
        reason = `finder clause ${name}`;
        return undefined;
      }
      if (described.some((part) => typeof part !== 'string')) {
        reason = 'finder not declarative';
        return undefined;
      }
      parts.push([name, described]);
    }
    return JSON.stringify(parts);
  };

  /** Interns a lineage and qualifies it by its occurrence in this build. */
  const intern = (recipe: string): string => {
    let token = lineages.get(recipe);
    if (token === undefined) {
      token = `t${(lineageSequence++).toString(36)}`;
      lineages.set(recipe, token);
    }
    const seen = occurrences.get(token) ?? 0;
    occurrences.set(token, seen + 1);
    const key = seen === 0 ? token : `${token}@${seen}`;
    if (replay) {
      replay.keys.push(key);
    } else if (recording) {
      recording.keys.push(key);
      recording.known.add(key);
    }
    return key;
  };

  const noteOpaque = (label: string): void => {
    stats.opaque += 1;
    stats.opaqueReasons[label] = (stats.opaqueReasons[label] ?? 0) + 1;
  };

  // ---------------------------------------------------------------- hits and misses

  const keyed = <T>(
    lineage: {
      readonly key: string;
      readonly parents: ReadonlySet<string>;
      readonly deterministicErrors?: boolean;
    },
    request: { compute(): T; consume?(): void },
  ): T => {
    const { key, parents, deterministicErrors } = lineage;
    stats.keyed += 1;
    const entry = entries.get(key);
    if (replay) {
      replay.keyed += 1;
      if (entry) {
        replay.hits += 1;
      } else if (lastBuild?.unkept.has(key) === true) {
        // The build ran it and the tier could not keep its result (not a shape): it is not a cacheable operation.
        replay.computed += 1;
        const computed = request.compute();
        assign(computed, key);
        return computed;
      } else if (lastBuild?.known.has(key) === true) {
        refuse('parity-unavailable', `${key} is no longer kept (evicted)`);
      } else {
        refuse('trace-diverged', `the build ran no operation ${key}`);
      }
    }
    if (entry) {
      entries.delete(key);
      entries.set(key, entry);
      entry.generation = generation;
      stats.hits += 1;
      if (entry.retained.kind === 'failure') {
        stats.failureHits += 1;
        throw replayFailure(entry.retained.error);
      }
      const kept = entry.retained.value;
      const value = internal(() => cloneValue(kept)) as T;
      if (request.consume) {
        request.consume();
      }
      assign(value, key);
      return value;
    }
    stats.misses += 1;
    let result: T;
    try {
      result = request.compute();
    } catch (error) {
      if (deterministicErrors === true && reusableFailure(error)) {
        if (isWebAssemblyException(error)) {
          // The tier holds its own reference to the native exception until eviction.
          internal(() => exceptionRefcount().incrementExceptionRefcount?.(error));
        }
        admit(key, { kind: 'failure', error }, parents);
        stats.failuresStored += 1;
      }
      throw error;
    }
    assign(result, key);
    if (cacheable(result)) {
      admit(key, { kind: 'value', value: internal(() => cloneValue(result)) }, parents);
      stats.stored += 1;
    } else {
      recording?.unkept.add(key);
    }
    return result;
  };

  /** Identity of the font a text operation reads, by object: the family name alone does not describe it. */
  const fontPart = (request: OperationRequest<unknown>): string | undefined => {
    const options = request.args[1];
    const named =
      options !== null && typeof options === 'object' ? (options as { fontFamily?: unknown }).fontFamily : undefined;
    const family = typeof named === 'string' ? named : 'default';
    // The library falls back to its default font when the family is not registered.
    const font = internal(
      () => (library.getFont(family) as WeakKey | undefined) ?? (library.getFont() as WeakKey | undefined),
    );
    if (font === undefined) {
      return undefined;
    }
    let id = fontIds.get(font);
    if (id === undefined) {
      id = `f${(fontSequence++).toString(36)}`;
      fontIds.set(font, id);
    }
    return `font:${id}`;
  };

  const operationIn = <T>(frame: Frame, request: OperationRequest<T>): T => {
    stats.calls += 1;
    referenced = frame.parents;
    let opaque: string | undefined;
    let receiverId = '';
    const { receiver } = request;
    if (receiver !== undefined) {
      let id = idOf(receiver);
      if (id === undefined && request.freshState) {
        // A builder still as its constructor left it is identified by that state.
        const state = request.freshState();
        const part = state === undefined ? undefined : canonical(state);
        if (typeof part === 'string') {
          id = `new:${part}`;
          ids.set(receiver, id);
        }
      }
      if (id === undefined) {
        opaque = `receiver ${String((receiver as { constructor?: { name?: string } }).constructor?.name ?? '?')}`;
      } else {
        receiverId = id;
        addParents(frame.parents, id);
      }
    }
    let pending = false;
    const parts: string[] = [];
    const replays: Array<readonly [index: number, recorded: RecordedFinder]> = [];
    createdValues = frame.created;
    if (opaque === undefined) {
      for (const [index, argument] of request.args.entries()) {
        takeRecordedFinder();
        const part = canonical(argument, request.finderArgs?.includes(index) ?? false);
        const recorded = takeRecordedFinder();
        if (recorded !== undefined) {
          replays.push([index, recorded]);
        }
        if (part === callbackArgument) {
          pending = true;
          parts.push('fn');
          continue;
        }
        if (part === undefined) {
          opaque = reason;
          break;
        }
        parts.push(part);
      }
    }
    // The recorded callback ran once: the library selects with a replay of its clauses, never with a second run.
    for (const [index, { replay: replayed }] of replays) {
      (request.resolved as unknown[])[index] = replayed;
    }
    if (opaque === undefined && fontOperations.has(request.op)) {
      const font = fontPart(request);
      if (font === undefined) {
        opaque = 'no font';
      } else {
        parts.push(font);
      }
    }
    if (opaque !== undefined) {
      noteOpaque(`${request.op}: ${opaque}`);
      if (replay) {
        replay.keys.push(`?${request.op}`);
        if (request.effect !== 'mutates' && request.effect !== 'alias') {
          refuse('parity-unavailable', `${request.op} cannot be keyed (${opaque})`);
        }
        replay.computed += 1;
      } else {
        recording?.keys.push(`?${request.op}`);
      }
      try {
        return request.compute();
      } finally {
        if (request.effect !== 'pure' && request.effect !== 'alias') {
          forget(receiver);
        }
      }
    }
    const recipe = `${request.op}|${receiverId}|${parts.join(',')}`;
    if (pending) {
      // A callback the recorder cannot describe: the library's step keys the rest once it ran.
      stats.pending += 1;
      frame.partial = recipe;
      frame.pending = true;
      const result = request.compute();
      if (replay && frame.stepKey === undefined) {
        // The library never keyed the step, so the whole operation ran: the replay cannot vouch for it.
        refuse('parity-unavailable', `${request.op} ran without a keyed step`);
      }
      if (frame.stepKey === undefined) {
        if (request.effect !== 'pure') {
          forget(receiver);
        }
      } else {
        assign(result, frame.stepKey);
      }
      return result;
    }
    const key = intern(recipe);
    if (replay && (request.effect === 'alias' || request.effect === 'mutates')) {
      replay.keyed += 1;
      replay.computed += 1;
    }
    if (request.effect === 'alias') {
      const result = request.compute();
      assign(result, receiverId);
      return result;
    }
    if (request.effect === 'mutates') {
      if (frame.parents.size > 0) {
        derived.set(key, new Set(frame.parents));
      }
      const result = request.compute();
      // The receiver changed: it takes this call's identity, and a new value it returned derives from it.
      if (receiver !== undefined) {
        ids.set(receiver, key);
      }
      if (result !== receiver) {
        assign(result, `${key}>`);
      }
      return result;
    }
    return keyed(
      {
        key,
        parents: frame.parents,
        deterministicErrors: request.deterministicErrors,
      },
      request,
    );
  };

  const cache: OperationCache = {
    operation<T>(request: OperationRequest<T>): T {
      if (!active) {
        return request.compute();
      }
      // One frame per operation: a step belongs to the innermost one.
      const frame: Frame = { partial: '', pending: false, parents: new Set(), created: [] };
      frames.push(frame);
      try {
        return operationIn(frame, request);
      } finally {
        frames.pop();
        if (frame.created.length > 0) {
          internal(() => {
            for (const value of frame.created) {
              value.delete();
            }
          });
        }
      }
    },
    step<T>(request: OperationStep<T>): T {
      const frame = frames.at(-1);
      if (!active || !frame?.pending || frame.stepKey !== undefined) {
        return request.compute();
      }
      referenced = frame.parents;
      const values = request.values();
      const parts: string[] = [];
      let opaque = values === undefined ? 'selection not in receiver' : undefined;
      for (const value of values ?? []) {
        const part = canonical(value);
        if (typeof part !== 'string') {
          opaque = part === callbackArgument ? 'function' : reason;
          break;
        }
        parts.push(part);
      }
      if (opaque !== undefined) {
        noteOpaque(`${request.op} step: ${opaque}`);
        if (replay) {
          refuse('parity-unavailable', `the step of ${request.op} cannot be keyed (${opaque})`);
        }
        return request.compute();
      }
      const key = intern(`${frame.partial}>${request.op}|${parts.join(',')}`);
      frame.stepKey = key;
      return keyed(
        {
          key,
          parents: frame.parents,
          deterministicErrors: request.deterministicErrors,
        },
        request,
      );
    },
    // oxlint-disable-next-line eslint/max-params -- the seam's `OperationCache.elements` contract
    elements(owner, kind, elements, ordinals): void {
      if (!active) {
        return;
      }
      const ownerId = ids.get(owner) ?? (elementOf.has(owner) ? idOf(owner) : undefined);
      if (ownerId === undefined) {
        return;
      }
      const group: ElementGroup = { ownerId, kind, ordinals };
      for (const [index, element] of elements.entries()) {
        ids.delete(element);
        elementOf.set(element, { group, index });
      }
    },
  };

  return {
    cache,
    beginBuild() {
      active = true;
      frames.length = 0;
      occurrences.clear();
      stats = freshStats();
      replay = undefined;
      lastBuild = undefined;
      derived.clear();
      recording = { keys: [], known: new Set(), unkept: new Set() };
      if (lineages.size > lineageCap) {
        // Old lineages can no longer be named; their entries decay like any unused entry.
        lineages.clear();
      }
    },
    endBuild(outcome) {
      active = false;
      frames.length = 0;
      lastBuild = outcome === 'delivered' ? recording : undefined;
      recording = undefined;
      if (outcome === 'delivered') {
        generation += 1;
        const oldest = generation - decayGenerations;
        // Entries are in least-recently-used order, so the unused ones are at the front. Dependents go before the
        // entries they were made from; one still used by a kept dependent stays.
        const unused: string[] = [];
        for (const [key, entry] of entries) {
          if (entry.generation >= oldest) {
            break;
          }
          unused.push(key);
        }
        for (let progress = true; progress; ) {
          progress = false;
          for (const key of unused.toReversed()) {
            const entry = entries.get(key);
            if (entry && evictable(key)) {
              evict(key, entry);
              progress = true;
            }
          }
        }
      }
      evictToCap();
      stats.entries = entries.size;
      stats.bytes = bytes;
    },
    stats() {
      return {
        ...stats,
        entries: entries.size,
        bytes,
        opaqueReasons: { ...stats.opaqueReasons },
      };
    },
    idOf(value) {
      return value !== null && typeof value === 'object' ? idOf(value) : undefined;
    },
    relieve() {
      evictToCap();
    },
    setTraceResolver(resolve) {
      traceResolver = resolve;
    },
    canReplay() {
      return lastBuild !== undefined && !active;
    },
    beginReplay() {
      if (lastBuild === undefined || active) {
        throw new Error('The tier has no delivered build to replay.');
      }
      active = true;
      frames.length = 0;
      occurrences.clear();
      derived.clear();
      replay = { keys: [], keyed: 0, hits: 0, computed: 0 };
    },
    endReplay() {
      const ended = replay;
      active = false;
      frames.length = 0;
      replay = undefined;
      if (ended === undefined) {
        throw new Error('No replay is running.');
      }
      let { refusal } = ended;
      const expected = lastBuild?.keys ?? [];
      if (refusal === undefined) {
        const index = expected.findIndex((key, position) => ended.keys[position] !== key);
        if (index !== -1 || ended.keys.length !== expected.length) {
          const at = index === -1 ? Math.min(expected.length, ended.keys.length) : index;
          refusal = {
            reason: 'trace-diverged',
            detail: `the operation stream differs from the build's at operation ${String(at)} (${String(ended.keys.length)} against ${String(expected.length)})`,
          };
        }
      }
      return {
        ...(refusal === undefined ? {} : { refusal }),
        keyed: ended.keyed,
        hits: ended.hits,
        computed: ended.computed,
      };
    },
    dispose() {
      active = false;
      lastBuild = undefined;
      for (const [key, entry] of entries) {
        evict(key, entry);
      }
      dependents.clear();
      lineages.clear();
    },
  };
};
