/**
 * The scalar runtime: the object rewritten source calls in place of operators, tests and `Math`. Every helper takes
 * the fast path first, so plain operands behave exactly as the operator they replace. A scalar operand builds a node
 * (arithmetic), records a guard on its tracer (tests) or records an escape (coercion). Promoted from X1's helper object.
 */
import { Scalar, node, plain } from '#tracer/scalar.js';
import type { GuardKind, TraceOp } from '#tracer/scalar.js';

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
        if (operand instanceof Scalar) {
          operand.owner.escape(
            operand,
            typeof left === 'string' || typeof right === 'string' ? 'string' : 'coercion',
            op,
          );
        }
      }
      return apply(left as number, right as number);
    }
    return node(apply(left, right), op, [a as Scalar | number, b as Scalar | number]);
  };

/** Record a test on its tracer; `left` or `right` is a scalar. */
function record(
  event: Readonly<{
    kind: GuardKind;
    site: number;
    outcome: boolean | number;
    left: unknown;
    right: unknown;
  }>,
): void {
  const { kind, site, outcome, left, right } = event;
  const owner = left instanceof Scalar ? left.owner : (right as Scalar).owner;
  owner.guard({
    kind,
    site,
    outcome,
    left: left as Scalar | number,
    right: right as Scalar | number,
    detail: kind,
  });
}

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
      for (const operand of [left, right]) {
        if (operand instanceof Scalar) {
          operand.owner.escape(operand, 'coercion', kind);
        }
      }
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
      return !negate;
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
  const outcome = Boolean(value.value);
  record({ kind: 'truthy', site, outcome, left: value, right: 0 });
  return outcome ? value : value.value;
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
    if (!values.some((value) => value instanceof Scalar)) {
      return original(...(values as number[]));
    }
    const plainValues = values.map((value) => plain(value)) as number[];
    const result = original(...plainValues);
    const first = values.find((value): value is Scalar => value instanceof Scalar)!;
    if (stepOps.has(name)) {
      // Piecewise constant: the value changes in steps, so the parameter is structural.
      for (const value of values) {
        if (value instanceof Scalar) {
          record({
            kind: 'rounding',
            site: lastSite,
            outcome: result,
            left: value,
            right: 0,
          });
        }
      }
      return result;
    }
    if (name === 'sign') {
      record({
        kind: 'sign',
        site: lastSite,
        outcome: result,
        left: first,
        right: 0,
      });
      return result;
    }
    if (name === 'random') {
      return result;
    }
    if (name === 'min' || name === 'max' || name === 'hypot') {
      if (values.length === 1 && name !== 'hypot') {
        return values[0];
      }
      if (values.some((value) => typeof plain(value) !== 'number')) {
        for (const value of values) {
          if (value instanceof Scalar) {
            value.owner.escape(value, 'coercion', `Math.${name}`);
          }
        }
        return result;
      }
      return node(result, name, values as Array<Scalar | number>);
    }
    if (name === 'atan2' || name === 'pow') {
      return node(result, name, [values[0] as Scalar | number, values[1] as Scalar | number]);
    }
    if (unaryOps.has(name)) {
      return node(result, name as TraceOp, [values[0] as Scalar]);
    }
    for (const value of values) {
      if (value instanceof Scalar) {
        value.owner.escape(value, 'coercion', `Math.${name}`);
      }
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
      const outcome = test(value.value);
      record({
        kind: 'rounding',
        site: lastSite,
        outcome,
        left: value,
        right: 0,
      });
      return outcome;
    }
    return test(value);
  };

const tracedNumber: Record<string, unknown> = {
  isFinite: (value: unknown) => Number.isFinite(plain(value)),
  isNaN: (value: unknown) => Number.isNaN(plain(value)),
  isInteger: integerTest((value) => Number.isInteger(value)),
  isSafeInteger: integerTest((value) => Number.isSafeInteger(value)),
  parseFloat: (value: unknown) => Number.parseFloat(value as string),
  parseInt: (value: unknown, radix?: number) => Number.parseInt(value as string, radix),
};

const tracedGlobal: Record<string, unknown> = {
  // The globals coerce their argument first; a scalar answers for its value.
  isFinite: (value: unknown) => Number.isFinite(value instanceof Scalar ? value.value : Number(value)),
  isNaN: (value: unknown) => Number.isNaN(value instanceof Scalar ? value.value : Number(value)),
  // eslint-disable-next-line @typescript-eslint/naming-convention -- the global it stands for.
  Number: (...values: unknown[]) => (values[0] instanceof Scalar ? values[0] : Number(...(values as [unknown]))),
  // eslint-disable-next-line @typescript-eslint/naming-convention -- as above.
  String: (...values: unknown[]) => String(...(values as [unknown])),
  // eslint-disable-next-line @typescript-eslint/naming-convention -- as above.
  Boolean: (value: unknown) => Boolean(truthy(value)),
  parseFloat: (value: unknown) => Number.parseFloat(value as string),
  parseInt: (value: unknown, radix?: number) => Number.parseInt(value as string, radix),
};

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

const coerceTo = (category: 'string' | 'key' | 'bitwise', value: unknown, detail: string): unknown => {
  if (value instanceof Scalar) {
    value.owner.escape(value, category, detail);
    return value.value;
  }
  return value;
};

const facades = new WeakMap<WeakKey, Record<string, unknown>>();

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
    return value instanceof Scalar ? node(-value.value, 'neg', [value]) : -(value as number);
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
    return apply(coerceTo('bitwise', a, op) as number, coerceTo('bitwise', b, op) as number);
  },
  /** A template literal hole. */
  str: (value: unknown): unknown => coerceTo('string', value, 'template literal'),
  /** A computed member key or array index. */
  key: (value: unknown): unknown => coerceTo('key', value, 'computed key'),
  /** A `switch` discriminant: compared by equality, so the parameter is structural. */
  disc(value: unknown, site = -1): unknown {
    if (value instanceof Scalar) {
      record({
        kind: 'equal',
        site,
        outcome: true,
        left: value,
        right: value.value,
      });
      return value.value;
    }
    return value;
  },
  /** The predicate of `filter`, `find`, `some`, `every` and their kin: its result is a truthiness test. */
  pred(callback: unknown): unknown {
    if (typeof callback !== 'function') {
      return callback;
    }
    return function (this: unknown, ...values: unknown[]): unknown {
      return truthy((callback as (...values: unknown[]) => unknown).apply(this, values));
    };
  },
  typeOf: (value: unknown): string => (value instanceof Scalar ? 'number' : typeof value),
  /** The value of a postfix increment: its first argument. */
  first: (value: unknown): unknown => value,
  /**
   * A bare-specifier import. The kernel library's namespace passes through (it resolves scalars at its own seam);
   * any other library is called with plain values and the scalars passed to it escape.
   */
  foreign(namespace: Record<string, unknown>, specifier: string): Record<string, unknown> {
    if (scalarRuntimeKernelModules.has(specifier)) {
      return namespace;
    }
    return escapeFacade(namespace, specifier);
  },
  math: tracedMath,
  number: tracedNumber,
  global: tracedGlobal,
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

function escapeFacade(namespace: Record<string, unknown>, specifier: string): Record<string, unknown> {
  const known = facades.get(namespace);
  if (known) {
    return known;
  }
  const facade: Record<string, unknown> = {};
  const escapeArguments = (values: unknown[], name: string): unknown[] =>
    values.map((value) => deepPlain(value, `${specifier}.${name}`, 0));
  for (const key of Object.keys(namespace)) {
    const value = namespace[key];
    facade[key] =
      typeof value === 'function'
        ? new Proxy(value, {
            apply: (target, self, values: unknown[]): unknown =>
              Reflect.apply(target, self, escapeArguments(values, key)) as unknown,
            construct: (target, values: unknown[], newTarget) =>
              Reflect.construct(target, escapeArguments(values, key), newTarget) as Record<string, unknown>,
          })
        : value;
  }
  facades.set(namespace, facade);
  return facade;
}

/** Replace scalars inside arrays and plain objects by their values, recording a library escape for each. */
function deepPlain(value: unknown, detail: string, depth: number): unknown {
  if (value instanceof Scalar) {
    value.owner.escape(value, 'library', detail);
    return value.value;
  }
  if (depth > 6 || value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.some((item) => containsScalar(item, depth + 1))
      ? value.map((item) => deepPlain(item, detail, depth + 1))
      : value;
  }
  const prototype = Object.getPrototypeOf(value) as unknown;
  if (prototype !== Object.prototype && prototype !== null) {
    return value;
  }
  if (!Object.values(value).some((item) => containsScalar(item, depth + 1))) {
    return value;
  }
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, deepPlain(item, detail, depth + 1)]));
}

function containsScalar(value: unknown, depth: number): boolean {
  if (value instanceof Scalar) {
    return true;
  }
  if (depth > 6 || value === null || typeof value !== 'object') {
    return false;
  }
  return Object.values(value).some((item) => containsScalar(item, depth + 1));
}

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
