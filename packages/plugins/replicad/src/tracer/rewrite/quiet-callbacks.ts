/**
 * Which calls hand over a callback that keeps nothing (charter D27, PA-6 § 6).
 *
 * What a callback of an operation asks the library stays in the operation when the callback only chooses with it. When it
 * writes the answer down, the script has it. A run cannot tell the two apart: a callback that writes nothing says
 * something too (`if (isInside) hit = true`). So the source is read, against a list of what is known to keep nothing.
 * Anything else, a call of an unknown function before all, is taken to keep something.
 *
 * @internal
 */
import type { EstreeNode } from '#tracer/rewrite/scalar-rewrite.js';

type Node = EstreeNode & Readonly<Record<string, unknown>>;

const words = (text: string): ReadonlySet<string> => new Set(text.split(/\s+/u).filter(Boolean));

/** Members that run the function they are given first, and keep nothing of it. */
const runners = words(`
  and either every filter find findIndex findLast findLastIndex flatMap forEach map not ofAngle ofLength reduce
  reduceRight some when
`);
/** Filters of a finder: they change it, so it must be the one the operation gave the callback. */
const filters = words(`
  and atAngleWith atDistance containsPoint either inBox inDirection inList inPlane inShape not ofAngle ofCurveType
  ofLength ofSurfaceType parallelTo when withinDistance
`);
/** Filters that make finders of their own. */
const branches = words('and either not');
/** Other members that change nothing, of built-ins and of the library's edges, faces, boxes and vectors. */
const readers = words(`
  abs acos asin atan atan2 cbrt ceil cos cosh endsWith exp floor hypot includes indexOf isArray isFinite isInside
  isInteger isNaN isOut isEqual isSame join lastIndexOf log log10 log2 max min normalAt pointAt pow round sign sin
  sinh slice sqrt startsWith tan tangentAt tanh toFixed toTuple trunc cross dot equals getAngle normalized
`);
const globals = words('Boolean Number String isFinite isNaN parseFloat parseInt');
const transparent = words(`
  ArrayExpression ArrowFunctionExpression BinaryExpression BlockStatement BreakStatement ChainExpression
  ConditionalExpression ContinueStatement EmptyStatement ExpressionStatement ForStatement FunctionBody
  FunctionDeclaration FunctionExpression Identifier IfStatement Literal LogicalExpression MemberExpression ObjectExpression
  ObjectPattern AssignmentPattern ParenthesizedExpression Property RestElement ReturnStatement TemplateElement
  TemplateLiteral TSAsExpression TSNonNullExpression TSSatisfiesExpression UnaryExpression VariableDeclaration
  VariableDeclarator
`);
const functionNodes = words('ArrowFunctionExpression FunctionDeclaration FunctionExpression');
/** Names whose definition by a script changes what plain syntax does, and built-ins that define what no syntax shows. */
const hooks =
  /^(?:toString|toLocaleString|valueOf|then|next|__define[GS]etter__|definePropert(?:y|ies)|setPrototypeOf|Proxy|Reflect|fromEntries|eval|Function|require)$/u;
/** Modules whose source is read, and those of the library: any other may hold any object. */
const known = /^(?:\.{0,2}\/|@taucad\/|replicad$|replicad-opencascadejs$)/u;

const isNode = (value: unknown): value is Node =>
  value !== null && typeof value === 'object' && typeof (value as { type?: unknown }).type === 'string';

const partsOf = (node: Node): Node[] =>
  Object.entries(node)
    .filter(([key]) => !/type|implements/iu.test(key))
    .flatMap(([, value]) => value)
    .filter((value) => isNode(value));

const bare = (node: Node): Node =>
  /^(?:Parenthesized|TSNonNull|TSAs|TSSatisfies|Chain)Expression$/u.test(node.type)
    ? bare(node['expression'] as Node)
    : node;

/** The name of a member or a key that is written out. */
const nameOf = (node: Node, key: 'key' | 'property'): string | undefined => {
  const held = node[key] as Node;
  return node['computed'] === true ? undefined : String(held['name'] ?? held['value']);
};

/** What a pattern writes to: names and members. */
const targetsOf = (raw: unknown): Node[] => {
  if (!isNode(raw)) {
    return [];
  }
  const node = bare(raw);
  return node.type === 'Identifier' || node.type === 'MemberExpression'
    ? [node]
    : node.type === 'AssignmentPattern'
      ? targetsOf(node['left'])
      : node.type === 'Property'
        ? targetsOf(node['value'])
        : partsOf(node).flatMap((part) => targetsOf(part));
};

/** The names a pattern binds. */
const boundBy = (raw: unknown): string[] =>
  targetsOf(raw).flatMap((node) => (node.type === 'Identifier' ? [String(node['name'])] : []));

/** What `readQuietCallbacks` found. @internal */
export type QuietCallbacks = Readonly<{
  /** Whether a call hands over one function, and that one keeps nothing. */
  isQuiet: (call: EstreeNode) => boolean;
  /** Definitions that take a name this reading trusts: with one in any module, no callback is known to keep nothing. */
  redefined: readonly EstreeNode[];
}>;

/**
 * Read the callbacks of a module.
 * @param program - The module's program.
 * @returns Which calls are quiet, and what the module redefines.
 * @internal
 */
export const readQuietCallbacks = (program: EstreeNode): QuietCallbacks => {
  /** The function each name stands for; undefined when it may be another, or none. */
  const functions = new Map<string, Node | undefined>();
  const redefined: Node[] = [];
  const bind = (name: string, value?: Node): void => {
    functions.set(name, functions.has(name) ? undefined : value);
  };
  const isTrusted = (name: string | undefined): boolean =>
    name === undefined || hooks.test(name) || runners.has(name) || filters.has(name) || readers.has(name);
  const patternParts = new WeakSet<Node>();
  /** The names a module gives out: another may hold them all as the members of one object. */
  const exportedBy = (node: Node): string[] => {
    if (node.type === 'ExportNamedDeclaration' && isNode(node['declaration'])) {
      const { declarations, id } = node['declaration'] as Node & { declarations?: Node[] };
      return (declarations ?? [{ id }]).flatMap(({ id: name }) => boundBy(name));
    }
    const { exported } = node;
    return /^Export(?:Specifier|AllDeclaration)$/u.test(node.type) && isNode(exported)
      ? [String(exported['name'] ?? exported['value'])]
      : [];
  };
  /** Whether a node names a module whose source is not read; one that is worked out leaks as it is. */
  const isUnread = ({ type, source, importKind }: Node): boolean =>
    /^(?:Import|Export)/u.test(type) &&
    isNode(source) &&
    importKind !== 'type' &&
    typeof source['value'] === 'string' &&
    !known.test(source['value']);
  const collect = (node: Node): void => {
    const value = isNode(node['value']) ? node['value'] : undefined;
    const written = /^(?:AssignmentExpression|For(?:Of|In)Statement)$/u.test(node.type) ? targetsOf(node['left']) : [];
    if (functionNodes.has(node.type)) {
      for (const name of (node['params'] as unknown[]).flatMap((parameter) => boundBy(parameter))) {
        bind(name);
      }
    }
    if (node.type === 'FunctionDeclaration' && isNode(node['id'])) {
      bind(String(node['id']['name']), node);
    } else if (node.type === 'VariableDeclarator') {
      const { init, id } = node as Node & { init?: unknown; id: Node };
      const literal = isNode(init) && functionNodes.has(init.type) ? init : undefined;
      for (const name of boundBy(id)) {
        bind(name, id.type === 'Identifier' ? literal : undefined);
      }
    } else if (/^Import\w*Specifier$|^ClassDeclaration$/u.test(node.type)) {
      for (const name of boundBy(node['local'] ?? node['id'])) {
        bind(name);
      }
    }
    for (const { type, name } of written) {
      if (type === 'Identifier') {
        bind(String(name));
      }
    }
    const isAccessor = node['kind'] === 'get' || node['kind'] === 'set';
    const isMember = /^(?:Property|PropertyDefinition|MethodDefinition)$/u.test(node.type);
    const named = String(node['name'] ?? node['value']);
    if (
      isAccessor ||
      (isMember && value?.type !== 'Literal' && !patternParts.has(node) && isTrusted(nameOf(node, 'key'))) ||
      written.some((target) => target.type === 'MemberExpression' && isTrusted(nameOf(target, 'property'))) ||
      exportedBy(node).some((name) => isTrusted(name)) ||
      isUnread(node) ||
      (/^(?:Identifier|Literal)$/u.test(node.type) && hooks.test(named) && named !== 'then')
    ) {
      redefined.push(node);
    }
    for (const part of partsOf(node)) {
      if (node.type === 'ObjectPattern') {
        patternParts.add(part);
      }
      collect(part);
    }
  };
  collect(program as Node);

  /**
   * The functions the callback calls that were read already, or are being read: one that keeps something settles the
   * whole callback, so none is read twice, and none in a cycle stands for more than it was read for.
   */
  let seen = new Set<Node>();
  /** Whether a value that is run may be no function, or one that keeps nothing. */
  const isPlainFunction = (raw: unknown): boolean => {
    if (!isNode(raw)) {
      return false;
    }
    const node = bare(raw);
    if (node.type === 'Identifier') {
      const name = String(node['name']);
      const held = functions.get(name);
      if (!held) {
        return !functions.has(name) && globals.has(name);
      }
      if (seen.has(held)) {
        return true;
      }
      seen.add(held);
      return isPlain(held, new Set(), new Set());
    }
    // One written here is read with everything around it.
    return (
      functionNodes.has(node.type) ||
      node.type === 'Literal' ||
      (node.type === 'ArrayExpression' && (node['elements'] as unknown[]).every((item) => isPlainFunction(item)))
    );
  };
  const isPlainCall = (node: Node, given: ReadonlySet<string>): boolean => {
    const callee = bare(node['callee'] as Node);
    if (callee.type !== 'MemberExpression') {
      return callee.type === 'Identifier' && isPlainFunction(callee);
    }
    const name = nameOf(callee, 'property') ?? '';
    let root = callee;
    while (root.type === 'MemberExpression' || root.type === 'CallExpression') {
      root = bare(root[root.type === 'CallExpression' ? 'callee' : 'object'] as Node);
    }
    const isOwn = root.type === 'Identifier' && given.has(String(root['name']));
    const isKnown = readers.has(name) || (runners.has(name) && !filters.has(name)) || (filters.has(name) && isOwn);
    return isKnown && (!runners.has(name) || isPlainFunction((node['arguments'] as unknown[])[0]));
  };
  /** Whether a function keeps nothing that is handed a finder of its own, as its first parameter. */
  const isPlainCallback = (node: Node, names: ReadonlySet<string>, given: ReadonlySet<string>): boolean => {
    const parameters = node['params'] as Node[];
    const bound = parameters.flatMap((parameter) => boundBy(parameter));
    const own = new Set([...given].filter((name) => !bound.includes(name)));
    if (parameters[0]?.type === 'Identifier') {
      own.add(String(parameters[0]['name']));
    }
    const inner = new Set([...names, ...bound]);
    return (
      node['async'] !== true && node['generator'] !== true && partsOf(node).every((part) => isPlain(part, inner, own))
    );
  };
  /**
   * Whether a node keeps nothing beyond `names`, the names its function declared around it. `given` are those of them
   * that stand for a finder the operation gave.
   */
  // oxlint-disable-next-line complexity -- one case per construct.
  const isPlain = (node: Node, names: ReadonlySet<string>, given: ReadonlySet<string>): boolean => {
    let inner = names;
    let own = given;
    const declared = [
      ...(functionNodes.has(node.type) ? (node['params'] as unknown[]).flatMap((item) => boundBy(item)) : []),
      ...[node['body'], node['init']]
        .flat()
        .flatMap((item) =>
          isNode(item) && item.type === 'VariableDeclaration'
            ? (item['declarations'] as Node[]).flatMap(({ id }) => boundBy(id))
            : [],
        ),
    ];
    if (declared.length > 0) {
      inner = new Set([...names, ...declared]);
      own = new Set([...given].filter((name) => !declared.includes(name)));
    }
    if (node.type === 'AssignmentExpression' || node.type === 'UpdateExpression') {
      const target = bare((node['left'] ?? node['argument']) as Node);
      const name = String(target['name']);
      if (target.type !== 'Identifier' || !names.has(name) || given.has(name)) {
        return false;
      }
    } else if (node.type === 'CallExpression') {
      if (!isPlainCall(node, given)) {
        return false;
      }
      const callee = bare(node['callee'] as Node);
      if (callee.type === 'MemberExpression' && branches.has(nameOf(callee, 'property') ?? '')) {
        // These give each function a new finder.
        const branch = (node['arguments'] as Node[]).flatMap((item) =>
          item.type === 'ArrayExpression' ? (item['elements'] as Node[]) : [item],
        );
        return [callee, ...branch].every(
          (part) =>
            isNode(part) &&
            (functionNodes.has(part.type) ? isPlainCallback(part, names, given) : isPlain(part, names, given)),
        );
      }
    } else if (
      !transparent.has(node.type) ||
      node['operator'] === 'delete' ||
      // One of these may stand for a name of the function around it.
      node['kind'] === 'var' ||
      node['async'] === true ||
      node['generator'] === true
    ) {
      return false;
    }
    return partsOf(node).every((part) => isPlain(part, inner, own));
  };

  return {
    redefined,
    isQuiet(call) {
      const values = (call as Node)['arguments'] as Node[];
      const [callback, ...rest] = values.filter(
        (value) =>
          functionNodes.has(value.type) || (value.type === 'Identifier' && functions.get(String(value['name']))),
      );
      if (!callback || rest.length > 0) {
        return false;
      }
      const written = callback.type === 'Identifier' ? functions.get(String(callback['name']))! : callback;
      seen = new Set();
      return isPlainCallback(written, new Set(), new Set());
    },
  };
};
