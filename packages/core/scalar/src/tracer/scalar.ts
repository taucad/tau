/**
 * The traced scalar: a 64-bit value with the expression that computed it. Promoted from X1's `Scalar`
 * (`x1-traced-scalars/evidence/scalar.ts`), with the parameter set kept as indices and the owning tracer on the node
 * so that the runtime needs no global trace state.
 */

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

/** Where a scalar escaped to a plain number or string. */
export type ScalarEscapeCategory = 'coercion' | 'string' | 'json' | 'bitwise' | 'key' | 'library';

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
  left: Scalar | number;
  right: Scalar | number;
  detail: string;
}>;

/** What a scalar asks of the tracer that owns it. */
export type ScalarOwner = {
  nodeCreated(): void;
  escape(scalar: Scalar, category: ScalarEscapeCategory, detail: string): void;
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

let nextId = 1;

/**
 * A traced number. Arithmetic through the scalar runtime builds a node and computes its value at once; anything that
 * coerces it to a primitive outside the runtime records an escape and receives the plain value.
 * @public
 */
export class Scalar {
  /** The value, exactly as untraced code computes it. */
  public readonly value: number;
  /** Stable id within one process. */
  public readonly id: number;
  /** The operation that produced it. */
  public readonly op: TraceOp;
  /** Its operands. */
  public readonly operands: ReadonlyArray<Scalar | number>;
  /** Indices of the parameters it depends on. */
  public readonly parameters: ReadonlySet<number>;
  /** Indices of the parameters a geometry read it depends on may depend on (conservative). */
  public readonly reads: ReadonlySet<number>;
  /** The tracer that owns it. */
  public readonly owner: ScalarOwner;
  /** For a parameter: its index. For a read: a label. */
  public readonly label: number | string | undefined;

  /** Internal: the runtime and the tracer build nodes. */
  public constructor(
    fields: Readonly<{
      owner: ScalarOwner;
      value: number;
      op: TraceOp;
      operands: ReadonlyArray<Scalar | number>;
      parameters: ReadonlySet<number>;
      reads: ReadonlySet<number>;
      label?: number | string;
    }>,
  ) {
    this.owner = fields.owner;
    this.value = fields.value;
    this.id = nextId;
    nextId += 1;
    this.op = fields.op;
    this.operands = fields.operands;
    this.parameters = fields.parameters;
    this.reads = fields.reads;
    this.label = fields.label;
    fields.owner.nodeCreated();
  }

  public valueOf(): number {
    this.owner.escape(this, 'coercion', 'valueOf');
    return this.value;
  }

  public [Symbol.toPrimitive](hint: string): number | string {
    this.owner.escape(this, hint === 'string' ? 'string' : 'coercion', `Symbol.toPrimitive(${hint})`);
    return hint === 'string' ? String(this.value) : this.value;
  }

  public toString(radix?: number): string {
    this.owner.escape(this, 'string', 'toString');
    return this.value.toString(radix);
  }

  public toFixed(digits?: number): string {
    this.owner.escape(this, 'string', 'toFixed');
    return this.value.toFixed(digits);
  }

  public toPrecision(precision?: number): string {
    this.owner.escape(this, 'string', 'toPrecision');
    return this.value.toPrecision(precision);
  }

  public toExponential(digits?: number): string {
    this.owner.escape(this, 'string', 'toExponential');
    return this.value.toExponential(digits);
  }

  public toLocaleString(locales?: Intl.LocalesArgument, options?: Intl.NumberFormatOptions): string {
    this.owner.escape(this, 'string', 'toLocaleString');
    return this.value.toLocaleString(locales, options);
  }

  // eslint-disable-next-line @typescript-eslint/naming-convention -- the name JSON.stringify calls.
  public toJSON(): number {
    this.owner.escape(this, 'json', 'toJSON');
    return this.value;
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
  return value instanceof Scalar ? value.value : value;
}

/** A node over operands, owned by the first scalar operand's tracer. */
export function node(value: number, op: TraceOp, operands: ReadonlyArray<Scalar | number>): Scalar {
  let owner: ScalarOwner | undefined;
  let parameters = empty;
  let reads = empty;
  for (const operand of operands) {
    if (operand instanceof Scalar) {
      owner ??= operand.owner;
      parameters = unionOf(parameters, operand.parameters);
      reads = unionOf(reads, operand.reads);
    }
  }
  if (!owner) {
    throw new TypeError(`A traced "${op}" node needs at least one scalar operand.`);
  }
  return new Scalar({ owner, value, op, operands, parameters, reads });
}

export const emptySet = empty;
