import type { ScalarGuard, ScalarName, ScalarReason } from '#contract.js';
import { createScalarProgramBuilder } from '#program.js';
import type { ScalarProgram, ScalarProgramBuilder } from '#program.js';
import { isObject, isOpaque, leak } from '#tracer/boundary.js';
import { lastScalarSite } from '#tracer/runtime.js';
import { Scalar, emptySet, node, nodeOf, unionOf } from '#tracer/scalar.js';
import type { GuardEvent, ScalarEscapeCategory, ScalarNode, ScalarOwner } from '#tracer/scalar.js';

/**
 * Where a rewritten test or operator sits, as the rewrite reports it. `context` says how its outcome is used: as a
 * loop bound, a branch or a value.
 * @public
 */
export type ScalarSite = Readonly<{
  path: string;
  line: number;
  column: number;
  kind: string;
  context: 'loop-bound' | 'branch' | 'value';
}>;

/**
 * Options of `createScalarTracer`.
 * @public
 */
export type ScalarTracerOptions = Readonly<{
  /** The rewrite's site table, so a loop-bound test is told from a branch. */
  sites?: readonly ScalarSite[];
  /** Called with what the kernel library gives a callback of the script, before it runs. */
  onCall?: (values: readonly unknown[]) => void;
  /**
   * Called with a test the script took, as the value that stays above zero while its outcome holds. Return `true` to hold
   * it elsewhere: the trace then keeps no guard for it and gives no parameter a reason, unless `record` is called later.
   */
  onTest?: (value: ScalarNode, record: () => void) => boolean;
  /** Called with what a callback of the script returned to the kernel library, and the parameters in it. */
  onReturn?: (parameters: ReadonlySet<number>, returned: unknown) => void;
}>;

/**
 * One parameter of the traced build. `reasons` holds every structural reason found; empty means the trace kept it
 * live (its level is then the lift's to decide).
 * @public
 */
export type ScalarTraceParameter = Readonly<{
  pointer: string;
  kind: 'number' | 'boolean' | 'string' | 'other';
  /** The value the build ran with. */
  base: unknown;
  /** Whether it reached a resolved argument or a guard. */
  reached: boolean;
  reasons: readonly ScalarReason[];
  /** Inequality guards that keep it live. */
  guards: number;
}>;

/** An escape site: where scalars left the trace, and whose. @public */
export type ScalarTraceEscape = Readonly<{
  category: ScalarEscapeCategory;
  detail: string;
  site: number;
  count: number;
  pointers: readonly string[];
}>;

/**
 * An inequality guard the script took at the base. `value` keeps its outcome while it stays above zero; it becomes a
 * `script` guard with no margin.
 * @public
 */
export type ScalarTraceGuard = Readonly<{
  site: number;
  kind: GuardEvent['kind'];
  value: ScalarNode | number;
  pointers: readonly string[];
}>;

/** What a trace found. @public */
export type ScalarTraceReport = Readonly<{
  parameters: readonly ScalarTraceParameter[];
  guards: readonly ScalarTraceGuard[];
  escapes: readonly ScalarTraceEscape[];
  /** Scalar nodes created. */
  nodes: number;
}>;

/**
 * Where a seam resolves an argument: `op` is `Class.member`, `new Class`, a function name or `callback:<op>`;
 * `index` the argument position, or -1 for a callback's return.
 * @public
 */
export type ScalarResolveSite = Readonly<{ op: string; index: number }>;

/** Input of `ScalarTracer.compile`. @public */
export type ScalarCompileInput = Readonly<{
  /** Values whose registers the host reads: scalars, or plain numbers (compiled to constants). */
  roots: ReadonlyArray<Scalar | number>;
  /** Also compile the trace's inequality guards as `script` guards. */
  guards?: boolean;
  /** Numbers the kernel is given as the script made them: a register that the roots read one from is named `given`. */
  given?: readonly Scalar[];
}>;

/**
 * A compiled trace: the program, the register of each root, the slot order (parameter pointers) and, when asked,
 * the script guards.
 * @public
 */
export type ScalarCompilation = Readonly<{
  program: ScalarProgram;
  registers: readonly number[];
  slots: readonly string[];
  guards: readonly ScalarGuard[];
  names: readonly ScalarName[];
}>;

/**
 * One traced build. Scalars it creates remember it, so the shared runtime records their guards and escapes here.
 * @public
 */
export type ScalarTracer = {
  /**
   * Turn every finite numeric leaf of the parameter object (plain objects and arrays) into a parameter scalar, named
   * by its JSON pointer. Booleans and strings stay plain and are recorded as `toggle` and `text`.
   */
  parameters<T>(value: T): T;
  /**
   * Resolve a value as user code passed it into the plain value the kernel runs with: scalars inside arrays and plain
   * objects become numbers, and functions are wrapped so their return values resolve too. The seam's `resolve`.
   */
  resolve(value: unknown, site?: ScalarResolveSite): unknown;
  /**
   * Make a value read from evaluated geometry opaque: its numbers become scalars that depend, conservatively, on
   * every parameter that reached the kernel before the read. The seam's `read`.
   */
  read(value: unknown, label: string): unknown;
  /** The library's own objects in place of those `read` wrapped: `value` itself, or in a list. */
  unwrap(value: unknown): unknown;
  /**
   * Note that the run holds code the trace cannot follow (a rewrite gap that `leaks`, or what `observeScalarLeaks` tells):
   * no parameter can then be better than structural. With `indices` (into the report's parameters), only those cannot.
   */
  leak(detail: string, indices?: Iterable<number>): void;
  /** What the trace found so far. */
  report(): ScalarTraceReport;
  /** Compile traced values into a word program over the numeric parameters. */
  compile(input: ScalarCompileInput): ScalarCompilation;
};

type ParameterRecord = {
  pointer: string;
  kind: ScalarTraceParameter['kind'];
  base: unknown;
  reached: boolean;
  reasons: Set<ScalarReason>;
  guards: number;
};

const escapePointerSegment = (segment: string): string => segment.replaceAll('~', '~0').replaceAll('/', '~1');

const isPlainObject = (value: WeakKey): boolean => {
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
};

/**
 * Create a tracer for one build.
 * @param options - The rewrite's site table.
 * @returns The tracer.
 * @public
 */
export function createScalarTracer(options: ScalarTracerOptions = {}): ScalarTracer {
  const sites = options.sites ?? [];
  const parameters: ParameterRecord[] = [];
  const reached = new Set<number>();
  const escapes = new Map<
    string,
    {
      category: ScalarEscapeCategory;
      detail: string;
      site: number;
      count: number;
      parameters: Set<number>;
    }
  >();
  const guards = new Map<string, ScalarTraceGuard>();
  const leaks = new Map<string, Set<number> | undefined>();
  let nodes = 0;

  const reason = (indices: Iterable<number>, code: ScalarReason): void => {
    for (const index of indices) {
      parameters[index]?.reasons.add(code);
    }
  };

  const touch = (scalar: ScalarNode): void => {
    for (const index of scalar.parameters) {
      reached.add(index);
    }
    // A value computed from evaluated geometry reaching the kernel or a test: the parameters it may depend on cannot
    // be previewed without the kernel.
    reason(scalar.reads, 'geometry-read');
  };

  const guardKey = (event: GuardEvent): string => {
    const id = (operand: ScalarNode | number): string =>
      typeof operand === 'number' ? String(operand) : `#${String(operand.id)}`;
    return `${String(event.site)}:${event.kind}:${id(event.left)}:${id(event.right)}:${String(event.outcome)}`;
  };

  const owner: ScalarOwner = {
    nodeCreated() {
      nodes += 1;
    },
    escape(scalar, category, detail) {
      const lastSite = lastScalarSite();
      const key = `${category}|${detail}|${String(lastSite)}`;
      let entry = escapes.get(key);
      if (!entry) {
        entry = {
          category,
          detail,
          site: lastSite,
          count: 0,
          parameters: new Set(),
        };
        escapes.set(key, entry);
      }
      entry.count += 1;
      for (const index of scalar.parameters) {
        entry.parameters.add(index);
      }
      touch(scalar);
      reason(scalar.parameters, 'escape');
    },
    guard(event) {
      const held = options.onTest && sites[event.site]?.context !== 'loop-bound' ? guardValue(event) : undefined;
      const record = (): void => {
        recordGuard(event);
      };
      if (typeof held === 'object' && options.onTest?.(held, record)) {
        for (const index of held.parameters) {
          reached.add(index);
        }
      } else {
        record();
      }
    },
  };

  const recordGuard = (event: GuardEvent): void => {
    const involved = [event.left, event.right].filter((operand) => typeof operand !== 'number');
    let indices: ReadonlySet<number> = emptySet;
    for (const operand of involved) {
      touch(operand);
      indices = unionOf(indices, operand.parameters);
    }
    const loopBound = sites[event.site]?.context === 'loop-bound';
    if (event.kind === 'equal') {
      reason(indices, 'equality');
      return;
    }
    if (event.kind === 'rounding') {
      reason(indices, 'rounding');
      return;
    }
    if (loopBound) {
      reason(indices, 'count');
      return;
    }
    if (!involved.every(({ exact }) => exact)) {
      // `Math.hypot` and its like have no instruction, and what `compile` writes for them rounds otherwise: near
      // equality the guard could pass where the script takes the other branch.
      reason(indices, 'rounding');
      return;
    }
    const value = guardValue(event);
    if (value === undefined) {
      // A falsy truthiness test or a zero sign holds only at equality.
      reason(indices, 'equality');
      return;
    }
    const key = guardKey(event);
    if (!guards.has(key)) {
      guards.set(key, {
        site: event.site,
        kind: event.kind,
        value,
        pointers: [...indices].map((index) => parameters[index]!.pointer),
      });
      for (const index of indices) {
        parameters[index]!.guards += 1;
      }
    }
  };

  const scalarise = (value: unknown, pointer: string): unknown => {
    if (typeof value === 'number') {
      const index = parameters.length;
      parameters.push({
        pointer,
        kind: 'number',
        base: value,
        reached: false,
        reasons: new Set(),
        guards: 0,
      });
      if (!Number.isFinite(value)) {
        parameters[index]!.reasons.add('unstable-structure');
        return value;
      }
      return new Scalar({
        owner,
        value,
        op: 'parameter',
        operands: [],
        parameters: new Set([index]),
        reads: emptySet,
        exact: true,
        label: index,
      });
    }
    if (typeof value === 'boolean' || typeof value === 'string') {
      parameters.push({
        pointer,
        kind: typeof value === 'boolean' ? 'boolean' : 'string',
        base: value,
        reached: false,
        reasons: new Set([typeof value === 'boolean' ? 'toggle' : 'text']),
        guards: 0,
      });
      return value;
    }
    if (Array.isArray(value)) {
      return value.map((item, index) => scalarise(item, `${pointer}/${String(index)}`));
    }
    if (value !== null && typeof value === 'object' && isPlainObject(value)) {
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [key, scalarise(item, `${pointer}/${escapePointerSegment(key)}`)]),
      );
    }
    if (value !== undefined) {
      parameters.push({
        pointer,
        kind: 'other',
        base: value,
        reached: false,
        reasons: new Set(['opted-out']),
        guards: 0,
      });
    }
    return value;
  };

  /** Collects the parameters of what is being resolved. */
  let carrying: Set<number> | undefined;
  const proxies = new WeakMap<WeakKey, unknown>();
  const callbacks = new WeakMap<WeakKey, unknown>();

  const resolve = (value: unknown, depth: number): unknown => {
    const traced = nodeOf(value);
    if (traced) {
      touch(traced);
      for (const index of traced.parameters) {
        carrying?.add(index);
      }
      return traced.value;
    }
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) {
      return value;
    }
    const target = proxies.get(value);
    if (target) {
      return target;
    }
    if (typeof value === 'function') {
      let wrapped = callbacks.get(value);
      if (!wrapped) {
        const original = value as (...values: unknown[]) => unknown;
        wrapped = function (this: unknown, ...values: unknown[]): unknown {
          options.onCall?.(values);
          const returned = original.apply(this, values);
          if (options.onReturn) {
            const carried = new Set<number>();
            const outer = carrying;
            carrying = carried;
            try {
              return resolve(returned, 0);
            } finally {
              carrying = outer;
              options.onReturn(carried, returned);
            }
          }
          return resolve(returned, 0);
        };
        Object.defineProperty(wrapped, 'length', { value: original.length });
        callbacks.set(value, wrapped);
        callbacks.set(wrapped as WeakKey, wrapped);
      }
      return wrapped;
    }
    if (depth > 6 || isOpaque(value)) {
      // The kernel would read what it holds with no seam between.
      leak('the kernel library is given an object of a class of the script, or a deeper one than it is read to');
      return value;
    }
    if (Array.isArray(value)) {
      const out: unknown[] = [];
      let changed = false;
      for (const item of value as unknown[]) {
        const resolved = resolve(item, depth + 1);
        changed = changed || resolved !== item;
        out.push(resolved);
      }
      return changed ? out : value;
    }
    if (!isPlainObject(value)) {
      return value;
    }
    const out = (Object.getPrototypeOf(value) === null ? Object.create(null) : {}) as Record<string, unknown>;
    let changed = false;
    for (const [key, item] of Object.entries(value)) {
      const resolved = resolve(item, depth + 1);
      changed = changed || resolved !== item;
      out[key] = resolved;
    }
    return changed ? out : value;
  };

  const opaque = (value: unknown, label: string, depth: number): unknown => {
    if (value instanceof Scalar) {
      return value;
    }
    if (typeof value === 'number') {
      return new Scalar({
        owner,
        value,
        op: 'read',
        operands: [],
        parameters: emptySet,
        reads: new Set(reached),
        exact: true,
        label,
      });
    }
    if (!isObject(value) || typeof value === 'function') {
      return value;
    }
    if (depth > 3 || isOpaque(value) || ArrayBuffer.isView(value)) {
      leak(`${label} holds numbers read from evaluated geometry out of sight`);
      return value;
    }
    if (Array.isArray(value)) {
      return value.map((item) => opaque(item, label, depth + 1));
    }
    if (isPlainObject(value)) {
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [key, opaque(item, `${label}.${key}`, depth + 1)]),
      );
    }
    const proxy = new Proxy(value, {
      get(target, property) {
        const item = Reflect.get(target, property, target) as unknown;
        if (typeof item === 'function') {
          // Not `bind`: a bound function reads as a built-in, and the library's seam resolves these arguments itself.
          return (...values: unknown[]) => (item as (...values: unknown[]) => unknown).apply(target, values);
        }
        return typeof item === 'number' || Array.isArray(item)
          ? opaque(item, `${label}.${String(property)}`, depth + 1)
          : item;
      },
    });
    proxies.set(proxy, value);
    return proxy;
  };

  return {
    parameters: <T>(value: T): T => scalarise(value, '') as T,
    resolve: (value) => resolve(value, 0),
    read: (value, label) => opaque(value, label, 0),
    unwrap: (value) => {
      const own = (item: unknown): unknown => (isObject(item) ? proxies.get(item) : undefined) ?? item;
      return Array.isArray(value) ? value.map((item) => own(item)) : own(value);
    },
    leak(detail, indices) {
      const known = leaks.has(detail) ? leaks.get(detail) : new Set<number>();
      leaks.set(detail, indices && known && new Set([...known, ...indices]));
    },
    report() {
      for (const indices of leaks.values()) {
        reason(indices ?? parameters.keys(), 'escape');
      }
      return {
        parameters: parameters.map((parameter, index) => {
          const used = reached.has(index);
          const reasons = new Set(parameter.reasons);
          if (parameter.kind === 'number' && !used && reasons.size === 0) {
            reasons.add('unused-at-base');
          }
          return {
            pointer: parameter.pointer,
            kind: parameter.kind,
            base: parameter.base,
            reached: used,
            reasons: [...reasons],
            guards: parameter.guards,
          };
        }),
        guards: [...guards.values()],
        escapes: [
          ...escapes.values(),
          ...[...leaks].map(
            ([detail, indices]): Omit<ScalarTraceReport['escapes'][number], 'pointers'> & {
              parameters: ReadonlySet<number>;
            } => ({
              category: 'coercion',
              detail,
              site: -1,
              count: 1,
              parameters: indices ?? new Set(parameters.keys()),
            }),
          ),
        ].map(({ parameters: indices, ...entry }) => ({
          ...entry,
          pointers: [...indices].map((index) => parameters[index]!.pointer),
        })),
        nodes,
      };
    },
    compile(input) {
      const builder = createScalarProgramBuilder();
      const slotOf = new Map<number, number>();
      const slots: string[] = [];
      const memo = new Map<number, number>();
      // Slots in parameter order, so the slot list reads like the parameter object.
      const used = new Set<number>();
      const roots = input.roots.map((root) => nodeOf(root) ?? (root as number));
      const values = [...roots, ...(input.guards ? [...guards.values()].map((guard) => guard.value) : [])];
      for (const value of values) {
        if (typeof value !== 'number') {
          for (const index of value.parameters) {
            used.add(index);
          }
        }
      }
      for (const index of [...used].sort((a, b) => a - b)) {
        slotOf.set(index, slots.length);
        slots.push(parameters[index]!.pointer);
      }
      const lower = createLowering(builder, (index) => builder.slot(slotOf.get(index)!));
      const registerOf = (value: ScalarNode | number): number =>
        typeof value === 'number' ? builder.constant(value) : lower(value, memo);
      const registers = roots.map((root) => registerOf(root));
      const compiled: ScalarGuard[] = [];
      if (input.guards) {
        for (const guard of guards.values()) {
          const reg = registerOf(guard.value);
          const value = typeof guard.value === 'number' ? undefined : guard.value;
          compiled.push({
            reg,
            margin: 0,
            source: 'script',
            slots: value ? [...value.parameters].flatMap((index) => slotOf.get(index) ?? []) : [],
            name: `script ${guard.kind} at site ${String(guard.site)}`,
          });
        }
      }
      return { program: builder.build(), registers, slots, guards: compiled, names: namesOf(roots, memo, input.given) };
    },
  };
}

/**
 * The value that keeps a test's outcome while it stays above zero, or `undefined` when only equality keeps it.
 * `left < right` held: `right - left`; not held: `left - right`, which must stay at or above zero, so a guard with no
 * margin fails at equality, where the outcome would flip.
 */
function guardValue({ kind, left, right, outcome }: GuardEvent): ScalarNode | number | undefined {
  switch (kind) {
    case 'less':
    case 'less-equal': {
      return outcome ? combined('sub', right, left) : combined('sub', left, right);
    }
    case 'truthy': {
      return outcome ? combined('abs', left) : undefined;
    }
    case 'sign': {
      if (outcome === 1) {
        return left;
      }
      return outcome === -1 ? combined('neg', left) : undefined;
    }
    default: {
      return undefined;
    }
  }
}

/** The node of a guard's own arithmetic. */
const combined = (op: 'sub' | 'abs' | 'neg', a: ScalarNode | number, b: ScalarNode | number = 0): ScalarNode => {
  const [x, y] = [a, b].map((operand) => (typeof operand === 'number' ? operand : operand.value)) as [number, number];
  const value = { sub: x - y, abs: Math.abs(x), neg: -x }[op];
  return nodeOf(node(value, op, op === 'sub' ? [a, b] : [a]))!;
};

/**
 * The registers of numbers that the kernel is given. What is computed on the way from them to the roots is rounded here
 * alone: a register of both has no name. An operation without an instruction may be rounded otherwise than in the script.
 */
function namesOf(
  roots: ReadonlyArray<ScalarNode | number>,
  memo: ReadonlyMap<number, number>,
  given: readonly Scalar[] = [],
): ScalarName[] {
  const top = new Set(given.map((value) => nodeOf(value)!));
  const inputs = new Set<number>();
  const own = new Set<number>();
  const seen = new Set<ScalarNode>();
  const open = [...roots];
  for (let next = open.pop(); next !== undefined; next = open.pop()) {
    if (typeof next === 'number' || next.op === 'parameter' || seen.has(next)) {
      continue;
    }
    seen.add(next);
    const reg = memo.get(next.id)!;
    if (top.has(next) && next.exact) {
      inputs.add(reg);
      continue;
    }
    open.push(...next.operands);
    // One of `x * 1` is that of `x`, and computes nothing.
    if (next.operands.every((operand) => typeof operand === 'number' || memo.get(operand.id) !== reg)) {
      own.add(reg);
    }
  }
  return [...inputs]
    .filter((reg) => !own.has(reg))
    .toSorted((a, b) => a - b)
    .map((reg) => ({ name: 'given', reg }));
}

/** Lower traced nodes into builder instructions; operations outside the instruction set are expressed through it. */
function createLowering(
  builder: ScalarProgramBuilder,
  slotRegister: (parameter: number) => number,
): (scalar: ScalarNode, memo: Map<number, number>) => number {
  const lower = (scalar: ScalarNode, memo: Map<number, number>): number => {
    const known = memo.get(scalar.id);
    if (known !== undefined) {
      return known;
    }
    // Iterative post-order: traced DAGs from sampling loops are deep.
    const stack: ScalarNode[] = [scalar];
    while (stack.length > 0) {
      const top = stack.at(-1)!;
      if (memo.has(top.id)) {
        stack.pop();
        continue;
      }
      const pending = top.operands.filter(
        (operand): operand is ScalarNode => typeof operand !== 'number' && !memo.has(operand.id),
      );
      if (pending.length > 0) {
        stack.push(...pending);
        continue;
      }
      stack.pop();
      const operands = top.operands.map((operand) =>
        typeof operand === 'number' ? builder.constant(operand) : memo.get(operand.id)!,
      );
      memo.set(top.id, emitNode(builder, top, operands, slotRegister));
    }
    return memo.get(scalar.id)!;
  };
  return lower;
}

// oxlint-disable-next-line max-params, complexity -- one case per traced operation.
function emitNode(
  builder: ScalarProgramBuilder,
  scalar: ScalarNode,
  operands: readonly number[],
  slotRegister: (parameter: number) => number,
): number {
  const [a = -1, b = -1] = operands;
  const constant = (value: number): number => builder.constant(value);
  const { emit } = builder;
  switch (scalar.op) {
    case 'parameter': {
      return slotRegister(scalar.label as number);
    }
    case 'read': {
      throw new TypeError(`A value read from evaluated geometry (${String(scalar.label)}) has no program.`);
    }
    case 'add':
    case 'sub':
    case 'mul':
    case 'div':
    case 'mod':
    case 'pow':
    case 'atan2': {
      return emit(scalar.op, [a, b]);
    }
    case 'neg':
    case 'sqrt':
    case 'sin':
    case 'cos':
    case 'tan':
    case 'asin':
    case 'acos':
    case 'atan':
    case 'abs':
    case 'exp':
    case 'log': {
      return emit(scalar.op, [a]);
    }
    case 'min':
    case 'max': {
      let accumulated = a;
      for (const operand of operands.slice(1)) {
        accumulated = emit(scalar.op, [accumulated, operand]);
      }
      return accumulated;
    }
    case 'hypot': {
      if (operands.length === 1) {
        return emit('abs', [a]);
      }
      const squares = operands.map((operand) => emit('mul', [operand, operand]));
      let sum = squares[0]!;
      for (const square of squares.slice(1)) {
        sum = emit('add', [sum, square]);
      }
      return emit('sqrt', [sum]);
    }
    case 'cbrt': {
      const third = constant(1 / 3);
      return emit('sel', [a, emit('pow', [a, third]), emit('neg', [emit('pow', [emit('neg', [a]), third])])]);
    }
    case 'log2': {
      return emit('div', [emit('log', [a]), constant(Math.LN2)]);
    }
    case 'log10': {
      return emit('div', [emit('log', [a]), constant(Math.LN10)]);
    }
    case 'log1p': {
      return emit('log', [emit('add', [constant(1), a])]);
    }
    case 'expm1': {
      return emit('sub', [emit('exp', [a]), constant(1)]);
    }
    case 'sinh':
    case 'cosh': {
      const up = emit('exp', [a]);
      const down = emit('exp', [emit('neg', [a])]);
      return emit('div', [emit(scalar.op === 'sinh' ? 'sub' : 'add', [up, down]), constant(2)]);
    }
    case 'tanh': {
      // 1 - 2 / (exp(2a) + 1): finite for every finite a.
      const doubled = emit('exp', [emit('mul', [constant(2), a])]);
      return emit('sub', [constant(1), emit('div', [constant(2), emit('add', [doubled, constant(1)])])]);
    }
    case 'asinh':
    case 'acosh': {
      const square = emit(scalar.op === 'asinh' ? 'add' : 'sub', [emit('mul', [a, a]), constant(1)]);
      return emit('log', [emit('add', [a, emit('sqrt', [square])])]);
    }
    case 'atanh': {
      const ratio = emit('div', [emit('add', [constant(1), a]), emit('sub', [constant(1), a])]);
      return emit('mul', [constant(0.5), emit('log', [ratio])]);
    }
    default: {
      throw new TypeError(`Traced operation "${String(scalar.op)}" has no lowering.`);
    }
  }
}
