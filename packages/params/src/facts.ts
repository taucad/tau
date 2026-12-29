/**
 * What can be decided about a formula of a model's `facts` without running the model: its unit, how far a rule lets a
 * parameter go, and which target comes first. Proved in `specs/lean/Params.lean`; `facts.differential.test.ts` holds
 * the two together.
 */
import { units } from '#units.js';
import type { UnitName } from '#units.js';

/** What Tau measures on a finished model. @public */
export type Measure = 'mass' | 'volume' | 'capacity' | 'area' | 'size.x' | 'size.y' | 'size.z';

/** Operators between two terms. @public */
export type BinaryOperator = '+' | '-' | '*' | '/' | '%' | '^' | '<=' | '>=' | '<' | '>' | '==' | '!=' | '&&' | '||';

/**
 * A worked-out value or a rule as plain JSON, the same from every language, so that it can be checked, shown and
 * proved without the language it was written in. `opaque` holds source text that only runs.
 * @public
 */
export type Term =
  | readonly ['n', number, UnitName?]
  | readonly ['pi']
  | readonly ['p', string]
  | readonly ['made', Measure, string?]
  | readonly ['opaque', string, ...Term[]]
  | readonly ['call', string, ...Term[]]
  | readonly ['!' | '-' | '+', Term]
  | readonly [BinaryOperator, Term, Term]
  | readonly ['?', Term, Term, Term];

/** The power of length, mass, time, angle, force and temperature. @public */
export type Dimension = readonly [
  length: number,
  mass: number,
  time: number,
  angle: number,
  force: number,
  heat: number,
];

/** What is measured, and in which of the model's own units. @public */
export const measures: Readonly<Record<Measure, UnitName>> = {
  mass: 'grams',
  volume: 'mm3',
  capacity: 'mm3',
  area: 'mm2',
  'size.x': 'mm',
  'size.y': 'mm',
  'size.z': 'mm',
};

const comparisons = new Set<unknown>(['<=', '>=', '<', '>', '==', '!=']);
const rules = new Set<unknown>([...comparisons, '&&', '||', '!']);
const mathNames = new Set(['min', 'max', 'hypot', 'abs', 'round', 'floor', 'ceil', 'sqrt', 'sin', 'cos', 'tan']);

/** Whether a formula is a rule: something that holds or does not. @public */
export const isRule = (term: Term): boolean => rules.has(term[0]);
/** Whether a function in a formula is one that Tau works out itself. @public */
export const isMathName = (name: string): boolean => mathNames.has(name);

const binaryOperators = new Set<unknown>(['+', '-', '*', '/', '%', '^', '&&', '||', ...comparisons]);

/** Whether untrusted JSON is a formula. @public */
export const isTerm = (value: unknown): value is Term => {
  if (!Array.isArray(value)) {
    return false;
  }
  const [op, ...parts] = value as unknown[];
  const [first, second] = parts;
  switch (op) {
    case 'n': {
      const hasUnit = parts.length === 2 && typeof second === 'string' && Object.hasOwn(units, second);
      return Number.isFinite(first) && (parts.length === 1 || hasUnit);
    }
    case 'pi': {
      return parts.length === 0;
    }
    case 'p': {
      return parts.length === 1 && typeof first === 'string';
    }
    case 'made': {
      const isPart = parts.length === 1 || (parts.length === 2 && typeof second === 'string');
      return typeof first === 'string' && Object.hasOwn(measures, first) && isPart;
    }
    case 'opaque':
    case 'call': {
      return typeof first === 'string' && parts.slice(1).every((part) => isTerm(part));
    }
    case '?': {
      return parts.length === 3 && parts.every((part) => isTerm(part));
    }
    default: {
      const isUnary = parts.length === 1 && (op === '-' || op === '+' || op === '!');
      return (isUnary || (parts.length === 2 && binaryOperators.has(op))) && parts.every((part) => isTerm(part));
    }
  }
};

const childrenOf = (term: Term): readonly Term[] => term.slice(1).filter((part): part is Term => Array.isArray(part));

const some = (term: Term, test: (term: Term) => boolean): boolean =>
  test(term) || childrenOf(term).some((child) => some(child, test));

/** The parameters in a formula, each once. @public */
export const parametersIn = (term: Term): string[] => [
  ...new Set(term[0] === 'p' ? [term[1]] : childrenOf(term).flatMap((child) => parametersIn(child))),
];
/** Whether a formula needs the finished model. @public */
export const isMeasured = (term: Term): boolean => some(term, ([op]) => op === 'made');
/** Whether a formula can only be had by running the model's own code. @public */
export const isOpaque = (term: Term): boolean => some(term, ([op]) => op === 'opaque');

const none: Dimension = [0, 0, 0, 0, 0, 0];
const angle: Dimension = [0, 0, 0, 1, 0, 0];

/** Whether two dimensions are the same. @public */
export const sameDimension = (a: Dimension, b: Dimension): boolean => a.every((power, index) => power === b[index]);
/** Whether a dimension is that of a plain number. @public */
export const isPlain = (dimension: Dimension): boolean => sameDimension(dimension, none);

const powers = (change: (power: number, index: number) => number, dimension: Dimension): Dimension =>
  dimension.map((power, index) => change(power, index)) as unknown as Dimension;

/**
 * The unit of a formula. `is`: it is one, and `loose` says that a number without a unit is a factor of it, which could
 * be a size: in `holes * 12` the 12 is millimetres for each hole. `ask`: two sides differ, and a loose number may
 * explain it. `clash`: they differ and nothing explains it. `unknown`: something in it has no unit.
 * @public
 */
export type Measured =
  | { readonly status: 'is'; readonly dimension: Dimension; readonly loose: boolean }
  | { readonly status: 'unknown' }
  | { readonly status: 'ask' | 'clash'; readonly left: Term; readonly right: Term; readonly why: Clash };

/** How two sides of a formula fail to go together. @public */
export type Clash =
  | { readonly kind: 'differ'; readonly left: Dimension; readonly right: Dimension; readonly word: string }
  | { readonly kind: 'degrees'; readonly name: string };

type Side = { readonly term: Term; readonly is: Measured };
const unknown: Measured = { status: 'unknown' };
const is = (dimension: Dimension, loose = false): Measured => ({ status: 'is', dimension, loose });

const worse = (a: Measured, b: Measured): Measured | undefined => {
  for (const status of ['clash', 'ask', 'unknown'] as const) {
    if (a.status === status) {
      return a;
    }
    if (b.status === status) {
      return b;
    }
  }
  return undefined;
};

/** Two things that have to be alike. A loose plain number takes the unit of what it stands beside. @public */
export const alike = (a: Side, b: Side, word = 'compares'): Measured => {
  const failed = worse(a.is, b.is);
  if ((failed ?? a.is.status !== 'is') || b.is.status !== 'is') {
    return failed ?? unknown;
  }
  const { dimension: left, loose: leftLoose } = a.is;
  const { dimension: right, loose: rightLoose } = b.is;
  if (sameDimension(left, right)) {
    return is(left, leftLoose && rightLoose);
  }
  if (leftLoose && isPlain(left)) {
    return b.is;
  }
  if (rightLoose && isPlain(right)) {
    return a.is;
  }
  return {
    status: leftLoose || rightLoose ? 'ask' : 'clash',
    left: a.term,
    right: b.term,
    why: { kind: 'differ', left, right, word },
  };
};

const product = (a: Measured, b: Measured, sign: 1 | -1): Measured => {
  const failed = worse(a, b);
  if ((failed ?? a.status !== 'is') || b.status !== 'is') {
    return failed ?? unknown;
  }
  return is(
    powers((power, index) => power + sign * b.dimension[index]!, a.dimension),
    a.loose || b.loose,
  );
};

const scaled = (a: Measured, factor: number): Measured => {
  if (a.status !== 'is') {
    return a;
  }
  const dimension = powers((power) => power * factor, a.dimension);
  return dimension.every((power) => Number.isInteger(power)) ? is(dimension, a.loose) : unknown;
};

/** How the parameters are measured, and whether `sin` takes degrees or radians. @public */
export type Reading = {
  readonly dimensionOf: (parameter: string) => Dimension | undefined;
  readonly trigonometry: 'degrees' | 'radians';
};

const words: Partial<Record<string, string>> = { '+': 'adds', '-': 'subtracts' };

/**
 * The unit of a formula, or why it has none.
 * @param term - The formula.
 * @param reading - How the parameters are measured.
 * @returns What it is measured in.
 * @public
 */
export const measuredIn = (term: Term, reading: Reading): Measured => {
  const at = (child: Term): Measured => measuredIn(child, reading);
  const side = (child: Term): Side => ({ term: child, is: at(child) });
  const allAlike = (children: readonly Term[], word?: string): Measured => {
    const [first, ...rest] = children.map((child) => side(child));
    if (!first) {
      return unknown;
    }
    let found = first.is;
    for (const next of rest) {
      found = alike({ term: first.term, is: found }, next, word);
    }
    return found;
  };
  switch (term[0]) {
    case 'n': {
      return term[2] ? is(units[term[2]].dimension) : is(none, true);
    }
    case 'pi': {
      return is(none);
    }
    case 'p': {
      const dimension = reading.dimensionOf(term[1]);
      return dimension ? is(dimension) : unknown;
    }
    case 'made': {
      return is(units[measures[term[1]]].dimension);
    }
    case 'opaque': {
      return unknown;
    }
    case '?': {
      const condition = at(term[1]);
      return condition.status === 'clash' || condition.status === 'ask'
        ? condition
        : allAlike([term[2], term[3]], 'gives');
    }
    case 'call': {
      return call(term, at, allAlike);
    }
    default: {
      const [op, left, right] = term;
      if (right === undefined) {
        return at(left);
      }
      if (op === '*' || op === '/') {
        return product(at(left), at(right), op === '*' ? 1 : -1);
      }
      if (op === '^') {
        return right[0] === 'n' ? scaled(at(left), right[1]) : unknown;
      }
      if (op === '&&' || op === '||') {
        return worse(at(left), at(right)) ?? is(none);
      }
      const both = alike(side(left), side(right), words[op]);
      return comparisons.has(op) && both.status === 'is' ? is(none) : both;
    }
  }
  function call(
    [, name, ...args]: Extract<Term, readonly ['call', ...unknown[]]>,
    measure: (child: Term) => Measured,
    together: (children: readonly Term[]) => Measured,
  ): Measured {
    const [first] = args;
    if (!first) {
      return unknown;
    }
    if (name === 'min' || name === 'max' || name === 'hypot') {
      return together(args);
    }
    if (name === 'length') {
      return is(none);
    }
    const inner = measure(first);
    if (name === 'sqrt') {
      return scaled(inner, 0.5);
    }
    if (name === 'sin' || name === 'cos' || name === 'tan') {
      if (inner.status !== 'is') {
        return inner;
      }
      return reading.trigonometry === 'radians' &&
        sameDimension(inner.dimension, angle) &&
        !some(first, ([op]) => op === 'pi')
        ? { status: 'clash', left: first, right: first, why: { kind: 'degrees', name } }
        : is(none);
    }
    return mathNames.has(name) ? inner : unknown;
  }
};

/** Settings of the parameters, in the model's own units. @public */
export type Settings = (parameter: string) => unknown;

const math = Math as unknown as Record<string, (...values: number[]) => number>;

const compute = (op: BinaryOperator, a: number, b: number): number | boolean => {
  switch (op) {
    case '+': {
      return a + b;
    }
    case '-': {
      return a - b;
    }
    case '*': {
      return a * b;
    }
    case '/': {
      return a / b;
    }
    case '%': {
      return a % b;
    }
    case '^': {
      return a ** b;
    }
    case '<=': {
      return a <= b;
    }
    case '>=': {
      return a >= b;
    }
    case '<': {
      return a < b;
    }
    case '>': {
      return a > b;
    }
    case '!=': {
      return a !== b;
    }
    default: {
      return a === b;
    }
  }
};

/**
 * Works a formula out. `sin` takes radians, whatever the model's own language takes.
 * @param term - The formula.
 * @param settings - The value of each parameter.
 * @returns The value, or nothing when it needs the finished model or the model's own code.
 * @public
 */
export const valueOf = (term: Term, settings: Settings): number | boolean | undefined => {
  const at = (child: Term): number | boolean | undefined => valueOf(child, settings);
  switch (term[0]) {
    case 'n': {
      return term[1] * (term[2] ? units[term[2]].size : 1);
    }
    case 'pi': {
      return Math.PI;
    }
    case 'p': {
      const value = settings(term[1]);
      return typeof value === 'number' || typeof value === 'boolean' ? value : undefined;
    }
    case 'made':
    case 'opaque': {
      return undefined;
    }
    case '?': {
      const condition = at(term[1]);
      return condition === undefined ? undefined : at(condition ? term[2] : term[3]);
    }
    case 'call': {
      const [, name, ...args] = term;
      if (name === 'length') {
        const text = args[0]?.[0] === 'p' ? settings(args[0][1]) : undefined;
        return typeof text === 'string' ? text.length : undefined;
      }
      const values = args.map((child) => at(child));
      if (!mathNames.has(name) || !values.every((value) => typeof value === 'number')) {
        return undefined;
      }
      return math[name]!(...values);
    }
    default: {
      const [op, left, right] = term;
      const a = at(left);
      if (right === undefined) {
        return a === undefined ? undefined : op === '!' ? !a : op === '-' ? -a : a;
      }
      const b = at(right);
      if (a === undefined || b === undefined) {
        return undefined;
      }
      if (op === '&&' || op === '||') {
        return op === '&&' ? Boolean(a && b) : Boolean(a || b);
      }
      return typeof a === 'number' && typeof b === 'number' ? compute(op as BinaryOperator, a, b) : undefined;
    }
  }
};

/** 0: the parameter is not in it. 1: straight. 2: anything else. */
const degree = (term: Term, name: string): number => {
  if (term[0] === 'p') {
    return term[1] === name ? 1 : 0;
  }
  if (!parametersIn(term).includes(name)) {
    return 0;
  }
  const [op, left, right] = term;
  if (op === '+' || op === '-') {
    return Math.max(degree(left, name), right ? degree(right, name) : 0);
  }
  if (op === '*') {
    return degree(left, name) + degree(right, name);
  }
  if (op === '/') {
    return degree(right, name) === 0 ? degree(left, name) : 2;
  }
  return 2;
};

/** An end for a slider. @public */
export type Limit = { readonly side: 'max' | 'min'; readonly at: number };

/**
 * How far a rule lets one parameter go while the others stay as they are. A limit never takes away a setting that
 * keeps the rule; a rule that is not straight in the parameter gives none.
 * @param rule - The rule.
 * @param name - The parameter.
 * @param settings - The value of each parameter.
 * @returns The ends it sets.
 * @public
 */
export const limitsOf = (rule: Term, name: string, settings: Settings): Limit[] => {
  const [op, left, right] = rule;
  if (op === '&&') {
    return [...limitsOf(left, name, settings), ...limitsOf(right, name, settings)];
  }
  if ((op !== '<=' && op !== '<' && op !== '>=' && op !== '>') || isMeasured(rule) || isOpaque(rule)) {
    return [];
  }
  const gap: Term = op.startsWith('<') ? ['-', left, right] : ['-', right, left];
  if (degree(gap, name) !== 1) {
    return [];
  }
  const at = (value: number): number | boolean | undefined =>
    valueOf(gap, (other) => (other === name ? value : settings(other)));
  const zero = at(0);
  const one = at(1);
  if (typeof zero !== 'number' || typeof one !== 'number') {
    return [];
  }
  const slope = one - zero;
  const end = -zero / slope;
  return slope === 0 || !Number.isFinite(end) ? [] : [{ side: slope > 0 ? 'max' : 'min', at: end }];
};

/** How far a parameter can go, and the names of the rules that end it before its range does. @public */
export type Room = {
  readonly min?: number;
  readonly max?: number;
  readonly minRule?: string;
  readonly maxRule?: string;
};

/**
 * How far a parameter can go with the others as they are: its range, less what breaks a rule. An end that a rule sets
 * lies on a step. When nothing in the range keeps every rule, the whole range is left.
 * @param rules - The rules by name.
 * @param name - The parameter.
 * @param settings - The value of each parameter.
 * @param field - The parameter's own range and step.
 * @returns Where its slider ends.
 * @public
 */
// oxlint-disable-next-line max-params -- As `limitsOf`, with the field it is about.
export const roomOf = (
  rules: ReadonlyArray<Readonly<{ name: string; value: Term }>>,
  name: string,
  settings: Settings,
  field: Readonly<{ min?: number; max?: number; step?: number }>,
): Room => {
  const { min, max, step } = field;
  const whole: Room = { ...(min !== undefined && { min }), ...(max !== undefined && { max }) };
  let room = whole;
  for (const rule of rules) {
    for (const { side, at } of limitsOf(rule.value, name, settings)) {
      // The nearest float may be a hair to the wrong side of a step.
      const steps = step === undefined ? 0 : at / step;
      if (side === 'max') {
        const end = step === undefined ? at : Math.min(at, Math.floor(steps + 1e-9) * step);
        room = room.max === undefined || end < room.max ? { ...room, max: end, maxRule: rule.name } : room;
      } else {
        const end = step === undefined ? at : Math.max(at, Math.ceil(steps - 1e-9) * step);
        room = room.min === undefined || end > room.min ? { ...room, min: end, minRule: rule.name } : room;
      }
    }
  }
  return room.min !== undefined && room.max !== undefined && room.min > room.max ? whole : room;
};

/** The order in which targets are worked out, or those that wait for each other. @public */
export type Order =
  | { readonly status: 'ok'; readonly order: readonly string[] }
  | { readonly status: 'stuck'; readonly stuck: readonly string[] };

/**
 * Puts targets in the order they have to be worked out.
 * @param waits - For each target, those it waits for.
 * @returns The order, or the targets that go round in a circle.
 * @public
 */
export const orderOf = (waits: ReadonlyMap<string, readonly string[]>): Order => {
  const rest = [...waits.keys()];
  const order: string[] = [];
  while (rest.length > 0) {
    const next = rest.findIndex((target) => waits.get(target)!.every((other) => !rest.includes(other)));
    if (next === -1) {
      return { status: 'stuck', stuck: rest };
    }
    order.push(...rest.splice(next, 1));
  }
  return { status: 'ok', order };
};
