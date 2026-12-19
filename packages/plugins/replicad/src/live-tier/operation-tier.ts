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
  /** Finders the tier made for the library while the operation ran (to run a finder callback), deleted after it. */
  created: Array<{ delete(): void }>;
  /** Values the operation's key names by identity: what user code it calls must leave unchanged (see `intact`). */
  touched: AnyObject[];
};
type ElementGroup = {
  readonly ownerId: string;
  readonly kind: string;
  readonly ordinals: () => readonly number[] | undefined;
  /** Ordinals once read; `false` when an element is not part of its owner. */
  resolved?: readonly number[] | false;
};

/**
 * The seam's clause log of a finder instance: each clause's name, the arguments it ran with, the finder's filter
 * count after it ran and, for a combinator, whether its callbacks came as a list.
 */
type FinderClauseLog = ReadonlyArray<
  readonly [name: string, args: readonly unknown[], filters?: number, listed?: boolean]
>;
/** The seam members a provable key needs (Replicad 1.2.1-taulabs.3 and later); absent from earlier releases. */
type LibrarySeam = {
  readonly finderClauseLog: (finder: unknown) => FinderClauseLog | undefined;
  /** Whether the library constructed a value: a `Proxy` or an `Object.create` look-alike is not. */
  readonly isLibraryObject: (value: unknown) => boolean;
  /**
   * How often a library member changed a value's kernel value in place. A seam with it also keeps its own copy of
   * every array a pen or a sketch list keeps (Replicad 1.2.1-taulabs.3 and later).
   */
  readonly libraryVersion: (value: unknown) => number;
  /**
   * Takes back a log `finderClauseLog` returned for a call the tier then runs opaque, so that the finder refreshes
   * what its clauses keep before it selects, as with reuse off (Replicad 1.2.1-taulabs.3 and later).
   */
  readonly releaseFinderClauseLog: (finder: unknown) => void;
};

/** A finder callback as the library calls it: the finder, then the shape it searches. */
type FinderCallback = (finder: unknown, shape: unknown) => unknown;

/** Sentinel for a finder instance its clause log cannot describe. */
const opaqueFinder = Symbol('opaque finder');

/** Sentinel for a callback argument the library keys after it ran (a step). */
const callbackArgument = Symbol('callback');
type Canonical = string | typeof callbackArgument | undefined;

const missing = Symbol('missing');

/** Any object the tier reflects over: one the library made, a copy the tier made, or whatever user code passed. */
// oxlint-disable-next-line typescript/no-restricted-types -- reflection takes any object, of any class or none.
type AnyObject = object;

/**
 * Intrinsics the tier reads arguments with, taken when this module loads: a model that replaces one later does not
 * change what the tier reads.
 */
const { apply, construct, ownKeys } = Reflect;
const { getOwnPropertyDescriptor, getPrototypeOf, defineProperty } = Object;
const { isArray } = Array;
const { isView } = ArrayBuffer;
const typedArrays = [
  Int8Array,
  Uint8Array,
  Uint8ClampedArray,
  Int16Array,
  Uint16Array,
  Int32Array,
  Uint32Array,
  Float32Array,
  Float64Array,
  BigInt64Array,
  BigUint64Array,
] as const;
type TypedArrayConstructor = (typeof typedArrays)[number];
const typedArrayOf = new Map<unknown, TypedArrayConstructor>(typedArrays.map((type) => [type.prototype, type]));
/** `%TypedArray%.prototype.buffer`, as this module found it. */
const typedArrayBuffer = getOwnPropertyDescriptor(getPrototypeOf(Uint8Array.prototype) as AnyObject, 'buffer')!.get as (
  this: unknown,
) => ArrayBuffer;

/** An own data property's value, without running a getter; `missing` for an accessor or no property. */
const dataOf = (object: unknown, key: PropertyKey): unknown => {
  const descriptor = getOwnPropertyDescriptor(object as Readonly<Record<PropertyKey, unknown>>, key);
  return descriptor !== undefined && 'value' in descriptor ? (descriptor.value as unknown) : missing;
};

/** Why the arguments of an operation cannot be read into copies its key describes. */
class CaptureRefusal extends Error {}
const refuseCapture = (why: string): never => {
  throw new CaptureRefusal(why);
};

/** Arguments nested deeper than this are not keyed. */
const captureDepth = 64;

/** The entry key an identity starts with: a lineage token and its occurrence (`t1f@2` in `t1f@2[0].wire`). */
const entryOfId = /^t[\da-z]+(?:@\d+)?/u;

/** Text operations read the font registered under a family name, which `loadFont(..., true)` can replace. */
const fontOperations = new Set(['drawText', 'sketchText', 'textBlueprints']);

/** Properties a snapshot of an identified value holds at most, all the way down; a larger one is not named. */
const snapshotValues = 65_536;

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

/** How the tier reads a library `Vector` and `Plane`: the members as it first found them, and their own keys. */
type LibraryReads = {
  readonly toTuple: (this: unknown) => unknown;
  readonly origin: ((this: unknown) => unknown) | undefined;
  fields?: { readonly vector: ReadonlySet<PropertyKey>; readonly plane: ReadonlySet<PropertyKey> };
};
/**
 * Members taken when a library's first tier is made, before any model of that kernel ran: a model that replaces
 * `Vector.prototype.toTuple` later does not change how the tier reads a vector.
 */
const libraryReads = new WeakMap<AnyObject, LibraryReads>();
const readsOf = (library: ReplicadLibrary): LibraryReads => {
  const key = library.Vector.prototype as AnyObject;
  let reads = libraryReads.get(key);
  if (reads === undefined) {
    reads = {
      toTuple: library.Vector.prototype.toTuple as (this: unknown) => unknown,
      origin: getOwnPropertyDescriptor(library.Plane.prototype, 'origin')?.get as
        | ((this: unknown) => unknown)
        | undefined,
    };
    libraryReads.set(key, reads);
  }
  return reads;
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
  const seam = library as Partial<LibrarySeam>;
  /**
   * The seam's proof that the library made a value, from a seam that also logs finder clauses by value (Replicad
   * 1.2.1-taulabs.3 and later). Without it no finder is keyed by its clauses and no builder by its state, since a
   * `Proxy` of one could answer the tier one way and the library another.
   */
  const isLibraryObject =
    seam.finderClauseLog !== undefined && seam.isLibraryObject !== undefined ? seam.isLibraryObject : undefined;
  const finderClauseLog = isLibraryObject === undefined ? undefined : seam.finderClauseLog;
  /**
   * Whether the library keeps its own copy of the arrays it keeps (a pen's points, a sketch list), so that the copy
   * the tier hands it builds what the caller's array builds with reuse off, whatever the caller writes to it later.
   */
  const keepsCopies = isLibraryObject !== undefined && seam.libraryVersion !== undefined;
  /** Operations whose result or receiver keeps an array or object argument as it was passed, on an older seam. */
  const keepsArguments = (op: string): boolean =>
    op === 'draw' || op === 'new Sketches' || op === 'new CompoundSketch' || op.startsWith('Pen.');
  const reads = readsOf(library);
  /** Builders a fresh instance of which the tier identifies by its state (see `freshPart`). */
  const builderPrototypes = new Set<unknown>(
    ['Sketcher', 'DrawingPen', 'BlueprintSketcher', 'FaceSketcher'].flatMap((name) => {
      const target = (library as unknown as Record<string, { prototype?: unknown } | undefined>)[name];
      return target?.prototype === undefined ? [] : [target.prototype];
    }),
  );
  /**
   * Operations whose finder callback the tier runs itself, once, on a finder of the kind the library would make,
   * with the shape the library would pass and only when the library would call it: the finder's kind, whether the
   * arguments (as copied) make the library call the callback, and the shape it is given.
   */
  type FinderPlan = {
    readonly finder: new () => AnyObject;
    readonly calls: (copies: readonly unknown[]) => boolean;
    readonly shape: (receiver: AnyObject) => unknown;
  };
  const numberFirst = (copies: readonly unknown[]): boolean => typeof copies[0] === 'number';
  const receiverShape = (receiver: AnyObject): unknown => receiver;
  const innerShape = (receiver: AnyObject): unknown => dataOf(receiver, 'innerShape');
  const finderPlans = new Map<string, FinderPlan>([
    ['Shape.fillet', { finder: library.EdgeFinder, calls: numberFirst, shape: receiverShape }],
    ['Shape.chamfer', { finder: library.EdgeFinder, calls: numberFirst, shape: receiverShape }],
    ['Shape.shell', { finder: library.FaceFinder, calls: numberFirst, shape: receiverShape }],
    ['Shape.draft', { finder: library.FaceFinder, calls: () => true, shape: receiverShape }],
    ['Drawing.fillet', { finder: library.CornerFinder, calls: () => true, shape: innerShape }],
    ['Drawing.chamfer', { finder: library.CornerFinder, calls: () => true, shape: innerShape }],
  ]);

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

  // ---------------------------------------------------------------- identity

  /**
   * What an object the tier identifies held when it got its identity, all the way down: for the object and for each
   * array or object reachable from it through own data properties, its prototype, its own properties (each a data
   * property) and how often a library member changed its kernel value in place (`libraryVersion`, a change no field
   * shows: `Curve2D.reverse`, `BoundingBox2d.add`). An OpenCascade handle and the OpenCascade instance are named, not
   * walked (see `walked`): what a handle holds changes only through a library member, which the version counts. The
   * tier names such an object by its identity only while all of it holds exactly that (see `intact`), so a value
   * written into it, or into anything it holds, otherwise than through a routed operation (`Object.defineProperty`,
   * a write to a field, `drawing.blueprint.curves.splice(...)`, `curve.reverse()`) is never answered from an entry
   * made before. `false` when one of them had an accessor of its own, or when it holds more than `snapshotValues`
   * properties.
   */
  type SnapshotNode = {
    readonly object: AnyObject;
    readonly prototype: unknown;
    readonly keys: readonly PropertyKey[];
    readonly values: readonly unknown[];
    readonly version: number;
  };
  const snapshots = new WeakMap<AnyObject, readonly SnapshotNode[] | false>();
  /** In-place changes of a value's kernel value, from a seam that counts them (Replicad 1.2.1-taulabs.3 and later). */
  const versionOf: (value: unknown) => number =
    isLibraryObject === undefined || seam.libraryVersion === undefined ? () => 0 : seam.libraryVersion;
  /** An own array's elements, read through their descriptors. */
  const elementsOf = (value: unknown): readonly unknown[] | undefined => {
    if (!isArray(value)) {
      return undefined;
    }
    const length = dataOf(value, 'length');
    const elements: unknown[] = [];
    for (let index = 0; index < (typeof length === 'number' ? length : 0); index += 1) {
      elements.push(dataOf(value, index));
    }
    return elements;
  };
  /** The prototypes of the classes the library exports, and of their subclasses through them. */
  const libraryPrototypes = new Set<unknown>(
    Object.values(library).flatMap((member: unknown) => {
      const prototype = typeof member === 'function' ? dataOf(member, 'prototype') : undefined;
      return prototype !== null && typeof prototype === 'object' ? [prototype] : [];
    }),
  );
  /**
   * Whether a snapshot walks into a value: a plain array or object, or an instance of a library class. Anything else
   * (an OpenCascade handle) is named by reference only.
   */
  const walked = (value: AnyObject): boolean => {
    const prototype: unknown = getPrototypeOf(value);
    if (isArray(value)) {
      return prototype === Array.prototype;
    }
    if (prototype === Object.prototype || prototype === null) {
      return true;
    }
    let above: unknown = prototype;
    while (above !== null && above !== Object.prototype) {
      if (libraryPrototypes.has(above)) {
        return true;
      }
      above = getPrototypeOf(above as AnyObject);
    }
    return false;
  };
  const takeSnapshot = (value: AnyObject): void => {
    const oc = internal((): unknown => library.getOC());
    const nodes: SnapshotNode[] = [];
    const seen = new Set<AnyObject>([value]);
    const queue: AnyObject[] = [value];
    let count = 0;
    // The queue grows while it is walked: an array iterator reads its length at each step.
    for (const object of queue) {
      const keys = ownKeys(object);
      count += keys.length;
      if (count > snapshotValues) {
        snapshots.set(value, false);
        return;
      }
      const values: unknown[] = [];
      for (const key of keys) {
        const own = dataOf(object, key);
        if (own === missing) {
          snapshots.set(value, false);
          return;
        }
        values.push(own);
        if (own !== null && typeof own === 'object' && own !== oc && !seen.has(own) && walked(own)) {
          seen.add(own);
          queue.push(own);
        }
      }
      nodes.push({ object, prototype: getPrototypeOf(object), keys, values, version: versionOf(object) });
    }
    snapshots.set(value, nodes);
  };
  /**
   * Whether an identified object, and all it holds, still holds what it held when it got its identity. The one field
   * the library fills lazily, `_boundingBox` (of a curve or a blueprint: `null` before, an object the library made
   * now), is taken in. Any other field that changed, `null` before or not, is a change: a routed setter such as
   * `Sketch.baseFace` replaces a field that starts `null` with a library object, and also counts the change (seam
   * `libraryVersion`).
   */
  const intact = (value: AnyObject): boolean => {
    const snapshot = snapshots.get(value);
    if (snapshot === undefined || snapshot === false) {
      return false;
    }
    let filled = false;
    for (const node of snapshot) {
      const { object } = node;
      if (
        getPrototypeOf(object) !== node.prototype ||
        versionOf(object) !== node.version ||
        ownKeys(object).length !== node.keys.length
      ) {
        return false;
      }
      for (const [index, key] of node.keys.entries()) {
        const now = dataOf(object, key);
        const before = node.values[index];
        if (now === before) {
          continue;
        }
        if (before === null && key === '_boundingBox' && isLibraryObject?.(now) === true) {
          filled = true;
          continue;
        }
        return false;
      }
    }
    if (filled) {
      takeSnapshot(value);
    }
    return true;
  };
  /** Gives a value an identity, as it is now. */
  const identify = (value: AnyObject, id: string): void => {
    ids.set(value, id);
    takeSnapshot(value);
  };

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
    // Its snapshot was taken when the library handed it to user code (see `elements`).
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
    identify(value, id);
    elementOf.delete(value);
    if (value instanceof library.Sketch) {
      identify(value.wire, `${id}.wire`);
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
      snapshots.delete(value);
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

  // ---------------------------------------------------------------- reading arguments

  /**
   * The arguments of one operation are read once, into copies; the key describes the copies and the library runs
   * with them (`request.resolved`), so the key and the kernel read the same values. Nothing user code supplied is
   * read again while the library runs. In order:
   *
   * 1. `capture` reads every argument: plain arrays and objects are copied (an accessor, a symbol key, a hole, an
   *    extra key or another prototype is refused), typed arrays copied, a library `Vector` or `Plane` read through
   *    the members taken when the tier was made and rebuilt as a new one, and a value the tier identifies or a finder
   *    the library made passed by reference. A `Proxy` can run code while it is read, but only here, and it can only
   *    answer once.
   * 2. A finder callback runs once, on a finder the tier makes (see `finderPlans`).
   * 3. Only then are identities and finder logs taken (`keyOf`), with no user code running: a value read in step 1
   *    or a callback in step 2 cannot change what step 3 names.
   */
  const copiedArrays = new WeakSet<AnyObject>();
  const copiedRecords = new WeakSet<AnyObject>();
  /** Keys of the vectors and planes `capture` made, and of the typed arrays it copied. */
  const valueKeys = new WeakMap<AnyObject, string>();

  /** The digest of a typed array `capture` copied: its own buffer holds exactly its bytes, read without a copy. */
  const digestBytes = (value: ArrayBufferView, name: string): string =>
    `bytes:${name}:${sha256BytesSync(construct(Uint8Array, [apply(typedArrayBuffer, value, [])]) as Uint8Array<ArrayBuffer>)}`;
  const numberKey = (value: number): string => (Object.is(value, -0) ? '-0' : String(value));

  /** The own keys the library gives a `Vector` and a `Plane`, learnt once from ones it made. */
  const fieldsOf = (): NonNullable<LibraryReads['fields']> => {
    if (reads.fields === undefined) {
      const [vector, plane] = internal(() => [new library.Vector([0, 0, 0]), new library.Plane([0, 0, 0])] as const);
      reads.fields = { vector: new Set(ownKeys(vector)), plane: new Set(ownKeys(plane)) };
      internal(() => {
        vector.delete();
        plane.delete();
      });
    }
    return reads.fields;
  };
  /** Whether an object's own keys are data properties among `fields`. */
  const hasOnlyFields = (value: AnyObject, fields: ReadonlySet<PropertyKey>): boolean =>
    ownKeys(value).every((key) => fields.has(key) && dataOf(value, key) !== missing);
  /** Whether a value is one the library made, as far as the seam can tell (any object on a seam without the proof). */
  const libraryMade = (value: AnyObject): boolean => isLibraryObject?.(value) ?? true;

  /** A library `Vector`'s coordinates, read once through the `toTuple` taken when the tier was made. */
  const coordinatesOf = (value: unknown): readonly [number, number, number] => {
    if (
      value === null ||
      typeof value !== 'object' ||
      !libraryMade(value) ||
      getPrototypeOf(value) !== library.Vector.prototype ||
      !hasOnlyFields(value, fieldsOf().vector)
    ) {
      return refuseCapture('vector not a library vector');
    }
    const tuple: unknown = internal(() => apply(reads.toTuple, value, []));
    const coordinates = [0, 1, 2].map((index) => dataOf(tuple, index));
    if (!isArray(tuple) || coordinates.some((coordinate) => typeof coordinate !== 'number')) {
      return refuseCapture('vector not a library vector');
    }
    return coordinates as unknown as readonly [number, number, number];
  };
  const vectorKey = ([x, y, z]: readonly [number, number, number]): string =>
    `V(${numberKey(x)},${numberKey(y)},${numberKey(z)})`;

  /**
   * The vectors and planes `capture` made for the call being read, and whether it let a finder through. A copy the
   * library never gets (a hit, an opaque call, a builder's state) is deleted once the operation ends; one it got is
   * the library's, as the caller's would have been.
   */
  let made: Array<{ delete(): void }> = [];
  let sawFinder = false;
  /** While set, `describeFinder` checks a finder without reading its log (see `operationIn`). */
  let probing = false;
  /** While set, the finders whose logs `describeFinder` read, to take back if the call runs opaque. */
  let logsRead: AnyObject[] | undefined;
  /** Takes back the logs read for a call that runs opaque: no served log outlives a call the tier did not key. */
  const releaseLogs = (read: readonly AnyObject[]): void => {
    for (const finder of read) {
      seam.releaseFinderClauseLog?.(finder);
    }
  };
  const captureVector = (value: AnyObject): unknown => {
    const coordinates = coordinatesOf(value);
    const vector = internal(() => new library.Vector([...coordinates]));
    made.push(vector);
    valueKeys.set(vector, vectorKey(coordinates));
    return vector;
  };

  /**
   * A library `Plane` as a new one with the same origin and directions. The library reads a plane through those
   * three alone (`makePlane` clones it; a finder reads `zDir`): the copy keeps the directions exact rather than
   * normalized again.
   */
  const planeOf = (value: AnyObject): ReadonlyArray<readonly [number, number, number]> => {
    if (!hasOnlyFields(value, fieldsOf().plane) || reads.origin === undefined) {
      return refuseCapture('plane not a library plane');
    }
    const getOrigin = reads.origin;
    return [
      coordinatesOf(internal(() => apply(getOrigin, value, []))),
      coordinatesOf(dataOf(value, 'xDir')),
      coordinatesOf(dataOf(value, 'zDir')),
    ];
  };
  const planeKey = (vectors: ReadonlyArray<readonly [number, number, number]>): string =>
    `P(${vectors.map((vector) => vectorKey(vector)).join(';')})`;
  const capturePlane = (value: AnyObject): unknown => {
    const read = planeOf(value);
    const [origin, xDirection, zDirection] = read as [
      readonly [number, number, number],
      readonly [number, number, number],
      readonly [number, number, number],
    ];
    const plane = internal(() => {
      const rebuilt = new library.Plane([...origin], [...xDirection], [...zDirection]);
      rebuilt.xDir.delete();
      rebuilt.xDir = new library.Vector([...xDirection]);
      rebuilt.zDir.delete();
      rebuilt.zDir = new library.Vector([...zDirection]);
      return rebuilt;
    });
    made.push(plane);
    valueKeys.set(plane, planeKey(read));
    return plane;
  };

  const constructorName = (prototype: unknown): string => {
    const constructor = prototype === null ? undefined : dataOf(prototype, 'constructor');
    const name = typeof constructor === 'function' ? constructor.name : '';
    return name === '' ? 'object' : name;
  };

  /** Step 1: an argument read once into a copy, or `CaptureRefusal` thrown. */
  const capture = (value: unknown, level: number): unknown => {
    switch (typeof value) {
      case 'symbol':
      case 'bigint': {
        return refuseCapture(`type ${typeof value}`);
      }
      case 'object': {
        break;
      }
      default: {
        return value;
      }
    }
    if (value === null) {
      return value;
    }
    if (level > captureDepth) {
      return refuseCapture('argument too deep');
    }
    if (ids.has(value) || elementOf.has(value)) {
      return value;
    }
    if (isLibraryObject?.(value) === true) {
      const prototype: unknown = getPrototypeOf(value);
      if (prototype === library.Vector.prototype) {
        return captureVector(value);
      }
      if (prototype === library.Plane.prototype) {
        return capturePlane(value);
      }
      if (finderKinds.has(prototype)) {
        sawFinder = true;
        return value;
      }
      return refuseCapture(`untracked ${constructorName(prototype)}`);
    }
    if (isArray(value)) {
      if (getPrototypeOf(value) !== Array.prototype) {
        return refuseCapture('array not plain data');
      }
      const length = dataOf(value, 'length');
      if (typeof length !== 'number' || ownKeys(value).length !== length + 1) {
        return refuseCapture('array not plain data');
      }
      const copy: unknown[] = [];
      for (let index = 0; index < length; index += 1) {
        const entry = dataOf(value, index);
        if (entry === missing) {
          return refuseCapture('array not plain data');
        }
        copy.push(capture(entry, level + 1));
      }
      copiedArrays.add(copy);
      return copy;
    }
    if (isView(value)) {
      const typedArray = typedArrayOf.get(getPrototypeOf(value));
      if (typedArray === undefined) {
        return refuseCapture(`untracked ${constructorName(getPrototypeOf(value))}`);
      }
      // A typed array's constructor copies its elements through its internal slots: no user code runs.
      const copy = construct(typedArray, [value]) as ArrayBufferView;
      valueKeys.set(copy, digestBytes(copy, typedArray.name));
      return copy;
    }
    const prototype: unknown = getPrototypeOf(value);
    if (prototype === Object.prototype || prototype === null) {
      const copy = prototype === null ? (Object.create(null) as AnyObject) : {};
      for (const key of ownKeys(value)) {
        const descriptor = getOwnPropertyDescriptor(value, key);
        if (typeof key !== 'string' || descriptor === undefined || !('value' in descriptor)) {
          return refuseCapture('object not plain data');
        }
        defineProperty(copy, key, {
          value: capture(descriptor.value, level + 1),
          enumerable: descriptor.enumerable,
          writable: true,
          configurable: true,
        });
      }
      copiedRecords.add(copy);
      return copy;
    }
    if (isLibraryObject === undefined) {
      // A seam without the proof: a vector or plane is still read once and rebuilt.
      if (prototype === library.Vector.prototype) {
        return captureVector(value);
      }
      if (prototype === library.Plane.prototype) {
        return capturePlane(value);
      }
    }
    return refuseCapture(`untracked ${constructorName(prototype)}`);
  };

  /**
   * A builder (`new Sketcher(...)`) the tier has not seen, identified by the state it is in while still as its
   * constructor left it. Only one the library made (not a `Proxy`), exactly of a builder class, whose own properties
   * are data the library made or primitives, so that the library reads nothing from it that the state does not
   * describe; and only on a seam with that proof. Read in step 1; the copy of the state, or undefined.
   */
  const freshState = (receiver: AnyObject, request: OperationRequest<unknown>): unknown => {
    if (request.freshState === undefined || isLibraryObject === undefined || !isLibraryObject(receiver)) {
      return undefined;
    }
    const prototype: unknown = getPrototypeOf(receiver);
    if (!builderPrototypes.has(prototype)) {
      return undefined;
    }
    const oc = internal((): unknown => {
      const instance: unknown = library.getOC();
      return instance;
    });
    const plain = (value: unknown): boolean =>
      value === null ||
      (typeof value !== 'object' && typeof value !== 'function') ||
      value === oc ||
      ids.has(value) ||
      isLibraryObject(value);
    for (const key of ownKeys(receiver)) {
      const value = dataOf(receiver, key);
      if (value === missing || key in (prototype as AnyObject) || !plain(value)) {
        return undefined;
      }
      // One level down: the fields of a plane or vector it holds.
      if (value !== null && typeof value === 'object' && value !== oc) {
        for (const inner of ownKeys(value)) {
          const field = dataOf(value, inner);
          if (field === missing || !plain(field) || !(elementsOf(field) ?? []).every((element) => plain(element))) {
            return undefined;
          }
        }
      }
    }
    const state = request.freshState();
    return state === undefined ? undefined : capture(state, 0);
  };

  // ---------------------------------------------------------------- keys

  /** Step 3: an identified value by its identity, while it holds what it held when it got it. */
  const identityKey = (value: AnyObject, touched: AnyObject[]): string | undefined => {
    const id = idOf(value);
    if (id === undefined) {
      reason = 'untracked element';
      return undefined;
    }
    if (!intact(value)) {
      reason = 'identified value changed';
      return undefined;
    }
    touched.push(value);
    addParents(referenced, id);
    return `#${id}`;
  };

  /** A primitive's key; undefined for an object or a function. */
  const primitiveKey = (value: unknown): string | undefined => {
    switch (typeof value) {
      case 'number': {
        return numberKey(value);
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
      default: {
        return value === null ? 'n' : undefined;
      }
    }
  };

  /** A record's key: its own keys in order, a key that is not enumerable marked. */
  const recordKey = (value: AnyObject, part: (entry: unknown) => Canonical): string | undefined => {
    const parts: string[] = [];
    for (const key of ownKeys(value)) {
      const descriptor = getOwnPropertyDescriptor(value, key)!;
      const entry = part(descriptor.value);
      if (typeof entry !== 'string') {
        if (entry === callbackArgument) {
          reason = 'function in object';
        }
        return undefined;
      }
      parts.push(`${descriptor.enumerable === true ? '' : '~'}${JSON.stringify(key)}:${entry}`);
    }
    return `{${parts.join(',')}}`;
  };
  const listKey = (value: readonly unknown[], part: (entry: unknown) => Canonical): string | undefined => {
    const parts: string[] = [];
    for (const entry of value) {
      const key = part(entry);
      if (typeof key !== 'string') {
        if (key === callbackArgument) {
          reason = 'function in array';
        }
        return undefined;
      }
      parts.push(key);
    }
    return `[${parts.join(',')}]`;
  };

  /**
   * Step 3: the key of a copy `capture` made: a string; `callbackArgument` for a callback the library keys after it
   * ran; undefined when it cannot be described (`reason` says why). Runs no user code.
   */
  const keyOf = (value: unknown, touched: AnyObject[]): Canonical => {
    const primitive = primitiveKey(value);
    if (primitive !== undefined) {
      return primitive;
    }
    if (typeof value === 'function') {
      return callbackArgument;
    }
    const object = value!;
    if (ids.has(object) || elementOf.has(object)) {
      return identityKey(object, touched);
    }
    const known = valueKeys.get(object);
    if (known !== undefined) {
      return known;
    }
    const part = (entry: unknown): Canonical => keyOf(entry, touched);
    if (copiedArrays.has(object)) {
      return listKey(object as unknown[], part);
    }
    if (copiedRecords.has(object)) {
      return recordKey(object, part);
    }
    const finder = describeFinder(object, touched);
    if (typeof finder === 'string') {
      return finder;
    }
    if (finder === undefined) {
      reason = 'untracked object';
    }
    return undefined;
  };

  /**
   * A finder instance passed in an argument or an option (`fillet({ filter: new EdgeFinder().inDirection('Z') })`),
   * keyed by the clauses the seam logged for it, never by its identity. The tier answers the whole call from the key,
   * and no selection runs, so the key must describe the selection the finder makes now. It does only for a log
   * proven complete: each clause carries the finder's filter count after it ran, and the last count equals the
   * finder's filter count now; the seam refuses a log it cannot vouch for (a `Proxy`, a subclass, a member of its
   * own, a predicate, a value that is not plain data, a changed class member).
   *
   * `opaqueFinder`, with `reason`, for a finder its log cannot describe; undefined for a value that is not a library
   * finder. Only for a finder `capture` let through (one the library made), so reading it runs no user code.
   */
  const describeFinder = (value: AnyObject, touched: AnyObject[]): string | typeof opaqueFinder | undefined => {
    const kind = finderKinds.get(getPrototypeOf(value));
    if (finderClauseLog === undefined || isLibraryObject?.(value) !== true || kind === undefined) {
      return undefined;
    }
    if (!hasOnlyFields(value, finderKeys)) {
      reason = 'finder not a plain finder';
      return opaqueFinder;
    }
    if (probing) {
      return `finder:${kind}`;
    }
    const clauses = finderClauseLog(value);
    logsRead?.push(value);
    if (clauses === undefined) {
      reason = 'finder not declarative';
      return opaqueFinder;
    }
    const filters = dataOf(value, 'filters');
    const logged = clauses.length === 0 ? 0 : clauses.at(-1)?.[2];
    if (!isArray(filters) || filters.length !== logged) {
      reason = 'finder log unproven';
      return opaqueFinder;
    }
    const described = describeClauses(clauses, touched);
    return described === undefined ? opaqueFinder : `finder:${kind}${described}`;
  };

  /**
   * A value the seam logged for a clause: a primitive, a shape the library made (by identity), or an array or plain
   * object the seam made (a vector's coordinates, a plane's origin and directions).
   */
  const loggedKey = (value: unknown, touched: AnyObject[]): Canonical => {
    const primitive = primitiveKey(value);
    if (primitive !== undefined) {
      return primitive;
    }
    if (typeof value !== 'object') {
      reason = 'finder argument not plain data';
      return undefined;
    }
    const object = value!;
    if (ids.has(object) || elementOf.has(object)) {
      return identityKey(object, touched);
    }
    if (isLibraryObject?.(object) !== false) {
      reason = 'finder argument untracked';
      return undefined;
    }
    const part = (entry: unknown): Canonical => loggedKey(entry, touched);
    return isArray(object) ? listKey(object, part) : recordKey(object, part);
  };

  /** The key of a proven clause log (see `describeFinder`), or undefined with `reason`. */
  const describeClauses = (clauses: FinderClauseLog, touched: AnyObject[]): string | undefined => {
    const parts: unknown[] = [];
    for (const clause of clauses) {
      if (!isArray(clause) || typeof clause[0] !== 'string' || !isArray(clause[1])) {
        reason = 'finder combinator';
        return undefined;
      }
      const [name, args, filters, listed] = clause;
      if (typeof filters !== 'number') {
        reason = 'finder log unproven';
        return undefined;
      }
      let described: Canonical[];
      if (combinatorClauses.has(name)) {
        // Each argument is the log of a finder the combinator's callback built.
        const nested: Canonical[] = [];
        for (const entry of args) {
          if (!isArray(entry)) {
            reason = 'finder combinator';
            return undefined;
          }
          const part = describeClauses(entry as FinderClauseLog, touched);
          if (part === undefined) {
            return undefined;
          }
          nested.push(part);
        }
        described = nested;
      } else if (valueClauses.has(name)) {
        described = args.map((entry) => loggedKey(entry, touched));
      } else {
        reason = `finder clause ${name}`;
        return undefined;
      }
      if (described.some((part) => typeof part !== 'string')) {
        // `reason` says why a part could not be described.
        return undefined;
      }
      // A combinator given a list differs from one given a callback (the library throws for one of them).
      parts.push(combinatorClauses.has(name) ? [name, described, listed === true ? 'list' : 'one'] : [name, described]);
    }
    return JSON.stringify(parts);
  };

  /**
   * Step 2: runs the finder callback at `index` once, as the library would (see `finderPlans`), on a finder the tier
   * makes, and hands the library a callback that returns what it returned. The callback runs with the operation's
   * resolved value (a tracer's scoped callback), inside the library as the library runs it, so its clauses are
   * resolved as they would be.
   */
  const runFinderCallback = (
    plan: FinderPlan,
    callback: FinderCallback,
    receiver: AnyObject,
  ): { readonly finder: { delete(): void }; readonly returned: unknown } => {
    const finder = internal(() => construct(plan.finder, [])) as { delete(): void };
    const shape = plan.shape(receiver);
    try {
      return { finder, returned: internal(() => callback(finder, shape)) };
    } catch (error) {
      internal(() => {
        finder.delete();
      });
      throw error;
    }
  };

  /**
   * The key of a finder callback the tier ran: the clauses its finder logged, apart from finder instances an
   * argument holds; `callbackArgument` when its log cannot describe it (the library's step keys the selection after
   * it ran, with the same finder). Undefined when it returned something else than its finder.
   */
  const ranFinderKey = (
    ran: { readonly finder: AnyObject; readonly returned: unknown },
    touched: AnyObject[],
  ): Canonical => {
    if (ran.returned !== ran.finder) {
      reason = 'finder callback returned another value';
      return undefined;
    }
    const described = describeFinder(ran.finder, touched);
    return typeof described === 'string' ? `cb:${described}` : callbackArgument;
  };

  /**
   * Step 3 for an operation step's values (selected element ordinals, radii, sampled points): with the seam's proof,
   * every array and object in them must be one the library made (it copies what a callback returned before both the
   * step and the kernel read it) or one the tier copied; a seam without it reads them once.
   */
  const stepKey = (value: unknown, touched: AnyObject[]): Canonical => {
    const primitive = primitiveKey(value);
    if (primitive !== undefined) {
      return primitive;
    }
    if (typeof value !== 'object') {
      reason = typeof value === 'function' ? 'function' : `type ${typeof value}`;
      return undefined;
    }
    const object = value!;
    if (ids.has(object) || elementOf.has(object) || copiedArrays.has(object) || copiedRecords.has(object)) {
      return keyOf(object, touched);
    }
    if (isLibraryObject === undefined) {
      try {
        return keyOf(capture(object, 0), touched);
      } catch (error) {
        reason = error instanceof CaptureRefusal ? error.message : 'step value read threw';
        return undefined;
      }
    }
    if (!isLibraryObject(object)) {
      reason = 'step value not library data';
      return undefined;
    }
    const part = (entry: unknown): Canonical => stepKey(entry, touched);
    if (isArray(object)) {
      return listKey(object, part);
    }
    const prototype: unknown = getPrototypeOf(object);
    if (prototype === Object.prototype || prototype === null) {
      return recordKey(object, part);
    }
    const known = valueKeys.get(object);
    if (known !== undefined) {
      return known;
    }
    // A plane or vector the library made for the step (`sketchParametricFunction`'s plane), read as `capture` does.
    try {
      if (prototype === library.Plane.prototype) {
        return planeKey(planeOf(object));
      }
      if (prototype === library.Vector.prototype) {
        return vectorKey(coordinatesOf(object));
      }
    } catch (error) {
      reason = error instanceof CaptureRefusal ? error.message : 'step value read threw';
      return undefined;
    }
    reason = `step value ${constructorName(prototype)}`;
    return undefined;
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
  const fontPart = (options: unknown): string | undefined => {
    const named = options !== null && typeof options === 'object' ? dataOf(options, 'fontFamily') : undefined;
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

  /** Takes the snapshots of identified values again once library code ran on them (a field it fills lazily). */
  const retake = (values: readonly AnyObject[]): void => {
    for (const value of values) {
      if (snapshots.get(value) !== undefined && (ids.has(value) || elementOf.has(value))) {
        takeSnapshot(value);
      }
    }
  };

  /** Steps 1 and 2 (see `capture`): the copies of the arguments, the fresh state of the receiver and why not. */
  const readArguments = (
    frame: Frame,
    request: OperationRequest<unknown>,
  ): {
    readonly copies?: unknown[];
    readonly state?: unknown;
    readonly ran: ReadonlyMap<number, { readonly finder: AnyObject; readonly returned: unknown }>;
    readonly opaque?: string;
    /** The vectors and planes made for the copies, which the library gets only when it runs with the copies. */
    readonly made: ReadonlyArray<{ delete(): void }>;
  } => {
    const ran = new Map<number, { readonly finder: AnyObject; readonly returned: unknown }>();
    const { receiver } = request;
    const known = receiver === undefined || ids.has(receiver) || elementOf.has(receiver);
    let copies: unknown[];
    let state: unknown;
    made = [];
    sawFinder = false;
    const argumentsMade = made;
    try {
      copies = request.resolved.map((argument) => capture(argument, 0));
      if (!known) {
        // The state is only keyed: what was made for it is deleted once the operation ends.
        made = frame.created;
        state = freshState(receiver, request);
      }
    } catch (error) {
      if (error instanceof CaptureRefusal) {
        return { ran, opaque: error.message, made: argumentsMade };
      }
      return { ran, opaque: 'argument read threw', made: argumentsMade };
    } finally {
      made = [];
    }
    if (!known && state === undefined) {
      return {
        ran,
        opaque: `receiver ${constructorName(getPrototypeOf(receiver))}`,
        made: argumentsMade,
      };
    }
    if (
      !keepsCopies &&
      keepsArguments(request.op) &&
      copies.some(
        (copy) => typeof copy === 'object' && copy !== null && (copiedArrays.has(copy) || copiedRecords.has(copy)),
      )
    ) {
      // A seam whose pens and sketch lists keep the caller's array: the library gets the original, as with reuse off,
      // and the tier cannot name what holds it, since a `Proxy` could answer the tier one way and the library another.
      return { ran, opaque: 'library keeps an argument', made: argumentsMade };
    }
    if (
      finderClauseLog === undefined &&
      (request.finderArgs ?? []).some((index) => typeof copies[index] === 'function')
    ) {
      // Without the seam's proof the tier neither keys a finder's clauses nor reads the selection a step would key
      // (an older seam's step leaks the handles it reads): the operation runs, as with reuse off.
      return { ran, opaque: 'finder callback without clause logs', made: argumentsMade };
    }
    // Step 2: a finder callback runs once, here, as the library would run it; its error is the operation's.
    const plan = finderPlans.get(request.op);
    if (plan !== undefined && finderClauseLog !== undefined && receiver !== undefined && plan.calls(copies)) {
      try {
        for (const index of request.finderArgs ?? []) {
          const callback = copies[index];
          if (typeof callback === 'function') {
            const done = runFinderCallback(plan, callback as FinderCallback, receiver);
            frame.created.push(done.finder);
            ran.set(index, done);
            copies[index] = () => done.returned;
          }
        }
      } catch (error) {
        // The operation fails with the callback's error: the library never gets the copies.
        frame.created.push(...argumentsMade);
        throw error;
      }
    }
    return { copies, state, ran, made: argumentsMade };
  };

  const operationIn = <T>(frame: Frame, request: OperationRequest<T>): T => {
    stats.calls += 1;
    const { receiver } = request;
    const {
      copies,
      state,
      ran,
      opaque: unread,
      made: argumentsMade,
    } = readArguments(frame, request as OperationRequest<unknown>);
    const finders = sawFinder || ran.size > 0;
    /**
     * Whether the library runs with the copies; when it does not (an opaque call, a hit), the vectors and planes made
     * for them are deleted with the operation. No frame is added between the library and `compute`: a kernel error's
     * stack keeps the caller's frames.
     */
    const handing = { handed: false };
    const read: AnyObject[] = [];
    try {
      // Step 3: identities and logs, with no user code running.
      logsRead = read;
      referenced = frame.parents;
      const { touched } = frame;
      let opaque = unread;
      let receiverId = '';
      if (opaque === undefined && receiver !== undefined) {
        if (state === undefined) {
          const part = identityKey(receiver, touched);
          if (part === undefined) {
            opaque = `receiver ${reason}`;
          } else {
            receiverId = part.slice(1);
          }
        } else {
          const part = keyOf(state, touched);
          if (typeof part === 'string') {
            receiverId = `new:${part}`;
            identify(receiver, receiverId);
            touched.push(receiver);
          } else {
            opaque = `receiver ${typeof part === 'symbol' ? 'state holds a function' : reason}`;
          }
        }
      }
      let pending = false;
      const parts: string[] = [];
      if (opaque === undefined && copies !== undefined && finders) {
        // Every part is keyed once without reading a finder's log, so that no log is read (and served to the
        // selection, see the seam's `finderClauseLog`) for a call that then runs opaque.
        probing = true;
        try {
          for (const [index, copy] of copies.entries()) {
            const done = ran.get(index);
            if ((done === undefined ? keyOf(copy, touched) : ranFinderKey(done, touched)) === undefined) {
              opaque = reason;
              break;
            }
          }
        } finally {
          probing = false;
        }
      }
      if (opaque === undefined && copies !== undefined) {
        for (const [index, copy] of copies.entries()) {
          const done = ran.get(index);
          const part = done === undefined ? keyOf(copy, touched) : ranFinderKey(done, touched);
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
      if (opaque === undefined && fontOperations.has(request.op)) {
        const font = fontPart(copies?.[1]);
        if (font === undefined) {
          opaque = 'no font';
        } else {
          parts.push(font);
        }
      }
      if (opaque === undefined && !touched.every((value) => intact(value))) {
        // Reading a finder's log reads the arrays its clauses keep: a value named by identity must still be as named.
        opaque = 'identified value changed';
      }
      // The library runs with what was keyed: the copies when the call is keyed, and in any case the finder a callback
      // already ran on, never a second run of the callback.
      const resolved = request.resolved as unknown[];
      if (opaque === undefined && copies !== undefined) {
        for (const [index, copy] of copies.entries()) {
          resolved[index] = copy;
        }
      } else {
        for (const index of ran.keys()) {
          resolved[index] = copies?.[index];
        }
      }
      logsRead = undefined;
      if (opaque !== undefined) {
        releaseLogs(read);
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
      // A keyed call runs with the copies, unless it is a hit.
      handing.handed = true;
      /** Runs the operation with the copies: what was made for them is the library's from then on. */
      if (pending) {
        // A callback the tier cannot describe up front: the library's step keys the rest once it ran.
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
        retake(touched);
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
        retake(touched);
        return result;
      }
      if (request.effect === 'mutates') {
        if (frame.parents.size > 0) {
          derived.set(key, new Set(frame.parents));
        }
        const result = request.compute();
        retake(touched);
        // The receiver changed: it takes this call's identity, and a new value it returned derives from it.
        if (receiver !== undefined) {
          identify(receiver, key);
        }
        if (result !== receiver) {
          assign(result, `${key}>`);
        }
        return result;
      }
      handing.handed = !entries.has(key);
      const result = keyed(
        {
          key,
          parents: frame.parents,
          deterministicErrors: request.deterministicErrors,
        },
        request,
      );
      retake(touched);
      return result;
    } finally {
      logsRead = undefined;
      if (!handing.handed) {
        frame.created.push(...argumentsMade);
      }
    }
  };

  const cache: OperationCache = {
    operation<T>(request: OperationRequest<T>): T {
      if (!active) {
        return request.compute();
      }
      // One frame per operation: a step belongs to the innermost one.
      const frame: Frame = { partial: '', pending: false, parents: new Set(), created: [], touched: [] };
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
      const touched: AnyObject[] = [];
      // User code ran inside the operation (a radius function, a finder predicate): what the operation's key names
      // by identity must be unchanged.
      let opaque = frame.touched.every((value) => intact(value)) ? undefined : 'identified value changed';
      const values = opaque === undefined ? request.values() : undefined;
      const parts: string[] = [];
      if (opaque === undefined && values === undefined) {
        opaque = 'selection not in receiver';
      }
      // A seam without the proof reads step values once into copies (see `stepKey`): only keyed, then deleted.
      made = frame.created;
      const read: AnyObject[] = [];
      logsRead = read;
      try {
        for (const value of values ?? []) {
          const part = stepKey(value, touched);
          if (typeof part !== 'string') {
            opaque = part === callbackArgument ? 'function' : reason;
            break;
          }
          parts.push(part);
        }
      } finally {
        made = [];
        logsRead = undefined;
      }
      if (opaque !== undefined) {
        releaseLogs(read);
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
        takeSnapshot(element);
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
