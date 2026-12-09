/**
 * @typedef {import('eslint').Rule.RuleModule} RuleModule
 */

import path from 'node:path';

/**
 * Callers permitted to write a custom property through `setProperty`. Each writes on the element that reads the
 * property, or on a discrete event rather than at pointer rate. Patterns are posix path suffixes (exact file) or
 * `<dir>/**` globs, so they hold regardless of the lint cwd.
 */
const DEFAULT_ALLOWLIST = [
  // The drawer's own element, whose descendants read its float and clip; written once per changed frame value.
  'packages/ui/src/components/drawer.tsx',
  // The collapsible content node, the Radix variable's only reader.
  'packages/ui/src/components/collapsible.tsx',
  // The document root on a visual-viewport change (the on-screen keyboard), not a pointer gesture.
  'packages/ui/src/hooks/use-visual-viewport.ts',
  // The document root on a hue preference change.
  'apps/ui/app/hooks/use-color.tsx',
  // The document root when the MCP host sends a new theme context.
  'packages/agent-plugin/app/host-bridge.ts',
  // A reference capture script copies every computed property onto a detached image, once per capture.
  'scripts/src/reference-html.ts',
];

/** Test files set fixture state, which no gesture repeats. */
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;

/**
 * @param {string} pathPosix
 * @param {string} pattern
 * @returns {boolean}
 */
function matchesAllowlistPattern(pathPosix, pattern) {
  if (pattern.endsWith('/**')) {
    return pathPosix.includes(`${pattern.slice(0, -3)}/`);
  }
  return pathPosix.endsWith(pattern);
}

/**
 * The definition an identifier resolves to in this file, or undefined for an unbound or imported name.
 *
 * @param {any} context - The rule context.
 * @param {any} identifier - The identifier to resolve.
 * @returns {any} The variable declarator, or undefined.
 */
function resolveConstDeclarator(context, identifier) {
  for (let scope = context.sourceCode.getScope(identifier); scope; scope = scope.upper) {
    const variable = scope.variables.find((/** @type {any} */ candidate) => candidate.name === identifier.name);
    if (variable) {
      const definition = variable.defs[0];
      return definition?.type === 'Variable' && definition.parent?.kind === 'const' ? definition.node : undefined;
    }
  }
  return undefined;
}

/**
 * The property name a `setProperty` argument writes: a string, a template's leading text followed by `…`, or
 * undefined when it cannot be read statically.
 *
 * @param {any} context - The rule context.
 * @param {any} node - The first argument.
 * @param {Set<any>} seen - Declarators already followed.
 * @returns {string | undefined} The name, or undefined.
 */
function staticName(context, node, seen = new Set()) {
  if (node.type === 'Literal' && typeof node.value === 'string') {
    return node.value;
  }
  if (node.type === 'TemplateLiteral') {
    const head = node.quasis[0]?.value.cooked ?? '';
    return node.expressions.length === 0 ? head : `${head}…`;
  }
  if (node.type === 'Identifier') {
    const declarator = resolveConstDeclarator(context, node);
    if (declarator?.init && !seen.has(declarator)) {
      seen.add(declarator);
      return staticName(context, declarator.init, seen);
    }
  }
  return undefined;
}

/**
 * Whether a member expression names `setProperty`, directly or as a computed string.
 *
 * @param {any} callee - The call's callee.
 * @returns {boolean} True for `x.setProperty` and `x['setProperty']`.
 */
function isSetPropertyCallee(callee) {
  if (callee.type !== 'MemberExpression') {
    return false;
  }
  return callee.computed
    ? callee.property.type === 'Literal' && callee.property.value === 'setProperty'
    : callee.property.type === 'Identifier' && callee.property.name === 'setProperty';
}

/**
 * Whether the receiver is visibly a style declaration (`x.style` or a binding named `style`).
 *
 * @param {any} receiver - The callee's object.
 * @returns {boolean} True for a style declaration.
 */
function isStyleReceiver(receiver) {
  if (receiver.type === 'Identifier') {
    return receiver.name === 'style';
  }
  return (
    receiver.type === 'MemberExpression' &&
    !receiver.computed &&
    receiver.property.type === 'Identifier' &&
    receiver.property.name === 'style'
  );
}

/** @type {RuleModule} */
export const noStyleCustomPropertyWriteRule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        "Disallow style.setProperty('--…') outside an allowlist: an inherited custom property written on an ancestor restyles its whole subtree.",
    },
    messages: {
      customProperty:
        'Writing `{{name}}` through `setProperty` restyles every descendant of the element, which on an ancestor at pointer rate costs a document-wide recalculation (editor layout performance, R3). Size the consumer directly (`width`, `translate`), publish a data attribute when a threshold is crossed, or write once at the gesture end with a justified disable comment.',
      unresolvedName:
        'This `style.setProperty` name cannot be read statically, so it may be an inherited custom property (editor layout performance, R3). Use a literal ordinary property, or add the caller to the allowlist with the reason it is not on a gesture path.',
    },
    schema: [
      {
        type: 'object',
        properties: {
          allowlist: {
            type: 'array',
            items: { type: 'string' },
            description: 'Additional posix path suffixes (exact file) or `<dir>/**` globs permitted to write.',
          },
        },
        additionalProperties: false,
      },
    ],
  },

  create(context) {
    const [options = {}] = context.options;
    const extra = Array.isArray(options.allowlist) ? options.allowlist : [];
    const pathPosix = context.filename.split(path.sep).join('/');
    if (
      TEST_FILE.test(pathPosix) ||
      [...DEFAULT_ALLOWLIST, ...extra].some((pattern) => matchesAllowlistPattern(pathPosix, pattern))
    ) {
      return {};
    }

    return {
      CallExpression(node) {
        const [nameArgument] = node.arguments;
        if (!nameArgument || !isSetPropertyCallee(node.callee)) {
          return;
        }
        const name = staticName(context, nameArgument);
        if (name === undefined) {
          if (isStyleReceiver(node.callee.object)) {
            context.report({ node, messageId: 'unresolvedName' });
          }
          return;
        }
        if (name.startsWith('--')) {
          context.report({ node, messageId: 'customProperty', data: { name } });
        }
      },
    };
  },
};
