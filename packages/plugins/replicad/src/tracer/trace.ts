/**
 * The trace of a Replicad build (charter W31; D33 as ruled at G2, ruling 10).
 *
 * The build is the untraced run: meshes, exports and the table come from it. The trace runs the rewritten bundle's
 * `main` with every numeric parameter a traced scalar, against the operation tier the build just filled, through the
 * tracer cache: an `OperationCache` in front of the tier that resolves scalars at the library's seam (`resolve`),
 * makes evaluated-geometry reads opaque (`read`), records the operation stream with its scalar arguments and hands the
 * tier the resolved arguments. The tier is in replay mode, so the trace runs no cacheable operation: every shape comes
 * from an entry the build kept. A replay that asks for an operation the build did not run ends `trace-diverged`; one
 * the tier cannot answer otherwise ends `parity-unavailable`; either way no parameter is better than `structural`.
 *
 * A fully answered replay has the build's operation stream with the same resolved arguments and finder selections,
 * so the build's geometry is the trace's (I11). From the replay the trace reports a level and a reason for every
 * parameter, compiles pose programs (instance transforms written by `translate` and `rotate`, including a rotation
 * by a parameter) and measures its own time.
 *
 * @internal
 */
import type * as ReplicadModule from 'replicad';
import type { OperationCache, OperationRequest, ResolveSite } from 'replicad';
import { validateScalarGuards, validateScalarProgram } from '@taucad/scalar-core';
import type {
  ScalarGuard,
  ScalarName,
  ScalarLevel,
  ScalarProgram,
  ScalarReason,
  ScalarSlot,
  ScalarStructural,
} from '@taucad/scalar-core';
import {
  Scalar,
  createScalarTracer,
  isKernelObject,
  isScalar,
  nodeOf,
  observeKernelAnswers,
  observeScalarLeaks,
  scalarRuntime,
  scalarRuntimeGlobal,
} from '@taucad/scalar-core/tracer';
import type { KernelAnswer, ScalarNode, ScalarSite, ScalarTraceReport, ScalarTracer } from '@taucad/scalar-core/tracer';
import { ReplayRefusal } from '#live-tier/operation-tier.js';
import type { OperationTier, ReplayOutcome, ReplayRefusalReason } from '#live-tier/operation-tier.js';
import { liftStream, reachOf } from '#parametric/lift-operations.js';
import type { AskedEdge, ReplicadLiftStream, TracedClause, TracedOperation } from '#parametric/lift-operations.js';
import { judgeAnswer } from '#tracer/library-answers.js';
import { createOriginLedger, libraryObjectsIn, partsOf } from '#tracer/object-origins.js';
import type { OriginLedger, Origins } from '#tracer/object-origins.js';
import { redefinedBuiltIn } from '#tracer/rewrite/scalar-rewrite.js';
import type { TraceRewriteGap } from '#tracer/source-transform.js';

type ReplicadLibrary = typeof ReplicadModule;

/** Operations whose arguments only place their receiver: a rigid transform of the shape. */
const transformOps = new Set([
  'Shape.translate',
  'Shape.translateX',
  'Shape.translateY',
  'Shape.translateZ',
  'Shape.rotate',
]);

/** Operations whose callback selects faces or edges with a finder the lift may certify. */
const finderOps = new Set(['Shape.shell', 'Shape.fillet']);

/** Reasons in the order one is reported when a parameter has several (the first explains the most). */
const reasonOrder: readonly ScalarReason[] = [
  'opted-out',
  'escape',
  'geometry-read',
  'count',
  'equality',
  'rounding',
  'unstable-structure',
  'toggle',
  'text',
];

/** A 4 by 3 transform as the table writes it: x axis, y axis, z axis, translation. */
type Transform = ReadonlyArray<Scalar | number>;

/** One argument resolved at the seam, and the parameters it carried. @internal */
export type SeamUse = {
  readonly site: ResolveSite;
  readonly parameters: ReadonlySet<number>;
  /** The argument as the script gave it; undefined for what a callback returned. */
  readonly value?: unknown;
};

/** A test of a scalar at a rewritten site: which parameters it involved. */
type TestUse = {
  readonly site: number;
  readonly kind: string;
  readonly parameters: ReadonlySet<number>;
};

/** A pose program: the outputs write instance transform components. @internal */
export type ReplicadPoseProgram = {
  readonly program: ScalarProgram;
  /** Parameter pointer of each program slot, in slot order. */
  readonly slots: readonly string[];
  readonly outputs: ReadonlyArray<{
    readonly reg: number;
    readonly instance: number;
    readonly component: number;
  }>;
  readonly guards: readonly ScalarGuard[];
  readonly names: readonly ScalarName[];
};

/** An escape with the author's source site. @internal */
export type ReplicadTraceEscape = {
  readonly category: string;
  readonly detail: string;
  /** `path:line:column` of the rewritten site, or undefined when no site saw the scalar. */
  readonly site?: string;
  readonly pointers: readonly string[];
};

/** What one trace found. @internal */
export type ReplicadTrace = {
  /** `answered`: every operation came from the tier and the stream equals the build's (I11). */
  readonly outcome: 'answered' | ReplayRefusalReason;
  readonly detail?: string;
  /** Wall time of the replay (running `main` against the tier and analysing it), in milliseconds. */
  readonly replayTime: number;
  readonly replay?: Omit<ReplayOutcome, 'refusal'>;
  /** Every numeric parameter, program slots first in slot order. */
  readonly slots: readonly ScalarSlot[];
  /** Booleans, text and every other non-numeric parameter. */
  readonly structural: readonly ScalarStructural[];
  readonly pose?: ReplicadPoseProgram;
  readonly escapes: readonly ReplicadTraceEscape[];
  /** The replay's operations as the lift reads them, when every one was answered (W33). */
  readonly stream?: ReplicadLiftStream;
  /** Instances in delivered order (shapes `main` returned). */
  readonly instances: number;
  readonly report?: ScalarTraceReport;
  /** Every argument with a parameter in it, for the units of the parameters. */
  readonly uses?: readonly SeamUse[];
  /** The shapes the replay delivered (aliases of the build's entries), for parity checks. */
  readonly delivered?: readonly unknown[];
};

/** Input of `traceReplicadBuild`. @internal */
export type ReplicadTraceInput = {
  readonly library: ReplicadLibrary;
  readonly tier: OperationTier;
  /** Exports of the rewritten bundle, executed by `executeTracedModule`. */
  readonly module: unknown;
  /** The parameters the build ran with. */
  readonly parameters: Readonly<Record<string, unknown>>;
  /** The rewrite's site table for the bundle. */
  readonly sites: readonly ScalarSite[];
  /** What the rewrite left as it was; a gap that leaks leaves no parameter better than structural. */
  readonly gaps?: readonly TraceRewriteGap[];
  /** What `executeTracedModule` says the module scope did out of the trace's sight. */
  readonly leaks: readonly string[];
  /** `main`'s first argument when it takes two (the registered `replicad` module). */
  readonly firstArg?: unknown;
};

const now = (): number => globalThis.performance.now();

const formatSite = (site: ScalarSite | undefined): string | undefined =>
  site === undefined ? undefined : `${site.path}:${String(site.line)}:${String(site.column)}`;

const isPlainObject = (value: unknown): boolean => {
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
};

/** Parameters carried by scalars inside a value (arrays and plain objects, as the seam resolves them). */
const parametersIn = (value: unknown, into: Set<number>, depth = 0): Set<number> => {
  const traced = nodeOf(value);
  if (traced) {
    for (const index of traced.parameters) {
      into.add(index);
    }
    return into;
  }
  if (depth > 6 || value === null || typeof value !== 'object') {
    return into;
  }
  if (Array.isArray(value)) {
    for (const item of value as unknown[]) {
      parametersIn(item, into, depth + 1);
    }
  } else if (isPlainObject(value)) {
    for (const item of Object.values(value)) {
      parametersIn(item, into, depth + 1);
    }
  }
  return into;
};

/** The scalars a value holds, in arrays and plain objects. */
const scalarsIn = (value: unknown, depth = 0): Scalar[] =>
  value instanceof Scalar
    ? [value]
    : depth > 6 || typeof value !== 'object' || value === null || !(Array.isArray(value) || isPlainObject(value))
      ? []
      : Object.values(value).flatMap((item) => scalarsIn(item, depth + 1));

/** How many functions a value holds, as the seam looks for them. */
const functionsIn = (value: unknown, depth = 0): number =>
  typeof value === 'function'
    ? 1
    : depth > 6 || typeof value !== 'object' || value === null || !(Array.isArray(value) || isPlainObject(value))
      ? 0
      : Object.values(value).reduce((sum: number, item) => sum + functionsIn(item, depth + 1), 0);

/** A value as it is now: a script may change an array or a plain object after it gave it to an operation. */
const snapshotOf = (value: unknown, depth = 0): unknown => {
  if (typeof value !== 'object' || value === null || isScalar(value) || depth > 6) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item: unknown) => snapshotOf(item, depth + 1));
  }
  return isPlainObject(value)
    ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, snapshotOf(item, depth + 1)]))
    : value;
};

/**
 * The scalar runtime with its tests observed, so a structural reason can name the site that caused it. Every helper
 * behaves exactly as the runtime's.
 */
const observedRuntime = (uses: TestUse[], calls: { site: number }): typeof scalarRuntime => {
  /** The same helper, with the call that runs now noted. */
  const during = <F extends (...values: never[]) => unknown>(helper: F): F =>
    ((...values: never[]) => {
      const outer = calls.site;
      calls.site = Number((values as readonly unknown[])[2] ?? -1);
      try {
        return helper(...values);
      } finally {
        calls.site = outer;
      }
    }) as F;
  const observe = <F extends (...values: never[]) => unknown>(kind: string, helper: F, siteIndex: number): F =>
    ((...values: never[]) => {
      const list: readonly unknown[] = values;
      const parameters = new Set<number>();
      for (const [index, value] of list.entries()) {
        if (index !== siteIndex && value instanceof Scalar) {
          parametersIn(value, parameters);
        }
      }
      if (parameters.size > 0) {
        uses.push({ site: Number(list[siteIndex] ?? -1), kind, parameters });
      }
      return helper(...values);
    }) as F;
  const runtime = scalarRuntime;
  return {
    ...runtime,
    lt: observe('compare', runtime.lt, 2),
    le: observe('compare', runtime.le, 2),
    gt: observe('compare', runtime.gt, 2),
    ge: observe('compare', runtime.ge, 2),
    seq: observe('equality', runtime.seq, 2),
    sne: observe('equality', runtime.sne, 2),
    eq: observe('equality', runtime.eq, 2),
    ne: observe('equality', runtime.ne, 2),
    tv: observe('truthiness', runtime.tv, 1),
    not: observe('truthiness', runtime.not, 1),
    disc: observe('equality', runtime.disc, 1),
    str: observe('escape', runtime.str, 1),
    key: observe('escape', runtime.key, 1),
    bit: observe('escape', runtime.bit, 3),
    call: during(runtime.call),
    method: during(runtime.method),
  };
};

/**
 * Install the scalar runtime under its global name while `run` executes, then restore what was there.
 * @param runtime - The runtime to install.
 * @param run - Code that runs rewritten modules.
 * @returns What `run` returned.
 */
const withRuntime = async <T>(runtime: typeof scalarRuntime, run: () => Promise<T>): Promise<T> => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, scalarRuntimeGlobal);
  Object.defineProperty(globalThis, scalarRuntimeGlobal, {
    value: runtime,
    configurable: true,
    writable: false,
  });
  try {
    return await run();
  } finally {
    if (previous) {
      Object.defineProperty(globalThis, scalarRuntimeGlobal, previous);
    } else {
      Reflect.deleteProperty(globalThis, scalarRuntimeGlobal);
    }
  }
};

/**
 * Execute the rewritten bundle with the scalar runtime installed. Its module scope runs under a cache that refuses
 * every operation that is not a builder step or an alias: the build ran module scope outside the tier, so no entry can
 * answer it, and the trace may not run a cacheable operation.
 * @param library - The Replicad library.
 * @param execute - Executes the rewritten bundle.
 * @returns What `execute` returned and what the trace could not follow in it, or the refusal its module scope met.
 * @internal
 */
export const executeTracedModule = async <T>(
  library: ReplicadLibrary,
  execute: () => Promise<T>,
): Promise<{ readonly value: T; readonly leaks: readonly string[] } | { readonly refusal: ReplayRefusal }> => {
  let refusal: ReplayRefusal | undefined;
  const moduleScope: OperationCache = {
    operation<R>(request: OperationRequest<R>): R {
      if (request.effect === 'mutates' || request.effect === 'alias' || request.returnsBuilder === true) {
        return request.compute();
      }
      refusal ??= new ReplayRefusal('parity-unavailable', `${request.op} runs at module scope, outside the tier`);
      throw refusal;
    },
    step: (request) => request.compute(),
    elements() {
      // Nothing is keyed at module scope.
    },
  };
  const leaks = new Set<string>();
  const stop = observeScalarLeaks((detail) => leaks.add(detail));
  // No parameter exists yet, so only what gives access to raw objects matters.
  const stopAnswers = observeKernelAnswers(library, (event) => {
    if (judgeAnswer(event, () => false) === 'leaks') {
      leaks.add(`${String(event.member)} gives the script an object the trace cannot follow`);
    }
  });
  const previous = library.setOperationCache(moduleScope);
  try {
    const value = await withRuntime(scalarRuntime, execute);
    return refusal === undefined ? { value, leaks: [...leaks] } : { refusal };
  } catch (error) {
    if (refusal !== undefined || error instanceof ReplayRefusal) {
      return { refusal: refusal ?? (error as ReplayRefusal) };
    }
    throw error;
  } finally {
    stop();
    stopAnswers();
    library.setOperationCache(previous);
  }
};

/** What a read of the middle of the edge a callback is asked about is named: a lift may know where that is. */
const middle = 'middle';

/**
 * Whether a value comes from the middle of the edge a callback is asked about, and from that of no other: a script may
 * keep one from an edge asked about before, and a lift would put this edge's in its place.
 * @param value - The value.
 * @param own - The numbers read from the middle of this edge.
 */
const isOfMiddle = (value: ScalarNode, own: ReadonlySet<unknown>): boolean => {
  let isFound = false;
  const pending: Array<ScalarNode | number> = [value];
  const seen = new Set<unknown>();
  for (const item of pending) {
    if (typeof item === 'object' && !seen.has(item)) {
      seen.add(item);
      if (item.op === 'read' && String(item.label).startsWith(`${middle}.`)) {
        if (!own.has(item)) {
          return false;
        }
        isFound = true;
      }
      pending.push(...item.operands);
    }
  }
  return isFound;
};

/** The edges a finder asks a callback about, while it does. */
type Asking = {
  /** Note what a callback is given; an edge is asked about until `answer`. */
  readonly ask: (element: unknown) => void;
  /** Note what the callback returned. */
  readonly answer: (returned: unknown) => void;
  /** Note a point a callback reads: the middle of `receiver` when that is the edge it is asked about. */
  readonly place: (receiver: unknown, point: unknown) => void;
  /** Whether an object is that middle. */
  readonly isMiddle: (value: unknown) => boolean;
  /** Note a coordinate read from it. */
  readonly own: (coordinate: unknown) => void;
  /** Hold a test of that middle for the lift. */
  readonly hold: (value: ScalarNode, record: () => void) => boolean;
  /** The edges asked about since, when the lift may answer for all of them; otherwise every test is recorded. */
  readonly settle: (isCovered: boolean) => AskedEdge[] | undefined;
};

const createAsking = (
  library: Pick<ReplicadLibrary, 'bypassOperationCache'>,
  tracer: Pick<ScalarTracer, 'unwrap'>,
): Asking => {
  let edges: AskedEdge[] = [];
  let records: Array<() => void> = [];
  /** The edge asked about now; `middles` holds its middle, as the script got it, and the numbers read from that. */
  let current: { readonly element: unknown; readonly edge: AskedEdge; readonly middles: Set<unknown> } | undefined;
  return {
    ask(element) {
      const edge = { tests: [] };
      edges.push(edge);
      current = { element: tracer.unwrap(element), edge, middles: new Set() };
    },
    answer(returned) {
      if (current && typeof returned === 'boolean') {
        current.edge.kept = returned;
      }
      current = undefined;
    },
    place(receiver, point) {
      if (!current || tracer.unwrap(receiver) !== current.element) {
        return;
      }
      const { x, y, z } = library.bypassOperationCache(() => {
        const own = point as Readonly<Record<'x' | 'y' | 'z', number>>;
        return { x: own.x, y: own.y, z: own.z };
      });
      current.edge.point = [x, y, z];
      current.middles.add(point);
    },
    isMiddle: (value) => current?.middles.has(value) === true,
    own(coordinate) {
      current?.middles.add(nodeOf(coordinate));
    },
    hold(value, record) {
      if (!current || !isOfMiddle(value, current.middles)) {
        return false;
      }
      current.edge.tests.push(value);
      records.push(record);
      return true;
    },
    settle(isCovered) {
      const asked = edges;
      const isKnown = isCovered && asked.length > 0 && asked.every(({ point, kept }) => point && kept !== undefined);
      if (!isKnown) {
        for (const record of records) {
          record();
        }
      }
      edges = [];
      records = [];
      current = undefined;
      return isKnown ? asked : undefined;
    },
  };
};

/** The tracer cache: the seam's hooks on a scalar tracer, in front of the tier's cache. */
const createTracerCache = (
  tier: OperationTier,
  tracer: ScalarTracer,
  how: Pick<OriginLedger, 'recordOrigin'> & {
    /** Whether the call of the script that runs now hands over one callback, which keeps nothing. */
    readonly isQuiet: () => boolean;
    readonly asking: () => Pick<Asking, 'place' | 'isMiddle' | 'own'>;
    /** Told when no operation runs any more. */
    readonly onSettled: (operation: TracedOperation) => void;
  },
): {
  readonly cache: OperationCache;
  /** The operations that run now, outermost first. */
  readonly running: readonly TracedOperation[];
  /** Whether a value is an element, or a list of them, the library reported reading. */
  readonly isListed: (value: WeakKey) => boolean;
  /** Whether an operation on `receiver` recorded this answer. Each answers for one: the next is another call's. */
  readonly takeRecorded: (answer: unknown, receiver: unknown) => boolean;
  readonly operations: TracedOperation[];
  readonly uses: SeamUse[];
  /** Finder clauses resolved outside an operation. */
  readonly looseClauses: TracedClause[];
  /** Shapes whose faces or edges user code read. */
  readonly elementOwners: Set<unknown>;
} => {
  const operations: TracedOperation[] = [];
  const uses: SeamUse[] = [];
  const looseClauses: TracedClause[] = [];
  const elementOwners = new Set<unknown>();
  const lists = new WeakSet();
  const recorded = new Map<unknown, TracedOperation>();
  const running: TracedOperation[] = [];
  /** Where on an edge the script asks for a point, while it does. */
  let position: unknown;
  /** The same callback, counting the filters of the finder it returns: a lift certifies only clauses it saw. */
  const counted =
    (record: TracedOperation, callback: (...values: unknown[]) => unknown) =>
    (...values: unknown[]): unknown => {
      const returned = callback(...values);
      const filters =
        returned === values[0] && returned !== null && typeof returned === 'object' && 'filters' in returned
          ? returned.filters
          : undefined;
      record.filters = Array.isArray(filters) ? filters.length : undefined;
      return returned;
    };
  const cache: OperationCache = {
    operation<T>(request: OperationRequest<T>): T {
      const record: TracedOperation = {
        op: request.op,
        receiver: request.receiver,
        args: request.args.map((argument) => snapshotOf(argument)),
        clauses: [],
        returned: new Set(),
        handed: [],
        isQuiet: running.length === 0 && how.isQuiet() && functionsIn(request.resolved) === 1,
      };
      operations.push(record);
      // The library and the tier share this array, so the counting callback replaces the argument in place.
      const shared = request.resolved as unknown[];
      for (const [index, argument] of shared.entries()) {
        if (typeof argument === 'function' && finderOps.has(request.op)) {
          shared[index] = counted(record, argument as (...values: unknown[]) => unknown);
        }
      }
      // The tier keys what the implementation runs with: the resolved arguments.
      const resolved = new Proxy(request, {
        get: (target, property) =>
          property === 'args' ? target.resolved : (Reflect.get(target, property, target) as unknown),
      });
      running.push(record);
      try {
        const result = tier.cache.operation(resolved);
        record.result = result;
        recorded.set(result, record);
        const isInPlace = result === record.receiver || record.op.startsWith('set:');
        if (isInPlace && isKernelObject(record.receiver)) {
          how.recordOrigin(record.receiver, 'used', record.args);
        } else if (isKernelObject(result)) {
          how.recordOrigin(result, 'given', [record.receiver, record.args]);
        }
        return result;
      } finally {
        running.pop();
        if (running.length === 0) {
          how.onSettled(record);
        }
      }
    },
    step: (request) => tier.cache.step(request),
    elements: (...parameters) => {
      if (running.length === 0) {
        elementOwners.add(parameters[0]);
        lists.add(parameters[2]);
        for (const element of parameters[2]) {
          lists.add(element);
        }
      }
      tier.cache.elements(...parameters);
    },
    resolve(value, site) {
      if (site.op.startsWith('Finder.')) {
        const clauses = running.at(-1)?.clauses ?? looseClauses;
        if (site.index === 0) {
          clauses.push({ op: site.op, args: [snapshotOf(value)] });
        } else {
          clauses.at(-1)?.args.push(snapshotOf(value));
        }
      }
      if (site.op === 'Shape.pointAt') {
        position = value;
      }
      const parameters = parametersIn(value, new Set());
      if (parameters.size > 0) {
        uses.push({ site, parameters, value: snapshotOf(value) });
      }
      return tracer.resolve(value, site);
    },
    read(op, receiver, value) {
      if (op === 'Shape.pointAt' && position === 0.5) {
        how.asking().place(receiver, value);
      }
      position = undefined;
      const isMiddle = /^get:Vector\.[xyz]$/u.test(op) && how.asking().isMiddle(receiver);
      const answer = tracer.read(value, isMiddle ? `${middle}.${op.at(-1)!}` : op);
      if (isMiddle) {
        how.asking().own(answer);
      }
      return answer;
    },
  };
  return {
    cache,
    operations,
    uses,
    looseClauses,
    elementOwners,
    running,
    isListed: (value) => lists.has(value),
    takeRecorded: (answer, receiver) =>
      tracer.unwrap(recorded.get(answer)?.receiver) === (isKernelObject(receiver) ? receiver : undefined) &&
      recorded.delete(answer),
  };
};

/** What the library answered outside the operations it records, and whose parameters that concerns. */
type AnswerRecord = {
  readonly observe: (event: KernelAnswer) => void;
  readonly origins: Origins;
  /** Record what a callback of the operations that run now learned from the library. */
  readonly learn: (member: string, roots: readonly unknown[]) => void;
  /**
   * Say whether what the callbacks of an operation learned only chose in them, or may have reached the script. When all
   * they learned was how often they were asked, `isHeld` says whether a lift may answer for that.
   */
  readonly settle: (operation: TracedOperation, isHeld: (isAll: boolean) => boolean) => void;
  /** Answers a parameter may change, with the values they were asked of. */
  readonly escapes: ReadonlyArray<Readonly<{ member: string; roots: readonly unknown[] }>>;
  /** Values of calls the library may refuse at other parameters. */
  readonly asked: readonly unknown[];
};

/** Whether a value is an object the library did not make. */
const isScriptObject = (value: unknown): boolean =>
  typeof value === 'object' && value !== null && !isScalar(value) && !isKernelObject(value);

/** Members that never fail, whatever they are asked of. */
const total = new Set(['clone', 'delete']);

/**
 * Judge and record every answer of the library.
 * @param tracer - The trace's tracer.
 * @param ledger - Where origins are written.
 * @param cache - What the tracer cache recorded so far.
 * @returns The observer for `observeKernelAnswers`, and what it found.
 * @internal
 */
export const recordAnswers = (
  tracer: ScalarTracer,
  { origins, recordOrigin }: OriginLedger,
  {
    operations,
    running,
    isListed,
    takeRecorded,
  }: Pick<ReturnType<typeof createTracerCache>, 'operations' | 'running' | 'isListed' | 'takeRecorded'>,
): AnswerRecord => {
  const escapes: Array<{ member: string; roots: readonly unknown[] }> = [];
  const asked: unknown[] = [];
  /** What callbacks of the operations that run now learned. */
  const learned: Array<{ member: string; roots: readonly unknown[] }> = [];
  const learn = (member: string, roots: readonly unknown[]): void => {
    learned.push({
      member,
      roots: [...roots, ...running.flatMap((operation) => partsOf([operation.receiver, operation.args]))],
    });
  };
  return {
    learn,
    settle({ isQuiet, result }, isHeld) {
      const found = learned.splice(0);
      const isKept = isQuiet !== true || result === undefined;
      if (isHeld(!isKept && found.every(({ member }) => member === 'when'))) {
        return;
      }
      if (isKept) {
        // The callback may have kept it, or thrown for it.
        escapes.push(...found);
      } else {
        // It stays in the operation: no better than what the operation, which has no rule for it, leaves its parameters.
        asked.push(...found.flatMap(({ roots }) => roots));
      }
    },
    origins,
    escapes,
    asked,
    observe(event) {
      const { kind, answer } = event;
      const member = String(event.member);
      // An object `read` wrapped stands for the library's own.
      const [receiver, ...values] = tracer.unwrap([event.receiver, ...event.values]) as unknown[];
      // A script may change a list after it gave it: its parts are read now.
      const roots = partsOf([receiver, values]);
      for (const object of libraryObjectsIn(roots)) {
        recordOrigin(object, 'used', []);
      }
      const verdict = judgeAnswer(event, isListed);
      if (verdict === 'leaks') {
        tracer.leak(`${member} gives the script an object the trace cannot follow`);
        return;
      }
      if (verdict === 'escapes') {
        if (running.length === 0) {
          escapes.push({ member, roots });
        } else {
          learn(member, roots);
        }
      }
      const isSetter = ({ op, receiver: target }: TracedOperation): boolean =>
        target === receiver && op.startsWith('set:') && op.endsWith(`.${member}`);
      if (
        kind === 'write' &&
        values.some((value) => isScriptObject(value)) &&
        !operations.some((operation) => isSetter(operation))
      ) {
        tracer.leak(`${member} of an object of the library holds one of the script`);
      }
      const given = tracer.unwrap(answer);
      if (kind === 'test' || (isKernelObject(given) && takeRecorded(given, receiver))) {
        return;
      }
      const objects = libraryObjectsIn(given);
      for (const object of objects) {
        recordOrigin(object, 'given', roots);
      }
      if (isKernelObject(receiver)) {
        // A call or a write may have changed it, and what it gave may be a part of it that the script changes later.
        recordOrigin(receiver, 'used', [kind === 'read' ? [] : roots, objects]);
      }
      const isHeld = kind === 'read' && isKernelObject(event.receiver) && Object.hasOwn(event.receiver, event.member);
      if (running.length === 0 && !isHeld && !total.has(member)) {
        asked.push(...roots);
      }
    },
  };
};

/** The shapes `main` delivered, in order: an array of shapes or shape configurations, a model, or one shape. */
const deliveredShapes = (value: unknown): unknown[] => {
  const unwrap = (entry: unknown): unknown =>
    entry !== null && typeof entry === 'object' && !Array.isArray(entry) && 'shape' in entry
      ? (entry as { shape: unknown }).shape
      : entry;
  if (Array.isArray(value)) {
    return value.map((entry) => unwrap(entry));
  }
  if (value !== null && typeof value === 'object' && 'shapes' in value && Array.isArray(value.shapes)) {
    return (value.shapes as unknown[]).map((entry) => unwrap(entry));
  }
  return value === undefined ? [] : [unwrap(value)];
};

// ------------------------------------------------------------------ transforms

const helpers = scalarRuntime;
type Value = Scalar | number;
const add = (a: Value, b: Value): Value => helpers.add(a, b) as Value;
const sub = (a: Value, b: Value): Value => helpers.sub(a, b) as Value;
const mul = (a: Value, b: Value): Value => helpers.mul(a, b) as Value;
const div = (a: Value, b: Value): Value => helpers.div(a, b) as Value;
const sin = (a: Value): Value => (helpers.math['sin'] as (value: Value) => Value)(a);
const cos = (a: Value): Value => (helpers.math['cos'] as (value: Value) => Value)(a);
const sqrt = (a: Value): Value => (helpers.math['sqrt'] as (value: Value) => Value)(a);
const valueOf = (a: Value): number => nodeOf(a)?.value ?? (a as number);

const identity: Transform = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];

/** `a` after `b`: apply `b` first. */
const compose = (a: Transform, b: Transform): Transform => {
  const out: Value[] = [];
  for (let column = 0; column < 3; column++) {
    for (let row = 0; row < 3; row++) {
      let sum: Value = 0;
      for (let k = 0; k < 3; k++) {
        sum = add(sum, mul(a[k * 3 + row]!, b[column * 3 + k]!));
      }
      out.push(sum);
    }
  }
  for (let row = 0; row < 3; row++) {
    let sum: Value = a[9 + row]!;
    for (let k = 0; k < 3; k++) {
      sum = add(sum, mul(a[k * 3 + row]!, b[9 + k]!));
    }
    out.push(sum);
  }
  return out;
};

/** Inverse of a rigid transform at its values (rotation transposed). */
const inverseAt = (transform: Transform): Transform => {
  const m = transform.map((value) => valueOf(value));
  const r = (row: number, column: number): number => m[column * 3 + row]!;
  const out: number[] = [];
  for (let column = 0; column < 3; column++) {
    for (let row = 0; row < 3; row++) {
      out.push(r(column, row));
    }
  }
  for (let row = 0; row < 3; row++) {
    out.push(-(r(0, row) * m[9]! + r(1, row) * m[10]! + r(2, row) * m[11]!));
  }
  return out;
};

/** A point or direction argument as three values, or undefined when it is not one. */
const triple = (library: ReplicadLibrary, value: unknown, fallback: readonly number[]): Value[] | undefined => {
  if (value === undefined) {
    return [...fallback];
  }
  if (Array.isArray(value)) {
    const items = value as unknown[];
    if (items.length < 2 || items.length > 3) {
      return undefined;
    }
    const out = items.map((item) => (typeof item === 'number' || item instanceof Scalar ? item : undefined));
    if (out.includes(undefined)) {
      return undefined;
    }
    return [...(out as Value[]), ...(items.length === 2 ? [0] : [])];
  }
  if (value instanceof library.Vector) {
    return library.bypassOperationCache(() => [value.x, value.y, value.z]);
  }
  return undefined;
};

/**
 * The transform one traced operation applies to its receiver, in its traced arguments.
 * @returns The transform, or undefined when the arguments are not understood.
 */
const transformOf = (library: ReplicadLibrary, operation: TracedOperation): Transform | undefined => {
  const { args } = operation;
  const scalar = (value: unknown): Value | undefined =>
    typeof value === 'number' || value instanceof Scalar ? value : undefined;
  switch (operation.op) {
    case 'Shape.translate': {
      const vector = args.length >= 2 ? [args[0], args[1], args[2] ?? 0] : triple(library, args[0], [0, 0, 0]);
      const values = vector?.map((value) => scalar(value));
      if (values === undefined || values.includes(undefined)) {
        return undefined;
      }
      return [1, 0, 0, 0, 1, 0, 0, 0, 1, ...(values as Value[])];
    }
    case 'Shape.translateX':
    case 'Shape.translateY':
    case 'Shape.translateZ': {
      const distance = scalar(args[0]);
      if (distance === undefined) {
        return undefined;
      }
      const axis = 'XYZ'.indexOf(operation.op.at(-1)!);
      return [1, 0, 0, 0, 1, 0, 0, 0, 1, ...[0, 1, 2].map((index) => (index === axis ? distance : 0))];
    }
    case 'Shape.rotate': {
      const angle = scalar(args[0] ?? 0);
      const position = triple(library, args[1], [0, 0, 0]);
      const direction = triple(library, args[2], [0, 0, 1]);
      if (angle === undefined || position === undefined || direction === undefined) {
        return undefined;
      }
      const [dx, dy, dz] = direction as [Value, Value, Value];
      const length = sqrt(add(add(mul(dx, dx), mul(dy, dy)), mul(dz, dz)));
      const [x, y, z] = [div(dx, length), div(dy, length), div(dz, length)];
      const radians = mul(angle, Math.PI / 180);
      const c = cos(radians);
      const s = sin(radians);
      const t = sub(1, c);
      // Rodrigues, column by column (x axis image, y axis image, z axis image).
      const rotation: Value[] = [
        add(c, mul(mul(x, x), t)),
        add(mul(mul(y, x), t), mul(z, s)),
        sub(mul(mul(z, x), t), mul(y, s)),
        sub(mul(mul(x, y), t), mul(z, s)),
        add(c, mul(mul(y, y), t)),
        add(mul(mul(z, y), t), mul(x, s)),
        add(mul(mul(x, z), t), mul(y, s)),
        sub(mul(mul(y, z), t), mul(x, s)),
        add(c, mul(mul(z, z), t)),
      ];
      const [px, py, pz] = position as [Value, Value, Value];
      // About a point: p + R (q - p), so the translation is p - R p.
      const translation = [0, 1, 2].map((row) =>
        sub(
          [px, py, pz][row]!,
          add(add(mul(rotation[row]!, px), mul(rotation[3 + row]!, py)), mul(rotation[6 + row]!, pz)),
        ),
      );
      return [...rotation, ...translation];
    }
    default: {
      return undefined;
    }
  }
};

// ------------------------------------------------------------------ levels

type Analysis = {
  readonly slots: ScalarSlot[];
  readonly pose?: ReplicadPoseProgram;
  /** Shapes the pose program places, and the transforms it writes for each. */
  readonly posed: ReadonlyMap<unknown, ReadonlySet<TracedOperation>>;
};

/** Levels, reasons and pose programs from an answered replay. */
// oxlint-disable-next-line max-lines-per-function, complexity -- one pass over the parameters, in contract order.
const analyse = (
  input: Readonly<{
    library: ReplicadLibrary;
    tracer: ScalarTracer;
    report: ScalarTraceReport;
    operations: readonly TracedOperation[];
    uses: readonly SeamUse[];
    tests: readonly TestUse[];
    sites: readonly ScalarSite[];
    delivered: readonly unknown[];
  }>,
): Analysis => {
  const { library, tracer, report, operations, uses, tests, sites, delivered } = input;
  const { parameters } = report;
  const producer = new Map<unknown, TracedOperation>();
  const consumers = new Map<unknown, TracedOperation[]>();
  for (const operation of operations) {
    if (operation.result !== null && typeof operation.result === 'object') {
      producer.set(operation.result, operation);
    }
    const inputs = [
      operation.receiver,
      ...operation.args.flatMap((argument): readonly unknown[] => (Array.isArray(argument) ? argument : [argument])),
    ];
    for (const value of inputs) {
      if (value !== null && typeof value === 'object') {
        const list = consumers.get(value) ?? [];
        list.push(operation);
        consumers.set(value, list);
      }
    }
  }
  const deliveredSet = new Set(delivered);

  /** Whether a transform's result reaches a delivered shape through transforms of it alone. */
  const reachesDelivered = (operation: TracedOperation): boolean => {
    let value = operation.result;
    for (let guard = 0; guard < 10_000; guard++) {
      const next = consumers.get(value) ?? [];
      if (next.length === 0) {
        return deliveredSet.has(value);
      }
      if (next.length !== 1 || !transformOps.has(next[0]!.op) || next[0]!.receiver !== value) {
        return false;
      }
      value = next[0]!.result;
    }
    return false;
  };

  // Each delivered shape's transform chain back to the shape it places.
  const chains = delivered.map(() => new Set<TracedOperation>());
  const instanceTransforms: Array<Transform | undefined> = delivered.map((shape, instance) => {
    let transform: Transform = identity;
    let value = shape;
    for (let guard = 0; guard < 10_000; guard++) {
      const operation = producer.get(value);
      if (operation === undefined || !transformOps.has(operation.op)) {
        return transform;
      }
      const step = transformOf(library, operation);
      if (step === undefined) {
        return undefined;
      }
      transform = compose(transform, step);
      chains[instance]!.add(operation);
      value = operation.receiver;
    }
    return undefined;
  });

  // A parameter is pose when every seam use places a delivered shape by a transform whose arguments are understood.
  const poseCandidate = parameters.map((parameter, index) => {
    if (parameter.kind !== 'number' || !parameter.reached || parameter.reasons.length > 0) {
      return false;
    }
    const mine = uses.filter((use) => use.parameters.has(index));
    if (mine.length === 0 || mine.some((use) => !transformOps.has(use.site.op))) {
      return false;
    }
    return operations
      .filter((operation) => transformOps.has(operation.op) && parametersIn(operation.args, new Set()).has(index))
      .every((operation) => reachesDelivered(operation) && transformOf(library, operation) !== undefined);
  });

  // Pose programs: every instance whose transform depends on a pose parameter writes its 12 components.
  let pose: ReplicadPoseProgram | undefined;
  const poseIndices = new Set(poseCandidate.flatMap((candidate, index) => (candidate ? [index] : [])));
  if (poseIndices.size > 0) {
    const roots: Value[] = [];
    const targets: Array<{ instance: number; component: number }> = [];
    for (const [instance, transform] of instanceTransforms.entries()) {
      if (transform === undefined || !transform.some((value) => value instanceof Scalar)) {
        continue;
      }
      const moved = parametersIn([...transform], new Set());
      if (![...moved].some((index) => poseIndices.has(index))) {
        continue;
      }
      // The table holds the shape as built, so the instance moves by the transform relative to its base value.
      const relative = compose(transform, inverseAt(transform));
      for (const [component, value] of relative.entries()) {
        roots.push(value);
        targets.push({ instance, component });
      }
    }
    const compiled = (() => {
      try {
        const placed = new Set(chains.flatMap((chain) => [...chain].flatMap(({ args }) => args)));
        return tracer.compile({ roots, guards: true, given: scalarsIn([...placed]) });
      } catch {
        // A guard on a value read from evaluated geometry has no program: its parameters are not pose.
        return undefined;
      }
    })();
    if (compiled === undefined || roots.length === 0) {
      poseIndices.clear();
    } else {
      const issues = [
        ...validateScalarProgram(compiled.program, compiled.slots.length),
        ...validateScalarGuards(compiled.guards, compiled.program.ops.length, compiled.slots.length),
      ];
      if (issues.length > 0) {
        poseIndices.clear();
      } else {
        pose = {
          program: compiled.program,
          slots: compiled.slots,
          outputs: targets.map((target, index) => ({
            reg: compiled.registers[index]!,
            ...target,
          })),
          guards: compiled.guards,
          names: compiled.names,
        };
      }
    }
  }

  const testSiteOf = (index: number, kinds: readonly string[], context?: ScalarSite['context']): string | undefined => {
    const use = tests.find(
      (entry) =>
        entry.parameters.has(index) &&
        kinds.includes(entry.kind) &&
        (context === undefined || sites[entry.site]?.context === context),
    );
    return use === undefined ? undefined : formatSite(sites[use.site]);
  };
  const detailOf = (index: number, reason: ScalarReason): string | undefined => {
    const { pointer } = parameters[index]!;
    switch (reason) {
      case 'escape': {
        const escape = report.escapes.find((entry) => entry.pointers.includes(pointer));
        if (escape === undefined) {
          return undefined;
        }
        const where =
          formatSite(sites[escape.site]) ?? testSiteOf(index, ['escape']) ?? testSiteOf(index, ['compare', 'equality']);
        return `${escape.category} (${escape.detail})${where === undefined ? '' : ` at ${where}`}`;
      }
      case 'count': {
        return testSiteOf(index, ['compare', 'truthiness'], 'loop-bound');
      }
      case 'equality': {
        return testSiteOf(index, ['equality', 'truthiness']);
      }
      case 'geometry-read': {
        return 'a value read from evaluated geometry reaches an operation or a test';
      }
      default: {
        return undefined;
      }
    }
  };
  const opsOf = (index: number): string => {
    const names = [...new Set(uses.filter((use) => use.parameters.has(index)).map((use) => use.site.op))];
    return names.slice(0, 4).join(', ') + (names.length > 4 ? ', …' : '');
  };

  const slotOrder = pose?.slots ?? [];
  const slots: ScalarSlot[] = [];
  for (const [index, parameter] of parameters.entries()) {
    if (parameter.kind !== 'number') {
      continue;
    }
    const base = parameter.base as number;
    let level: ScalarLevel;
    let reason: ScalarReason;
    let detail: string | undefined;
    if (parameter.reasons.length > 0) {
      level = 'structural';
      reason = reasonOrder.find((code) => parameter.reasons.includes(code)) ?? parameter.reasons[0]!;
      detail = detailOf(index, reason);
    } else if (parameter.reached) {
      if (poseIndices.has(index)) {
        level = 'pose';
        reason = 'transform-only';
      } else {
        level = 'first-order';
        // D27 (G2 ruling 9): a parameter feeding a finder's arguments has no finder-clause guard yet.
        const finder = uses.find((use) => use.parameters.has(index) && /Finder\./u.test(use.site.op));
        reason = finder === undefined ? 'no-rule' : 'no-guard';
        detail = finder === undefined ? opsOf(index) || undefined : `finder:${finder.site.op}`;
      }
      if (level === 'pose') {
        detail = opsOf(index) || undefined;
      }
    } else {
      level = 'structural';
      reason = 'unused-at-base';
    }
    slots.push({
      name: parameter.pointer.slice(1).replaceAll('/', '.'),
      pointer: parameter.pointer,
      scale: 1,
      base,
      level,
      reason,
      ...(detail === undefined ? {} : { detail }),
    });
  }
  slots.sort((a, b) => {
    const rank = (slot: ScalarSlot): number => {
      const position = slotOrder.indexOf(slot.pointer);
      return position === -1 ? slotOrder.length : position;
    };
    return rank(a) - rank(b);
  });
  const posed = new Map((pose?.outputs ?? []).map(({ instance }) => [delivered[instance], chains[instance]!]));
  return { slots, posed, ...(pose === undefined ? {} : { pose }) };
};

/** Booleans, text and other non-numeric parameters, from the trace or from the raw parameters. */
const structuralOf = (report: ScalarTraceReport): ScalarStructural[] =>
  report.parameters.flatMap((parameter) =>
    parameter.kind === 'number'
      ? []
      : [
          {
            pointer: parameter.pointer,
            reason: parameter.reasons[0] ?? 'toggle',
          },
        ],
  );

/**
 * Every numeric parameter at `structural` with one reason, for a trace that refused or did not run.
 * @param parameters - The build's parameters.
 * @param reason - `trace-diverged`, `parity-unavailable`, `opted-out` or `no-trace`.
 * @param detail - Why, for people and agents.
 * @returns Slots and the non-numeric structural list.
 * @internal
 */
export const untracedLevels = (
  parameters: Readonly<Record<string, unknown>>,
  reason: ScalarReason,
  detail?: string,
): Pick<ReplicadTrace, 'slots' | 'structural'> => {
  const report = createScalarTracer();
  report.parameters(parameters);
  const traced = report.report();
  return {
    slots: traced.parameters.flatMap((parameter) =>
      parameter.kind === 'number'
        ? [
            {
              name: parameter.pointer.slice(1).replaceAll('/', '.'),
              pointer: parameter.pointer,
              scale: 1,
              base: parameter.base as number,
              level: 'structural',
              reason,
              ...(detail === undefined ? {} : { detail }),
            },
          ]
        : [],
    ),
    structural: structuralOf(traced),
  };
};

/**
 * The answer for a build that was not traced: every parameter structural.
 * @param parameters - The build's parameters.
 * @param outcome - Why it was not traced; also every slot's reason.
 * @param detail - What happened.
 * @returns The trace.
 * @internal
 */
export const refused = (
  parameters: Readonly<Record<string, unknown>>,
  outcome: Exclude<ReplicadTrace['outcome'], 'answered'>,
  detail: string,
): ReplicadTrace => ({
  outcome,
  detail,
  replayTime: 0,
  escapes: [],
  instances: 0,
  ...untracedLevels(parameters, outcome, detail),
});

/**
 * Replay a delivered build with traced parameters against its operation tier.
 * @param input - The library, the tier the build filled, the rewritten module and the build's parameters.
 * @returns The trace.
 * @internal
 */
export const traceReplicadBuild = async (input: ReplicadTraceInput): Promise<ReplicadTrace> => {
  const { library, tier, module, parameters, sites } = input;
  const started = now();
  if (!tier.canReplay()) {
    return {
      outcome: 'parity-unavailable',
      detail: 'the operation tier holds no delivered build to replay',
      replayTime: now() - started,
      escapes: [],
      instances: 0,
      ...untracedLevels(parameters, 'parity-unavailable', 'no replayable build'),
    };
  }
  const tracer = createScalarTracer({
    sites,
    onCall: (values) => {
      const operation = running.at(-1);
      if (operation !== undefined) {
        // The operation made them, or took them from what it was given.
        for (const object of libraryObjectsIn(values)) {
          ledger.recordOrigin(object, 'given', [operation.receiver, operation.args]);
        }
        const [first] = values;
        if (typeof first === 'object' && first !== null && 'element' in first) {
          // How often a finder asks is an answer too: a shape has as many edges or faces.
          answers.learn('when', []);
          asking.ask(first.element);
        }
      }
    },
    onTest: (test, record) => asking.hold(test, record),
    onReturn: (returned, value) => {
      asking.answer(value);
      running.at(-1)?.handed?.push(...libraryObjectsIn(tracer.unwrap(value)));
      uses.push({ site: { op: 'callback', index: -1 }, parameters: returned });
      for (const index of returned) {
        running.at(-1)?.returned?.add(index);
      }
    },
  });
  const traced = tracer.parameters({ ...parameters });
  const calls = { site: -1 };
  const isRead = !(input.gaps ?? []).some(({ construct }) => construct === redefinedBuiltIn);
  const ledger = createOriginLedger();
  const { cache, operations, uses, looseClauses, elementOwners, running, isListed, takeRecorded } = createTracerCache(
    tier,
    tracer,
    {
      ...ledger,
      isQuiet: () => isRead && sites[calls.site]?.kind === 'quiet call',
      asking: () => asking,
      onSettled(operation) {
        const asks = operation.clauses.filter(({ op }) => op === 'Finder.when').length;
        answers.settle(operation, (isAll) => {
          operation.asked = asking.settle(isAll && asks === 1 && operation.op === 'Shape.fillet');
          return operation.asked !== undefined;
        });
      },
    },
  );
  const asking = createAsking(library, tracer);
  const answers = recordAnswers(tracer, ledger, { operations, running, isListed, takeRecorded });
  const tests: TestUse[] = [];
  const main =
    module !== null && typeof module === 'object'
      ? ((module as Record<string, unknown>)['default'] ?? (module as Record<string, unknown>)['main'])
      : undefined;

  for (const detail of input.leaks) {
    tracer.leak(detail);
  }
  const stop = observeScalarLeaks((detail) => {
    tracer.leak(detail);
  });
  const stopAnswers = observeKernelAnswers(library, answers.observe);
  tier.beginReplay();
  const previous = library.setOperationCache(cache);
  let value: unknown;
  let thrown: unknown;
  try {
    value = await withRuntime(observedRuntime(tests, calls), async () => {
      if (typeof main !== 'function') {
        return undefined;
      }
      const run = main as (...values: unknown[]) => unknown;
      return run.length >= 2 ? await run(input.firstArg, traced) : await run(traced);
    });
  } catch (error) {
    thrown = error;
  } finally {
    stop();
    stopAnswers();
    library.setOperationCache(previous);
  }
  const replay = tier.endReplay();
  const { refusal, ...counts } = replay;
  if (refusal !== undefined || thrown !== undefined) {
    const reason: ReplayRefusalReason = refusal?.reason ?? 'trace-diverged';
    const detail =
      refusal?.detail ??
      `the traced run threw where the build did not: ${thrown instanceof Error ? thrown.message : String(thrown)}`;
    return {
      outcome: reason,
      detail,
      replayTime: now() - started,
      replay: counts,
      escapes: [],
      instances: 0,
      ...untracedLevels(parameters, reason, detail),
    };
  }

  for (const { leaks, construct, path, line } of input.gaps ?? []) {
    if (leaks) {
      tracer.leak(`${construct} at ${path}:${String(line)}`);
    }
  }
  const count = tracer.report().parameters.length;
  const reach = reachOf({ operations, origins: answers.origins, count });
  for (const { member, roots } of answers.escapes) {
    tracer.leak(`what the library answers to ${member}`, reach.reaching(roots));
  }
  const report = tracer.report();
  const delivered = deliveredShapes(value);
  /** An escape's site: its own, or the rewritten coercion site (template hole, key, bitwise) that saw its scalar. */
  const siteOfEscape = (escape: ScalarTraceReport['escapes'][number]): { site?: string } => {
    const own = formatSite(sites[escape.site]);
    if (own !== undefined) {
      return { site: own };
    }
    const indices = new Set(
      escape.pointers.map((pointer) => report.parameters.findIndex((parameter) => parameter.pointer === pointer)),
    );
    const use = tests.find(
      (entry) => entry.kind === 'escape' && [...entry.parameters].some((index) => indices.has(index)),
    );
    const site = use === undefined ? undefined : formatSite(sites[use.site]);
    return site === undefined ? {} : { site };
  };
  const analysis = analyse({
    library,
    tracer,
    report,
    operations,
    uses,
    tests,
    sites,
    delivered,
  });
  const stream = liftStream({
    operations,
    reach,
    asked: answers.asked,
    looseClauses,
    elementOwners: [...elementOwners],
    delivered,
    returned: value,
    posed: analysis.posed,
    parameters: report.parameters.map(({ pointer }) => pointer),
    guards: report.guards,
  });
  return {
    outcome: 'answered',
    replayTime: now() - started,
    replay: counts,
    slots: analysis.slots,
    structural: structuralOf(report),
    ...(analysis.pose === undefined ? {} : { pose: analysis.pose }),
    stream,
    escapes: report.escapes.map((escape) => ({
      category: escape.category,
      detail: escape.detail,
      ...siteOfEscape(escape),
      pointers: escape.pointers,
    })),
    instances: delivered.length,
    report,
    uses,
    delivered,
  };
};
