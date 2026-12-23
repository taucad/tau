/**
 * Lowering traced expressions onto the tape: every parameter node that has a live slot becomes a `slot` instruction,
 * every other node the instruction or instructions that compute it in 64-bit floats exactly as JavaScript does.
 */
import type { Arithmetic, Term } from '#tape.js';
import type { LiftExpression, LiftNode } from '#types.js';

/** Thrown for an expression the lift cannot carry: a geometry read or an operation outside the instruction set. */
export class Unliftable extends Error {
  public readonly reason: 'geometry-read' | 'no-rule';
  /** Whether the operation rounds (`round`, `floor`, `ceil`, `trunc`, `sign`): a value that steps. */
  public readonly rounding: boolean;

  public constructor(reason: 'geometry-read' | 'no-rule', message: string, rounding = false) {
    super(message);
    this.reason = reason;
    this.rounding = rounding;
  }
}

const roundingOps: ReadonlySet<string> = new Set(['round', 'floor', 'ceil', 'trunc', 'sign', 'fround']);

/** Resolves parameter nodes to slots. */
export type SlotResolver = (node: LiftNode) => Term | undefined;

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
 * @returns The lowering function.
 */
export function createLowering(math: Arithmetic, resolve: SlotResolver): (value: LiftExpression) => Term {
  const memo = new Map<LiftNode, Term>();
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
    if (value.op === 'parameter') {
      out = resolve(value) ?? math.term(value.value);
    } else if (value.op === 'read') {
      throw new Unliftable('geometry-read', `A value read from evaluated geometry (${String(value.label)}).`);
    } else if (value.op in unary) {
      out = math.tape.op(unary[value.op as keyof typeof unary], operands()[0]!);
    } else if (value.op in binary) {
      const [a, b] = operands();
      out = math.tape.op(binary[value.op as keyof typeof binary], a!, b);
    } else if (value.op === 'min' || value.op === 'max') {
      const items = operands();
      const pick = math[value.op];
      out = items[0]!;
      for (const item of items.slice(1)) {
        out = pick(out, item);
      }
    } else if (value.op === 'hypot') {
      let sum = math.term(0);
      for (const item of operands()) {
        sum = math.add(sum, math.mul(item, item));
      }
      out = math.sqrt(sum);
    } else {
      throw new Unliftable('no-rule', `The operation "${value.op}" has no instruction.`, roundingOps.has(value.op));
    }
    memo.set(value, out);
    return out;
  };
  return lower;
}
