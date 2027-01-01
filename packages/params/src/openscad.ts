/**
 * Reads an OpenSCAD model: the Customizer's own comments, and three things OpenSCAD already has room for.
 *
 * ```openscad
 * // Outer width (mm)                      the unit, in brackets at the end of the line above
 * inside = width - 2 * wall;               a worked-out value, shown when its line above ends in a unit
 * assert(width >= 40, "the bolts fit");    a rule, with its name
 * // Weight (g), by changing wall          a target
 * ```
 */
import { readCustomizer } from '#customizer.js';
import { isMathName, isOpaque } from '#facts.js';
import type { BinaryOperator, Term } from '#facts.js';
import type { FactReading, ParameterReading, Problem, Reading, TargetReading } from '#document.js';
import { isLikeUnit, nearest, noUnit, unitOf, units } from '#units.js';
import type { UnitName } from '#units.js';

type Token = { readonly text: string; readonly line: number };

const lex = (source: string): Token[] => {
  const pattern =
    /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|\d+\.?\d*(?:[eE][-+]?\d+)?|\.\d+(?:[eE][-+]?\d+)?|[A-Za-z_$][\w$]*|<=|>=|==|!=|&&|\|\||[^\s\w]/gu;
  const tokens: Token[] = [];
  let line = 1;
  let from = 0;
  for (const match of source.matchAll(pattern)) {
    for (; from < match.index; from++) {
      if (source[from] === '\n') {
        line++;
      }
    }
    tokens.push({ text: match[0], line });
  }
  return tokens;
};

class Unreadable extends Error {}
class Circle extends Error {
  public readonly ring: readonly string[];

  public constructor(ring: readonly string[]) {
    super(ring.join(' → '));
    this.ring = ring;
  }
}
class Missing extends Error {}

const levels: ReadonlyArray<readonly BinaryOperator[]> = [
  ['||'],
  ['&&'],
  ['==', '!='],
  ['<', '>', '<=', '>='],
  ['+', '-'],
  ['*', '/', '%'],
];

const textOfString = (token: string): string => {
  try {
    return JSON.parse(token) as string;
  } catch {
    return token.slice(1, -1);
  }
};

/** How many names of one model are followed before the rest is left to the running model. */
const maximumSteps = 5000;

/** One expression as the shared tree. Names that are not parameters are followed. */
const parseTerm = (
  code: readonly Token[],
  start: number,
  known: (name: string) => Term,
): { readonly term: Term; readonly end: number } => {
  let index = start;
  const next = (): string | undefined => code[index]?.text;
  const take = (text: string): void => {
    if (next() !== text) {
      throw new Unreadable(`expected ${text}`);
    }
    index++;
  };
  const negated = (term: Term): Term => (term[0] === 'n' && !term[2] ? ['n', -term[1]] : ['-', term]);
  const call = (name: string): Term => {
    const args: Term[] = [];
    while (next() !== ')') {
      args.push(ternary());
      if (next() === ',') {
        index++;
      } else if (next() !== ')') {
        throw new Unreadable('expected , or )');
      }
    }
    index++;
    return isMathName(name) && name !== 'hypot' ? ['call', name, ...args] : ['opaque', `${name}(…)`, ...args];
  };
  const atom = (): Term => {
    const token = next();
    if (token === undefined) {
      throw new Unreadable('the end');
    }
    index++;
    if (token === '(') {
      const term = ternary();
      take(')');
      return term;
    }
    if (/^[\d.]/u.test(token)) {
      return ['n', Number(token)];
    }
    if (token === 'PI') {
      return ['pi'];
    }
    if (/^[A-Za-z_$]/u.test(token)) {
      if (next() !== '(') {
        return known(token);
      }
      index++;
      return call(token);
    }
    throw new Unreadable(`cannot read ${token}`);
  };
  const power = (): Term => {
    const base = atom();
    if (next() !== '^') {
      return base;
    }
    index++;
    return ['^', base, unary()];
  };
  const unary = (): Term => {
    const token = next();
    if (token === '-' || token === '+' || token === '!') {
      index++;
      const inner = unary();
      return token === '-' ? negated(inner) : token === '!' ? ['!', inner] : inner;
    }
    return power();
  };
  const binary = (level: number): Term => {
    const operators = levels[level];
    if (!operators) {
      return unary();
    }
    let left = binary(level + 1);
    for (;;) {
      const operator = operators.find((one) => one === next());
      if (!operator) {
        return left;
      }
      index++;
      left = [operator, left, binary(level + 1)];
    }
  };
  const ternary = (): Term => {
    const condition = binary(0);
    if (next() !== '?') {
      return condition;
    }
    index++;
    const yes = ternary();
    take(':');
    return ['?', condition, yes, ternary()];
  };
  return { term: ternary(), end: index };
};

/** A plain value that ends the statement: a number, a text, a switch or a list of numbers. */
const literalAt = (code: readonly Token[], start: number): unknown => {
  const one = (at: number): readonly [value: unknown, end: number] => {
    const isNegative = code[at]?.text === '-';
    const text = code[isNegative ? at + 1 : at]?.text ?? '';
    const end = isNegative ? at + 2 : at + 1;
    if (/^[\d.]/u.test(text)) {
      return [isNegative ? -Number(text) : Number(text), end];
    }
    if (isNegative) {
      return [undefined, end];
    }
    if (text === 'true' || text === 'false') {
      return [text === 'true', end];
    }
    return [text.startsWith('"') ? textOfString(text) : undefined, end];
  };
  if (code[start]?.text !== '[') {
    const [value, end] = one(start);
    return code[end]?.text === ';' ? value : undefined;
  }
  const list: number[] = [];
  let at = start + 1;
  for (;;) {
    const [value, end] = one(at);
    if (typeof value !== 'number') {
      return undefined;
    }
    list.push(value);
    if (code[end]?.text === ']') {
      return code[end + 1]?.text === ';' ? list : undefined;
    }
    if (code[end]?.text !== ',') {
      return undefined;
    }
    at = end + 1;
  }
};

type Said = {
  readonly description?: string;
  readonly unit?: UnitName;
  readonly isTarget?: boolean;
  readonly free?: string;
};
type Assignment = { readonly name: string; readonly line: number; readonly at: number };

/** An OpenSCAD model as read, and whether it says in what its numbers are measured. @public */
export type OpenScadReading = {
  readonly reading: Reading;
  /** Whether a parameter has a unit or a target. Without one, a model means what it always did in OpenSCAD. */
  readonly isAuthored: boolean;
};

/**
 * Reads the parameters, worked-out values, rules and targets of an OpenSCAD model. Nothing runs.
 * @param source - The text of the model.
 * @returns What it found.
 * @public
 */
export const readOpenScad = (source: string): OpenScadReading => {
  const parameters: ParameterReading[] = [];
  const facts: FactReading[] = [];
  const targets: TargetReading[] = [];
  const problems: Problem[] = [];
  const lines = source.split(/\r?\n/u);
  const tokens = lex(source);
  const code = tokens.filter(({ text }) => !text.startsWith('//') && !text.startsWith('/*'));
  // Parameters end where the first body begins, as in OpenSCAD.
  const stop = code.find(({ text }) => text === '{')?.line ?? Number.POSITIVE_INFINITY;
  const groups = tokens
    .filter(({ text }) => /^\/\*[^\n]*\*\/$/u.test(text) && /\[.*?\]/u.test(text))
    .map(({ text, line }) => ({
      line,
      name: [...text.matchAll(/\[(.*?)\]/gu)].map((match) => match[1]!.trim()).join('-'),
    }));
  const groupAt = (line: number): string | undefined => groups.findLast((group) => group.line <= line)?.name;

  const assignments = new Map<string, Assignment>();
  const asserts: Array<{ readonly line: number; readonly at: number }> = [];
  let depth = 0;
  for (const [index, { text, line }] of code.entries()) {
    if (text === 'assert' && line < stop && code[index + 1]?.text === '(') {
      asserts.push({ line, at: index + 2 });
    }
    depth += '([{'.includes(text) ? 1 : ')]}'.includes(text) ? -1 : 0;
    const before = code[index - 1]?.text;
    const isStart = before === undefined || before === ';' || before === '}' || before === '>';
    if (depth === 0 && isStart && /^[A-Za-z_$]/u.test(text) && code[index + 1]?.text === '=') {
      // The last one wins, as in OpenSCAD.
      assignments.set(text, { name: text, line, at: index + 2 });
    }
  }

  const said = (line: number, value?: unknown): Said => {
    const above = lines[line - 2] ?? '';
    const words = above.startsWith('//') ? above.slice(2).trim() : '';
    const match = /^(.*?)\s*\(([^()]+)\)(?:,?\s+by changing(?:\s+(\w+))?)?$/u.exec(words);
    if (!match) {
      return words === '' ? {} : { description: words };
    }
    const [, before, inside, free] = match;
    const unit = unitOf(inside!.trim());
    const isTarget = /\bby changing\b/u.test(words);
    if (unit) {
      return { ...(before && { description: before }), unit, isTarget, ...(free && { free }) };
    }
    // Brackets hold all sorts of words. Only something that looks like a unit written wrongly is worth a complaint.
    if (isLikeUnit(inside!)) {
      problems.push({
        code: 'NO_SUCH_UNIT',
        line: line - 1,
        message: noUnit(inside!, value, (number, name) => `${number} with (${units[name].sign.trim() || name})`),
      });
    }
    return { description: words, isTarget, ...(free && { free }) };
  };

  const own = new Set<string>();
  for (const { name, line, at } of assignments.values()) {
    const group = groupAt(line);
    const value = literalAt(code, at);
    if (line >= stop || name.startsWith('$') || group === 'Hidden' || value === undefined) {
      continue;
    }
    const text = (lines[line - 1] ?? '').replaceAll(/"(?:\\.|[^"\\])*"/gu, (string) => '_'.repeat(string.length));
    const comment = text.indexOf('//');
    const beside = comment === -1 ? '' : (lines[line - 1] ?? '').slice(comment + 2).trim();
    const { isTarget, free, ...words } = said(line, value);
    const read = readCustomizer(beside, value);
    // OpenSCAD takes any words in brackets for choices. A list without the value in it is a remark.
    const isRemark = read.choices !== undefined && !beside.startsWith('[');
    parameters.push({
      path: [name],
      line,
      value,
      ...words,
      ...(isRemark ? {} : read),
      ...(group && group !== 'Global' && { group }),
    });
    const lost = /^\[[^\]]*\]\s*(\S.*)$/u.exec(beside)?.[1];
    if (lost && isLikeUnit(lost)) {
      problems.push({
        code: 'SLIDER_LOST',
        line,
        message: `“${lost}” after the ] takes the slider away in OpenSCAD. Put it in the line above, as in // Width (mm)`,
      });
    }
    own.add(name);
    if (isTarget) {
      targets.push({
        name,
        line,
        ...(free && { free }),
        isParameter: true,
        measured: ['pi'],
        wanted: { value, ...(words.unit && { unit: words.unit }), ...(read.range && { range: read.range }) },
      });
    }
  }

  let steps = 0;
  const follow =
    (path: readonly string[]) =>
    (name: string): Term => {
      if (own.has(name)) {
        return ['p', name];
      }
      if (name === 'true' || name === 'false') {
        return ['opaque', name];
      }
      const assignment = assignments.get(name);
      if (!assignment) {
        const near = nearest(name, [...own]);
        throw new Missing(`${name} is not a parameter or a value.${near ? ` Did you mean ${near}?` : ''}`);
      }
      if (path.includes(name)) {
        throw new Circle([...path.slice(path.indexOf(name)), name]);
      }
      // Values made of values made of values double at every step, so the whole reading has an end.
      steps++;
      return steps > maximumSteps || path.length > 60
        ? ['opaque', name]
        : parseTerm(code, assignment.at, follow([...path, name])).term;
    };
  const circles = new Set<string>();
  const termAt = (
    { line, at }: { readonly line: number; readonly at: number },
    path: readonly string[],
  ): ReturnType<typeof parseTerm> | undefined => {
    try {
      return parseTerm(code, at, follow(path));
    } catch (error) {
      if (error instanceof Circle) {
        const key = error.ring.slice(1).toSorted().join('\0');
        if (!circles.has(key)) {
          circles.add(key);
          problems.push({
            code: 'GO_ROUND_IN_A_CIRCLE',
            line,
            message: `These values need each other: ${error.message}. Give one of them a number`,
          });
        }
      } else if (error instanceof Missing) {
        problems.push({ code: 'NO_SUCH_PARAMETER', line, message: error.message });
      } else if (!(error instanceof Unreadable)) {
        throw error;
      }
      return undefined;
    }
  };

  const workedOut = new Map<string, Term>();
  for (const assignment of assignments.values()) {
    const { name, line, at } = assignment;
    if (line >= stop || own.has(name) || name.startsWith('$') || literalAt(code, at) !== undefined) {
      continue;
    }
    const { unit, description } = said(line);
    const found = unit && termAt(assignment, [name]);
    if (found) {
      workedOut.set(name, found.term);
      facts.push({ name: description ?? name, line, term: found.term, isRule: false, unit });
    }
  }
  for (const { line, at } of asserts) {
    const found = termAt({ line, at }, []);
    if (found) {
      const name = code[found.end]?.text === ',' ? code[found.end + 1]?.text : undefined;
      facts.push({ name: name?.startsWith('"') ? textOfString(name) : 'rule', line, term: found.term, isRule: true });
    }
  }
  const measuredTargets = targets.flatMap((target): TargetReading[] => {
    const of = target.name.replace(/^wanted_/u, '');
    const measured: Term | undefined =
      of === 'mass' || of === 'volume' || of === 'capacity' ? ['made', of] : workedOut.get(of);
    if (!measured) {
      problems.push({
        code: 'NOTHING_MEASURED',
        line: target.line,
        message: `${target.name} is a target, but nothing says how it is measured. Call it mass, volume or capacity, or wanted_ and the name of a worked-out value`,
      });
      return [];
    }
    return [{ ...target, measured }];
  });
  const reading: Reading = {
    language: 'openscad',
    converts: false,
    trigonometry: 'degrees',
    parameters,
    facts,
    targets: measuredTargets,
    problems,
    notes: [],
  };
  return { reading, isAuthored: targets.length > 0 || parameters.some(({ unit }) => unit !== undefined) };
};

const degree: Term = ['/', ['pi'], ['n', 180]];

/** The same formula with angles in radians, as `valueOf` takes them. */
const inRadians = (term: Term): Term => {
  if (term[0] === '?') {
    return ['?', inRadians(term[1]), inRadians(term[2]), inRadians(term[3])];
  }
  if (term[0] === 'call') {
    const [, name, ...args] = term;
    const inner = args.map((one) => inRadians(one));
    return [
      'call',
      name,
      ...(['sin', 'cos', 'tan'].includes(name) ? inner.map((one): Term => ['*', one, degree]) : inner),
    ];
  }
  if (term[0] === '!' || (term[0] === '-' && term[2] === undefined)) {
    return [term[0], inRadians(term[1])];
  }
  const [operator, left, right] = term;
  return Array.isArray(left) && Array.isArray(right)
    ? ([operator, inRadians(left as unknown as Term), inRadians(right as unknown as Term)] as unknown as Term)
    : term;
};

/**
 * Reads one formula as OpenSCAD writes it, such as `(shaft + fit) / 2`, for `valueOf`. Angles are degrees, as in
 * OpenSCAD.
 * @param source - The formula: one value, or a list such as `[0, 0, height]`.
 * @returns A term for each value, with names as they are written, or nothing when it cannot be read.
 * @public
 */
export const readFormula = (source: string): readonly Term[] | undefined => {
  const code = lex(source);
  const isList = code[0]?.text === '[';
  const terms: Term[] = [];
  let at = isList ? 1 : 0;
  try {
    for (;;) {
      const { term, end } = parseTerm(code, at, (name) => {
        if (name === 'true' || name === 'false') {
          return name === 'true' ? ['==', ['n', 0], ['n', 0]] : ['!=', ['n', 0], ['n', 0]];
        }
        return ['p', name];
      });
      if (isOpaque(term)) {
        return undefined;
      }
      terms.push(inRadians(term));
      const after = code[end]?.text;
      if (isList && after === ',') {
        at = end + 1;
      } else {
        const isWhole = isList ? after === ']' && end === code.length - 1 : end === code.length;
        return isWhole ? terms : undefined;
      }
    }
  } catch (error) {
    if (error instanceof Unreadable) {
      return undefined;
    }
    throw error;
  }
};
