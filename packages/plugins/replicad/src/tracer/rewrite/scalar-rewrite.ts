/**
 * The source rewrite: arithmetic, tests and calls in project modules go through the scalar runtime. It reads an
 * ESTree program with `start` and `end` offsets (the shape `rolldown/parseAst` and `oxc-parser` produce, TypeScript
 * nodes included) and rewrites by splicing text, so everything it does not rewrite keeps its bytes. Promoted from
 * X1's TypeScript-compiler rewrite (`x1-traced-scalars/evidence/transform.ts`), which stays its test oracle.
 */
import { scalarRuntimeGlobal } from '@taucad/scalar-core/tracer';
import type { ScalarSite } from '@taucad/scalar-core/tracer';
import { readQuietCallbacks } from '#tracer/rewrite/quiet-callbacks.js';

/**
 * An ESTree node with source offsets. Every other field is read by name.
 * @public
 */
export type EstreeNode = Readonly<{ type: string; start: number; end: number }>;

/**
 * Input of `rewriteScalarSource`.
 * @public
 */
export type ScalarRewriteInput = Readonly<{
  /** The module's source text. */
  code: string;
  /** Its path, recorded in each site. */
  path: string;
  /** The ESTree `Program` parsed from `code` (TypeScript-ESTree for TypeScript). */
  program: EstreeNode;
  /** The global name of the runtime. Default `__tauScalar`. */
  runtime?: string;
  /** Members of the kernel library's objects whose answers its seam does not report: a pattern that reads one hides it. */
  hiddenMembers?: ReadonlySet<string>;
  /** The id of this module's first site: a bundle numbers its sites across modules. Default 0. */
  firstSite?: number;
  /** Name bare-specifier imports to `runtime.foreign`, so scalars given to other libraries escape. Default `true`. */
  imports?: boolean;
}>;

/**
 * A construct the rewrite saw and left as it was.
 * @public
 */
export type ScalarRewriteGap = Readonly<{
  line: number;
  construct: string;
  text: string;
  /**
   * The trace cannot follow what the construct does with a scalar, so no parameter it might read can be trusted: pass it
   * to the tracer's `leak`. Every other gap records its own escape when it runs.
   */
  leaks: boolean;
}>;

/**
 * What the rewrite produced.
 * @public
 */
export type ScalarRewriteResult = Readonly<{
  code: string;
  /** Sites in id order, from `firstSite`. */
  sites: readonly ScalarSite[];
  gaps: readonly ScalarRewriteGap[];
  /** Rewritten constructs by kind. */
  counts: Readonly<Record<string, number>>;
}>;

/** The gap of a definition that `quiet call` sites of every module depend on: with one, no such site can be trusted. */
export const redefinedBuiltIn = 'definition under the name of a built-in';

type Node = EstreeNode & Readonly<Record<string, unknown>>;
type Context = ScalarSite['context'];
type Child = Readonly<{ node: Node; key: string }>;
/** Where a node is printed: the context of its tests, its parent and its key in the parent. */
type Position = Readonly<{
  context: Context;
  parent: Node | undefined;
  key: string;
}>;

const arithmetic: Readonly<Record<string, string>> = {
  '+': 'add',
  '-': 'sub',
  '*': 'mul',
  '/': 'div',
  '%': 'mod',
  '**': 'pow',
};
const comparisons: Readonly<Record<string, string>> = {
  '<': 'lt',
  '>': 'gt',
  '<=': 'le',
  '>=': 'ge',
  '===': 'seq',
  '!==': 'sne',
  '==': 'eq',
  '!=': 'ne',
};
const bitwise = new Set(['|', '&', '^', '<<', '>>', '>>>']);
const typeKeys = new Set([
  'typeAnnotation',
  'returnType',
  'typeParameters',
  'typeArguments',
  'superTypeArguments',
  'superTypeParameters',
  'implements',
]);
const typeOnlyNodes = new Set([
  'TSTypeAliasDeclaration',
  'TSInterfaceDeclaration',
  'TSDeclareFunction',
  'TSAbstractMethodDefinition',
  'TSAbstractPropertyDefinition',
  'TSIndexSignature',
  'TSNamespaceExportDeclaration',
]);
/** What the rewrite was read against. Anything newer or rarer (`with`, a decorator, an enum) is a leak until it is read. */
const known =
  /^(?:Program|(?:Expression|Block|Empty|Debugger|Return|Labeled|Break|Continue|If|Switch|Throw|Try|While|DoWhile|For|ForIn|ForOf)Statement|(?:Function|Variable|Class|Import|ExportNamed|ExportDefault|ExportAll)Declaration|(?:This|Array|Object|Function|Unary|Update|Binary|Assignment|Logical|Member|Conditional|Call|New|Sequence|ArrowFunction|Yield|TaggedTemplate|Class|Chain|Import|Await|Parenthesized|TSAs|TSSatisfies|TSNonNull|TSInstantiation)Expression|(?:Object|Array|Assignment)Pattern|(?:Import|ImportDefault|ImportNamespace|Export)Specifier|(?:Method|Property)Definition|VariableDeclarator|SwitchCase|CatchClause|Property|SpreadElement|RestElement|Template(?:Literal|Element)|ClassBody|MetaProperty|StaticBlock|FunctionBody|Super|(?:Private)?Identifier|Literal|ImportAttribute|TSTypeAssertion|TSParameterProperty)$/u;
/** What a member can follow without parentheses. */
const primary = new Set([
  'Identifier',
  'ThisExpression',
  'ArrayExpression',
  'TemplateLiteral',
  'MetaProperty',
  'NewExpression',
]);
const functionNodes = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);
const testKeys: ReadonlyMap<string, Readonly<{ key: string; context: Context }>> = new Map([
  ['IfStatement', { key: 'test', context: 'branch' }],
  ['ConditionalExpression', { key: 'test', context: 'branch' }],
  ['WhileStatement', { key: 'test', context: 'loop-bound' }],
  ['DoWhileStatement', { key: 'test', context: 'loop-bound' }],
  ['ForStatement', { key: 'test', context: 'loop-bound' }],
  ['SwitchStatement', { key: 'discriminant', context: 'branch' }],
]);

/** A module of the project, not of a library. */
const isLocal = (specifier: string): boolean => /^[./]/u.test(specifier);

const isNode = (value: unknown): value is Node =>
  value !== null &&
  typeof value === 'object' &&
  typeof (value as { type?: unknown }).type === 'string' &&
  typeof (value as { start?: unknown }).start === 'number';

const isLiteral = (node: Node): boolean =>
  (node.type === 'Literal' && (typeof node['value'] === 'number' || typeof node['value'] === 'string')) ||
  (node.type === 'TemplateLiteral' && (node['expressions'] as unknown[]).length === 0) ||
  (node.type === 'UnaryExpression' &&
    node['operator'] === '-' &&
    isNode(node['argument']) &&
    node['argument'].type === 'Literal' &&
    typeof node['argument']['value'] === 'number');

const isNonNumericLiteral = (node: Node): boolean =>
  (node.type === 'Literal' && typeof node['value'] !== 'number') ||
  (node.type === 'TemplateLiteral' && (node['expressions'] as unknown[]).length === 0) ||
  (node.type === 'Identifier' && node['name'] === 'undefined') ||
  (node.type === 'UnaryExpression' && node['operator'] === 'typeof');

const unwrapParentheses = (node: Node): Node =>
  node.type === 'ParenthesizedExpression' ? unwrapParentheses(node['expression'] as Node) : node;

const unwrapCallee = (node: Node): Node =>
  [
    'ParenthesizedExpression',
    'TSNonNullExpression',
    'TSAsExpression',
    'TSSatisfiesExpression',
    'TSTypeAssertion',
  ].includes(node.type)
    ? unwrapCallee(node['expression'] as Node)
    : node;

/** Whether a node awaits or yields in its own function, so that it cannot move into another. */
const suspends = (node: Node): boolean =>
  node.type === 'AwaitExpression' ||
  node.type === 'YieldExpression' ||
  (!functionNodes.has(node.type) &&
    Object.values(node)
      .flat()
      .some((child) => isNode(child) && suspends(child)));

/** Whether a chain calls something on its way: `a?.b(c).d`, not `a?.[b(c)]`. */
const chainCalls = (raw: Node): boolean => {
  const node = unwrapCallee(raw);
  return node.type === 'CallExpression' || (node.type === 'MemberExpression' && chainCalls(node['object'] as Node));
};

/** Whether a chain ends early around something that awaits or yields: it cannot move into a function. */
const suspendsInside = (raw: Node): boolean => {
  const node = unwrapCallee(raw);
  return (
    node.type === 'MemberExpression' &&
    ((node['computed'] === true && suspends(node['property'] as Node)) || suspendsInside(node['object'] as Node))
  );
};

/** `this.#name`: read twice, it is the same. */
const isOwnPrivate = (node: Node): boolean =>
  node.type === 'MemberExpression' &&
  (node['object'] as Node).type === 'ThisExpression' &&
  (node['property'] as Node).type === 'PrivateIdentifier';

const isBooleanValued = (raw: Node): boolean => {
  const node = unwrapParentheses(raw);
  if (node.type === 'BinaryExpression') {
    const operator = node['operator'] as string;
    return operator in comparisons || operator === 'instanceof' || operator === 'in';
  }
  if (node.type === 'UnaryExpression' && node['operator'] === '!') {
    return true;
  }
  return node.type === 'Literal' && typeof node['value'] === 'boolean';
};

/**
 * Rewrite one module for tracing. Pure: the same input gives the same output.
 * @param input - The source, its parsed program and the rewrite's options.
 * @returns The rewritten source, its sites and what it left alone.
 * @public
 */
export function rewriteScalarSource(input: ScalarRewriteInput): ScalarRewriteResult {
  const { code, path } = input;
  const runtime = input.runtime ?? scalarRuntimeGlobal;
  const firstSite = input.firstSite ?? 0;
  const routeImports = input.imports ?? true;
  const sites: ScalarSite[] = [];
  const gaps: ScalarRewriteGap[] = [];
  const counts: Record<string, number> = {};
  const lineStarts = [0];
  for (let index = 0; index < code.length; index += 1) {
    if (code.codePointAt(index) === 10) {
      lineStarts.push(index + 1);
    }
  }
  /** Members that a pattern or a loop assigns to. */
  const targets = new Set<Node>();
  /** Members that are not read: they are assigned to or deleted. */
  const places = new Set<Node>();
  /** Patterns whose value is given to the runtime first. */
  const opened = new Set<Node>();
  /** Parts of an object literal: a spread among them copies the members of an object. */
  const spreads = new Set<Node>();
  const { isQuiet, redefined } = readQuietCallbacks(input.program);
  let namespaces = 0;
  let temporaries = 0;

  const position = (offset: number): Readonly<{ line: number; column: number }> => {
    let low = 0;
    let high = lineStarts.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (lineStarts[middle]! <= offset) {
        low = middle;
      } else {
        high = middle - 1;
      }
    }
    return { line: low + 1, column: offset - lineStarts[low]! + 1 };
  };
  const bump = (kind: string): void => {
    counts[kind] = (counts[kind] ?? 0) + 1;
  };
  const site = (node: Node, kind: string, context: Context): string => {
    const id = firstSite + sites.length;
    sites.push({ path, ...position(node.start), kind, context });
    return String(id);
  };
  const gap = (node: Node, construct: string, leaks = false): void => {
    gaps.push({
      line: position(node.start).line,
      construct,
      text: code.slice(node.start, node.end).replaceAll(/\s+/g, ' ').slice(0, 100),
      leaks,
    });
  };
  const call = (helper: string, values: readonly string[]): string => `${runtime}.${helper}(${values.join(', ')})`;

  const childrenOf = (node: Node): Child[] => {
    const found: Child[] = [];
    for (const [key, value] of Object.entries(node)) {
      if (typeKeys.has(key)) {
        continue;
      }
      if (Array.isArray(value)) {
        for (const item of value) {
          if (isNode(item)) {
            found.push({ node: item, key });
          }
        }
      } else if (isNode(value)) {
        found.push({ node: value, key });
      }
    }
    found.sort((a, b) => a.node.start - b.node.start || b.node.end - a.node.end);
    // A shorthand property holds one identifier as key and value: keep the first of overlapping children.
    const kept: Child[] = [];
    let end = -1;
    for (const child of found) {
      if (child.node.start >= end && child.node.start >= node.start && child.node.end <= node.end) {
        kept.push(child);
        end = child.node.end;
      }
    }
    return kept;
  };

  /** The source of `start` to `end` with each child in it replaced by `render(child)`. */
  const splice = (
    range: readonly [number, number],
    children: readonly Child[],
    render: (child: Child) => string,
  ): string => {
    let out = '';
    let cursor = range[0];
    for (const child of children) {
      if (child.node.start < cursor || child.node.end > range[1]) {
        continue;
      }
      out += code.slice(cursor, child.node.start);
      const text = render(child);
      // `return-x` becomes a call, which needs the space the operator did not.
      out += /[\w$]$/u.test(out) && /^[\w$]/u.test(text) ? ` ${text}` : text;
      cursor = child.node.end;
    }
    return out + code.slice(cursor, range[1]);
  };

  /** The source of a range of `node` with its children printed in `context`. */
  // oxlint-disable-next-line max-params -- a node, how to print it and which part of it.
  const inside = (
    node: Node,
    context: Context,
    range: readonly [number, number] = [node.start, node.end],
    children: readonly Child[] = childrenOf(node),
  ): string => splice(range, children, (child) => print(child.node, { context, parent: node, key: child.key }));

  /** Offset of `operator` between two offsets, skipping whitespace, comments and parentheses. */
  const findOperator = (range: readonly [number, number], operator: string): number => {
    let index = range[0];
    while (index < range[1]) {
      const character = code[index]!;
      if (/[\s()]/.test(character)) {
        index += 1;
      } else if (code.startsWith('/*', index)) {
        index = code.indexOf('*/', index + 2) + 2;
      } else if (code.startsWith('//', index)) {
        const next = code.indexOf('\n', index);
        index = next === -1 ? range[1] : next + 1;
      } else if (code.startsWith(operator, index)) {
        return index;
      } else {
        break;
      }
    }
    throw new SyntaxError(`Operator "${operator}" not found at ${path}:${String(position(range[0]).line)}.`);
  };

  const contextOfChild = (parent: Node, key: string, context: Context): Context => {
    const test = testKeys.get(parent.type);
    if (test?.key === key) {
      return test.context;
    }
    if (functionNodes.has(parent.type) || parent.type.endsWith('Statement') || parent.type.endsWith('Declaration')) {
      return 'value';
    }
    return context;
  };

  /** Print a region holding a child at both ends with the operator token replaced by a comma. */
  const operands = (node: Node, operator: string, context: Context): string => {
    const at = findOperator([(node['left'] as Node).end, (node['right'] as Node).start], operator);
    const children = childrenOf(node);
    const left = inside(node, context, [node.start, at], children);
    const right = inside(node, context, [at + operator.length, node.end], children);
    return `${left},${right}`;
  };

  /** The arguments of a call as the text of an array. */
  const listOf = (node: Node, callee: Node, context: Context): string => {
    if ((node['arguments'] as Node[]).length === 0) {
      return '[]';
    }
    const types = (node['typeArguments'] ?? node['typeParameters']) as Node | undefined;
    // The first parenthesis that opens after the callee, past any that closes around it.
    let open = types?.end ?? callee.end;
    while (code[open] !== '(') {
      open = code.startsWith('/*', open)
        ? code.indexOf('*/', open) + 2
        : code.startsWith('//', open)
          ? code.indexOf('\n', open)
          : open + 1;
    }
    const children = childrenOf(node).filter(({ key }) => key === 'arguments');
    return `[${inside(node, context, [open + 1, node.end - 1], children)}]`;
  };
  /** One node as an argument of a runtime call. */
  const operandOf = (node: Node, parent: Node, context: Context): string => {
    const text = print(node, { context, parent, key: 'operand' });
    return node.type === 'SequenceExpression' ? `(${text})` : text;
  };
  /** The key of a member as an argument of a runtime call. */
  const keyOf = (member: Node, context: Context): string => {
    const property = member['property'] as Node;
    if (!member['computed']) {
      return JSON.stringify(property['name']);
    }
    const text = operandOf(property, member, context);
    return isLiteral(property) ? text : call('key', [text, site(property, 'key', context)]);
  };
  /** Code left as it was. */
  const leave = (node: Node, construct: string): string => {
    gap(node, construct, true);
    return code.slice(node.start, node.end);
  };
  const arrow = (helper: string, value: string, then: (name: string) => string): string => {
    const name = `${runtime}Value${String(temporaries)}`;
    temporaries += 1;
    return call(helper, [value, `(${name}) => ${then(name)}`]);
  };

  /** `object.name` or `object[key]`, read through the runtime: what an object of the kernel library holds is its answer. */
  const readOf = (node: Node, object: string, context: Context): string => {
    const property = node['property'] as Node;
    // A bundler looks for `import.meta.url` and `process.env.NODE_ENV` as they are written.
    const isKept =
      property.type === 'PrivateIdentifier' ||
      /^(?:import\.meta|new\.target|process\.env)\b/u.test(code.slice(node.start, node.end));
    if (!isKept) {
      return call('get', [object, keyOf(node, context)]);
    }
    return node['computed']
      ? `${object}[${keyOf(node, context)}]`
      : `${object}.${code.slice(property.start, property.end)}`;
  };

  /** A member as a reference: its object, its key and what it holds, each read once and before the arguments. */
  const referTo = (raw: Node, context: Context): string => {
    const node = unwrapCallee(raw);
    const member = node.type === 'ChainExpression' ? (node['expression'] as Node) : node;
    const property = member['property'] as Node;
    const object = member['object'] as Node;
    if (object.type === 'Super') {
      return `[this, 0, super${member['computed'] ? `[${keyOf(member, context)}]` : `.${String(property['name'])}`}]`;
    }
    const refer = (receiver: string): string =>
      property.type === 'PrivateIdentifier'
        ? arrow('pass', receiver, (name) => `[${name}, 0, ${name}.#${String(property['name'])}]`)
        : call('ref', [receiver, keyOf(member, context)]);
    return route(object, context, (receiver) =>
      member['optional'] ? arrow('chain', receiver, refer) : refer(receiver),
    );
  };

  /**
   * A call, a member or what they start from, with every call routed through the runtime and `?.` written out:
   * `a?.b(c)` becomes `R.chain(a, (t) => R.method(R.ref(t, "b"), [c], 0))`. `then` prints what follows. The text starts
   * as the source does, with a name, so a line before it with no semicolon still ends where it did.
   */
  const route = (raw: Node, context: Context, then: (text: string) => string): string => {
    const node = unwrapCallee(raw);
    if (node.type === 'MemberExpression' && (node['object'] as Node).type !== 'Super') {
      const read = (object: string): string => then(readOf(node, object, context));
      return route(node['object'] as Node, context, (object) =>
        node['optional'] ? arrow('chain', object, read) : read(object),
      );
    }
    if (node.type === 'CallExpression' && !node['optional']) {
      // A call whose meaning is in its form: `eval` sees the names around it, and a bundler looks for `require`.
      const [first] = node['arguments'] as Node[];
      const { name } = node['callee'] as Node;
      if (name === 'require' && typeof first?.['value'] === 'string') {
        const text = code.slice(node.start, node.end);
        return then(isLocal(first['value']) ? text : call('foreign', [text, JSON.stringify(first['value'])]));
      }
      if (name === 'eval' || name === 'require') {
        return then(leave(node, name));
      }
    }
    if (node.type !== 'CallExpression') {
      const text = operandOf(node, raw, context);
      return then(primary.has(node.type) ? text : `(${text})`);
    }
    const calleeNode = node['callee'] as Node;
    const callee = unwrapCallee(calleeNode);
    const id = site(node, isQuiet(node) ? 'quiet call' : 'call', context);
    const isOptional = node['optional'] === true;
    const values = (): string => listOf(node, calleeNode, context);
    bump('call');
    const inner = callee.type === 'ChainExpression' ? (callee['expression'] as Node) : callee;
    if (inner !== callee && suspends(inner)) {
      return then(leave(node, 'optional member that awaits'));
    }
    if (inner.type !== 'MemberExpression') {
      const invoked = (target: string): string => then(call('call', [target, values(), id]));
      return route(callee, context, (target) => (isOptional ? arrow('chain', target, invoked) : invoked(target)));
    }
    const invoked = (reference: string): string => then(call('method', [reference, values(), id]));
    const isSuper = (inner['object'] as Node).type === 'Super';
    if (isSuper || inner !== callee) {
      return isOptional ? arrow('opt', referTo(callee, context), invoked) : invoked(referTo(callee, context));
    }
    // The chain the callee is part of ends with this call.
    const property = inner['property'] as Node;
    const refer = (receiver: string): string => {
      const reference =
        property.type === 'PrivateIdentifier'
          ? arrow('pass', receiver, (name) => `[${name}, 0, ${name}.#${String(property['name'])}]`)
          : call('ref', [receiver, keyOf(inner, context)]);
      return isOptional ? arrow('opt', reference, invoked) : invoked(reference);
    };
    return route(inner['object'] as Node, context, (receiver) =>
      inner['optional'] ? arrow('chain', receiver, refer) : refer(receiver),
    );
  };

  /** A member of an object of the script or another, not of `super` and not private: those are the script's own. */
  const isWritable = (node: Node): boolean =>
    node.type === 'MemberExpression' &&
    (node['object'] as Node).type !== 'Super' &&
    (node['property'] as Node).type !== 'PrivateIdentifier';

  /** Note the members a pattern assigns to. */
  const markTargets = (raw: Node): void => {
    const node = unwrapCallee(raw);
    if (isWritable(node)) {
      targets.add(node);
    }
    for (const [key, part] of Object.entries(node)) {
      if (['elements', 'properties', 'value', 'argument', 'left'].includes(key) && node.type !== 'MemberExpression') {
        for (const item of [part].flat()) {
          if (isNode(item)) {
            markTargets(item);
          }
        }
      }
    }
  };

  /** `target = value`, `target += value` and the like, or an increment. */
  const printAssignment = (node: Node, context: Context): string | undefined => {
    const operator = node['operator'] as string;
    const target = unwrapCallee(node['left'] as Node);
    const right = node['right'] as Node;
    places.add(target);
    const isName = target.type === 'Identifier';
    const value = (): string => operandOf(right, node, context);
    if (operator === '=') {
      if (target.type.endsWith('Pattern')) {
        markTargets(target);
        if (target.type === 'ObjectPattern') {
          opened.add(target);
        }
      }
      return isWritable(target) && !isLiteral(right) && !isBooleanValued(right)
        ? route(target['object'] as Node, context, (object) => call('set', [object, keyOf(target, context), value()]))
        : undefined;
    }
    const base = operator.slice(0, -1);
    const id = site(node, arithmetic[base] ?? base, context);
    if (['||', '&&', '??'].includes(base)) {
      bump('logical assignment');
      const test = (held: string): string => (base === '??' ? held : call('tv', [held, id]));
      if (isName) {
        const name = String(target['name']);
        return `${test(name)} ${base} (${name} = ${value()})`;
      }
      return isWritable(target) && !suspends(right)
        ? arrow(
            'pass',
            referTo(target, context),
            (name) => `${test(`${name}[2]`)} ${base} ${call('set', [`${name}[0]`, `${name}[1]`, value()])}`,
          )
        : leave(node, 'logical assignment to a private member, or of an awaited value');
    }
    bump('compound assignment');
    const helper = arithmetic[base]
      ? `${runtime}.${arithmetic[base]}`
      : `(a, b, id) => ${call('bit', [JSON.stringify(base), 'a', 'b', 'id'])}`;
    if (isWritable(target)) {
      return call('put', [referTo(target, context), helper, value(), id]);
    }
    if (!isName && !isOwnPrivate(target)) {
      return leave(node, 'compound assignment to a member of super, or a private one of another object');
    }
    const name = code.slice(target.start, target.end);
    return `${name} = ${arithmetic[base] ? call(arithmetic[base], [name, value(), id]) : call('bit', [JSON.stringify(base), name, value(), id])}`;
  };

  /** An import or a re-export as it is and, from a bare module, its namespace named to the runtime. */
  const printImport = (node: Node): string | undefined => {
    const specifier = (node['source'] as Node | undefined)?.['value'];
    if (
      !routeImports ||
      typeof specifier !== 'string' ||
      isLocal(specifier) ||
      [node['importKind'], node['exportKind']].includes('type')
    ) {
      return undefined;
    }
    const namespace = `${runtime}Namespace${String(namespaces)}`;
    namespaces += 1;
    const quoted = JSON.stringify(specifier);
    bump('import');
    return `${code.slice(node.start, node.end).replace(/;?$/u, ';')} import * as ${namespace} from ${quoted}; ${runtime}.foreign(${namespace}, ${quoted});`;
  };

  // oxlint-disable-next-line complexity -- one case per rewritten construct.
  const rewrite = (node: Node, at: Position): string | undefined => {
    const { context, parent, key } = at;
    if (typeOnlyNodes.has(node.type)) {
      return code.slice(node.start, node.end);
    }
    switch (node.type) {
      case 'ImportDeclaration':
      case 'ExportNamedDeclaration':
      case 'ExportAllDeclaration': {
        return printImport(node);
      }
      case 'BinaryExpression': {
        const operator = node['operator'] as string;
        const left = node['left'] as Node;
        const right = node['right'] as Node;
        const helper = arithmetic[operator];
        if (helper) {
          if (isLiteral(left) && isLiteral(right)) {
            return undefined;
          }
          bump(`arithmetic ${helper}`);
          const id = site(node, helper, context);
          return `${runtime}.${helper}(${operands(node, operator, context)}, ${id})`;
        }
        if (operator === 'instanceof') {
          return call('inst', [operands(node, operator, context)]);
        }
        const comparison = comparisons[operator];
        if (comparison) {
          if (isNonNumericLiteral(left) || isNonNumericLiteral(right)) {
            return undefined;
          }
          bump(`comparison ${comparison}`);
          const id = site(node, comparison, context);
          return `${runtime}.${comparison}(${operands(node, operator, context)}, ${id})`;
        }
        if (bitwise.has(operator)) {
          bump('bitwise');
          const id = site(node, operator, context);
          return `${runtime}.bit(${JSON.stringify(operator)}, ${operands(node, operator, context)}, ${id})`;
        }
        return undefined;
      }
      case 'AssignmentExpression': {
        return printAssignment(node, context);
      }
      case 'UnaryExpression': {
        const operator = node['operator'] as string;
        const argument = node['argument'] as Node;
        const operand = (): string => inside(node, context, [node.start + operator.length, node.end]);
        switch (operator) {
          case '-': {
            if (argument.type === 'Literal' && typeof argument['value'] === 'number') {
              return undefined;
            }
            bump('unary -');
            return call('neg', [operand()]);
          }
          case '+': {
            bump('unary +');
            return call('pos', [operand()]);
          }
          case '!': {
            if (isBooleanValued(argument)) {
              return undefined;
            }
            bump('not');
            const id = site(node, 'truthiness', context);
            return call('not', [operand(), id]);
          }
          case '~': {
            bump('bitwise');
            const id = site(node, '~', context);
            return call('bit', ['"~"', operand(), 'undefined', id]);
          }
          case 'delete': {
            places.add(unwrapCallee(argument));
            return undefined;
          }
          case 'typeof': {
            bump('typeof');
            const inner = operand();
            const target = unwrapParentheses(argument);
            const name = String(target['name']);
            // The name may be undeclared.
            return call('typeOf', [
              target.type === 'Identifier' ? `typeof ${name} === "undefined" ? undefined : ${name}` : inner,
            ]);
          }
          default: {
            return undefined;
          }
        }
      }
      case 'UpdateExpression': {
        const operator = node['operator'] as string;
        const argument = node['argument'] as Node;
        const target = unwrapCallee(argument);
        bump('increment');
        const step = operator === '++' ? '1' : '-1';
        const unused = parent?.type === 'ExpressionStatement' || (parent?.type === 'ForStatement' && key === 'update');
        const isPostfix = node['prefix'] !== true && !unused;
        const id = site(node, 'increment', context);
        if (isWritable(target)) {
          return call('put', [referTo(target, context), `${runtime}.inc`, step, id, ...(isPostfix ? ['true'] : [])]);
        }
        if (target.type !== 'Identifier' && !isOwnPrivate(target)) {
          return leave(node, 'increment of a member of super, or a private one of another object');
        }
        const name = code.slice(target.start, target.end);
        const assign = (from: string): string => `${name} = ${call('inc', [from, step, id])}`;
        // The value is converted once: what a postfix increment gives is the number before.
        return isPostfix
          ? arrow('pass', call('first', [name]), (before) => `(${assign(before)}, ${before})`)
          : assign(name);
      }
      case 'ChainExpression': {
        const chain = node['expression'] as Node;
        const isDeleted = parent?.type === 'UnaryExpression' && parent['operator'] === 'delete';
        if (isDeleted || (chainCalls(chain) ? suspends(chain) : suspendsInside(chain))) {
          return leave(node, 'optional chain that awaits or is deleted');
        }
        return route(chain, context, (text) => text);
      }
      case 'MemberExpression': {
        if (targets.has(node)) {
          return `${route(node['object'] as Node, context, (object) => call('at', [object, keyOf(node, context)]))}.v`;
        }
        return places.has(node) || (node['object'] as Node).type === 'Super'
          ? undefined
          : route(node, context, (text) => text);
      }
      case 'ForInStatement':
      case 'ForOfStatement': {
        markTargets(node['left'] as Node);
        places.add(unwrapCallee(node['left'] as Node));
        return undefined;
      }
      case 'ObjectPattern': {
        const hides = (property: Node): boolean => {
          const name = property['key'] as Node | undefined;
          // The rest of an object, a computed name, or the name of an answer the kernel library's seam does not report.
          return (
            !name ||
            (property['computed'] === true && !isLiteral(name)) ||
            input.hiddenMembers?.has(String(name['name'] ?? name['value'])) === true
          );
        };
        if (!opened.has(node) && (node['properties'] as Node[]).some((property) => hides(property))) {
          gap(node, 'pattern that may take an object of the kernel library apart', true);
        }
        return undefined;
      }
      case 'VariableDeclarator': {
        if (node['init'] && (node['id'] as Node).type === 'ObjectPattern') {
          opened.add(node['id'] as Node);
        }
        return undefined;
      }
      case 'ObjectExpression': {
        for (const property of node['properties'] as Node[]) {
          spreads.add(property);
        }
        return undefined;
      }
      case 'ClassBody': {
        return `{ static { ${call('own', ['this'])}; }${inside(node, context, [node.start + 1, node.end])}`;
      }
      case 'CallExpression': {
        const callee = node['callee'] as Node;
        if (callee.type === 'Super') {
          bump('super');
          return `super(...${call('parent', ['new.target', listOf(node, callee, context), site(node, 'super', context)])})`;
        }
        return route(node, context, (text) => text);
      }
      case 'NewExpression': {
        const callee = node['callee'] as Node;
        bump('new');
        const id = site(node, 'new', context);
        return call('make', [operandOf(callee, node, context), listOf(node, callee, context), id]);
      }
      case 'ImportExpression': {
        const source = node['source'] as Node;
        const specifier = source['value'];
        if (source.type !== 'Literal' || typeof specifier !== 'string') {
          gap(node, 'import of a computed module', true);
          return undefined;
        }
        return isLocal(specifier)
          ? undefined
          : `${code.slice(node.start, node.end)}.then((module) => ${call('foreign', ['module', JSON.stringify(specifier)])})`;
      }
      case 'TaggedTemplateExpression': {
        const tag = node['tag'] as Node;
        if (tag.type !== 'Identifier') {
          return leave(node, 'tag of a template that is not a name');
        }
        // The holes are the tag's arguments, not string conversions: print them without the template wrapper.
        return splice([node.start, node.end], childrenOf(node), (child) =>
          child.key === 'quasi'
            ? splice([child.node.start, child.node.end], childrenOf(child.node), (hole) =>
                operandOf(hole.node, child.node, context),
              )
            : call('tag', [code.slice(tag.start, tag.end)]),
        );
      }
      default: {
        return undefined;
      }
    }
  };

  const print = (node: Node, at: Position): string => {
    const { context } = at;
    if (
      node.type.startsWith('JSX') ||
      !(known.test(node.type) || typeOnlyNodes.has(node.type)) ||
      (node['decorators'] as unknown[] | undefined)?.length
    ) {
      return leave(node, node.type);
    }
    if (
      [node['name'], node['value'], (node['value'] as { cooked?: unknown } | undefined)?.cooked].includes('__proto__')
    ) {
      gap(node, '__proto__', true);
    }
    const rewritten = rewrite(node, at);
    if (rewritten !== undefined) {
      return rewritten;
    }
    const test = testKeys.get(node.type);
    return splice([node.start, node.end], childrenOf(node), (child) => {
      const childContext = contextOfChild(node, child.key, context);
      const text = print(child.node, {
        context: childContext,
        parent: node,
        key: child.key,
      });
      return decorate({
        parent: node,
        child,
        text,
        context: childContext,
        test: test?.key === child.key,
      });
    });
  };

  /** Wrap a printed child where its position calls for it: tests, cases, holes and keys. */
  const decorate = (
    input: Readonly<{
      parent: Node;
      child: Child;
      text: string;
      context: Context;
      test: boolean;
    }>,
  ): string => {
    const { parent, child, context } = input;
    // As an argument of a runtime call.
    const text = child.node.type === 'SequenceExpression' ? `(${input.text})` : input.text;
    if (input.test) {
      if (parent.type === 'SwitchStatement') {
        bump('switch');
        return call('disc', [text, site(child.node, 'switch', context)]);
      }
      if (isBooleanValued(child.node)) {
        return input.text;
      }
      bump('truthiness test');
      return call('tv', [text, site(child.node, 'truthiness', context)]);
    }
    if (parent.type === 'SwitchCase' && child.key === 'test' && !isLiteral(child.node)) {
      return call('disc', [text, site(child.node, 'switch', context)]);
    }
    if (parent.type === 'LogicalExpression' && child.key === 'left' && parent['operator'] !== '??') {
      if (isBooleanValued(child.node)) {
        return input.text;
      }
      bump('logical operand');
      return call('tv', [text, site(child.node, 'truthiness', context)]);
    }
    if (
      (child.key === 'init' && opened.has(parent['id'] as Node)) ||
      (child.key === 'right' && (opened.has(parent['left'] as Node) || parent['operator'] === 'in')) ||
      (child.key === 'right' && parent.type === 'ForInStatement') ||
      (child.key === 'argument' && parent.type === 'SpreadElement' && spreads.has(parent))
    ) {
      return call('open', [text]);
    }
    if (parent.type === 'TemplateLiteral' && child.key === 'expressions') {
      bump('template hole');
      return call('str', [text, site(child.node, 'template', context)]);
    }
    // `[key]` of a member, an object, a class or a pattern, and the name before `in`.
    const isKey = parent['computed']
      ? ['property', 'key'].includes(child.key)
      : parent['operator'] === 'in' && child.key === 'left';
    if (isKey && !isLiteral(child.node) && child.node.type !== 'PrivateIdentifier') {
      bump('computed key');
      return call('key', [text, site(child.node, 'key', context)]);
    }
    return input.text;
  };

  for (const node of redefined) {
    gap(node as Node, redefinedBuiltIn);
  }
  const program = input.program as Node;
  const out = splice([0, code.length], [{ node: program, key: 'program' }], (child) =>
    print(child.node, {
      context: 'value',
      parent: undefined,
      key: child.key,
    }),
  );
  return { code: out, sites, gaps, counts };
}
