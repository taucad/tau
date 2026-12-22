/**
 * The scalar runtime: the object rewritten source calls in place of operators, tests and `Math`. Every helper takes
 * the fast path first, so plain operands behave exactly as the operator they replace. A scalar operand builds a node
 * (arithmetic), records a guard on its tracer (tests) or records an escape (coercion). Promoted from X1's helper object.
 */
import { Scalar, node, nodeOf, plain } from '#tracer/scalar.js';
import type { GuardKind, ScalarEscapeCategory, ScalarNode, TraceOp } from '#tracer/scalar.js';

type Arithmetic = (a: unknown, b: unknown, site?: number) => unknown;
type Test = (a: unknown, b: unknown, site?: number) => boolean;
type AnyFunction = (...values: unknown[]) => unknown;

/** The last rewritten site that saw a scalar, for escapes that have no site of their own. */
let lastSite = -1;

/** Last site that saw a scalar. */
export function lastScalarSite(): number {
  return lastSite;
}

/** The plain value of a scalar that leaves the trace, recorded; any other value as it is. */
const leave = (value: unknown, category: ScalarEscapeCategory, detail: string): unknown => {
  const traced = nodeOf(value);
  traced?.owner.escape(traced, category, detail);
  return traced ? traced.value : value;
};

const arithmetic = (op: TraceOp, apply: (a: number, b: number) => number): Arithmetic =>
  function (a, b, site = -1) {
    if (typeof a === 'number' && typeof b === 'number') {
      return apply(a, b);
    }
    const aScalar = a instanceof Scalar;
    const bScalar = b instanceof Scalar;
    if (!aScalar && !bScalar) {
      // The operator's own semantics for every other operand type (strings, objects): the cast is erased.
      return apply(a as number, b as number);
    }
    lastSite = site;
    const left = plain(a);
    const right = plain(b);
    if (typeof left !== 'number' || typeof right !== 'number') {
      // A scalar meets a string or an object: the operator coerces, so the scalar leaves the trace.
      for (const operand of [a, b]) {
        leave(operand, typeof left === 'string' || typeof right === 'string' ? 'string' : 'coercion', op);
      }
      return apply(left as number, right as number);
    }
    return node(apply(left, right), op, [a, b]);
  };

/** Record a test on its tracer; `left` or `right` is a scalar. */
function record(
  event: Readonly<{ kind: GuardKind; outcome: boolean | number; left: unknown; right?: unknown; site?: number }>,
): void {
  const { kind, outcome, site = lastSite } = event;
  const [left, right = 0] = [event.left, event.right].map(
    (value) => nodeOf(value) ?? (value as ScalarNode | number | undefined),
  );
  const { owner } = (typeof left === 'object' ? left : right) as ScalarNode;
  owner.guard({ kind, site, outcome, left: left!, right });
}

/** Operations whose result is finite for finite operands of a model's size. */
const finiteOps = new Set<TraceOp>([
  'parameter',
  'add',
  'sub',
  'mul',
  'neg',
  'sin',
  'cos',
  'atan',
  'atan2',
  'abs',
  'min',
  'max',
  'hypot',
  'cbrt',
]);

/** A test of whether a value is a finite number: it can change unless every operation behind the value is total. */
const recordFinite = (value: Scalar): void => {
  const seen = new Set<ScalarNode | number>([nodeOf(value)!]);
  for (const item of seen) {
    if (typeof item !== 'number') {
      if (!finiteOps.has(item.op)) {
        record({ kind: 'equal', outcome: true, left: value });
        return;
      }
      for (const operand of item.operands) {
        seen.add(operand);
      }
    }
  }
};

/** `a < b` (`swap`: `b < a`), `a <= b` (`swap`: `b <= a`), recorded as `less` or `less-equal` of left and right. */
const comparison = (kind: 'less' | 'less-equal', swap: boolean): Test =>
  function (a, b, site = -1) {
    const left = swap ? b : a;
    const right = swap ? a : b;
    const leftScalar = left instanceof Scalar;
    const rightScalar = right instanceof Scalar;
    if (!leftScalar && !rightScalar) {
      // The relational operators accept any operands: the casts are erased.
      return kind === 'less' ? (left as number) < (right as number) : (left as number) <= (right as number);
    }
    lastSite = site;
    const leftValue = plain(left);
    const rightValue = plain(right);
    const outcome =
      kind === 'less'
        ? (leftValue as number) < (rightValue as number)
        : (leftValue as number) <= (rightValue as number);
    if (typeof leftValue === 'number' && typeof rightValue === 'number') {
      record({ kind, site, outcome, left, right });
    } else {
      leave(left, 'coercion', kind);
      leave(right, 'coercion', kind);
    }
    return outcome;
  };

const equality = (strict: boolean, negate: boolean): Test =>
  function (a, b, site = -1) {
    const aScalar = a instanceof Scalar;
    const bScalar = b instanceof Scalar;
    if (!aScalar && !bScalar) {
      // oxlint-disable-next-line eqeqeq -- the rewrite replaces `==` and `!=` with this helper.
      const same = strict ? a === b : a == b;
      return negate ? !same : same;
    }
    if (a === b) {
      // Only NaN differs from itself.
      const same = !Number.isNaN(plain(a));
      recordFinite(a as Scalar);
      return negate ? !same : same;
    }
    const left = plain(a);
    const right = plain(b);
    // A scalar against a non-number keeps the identity semantics of the operator it replaces.
    if (strict && (typeof left !== 'number' || typeof right !== 'number')) {
      return negate;
    }
    if (!strict && (left === null || left === undefined || right === null || right === undefined)) {
      return negate;
    }
    lastSite = site;
    // oxlint-disable-next-line eqeqeq -- as above.
    const same = strict ? left === right : left == right;
    record({ kind: 'equal', site, outcome: same, left: a, right: b });
    return negate ? !same : same;
  };

/** Truthiness: a scalar records a guard and answers as its number would; a falsy scalar becomes its plain value. */
function truthy(value: unknown, site = -1): unknown {
  if (!(value instanceof Scalar)) {
    return value;
  }
  lastSite = site;
  const outcome = Boolean(plain(value));
  record({ kind: 'truthy', site, outcome, left: value });
  return outcome ? value : plain(value);
}

const unaryOps = new Set<string>([
  'sqrt',
  'sin',
  'cos',
  'tan',
  'asin',
  'acos',
  'atan',
  'abs',
  'exp',
  'log',
  'cbrt',
  'log2',
  'log10',
  'log1p',
  'expm1',
  'sinh',
  'cosh',
  'tanh',
  'asinh',
  'acosh',
  'atanh',
]);
const stepOps = new Set<string>(['floor', 'ceil', 'round', 'trunc', 'fround', 'clz32', 'imul']);

const mathFunction = (name: string, original: (...values: number[]) => number) =>
  function (...values: unknown[]): unknown {
    const first = values.find((value) => value instanceof Scalar);
    const plainValues = values.map((value) => plain(value)) as number[];
    const result = original(...plainValues);
    if (!first || name === 'random') {
      return result;
    }
    if (stepOps.has(name)) {
      // Piecewise constant: the value changes in steps, so the parameter is structural.
      for (const left of values) {
        if (left instanceof Scalar) {
          record({ kind: 'rounding', outcome: result, left });
        }
      }
      return result;
    }
    if (name === 'sign') {
      record({ kind: 'sign', outcome: result, left: first });
      return result;
    }
    const arity = unaryOps.has(name)
      ? 1
      : { min: values.length, max: values.length, hypot: values.length, atan2: 2, pow: 2 }[name];
    const operands = values.slice(0, arity);
    if (
      arity !== undefined &&
      operands.length === arity &&
      plainValues.slice(0, arity).every((value) => typeof value === 'number')
    ) {
      return values.length === 1 && (name === 'min' || name === 'max')
        ? first
        : node(result, name as TraceOp, operands);
    }
    for (const value of values) {
      leave(value, 'coercion', `Math.${name}`);
    }
    return result;
  };

const tracedMath: Record<string, unknown> = {};
for (const key of Object.getOwnPropertyNames(Math)) {
  const value = (Math as unknown as Record<string, unknown>)[key];
  tracedMath[key] = typeof value === 'function' ? mathFunction(key, value as (...values: number[]) => number) : value;
}

const integerTest =
  (test: (value: unknown) => boolean) =>
  (value: unknown): boolean => {
    if (value instanceof Scalar) {
      const outcome = test(plain(value));
      record({ kind: 'rounding', outcome, left: value });
      return outcome;
    }
    return test(value);
  };

const finiteTest =
  (test: (value: unknown) => boolean) =>
  (value: unknown): boolean => {
    if (value instanceof Scalar) {
      recordFinite(value);
    }
    return test(plain(value));
  };

/** Built-ins with a traced counterpart. A scalar given to any other escapes. */
const counterparts = new Map<unknown, AnyFunction>([
  [Number.isFinite, finiteTest((value) => Number.isFinite(value))],
  [Number.isNaN, finiteTest((value) => Number.isNaN(value))],
  // The globals coerce their argument first; a scalar answers for its value.
  [globalThis.isFinite, finiteTest((value) => Number.isFinite(Number(value)))],
  [globalThis.isNaN, finiteTest((value) => Number.isNaN(Number(value)))],
  [Number.isInteger, integerTest((value) => Number.isInteger(value))],
  [Number.isSafeInteger, integerTest((value) => Number.isSafeInteger(value))],
  [Number, (...values) => (values[0] instanceof Scalar ? values[0] : Number(...(values as [unknown])))],
  [Boolean, (value) => Boolean(truthy(value, lastSite))],
  ...Object.entries(tracedMath).map(
    ([name, value]) => [(Math as unknown as Record<string, unknown>)[name], value as AnyFunction] as const,
  ),
]);

/* oxlint-disable no-bitwise -- the helper stands for JavaScript's bitwise operators. */
const bitwise: ReadonlyMap<string, (a: number, b: number) => number> = new Map([
  ['|', (a: number, b: number) => a | b],
  ['&', (a: number, b: number) => a & b],
  ['^', (a: number, b: number) => a ^ b],
  ['<<', (a: number, b: number) => a << b],
  ['>>', (a: number, b: number) => a >> b],
  ['>>>', (a: number, b: number) => a >>> b],
  ['~', (a: number) => ~a],
]);
/* oxlint-enable no-bitwise */

/**
 * The boundary of the trace. Rewritten code reaches other code by calls alone, and all of them come through `invoke` or
 * `construct`. A function the script wrote, or the kernel library's (it resolves scalars at its own seam), is called as it
 * is. Any other code sees a scalar as an object, and what it decides from one it decides wrongly and in silence. So a
 * built-in receives scalars only if it is known to move values without looking at them (`carriers`), and every other
 * built-in and library receives their numbers, each recorded as an escape: a built-in nobody thought of costs a level,
 * never a wrong one.
 */
type Kind = 'script' | 'built-in' | 'library';
const kinds = new WeakMap<WeakKey, Kind>();
const libraryNames = new WeakMap<WeakKey, string>();
const nativeText = /\{\s*\[native code\]\s*\}\s*$/u;

const isObject = (value: unknown): value is WeakKey =>
  (typeof value === 'object' && value !== null) || typeof value === 'function';

const kindOf = (target: WeakKey): Kind => {
  let kind = kinds.get(target);
  if (!kind) {
    kind = nativeText.test(Function.prototype.toString.call(target)) ? 'built-in' : 'script';
    kinds.set(target, kind);
  }
  return kind;
};

/** Mark every function a library's value reaches as the library's. */
const markLibrary = (value: unknown, name: string): unknown => {
  if (value instanceof Promise) {
    return value.then((settled: unknown) => markLibrary(settled, name));
  }
  const pending: Array<readonly [value: unknown, name: string]> = [[value, name]];
  const seen = new Set<unknown>();
  for (const [item, label] of pending) {
    if (!isObject(item) || seen.has(item) || ArrayBuffer.isView(item) || kinds.get(item) === 'script') {
      continue;
    }
    seen.add(item);
    if (typeof item === 'function' && kindOf(item) !== 'built-in') {
      if (kinds.get(item) === 'library' && libraryNames.has(item)) {
        continue;
      }
      kinds.set(item, 'library');
      libraryNames.set(item, label);
    }
    if (Array.isArray(item)) {
      pending.push(...item.filter((held) => isObject(held)).map((held) => [held, label] as const));
      continue;
    }
    pending.push([Object.getPrototypeOf(item), label]);
    // Module namespaces export through accessors; those of a prototype have no receiver here.
    const isPrototype = Object.hasOwn(item as Record<string, unknown>, 'constructor');
    for (const [key, { value: held, get, enumerable }] of Object.entries(Object.getOwnPropertyDescriptors(item))) {
      pending.push([get && enumerable && !isPrototype ? get.call(item) : held, `${label}.${key}`]);
    }
  }
  return value;
};

// A platform writes some of its globals in JavaScript (Node: `structuredClone`, `URL`): nothing in their text tells them
// from a script's.
for (const [name, { value }] of Object.entries(Object.getOwnPropertyDescriptors(globalThis))) {
  if (typeof value === 'function' && kindOf(value as WeakKey) === 'script') {
    kinds.delete(value as WeakKey);
    markLibrary(value, name);
  }
}

const isPlain = (value: WeakKey): boolean =>
  Array.isArray(value) || [Object.prototype, null].includes(Object.getPrototypeOf(value) as typeof Object.prototype);

/**
 * A value as outside code may have it: scalars become their numbers through `scalar`, and a function answers with plain
 * values. Arrays and plain objects are copied only where that changes them; any other object is passed as it is, with
 * `scalar` told of what it holds.
 */
const outsideValue = (
  value: unknown,
  scalar: (value: unknown) => unknown,
  { library, receiver = false }: Readonly<{ library?: string | undefined; receiver?: boolean }> = {},
): unknown => {
  const known = new Map<unknown, unknown>();
  const convert = (item: unknown): unknown => {
    if (item instanceof Scalar) {
      return scalar(item);
    }
    if (typeof item === 'function' && !receiver) {
      return function (this: unknown, ...values: unknown[]): unknown {
        if (library !== undefined) {
          markLibrary(values, library);
        }
        return outsideValue(invoke(item as AnyFunction, this, values), scalar, { library });
      };
    }
    if (!isObject(item) || ArrayBuffer.isView(item) || kernelClasses.has(item.constructor)) {
      return item;
    }
    if (!known.has(item)) {
      known.set(item, item);
      if (isPlain(item)) {
        const copy = Array.isArray(item)
          ? []
          : (Object.create(Object.getPrototypeOf(item) as typeof Object.prototype) as Record<string, unknown>);
        known.set(item, copy);
        let changed = false;
        for (const [key, held] of Object.entries(item)) {
          const converted = convert(held);
          changed ||= converted !== held;
          Reflect.set(copy, key, converted);
        }
        if (!changed) {
          known.set(item, item);
        }
      } else {
        for (const held of item instanceof Map || item instanceof Set ? [...item].flat() : Object.values(item)) {
          // Told of its scalars; a function it holds is not wrapped in place.
          if (typeof held !== 'function') {
            convert(held);
          }
        }
      }
    }
    return known.get(item);
  };
  return convert(value);
};

/** Built-ins that move values without looking at them, by owner. What they coerce records its own escape. */
const carriers = new Set<unknown>();
const carry = (owner: WeakKey, names: string): void => {
  for (const name of names.split(' ')) {
    carriers.add((owner as Record<string, unknown>)[name]);
  }
};
carry(
  Array.prototype,
  'at concat entries every fill filter find findIndex findLast findLastIndex flat flatMap forEach map pop push reduce reduceRight reverse shift slice some sort splice toReversed toSorted toSpliced unshift values with',
);
carry(Array, 'from isArray of');
carry(Object, 'assign defineProperty entries freeze fromEntries hasOwn keys seal values');
carry(Object.prototype, 'hasOwnProperty');
/** Their first argument is compared with the keys. */
const keys = 'add delete get has set';
carry(Map.prototype, `${keys} clear entries forEach keys values`);
carry(Set.prototype, `${keys} clear entries forEach keys values`);
const searches = new Set<unknown>([Array.prototype.includes, Array.prototype.indexOf, Array.prototype.lastIndexOf]);
const identity = (value: unknown, name: string): unknown => leave(value, 'built-in', name);

/** What the outside code `target` gets for a value: an argument, or its receiver. */
const crossing = (target: AnyFunction, value: unknown, receiver = false): unknown => {
  const library = kindOf(target) === 'library' ? (libraryNames.get(target) ?? target.name) : undefined;
  const scalar = (item: unknown): unknown =>
    leave(item, library === undefined ? 'built-in' : 'library', library ?? target.name);
  if (receiver && library !== undefined && isObject(value) && !(value instanceof Scalar)) {
    // Its own object, which the script may have written to.
    for (const held of Object.values(value)) {
      scalar(held);
    }
    return value;
  }
  return outsideValue(value, scalar, { library, receiver });
};

/** What outside code returned: code it compiled, and anything a library made, is the library's. */
const outsideResult = (target: AnyFunction, result: unknown): unknown =>
  // oxlint-disable-next-line no-eval -- compared, never called.
  kindOf(target) === 'library' || typeof result === 'function' || target === globalThis.eval
    ? markLibrary(result, libraryNames.get(target) ?? target.name)
    : result;

/** Call `target` as the script would, across the boundary when it is not the script's. */
function invoke(target: AnyFunction, self: unknown, values: unknown[]): unknown {
  if (self === globalThis.console) {
    // It gives nothing back.
    return Reflect.apply(
      target,
      self,
      values.map((value) => outsideValue(value, plain)),
    );
  }
  if (typeof target !== 'function' || kindOf(target) === 'script') {
    return Reflect.apply(target, self, values);
  }
  const counterpart = counterparts.get(target);
  if (counterpart) {
    return counterpart(...values);
  }
  const [first, second, third] = values;
  switch (target) {
    case Function.prototype.call: {
      return invoke(self as AnyFunction, first, values.slice(1));
    }
    case Function.prototype.apply: {
      return invoke(self as AnyFunction, first, [...((second ?? []) as unknown[])]);
    }
    case Reflect.apply: {
      return invoke(first as AnyFunction, second, [...(third as unknown[])]);
    }
    case Reflect.construct: {
      return construct(first as AnyFunction, [...(second as unknown[])]);
    }
    case Function.prototype.bind: {
      if (kindOf(self as WeakKey) === 'script') {
        const bound = Reflect.apply(target, self, values) as AnyFunction;
        kinds.set(bound, 'script');
        return bound;
      }
      return (...rest: unknown[]) => invoke(self as AnyFunction, first, [...values.slice(1), ...rest]);
    }
    default: {
      break;
    }
  }
  if (target === Object.is || searches.has(target)) {
    // Only a number can equal a number: a search for anything else reads no scalar.
    const wanted = typeof plain(first) === 'number' || target === Object.is;
    const list = (item: unknown): unknown => (wanted ? identity(item, target.name) : item);
    return Reflect.apply(
      target,
      Array.isArray(self) ? self.map((item) => list(item)) : self,
      values.map((item) => list(item)),
    );
  }
  if (carriers.has(target)) {
    const isKeyed = self instanceof Map || self instanceof Set;
    const isPredicate = /^(?:every|filter|find|some)/u.test(target.name);
    const carried = values.map((value, index) => {
      if (index === 0 && isKeyed) {
        return identity(value, target.name);
      }
      if (typeof value !== 'function' || (!isPredicate && kindOf(value) === 'script')) {
        return value;
      }
      return function (this: unknown, ...items: unknown[]): unknown {
        const answer = invoke(value as AnyFunction, this, items);
        return isPredicate ? truthy(answer, lastSite) : answer;
      };
    });
    return Reflect.apply(target, self, carried);
  }
  return outsideResult(
    target,
    Reflect.apply(
      target,
      crossing(target, self, true),
      values.map((value) => crossing(target, value)),
    ),
  );
}

/** The arguments `new target(...)` or `super(...)` hands to `target`. */
const constructorArguments = (target: AnyFunction, values: unknown[]): unknown[] => {
  if (kindOf(target) === 'script' || carriers.has(target) || (target === Array && values.length > 1)) {
    return values;
  }
  const [entries] = values;
  if ((target as unknown) === Set && isObject(entries)) {
    return [Array.from(entries as Iterable<unknown>, (item) => identity(item, 'Set'))];
  }
  if ((target as unknown) === Map && isObject(entries)) {
    return [
      Array.from(entries as Iterable<Readonly<Record<number, unknown>>>, (entry) => [
        identity(entry[0], 'Map'),
        entry[1],
      ]),
    ];
  }
  return values.map((value) => crossing(target, value));
};

const construct = (target: AnyFunction, values: unknown[]): unknown =>
  outsideResult(target, Reflect.construct(target, constructorArguments(target, values)));

/** Coerce an operand at `site`: a scalar leaves the trace there. */
const coerceAt =
  (category: 'string' | 'key', detail: string) =>
  (value: unknown, site = -1): unknown => {
    lastSite = site;
    return leave(value, category, detail);
  };

/**
 * The helper object rewritten source calls. Install it once per realm with `installScalarRuntime`; the rewrite names
 * it by the global `__tauScalar` unless told otherwise.
 * @public
 */
export const scalarRuntime = {
  add: arithmetic('add', (a, b) => a + b),
  sub: arithmetic('sub', (a, b) => a - b),
  mul: arithmetic('mul', (a, b) => a * b),
  div: arithmetic('div', (a, b) => a / b),
  mod: arithmetic('mod', (a, b) => a % b),
  pow: arithmetic('pow', (a, b) => a ** b),
  lt: comparison('less', false),
  le: comparison('less-equal', false),
  gt: comparison('less', true),
  ge: comparison('less-equal', true),
  seq: equality(true, false),
  sne: equality(true, true),
  eq: equality(false, false),
  ne: equality(false, true),
  neg(value: unknown): unknown {
    if (typeof value === 'number') {
      return -value;
    }
    // Unary minus on any other operand: the cast is erased.
    return value instanceof Scalar ? node(-(plain(value) as number), 'neg', [value]) : -(value as number);
  },
  pos(value: unknown): unknown {
    return value instanceof Scalar ? value : Number(value);
  },
  /** Truthiness of a test or of a `&&`/`||` left operand. */
  tv: truthy,
  not: (value: unknown, site?: number): boolean => !truthy(value, site),
  // oxlint-disable-next-line max-params -- the rewrite's call shape: operator, two operands and the site.
  bit(op: string, a: unknown, b: unknown, site = -1): unknown {
    const apply = bitwise.get(op);
    if (!apply) {
      throw new RangeError(`"${op}" is not a bitwise operator.`);
    }
    lastSite = site;
    return apply(leave(a, 'bitwise', op) as number, leave(b, 'bitwise', op) as number);
  },
  /** A template literal hole. */
  str: coerceAt('string', 'template literal'),
  /** A computed member key or array index. */
  key: coerceAt('key', 'computed key'),
  /** A `switch` discriminant: compared by equality, so the parameter is structural. */
  disc(value: unknown, site = -1): unknown {
    if (value instanceof Scalar) {
      record({ kind: 'equal', site, outcome: true, left: value, right: plain(value) });
    }
    return plain(value);
  },
  /** A call: `target(...values)` with `this` as `self`. */
  // oxlint-disable-next-line max-params -- the rewrite's call shape, as for the operators.
  call(target: unknown, self: unknown, values: unknown[], site = -1): unknown {
    lastSite = site;
    return invoke(target as AnyFunction, self, values);
  },
  /** A method call: `receiver[key](...values)`. */
  // oxlint-disable-next-line max-params -- as above.
  method(receiver: unknown, key: PropertyKey, values: unknown[], site = -1): unknown {
    lastSite = site;
    return invoke((receiver as Record<PropertyKey, AnyFunction>)[key]!, receiver, values);
  },
  /** `new target(...values)`. */
  make(target: unknown, values: unknown[], site = -1): unknown {
    lastSite = site;
    return construct(target as AnyFunction, values);
  },
  /** The arguments of `super(...values)`: a class chain that ends in a built-in or a library hands them on to it. */
  parent(target: WeakKey, values: unknown[], site = -1): unknown[] {
    lastSite = site;
    let base = Object.getPrototypeOf(target) as AnyFunction;
    while (base !== Function.prototype && kindOf(base) === 'script') {
      base = Object.getPrototypeOf(base) as AnyFunction;
    }
    return base === Function.prototype ? values : constructorArguments(base, values);
  },
  /** A hole of a tagged template: an argument of its tag. */
  hole: (tag: unknown, value: unknown): unknown =>
    typeof tag === 'function' && kindOf(tag) !== 'script' ? crossing(tag as AnyFunction, value) : value,
  /** `value instanceof target`: a number is an instance of nothing. */
  inst: (value: unknown, target: unknown): boolean => plain(value) instanceof (target as AnyFunction),
  typeOf: (value: unknown): string => (value instanceof Scalar ? 'number' : typeof value),
  /** The value of a postfix increment: its first argument. */
  first: (value: unknown): unknown => value,
  /**
   * A bare-specifier import. The kernel library resolves scalars at its own seam; every function of any other library
   * is called with plain values, and the scalars passed to it escape.
   */
  foreign<T>(namespace: T, specifier: string): T {
    if (scalarRuntimeKernelModules.has(specifier)) {
      for (const value of Object.values(namespace as Record<string, unknown>)) {
        if (typeof value === 'function') {
          kinds.set(value, 'script');
          kernelClasses.add(value);
        }
      }
      return namespace;
    }
    return markLibrary(namespace, specifier) as T;
  },
  math: tracedMath,
} as const;

/**
 * The helper object's type.
 * @public
 */
export type ScalarRuntime = typeof scalarRuntime;

/**
 * Modules whose namespaces `foreign` passes through unchanged: the kernel library, which resolves scalars at its
 * seam. A kernel plugin adds its library's specifier.
 * @public
 */
export const scalarRuntimeKernelModules = new Set<string>();

/** Classes of the kernel library: an escape does not look inside their objects. */
const kernelClasses = new WeakSet();

/**
 * The global name the rewrite calls the runtime by, unless the rewrite is told another.
 * @public
 */
export const scalarRuntimeGlobal = '__tauScalar';

/**
 * Install the runtime as `globalThis.__tauScalar` (or `name`) so rewritten modules can call it. Idempotent.
 * @param name - The global name; the rewrite must use the same.
 * @public
 */
export function installScalarRuntime(name: string = scalarRuntimeGlobal): void {
  Object.defineProperty(globalThis, name, {
    value: scalarRuntime,
    configurable: true,
    writable: false,
  });
}
