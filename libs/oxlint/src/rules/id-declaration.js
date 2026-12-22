/**
 * @typedef {import('eslint').Rule.RuleModule} RuleModule
 */

import {
  KIND_SCHEMA_NAME,
  createZodBindings,
  isClosedSetSchema,
  isKindSchemaReference,
  observeZodImport,
  singularOf,
  stripTypeWrappers,
  zodFunctionName,
} from '../utils/branded-ids.utils.js';
import { kindOf, parseAdviceFor } from '../utils/id-kinds.utils.js';
import { idScope, workspacePath } from '../utils/id-scope.utils.js';

/** The module that declares the helper. */
const HELPER_MODULE = '@taucad/ids';

/** The helper's exports that make a kind; imported by name, never renamed. */
const HELPER_EXPORTS = new Set(['Id', 'IdSchema', 'idSchema']);

/** Parents under which an identifier is a name, not a reference to a value. */
const NOT_REFERENCES = new Set([
  'ImportSpecifier',
  'ImportDefaultSpecifier',
  'ImportNamespaceSpecifier',
  'TSQualifiedName',
  'TSTypeReference',
  'TSPropertySignature',
  'MethodDefinition',
  'PropertyDefinition',
]);

/** The helper's formats: a kind schema's argument is one of these, or a same-file const of one. */
const FORMATS = new Set(['prefixedIdFormat', 'opaqueIdFormat', 'sha256DigestFormat', 'gitObjectIdFormat']);

/**
 * Whether a call makes one of the helper's formats.
 *
 * @param {any} node
 * @returns {boolean}
 */
const isFormatCall = (node) =>
  node?.type === 'CallExpression' && node.callee.type === 'Identifier' && FORMATS.has(node.callee.name);

/** Methods that add metadata to a schema and leave its checks alone. */
const METADATA_METHODS = new Set(['describe', 'meta']);

/**
 * Methods that add a check to a format and keep every check it had, so the result only refuses more: a kind whose
 * format needs one more rule (a revision id that never starts with `-`, a git branch name) adds it this way.
 */
const NARROWING_METHODS = new Set(['regex', 'refine']);

/** A type whose name says it is an id kind: it ends in `Id` or `Ids` after a lowercase letter or digit, or in `Digest`. */
const KIND_TYPE_NAME = /[\da-z](?:Id|Ids)$|Digest$/u;

/** A type alias or interface that must be a kind or a closed set: its name ends in `Id` or `Digest`. */
const KIND_ALIAS_NAME = /[\da-z](?:Id|Digest)$/u;

/** Utility types whose result can be a string only when their first argument can. */
const FIRST_ARGUMENT_UTILITIES = new Set([
  'Readonly',
  'Omit',
  'Pick',
  'Partial',
  'Required',
  'NonNullable',
  'Exclude',
  'Uppercase',
  'Lowercase',
  'Capitalize',
  'Uncapitalize',
]);

/**
 * React functions whose type argument says what a component's state holds. They keep a kind and check what they are
 * given against it, so they cannot make one.
 */
const STATE_CONTAINERS = new Set(['useState', 'useRef', 'createContext']);

/** Generic types that hold values of their arguments, or read a union off one. */
const VALUE_WRAPPERS = new Set([
  'Array',
  'ReadonlyArray',
  'Set',
  'ReadonlySet',
  'Readonly',
  'Exclude',
  'Extract',
  'NonNullable',
]);

/** Zod schema types whose first type argument is the schema's output. */
const ZOD_SCHEMA_TYPES = new Set(['ZodType', 'ZodSchema', 'Schema', 'ZodTypeAny', 'ZodCustom', 'ZodBranded']);

/** Zod type helpers that read a schema's output or input. */
const ZOD_OUTPUT_TYPES = new Set(['infer', 'output', 'input', 'TypeOf']);

/**
 * The name a type reference ends in: `ProjectId` for `ProjectId` and `ns.ProjectId`.
 *
 * @param {any} type - A `TSTypeReference`.
 * @returns {string | undefined}
 */
const typeReferenceName = (type) => {
  if (type.typeName.type === 'Identifier') {
    return type.typeName.name;
  }
  return type.typeName.type === 'TSQualifiedName' ? type.typeName.right.name : undefined;
};

/**
 * Whether a call makes a React state container: `useState(…)` or `React.useRef(…)`.
 *
 * @param {any} callee
 * @returns {boolean}
 */
const isStateContainer = (callee) => {
  const name = callee.type === 'MemberExpression' && !callee.computed ? callee.property.name : callee.name;
  return STATE_CONTAINERS.has(name);
};

/**
 * The first type name under `type` that is named like a kind and is a value of the type: itself, a member of its union,
 * or what a collection of it holds. Not a key or a member of an object type, such as `Record<KernelId, …>`.
 *
 * @param {any} type
 * @returns {string | undefined}
 */
const kindNamedValue = (type) => {
  if (type.type === 'TSTypeReference') {
    const name = typeReferenceName(type);
    if (name !== undefined && KIND_TYPE_NAME.test(name)) {
      return name;
    }
    const [first] = type.typeArguments?.params ?? [];
    return name !== undefined && VALUE_WRAPPERS.has(name) && first !== undefined ? kindNamedValue(first) : undefined;
  }
  const isCollection = ['TSArrayType', 'TSTupleType', 'TSUnionType', 'TSTypeOperator'].includes(type.type);
  return isCollection
    ? childNodes(type)
        .map((child) => kindNamedValue(child))
        .find((name) => name !== undefined)
    : undefined;
};

/**
 * The type nodes directly under `node`.
 *
 * @param {any} node
 * @returns {any[]}
 */
const childNodes = (node) =>
  Object.entries(node).flatMap(([key, value]) => {
    if (key === 'parent' || value === null || typeof value !== 'object') {
      return [];
    }
    const values = Array.isArray(value) ? value : [value];
    return values.filter((/** @type {any} */ child) => child !== null && typeof child?.type === 'string');
  });

/**
 * The type parameters and `infer` names a type alias or interface declares.
 *
 * @param {any} declaration
 * @returns {Set<string>}
 */
const declaredTypeParameters = (declaration) => {
  const names = new Set();
  const visit = (/** @type {any} */ node) => {
    if (node.type === 'TSTypeParameter') {
      names.add(typeof node.name === 'string' ? node.name : node.name.name);
    }
    for (const child of childNodes(node)) {
      visit(child);
    }
  };
  visit(declaration);
  return names;
};

/**
 * Whether a closed set is read off a value: `keyof typeof x`, or an indexed access into `typeof x` (possibly
 * repeated, `(typeof x)[number]['id']`) by `number`, a literal or `keyof typeof x`.
 *
 * @param {any} type
 * @returns {boolean}
 */
const isValueKeyed = (type) => {
  if (type.type === 'TSTypeOperator') {
    return type.operator === 'keyof' && type.typeAnnotation?.type === 'TSTypeQuery';
  }
  if (type.type !== 'TSIndexedAccessType') {
    return false;
  }
  const { objectType, indexType } = type;
  const fromValue = objectType.type === 'TSTypeQuery' || isValueKeyed(objectType);
  return (
    fromValue && (indexType.type === 'TSNumberKeyword' || indexType.type === 'TSLiteralType' || isValueKeyed(indexType))
  );
};

/**
 * Whether a type can be a string that is not one of a closed set: `string`, a template literal, `String`, an
 * intersection or union with one, or an indexed access or `keyof` that may produce one. Literals, object, mapped,
 * function and tuple types, type parameters and `infer` names, and references to other named types cannot.
 *
 * @param {any} type
 * @param {Set<string>} parameters - The type parameters and `infer` names in scope.
 * @returns {boolean}
 */
const canBeString = (type, parameters) => {
  switch (type.type) {
    case 'TSStringKeyword':
    case 'TSTemplateLiteralType': {
      return true;
    }
    case 'TSUnionType':
    case 'TSIntersectionType': {
      return type.types.some((/** @type {any} */ member) => canBeString(member, parameters));
    }
    case 'TSConditionalType': {
      return canBeString(type.trueType, parameters) || canBeString(type.falseType, parameters);
    }
    case 'TSIndexedAccessType':
    case 'TSTypeOperator': {
      return canKeyBeString(type, parameters);
    }
    case 'TSTypeReference': {
      return canReferenceBeString(type, parameters);
    }
    default: {
      return false;
    }
  }
};

/**
 * Whether an indexed access or type operator can be a string: one not read off a value, nor off a type parameter;
 * `readonly T` when `T` can.
 *
 * @param {any} type - A `TSIndexedAccessType` or `TSTypeOperator`.
 * @param {Set<string>} parameters
 * @returns {boolean}
 */
const canKeyBeString = (type, parameters) => {
  if (type.type === 'TSTypeOperator' && type.operator !== 'keyof') {
    return type.typeAnnotation !== undefined && canBeString(type.typeAnnotation, parameters);
  }
  const target = type.type === 'TSIndexedAccessType' ? type.objectType : type.typeAnnotation;
  const isParameter = target?.type === 'TSTypeReference' && parameters.has(typeReferenceName(target));
  return !isValueKeyed(type) && !isParameter;
};

/**
 * Whether a type reference can be a string: `String`, or a utility type over a type that can.
 *
 * @param {any} type - A `TSTypeReference`.
 * @param {Set<string>} parameters
 * @returns {boolean}
 */
const canReferenceBeString = (type, parameters) => {
  const name = typeReferenceName(type);
  const [first, second] = type.typeArguments?.params ?? [];
  if (name === 'String') {
    return true;
  }
  if (first === undefined || name === undefined) {
    return false;
  }
  if (name === 'Extract') {
    return second !== undefined && canBeString(first, parameters) && canBeString(second, parameters);
  }
  return FIRST_ARGUMENT_UTILITIES.has(name) && canBeString(first, parameters);
};

/** @type {RuleModule} */
export const idDeclarationRule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Allow id kinds to be declared only through the `@taucad/ids` helper (TypeScript policy § 14): no `.brand()` ' +
        'outside it, no cast, type guard or Zod schema type that makes an id, and kinds, kind schemas and names that ' +
        'look like kinds in their one shape.',
    },
    messages: {
      brandOutsideHelper:
        '`.brand()` makes an id kind outside `@taucad/ids`. Declare the kind with `Id<…>` and its schema with `idSchema(…)`.',
      castToId:
        "`{{type}}` holds an id kind: a value gets it only by parsing with its schema or from its owner's mint, never by a cast.{{advice}}",
      castToSet:
        '`{{type}}` is asserted, not checked. `{{name}}` is no id kind the workspace declares. If it is a closed set, narrow with `isOneOf(values, value)` from `@taucad/utils/one-of`, or parse with `z.enum(values)`; if it is an id, declare its kind and parse with its schema.',
      genericForge:
        '`{{type}}` casts a parameter to a type parameter: an identity that forges any type, an id kind included. Parse the value with its schema instead.',
      guardToId:
        "A type guard that narrows to `{{type}}` makes an id kind without parsing. Use the kind's schema (`safeParse`).{{advice}}",
      guardToSet:
        'A type guard that narrows to `{{type}}` is unchecked. `{{name}}` is no id kind the workspace declares. If it is a closed set, narrow with `isOneOf(values, value)` from `@taucad/utils/one-of`, parse with `z.enum(values)`, or drop the predicate where TypeScript infers it; if it is an id, declare its kind and parse with its schema.',
      zodKind:
        "`{{type}}` makes a Zod schema of an id kind outside `idSchema(…)`. Declare the kind's schema with `idSchema` in its owner and import it.",
      helperExport:
        '`@taucad/ids` exports its helper to owner modules only; a re-export of `{{name}}` lets kinds be made where the rules cannot see.',
      helperValue:
        '`idSchema` is only called, where a kind is declared; held in a value it makes kinds the rules cannot see.',
      overloadToId:
        'This overload returns `{{type}}` while its implementation does not, which makes an id kind without parsing.',
      erasedCast:
        '`as {{type}}` assigns to any type, an id kind included, without parsing. Parse the value, or write `as unknown as T` for a non-id `T`.',
      typeArgumentToId:
        '`{{type}}` is given an id kind as a type argument, which makes the kind without parsing. Pass a parsed value instead.',
      declaredKind:
        "An ambient declaration typed `{{type}}` makes an id kind with no value behind it. Import the owner's schema or mint.",
      helperImport:
        'Import `Id`, `IdSchema` and `idSchema` from `@taucad/ids` by name, unrenamed, and from no other module, so the rules can see every kind made.',
      aliasShape:
        "`Id<…>` declares a kind only as the whole of `export type Name = Id<'Name'>` (or `Id<'Name', Base>`), with the brand equal to the alias name.",
      schemaShape:
        '`idSchema(…)` makes a kind schema only as the initializer of a `const` annotated `IdSchema<Kind>`, with `Kind` declared in this module as `Id<…>`, over a format call (`prefixedIdFormat`, `opaqueIdFormat`, `sha256DigestFormat`, `gitObjectIdFormat`), optionally narrowed by `.regex()` or `.refine()`, or a const of one in this module.',
      kindName:
        '`{{name}}` is named like an id kind but is not one. Declare a kind with `Id<…>` and its schema with `idSchema(…)`, or make it a closed set (`z.enum`, a literal union).',
    },
    schema: [],
  },
  create(context) {
    const scope = idScope(context.filename);
    if (scope === 'none' || scope === 'helper') {
      return {};
    }
    const { sourceCode } = context;
    const isSource = scope === 'source';
    const zod = createZodBindings();
    /** Local names bound to the helper's `Id`, `IdSchema` and `idSchema`; a name bound elsewhere is not the helper's. */
    const helperNames = new Map([
      ['Id', true],
      ['IdSchema', true],
      ['idSchema', true],
    ]);
    /** Type aliases declared in this module as `Id<…>`. */
    const declaredKinds = new Set();
    /** Kinds this module imports under another name, by that name: `import type { ChatId as ProductChatId }`. */
    const renamedKinds = new Map();
    /** This module's type aliases named like a kind, by name: `type OpenChatIds = readonly ChatId[]`. */
    const kindNamedAliases = new Map();
    /** Values that are kind schemas: named like one, or made by `idSchema`. */
    const kindSchemas = new Set();
    /** @type {Array<() => void>} */
    const deferred = [];
    /** Consts of this module initialised with a helper format. */
    const formatConsts = new Set();
    /** Aliases of this module that are closed sets: they cannot be a string and hold no kind. */
    const closedAliases = new Set();
    /** Function and method overloads and implementations, by scope and name. */
    /** @type {Array<{ node: any; scope: any; name: string; returnType: any; isImplementation: boolean }>} */
    const signatures = [];

    /**
     * @param {string} name
     * @returns {boolean}
     */
    const isHelper = (name) => helperNames.get(name) === true;

    /**
     * Whether a type is the helper's `Id<…>`.
     *
     * @param {any} type
     * @returns {boolean}
     */
    const isIdReference = (type) =>
      type.type === 'TSTypeReference' &&
      type.typeName.type === 'Identifier' &&
      type.typeName.name === 'Id' &&
      isHelper('Id') &&
      (type.typeArguments?.params ?? []).length > 0;

    /**
     * The first type under `type` (itself included) that holds an id kind: a kind's name, the helper's `Id` or
     * `IdSchema`, or a Zod output type of a kind schema.
     *
     * @param {any} type
     * @returns {boolean}
     */
    const holdsKind = (type) => {
      if (type.type === 'TSTypeReference') {
        const name = typeReferenceName(type);
        if (
          name !== undefined &&
          (declaredKinds.has(name) || renamedKinds.has(name) || kindOf(name) !== undefined || KIND_TYPE_NAME.test(name))
        ) {
          return true;
        }
        if (holdsOwnKind(type)) {
          return true;
        }
      }
      return childNodes(type).some((child) => holdsKind(child));
    };

    /**
     * Whether a type reference makes or reads a kind by itself: the helper's `Id` or `IdSchema`, or a Zod output type of
     * a kind schema.
     *
     * @param {any} type - A `TSTypeReference`.
     * @returns {boolean}
     */
    const holdsOwnKind = (type) => {
      const name = typeReferenceName(type);
      if ((name === 'Id' || name === 'IdSchema') && type.typeName.type === 'Identifier' && isHelper(name)) {
        return true;
      }
      const [first] = type.typeArguments?.params ?? [];
      if (name !== undefined && ZOD_OUTPUT_TYPES.has(name) && first?.type === 'TSTypeQuery') {
        const queried = first.exprName.type === 'Identifier' ? first.exprName.name : first.exprName.right?.name;
        return queried !== undefined && (kindSchemas.has(queried) || KIND_SCHEMA_NAME.test(queried));
      }
      return false;
    };

    /**
     * The first id kind under `type`: one declared here, one the kind index lists, under its own name, a name this file
     * imports it by or its plural (`ChatIds`), or the helper's own. An alias of this file named like a kind stands for what
     * it holds. Any other name only shaped like a kind's (`LanguageId`) is none: `kindName` lets it stand only for a closed
     * set.
     *
     * @param {any} type
     * @param {Set<string>} [seen] - The aliases already read, so each is read once.
     * @returns {string | undefined} The kind's own name.
     */
    const knownKindIn = (type, seen = new Set()) => {
      const named = type.type === 'TSTypeReference' ? kindOfReference(type, seen) : undefined;
      if (named !== undefined) {
        return named;
      }
      for (const child of childNodes(type)) {
        const found = knownKindIn(child, seen);
        if (found !== undefined) {
          return found;
        }
      }
      return undefined;
    };

    /**
     * The kind a type reference's own name stands for, as {@link knownKindIn} reads it.
     *
     * @param {any} type - A `TSTypeReference`.
     * @param {Set<string>} seen
     * @returns {string | undefined}
     */
    const kindOfReference = (type, seen) => {
      const name = typeReferenceName(type);
      if (declaredKinds.has(name) || kindOf(name) !== undefined || holdsOwnKind(type)) {
        return name;
      }
      if (renamedKinds.has(name)) {
        return renamedKinds.get(name);
      }
      const alias = kindNamedAliases.get(name);
      if (alias === undefined) {
        const singular = singularOf(name ?? '');
        return kindOf(singular) === undefined ? undefined : singular;
      }
      if (seen.has(name)) {
        return undefined;
      }
      seen.add(name);
      return knownKindIn(alias, seen);
    };

    /**
     * Record a kind, or a list of one, this module imports under another name.
     *
     * @param {string} local
     * @param {string | undefined} imported - `undefined` for a default or namespace import.
     */
    const recordRenamedKind = (local, imported) => {
      const kind =
        imported === undefined || imported === local
          ? undefined
          : [imported, singularOf(imported)].find((name) => kindOf(name) !== undefined);
      if (kind !== undefined) {
        renamedKinds.set(local, kind);
      }
    };

    /**
     * Report a type that holds a kind where nothing parsed one, or a closed set where nothing checked one. A type that
     * only keys or nests a closed set (`{} as Record<KernelId, string>`) forges no id and is left alone.
     *
     * @param {any} node
     * @param {any} type
     * @param {{ kind: 'castToId' | 'guardToId'; set: 'castToSet' | 'guardToSet' }} messages
     */
    const reportUnparsed = (node, type, messages) => {
      const text = sourceCode.getText(type);
      const kind = knownKindIn(type);
      const set = kind === undefined ? kindNamedValue(type) : undefined;
      if (kind !== undefined) {
        const advice = parseAdviceFor(kind, workspacePath(context.filename), !isSource);
        context.report({ node, messageId: messages.kind, data: { type: text, advice } });
      } else if (set !== undefined) {
        context.report({ node, messageId: messages.set, data: { type: text, name: set } });
      }
    };

    /**
     * @param {any} node
     * @param {any} type
     */
    const reportCast = (node, type) => {
      reportUnparsed(node, type, { kind: 'castToId', set: 'castToSet' });
    };

    /**
     * The type parameters of the function a cast returns from, when the cast's operand is one of that function's
     * parameters: `<T>(value: string): T => value as T`.
     *
     * @param {any} node - A `TSAsExpression` or `TSTypeAssertion`.
     * @returns {boolean}
     */
    const isGenericIdentityCast = (node) => {
      const { typeAnnotation } = node;
      if (typeAnnotation.type !== 'TSTypeReference' || typeAnnotation.typeName.type !== 'Identifier') {
        return false;
      }
      let operand = node.expression;
      while (operand.type === 'TSAsExpression' || operand.type === 'TSTypeAssertion') {
        operand = operand.expression;
      }
      if (operand.type !== 'Identifier') {
        return false;
      }
      let returned = node;
      while (returned.parent?.type === 'TSAsExpression' || returned.parent?.type === 'TSTypeAssertion') {
        returned = returned.parent;
      }
      const holder = returned.parent;
      const isArrowBody = holder?.type === 'ArrowFunctionExpression' && holder.body === returned;
      const statement = holder?.type === 'ReturnStatement' ? holder : undefined;
      const enclosingFunction = isArrowBody ? holder : statement?.parent?.parent;
      if (
        enclosingFunction === undefined ||
        !['ArrowFunctionExpression', 'FunctionExpression', 'FunctionDeclaration'].includes(enclosingFunction.type)
      ) {
        return false;
      }
      const typeParameters = (enclosingFunction.typeParameters?.params ?? []).map((/** @type {any} */ parameter) =>
        typeof parameter.name === 'string' ? parameter.name : parameter.name?.name,
      );
      const parameterNames = enclosingFunction.params.map((/** @type {any} */ parameter) =>
        parameter.type === 'AssignmentPattern' ? parameter.left.name : parameter.name,
      );
      return typeParameters.includes(typeAnnotation.typeName.name) && parameterNames.includes(operand.name);
    };

    /** @param {any} node - A `TSAsExpression` or `TSTypeAssertion`. */
    const checkCast = (node) => {
      if (holdsKind(node.typeAnnotation)) {
        reportCast(node, node.typeAnnotation);
        return;
      }
      if (isGenericIdentityCast(node)) {
        context.report({ node, messageId: 'genericForge', data: { type: sourceCode.getText(node) } });
        return;
      }
      const { type } = node.typeAnnotation;
      // The intermediate of `x as unknown as T` is judged by the outer cast.
      const isIntermediate =
        (node.parent?.type === 'TSAsExpression' || node.parent?.type === 'TSTypeAssertion') &&
        node.parent.expression === node;
      if (isSource && !isIntermediate && (type === 'TSNeverKeyword' || type === 'TSAnyKeyword')) {
        context.report({ node, messageId: 'erasedCast', data: { type: sourceCode.getText(node.typeAnnotation) } });
        return;
      }
      // `value as never` (or `any`, `unknown`) initialising a binding typed with a kind.
      const erased = ['TSNeverKeyword', 'TSAnyKeyword', 'TSUnknownKeyword'].includes(type);
      const declarator = node.parent;
      const annotation =
        declarator?.type === 'VariableDeclarator' ? declarator.id.typeAnnotation?.typeAnnotation : undefined;
      if (erased && declarator.init === node && annotation !== undefined && holdsKind(annotation)) {
        reportCast(node, annotation);
      }
    };

    /**
     * Record a function or method signature, to compare overloads with their implementation.
     *
     * @param {any} node - The declaration, or the method definition.
     * @param {any} functionNode - The function node holding `returnType` and `body`.
     * @param {string | undefined} name
     */
    const recordSignature = (node, functionNode, name) => {
      if (name !== undefined) {
        const scope = node.parent?.type === 'ExportNamedDeclaration' ? node.parent.parent : node.parent;
        signatures.push({
          node,
          scope,
          name,
          returnType: functionNode.returnType?.typeAnnotation,
          isImplementation: functionNode.body !== null && functionNode.body !== undefined,
        });
      }
    };

    const checkOverloads = () => {
      for (const overload of signatures) {
        if (overload.isImplementation || overload.returnType === undefined || !holdsKind(overload.returnType)) {
          continue;
        }
        const implementation = signatures.find(
          (entry) => entry.isImplementation && entry.scope === overload.scope && entry.name === overload.name,
        );
        if (
          implementation !== undefined &&
          (implementation.returnType === undefined || !holdsKind(implementation.returnType))
        ) {
          context.report({
            node: overload.node,
            messageId: 'overloadToId',
            data: { type: sourceCode.getText(overload.returnType) },
          });
        }
      }
    };

    /**
     * Whether an `idSchema(…)` call is the initializer of a `const` annotated `IdSchema<Kind>`, with `Kind` declared
     * in this module as `Id<…>`.
     *
     * @param {any} node
     * @returns {boolean}
     */
    const isShapedSchema = (node) => {
      const declarator = node.parent;
      const isConstInitializer =
        declarator?.type === 'VariableDeclarator' && declarator.init === node && declarator.parent?.kind === 'const';
      return (
        isConstInitializer &&
        isKindAnnotation(declarator.id?.typeAnnotation?.typeAnnotation) &&
        isFormatArgument(node.arguments[0])
      );
    };

    /**
     * Whether an annotation is the helper's `IdSchema<Kind>`, with `Kind` declared in this module as `Id<…>`.
     *
     * @param {any} annotation
     * @returns {boolean}
     */
    const isKindAnnotation = (annotation) => {
      const kind = annotation?.typeArguments?.params?.[0];
      return (
        annotation?.type === 'TSTypeReference' &&
        annotation.typeName.type === 'Identifier' &&
        annotation.typeName.name === 'IdSchema' &&
        isHelper('IdSchema') &&
        kind?.type === 'TSTypeReference' &&
        kind.typeName.type === 'Identifier' &&
        declaredKinds.has(kind.typeName.name)
      );
    };

    /**
     * Whether a kind schema's argument is a helper format call, or a const of this module initialised with one.
     *
     * @param {any} argument
     * @returns {boolean}
     */
    const isFormatArgument = (argument) => {
      let format = argument;
      // `.describe()` and `.meta()` add metadata and keep the format's checks, and `.regex()` and `.refine()` add a
      // check to them, so the wrapped format is still one.
      while (
        format?.type === 'CallExpression' &&
        format.callee.type === 'MemberExpression' &&
        !format.callee.computed &&
        (METADATA_METHODS.has(format.callee.property.name) || NARROWING_METHODS.has(format.callee.property.name))
      ) {
        format = format.callee.object;
      }
      return isFormatCall(format) || (format?.type === 'Identifier' && formatConsts.has(format.name));
    };

    /**
     * @param {any} node
     * @param {string} name
     */
    const reportKindName = (node, name) => {
      context.report({ node, messageId: 'kindName', data: { name } });
    };

    /**
     * Report bindings of a destructuring pattern named like a kind schema.
     *
     * @param {any} pattern
     */
    const checkPattern = (pattern) => {
      if (pattern.type === 'Identifier') {
        if (KIND_SCHEMA_NAME.test(pattern.name)) {
          reportKindName(pattern, pattern.name);
        }
        return;
      }
      const parts =
        pattern.type === 'ObjectPattern'
          ? pattern.properties.map((/** @type {any} */ property) =>
              property.type === 'RestElement' ? property.argument : property.value,
            )
          : pattern.type === 'ArrayPattern'
            ? pattern.elements
            : pattern.type === 'AssignmentPattern'
              ? [pattern.left]
              : pattern.type === 'RestElement'
                ? [pattern.argument]
                : [];
      for (const part of parts) {
        if (part !== null && part !== undefined) {
          checkPattern(part);
        }
      }
    };

    /**
     * Record a binding that holds a kind schema: named like one, annotated `IdSchema<…>` or made by `idSchema`.
     *
     * @param {any} node - A `VariableDeclarator`.
     */
    const recordKindSchema = (node) => {
      if (node.id.type !== 'Identifier') {
        return;
      }
      const init = node.init === null || node.init === undefined ? undefined : stripTypeWrappers(node.init);
      const madeByHelper =
        init?.type === 'CallExpression' && init.callee.type === 'Identifier' && init.callee.name === 'idSchema';
      const annotation = node.id.typeAnnotation?.typeAnnotation;
      if (madeByHelper || annotation?.typeName?.name === 'IdSchema' || KIND_SCHEMA_NAME.test(node.id.name)) {
        kindSchemas.add(node.id.name);
      }
    };

    /**
     * Whether a binding named like a kind schema is initialised as one: `idSchema(…)`, a closed set, or another kind
     * schema with wrappers.
     *
     * @param {any} init
     * @returns {boolean}
     */
    const isKindInitializer = (init) =>
      init !== null &&
      init !== undefined &&
      ((init.type === 'CallExpression' && init.callee.type === 'Identifier' && init.callee.name === 'idSchema') ||
        isClosedSetSchema(init, zod) ||
        isKindSchemaReference(init, zod));

    /**
     * Whether an identifier named `idSchema` refers to the value other than by calling it: not a call's callee, an
     * import, a re-export from a module, a declaration's name, a non-computed key or member, or a type position.
     *
     * @param {any} node
     * @returns {boolean}
     */
    const isReferenceToHelper = (node) => {
      const { parent } = node;
      if (parent === undefined || parent === null || NOT_REFERENCES.has(parent.type)) {
        return false;
      }
      switch (parent.type) {
        case 'CallExpression': {
          return parent.callee !== node;
        }
        case 'VariableDeclarator': {
          return parent.init === node;
        }
        case 'MemberExpression': {
          return parent.object === node || parent.computed;
        }
        case 'Property': {
          return parent.value === node;
        }
        case 'ExportSpecifier': {
          return parent.local === node && (parent.parent?.source === null || parent.parent?.source === undefined);
        }
        default: {
          return true;
        }
      }
    };

    /**
     * Report an ambient `declare const` typed with a kind.
     *
     * @param {any} declaration - A `VariableDeclaration` with `declare`.
     */
    const checkAmbient = (declaration) => {
      if (!isSource) {
        return;
      }
      for (const declarator of declaration.declarations) {
        const annotation = declarator.id.typeAnnotation?.typeAnnotation;
        if (annotation !== undefined) {
          deferred.push(() => {
            if (holdsKind(annotation)) {
              context.report({
                node: declarator,
                messageId: 'declaredKind',
                data: { type: sourceCode.getText(annotation) },
              });
            }
          });
        }
      }
    };

    return {
      ImportDeclaration(/** @type {any} */ node) {
        observeZodImport(zod, node);
        const fromHelper = node.source.value === HELPER_MODULE;
        for (const specifier of node.specifiers) {
          const local = specifier.local.name;
          const imported =
            specifier.type === 'ImportSpecifier' ? (specifier.imported.name ?? specifier.imported.value) : undefined;
          if (fromHelper && imported === undefined) {
            context.report({ node: specifier, messageId: 'helperImport' });
          } else if (fromHelper && HELPER_EXPORTS.has(imported) && imported !== local) {
            context.report({ node: specifier, messageId: 'helperImport' });
          } else if (!fromHelper && (HELPER_EXPORTS.has(local) || HELPER_EXPORTS.has(imported))) {
            context.report({ node: specifier, messageId: 'helperImport' });
          }
          recordRenamedKind(local, imported);
          if (helperNames.has(local)) {
            helperNames.set(local, fromHelper && imported === local);
          }
          if (isSource && KIND_SCHEMA_NAME.test(local) && imported !== local) {
            reportKindName(specifier, local);
          }
          if (KIND_SCHEMA_NAME.test(local)) {
            kindSchemas.add(local);
          }
        }
      },
      ExportAllDeclaration(/** @type {any} */ node) {
        if (node.source.value === HELPER_MODULE) {
          context.report({ node, messageId: 'helperExport', data: { name: '*' } });
        }
      },
      ExportNamedDeclaration(/** @type {any} */ node) {
        if (node.source?.value === HELPER_MODULE) {
          for (const specifier of node.specifiers) {
            const name = specifier.local.name ?? specifier.local.value;
            if (HELPER_EXPORTS.has(name)) {
              context.report({ node: specifier, messageId: 'helperExport', data: { name } });
            }
          }
        }
        if (node.declaration?.type === 'VariableDeclaration' && node.declaration.declare === true) {
          checkAmbient(node.declaration);
        }
      },
      VariableDeclaration(/** @type {any} */ node) {
        if (node.declare === true && node.parent?.type !== 'ExportNamedDeclaration') {
          checkAmbient(node);
        }
      },
      TSDeclareFunction(/** @type {any} */ node) {
        if (node.declare === true) {
          if (isSource && node.returnType !== undefined) {
            deferred.push(() => {
              if (holdsKind(node.returnType.typeAnnotation)) {
                context.report({
                  node,
                  messageId: 'declaredKind',
                  data: { type: sourceCode.getText(node.returnType.typeAnnotation) },
                });
              }
            });
          }
          return;
        }
        recordSignature(node, node, node.id?.name);
      },
      FunctionDeclaration(/** @type {any} */ node) {
        recordSignature(node, node, node.id?.name);
      },
      MethodDefinition(/** @type {any} */ node) {
        const name = node.computed ? undefined : (node.key.name ?? node.key.value);
        recordSignature(
          node,
          node.value,
          name === undefined ? undefined : `${node.static ? 'static ' : ''}${String(name)}`,
        );
      },
      Identifier(/** @type {any} */ node) {
        if (!isSource || node.name !== 'idSchema' || !isReferenceToHelper(node)) {
          return;
        }
        deferred.push(() => {
          if (isHelper('idSchema')) {
            context.report({ node, messageId: 'helperValue' });
          }
        });
      },
      ExportSpecifier(/** @type {any} */ node) {
        const exported = node.exported.name ?? node.exported.value;
        const local = node.local.name ?? node.local.value;
        if (isSource && KIND_SCHEMA_NAME.test(exported) && exported !== local) {
          reportKindName(node, exported);
        }
      },
      TSTypeAliasDeclaration(/** @type {any} */ node) {
        if (node.id.name === 'Id' || node.id.name === 'IdSchema') {
          helperNames.set(node.id.name, false);
        }
        if (KIND_TYPE_NAME.test(node.id.name)) {
          kindNamedAliases.set(node.id.name, node.typeAnnotation);
        }
        deferred.unshift(() => {
          if (isIdReference(node.typeAnnotation)) {
            declaredKinds.add(node.id.name);
          }
        });
        deferred.push(() => {
          const rhs = node.typeAnnotation;
          if (!isIdReference(rhs) && !canBeString(rhs, declaredTypeParameters(node)) && !holdsKind(rhs)) {
            closedAliases.add(node.id.name);
          }
        });
        if (isSource && KIND_ALIAS_NAME.test(node.id.name)) {
          deferred.push(() => {
            if (!isIdReference(node.typeAnnotation) && canBeString(node.typeAnnotation, declaredTypeParameters(node))) {
              reportKindName(node, node.id.name);
            }
          });
        }
      },
      TSInterfaceDeclaration(/** @type {any} */ node) {
        const isOpen = node.body.body.length === 0 || (node.extends ?? []).length > 0;
        if (isSource && KIND_ALIAS_NAME.test(node.id.name) && isOpen) {
          reportKindName(node, node.id.name);
        }
      },
      TSTypeParameter(/** @type {any} */ node) {
        const name = typeof node.name === 'string' ? node.name : node.name?.name;
        if (name === 'Id' || name === 'IdSchema') {
          helperNames.set(name, false);
        }
      },
      TSAsExpression(node) {
        deferred.push(() => {
          checkCast(node);
        });
      },
      TSTypeAssertion(node) {
        deferred.push(() => {
          checkCast(node);
        });
      },
      TSTypePredicate(/** @type {any} */ node) {
        const type = node.typeAnnotation?.typeAnnotation;
        if (isSource && type !== undefined && type !== null) {
          deferred.push(() => {
            const isLocalClosedSet =
              type.type === 'TSTypeReference' &&
              type.typeName.type === 'Identifier' &&
              closedAliases.has(type.typeName.name);
            if (!isLocalClosedSet && holdsKind(type)) {
              reportUnparsed(node, type, { kind: 'guardToId', set: 'guardToSet' });
            }
          });
        }
      },
      CallExpression(/** @type {any} */ node) {
        // `.brand()` and an unshaped `idSchema(…)` make kinds in a test as surely as in source.
        const { callee } = node;
        const isBrand =
          callee.type === 'MemberExpression' &&
          ((!callee.computed && callee.property.type === 'Identifier' && callee.property.name === 'brand') ||
            (callee.computed && callee.property.type === 'Literal' && callee.property.value === 'brand'));
        if (isBrand) {
          context.report({ node, messageId: 'brandOutsideHelper' });
          return;
        }
        if (callee.type === 'Identifier' && callee.name === 'idSchema') {
          deferred.push(() => {
            if (isHelper('idSchema') && !isShapedSchema(node)) {
              context.report({ node, messageId: 'schemaShape' });
            }
          });
          return;
        }
        if (!isSource) {
          return;
        }
        const typeArguments = node.typeArguments?.params ?? [];
        if (typeArguments.length > 0 && !isStateContainer(callee)) {
          deferred.push(() => {
            const isZod = zodFunctionName(node, zod) !== undefined;
            // `enumParameter<KernelId>(…)` makes no id; a Zod call states what its schema accepts, so it is held to a name.
            const holds = isZod ? holdsKind : (/** @type {any} */ type) => knownKindIn(type) !== undefined;
            if (typeArguments.some((/** @type {any} */ type) => holds(type))) {
              context.report({
                node,
                messageId: isZod ? 'zodKind' : 'typeArgumentToId',
                data: { type: sourceCode.getText(isZod ? node.callee : node.typeArguments) },
              });
            }
          });
        }
      },
      TSTypeReference(/** @type {any} */ node) {
        if (!isSource) {
          return;
        }
        const name = typeReferenceName(node);
        const typeArguments = node.typeArguments?.params ?? [];
        if (name === 'Id' && typeArguments.length > 0) {
          deferred.push(() => {
            const isQualified = node.typeName.type !== 'Identifier';
            if (!isQualified && !isHelper('Id')) {
              return;
            }
            const alias = node.parent;
            const [brand] = typeArguments;
            const isShaped =
              !isQualified &&
              alias?.type === 'TSTypeAliasDeclaration' &&
              alias.typeAnnotation === node &&
              alias.parent?.type === 'ExportNamedDeclaration' &&
              brand?.type === 'TSLiteralType' &&
              brand.literal.type === 'Literal' &&
              brand.literal.value === alias.id.name;
            if (!isShaped) {
              context.report({ node, messageId: 'aliasShape' });
            }
          });
          return;
        }
        const isZodSchemaType =
          name !== undefined &&
          ZOD_SCHEMA_TYPES.has(name) &&
          (node.typeName.type === 'TSQualifiedName'
            ? node.typeName.left.type === 'Identifier' && zod.namespaces.has(node.typeName.left.name)
            : zod.functions.get(node.typeName.name) === name);
        // `const storedRunIdSchema: z.ZodType<StoredRunId, string> = z.union([runIdSchema, legacyRunIdSchema])`: the
        // compiler checks the annotation against the kind schemas it is made of.
        const declarator = node.parent?.parent?.parent;
        const isUnionOfKinds =
          declarator?.type === 'VariableDeclarator' &&
          declarator.id.typeAnnotation === node.parent &&
          declarator.init !== null &&
          declarator.init !== undefined &&
          isKindSchemaReference(declarator.init, zod);
        if (isZodSchemaType && typeArguments.length > 0 && !isUnionOfKinds) {
          deferred.push(() => {
            if (holdsKind(typeArguments[0])) {
              context.report({ node, messageId: 'zodKind', data: { type: sourceCode.getText(node) } });
            }
          });
        }
      },
      VariableDeclarator(/** @type {any} */ node) {
        recordKindSchema(node);
        if (node.id.type === 'Identifier' && node.parent?.kind === 'const' && isFormatArgument(node.init)) {
          formatConsts.add(node.id.name);
        }
        if (!isSource) {
          return;
        }
        if (node.id.type !== 'Identifier') {
          checkPattern(node.id);
        } else if (KIND_SCHEMA_NAME.test(node.id.name) && !isKindInitializer(node.init)) {
          reportKindName(node, node.id.name);
        }
      },
      'Program:exit'() {
        for (const check of deferred) {
          check();
        }
        checkOverloads();
      },
    };
  },
};
