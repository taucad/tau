/**
 * Lowering traced expressions onto the tape: every parameter node that has a live slot becomes a `slot` instruction,
 * every other node the instruction or instructions that compute it in 64-bit floats exactly as JavaScript does.
 */
import type { Arithmetic, Term } from '#tape.js';
import type { LiftExpression, LiftInput, LiftNode } from '#types.js';

/** Thrown for an expression the lift cannot carry: a geometry read or an operation outside the instruction set. */
export class Unliftable extends Error {
  public readonly reason: 'geometry-read' | 'no-rule';

  public constructor(reason: 'geometry-read' | 'no-rule', message: string) {
    super(message);
    this.reason = reason;
  }
}

/** Resolves parameter nodes to slots; `exact` refuses one whose value the program rounds. */
export type SlotResolver = (node: LiftNode, exact?: boolean) => Term | undefined;

/**
 * Whether a value is an expression node.
 * @param value - Any value.
 * @returns `true` for a node.
 */
export function isLiftNode(value: unknown): value is LiftNode {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { value?: unknown }).value === 'number' &&
    typeof (value as { op?: unknown }).op === 'string' &&
    Array.isArray((value as { operands?: unknown }).operands)
  );
}

/**
 * Whether a value is a number or an expression node.
 * @param value - Any value.
 * @returns `true` for a lift expression.
 */
export function isLiftExpression(value: unknown): value is LiftExpression {
  return typeof value === 'number' || isLiftNode(value);
}

const unary = {
  neg: 'neg',
  sqrt: 'sqrt',
  sin: 'sin',
  cos: 'cos',
  tan: 'tan',
  asin: 'asin',
  acos: 'acos',
  atan: 'atan',
  abs: 'abs',
  exp: 'exp',
  log: 'log',
} as const;

const binary = {
  add: 'add',
  sub: 'sub',
  mul: 'mul',
  div: 'div',
  mod: 'mod',
  pow: 'pow',
  atan2: 'atan2',
} as const;

/**
 * A lowering function with a memo, so a shared node becomes one register.
 * @param math - The arithmetic of the tape.
 * @param resolve - The slot of a parameter node, or `undefined` for a parameter with no live slot.
 * @param exact - Refuse what the program would round otherwise than JavaScript does, by as little as one bit: near
 * equality a script test decided on such a value could go the other way.
 * @param read - The number behind a value read from evaluated geometry, by its label.
 * @returns The lowering function.
 */
// oxlint-disable-next-line max-params -- what a node of each kind stands for.
export function createLowering(
  math: Arithmetic,
  resolve: SlotResolver,
  exact = false,
  read?: (label: string) => Term | undefined,
): (value: LiftExpression) => Term {
  const memo = new Map<LiftNode, Term>();
  /** Whether the program computes a node bit for bit as the script does, so that the kernel is given the same number. */
  const given = new Map<LiftNode, boolean>();
  const isGiven = (value: LiftExpression): boolean => typeof value === 'number' || given.get(value)!;
  const lower = (value: LiftExpression): Term => {
    if (typeof value === 'number') {
      return math.term(value);
    }
    const hit = memo.get(value);
    if (hit) {
      return hit;
    }
    const operands = (): Term[] => value.operands.map((operand) => lower(operand));
    let out: Term;
    let isSame = value.op !== 'read' && value.op !== 'hypot';
    if (value.op === 'parameter') {
      out = resolve(value, exact) ?? math.term(value.value);
      // A scaled one is divided, where the script has the number itself.
      isSame = out.v === value.value && !math.tape.isOwn(out);
    } else if (value.op === 'read') {
      const known = read?.(String(value.label));
      if (!known) {
        throw new Unliftable('geometry-read', `A value read from evaluated geometry (${String(value.label)}).`);
      }
      out = known;
    } else if (value.op in unary) {
      out = math.tape.scriptOp(unary[value.op as keyof typeof unary], operands()[0]!);
    } else if (value.op in binary) {
      const [a, b] = operands();
      out = math.tape.scriptOp(binary[value.op as keyof typeof binary], a!, b);
    } else if (value.op === 'min' || value.op === 'max') {
      const items = operands();
      out = items[0]!;
      for (const item of items.slice(1)) {
        out = math.tape.scriptOp(value.op, out, item);
      }
    } else if (value.op === 'hypot' && !exact) {
      let sum = math.term(0);
      for (const item of operands()) {
        sum = math.add(sum, math.mul(item, item));
      }
      out = math.sqrt(sum);
    } else {
      throw new Unliftable('no-rule', `The operation "${value.op}" has no instruction.`);
    }
    memo.set(value, out);
    given.set(value, isSame && value.operands.every((operand) => isGiven(operand)));
    return out;
  };
  return (value) => {
    const out = lower(value);
    // What a guard of the script tests is no number that the kernel is given.
    if (!exact && isGiven(value)) {
      math.tape.name({ name: 'given', reg: out.r });
    }
    return out;
  };
}

/**
 * Collect the parameter pointers an expression depends on.
 * @param value - The expression.
 * @param input - The lift input (for parameter indices).
 * @param out - Where to add them.
 * @param seen - The nodes visited: expressions share them, and a walk that forgets takes exponential time.
 */
// oxlint-disable-next-line max-params -- the recursion's own state.
export function pointersOf(
  value: unknown,
  input: Pick<LiftInput, 'parameters'>,
  out: Set<string>,
  seen = new Set<unknown>(),
): void {
  if (isLiftNode(value)) {
    if (seen.has(value)) {
      return;
    }
    seen.add(value);
    if (value.op === 'parameter') {
      const { label } = value;
      const pointer = typeof label === 'number' ? input.parameters?.[label] : label;
      if (pointer !== undefined) {
        out.add(pointer);
      }
    }
    for (const operand of value.operands) {
      pointersOf(operand, input, out, seen);
    }
  } else if (Array.isArray(value)) {
    for (const item of value) {
      pointersOf(item, input, out, seen);
    }
  } else if (typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype) {
    for (const item of Object.values(value)) {
      pointersOf(item, input, out, seen);
    }
  }
}
