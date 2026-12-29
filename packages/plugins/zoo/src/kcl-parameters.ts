/**
 * Reads the parameters of a KCL model from its parsed program: numbers with a unit suffix, `///` descriptions, and what
 * an annotation such as `@(min = 60mm, max = 200mm, group = "Look")` says. A worked-out value with a `///` line is shown,
 * and an `assert` with an `error` is a rule.
 */
import type { Expr } from '@taucad/kcl-wasm-lib/bindings/Expr';
import type { LiteralValue } from '@taucad/kcl-wasm-lib/bindings/LiteralValue';
import type { Node } from '@taucad/kcl-wasm-lib/bindings/Node';
import type { NumericSuffix } from '@taucad/kcl-wasm-lib/bindings/NumericSuffix';
import type { Program } from '@taucad/kcl-wasm-lib/bindings/Program';
import type { FactReading, ParameterReading, Problem, Reading, TargetReading } from '@taucad/params/document';
import { isMathName } from '@taucad/params/facts';
import type { BinaryOperator, Term } from '@taucad/params/facts';
import { noUnit, unitOf, units } from '@taucad/params/units';
import type { UnitName } from '@taucad/params/units';

const suffixUnits: Partial<Record<NumericSuffix, UnitName>> = {
  /* eslint-disable @typescript-eslint/naming-convention -- KCL's own names */
  Mm: 'mm',
  Cm: 'cm',
  M: 'm',
  Inch: 'inch',
  Deg: 'deg',
  Count: 'count',
  /* eslint-enable @typescript-eslint/naming-convention -- end of KCL's names */
};

const operators: Readonly<Record<string, BinaryOperator>> = {
  '+': '+',
  '-': '-',
  '*': '*',
  '/': '/',
  '%': '%',
  '^': '^',
  '==': '==',
  '!=': '!=',
  '>': '>',
  '>=': '>=',
  '<': '<',
  '<=': '<=',
  '&': '&&',
  '|': '||',
};

const comparisons: Readonly<Record<string, BinaryOperator>> = {
  isLessThan: '<',
  isLessThanOrEqual: '<=',
  isGreaterThan: '>',
  isGreaterThanOrEqual: '>=',
  isEqualTo: '==',
};

type Item = Program['body'][number];
type Declaration = Extract<Item, { type: 'VariableDeclaration' }>;
type Given = { readonly value: number | string | boolean; readonly unit?: UnitName };

const givenIn = (literal: LiteralValue): Given => {
  if (typeof literal !== 'object') {
    return { value: literal };
  }
  const unit = suffixUnits[literal.suffix];
  return { value: literal.value, ...(unit && { unit }) };
};

/** A plain value in an annotation: a number with or without a unit, a text, or a list of them. */
const literalIn = (expression: Expr | undefined): Given | readonly Given[] | undefined => {
  switch (expression?.type) {
    case 'Literal': {
      return givenIn(expression.value);
    }
    case 'UnaryExpression': {
      const inner = literalIn(expression.argument);
      return expression.operator === '-' && inner && 'value' in inner && typeof inner.value === 'number'
        ? { ...inner, value: -inner.value }
        : undefined;
    }
    case 'ArrayExpression': {
      const all = expression.elements.map((element) => literalIn(element));
      return all.every((one): one is Given => one !== undefined && 'value' in one) ? all : undefined;
    }
    default: {
      return undefined;
    }
  }
};

const descriptionOf = (comments: readonly string[] | undefined): string =>
  (comments ?? [])
    .filter((comment) => comment.startsWith('///'))
    .map((comment) => comment.slice(3).trim())
    .filter(Boolean)
    .join(' ');

const annotationOf = (item: Node<Record<string, unknown>>): { said: Map<string, Expr>; description: string } => {
  const attributes = item.outerAttrs ?? [];
  const said = new Map<string, Expr>();
  for (const attribute of attributes) {
    // `@(…)` without a name is about the value below it; `@no_std` and its like are not.
    for (const property of attribute.name ? [] : (attribute.properties ?? [])) {
      said.set(property.key.name, property.value);
    }
  }
  const comments = [...attributes.flatMap((attribute) => attribute.preComments ?? []), ...(item.preComments ?? [])];
  return { said, description: descriptionOf(comments) };
};

/** How many expressions of one model are read before the rest is left to the running model. */
const maximumSteps = 20_000;

const annotationWords = ['min', 'max', 'step', 'choices', 'group', 'unit', 'solve'];

/** A KCL model as read, and whether it says in what its numbers are measured. */
export type KclParameterReading = { readonly reading: Reading; readonly isAuthored: boolean };

/**
 * Reads the parameters, worked-out values, rules and targets of a KCL model. Nothing runs.
 * @param program - The program as KCL's own parser gives it.
 * @param source - Its text, for line numbers.
 * @returns What it found.
 */
export const readKclParameters = (program: Program, source: string): KclParameterReading => {
  const parameters: ParameterReading[] = [];
  const facts: FactReading[] = [];
  const targets: TargetReading[] = [];
  const problems: Problem[] = [];
  const lineAt = (position: number): number => source.slice(0, position).split('\n').length;

  const declarations = new Map<string, Declaration>();
  for (const item of program.body) {
    if (item.type === 'VariableDeclaration') {
      declarations.set(item.declaration.id.name, item);
    }
  }
  const unitsOfParameters = new Map<string, UnitName | undefined>();

  const textAt = (node: { readonly start: number; readonly end: number }): string => source.slice(node.start, node.end);
  const named = (name: string, path: readonly string[]): Term => {
    if (unitsOfParameters.has(name)) {
      // KCL turns inches into millimetres where they meet; the document has the number as it is written.
      const unit = unitsOfParameters.get(name);
      const size = unit ? units[unit].size : 1;
      return size === 1 ? ['p', name] : ['*', ['p', name], ['n', size]];
    }
    const declaration = declarations.get(name);
    if (name === 'PI') {
      return ['pi'];
    }
    return declaration && !path.includes(name)
      ? termOf(declaration.declaration.init, [...path, name])
      : ['opaque', name];
  };
  // Values made of values made of values double at every step, so the whole reading has an end.
  let steps = 0;
  const termOf = (expression: Expr, path: readonly string[] = []): Term => {
    steps++;
    if (steps > maximumSteps || path.length > 60) {
      return ['opaque', textAt(expression)];
    }
    const next = (inner: Expr): Term => termOf(inner, path);
    switch (expression.type) {
      case 'Literal': {
        const { value, unit } = givenIn(expression.value);
        return typeof value === 'number'
          ? unit && unit !== 'count'
            ? ['n', value, unit]
            : ['n', value]
          : ['opaque', textAt(expression)];
      }
      case 'Name': {
        return expression.path.length === 0 ? named(expression.name.name, path) : ['opaque', textAt(expression)];
      }
      case 'BinaryExpression': {
        const operator = operators[expression.operator];
        return operator ? [operator, next(expression.left), next(expression.right)] : ['opaque', textAt(expression)];
      }
      case 'UnaryExpression': {
        const inner = next(expression.argument);
        return expression.operator === '+' ? inner : [expression.operator, inner];
      }
      case 'CallExpressionKw': {
        const { name } = expression.callee.name;
        const { unlabeled } = expression;
        const args = unlabeled?.type === 'ArrayExpression' ? unlabeled.elements : unlabeled ? [unlabeled] : [];
        return isMathName(name) && args.length > 0 && expression.arguments.length === 0
          ? ['call', name, ...args.map((argument) => next(argument))]
          : ['opaque', textAt(expression)];
      }
      default: {
        return ['opaque', textAt(expression)];
      }
    }
  };

  const addParameter = (item: Declaration, given: Given): void => {
    const { name } = item.declaration.id;
    const { said, description } = annotationOf(item);
    const line = lineAt(item.declaration.start);
    const unknown = [...said.keys()].find((key) => !annotationWords.includes(key));
    if (unknown !== undefined) {
      problems.push({
        code: 'NO_SUCH_OPTION',
        line,
        message: `${name} has no option “${unknown}”. There are: ${annotationWords.join(', ')}`,
      });
    }
    const textOf = (key: string): string | undefined => {
      const found = literalIn(said.get(key));
      return found && 'value' in found && typeof found.value === 'string' ? found.value : undefined;
    };
    const word = textOf('unit');
    if (word !== undefined && !unitOf(word)) {
      problems.push({
        code: 'NO_SUCH_UNIT',
        line,
        message: noUnit(
          word,
          given.value,
          (value, unit) => `${value} with unit = "${units[unit].sign.trim() || unit}"`,
        ),
      });
    }
    const unit = given.unit ?? (word === undefined ? undefined : unitOf(word));
    // `min = 1in` beside a value in millimetres is 25.4.
    const numberOf = (key: string): number | undefined => {
      const found = literalIn(said.get(key));
      if (!found || !('value' in found) || typeof found.value !== 'number') {
        return undefined;
      }
      return found.unit && unit ? (found.value * units[found.unit].size) / units[unit].size : found.value;
    };
    const [low, high, step] = [numberOf('min'), numberOf('max'), numberOf('step')];
    const range: ParameterReading['range'] =
      low === undefined && high === undefined
        ? undefined
        : [low ?? Number.NEGATIVE_INFINITY, high ?? Number.POSITIVE_INFINITY];
    const choices = literalIn(said.get('choices'));
    const group = textOf('group');
    parameters.push({
      path: [name],
      line,
      value: given.value,
      ...(unit && { unit }),
      ...(range && { range }),
      ...(step !== undefined && { step }),
      ...(choices && !('value' in choices) && { choices: choices.map(({ value }) => ({ value })) }),
      ...(description && { description }),
      ...(group && { group }),
    });
    unitsOfParameters.set(name, unit);
    if (said.has('solve')) {
      const free = textOf('solve');
      targets.push({
        name,
        line,
        ...(free && { free }),
        isParameter: true,
        measured: ['pi'],
        wanted: { value: given.value, ...(unit && { unit }), ...(range && { range }) },
      });
    }
  };

  let isAuthored = false;
  for (const item of declarations.values()) {
    const { init } = item.declaration;
    if (init.type === 'Literal') {
      const given = givenIn(init.value);
      addParameter(item, given);
      isAuthored ||= given.unit !== undefined || annotationOf(item).said.size > 0;
    }
  }
  for (const item of declarations.values()) {
    const { init, id } = item.declaration;
    const { description } = annotationOf(item);
    if (init.type !== 'Literal' && description) {
      const term = termOf(init, [id.name]);
      // A solid or a sketch with a description is not a number.
      if (term[0] !== 'opaque') {
        facts.push({ name: description, line: lineAt(item.declaration.start), term, isRule: false });
      }
    }
  }
  for (const item of program.body) {
    const call = item.type === 'ExpressionStatement' ? item.expression : undefined;
    if (call?.type !== 'CallExpressionKw' || call.callee.name.name !== 'assert' || !call.unlabeled) {
      continue;
    }
    const measured = termOf(call.unlabeled);
    let name = 'rule';
    let rule: Term | undefined;
    for (const { label, arg } of call.arguments) {
      const word = label?.name ?? '';
      const text = literalIn(arg);
      if (word === 'error' && text && 'value' in text && typeof text.value === 'string') {
        name = text.value;
      }
      const operator = comparisons[word];
      if (operator) {
        const part: Term = [operator, measured, termOf(arg)];
        rule = rule ? ['&&', rule, part] : part;
      }
    }
    if (rule) {
      facts.push({ name, line: lineAt(call.start), term: rule, isRule: true });
    }
  }
  const measuredTargets = targets.flatMap((target): TargetReading[] => {
    const of = target.name.replace(/^wanted/u, '').replace(/^_/u, '');
    const declaration = declarations.get(of) ?? declarations.get(of.charAt(0).toLowerCase() + of.slice(1)) ?? undefined;
    const measured: Term | undefined =
      of === 'mass' || of === 'volume' || of === 'capacity'
        ? ['made', of]
        : declaration && declaration.declaration.init.type !== 'Literal'
          ? termOf(declaration.declaration.init, [of])
          : undefined;
    if (!measured) {
      problems.push({
        code: 'NOTHING_MEASURED',
        line: target.line,
        message: `${target.name} is a target, but nothing says how it is measured. Call it mass, volume or capacity, or wanted and the name of a worked-out value`,
      });
      return [];
    }
    return [{ ...target, measured }];
  });
  const reading: Reading = {
    language: 'kcl',
    converts: false,
    trigonometry: 'degrees',
    parameters,
    facts,
    targets: measuredTargets,
    problems,
    notes: [],
  };
  return { reading, isAuthored };
};
