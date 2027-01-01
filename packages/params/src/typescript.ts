/**
 * Reads `defaultParams` and `facts` out of a TypeScript or JavaScript model. Nothing runs.
 */
import type { SyntaxNode } from '@lezer/common';
import { parser } from '@lezer/javascript';
import { readCustomizer } from '#customizer.js';
import { createParameterDocument, titleOf } from '#document.js';
import type {
  Amount,
  FactReading,
  ParameterDocument,
  ParameterReading,
  Problem,
  Reading,
  TargetReading,
} from '#document.js';
import { isMathName, isRule, measures } from '#facts.js';
import type { BinaryOperator, Measure, Term } from '#facts.js';
import { isUnitName, noUnit, unitOf, units } from '#units.js';
import type { UnitName } from '#units.js';

/** How many expressions of one model are read before the rest is left to the running model. */
const maximumSteps = 20_000;

/** The module a model imports its units from. @public */
export const paramsModule = '@taucad/params';

// `defaultParameters` is the older name that the kernels still take.
const parameterNames = ['defaultParams', 'defaultParameters'];
const options = ['step', 'changes'];
// Units that a document can hold and an author cannot call.
const notCallable = new Set<UnitName>(['m', 'mm2', 'mm3', 'percent']);
const operators = new Map<string, BinaryOperator>([
  ['===', '=='],
  ['!==', '!='],
  ['**', '^'],
  ...(['+', '-', '*', '/', '%', '<=', '>=', '<', '>', '==', '!=', '&&', '||'] as const).map((op) => [op, op] as const),
]);
const wrappers = new Set(['as', 'satisfies']);

type Callable = { readonly parameters: readonly SyntaxNode[]; readonly body: SyntaxNode | undefined };
type Scope = ReadonlyMap<string, Term>;
type Writable<T> = { -readonly [Key in keyof T]: T[Key] };

const isComment = (node: SyntaxNode): boolean => node.name === 'LineComment' || node.name === 'BlockComment';
const childrenOf = (node: SyntaxNode): SyntaxNode[] => {
  const children: SyntaxNode[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling) {
    children.push(child);
  }
  return children;
};
const partsOf = (node: SyntaxNode): SyntaxNode[] =>
  childrenOf(node).filter((child) => !isComment(child) && /^[A-Z]/u.test(child.name));

const describeComment = (text: string): string =>
  text.startsWith('//')
    ? text.slice(2).trim()
    : text
        .replaceAll(/^\/\*+|\*+\/$/gu, '')
        .replaceAll(/^\s*\* ?/gmu, '')
        .trim()
        .replaceAll(/\s+/gu, ' ');

/** Wrappers that change nothing: brackets, `as`, `satisfies` and `!`. */
const bare = (node: SyntaxNode | undefined): SyntaxNode | undefined => {
  if (!node) {
    return undefined;
  }
  const isWrapped =
    node.name === 'ParenthesizedExpression' ||
    (node.name === 'BinaryExpression' && childrenOf(node).some((child) => wrappers.has(child.name))) ||
    (node.name === 'PostfixExpression' && childrenOf(node).at(-1)?.name === 'LogicOp');
  return isWrapped ? bare(partsOf(node)[0]) : node;
};

const functionOf = (node: SyntaxNode | undefined): Callable | undefined => {
  if (node?.name !== 'ArrowFunction' && node?.name !== 'FunctionDeclaration' && node?.name !== 'FunctionExpression') {
    return undefined;
  }
  const list = node.getChild('ParamList');
  const parameters = list
    ? childrenOf(list).filter(({ name }) => name === 'VariableDefinition' || name === 'ObjectPattern')
    : childrenOf(node).filter(({ name }) => name === 'VariableDefinition');
  return { parameters, body: node.lastChild ?? undefined };
};

const createReader = (source: string, dialect: string) => {
  const tree = parser.configure({ dialect }).parse(source);
  const problems: Problem[] = [];
  const notes: Problem[] = [];
  const starts = [0];
  for (let at = source.indexOf('\n'); at !== -1; at = source.indexOf('\n', at + 1)) {
    starts.push(at + 1);
  }
  const lineAt = (position: number): number => {
    let [low, high] = [0, starts.length];
    while (high - low > 1) {
      const middle = Math.floor((low + high) / 2);
      if (starts[middle]! <= position) {
        low = middle;
      } else {
        high = middle;
      }
    }
    return low + 1;
  };
  const text = (node: SyntaxNode): string => source.slice(node.from, node.to);
  const lineOf = (node: SyntaxNode): number => lineAt(node.from);
  const wrong = (code: string, node: SyntaxNode, message: string): void => {
    problems.push({ code, line: lineOf(node), message });
  };
  const note = (node: SyntaxNode, message: string): void => {
    notes.push({ code: 'READ_WHEN_IT_RUNS', line: lineOf(node), message });
  };

  // What a helper is called here, so that `import { mm as millimetres }` still works.
  const helpers = new Map<string, string>();
  const imported = new Set<string>();
  const values = new Map<string, SyntaxNode>();
  const ourImports: SyntaxNode[] = [];
  const addImport = (node: SyntaxNode): void => {
    const from = node.getChild('String');
    const isOurs = from !== null && text(from).slice(1, -1) === paramsModule;
    if (isOurs) {
      ourImports.push(node);
    }
    const group = node.getChild('ImportGroup');
    for (const one of node.getChildren('VariableDefinition')) {
      imported.add(text(one));
    }
    let original: string | undefined;
    for (const one of group ? partsOf(group) : []) {
      if (one.name === 'VariableName') {
        original = text(one);
      } else if (one.name === 'VariableDefinition') {
        imported.add(text(one));
        if (isOurs) {
          helpers.set(text(one), original ?? text(one));
        }
        original = undefined;
      }
    }
  };
  /** `const a = 1, b = 2;` as its names and values. */
  const declaredIn = (node: SyntaxNode): Array<readonly [name: string, value: SyntaxNode]> => {
    const found: Array<readonly [string, SyntaxNode]> = [];
    let name: string | undefined;
    let hasEquals = false;
    for (const child of childrenOf(node)) {
      if (child.name === 'VariableDefinition') {
        name = text(child);
        hasEquals = false;
      } else if (child.name === 'Equals') {
        hasEquals = true;
      } else if (name !== undefined && hasEquals && !isComment(child)) {
        found.push([name, child]);
        name = undefined;
      }
    }
    return found;
  };
  for (const node of childrenOf(tree.topNode)) {
    if (node.name === 'ImportDeclaration') {
      addImport(node);
      continue;
    }
    const statement = node.name === 'ExportDeclaration' ? (partsOf(node)[0] ?? node) : node;
    if (statement.name === 'VariableDeclaration') {
      for (const [name, value] of declaredIn(statement)) {
        values.set(name, value);
      }
    } else if (statement.name === 'FunctionDeclaration') {
      const name = statement.getChild('VariableDefinition');
      if (name) {
        values.set(text(name), statement);
      }
    }
  }

  const stringOf = (node: SyntaxNode): string => {
    const inner = text(node).slice(1, -1);
    return inner.replaceAll(/\\(?:u\{[\dA-Fa-f]+\}|u[\dA-Fa-f]{4}|x[\dA-Fa-f]{2}|[\s\S])/gu, (escape) => {
      const code = /^\\[ux]\{?([\dA-Fa-f]+)/u.exec(escape)?.[1];
      return code === undefined
        ? (plainEscapes.get(escape.slice(1)) ?? escape.slice(1))
        : String.fromCodePoint(Number.parseInt(code, 16));
    });
  };
  const operatorOf = (node: SyntaxNode): string | undefined => {
    const operator = childrenOf(node).find(({ name }) => name.endsWith('Op'));
    return operator && text(operator);
  };

  // Values made of values made of values double at every step, so the whole reading has an end.
  let steps = 0;
  const isSpent = (): boolean => ++steps > maximumSteps;

  const literal = (node: SyntaxNode | undefined, depth = 0): unknown => {
    const it = bare(node);
    if (!it || depth > 20 || isSpent()) {
      return undefined;
    }
    switch (it.name) {
      case 'Number': {
        return Number(text(it).replaceAll('_', ''));
      }
      case 'String': {
        return stringOf(it);
      }
      case 'TemplateString': {
        return it.getChild('Interpolation') ? undefined : stringOf(it);
      }
      case 'BooleanLiteral': {
        return text(it) === 'true';
      }
      case 'VariableName': {
        return text(it) === 'Infinity' ? Number.POSITIVE_INFINITY : literal(values.get(text(it)), depth + 1);
      }
      case 'UnaryExpression': {
        const value = literal(partsOf(it).at(-1), depth + 1);
        return operatorOf(it) === '-' && typeof value === 'number' ? -value : undefined;
      }
      case 'ArrayExpression': {
        const all = partsOf(it).map((one) => literal(one, depth + 1));
        return all.includes(undefined) ? undefined : all;
      }
      case 'BinaryExpression': {
        const [left, , right] = partsOf(it);
        const [a, b] = [literal(left, depth + 1), literal(right, depth + 1)];
        if (typeof a !== 'number' || typeof b !== 'number') {
          return undefined;
        }
        const operator = operatorOf(it);
        const all: Partial<Record<string, number>> = { '+': a + b, '-': a - b, '*': a * b, '/': a / b };
        return operator === undefined ? undefined : all[operator];
      }
      default: {
        return undefined;
      }
    }
  };

  const objectOf = (node: SyntaxNode | undefined): SyntaxNode | undefined => {
    const it = bare(node);
    return it?.name === 'ObjectExpression' ? it : undefined;
  };
  const nameOf = (property: SyntaxNode): string | undefined => {
    const name = partsOf(property)[0];
    if (name?.name === 'PropertyDefinition') {
      return text(name);
    }
    return name?.name === 'String' ? stringOf(name) : name?.name === 'Number' ? text(name) : undefined;
  };
  /** The value of `name: value`, and nothing for a method, a spread or a short form. */
  const valueIn = (property: SyntaxNode): SyntaxNode | undefined =>
    childrenOf(property).some(({ name }) => name === ':') ? partsOf(property)[1] : undefined;
  const argumentsOf = (call: SyntaxNode): SyntaxNode[] => {
    const list = call.getChild('ArgList');
    return list ? partsOf(list) : [];
  };
  const helperOf = (node: SyntaxNode | undefined): string | undefined => {
    const callee = node?.name === 'CallExpression' ? node.firstChild : undefined;
    return callee?.name === 'VariableName' ? helpers.get(text(callee)) : undefined;
  };
  const isUnitHelper = (name: string | undefined): name is UnitName =>
    name !== undefined && isUnitName(name) && !notCallable.has(name);

  type Found = Amount & { readonly isFailed?: boolean };
  const choicesIn = (call: SyntaxNode): Found => {
    const [first, second, third] = argumentsOf(call);
    const word = third && literal(third);
    const unit = typeof word === 'string' ? unitOf(word) : undefined;
    if (third && !unit) {
      wrong('NO_SUCH_UNIT', third, `There is no unit “${typeof word === 'string' ? word : text(third)}”`);
    }
    const named = objectOf(second);
    const list = literal(second);
    const value = literal(first);
    const choices = named
      ? partsOf(named).map((property) => {
          const key = nameOf(property) ?? '';
          const label = literal(valueIn(property));
          return {
            value: typeof value === 'number' ? Number(key) : key,
            ...(typeof label === 'string' && { label }),
          };
        })
      : (Array.isArray(list) ? list : []).map((one: unknown) => ({ value: one }));
    return { value, choices, ...(unit && { unit }) };
  };
  /** `mm(100, [80, 160], { step: 1 })`, or a plain value. */
  const amount = (node: SyntaxNode | undefined, name: string): Found => {
    const it = bare(node);
    const callee = it?.name === 'CallExpression' ? it.firstChild : undefined;
    if (!it || callee?.name !== 'VariableName') {
      return { value: literal(it) };
    }
    const helper = helperOf(it);
    if (helper === 'oneOf') {
      return choicesIn(it);
    }
    const [first, second, third] = argumentsOf(it);
    if (!isUnitHelper(helper)) {
      const word = text(callee);
      if (values.has(word) || imported.has(word) || Object.hasOwn(globalThis, word)) {
        return {};
      }
      const value = literal(first);
      wrong(
        'NO_SUCH_UNIT',
        it,
        isUnitName(word) && !notCallable.has(word)
          ? `${word} is not imported. Add it to the import from '${paramsModule}'`
          : noUnit(word, value, (one, unit) => `${unit}(${one})`),
      );
      return { value, isFailed: true };
    }
    const found: Writable<Found> = { value: literal(first), unit: helper };
    if (second) {
      const range = literal(second);
      if (Array.isArray(range) && range.length === 2 && range.every((one) => typeof one === 'number')) {
        found.range = [range[0]!, range[1]!];
      } else {
        wrong(
          'RANGE_NOT_READ',
          second,
          `The range of ${name} should be two plain numbers, as in ${helper}(${first ? text(first) : '5'}, [1, 10])`,
        );
      }
    }
    for (const property of third && objectOf(third) ? partsOf(objectOf(third)!) : []) {
      const key = nameOf(property);
      const value = literal(valueIn(property));
      if (key === 'step' && typeof value === 'number') {
        found.step = value;
      } else if (key === 'changes' && typeof value === 'string') {
        found.changes = value;
      } else if (!key || !options.includes(key)) {
        wrong('NO_SUCH_OPTION', property, `${name} has no option “${key ?? ''}”. There are: ${options.join(', ')}`);
      }
    }
    return found;
  };

  const plainEscapes: ReadonlyMap<string, string> = new Map([
    ['n', '\n'],
    ['t', '\t'],
    ['r', '\r'],
    ['\n', ''],
  ]);

  /** Words above or beside a property. */
  const words = (property: SyntaxNode): { group?: string; description: string; beside: string } => {
    let group: string | undefined;
    const said: string[] = [];
    for (let node = property.prevSibling; node && isComment(node); node = node.prevSibling) {
      const isOwnLine = source.slice(starts[lineOf(node) - 1], node.from).trim() === '';
      if (!isOwnLine) {
        break;
      }
      const named = /^\/\*\s*\[([^\]]+)\]\s*\*\/$/u.exec(text(node))?.[1];
      if (named !== undefined) {
        group ??= named.trim();
      } else if (group === undefined && !(said.length > 0 && node.name === 'BlockComment')) {
        said.unshift(describeComment(text(node)));
      }
    }
    const beside = /^\s*,?[ \t]*\/\/([^\n]*)/u.exec(source.slice(property.to))?.[1] ?? '';
    return {
      ...(group !== undefined && { group }),
      description: said.filter(Boolean).join(' '),
      beside: beside.trim(),
    };
  };

  const parameters: ParameterReading[] = [];
  let currentGroup: string | undefined;
  const addParameters = (object: SyntaxNode, before: readonly string[]): void => {
    for (const property of partsOf(object)) {
      const name = nameOf(property);
      const value = valueIn(property);
      if (name === undefined || !value) {
        note(property, `${text(property).slice(0, 40)} is read when it runs`);
        continue;
      }
      const path = [...before, name];
      const said = words(property);
      currentGroup = said.group ?? currentGroup;
      const inside = objectOf(value);
      if (inside) {
        addParameters(inside, path);
        continue;
      }
      const { isFailed, ...found } = amount(value, path.join('.'));
      const isPlain = found.unit === undefined && found.choices === undefined;
      const beside = isPlain ? readCustomizer(said.beside, found.value) : {};
      // A remark such as `5, // bolts` is no list of choices.
      const isRemark = beside.choices !== undefined && !said.beside.startsWith('[');
      if (found.value === undefined && !isFailed) {
        note(property, `${path.join('.')} is worked out, so its value is read when it runs`);
      }
      parameters.push({
        path,
        line: lineOf(property),
        ...(isRemark ? {} : beside),
        ...found,
        ...(said.description && { description: said.description }),
        ...(currentGroup && { group: currentGroup }),
      });
    }
  };
  const declared = parameterNames.map((name) => values.get(name)).find(Boolean);
  const given = objectOf(declared);
  if (given) {
    addParameters(given, []);
  } else if (declared) {
    note(declared, 'The parameters are worked out, so their values are read when the model runs');
  }

  const facts: FactReading[] = [];
  const targets: TargetReading[] = [];
  const factsFunction = functionOf(bare(values.get('facts')));
  if (factsFunction) {
    addFacts(factsFunction);
  }

  function addFacts({ parameters: names, body }: Callable): void {
    const [settings, made] = names;
    const settingsName = settings?.name === 'VariableDefinition' ? text(settings) : undefined;
    const madeName = made?.name === 'VariableDefinition' ? text(made) : undefined;
    // `({ width, wall: w }) => …`
    const scope = new Map<string, Term>();
    for (const property of settings?.name === 'ObjectPattern' ? partsOf(settings) : []) {
      const parts = partsOf(property);
      const local = parts.findLast(({ name }) => name === 'VariableDefinition');
      if (local) {
        scope.set(text(local), ['p', text(parts[0]!)]);
      }
    }

    const measureOf = (path: string, part?: string): Term | undefined =>
      Object.hasOwn(measures, path)
        ? part === undefined
          ? ['made', path as Measure]
          : ['made', path as Measure, part]
        : undefined;
    const opaque = (node: SyntaxNode): Term => {
      const inside: Term[] = [];
      const visit = (child: SyntaxNode): void => {
        const parts = child.name === 'MemberExpression' ? partsOf(child) : [];
        if (parts[0]?.name === 'VariableName' && text(parts[0]) === settingsName && parts[1]) {
          inside.push(['p', text(parts[1])]);
        } else if (child.name === 'VariableName' && scope.get(text(child))?.[0] === 'p') {
          inside.push(scope.get(text(child))!);
        }
        for (const next of childrenOf(child)) {
          visit(next);
        }
      };
      visit(node);
      return ['opaque', text(node), ...inside];
    };

    const member = (it: SyntaxNode): Term | undefined => {
      const path: string[] = [];
      let at: SyntaxNode | undefined = it;
      while (at?.name === 'MemberExpression') {
        const parts = partsOf(at);
        if (parts[1]?.name !== 'PropertyName') {
          return undefined;
        }
        path.unshift(text(parts[1]));
        at = bare(parts[0]);
      }
      if (at?.name === 'VariableName') {
        const root = text(at);
        const key = path.join('.');
        if (root === 'Math') {
          return key === 'PI' ? ['pi'] : undefined;
        }
        if (root === madeName) {
          return measureOf(key);
        }
        const base =
          root === settingsName ? '' : scope.get(root)?.[0] === 'p' ? `${String(scope.get(root)![1])}.` : undefined;
        if (base === undefined) {
          return undefined;
        }
        const name = base + key;
        // How long a text is.
        return name.endsWith('.length') && !parameters.some((parameter) => parameter.path.join('.') === name)
          ? ['call', 'length', ['p', name.slice(0, -'.length'.length)]]
          : ['p', name];
      }
      const callee = at?.name === 'CallExpression' ? at.firstChild : undefined;
      if (at && callee?.name === 'MemberExpression' && text(callee) === `${madeName}.part`) {
        const part = literal(argumentsOf(at)[0]);
        return typeof part === 'string' ? measureOf(path.join('.'), part) : undefined;
      }
      return undefined;
    };
    /** The value a function gives back, with its own `const`s in scope. */
    const resultOf = (called: Callable, inner: Map<string, Term>, depth: number): SyntaxNode | undefined => {
      const result = bare(called.body);
      if (result?.name !== 'Block') {
        return result;
      }
      for (const statement of partsOf(result)) {
        if (statement.name === 'VariableDeclaration') {
          for (const [name, value] of declaredIn(statement)) {
            inner.set(name, termOf(value, inner, depth + 1));
          }
        } else if (statement.name === 'ReturnStatement') {
          return bare(partsOf(statement)[0]);
        } else {
          return undefined;
        }
      }
      return undefined;
    };
    const call = (it: SyntaxNode, local: Scope, depth: number): Term | undefined => {
      const callee = it.firstChild;
      const args = argumentsOf(it);
      if (callee?.name === 'MemberExpression') {
        const name = text(callee).replace(/^Math\./u, '');
        return isMathName(name) && text(callee) !== name
          ? ['call', name, ...args.map((one) => termOf(one, local, depth + 1))]
          : undefined;
      }
      if (callee?.name !== 'VariableName') {
        return undefined;
      }
      const unit = helperOf(it);
      const [first] = args;
      if (isUnitHelper(unit) && first) {
        const value = literal(first);
        if (typeof value === 'number') {
          return ['n', value, unit];
        }
        wrong(
          'UNIT_ROUND_A_RESULT',
          it,
          `${unit}(…) is for a plain number. ${text(first)} already has its unit, so leave ${unit} out`,
        );
        return termOf(first, local, depth + 1);
      }
      // A small function of the same file is read through.
      const function_ = functionOf(bare(values.get(text(callee))));
      if (
        !function_ ||
        function_.parameters.length < args.length ||
        function_.parameters.some(({ name }) => name !== 'VariableDefinition')
      ) {
        return undefined;
      }
      const inner = new Map<string, Term>();
      for (const [index, parameter] of function_.parameters.entries()) {
        const argument = args[index];
        if (!argument) {
          return undefined;
        }
        inner.set(text(parameter), termOf(argument, local, depth + 1));
      }
      const result = resultOf(function_, inner, depth);
      const term = result && termOf(result, inner, depth + 1);
      return term && !hasOpaque(term) ? term : undefined;
    };
    const termOf = (node: SyntaxNode | undefined, local: Scope, depth = 0): Term => {
      const it = bare(node);
      if (!it || isSpent()) {
        return ['opaque', it ? text(it) : ''];
      }
      const next = (child: SyntaxNode | undefined): Term => termOf(child, local, depth + 1);
      if (depth > 60) {
        return opaque(it);
      }
      switch (it.name) {
        case 'Number': {
          return ['n', Number(text(it).replaceAll('_', ''))];
        }
        case 'UnaryExpression': {
          const operator = operatorOf(it);
          const inner = next(partsOf(it).at(-1));
          if (operator === '-') {
            return inner[0] === 'n' && !inner[2] ? ['n', -inner[1]] : ['-', inner];
          }
          return operator === '!' ? ['!', inner] : opaque(it);
        }
        case 'BinaryExpression': {
          const operator = operators.get(operatorOf(it) ?? '');
          const parts = partsOf(it);
          return operator ? [operator, next(parts[0]), next(parts.at(-1))] : opaque(it);
        }
        case 'ConditionalExpression': {
          const [condition, , yes, , no] = partsOf(it);
          return ['?', next(condition), next(yes), next(no)];
        }
        case 'VariableName': {
          const name = text(it);
          const known = local.get(name);
          const value = values.get(name);
          return known ?? (value && !functionOf(bare(value)) ? next(value) : opaque(it));
        }
        case 'MemberExpression': {
          return member(it) ?? opaque(it);
        }
        case 'CallExpression': {
          return call(it, local, depth) ?? opaque(it);
        }
        default: {
          return opaque(it);
        }
      }
    };

    const object = objectOf(resultOf({ parameters: names, body }, scope, 0));
    if (!object) {
      notes.push({ code: 'READ_WHEN_IT_RUNS', line: body ? lineOf(body) : 1, message: 'facts is read when it runs' });
      return;
    }
    for (const property of partsOf(object)) {
      const name = nameOf(property);
      const value = bare(valueIn(property));
      if (name === undefined || !value) {
        continue;
      }
      if (helperOf(value) === 'solve') {
        addTarget(name, property, argumentsOf(value));
        continue;
      }
      const term = termOf(value, scope);
      facts.push({ name, line: lineOf(property), term, isRule: isRule(term) });
    }

    function addTarget(name: string, property: SyntaxNode, [free, measured, wanted]: readonly SyntaxNode[]): void {
      if (!wanted) {
        wrong(
          'NOTHING_FREE',
          property,
          `“${name}” is a target and needs three things: solve(p.wall, made.mass, grams(200)) – what may change, what is measured, and how much you want`,
        );
        return;
      }
      const chosen = termOf(free, scope);
      const { description } = words(property);
      const { isFailed: _isFailed, ...wish } = amount(wanted, name);
      const freed = chosen[0] === 'p' ? chosen[1] : undefined;
      targets.push({
        // A target may be called like the parameter it changes.
        name: freed === name ? `wanted_${name}` : name,
        line: lineOf(property),
        ...((description || freed === name) && { description: description || titleOf(name) }),
        ...(freed !== undefined && { free: freed }),
        measured: termOf(measured, scope),
        wanted: wish,
      });
    }
  }

  const reading: Reading = {
    language: 'typescript',
    converts: true,
    trigonometry: 'radians',
    parameters,
    facts,
    targets,
    problems,
    notes,
  };
  return { reading, isAuthored: ourImports.length > 0 || factsFunction !== undefined };
};

const hasOpaque = (term: Term): boolean =>
  term[0] === 'opaque' || term.slice(1).some((part) => Array.isArray(part) && hasOpaque(part as Term));

/** A TypeScript or JavaScript model as read, and whether it says anything about its numbers. @public */
export type TypeScriptReading = {
  readonly reading: Reading;
  /** Whether it imports `@taucad/params` or has `facts`. */
  readonly isAuthored: boolean;
};

/**
 * Reads the parameters, worked-out values, rules and targets of a TypeScript or JavaScript model. Nothing runs.
 * @param source - The text of the model.
 * @param fileName - Its name, which says whether it holds types and JSX.
 * @returns What it found.
 * @public
 */
export const readTypeScript = (source: string, fileName = 'main.ts'): TypeScriptReading => {
  const isTyped = /\.[cm]?tsx?$/u.test(fileName);
  return createReader(
    source,
    [isTyped ? 'ts' : '', /\.(?:[jt]sx|[cm]?js)$/u.test(fileName) ? 'jsx' : ''].join(' ').trim(),
  );
};

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isSame = (a: unknown, b: unknown): boolean =>
  Object.is(a, b) || (Array.isArray(a) && Array.isArray(b) && JSON.stringify(a) === JSON.stringify(b));

const saysNothing = ({ unit, range, step, choices, changes, maxLength, isWhole }: ParameterReading): boolean =>
  [unit, range, step, choices, changes, maxLength, isWhole].every((said) => said === undefined);

/** The values of the running model, each with what the source says about it when the source gives the same value. */
const joined = (
  reading: Reading,
  defaults: Readonly<Record<string, unknown>>,
  schema: Readonly<Record<string, unknown>>,
): Reading => {
  const read = new Map(reading.parameters.map((parameter) => [JSON.stringify(parameter.path), parameter]));
  const parameters: ParameterReading[] = [];
  const visit = (values: Readonly<Record<string, unknown>>, at: unknown, path: readonly string[]): void => {
    const properties = isRecord(at) && isRecord(at['properties']) ? at['properties'] : {};
    for (const [key, value] of Object.entries(values)) {
      const inferred = isRecord(properties[key]) ? properties[key] : {};
      const next = [...path, key];
      if (isRecord(value) && Object.keys(value).length > 0) {
        visit(value, inferred, next);
        continue;
      }
      const said = read.get(JSON.stringify(next)) ?? { path: next, line: 1 };
      const { path: _path, line, description, group, ...amount } = said;
      const size = said.unit ? units[said.unit].size : 1;
      const isRead =
        said.value === undefined || isSame(typeof said.value === 'number' ? said.value * size : said.value, value);
      const words = { path: next, line, ...(description && { description }), ...(group && { group }) };
      parameters.push(
        !isRead || saysNothing(said) || typeof value === 'object'
          ? { ...words, value, schema: inferred }
          : {
              ...amount,
              ...words,
              value: said.value ?? (typeof value === 'number' ? value / size : value),
              native: value,
            },
      );
    }
  };
  visit(defaults, schema, []);
  return { ...reading, parameters };
};

/**
 * Reads a model that has run: the values are those of the run, each with what the source says about it.
 * @param source - The model's source.
 * @param model - Its file, the parameters as it ran, and the schema found from those values alone.
 * @returns The document, or nothing for a model that says none of it.
 * @public
 */
export const readRunningTypeScript = (
  source: string,
  model: Readonly<{
    file: string;
    defaults: Readonly<Record<string, unknown>>;
    schema: Readonly<Record<string, unknown>>;
  }>,
): ParameterDocument | undefined => {
  const { reading, isAuthored } = readTypeScript(source, model.file);
  return isAuthored ? createParameterDocument(joined(reading, model.defaults, model.schema)) : undefined;
};
