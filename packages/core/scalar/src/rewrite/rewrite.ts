/**
 * The source rewrite: arithmetic, tests and `Math` in project modules become calls on the scalar runtime. It reads an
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
  /** Route bare-specifier imports through `runtime.foreign`, so other libraries are escapes. Default `true`. */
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
const globalFunctions = new Set(['isFinite', 'isNaN', 'Number', 'String', 'Boolean', 'parseFloat', 'parseInt']);
const numberFunctions = new Set(['isFinite', 'isNaN', 'isInteger', 'isSafeInteger', 'parseFloat', 'parseInt']);
const predicateMethods = new Set(['filter', 'find', 'findIndex', 'findLast', 'findLastIndex', 'some', 'every']);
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
const functionNodes = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);
const testKeys: ReadonlyMap<string, Readonly<{ key: string; context: Context }>> = new Map([
  ['IfStatement', { key: 'test', context: 'branch' }],
  ['ConditionalExpression', { key: 'test', context: 'branch' }],
  ['WhileStatement', { key: 'test', context: 'loop-bound' }],
  ['DoWhileStatement', { key: 'test', context: 'loop-bound' }],
  ['ForStatement', { key: 'test', context: 'loop-bound' }],
  ['SwitchStatement', { key: 'discriminant', context: 'branch' }],
]);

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
  const gap = (node: Node, construct: string): void => {
    gaps.push({
      line: position(node.start).line,
      construct,
      text: code.slice(node.start, node.end).replaceAll(/\s+/g, ' ').slice(0, 100),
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
    const left = splice([node.start, at], children, (child) =>
      print(child.node, { context, parent: node, key: child.key }),
    );
    const right = splice([at + operator.length, node.end], children, (child) =>
      print(child.node, { context, parent: node, key: child.key }),
    );
    return `${left},${right}`;
  };

  const printImport = (node: Node): string | undefined => {
    const source = node['source'] as Node;
    const specifier = source['value'] as string;
    const specifiers = (node['specifiers'] as Node[] | undefined) ?? [];
    if (
      !routeImports ||
      specifier.startsWith('.') ||
      specifier.startsWith('/') ||
      node['importKind'] === 'type' ||
      specifiers.length === 0
    ) {
      return undefined;
    }
    const namespace = `${runtime}Namespace${String(namespaces)}`;
    const facade = `${runtime}Module${String(namespaces)}`;
    namespaces += 1;
    const quoted = code.slice(source.start, source.end);
    const statements = [
      `import * as ${namespace} from ${quoted};`,
      `const ${facade} = ${runtime}.foreign(${namespace}, ${quoted});`,
    ];
    const named: string[] = [];
    const types: string[] = [];
    for (const entry of specifiers) {
      const local = (entry['local'] as Node)['name'] as string;
      if (entry.type === 'ImportDefaultSpecifier') {
        statements.push(`const ${local} = ${facade}.default;`);
      } else if (entry.type === 'ImportNamespaceSpecifier') {
        statements.push(`const ${local} = ${facade};`);
      } else if (entry['importKind'] === 'type') {
        types.push(code.slice(entry.start, entry.end).replace(/^type\s+/, ''));
      } else {
        const imported = entry['imported'] as Node;
        const name = imported.type === 'Literal' ? JSON.stringify(imported['value']) : (imported['name'] as string);
        named.push(name === local ? local : `${name}: ${local}`);
      }
    }
    if (named.length > 0) {
      statements.push(`const { ${named.join(', ')} } = ${facade};`);
    }
    if (types.length > 0) {
      statements.push(`import type { ${types.join(', ')} } from ${quoted};`);
    }
    bump('import');
    return statements.join(' ');
  };

  // oxlint-disable-next-line complexity -- one case per rewritten construct.
  const rewrite = (node: Node, at: Position): string | undefined => {
    const { context, parent, key } = at;
    if (typeOnlyNodes.has(node.type)) {
      return code.slice(node.start, node.end);
    }
    switch (node.type) {
      case 'ImportDeclaration': {
        return printImport(node);
      }
      case 'ExportNamedDeclaration':
      case 'ExportAllDeclaration': {
        const source = node['source'] as Node | undefined;
        const specifier = source?.['value'];
        if (
          routeImports &&
          typeof specifier === 'string' &&
          !specifier.startsWith('.') &&
          node['exportKind'] !== 'type'
        ) {
          gap(node, `re-export from bare module '${specifier}' (not routed)`);
        }
        return undefined;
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
        if (operator === '||=' || operator === '&&=' || operator === '??=') {
          gap(node, `logical assignment ${operator} (truthiness not traced)`);
          return undefined;
        }
        if (!isSimpleTarget(left)) {
          gap(node, 'compound assignment on a target with side effects (left as is)');
          return undefined;
        }
        bump('compound assignment');
        const operatorAt = findOperator([left.end, right.start], operator);
        const children = childrenOf(node);
        const target = splice([node.start, operatorAt], children, (child) =>
          print(child.node, { context, parent: node, key: child.key }),
        ).trim();
        const value = splice([operatorAt + operator.length, node.end], children, (child) =>
          print(child.node, { context, parent: node, key: child.key }),
        );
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
        const operand = (): string =>
          splice([node.start + operator.length, node.end], childrenOf(node), (child) =>
            print(child.node, { context, parent: node, key: child.key }),
          );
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
          gap(node, 'increment on a target with side effects (left as is)');
          return undefined;
        }
        bump('increment');
        const prefix = node['prefix'] === true;
        const range: readonly [number, number] = prefix
          ? [findOperator([node.start, argument.start], operator) + 2, node.end]
          : [node.start, findOperator([argument.end, node.end], operator)];
        const target = splice(range, childrenOf(node), (child) =>
          print(child.node, { context, parent: node, key: child.key }),
        ).trim();
        const id = site(node, 'increment', context);
        const assignment = `${target} = ${call(operator === '++' ? 'add' : 'sub', [target, '1', id])}`;
        if (prefix) {
          return `(${assignment})`;
        }
        const unused = parent?.type === 'ExpressionStatement' || (parent?.type === 'ForStatement' && key === 'update');
        return unused ? assignment : call('first', [target, assignment]);
      }
      case 'MemberExpression': {
        const object = node['object'] as Node;
        const property = node['property'] as Node;
        if (!node['computed'] && object.type === 'Identifier' && property.type === 'Identifier') {
          const name = property['name'] as string;
          if (object['name'] === 'Math') {
            bump('Math member');
            return `${runtime}.math.${name}`;
          }
          if (object['name'] === 'Number' && numberFunctions.has(name)) {
            bump('Number member');
            return `${runtime}.number.${name}`;
          }
        }
        return undefined;
      }
      case 'Identifier': {
        if (node['name'] !== 'Math' || !parent) {
          return undefined;
        }
        const asValue =
          (parent.type === 'VariableDeclarator' && key === 'init') ||
          (parent.type === 'CallExpression' && key === 'arguments') ||
          parent.type === 'SpreadElement' ||
          (parent.type === 'ReturnStatement' && key === 'argument');
        if (asValue) {
          bump('Math as a value');
          return `${runtime}.math`;
        }
        if (!['MemberExpression', 'Property', 'ImportSpecifier', 'ExportSpecifier'].includes(parent.type)) {
          gap(node, 'Math referenced in an unmodelled position');
        }
        return undefined;
      }
      case 'TaggedTemplateExpression': {
        gap(node, 'tagged template (holes reach the tag function untraced)');
        // The holes are the tag's arguments, not string conversions: print them without the template wrapper.
        return splice([node.start, node.end], childrenOf(node), (child) =>
          child.key === 'quasi'
            ? splice([child.node.start, child.node.end], childrenOf(child.node), (hole) =>
                print(hole.node, {
                  context,
                  parent: child.node,
                  key: 'tagged',
                }),
              )
            : print(child.node, {
                context: contextOfChild(node, child.key, context),
                parent: node,
                key: child.key,
              }),
        );
      }
      case 'WithStatement': {
        gap(node, 'with statement');
        return undefined;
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

  /** Wrap a printed child where its position calls for it: tests, holes, keys, predicates, global functions. */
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
    if (parent.type === 'CallExpression') {
      const callee = parent['callee'] as Node;
      if (child.key === 'callee' && callee.type === 'Identifier' && globalFunctions.has(callee['name'] as string)) {
        bump(`global ${callee['name'] as string}()`);
        return `${runtime}.global.${callee['name'] as string}`;
      }
      const isPredicate =
        callee.type === 'MemberExpression' &&
        !callee['computed'] &&
        predicateMethods.has((callee['property'] as Node)['name'] as string);
      if (isPredicate && child.key === 'arguments' && child.node === (parent['arguments'] as Node[])[0]) {
        bump('predicate callback');
        return call('pred', [text]);
      }
      if (callee.type === 'Identifier' && callee['name'] === 'eval' && child.key === 'callee') {
        gap(parent, 'eval');
      }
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
