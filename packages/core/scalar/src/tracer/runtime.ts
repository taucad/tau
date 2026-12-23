/**
 * The scalar runtime: the object rewritten source calls in place of operators, tests and `Math`. Every helper takes
 * the fast path first, so plain operands behave exactly as the operator they replace. A scalar operand builds a node
 * (arithmetic), records a guard on its tracer (tests) or records an escape (coercion). Promoted from X1's helper object.
 */
/* oxlint-disable typescript/no-restricted-types -- what a script can hold: any object. */
import {
  answered,
  asClass,
  asOutside,
  asScript,
  askKernel,
  cross,
  crossKey,
  crossReceiver,
  extendsBuiltIn,
  isBuiltIn,
  isKernelObject,
  isObject,
  isOrdinary,
  kernelFunctions,
  leak,
  open,
  own,
  trustKernel,
  write,
} from '#tracer/boundary.js';
import type { AnyFunction } from '#tracer/boundary.js';
import { Scalar, node, nodeOf, plain } from '#tracer/scalar.js';
import type { GuardKind, ScalarNode, TraceOp } from '#tracer/scalar.js';

type Arithmetic = (a: unknown, b: unknown, site?: number) => unknown;
type Test = (a: unknown, b: unknown, site?: number) => boolean;

/** The last rewritten site that saw a scalar, for escapes that have no site of their own. */
let lastSite = -1;

/** Last site that saw a scalar. */
export function lastScalarSite(): number {
  return lastSite;
}

const arithmetic = (op: TraceOp, apply: (a: number, b: number) => number): Arithmetic =>
  function (a, b, site = -1) {
    if (typeof a === 'number' && typeof b === 'number') {
      return apply(a, b);
    }
    lastSite = site;
    const left = plain(a);
    const right = plain(b);
    if (typeof left === 'number' && typeof right === 'number') {
      return node(apply(left, right), op, [a, b]);
    }
    // The operator coerces: what it reads leaves the trace. The casts are erased.
    const category = typeof left === 'string' || typeof right === 'string' ? 'string' : 'coercion';
    return apply(cross(a, category, op) as number, cross(b, category, op) as number);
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

/** `a < b`, or `swap` for `a > b`: recorded as `less` or `less-equal` of the smaller side and the larger. */
const comparison = (kind: 'less' | 'less-equal', swap: boolean, apply: (a: number, b: number) => boolean): Test =>
  function (a, b, site = -1) {
    if (typeof a === 'number' && typeof b === 'number') {
      return apply(a, b);
    }
    lastSite = site;
    const left = plain(a);
    const right = plain(b);
    if (typeof left === 'number' && typeof right === 'number') {
      const outcome = apply(left, right);
      record({ kind, site, outcome, left: swap ? b : a, right: swap ? a : b });
      return outcome;
    }
    // The relational operators accept any operands: the casts are erased.
    return apply(cross(a, 'coercion', kind) as number, cross(b, 'coercion', kind) as number);
  };

const equality =
  (strict: boolean, negate: boolean): Test =>
  (a, b, site = -1) =>
    same(a, b, strict, site) !== negate;

// oxlint-disable-next-line max-params -- two operands, the operator and its site.
const same = (a: unknown, b: unknown, strict: boolean, site: number): boolean => {
  if (isKernelObject(a) && isKernelObject(b)) {
    return answered({ member: 'identity', receiver: a, values: [b], kind: 'test' }, a === b);
  }
  const left = plain(a);
  const right = plain(b);
  const isTraced = a instanceof Scalar || b instanceof Scalar;
  if (isTraced && a === b) {
    // Only NaN differs from itself.
    recordFinite(a as Scalar);
  } else if (isTraced && typeof left === 'number' && typeof right === 'number') {
    lastSite = site;
    record({ kind: 'equal', site, outcome: left === right, left: a, right: b });
  } else if (
    !strict &&
    isObject(a) !== isObject(b) &&
    (a ?? undefined) !== undefined &&
    (b ?? undefined) !== undefined
  ) {
    // One side is converted to compare it.
    lastSite = site;
    // oxlint-disable-next-line eqeqeq -- the rewrite replaces `==` and `!=` with this helper.
    return cross(a, 'coercion', 'equal') == cross(b, 'coercion', 'equal');
  }
  // oxlint-disable-next-line eqeqeq -- as above.
  return strict ? left === right : left == right;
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
    const plainValues = values.map((value) =>
      value instanceof Scalar ? plain(value) : cross(value, 'coercion', `Math.${name}`),
    ) as number[];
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
      cross(value, 'coercion', `Math.${name}`);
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

/** The number of a scalar whose identity a built-in compares; anything else as it is. */
const asNumber = (value: unknown, name: string): unknown => {
  if (isKernelObject(value)) {
    // Whether the library gives the same object again.
    answered({ member: name, receiver: value, values: [], kind: 'test' }, true);
  }
  return value instanceof Scalar ? cross(value, 'built-in', name) : value;
};

/** Built-ins with a traced counterpart. */
const counterparts = new Map<unknown, AnyFunction>([
  [Number.isFinite, finiteTest((value) => Number.isFinite(value))],
  [Number.isNaN, finiteTest((value) => Number.isNaN(value))],
  // The globals coerce their argument first; a scalar answers for its value.
  [globalThis.isFinite, finiteTest((value) => Number.isFinite(Number(cross(value, 'coercion', 'isFinite'))))],
  [globalThis.isNaN, finiteTest((value) => Number.isNaN(Number(cross(value, 'coercion', 'isNaN'))))],
  [Number.isInteger, integerTest((value) => Number.isInteger(value))],
  [Number.isSafeInteger, integerTest((value) => Number.isSafeInteger(value))],
  [
    Number,
    (...values) =>
      values.length === 0
        ? 0
        : values[0] instanceof Scalar
          ? values[0]
          : Number(cross(values[0], 'coercion', 'Number')),
  ],
  [Object.is, (a, b) => Object.is(asNumber(a, 'is'), asNumber(b, 'is'))],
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

type Carrier = Readonly<{
  /** Whether a call with this receiver and first argument is the one that was read. */
  accepts: (self: unknown, first: unknown) => boolean;
  /** The arguments it reads as an index, a depth or a key; it moves every other. */
  reads?: (index: number) => boolean;
  /** What it does with the answer of its callback, when it does more than move it. */
  judges?: (answer: unknown) => unknown;
  /** Its first argument is compared with keys. */
  isKeyed?: boolean;
}>;
/**
 * Built-ins that move values without looking at them, so a scalar stays traced through them. Read in the language's
 * specification one by one: what each converts to a number records its own escape.
 */
const carriers = new Map<unknown, Carrier>();
const carry = (owner: object, names: string, how: Partial<Carrier> = {}): void => {
  for (const name of names.split(' ')) {
    carriers.set((owner as Record<string, unknown>)[name], {
      accepts: (self) => self === owner || self === undefined,
      ...how,
    });
  }
};
const isArray = {
  accepts: (self: unknown): boolean => Array.isArray(self) && Object.getPrototypeOf(self) === Array.prototype,
};
const isAny = { accepts: (): boolean => true };
carry(
  Array.prototype,
  'concat entries flatMap forEach keys map pop push reduce reduceRight reverse shift toReversed unshift values',
  isArray,
);
carry(Array.prototype, 'every filter find findIndex findLast findLastIndex some', {
  ...isArray,
  judges: (answer) => truthy(answer, lastSite),
});
carry(Array.prototype, 'sort toSorted', {
  // With no comparison it reads text.
  accepts: (self, first) => isArray.accepts(self) && first !== undefined,
  judges: (answer) => cross(answer, 'coercion', 'sort'),
});
carry(Array.prototype, 'at flat slice splice toSpliced', { ...isArray, reads: (index) => index < 2 });
carry(Array.prototype, 'with', { ...isArray, reads: (index) => index === 0 });
carry(Array.prototype, 'fill', { ...isArray, reads: (index) => index > 0 });
carry(Array.prototype, 'includes indexOf lastIndexOf', {
  // Only a number can equal a number: a search for anything else reads no scalar.
  accepts: (self, first) => isArray.accepts(self) && typeof plain(first) !== 'number',
  reads: (index) => index > 0,
});
carry(Array, 'from isArray of');
carry(Object, 'entries freeze keys seal values');
carry(Object, 'hasOwn', { reads: (index) => index > 0 });
carry(Object, 'assign', { accepts: (_, first) => isObject(first) && !Array.isArray(first) && isOrdinary(first) });
carry(Object.prototype, 'hasOwnProperty', { ...isAny, reads: () => true });
for (const { prototype } of [Map, Set, WeakMap, WeakSet]) {
  carry(prototype, 'add delete get has set', { ...isAny, isKeyed: true });
  carry(prototype, 'clear entries forEach keys values', isAny);
}
for (const iterator of [
  [].values(),
  new Map().keys(),
  new Set().keys(),
  /* oxlint-disable eslint/no-empty-function -- made for their prototypes. */
  (function* () {})(),
  (async function* () {})(),
  /* oxlint-enable eslint/no-empty-function */
]) {
  for (let holder: unknown = iterator; holder !== Object.prototype; holder = Object.getPrototypeOf(holder)) {
    carry(holder as object, 'next return throw', isAny);
  }
}
carry(Promise, 'all allSettled any race reject resolve');
carry(Promise.prototype, 'catch finally then', isAny);
carriers.delete(undefined);

/** A callback of a carrier, with what the carrier does with its answer. */
const callback = (value: AnyFunction, { judges }: Carrier): AnyFunction =>
  judges !== undefined || isBuiltIn(value) || kernelFunctions.has(value)
    ? function (this: unknown, ...items) {
        const answer = invoke(value, this, items);
        return judges ? judges(answer) : answer;
      }
    : value;

/** Entries for a built-in that makes keys of them. */
const entriesOf = (entries: unknown, key: (value: unknown) => unknown): unknown =>
  isObject(entries) && Symbol.iterator in entries
    ? Array.from(entries as Iterable<Readonly<Record<number, unknown>>>, (entry) =>
        isObject(entry) && !(entry instanceof Scalar) ? [key(entry[0]), entry[1]] : asNumber(entry, 'entries'),
      )
    : entries;

/** An array-like as the list of arguments a call makes of it. */
const listFrom = (list: unknown): unknown[] => {
  if (isObject((list as { length?: unknown } | undefined)?.length)) {
    cross(list, 'coercion', 'length');
  }
  return Reflect.apply((...items: unknown[]) => items, undefined, list as unknown[]);
};

const isOneOf = (target: unknown, list: readonly unknown[]): boolean => list.includes(target);

/** Whether a built-in runs text or puts script code behind plain syntax. */
const isUnseen = (target: AnyFunction): boolean =>
  // oxlint-disable-next-line no-eval -- compared, never called.
  isOneOf(target, [globalThis.eval, Function, Proxy, Proxy.revocable]) || Object.getPrototypeOf(target) === Function;

/** Call `target` as the script would, across the boundary when it is a built-in. */
// oxlint-disable-next-line max-params, complexity -- a call, the name it was read by, and one case per kind of target.
function invoke(target: AnyFunction, self: unknown, values: unknown[], key?: PropertyKey): unknown {
  const member = isObject(target) ? kernelFunctions.get(target) : undefined;
  if (member !== undefined || isKernelObject(self)) {
    return askKernel({ member: member ?? key ?? '', receiver: self, values }, () =>
      Reflect.apply(target, self, values),
    );
  }
  if (typeof target !== 'function' || !isBuiltIn(target)) {
    return Reflect.apply(target, self, values);
  }
  if (self === globalThis.console) {
    // It gives nothing back, and the build has printed.
    return undefined;
  }
  const counterpart = counterparts.get(target);
  if (counterpart) {
    return counterpart(...values);
  }
  const { name } = target;
  const [first, second, third] = values;
  switch (target) {
    case Function.prototype.call: {
      return invoke(self as AnyFunction, first, values.slice(1));
    }
    case Function.prototype.apply: {
      return invoke(self as AnyFunction, first, listFrom(second ?? []));
    }
    case Function.prototype.bind: {
      return isBuiltIn(self as object) || kernelFunctions.has(self as object)
        ? function (...rest: unknown[]): unknown {
            const all = [...values.slice(1), ...rest];
            // oxlint-disable-next-line typescript/no-unnecessary-condition -- undefined in a plain call.
            return new.target ? construct(self as AnyFunction, all) : invoke(self as AnyFunction, first, all);
          }
        : asScript(Reflect.apply(target, self, values) as AnyFunction);
    }
    case Reflect.apply: {
      return invoke(first as AnyFunction, second, listFrom(third));
    }
    case Reflect.construct: {
      return construct(first as AnyFunction, listFrom(second), values.length > 2 ? (third as AnyFunction) : undefined);
    }
    case Object.fromEntries: {
      return Object.fromEntries(entriesOf(first, crossKey) as Iterable<[string, unknown]>);
    }
    case Array: {
      return construct(target, values);
    }
    default: {
      break;
    }
  }
  if (isUnseen(target)) {
    leak(name);
  }
  const carrier = carriers.get(target);
  if (carrier?.accepts(self, first)) {
    if (self === Object) {
      for (const value of values) {
        open(value);
      }
    }
    return Reflect.apply(
      target,
      self,
      values.map((value, index) => {
        if (index === 0 && carrier.isKeyed) {
          return asNumber(value, name);
        }
        if (index === 0 && typeof value === 'function' && target !== Array.prototype.push) {
          return callback(value as AnyFunction, carrier);
        }
        const isLength = target === Array.from && index === 0 && isObject(value) && !(Symbol.iterator in value);
        return isLength || carrier.reads?.(index) === true ? cross(value, 'built-in', name) : value;
      }),
    );
  }
  return Reflect.apply(
    target,
    crossReceiver(self, name),
    values.map((value) => cross(value, 'built-in', name)),
  );
}

function construct(target: AnyFunction, values: unknown[], newTarget: AnyFunction = target): unknown {
  let given = values;
  const { name } = target;
  const [first, ...rest] = values;
  const kernelClass = isObject(target) ? kernelFunctions.get(target) : undefined;
  if (kernelClass !== undefined) {
    return askKernel({ member: `new ${kernelClass}`, receiver: undefined, values }, () =>
      Reflect.construct(target, values, newTarget),
    );
  }
  if (typeof target !== 'function' || !isBuiltIn(target)) {
    asClass(target);
    given = parent(target, values);
  } else if (isOneOf(target, [Map, WeakMap])) {
    given = [entriesOf(first, (key) => asNumber(key, name))];
  } else if (isOneOf(target, [Set, WeakSet])) {
    given =
      isObject(first) && Symbol.iterator in first
        ? [Array.from(first as Iterable<unknown>, (item) => asNumber(item, name))]
        : values;
  } else if ((target as unknown) === Array) {
    given = rest.length > 0 ? values : values.map((value) => asNumber(value, name));
  } else if ((target as unknown) !== Promise) {
    if (isUnseen(target)) {
      leak(name);
    }
    given = values.map((value) => cross(value, 'built-in', name));
  }
  return Reflect.construct(target, given, newTarget);
}

/** The arguments of `super(...values)`: a class over a built-in may hand them on to it. */
const parent = (target: object, values: unknown[]): unknown[] =>
  extendsBuiltIn(target) ? values.map((value) => cross(value, 'built-in', 'super')) : values;

/** `object[key]`; what an object of the kernel library holds is its answer, unless it is about to be called. */
const read = (object: unknown, key: PropertyKey, isCalled: boolean): unknown => {
  const held = (object as Record<PropertyKey, unknown>)[key];
  return isKernelObject(object) && !(isCalled && typeof held === 'function')
    ? answered({ member: key, receiver: object, values: [], kind: 'read' }, held)
    : held;
};

/** A member as a call or an assignment needs it: its object, its key and what it holds. */
type Reference = readonly [object: unknown, key: PropertyKey, held: unknown];

/** The number an increment starts from. */
const numeric = (value: unknown): unknown =>
  typeof value === 'number' || typeof value === 'bigint' || value instanceof Scalar
    ? value
    : // oxlint-disable-next-line eslint/no-implicit-coercion -- `Number` takes a big integer, the operator throws.
      +(cross(value, 'coercion', 'increment') as number);

const add = arithmetic('add', (a, b) => a + b);

/**
 * The helper object rewritten source calls. Install it once per realm with `installScalarRuntime`; the rewrite names
 * it by the global `__tauScalar` unless told otherwise.
 * @public
 */
export const scalarRuntime = {
  add,
  sub: arithmetic('sub', (a, b) => a - b),
  mul: arithmetic('mul', (a, b) => a * b),
  div: arithmetic('div', (a, b) => a / b),
  mod: arithmetic('mod', (a, b) => a % b),
  pow: arithmetic('pow', (a, b) => a ** b),
  lt: comparison('less', false, (a, b) => a < b),
  le: comparison('less-equal', false, (a, b) => a <= b),
  gt: comparison('less', true, (a, b) => a > b),
  ge: comparison('less-equal', true, (a, b) => a >= b),
  seq: equality(true, false),
  sne: equality(true, true),
  eq: equality(false, false),
  ne: equality(false, true),
  neg: (value: unknown): unknown =>
    // Unary minus on any other operand: the cast is erased.
    value instanceof Scalar
      ? node(-(plain(value) as number), 'neg', [value])
      : -(cross(value, 'coercion', 'neg') as number),
  pos: (value: unknown): unknown =>
    // oxlint-disable-next-line eslint/no-implicit-coercion -- `Number` takes a big integer, the operator throws.
    value instanceof Scalar ? value : +(cross(value, 'coercion', 'pos') as number),
  /** Truthiness of a test or of a `&&`/`||` left operand. */
  tv: truthy,
  not: (value: unknown, site?: number): boolean => !truthy(value, site),
  // oxlint-disable-next-line max-params -- the rewrite's call shape: operator, two operands and the site.
  bit(op: string, a: unknown, b: unknown, site = -1): unknown {
    lastSite = site;
    return bitwise.get(op)!(cross(a, 'bitwise', op) as number, cross(b, 'bitwise', op) as number);
  },
  /** A template literal hole. */
  str(value: unknown, site = -1): unknown {
    lastSite = site;
    return cross(value, 'string', 'template literal');
  },
  /** A computed member key or array index. */
  key(value: unknown, site = -1): unknown {
    lastSite = site;
    return crossKey(value);
  },
  /** A `switch` discriminant: compared by equality, so the parameter is structural. */
  disc(value: unknown, site = -1): unknown {
    if (value instanceof Scalar) {
      record({ kind: 'equal', site, outcome: true, left: value, right: plain(value) });
    }
    return plain(value);
  },
  /** `object[key]`, read before what is done with it. */
  ref: (object: unknown, key: PropertyKey): Reference => [
    object,
    key,
    object instanceof Scalar ? Reflect.get(Number.prototype, key, object) : read(object, key, true),
  ],
  /** `object[key]` as a value. */
  get: (object: unknown, key: PropertyKey): unknown => read(object, key, false),
  /** A value a pattern, a spread, `in` or `for (… in …)` takes apart. */
  open,
  /** `target(...values)`. */
  call(target: unknown, values: unknown[], site = -1): unknown {
    lastSite = site;
    // The script's own functions first, in one frame: they are most calls, and may recurse.
    return typeof target === 'function' && !isBuiltIn(target) && !kernelFunctions.has(target)
      ? (target as AnyFunction)(...values)
      : invoke(target as AnyFunction, undefined, values);
  },
  /** `object[key](...values)`; an optional chain that ended early leaves no reference, and nothing to call. */
  method(reference: Reference | undefined, values: unknown[], site = -1): unknown {
    lastSite = site;
    return invoke(reference?.[2] as AnyFunction, reference?.[0], values, reference?.[1]);
  },
  /** `new target(...values)`. */
  make(target: unknown, values: unknown[], site = -1): unknown {
    lastSite = site;
    return construct(target as AnyFunction, values);
  },
  /** The arguments of `super(...values)`. */
  parent(target: object, values: unknown[], site = -1): unknown[] {
    lastSite = site;
    return parent(target, values);
  },
  /** The first thing a class of the script does. */
  own,
  /** The tag of a template: a function of the script takes the holes as they are. */
  tag<T>(tag: T): T {
    if (!isObject(tag) || isBuiltIn(tag)) {
      leak('a tagged template of a built-in');
    }
    return tag;
  },
  /** `object[key] = value`. */
  set: (object: unknown, key: PropertyKey, value: unknown): unknown => write(plain(object), key, value),
  /** `object[key] op= value`, or an increment, whose value after a postfix one is the number before. */
  // oxlint-disable-next-line max-params -- the rewrite's call shape.
  put(
    [object, key, held]: Reference,
    apply: (a: unknown, b: unknown, site?: number) => unknown,
    value: unknown,
    site?: number,
    isPostfix?: boolean,
  ): unknown {
    const before = isPostfix ? numeric(held) : held;
    const after = write(plain(object), key, apply(before, value, site));
    return isPostfix ? before : after;
  },
  /** `value + 1` or `value - 1` of an increment. */
  inc(value: unknown, step: number, site?: number): unknown {
    const from = numeric(value);
    return typeof from === 'bigint' ? from + BigInt(step) : add(from, step, site);
  },
  /** A member a pattern or a loop assigns to: assign to its `v`. */
  at: (object: unknown, key: PropertyKey): { v: unknown } => ({
    // oxlint-disable-next-line eslint/accessor-pairs -- a pattern only assigns to it.
    set v(value: unknown) {
      write(plain(object), key, value);
    },
  }),
  /** The rest of an optional chain, unless `value` ends it. */
  chain: <T>(value: T, rest: (value: T) => unknown): unknown =>
    (value ?? undefined) === undefined ? undefined : rest(value),
  /** The rest of an optional call, unless the method is missing. */
  opt: (reference: Reference | undefined, rest: (reference: Reference) => unknown): unknown =>
    (reference![2] ?? undefined) === undefined ? undefined : rest(reference!),
  /** Something done to a value named once. */
  pass: <T>(value: T, rest: (value: T) => unknown): unknown => rest(value),
  /** `value instanceof target`: a number is an instance of nothing. */
  inst(value: unknown, target: unknown): boolean {
    if ((target as AnyFunction | undefined)?.[Symbol.hasInstance] !== Function.prototype[Symbol.hasInstance]) {
      leak('Symbol.hasInstance');
    }
    const is = plain(value) instanceof (target as AnyFunction);
    return isKernelObject(value)
      ? answered({ member: 'instanceof', receiver: value, values: [], kind: 'test' }, is)
      : is;
  },
  typeOf: (value: unknown): string => (value instanceof Scalar ? 'number' : typeof value),
  /** The number a postfix increment starts from, and gives. */
  first: numeric,
  /**
   * A bare-specifier import. The kernel library resolves scalars at its own seam and its answers are observed; what any
   * other does with a value it is given, or later finds in an object it made or kept, is unseen.
   */
  foreign<T>(namespace: T, specifier: string): T {
    if (scalarRuntimeKernelModules.has(specifier)) {
      trustKernel(namespace as object);
      return namespace;
    }
    for (const value of Object.values(namespace as Record<string, unknown>)) {
      if (typeof value === 'function') {
        asOutside(value);
      }
    }
    leak(`${specifier} is imported`);
    return namespace;
  },
  math: tracedMath,
} as const;

/**
 * The helper object's type.
 * @public
 */
export type ScalarRuntime = typeof scalarRuntime;

/**
 * Modules `foreign` trusts: the kernel library, which resolves scalars at its seam. A kernel plugin adds its library's
 * specifier.
 * @public
 */
export const scalarRuntimeKernelModules = new Set<string>();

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
