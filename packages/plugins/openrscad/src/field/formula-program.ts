/* eslint-disable @typescript-eslint/naming-convention -- an operator is its own name. */
/**
 * Turns a formula into a list of steps and runs it over many points.
 *
 * Functions are written out where they are called and everything that does not depend on the point is worked out once, so
 * what is left is short and has no branches: it runs over a whole row of points at a time.
 */

import { FormulaError } from '#field/formula-source.js';
import type { Argument, Expression, FunctionParameter, Statement } from '#field/formula-source.js';

/** Steps before a formula is refused. */
const maximumSteps = 20_000;
/** Calls inside calls before a formula is refused. */
const maximumDepth = 200;
/** Points measured at a time. Few enough to stay in the processor's cache. */
const rowLength = 256;

const degrees = 180 / Math.PI;
const truth = (value: boolean): number => (value ? 1 : 0);
/** Half away from zero, as OpenSCAD rounds. */
const roundAway = (value: number): number => Math.sign(value) * Math.floor(Math.abs(value) + 0.5);

/** What each step does with one row, in a loop of its own so that the engine can compile each. */
type Unary = (out: Float64Array, a: Float64Array) => void;
type Binary = (out: Float64Array, a: Float64Array, b: Float64Array) => void;

/* oxlint-disable unicorn/no-for-loop, typescript/prefer-for-of -- these loops run for every point of a grid */
const unaries = {
  not(out, a) {
    for (let i = 0; i < out.length; i++) {
      out[i] = a[i] === 0 ? 1 : 0;
    }
  },
  abs(out, a) {
    for (let i = 0; i < out.length; i++) {
      out[i] = Math.abs(a[i]!);
    }
  },
  sign(out, a) {
    for (let i = 0; i < out.length; i++) {
      out[i] = a[i]! > 0 ? 1 : a[i]! < 0 ? -1 : 0;
    }
  },
  sin(out, a) {
    for (let i = 0; i < out.length; i++) {
      out[i] = Math.sin(a[i]! / degrees);
    }
  },
  cos(out, a) {
    for (let i = 0; i < out.length; i++) {
      out[i] = Math.cos(a[i]! / degrees);
    }
  },
  tan(out, a) {
    for (let i = 0; i < out.length; i++) {
      out[i] = Math.tan(a[i]! / degrees);
    }
  },
  asin(out, a) {
    for (let i = 0; i < out.length; i++) {
      out[i] = Math.asin(a[i]!) * degrees;
    }
  },
  acos(out, a) {
    for (let i = 0; i < out.length; i++) {
      out[i] = Math.acos(a[i]!) * degrees;
    }
  },
  atan(out, a) {
    for (let i = 0; i < out.length; i++) {
      out[i] = Math.atan(a[i]!) * degrees;
    }
  },
  sqrt(out, a) {
    for (let i = 0; i < out.length; i++) {
      out[i] = Math.sqrt(a[i]!);
    }
  },
  exp(out, a) {
    for (let i = 0; i < out.length; i++) {
      out[i] = Math.exp(a[i]!);
    }
  },
  ln(out, a) {
    for (let i = 0; i < out.length; i++) {
      out[i] = Math.log(a[i]!);
    }
  },
  log(out, a) {
    for (let i = 0; i < out.length; i++) {
      out[i] = Math.log10(a[i]!);
    }
  },
  floor(out, a) {
    for (let i = 0; i < out.length; i++) {
      out[i] = Math.floor(a[i]!);
    }
  },
  ceil(out, a) {
    for (let i = 0; i < out.length; i++) {
      out[i] = Math.ceil(a[i]!);
    }
  },
  round(out, a) {
    for (let i = 0; i < out.length; i++) {
      out[i] = roundAway(a[i]!);
    }
  },
} as const satisfies Record<string, Unary>;

const binaries = {
  '+'(out, a, b) {
    for (let i = 0; i < out.length; i++) {
      out[i] = a[i]! + b[i]!;
    }
  },
  '-'(out, a, b) {
    for (let i = 0; i < out.length; i++) {
      out[i] = a[i]! - b[i]!;
    }
  },
  '*'(out, a, b) {
    for (let i = 0; i < out.length; i++) {
      out[i] = a[i]! * b[i]!;
    }
  },
  '/'(out, a, b) {
    for (let i = 0; i < out.length; i++) {
      out[i] = a[i]! / b[i]!;
    }
  },
  '%'(out, a, b) {
    for (let i = 0; i < out.length; i++) {
      out[i] = a[i]! % b[i]!;
    }
  },
  '^'(out, a, b) {
    for (let i = 0; i < out.length; i++) {
      out[i] = a[i]! ** b[i]!;
    }
  },
  min(out, a, b) {
    for (let i = 0; i < out.length; i++) {
      out[i] = b[i]! < a[i]! ? b[i]! : a[i]!;
    }
  },
  max(out, a, b) {
    for (let i = 0; i < out.length; i++) {
      out[i] = b[i]! > a[i]! ? b[i]! : a[i]!;
    }
  },
  atan2(out, a, b) {
    for (let i = 0; i < out.length; i++) {
      out[i] = Math.atan2(a[i]!, b[i]!) * degrees;
    }
  },
  '=='(out, a, b) {
    for (let i = 0; i < out.length; i++) {
      out[i] = a[i] === b[i] ? 1 : 0;
    }
  },
  '!='(out, a, b) {
    for (let i = 0; i < out.length; i++) {
      out[i] = a[i] === b[i] ? 0 : 1;
    }
  },
  '<'(out, a, b) {
    for (let i = 0; i < out.length; i++) {
      out[i] = a[i]! < b[i]! ? 1 : 0;
    }
  },
  '<='(out, a, b) {
    for (let i = 0; i < out.length; i++) {
      out[i] = a[i]! <= b[i]! ? 1 : 0;
    }
  },
  '>'(out, a, b) {
    for (let i = 0; i < out.length; i++) {
      out[i] = a[i]! > b[i]! ? 1 : 0;
    }
  },
  '>='(out, a, b) {
    for (let i = 0; i < out.length; i++) {
      out[i] = a[i]! >= b[i]! ? 1 : 0;
    }
  },
  '&&'(out, a, b) {
    for (let i = 0; i < out.length; i++) {
      out[i] = a[i] !== 0 && b[i] !== 0 ? 1 : 0;
    }
  },
  '||'(out, a, b) {
    for (let i = 0; i < out.length; i++) {
      out[i] = a[i] !== 0 || b[i] !== 0 ? 1 : 0;
    }
  },
} as const satisfies Record<string, Binary>;
/* oxlint-enable unicorn/no-for-loop, typescript/prefer-for-of */

type UnaryName = keyof typeof unaries;
type BinaryName = keyof typeof binaries;

/** One step. What it works on are the numbers of earlier steps. */
type Step =
  | Readonly<{ kind: 'number'; value: number }>
  | Readonly<{ kind: 'axis'; axis: number }>
  | Readonly<{ kind: 'unary'; name: UnaryName; on: readonly [number] }>
  | Readonly<{ kind: 'binary'; name: BinaryName; on: readonly [number, number] }>
  | Readonly<{ kind: 'choice'; on: readonly [number, number, number] }>;

/** What an expression stands for while the formula is written out: the number of a step, text, or several of them. */
type Held = number | Readonly<{ text: string }> | readonly Held[];

const isVector = (held: Held): held is readonly Held[] => Array.isArray(held);
const isUnaryName = (name: string): name is UnaryName => name !== 'not' && Object.hasOwn(unaries, name);

type Scope = ReadonlyArray<readonly [name: string, value: Held]>;
type FormulaFunction = Readonly<{ parameters: readonly FunctionParameter[]; body: Expression }>;

class Compiler {
  public readonly steps: Step[] = [];
  public readonly globals = new Map<string, Held>();
  private readonly known = new Map<string, number>();
  private depth = 0;
  readonly #functions: ReadonlyMap<string, FormulaFunction>;

  public constructor(functions: ReadonlyMap<string, FormulaFunction>) {
    this.#functions = functions;
  }

  public axis(axis: number): number {
    return this.push({ kind: 'axis', axis });
  }

  /** What a step comes to, when it does not depend on the point. */
  public constant(held: Held | undefined): number | undefined {
    const step = typeof held === 'number' ? this.steps[held] : undefined;
    return step?.kind === 'number' ? step.value : undefined;
  }

  public value(expression: Expression, scope: Scope): Held {
    switch (expression.kind) {
      case 'number': {
        return this.number(expression.value);
      }
      case 'text': {
        return { text: expression.value };
      }
      case 'name': {
        const { name } = expression;
        const held = scope.findLast(([known]) => known === name)?.[1] ?? this.globals.get(name);
        if (held === undefined && name !== 'PI') {
          throw new FormulaError(`Nothing is called “${name}”`);
        }
        return held ?? this.number(Math.PI);
      }
      case 'vector': {
        return expression.items.map((item) => this.value(item, scope));
      }
      case 'unary': {
        const value = this.value(expression.value, scope);
        if (expression.operator === '!') {
          return this.unary('not', this.numeric(value));
        }
        return expression.operator === '+' ? value : this.scaled('*', value, this.number(-1));
      }
      case 'binary': {
        return this.binary(
          expression.operator,
          this.value(expression.left, scope),
          this.value(expression.right, scope),
        );
      }
      case 'choice': {
        const condition = this.numeric(this.value(expression.condition, scope));
        const known = this.constant(condition);
        // A choice that does not depend on the point is made now, and may hold anything.
        if (known !== undefined) {
          return this.value(known === 0 ? expression.no : expression.yes, scope);
        }
        const yes = this.numeric(this.value(expression.yes, scope));
        const no = this.numeric(this.value(expression.no, scope));
        return this.push({ kind: 'choice', on: [condition, yes, no] });
      }
      case 'index': {
        const base = this.value(expression.base, scope);
        const index = this.constant(this.numeric(this.value(expression.index, scope)));
        if (index === undefined) {
          throw new FormulaError('An index cannot depend on the point');
        }
        if (!isVector(base)) {
          throw new FormulaError('Only a vector has parts');
        }
        const item = base[index];
        if (item === undefined) {
          throw new FormulaError('The vector is not that long');
        }
        return item;
      }
      case 'let': {
        let inner = scope;
        for (const { name, value } of expression.bindings) {
          inner = [...inner, [name, this.value(value, inner)]];
        }
        return this.value(expression.body, inner);
      }
      case 'call': {
        return this.call(expression.name, expression.values, scope);
      }
    }
  }

  /** Call one of the file's own functions with values that are there already. */
  public expand(name: string, values: ReadonlyArray<Readonly<{ name?: string; value: Held }>>): Held {
    const formula = this.#functions.get(name);
    if (!formula) {
      throw new FormulaError(`There is no function “${name}”`);
    }
    if (this.depth >= maximumDepth) {
      throw new FormulaError(`“${name}” never ends`);
    }
    let place = 0;
    const scope = values.map(({ name: given, value }): readonly [string, Held] => {
      const parameter = given ?? formula.parameters[place++]?.name;
      if (parameter === undefined) {
        throw new FormulaError(`“${name}” is given too much`);
      }
      return [parameter, value];
    });
    this.depth++;
    for (const parameter of formula.parameters) {
      if (!scope.some(([known]) => known === parameter.name)) {
        if (!parameter.value) {
          throw new FormulaError(`“${name}” needs “${parameter.name}”`);
        }
        scope.push([parameter.name, this.value(parameter.value, [])]);
      }
    }
    const answer = this.value(formula.body, scope);
    this.depth--;
    return answer;
  }

  /** Only the steps that the answer needs, the answer last. */
  public finish(answer: number): Step[] {
    const needed = new Set([answer]);
    for (let at = answer; at >= 0; at--) {
      const step = this.steps[at]!;
      if (needed.has(at) && 'on' in step) {
        for (const one of step.on) {
          needed.add(one);
        }
      }
    }
    const renamed = new Map([...needed].toSorted((a, b) => a - b).map((at, place) => [at, place]));
    return [...renamed.keys()].map((at): Step => {
      const step = this.steps[at]!;
      const to = (one: number): number => renamed.get(one)!;
      switch (step.kind) {
        case 'unary': {
          return { ...step, on: [to(step.on[0])] };
        }
        case 'binary': {
          return { ...step, on: [to(step.on[0]), to(step.on[1])] };
        }
        case 'choice': {
          return { ...step, on: [to(step.on[0]), to(step.on[1]), to(step.on[2])] };
        }
        default: {
          return step;
        }
      }
    });
  }

  private push(step: Step): number {
    const key = JSON.stringify(step.kind === 'number' ? String(step.value) : step);
    const known = this.known.get(key);
    if (known !== undefined) {
      return known;
    }
    if (this.steps.length >= maximumSteps) {
      throw new FormulaError('The formula is too long');
    }
    this.known.set(key, this.steps.length);
    this.steps.push(step);
    return this.steps.length - 1;
  }

  private number(value: number): number {
    // One zero, so that equal formulas are equal.
    return this.push({ kind: 'number', value: value === 0 ? 0 : value });
  }

  private numeric(held: Held): number {
    if (typeof held !== 'number') {
      throw new FormulaError('A number belongs here');
    }
    return held;
  }

  private unary(name: UnaryName, on: number): number {
    const known = this.constant(on);
    if (known === undefined) {
      return this.push({ kind: 'unary', name, on: [on] });
    }
    const out = new Float64Array(1);
    unaries[name](out, Float64Array.of(known));
    return this.number(out[0]!);
  }

  private pair(name: BinaryName, left: number, right: number): number {
    const [a, b] = [this.constant(left), this.constant(right)];
    if (a === undefined || b === undefined) {
      return this.push({ kind: 'binary', name, on: [left, right] });
    }
    const out = new Float64Array(1);
    binaries[name](out, Float64Array.of(a), Float64Array.of(b));
    return this.number(out[0]!);
  }

  /** A step on numbers, or on each number of vectors. */
  private each(name: BinaryName, left: Held, right: Held): Held {
    if (typeof left === 'number' && typeof right === 'number') {
      return this.pair(name, left, right);
    }
    if (isVector(left) && isVector(right) && left.length === right.length) {
      return left.map((one, at) => this.each(name, one, right[at]!));
    }
    throw new FormulaError('These two values do not go together');
  }

  private scaled(name: '*' | '/', held: Held, by: number): Held {
    if (typeof held === 'number') {
      return this.pair(name, held, by);
    }
    if (isVector(held)) {
      return held.map((one) => this.scaled(name, one, by));
    }
    throw new FormulaError('Text has no size');
  }

  private binary(operator: BinaryName, left: Held, right: Held): Held {
    const areTexts = typeof left === 'object' && 'text' in left && typeof right === 'object' && 'text' in right;
    if (areTexts && (operator === '==' || operator === '!=')) {
      return this.number(truth((left.text === right.text) === (operator === '==')));
    }
    if (operator === '*') {
      if (typeof right === 'number') {
        return this.scaled('*', left, right);
      }
      if (typeof left === 'number') {
        return this.scaled('*', right, left);
      }
      const products = this.each('*', left, right);
      if (isVector(products) && products.length > 0) {
        let [sum] = products as [Held];
        for (const one of products.slice(1)) {
          sum = this.each('+', sum, one);
        }
        return sum;
      }
      throw new FormulaError('These two values do not go together');
    }
    if (operator === '/') {
      if (typeof right !== 'number') {
        throw new FormulaError('Only a number can divide');
      }
      return this.scaled('/', left, right);
    }
    if (typeof left === 'number' && typeof right === 'number') {
      return this.pair(operator, left, right);
    }
    if (operator === '+' || operator === '-') {
      return this.each(operator, left, right);
    }
    throw new FormulaError('These two values do not go together');
  }

  private call(name: string, written: readonly Argument[], scope: Scope): Held {
    const values = written.map(({ name: given, value }) => ({
      ...(given === undefined ? {} : { name: given }),
      value: this.value(value, scope),
    }));
    if (this.#functions.has(name)) {
      return this.expand(name, values);
    }
    const plain = values.map(({ value }) => value);
    const [first, second] = plain;
    if (name === 'min' || name === 'max') {
      const items = plain.length === 1 && first !== undefined && isVector(first) ? first : plain;
      if (items.length === 0) {
        throw new FormulaError('There is nothing to compare');
      }
      let [best] = items as [Held];
      for (const one of items.slice(1)) {
        best = this.pair(name, this.numeric(best), this.numeric(one));
      }
      return best;
    }
    if (name === 'norm') {
      if (plain.length !== 1 || first === undefined || !isVector(first)) {
        throw new FormulaError('“norm” takes one vector');
      }
      return this.unary('sqrt', this.numeric(this.binary('*', first, first)));
    }
    if (name === 'pow' || name === 'atan2') {
      if (plain.length !== 2 || typeof first !== 'number' || typeof second !== 'number') {
        throw new FormulaError(`“${name}” takes two numbers`);
      }
      return this.pair(name === 'pow' ? '^' : 'atan2', first, second);
    }
    if (!isUnaryName(name)) {
      throw new FormulaError(`There is no function “${name}”`);
    }
    if (plain.length !== 1 || typeof first !== 'number') {
      throw new FormulaError(`“${name}” takes one number`);
    }
    return this.unary(name, first);
  }
}

/** A point, or a size along each axis. */
export type Triple = readonly [number, number, number];

/** A formula that is ready to run, and what its file says about it. */
export type FormulaProgram = Readonly<{
  steps: readonly Step[];
  bounds: readonly [low: Triple, high: Triple];
  /** How finely to look, when the file says. */
  step?: number;
  /** The id of what the solid is made of, when the file says. */
  material?: string;
}>;

/** An error with the line of the statement that it happened in. */
const onLine = <T>(line: number | undefined, work: () => T): T => {
  try {
    return work();
  } catch (error) {
    throw error instanceof FormulaError && error.line === undefined ? new FormulaError(error.message, line) : error;
  }
};

/** What a file declares, with the files that it brings in. */
export type Declarations = Readonly<{
  /** In the order of first writing; the last value wins, as in OpenSCAD. */
  values: ReadonlyMap<string, Readonly<{ value: Expression; line?: number }>>;
  functions: ReadonlyMap<string, FormulaFunction & Readonly<{ line?: number }>>;
}>;

/**
 * Gather what a file can see.
 *
 * @param statements - The file's own statements.
 * @param open - The statements of a file that it names, or `undefined` when that is not there.
 * @returns The values and functions.
 */
export const gatherDeclarations = (
  statements: readonly Statement[],
  open: (path: string, from: string) => Readonly<{ key: string; statements: readonly Statement[] }> | undefined,
): Declarations => {
  const values = new Map<string, Readonly<{ value: Expression; line?: number }>>();
  const functions = new Map<string, FormulaFunction & Readonly<{ line?: number }>>();
  // oxlint-disable-next-line max-params -- It calls itself with each of these changed.
  const gather = (list: readonly Statement[], key: string, bringsValues: boolean, above: readonly string[]): void => {
    for (const statement of list) {
      // A line means something only in the file that the model starts in.
      const line = above.length === 0 ? { line: statement.line } : {};
      if (statement.kind === 'value') {
        if (bringsValues) {
          values.set(statement.name, { value: statement.value, ...line });
        }
      } else if (statement.kind === 'function') {
        const { name, parameters, body } = statement;
        functions.set(name, { parameters, body, ...line });
      } else {
        const file = open(statement.path, key);
        if (file && above.includes(file.key)) {
          throw new FormulaError(`“${file.key}” includes itself`);
        }
        if (file) {
          gather(file.statements, file.key, bringsValues && statement.kind === 'include', [...above, file.key]);
        }
      }
    }
  };
  gather(statements, '', true, []);
  return { values, functions };
};

/**
 * Write a formula out as steps.
 *
 * @param declarations - What its file can see.
 * @param overrides - Values that a person set, by name.
 * @returns The program.
 * @throws FormulaError where something is missing or cannot be worked out.
 */
export const compileFormula = (
  declarations: Declarations,
  overrides: Readonly<Record<string, unknown>> = {},
): FormulaProgram => {
  const compiler = new Compiler(declarations.functions);
  for (const [name, { value, line }] of declarations.values) {
    // `$fn` and its like mean something to OpenSCAD only.
    if (!name.startsWith('$')) {
      const expression = Object.hasOwn(overrides, name) ? expressionOf(overrides[name], name) : value;
      compiler.globals.set(
        name,
        onLine(line, () => compiler.value(expression, [])),
      );
    }
  }
  const field = declarations.functions.get('field');
  if (!field) {
    throw new FormulaError('The formula needs a function “field(p)”');
  }
  const answer = onLine(field.line, () => {
    const held = compiler.expand('field', [{ value: [0, 1, 2].map((axis) => compiler.axis(axis)) }]);
    if (typeof held !== 'number') {
      throw new FormulaError('“field” should give one number');
    }
    return held;
  });
  const corner = (held: Held | undefined): Triple | undefined => {
    if (held === undefined || !isVector(held) || held.length !== 3) {
      return undefined;
    }
    const [x, y, z] = held.map((one) => compiler.constant(one));
    return x === undefined || y === undefined || z === undefined ? undefined : [x, y, z];
  };
  const bounds = compiler.globals.get('bounds');
  const corners = bounds !== undefined && isVector(bounds) && bounds.length === 2 ? bounds : [];
  const [low, high] = [corner(corners[0]), corner(corners[1])];
  if (!low || !high) {
    throw new FormulaError(
      'The formula needs “bounds”, two corners of the space it fills',
      declarations.values.get('bounds')?.line,
    );
  }
  const step = compiler.constant(compiler.globals.get('step'));
  const material = compiler.globals.get('material');
  return {
    steps: compiler.finish(answer),
    bounds: [low, high],
    ...(step === undefined ? {} : { step }),
    ...(typeof material === 'object' && 'text' in material ? { material: material.text } : {}),
  };
};

const expressionOf = (value: unknown, name: string): Expression => {
  if (typeof value === 'number' || typeof value === 'boolean') {
    return { kind: 'number', value: Number(value) };
  }
  if (typeof value === 'string') {
    return { kind: 'text', value };
  }
  if (Array.isArray(value)) {
    return { kind: 'vector', items: value.map((one: unknown) => expressionOf(one, name)) };
  }
  throw new FormulaError(`“${name}” cannot be set to that`);
};

/**
 * Get a program ready to measure many points.
 *
 * @param program - The steps.
 * @returns A function that writes the field at each point, given three numbers for each, and gives the answers back.
 */
export const fieldRunner = ({ steps }: Pick<FormulaProgram, 'steps'>): ((points: Float64Array) => Float64Array) => {
  const rows = steps.map((step) => new Float64Array(rowLength).fill(step.kind === 'number' ? step.value : 0));
  const answer = rows.at(-1)!;
  return (points) => {
    const count = points.length / 3;
    const out = new Float64Array(count);
    for (let start = 0; start < count; start += rowLength) {
      const length = Math.min(rowLength, count - start);
      for (const [at, step] of steps.entries()) {
        const row = rows[at]!;
        switch (step.kind) {
          case 'number': {
            break;
          }
          case 'axis': {
            for (let i = 0; i < length; i++) {
              row[i] = points[(start + i) * 3 + step.axis]!;
            }
            break;
          }
          case 'unary': {
            unaries[step.name](row, rows[step.on[0]]!);
            break;
          }
          case 'binary': {
            binaries[step.name](row, rows[step.on[0]]!, rows[step.on[1]]!);
            break;
          }
          case 'choice': {
            const [condition, yes, no] = [rows[step.on[0]]!, rows[step.on[1]]!, rows[step.on[2]]!];
            for (let i = 0; i < length; i++) {
              row[i] = condition[i] === 0 ? no[i]! : yes[i]!;
            }
          }
        }
      }
      out.set(answer.subarray(0, length), start);
    }
    return out;
  };
};
