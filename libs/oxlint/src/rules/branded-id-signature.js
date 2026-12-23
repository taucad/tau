/**
 * @typedef {import('eslint').Rule.RuleModule} RuleModule
 * @typedef {import('eslint').Rule.Node} Node
 * @typedef {import('../utils/branded-ids.utils.js').IdNameOptions} IdNameOptions
 */

import { idNameOptionsSchema, isIdName, suggestedKind } from '../utils/branded-ids.utils.js';
import { exemptionKey, exemptionOf, isReportingExemptions } from '../utils/id-exemption.utils.js';
import { adviceFor, kindOf } from '../utils/id-kinds.utils.js';
import { idScope, workspacePath } from '../utils/id-scope.utils.js';

/** Names that say nothing about what they name: reported only as the `id` of a record whose kind exists. */
const BARE_ID_NAME = /^(?:ids?|IDs?|_id)$/u;

/** Declarations whose `export` makes their members and parameters part of a module's signature. */
const DECLARATIONS = new Set([
  'TSInterfaceDeclaration',
  'TSTypeAliasDeclaration',
  'FunctionDeclaration',
  'TSDeclareFunction',
  'ClassDeclaration',
  'VariableDeclaration',
]);

/** Nodes whose `params` are parameters. */
const FUNCTION_LIKE = new Set([
  'FunctionDeclaration',
  'FunctionExpression',
  'ArrowFunctionExpression',
  'TSDeclareFunction',
  'TSEmptyBodyFunctionExpression',
  'TSMethodSignature',
  'TSFunctionType',
  'TSConstructorType',
  'TSCallSignatureDeclaration',
  'TSConstructSignatureDeclaration',
]);

/** Generic collections whose one type argument is what they hold. */
const COLLECTIONS = new Set(['Array', 'ReadonlyArray', 'Set', 'ReadonlySet', 'Readonly']);

/**
 * Whether a type holds a plain string id: `string`, `String`, a template literal type, an alias this file gives one, an
 * array, set or readonly view of one, or a union with one (a union with `string` collapses to `string`, whatever else it
 * names).
 *
 * @param {any} type - A type annotation node.
 * @param {ReadonlyMap<string, any>} aliases - This file's type aliases without parameters, by name.
 * @param {Set<string>} [seen] - The aliases already read. A plain one ends the search, so any met again is not plain or
 *   is still being read: each is read once, and one that names itself ends.
 * @returns {boolean}
 */
const isPlainStringType = (type, aliases, seen = new Set()) => {
  switch (type.type) {
    case 'TSStringKeyword':
    case 'TSTemplateLiteralType': {
      return true;
    }
    case 'TSArrayType': {
      return isPlainStringType(type.elementType, aliases, seen);
    }
    case 'TSTypeOperator': {
      return (
        type.operator === 'readonly' &&
        type.typeAnnotation !== undefined &&
        isPlainStringType(type.typeAnnotation, aliases, seen)
      );
    }
    case 'TSTypeReference': {
      const parameters = type.typeArguments?.params ?? [];
      if (type.typeName.type !== 'Identifier') {
        return false;
      }
      const { name } = type.typeName;
      if (aliases.has(name)) {
        if (seen.has(name)) {
          return false;
        }
        seen.add(name);
        return isPlainStringType(aliases.get(name), aliases, seen);
      }
      return (
        name === 'String' ||
        (COLLECTIONS.has(name) && parameters.length === 1 && isPlainStringType(parameters[0], aliases, seen))
      );
    }
    case 'TSUnionType': {
      return type.types.some((/** @type {any} */ member) => isPlainStringType(member, aliases, seen));
    }
    case 'TSIntersectionType': {
      // `string & {}` keeps editor completions for a union but is still any string.
      return (
        type.types.some((/** @type {any} */ member) => member.type === 'TSStringKeyword') &&
        type.types.every(
          (/** @type {any} */ member) =>
            member.type === 'TSStringKeyword' || (member.type === 'TSTypeLiteral' && member.members.length === 0),
        )
      );
    }
    default: {
      return false;
    }
  }
};

/**
 * The name a parameter binds, and its type annotation, for `x: T`, `x: T = …` and `constructor(readonly x: T)`.
 *
 * @param {any} parameter
 * @returns {{ name: string; annotation: any } | undefined}
 */
const parameterBinding = (parameter) => {
  const target =
    parameter.type === 'TSParameterProperty'
      ? parameter.parameter
      : parameter.type === 'AssignmentPattern'
        ? parameter.left
        : parameter;
  const binding = target?.type === 'AssignmentPattern' ? target.left : target;
  if (binding?.type === 'RestElement' && binding.argument.type === 'Identifier') {
    const annotation = binding.typeAnnotation ?? binding.argument.typeAnnotation;
    return annotation ? { name: binding.argument.name, annotation: annotation.typeAnnotation } : undefined;
  }
  if (binding?.type !== 'Identifier' || binding.typeAnnotation === undefined || binding.typeAnnotation === null) {
    return undefined;
  }
  return { name: binding.name, annotation: binding.typeAnnotation.typeAnnotation };
};

/**
 * The key of a non-computed member: an identifier or a string literal. A `#private` key has none.
 *
 * @param {any} node
 * @returns {string | undefined}
 */
const memberKey = (node) => {
  if (node.computed) {
    return undefined;
  }
  if (node.key.type === 'Identifier') {
    return node.key.name;
  }
  return node.key.type === 'Literal' && typeof node.key.value === 'string' ? node.key.value : undefined;
};

/** Types between a record's declaration and its members: `type Chat = Readonly<{ id: string }> & Base`. */
const RECORD_WRAPPERS = new Set([
  'TSInterfaceBody',
  'TSTypeLiteral',
  'TSIntersectionType',
  'TSUnionType',
  'TSTypeReference',
  'TSTypeParameterInstantiation',
]);

/** The package an import specifier names: `@taucad/project-core/chat-id` → `@taucad/project-core`. */
const packageOf = (/** @type {string} */ specifier) =>
  specifier
    .split('/')
    .slice(0, specifier.startsWith('@') ? 2 : 1)
    .join('/');

/**
 * The kind of the id a record's `id` member holds: `ChatId` for the `id` of a type or interface named `Chat`, when that
 * kind exists and this file is of its project or already imports from its package. A record of the same name elsewhere is
 * another one, and a kind added in one package must not turn its unrelated readers red. A member of a nested object is
 * another record's.
 *
 * @param {any} member - A `TSPropertySignature`.
 * @param {string | undefined} file - The workspace-relative path being linted.
 * @param {ReadonlySet<string>} packages - The packages the file imports from.
 * @returns {string | undefined}
 */
const recordIdKind = (member, file, packages) => {
  let owner = member.parent;
  while (owner !== undefined && owner !== null && RECORD_WRAPPERS.has(owner.type)) {
    owner = owner.parent;
  }
  const isRecord = owner?.type === 'TSTypeAliasDeclaration' || owner?.type === 'TSInterfaceDeclaration';
  const name = isRecord ? `${owner.id.name}Id` : undefined;
  const kind = kindOf(name);
  const isNear =
    kind !== undefined &&
    (file?.startsWith(`${kind.project}/`) === true ||
      (kind.import !== undefined && packages.has(packageOf(kind.import))));
  return isNear ? name : undefined;
};

/**
 * Whether a class member is private: `private` or a `#name`.
 *
 * @param {any} node
 * @returns {boolean}
 */
const isPrivateMember = (node) => node.accessibility === 'private' || node.key?.type === 'PrivateIdentifier';

/**
 * The rule's visitors: report each id in an exported signature typed as a plain string or, given `only`, each such id
 * whose name `only` accepts.
 *
 * @param {import('eslint').Rule.RuleContext} context
 * @param {((name: string) => boolean) | undefined} only
 * @returns {import('eslint').Rule.RuleListener}
 */
export const createSignatureListener = (context, only) => {
  if (idScope(context.filename) !== 'source') {
    return {};
  }
  /** @type {IdNameOptions} */
  const options = context.options[0] ?? {};
  const { sourceCode } = context;
  const file = workspacePath(context.filename);
  /** The packages this file imports from. */
  const packages = new Set();
  /** Names exported by a local `export { … }` or `export default <name>` with no source. */
  const exportedNames = new Set();
  /** @type {Array<{ node: any; name: string; annotation: any }>} */
  const candidates = [];
  /** Names bound to React's `useId()`: DOM element ids, not ids. */
  const domIds = new Set();
  /** Every type reference by name, kept to find the local types an exported signature reaches. */
  /** @type {any[]} */
  const typeReferences = [];
  /**
   * The module's own type aliases without parameters, by name, to read one of `string` as `string`. One inside a function
   * is out of an exported signature's reach and may share a name with a module's.
   */
  const aliases = new Map();
  /** Local type aliases and interfaces by name. */
  const localTypes = new Map();
  /** The local types an exported signature reaches, directly or through other local types. */
  const reachedLocalTypes = new Set();

  /**
   * The local type declaration `node` sits in, if any.
   *
   * @param {any} node
   * @returns {string | undefined}
   */
  const enclosingLocalType = (node) => {
    for (let current = node.parent; current; current = current.parent) {
      if (
        (current.type === 'TSTypeAliasDeclaration' || current.type === 'TSInterfaceDeclaration') &&
        localTypes.has(current.id.name)
      ) {
        return current.id.name;
      }
    }
    return undefined;
  };

  const findReachedLocalTypes = () => {
    /** @type {Map<string, Set<string>>} */
    const edges = new Map();
    const roots = new Set();
    for (const reference of typeReferences) {
      const { name } = reference.typeName;
      if (!localTypes.has(name)) {
        continue;
      }
      const from = enclosingLocalType(reference);
      if (from === undefined) {
        if (isExportedSignature(reference)) {
          roots.add(name);
        }
      } else {
        edges.set(from, new Set([...(edges.get(from) ?? []), name]));
      }
    }
    const queue = [...roots];
    while (queue.length > 0) {
      const name = queue.shift();
      if (!reachedLocalTypes.has(name)) {
        reachedLocalTypes.add(name);
        queue.push(...(edges.get(name) ?? []));
      }
    }
  };

  /**
   * Whether a declaration is a local type an exported signature reaches.
   *
   * @param {any} node
   * @returns {boolean}
   */
  const isReachedLocalType = (node) =>
    (node.type === 'TSTypeAliasDeclaration' || node.type === 'TSInterfaceDeclaration') &&
    reachedLocalTypes.has(node.id.name) &&
    node.parent?.type !== 'ExportNamedDeclaration';

  /**
   * Whether `node` is part of an exported signature: inside an exported declaration (or a local type one reaches)
   * and not inside a function body or a callback passed to a call.
   *
   * @param {any} node
   * @returns {boolean}
   */
  const isExportedSignature = (node) => {
    let child = node;
    for (let current = node.parent; current; child = current, current = current.parent) {
      if (FUNCTION_LIKE.has(current.type) && current.body === child) {
        return false;
      }
      // A callback passed to a call inside an exported initializer (`useCb((rId: string) => …)`) is not a signature.
      if (
        (current.type === 'CallExpression' || current.type === 'NewExpression') &&
        current.arguments.includes(child) &&
        FUNCTION_LIKE.has(child.type)
      ) {
        return false;
      }
      if (current.type === 'ExportDefaultDeclaration') {
        return true;
      }
      if (isReachedLocalType(current)) {
        return true;
      }
      if (DECLARATIONS.has(current.type)) {
        const { parent } = current;
        if (parent?.type === 'ExportNamedDeclaration' || parent?.type === 'ExportDefaultDeclaration') {
          return true;
        }
        if (current.type === 'VariableDeclaration') {
          return current.declarations.some(
            (/** @type {any} */ declarator) =>
              declarator.id.type === 'Identifier' && exportedNames.has(declarator.id.name),
          );
        }
        return current.id?.type === 'Identifier' && exportedNames.has(current.id.name);
      }
    }
    return false;
  };

  /**
   * @param {any} node
   * @param {string} name
   * @param {any} annotation
   */
  const consider = (node, name, annotation) => {
    if (domIds.has(name)) {
      return;
    }
    if (
      annotation !== undefined &&
      annotation !== null &&
      (only === undefined || only(name)) &&
      isIdName(name, options) &&
      (!BARE_ID_NAME.test(name) || (name === 'id' && node.type === 'TSPropertySignature'))
    ) {
      candidates.push({ node, name, annotation });
    }
  };

  /** @param {any} node - A function-like node. */
  const considerParameters = (node) => {
    const { parent } = node;
    const isPrivateMethod =
      (parent?.type === 'MethodDefinition' || parent?.type === 'TSAbstractMethodDefinition') && isPrivateMember(parent);
    if (isPrivateMethod) {
      return;
    }
    for (const parameter of node.params ?? []) {
      if (parameter.type === 'TSParameterProperty' && parameter.accessibility === 'private') {
        continue;
      }
      const binding = parameterBinding(parameter);
      if (binding !== undefined) {
        consider(parameter, binding.name, binding.annotation);
      }
    }
  };

  return {
    ...Object.fromEntries([...FUNCTION_LIKE].map((type) => [type, considerParameters])),
    ExportNamedDeclaration(node) {
      if (node.source === null || node.source === undefined) {
        for (const specifier of node.specifiers) {
          if (specifier.local.type === 'Identifier') {
            exportedNames.add(specifier.local.name);
          }
        }
      }
    },
    ImportDeclaration(/** @type {any} */ node) {
      packages.add(packageOf(node.source.value));
    },
    ExportDefaultDeclaration(node) {
      if (node.declaration.type === 'Identifier') {
        exportedNames.add(node.declaration.name);
      }
    },
    TSPropertySignature(/** @type {any} */ node) {
      const key = memberKey(node);
      if (key !== undefined) {
        consider(node, key, node.typeAnnotation?.typeAnnotation);
      }
    },
    ...Object.fromEntries(
      ['PropertyDefinition', 'AccessorProperty', 'TSAbstractPropertyDefinition', 'TSAbstractAccessorProperty'].map(
        (type) => [
          type,
          (/** @type {any} */ node) => {
            const key = memberKey(node);
            if (key !== undefined && !isPrivateMember(node)) {
              consider(node, key, node.typeAnnotation?.typeAnnotation);
            }
          },
        ],
      ),
    ),
    MethodDefinition(/** @type {any} */ node) {
      const key = memberKey(node);
      if (key === undefined || isPrivateMember(node)) {
        return;
      }
      if (node.kind === 'get') {
        consider(node, key, node.value.returnType?.typeAnnotation);
      } else if (node.kind === 'set') {
        consider(node, key, node.value.params[0]?.typeAnnotation?.typeAnnotation);
      }
    },
    VariableDeclarator(/** @type {any} */ node) {
      const callee = node.init?.type === 'CallExpression' ? node.init.callee : undefined;
      const isUseId =
        (callee?.type === 'Identifier' && callee.name === 'useId') ||
        (callee?.type === 'MemberExpression' &&
          callee.property.type === 'Identifier' &&
          callee.property.name === 'useId');
      if (isUseId && node.id.type === 'Identifier') {
        domIds.add(node.id.name);
      }
    },
    TSTypeReference(/** @type {any} */ node) {
      if (node.typeName.type === 'Identifier') {
        typeReferences.push(node);
      }
    },
    TSTypeAliasDeclaration(/** @type {any} */ node) {
      const scope = node.parent?.type === 'ExportNamedDeclaration' ? node.parent.parent : node.parent;
      if (scope?.type === 'Program' && (node.typeParameters === undefined || node.typeParameters === null)) {
        aliases.set(node.id.name, node.typeAnnotation);
      }
      if (node.parent?.type !== 'ExportNamedDeclaration') {
        localTypes.set(node.id.name, node);
      }
    },
    TSInterfaceDeclaration(/** @type {any} */ node) {
      if (node.parent?.type !== 'ExportNamedDeclaration') {
        localTypes.set(node.id.name, node);
      }
    },
    'Program:exit'() {
      findReachedLocalTypes();
      for (const { node, name, annotation } of candidates) {
        const kindName = BARE_ID_NAME.test(name) ? recordIdKind(node, file, packages) : suggestedKind(name);
        const isBareText = kindName === undefined && BARE_ID_NAME.test(name);
        if (domIds.has(name) || isBareText || !isPlainStringType(annotation, aliases) || !isExportedSignature(node)) {
          continue;
        }
        // `project-id-signature` narrows this rule to names it always means; the table does not loosen it.
        const exemption =
          only === undefined ? exemptionOf({ name, filename: context.filename, site: 'signature' }) : undefined;
        if (exemption === undefined) {
          context.report({
            node,
            messageId: 'plainId',
            data: {
              name,
              type: sourceCode.getText(annotation),
              advice: adviceFor({ name, kindName, file, as: 'type' }),
            },
          });
        } else if (isReportingExemptions()) {
          context.report({ node, messageId: 'exempt', data: { name, exemption: exemptionKey(exemption) } });
        }
      }
    },
  };
};

/** @type {RuleModule} */
export const brandedIdSignatureRule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require an id in an exported signature to be typed with its kind (TypeScript policy § 14). A member or ' +
        'parameter named like an id and typed `string`, a string array, a template literal type or an alias this file ' +
        'gives one of them is reported. A bare `id` is reported only as the `id` of a record whose kind is near (`Chat`, ' +
        '`ChatId`), and a name `branded-id-exemptions.js` lists for the file is not an id.',
    },
    messages: {
      plainId: '`{{name}}` is typed `{{type}}`. {{advice}}',
      exempt: '`{{name}}` is exempt as {{exemption}}.',
    },
    schema: [idNameOptionsSchema],
  },
  create(context) {
    return createSignatureListener(context, undefined);
  },
};
