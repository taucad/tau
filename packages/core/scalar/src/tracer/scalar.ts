/**
 * The traced scalar: a 64-bit value with the expression that computed it. Promoted from X1's `Scalar`
 * (`x1-traced-scalars/evidence/scalar.ts`), with the parameter set kept as indices and the owning tracer on the node
 * so that the runtime needs no global trace state.
 */

import { scalarOps } from '#instruction.js';

/** Operations a traced expression node can carry. JavaScript names; `compile` lowers those outside the instruction set. */
export type TraceOp =
  | 'parameter'
  | 'read'
  | 'add'
  | 'sub'
  | 'mul'
  | 'div'
  | 'mod'
  | 'pow'
  | 'neg'
  | 'sqrt'
  | 'sin'
  | 'cos'
  | 'tan'
  | 'asin'
  | 'acos'
  | 'atan'
  | 'atan2'
  | 'abs'
  | 'exp'
  | 'log'
  | 'min'
  | 'max'
  | 'hypot'
  | 'cbrt'
  | 'log2'
  | 'log10'
  | 'log1p'
  | 'expm1'
  | 'sinh'
  | 'cosh'
  | 'tanh'
  | 'asinh'
  | 'acosh'
  | 'atanh';

/**
 * Where a scalar escaped to a plain number or string. `built-in`: into one that compares values, or that is not
 * known to leave them alone.
 */
export type ScalarEscapeCategory = 'coercion' | 'string' | 'bitwise' | 'key' | 'built-in';

/**
 * A test on scalars whose outcome the script branched on. `less`, `less-equal`, `truthy` and `sign` are inequality
 * guards; `equal` and `rounding` make their parameters structural.
 */
export type GuardKind = 'less' | 'less-equal' | 'truthy' | 'sign' | 'equal' | 'rounding';

/** One recorded test: `left` against `right`, as the script evaluated it at the base. */
export type GuardEvent = Readonly<{
  kind: GuardKind;
  site: number;
  /** The outcome the script took: for `less`, whether `left < right`; for `sign`, the sign. */
  outcome: boolean | number;
  left: ScalarNode | number;
  right: ScalarNode | number;
}>;

/** What a scalar asks of the tracer that owns it. */
export type ScalarOwner = {
  nodeCreated(): void;
  escape(node: ScalarNode, category: ScalarEscapeCategory, detail: string): void;
  guard(event: GuardEvent): void;
};

const empty: ReadonlySet<number> = new Set();

/** Union of two index sets, sharing a set that already holds the other. */
export function unionOf(a: ReadonlySet<number>, b: ReadonlySet<number>): ReadonlySet<number> {
  if (a === b || b.size === 0) {
    return a;
  }
  if (a.size === 0) {
    return b;
  }
  let superset = true;
  for (const item of b) {
    if (!a.has(item)) {
      superset = false;
      break;
    }
  }
  if (superset) {
    return a;
  }
  const out = new Set(a);
  for (const item of b) {
    out.add(item);
  }
  return out;
}

/**
 * The expression behind a traced number: its value at the base, the operation and its operands. A lift reads it as it
 * stands.
 * @public
 */
export type ScalarNode = Readonly<{
  /** The value, exactly as untraced code computes it. */
  value: number;
  /** Stable id within one process. */
  id: number;
  op: TraceOp;
  operands: ReadonlyArray<ScalarNode | number>;
  /** Indices of the parameters it depends on. */
  parameters: ReadonlySet<number>;
  /** Indices of the parameters a geometry read it depends on may depend on (conservative). */
  reads: ReadonlySet<number>;
  /** Whether a program computes it bit for bit as JavaScript does: every operation behind it is an instruction. */
  exact: boolean;
  /** The tracer that owns it. */
  owner: ScalarOwner;
  /** For a parameter: its index. For a read: a label. */
  label?: number | string | undefined;
}>;

let nextId = 1;

/**
 * The node behind a value.
 * @param value - Any value.
 * @returns The node of a `Scalar`, or undefined.
 * @public
 */
// oxlint-disable-next-line import/no-mutable-exports -- a private field is readable only inside the class, which sets this once.
export let nodeOf: (value: unknown) => ScalarNode | undefined;

/**
 * A traced number as a script holds it. Arithmetic through the scalar runtime builds a node and computes its value at
 * once; anything that coerces it to a primitive outside the runtime records an escape and receives the plain value. It has
 * no field a script could read where a number has none, and it has those a script gave to numbers: `nodeOf` reads its node.
 * @public
 */
export class Scalar extends Number {
  static {
    nodeOf = (value) => (typeof value === 'object' && value !== null && #node in value ? value.#node : undefined);
    // A number's own answer, for scripts that ask it.
    Object.defineProperty(this.prototype, 'constructor', { value: Number });
    for (const name of ['toExponential', 'toFixed', 'toLocaleString', 'toPrecision', 'toString', 'valueOf'] as const) {
      Object.defineProperty(this.prototype, name, {
        value(this: Scalar, ...values: unknown[]): unknown {
          return Reflect.apply(Number.prototype[name], this.#escape(name), values);
        },
      });
    }
  }

  readonly #node: ScalarNode;

  /** Internal: the runtime and the tracer build nodes. */
  public constructor(fields: Omit<ScalarNode, 'id'>) {
    super(fields.value);
    this.#node = { ...fields, id: nextId };
    nextId += 1;
    fields.owner.nodeCreated();
  }

  public [Symbol.toPrimitive](hint: string): number | string {
    const value = this.#escape(`Symbol.toPrimitive(${hint})`);
    return hint === 'string' ? String(value) : value;
  }

  // eslint-disable-next-line @typescript-eslint/naming-convention -- the name JSON.stringify calls.
  public toJSON(): number {
    return this.#escape('toJSON');
  }

  #escape(detail: string): number {
    this.#node.owner.escape(this.#node, 'coercion', detail);
    return this.#node.value;
  }
}

/**
 * Whether a value is a traced scalar.
 * @param value - Any value.
 * @returns `true` for a `Scalar`.
 * @public
 */
export function isScalar(value: unknown): value is Scalar {
  return value instanceof Scalar;
}

/** The plain value of a scalar, or the value itself. */
export function plain(value: unknown): unknown {
  return nodeOf(value)?.value ?? value;
}

/** A scalar over operands, owned by the first traced operand's tracer. */
export function node(value: number, op: TraceOp, values: readonly unknown[]): Scalar {
  let owner: ScalarOwner | undefined;
  let parameters = empty;
  let reads = empty;
  let exact = (scalarOps as readonly string[]).includes(op);
  // A guard's arithmetic passes nodes, the runtime scalars; anything else is a number.
  const operands = values.map((item) => nodeOf(item) ?? (item as ScalarNode | number));
  for (const operand of operands) {
    if (typeof operand !== 'number') {
      owner ??= operand.owner;
      parameters = unionOf(parameters, operand.parameters);
      reads = unionOf(reads, operand.reads);
      exact &&= operand.exact;
    }
  }
  if (!owner) {
    throw new TypeError(`A traced "${op}" node needs at least one scalar operand.`);
  }
  return new Scalar({ owner, value, op, operands, parameters, reads, exact });
}

export const emptySet = empty;
