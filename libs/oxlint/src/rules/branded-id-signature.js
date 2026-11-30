/**
 * @typedef {import('eslint').Rule.RuleModule} RuleModule
 * @typedef {import('eslint').Rule.Node} Node
 * @typedef {import('../utils/branded-ids.utils.js').IdNameOptions} IdNameOptions
 */

import { idNameOptionsSchema, idScope, isIdName, suggestedKind } from '../utils/branded-ids.utils.js';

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

/**
 * Whether a type is `string`, `string[]`, `readonly string[]`, `Array<string>`, `ReadonlyArray<string>`, a template
 * literal type, or a union of those with `undefined` or `null`.
 *
 * @param {any} type - A type annotation node.
 * @returns {boolean}
 */
const isPlainStringType = (type) => {
  switch (type.type) {
    case 'TSStringKeyword':
    case 'TSTemplateLiteralType': {
      return true;
    }
    case 'TSArrayType': {
      return type.elementType.type === 'TSStringKeyword';
    }
    case 'TSTypeOperator': {
      return (
        type.operator === 'readonly' && type.typeAnnotation !== undefined && isPlainStringType(type.typeAnnotation)
      );
    }
    case 'TSTypeReference': {
      const parameters = type.typeArguments?.params ?? [];
      return (
        type.typeName.type === 'Identifier' &&
        (type.typeName.name === 'Array' || type.typeName.name === 'ReadonlyArray') &&
        parameters.length === 1 &&
        parameters[0].type === 'TSStringKeyword'
      );
    }
    case 'TSUnionType': {
      const nonNullish = type.types.filter(
        (/** @type {any} */ member) => member.type !== 'TSUndefinedKeyword' && member.type !== 'TSNullKeyword',
      );
      return nonNullish.length > 0 && nonNullish.every((/** @type {any} */ member) => isPlainStringType(member));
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
  if (binding?.type !== 'Identifier' || binding.typeAnnotation === undefined || binding.typeAnnotation === null) {
    return undefined;
  }
  return { name: binding.name, annotation: binding.typeAnnotation.typeAnnotation };
};

/** @type {RuleModule} */
export const brandedIdSignatureRule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require an id in an exported signature to be typed with its kind (TypeScript policy § 14). A member or ' +
        'parameter named like an id and typed `string`, a string array or a template literal type is reported.',
    },
    messages: {
      plainId: '`{{name}}` is an id: type it with its kind ({{suggestion}}), not `{{type}}`.',
    },
    schema: [idNameOptionsSchema],
  },
  create(context) {
    if (idScope(context.filename) !== 'source') {
      return {};
    }
    /** @type {IdNameOptions} */
    const options = context.options[0] ?? {};
    const { sourceCode } = context;
    /** Names exported by a local `export { … }` or `export default <name>` with no source. */
    const exportedNames = new Set();
    /** @type {Array<{ node: any; name: string; annotation: any }>} */
    const candidates = [];

    /**
     * The exported declaration `node` is a signature of, or `undefined` when it sits in a local declaration or a
     * function body.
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
      if (annotation !== undefined && annotation !== null && isIdName(name, options) && isPlainStringType(annotation)) {
        candidates.push({ node, name, annotation });
      }
    };

    /** @param {any} node - A function-like node. */
    const considerParameters = (node) => {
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
      ExportDefaultDeclaration(node) {
        if (node.declaration.type === 'Identifier') {
          exportedNames.add(node.declaration.name);
        }
      },
      TSPropertySignature(/** @type {any} */ node) {
        if (!node.computed && node.key.type === 'Identifier') {
          consider(node, node.key.name, node.typeAnnotation?.typeAnnotation);
        }
      },
      PropertyDefinition(/** @type {any} */ node) {
        if (!node.computed && node.key.type === 'Identifier' && node.accessibility !== 'private') {
          consider(node, node.key.name, node.typeAnnotation?.typeAnnotation);
        }
      },
      'Program:exit'() {
        for (const { node, name, annotation } of candidates) {
          if (isExportedSignature(node)) {
            const kind = suggestedKind(name);
            context.report({
              node,
              messageId: 'plainId',
              data: {
                name,
                type: sourceCode.getText(annotation),
                suggestion: kind === undefined ? 'its kind' : `\`${kind}\``,
              },
            });
          }
        }
      },
    };
  },
};
