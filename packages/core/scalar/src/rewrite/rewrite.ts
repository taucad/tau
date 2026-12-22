/**
 * The source rewrite: arithmetic, tests and calls in project modules go through the scalar runtime. It reads an
 * ESTree program with `start` and `end` offsets (the shape `rolldown/parseAst` and `oxc-parser` produce, TypeScript
 * nodes included) and rewrites by splicing text, so everything it does not rewrite keeps its bytes. Promoted from
 * X1's TypeScript-compiler rewrite (`x1-traced-scalars/evidence/transform.ts`), which stays its test oracle.
 */
import { scalarRuntimeGlobal } from '#tracer/runtime.js';
import type { ScalarSite } from '#tracer/tracer.js';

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
  'decorators',
]);
const typeOnlyNodes = new Set([
  'TSTypeAliasDeclaration',
  'TSInterfaceDeclaration',
  'TSEnumDeclaration',
  'TSModuleDeclaration',
  'TSDeclareFunction',
  'TSAbstractMethodDefinition',
  'TSAbstractPropertyDefinition',
  'TSIndexSignature',
  'TSImportEqualsDeclaration',
  'TSExportAssignment',
  'TSNamespaceExportDeclaration',
]);
const sideEffects = 'on a target with side effects (left as is)';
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

/** A target that can be read and written twice without side effects. */
const isSimpleTarget = (raw: Node): boolean => {
  const node = unwrapParentheses(raw);
  if (node.type === 'Identifier' || node.type === 'ThisExpression') {
    return true;
  }
  if (node.type === 'TSNonNullExpression' || node.type === 'TSAsExpression') {
    return isSimpleTarget(node['expression'] as Node);
  }
  if (node.type === 'MemberExpression') {
    const object = node['object'] as Node;
    const property = node['property'] as Node;
    if (!node['computed']) {
      return isSimpleTarget(object);
    }
    return isSimpleTarget(object) && (isLiteral(property) || property.type === 'Identifier');
  }
  return false;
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
      out += code.slice(cursor, child.node.start) + render(child);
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

  /**
   * A call, a member or what they start from, with every call routed through the runtime and `?.` written out:
   * `a?.b(c)` becomes `((t) => t == null ? undefined : R.method(t, "b", [c], 0))(a)`. `then` prints what follows.
   */
  const route = (raw: Node, context: Context, then: (text: string) => string): string => {
    const node = unwrapCallee(raw);
    const settled = (value: string, next: (name: string) => string): string => {
      const name = `${runtime}Chain${String(temporaries)}`;
      temporaries += 1;
      return `((${name}) => ${name} == null ? undefined : ${next(name)})(${value})`;
    };
    const read = (member: Node, object: string): string => {
      const property = member['property'] as Node;
      return member['computed']
        ? `${object}[${keyOf(member, context)}]`
        : `${object}.${code.slice(property.start, property.end)}`;
    };
    if (node.type === 'MemberExpression' && (node['object'] as Node).type !== 'Super') {
      return route(node['object'] as Node, context, (object) =>
        node['optional'] ? settled(object, (name) => then(read(node, name))) : then(read(node, object)),
      );
    }
    if (node.type !== 'CallExpression') {
      return then(operandOf(node, raw, context));
    }
    const calleeNode = node['callee'] as Node;
    const callee = unwrapCallee(calleeNode);
    const id = site(node, 'call', context);
    const values = (): string => listOf(node, calleeNode, context);
    bump('call');
    if (callee.type !== 'MemberExpression') {
      return route(callee, context, (target) =>
        node['optional']
          ? settled(target, (name) => then(call('call', [name, 'undefined', values(), id])))
          : then(call('call', [target, 'undefined', values(), id])),
      );
    }
    const object = callee['object'] as Node;
    const property = callee['property'] as Node;
    const isPrivate = property.type === 'PrivateIdentifier';
    if (object.type === 'Super') {
      return then(call('call', [read(callee, 'super'), 'this', values(), id]));
    }
    const invoked = (receiver: string): string => {
      if (node['optional']) {
        return settled(read(callee, receiver), (name) => then(call('call', [name, receiver, values(), id])));
      }
      return then(
        isPrivate
          ? call('call', [read(callee, receiver), receiver, values(), id])
          : call('method', [receiver, keyOf(callee, context), values(), id]),
      );
    };
    return route(object, context, (receiver) => {
      if (callee['optional']) {
        return settled(receiver, invoked);
      }
      if (node['optional'] && !isSimpleTarget(object)) {
        const name = `${runtime}Chain${String(temporaries)}`;
        temporaries += 1;
        return `((${name}) => ${invoked(name)})(${receiver})`;
      }
      return invoked(receiver);
    });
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
        const operator = node['operator'] as string;
        if (operator === '=') {
          return undefined;
        }
        const left = node['left'] as Node;
        const right = node['right'] as Node;
        const base = operator.slice(0, -1);
        const isLogical = base === '||' || base === '&&';
        if (base === '??') {
          return undefined;
        }
        if (!isSimpleTarget(left)) {
          gap(node, `${isLogical ? 'logical' : 'compound'} assignment ${sideEffects}`, isLogical);
          return undefined;
        }
        bump(isLogical ? 'logical assignment' : 'compound assignment');
        const operatorAt = findOperator([left.end, right.start], operator);
        const children = childrenOf(node);
        const target = inside(node, context, [node.start, operatorAt], children).trim();
        const value = inside(node, context, [operatorAt + operator.length, node.end], children);
        if (isLogical) {
          return `(${call('tv', [target, site(node, 'truthiness', context)])} ${base} (${target} = ${value}))`;
        }
        const helper = arithmetic[base];
        const id = site(node, helper ?? base, context);
        const computed = helper
          ? call(helper, [target, value, id])
          : call('bit', [JSON.stringify(base), target, value, id]);
        return `(${target} = ${computed})`;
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
          case 'typeof': {
            bump('typeof');
            const inner = operand();
            const target = unwrapParentheses(argument);
            if (target.type === 'Identifier') {
              const name = target['name'] as string;
              return `(typeof ${name} === "undefined" ? "undefined" : ${call('typeOf', [inner])})`;
            }
            return call('typeOf', [inner]);
          }
          default: {
            return undefined;
          }
        }
      }
      case 'UpdateExpression': {
        const operator = node['operator'] as string;
        const argument = node['argument'] as Node;
        if (!isSimpleTarget(argument)) {
          gap(node, `increment ${sideEffects}`);
          return undefined;
        }
        bump('increment');
        const prefix = node['prefix'] === true;
        const range: readonly [number, number] = prefix
          ? [findOperator([node.start, argument.start], operator) + 2, node.end]
          : [node.start, findOperator([argument.end, node.end], operator)];
        const target = inside(node, context, range).trim();
        const id = site(node, 'increment', context);
        const assignment = `${target} = ${call(operator === '++' ? 'add' : 'sub', [target, '1', id])}`;
        if (prefix) {
          return `(${assignment})`;
        }
        const unused = parent?.type === 'ExpressionStatement' || (parent?.type === 'ForStatement' && key === 'update');
        return unused ? assignment : call('first', [target, assignment]);
      }
      case 'ChainExpression': {
        const chain = node['expression'] as Node;
        if (!chainCalls(chain)) {
          return undefined;
        }
        if (suspends(chain) || (parent?.type === 'UnaryExpression' && parent['operator'] === 'delete')) {
          gap(node, 'optional call that awaits or is deleted (left as is)', true);
          return code.slice(node.start, node.end);
        }
        return route(chain, context, (text) => text);
      }
      case 'CallExpression': {
        const callee = node['callee'] as Node;
        const target = unwrapCallee(callee);
        if (target.type === 'Super') {
          bump('super');
          return `super(...${call('parent', ['new.target', listOf(node, callee, context), site(node, 'super', context)])})`;
        }
        if (target['name'] === 'eval') {
          gap(node, 'eval');
        }
        if (
          target.type === 'MemberExpression' &&
          (target['property'] as Node).type === 'PrivateIdentifier' &&
          !isSimpleTarget(target['object'] as Node)
        ) {
          gap(node, `private call ${sideEffects}`, true);
          return code.slice(node.start, node.end);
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
        const tag = unwrapCallee(node['tag'] as Node);
        const isRouted = isSimpleTarget(tag);
        gap(node, 'tagged template (holes are the arguments of its tag)', !isRouted);
        // The holes are the tag's arguments, not string conversions: print them without the template wrapper.
        return splice([node.start, node.end], childrenOf(node), (child) =>
          child.key === 'quasi'
            ? splice([child.node.start, child.node.end], childrenOf(child.node), (hole) => {
                const text = operandOf(hole.node, child.node, context);
                return isRouted && hole.key === 'expressions'
                  ? call('hole', [code.slice(tag.start, tag.end), text])
                  : text;
              })
            : print(child.node, {
                context: contextOfChild(node, child.key, context),
                parent: node,
                key: child.key,
              }),
        );
      }
      default: {
        return undefined;
      }
    }
  };

  const print = (node: Node, at: Position): string => {
    const { context } = at;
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
    const { parent, child, text, context } = input;
    if (input.test) {
      if (parent.type === 'SwitchStatement') {
        bump('switch');
        return call('disc', [text, site(child.node, 'switch', context)]);
      }
      if (isBooleanValued(child.node)) {
        return text;
      }
      bump('truthiness test');
      return call('tv', [text, site(child.node, 'truthiness', context)]);
    }
    if (parent.type === 'SwitchCase' && child.key === 'test' && !isLiteral(child.node)) {
      return call('disc', [text, site(child.node, 'switch', context)]);
    }
    if (parent.type === 'LogicalExpression' && child.key === 'left' && parent['operator'] !== '??') {
      if (isBooleanValued(child.node)) {
        return text;
      }
      bump('logical operand');
      return call('tv', [text, site(child.node, 'truthiness', context)]);
    }
    if (parent.type === 'TemplateLiteral' && child.key === 'expressions') {
      bump('template hole');
      return call('str', [text, site(child.node, 'template', context)]);
    }
    if (
      parent.type === 'MemberExpression' &&
      child.key === 'property' &&
      parent['computed'] &&
      !isLiteral(child.node)
    ) {
      bump('computed key');
      return call('key', [text, site(child.node, 'key', context)]);
    }
    return text;
  };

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
