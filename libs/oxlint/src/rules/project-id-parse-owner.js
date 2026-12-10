/**
 * @typedef {import('eslint').Rule.RuleModule} RuleModule
 */

/**
 * A route key becomes a `ProjectId` only through `cloudProjectOf` (route-key cloud identity charter, D4 (c); TypeScript
 * policy § 14). `projectIdSchema.safeParse(routeKey)` reads a migrated key as its project and silently names none for a
 * minted `wc_` key, so in the web app and its libraries a direct `projectIdSchema.parse` or `.safeParse` is reported.
 * The modules that read a project id from where it is stored or sent (row readers, `cloudProjectOf`, `routeKeysOf`,
 * wire parsers) are allowed by path in `.oxlintrc.json`, which turns this rule off for them.
 */

/** The web app and its browser libraries; the API server's libraries (`api-*`) parse what clients send. */
const IN_SCOPE = /(?:^|\/)apps\/(?:ui|libs\/(?!api-)[^/]+)\//u;

/** Tests, fixtures, stories and test support mint project ids on purpose. */
const NON_SOURCE =
  /\.(?:test|spec|test-d|bench|stories|fixture)\.[cm]?[jt]sx?$|\.test-(?:harness|utils)\.[cm]?[jt]sx?$|(?:^|\/)(?:test|testing|__tests__|fixtures)\//u;

/** The schema's parsing methods. */
const PARSE_METHODS = new Set(['parse', 'safeParse', 'parseAsync', 'safeParseAsync']);

/**
 * @param {string} filename
 * @returns {string}
 */
const posix = (filename) => filename.replaceAll('\\', '/');

/** @type {RuleModule} */
export const projectIdParseOwnerRule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Allow `projectIdSchema.parse` and `.safeParse` in the web app only where a project id is read from a row or ' +
        'the wire; a route key becomes a `ProjectId` only through `cloudProjectOf` (route-key cloud identity D4 (c)).',
    },
    messages: {
      parse:
        '`projectIdSchema.{{method}}` here can turn a route key into a `ProjectId`. Resolve a route key with ' +
        '`cloudProjectOf` (`@taucad/files-ui/filesystem/working-copy-row`); a module that reads a project id from a ' +
        'row or the wire is allowed by path in `.oxlintrc.json`.',
    },
    schema: [],
  },

  create(context) {
    const path = posix(context.filename);
    if (!IN_SCOPE.test(path) || NON_SOURCE.test(path)) {
      return {};
    }
    /** The names the schema is bound to here: its own, and any it is imported as (`projectIdSchema as projectKey`). */
    const schemaNames = new Set(['projectIdSchema']);
    return {
      ImportSpecifier(/** @type {any} */ node) {
        const imported = node.imported.type === 'Identifier' ? node.imported.name : node.imported.value;
        if (imported === 'projectIdSchema') {
          schemaNames.add(node.local.name);
        }
      },
      MemberExpression(/** @type {any} */ node) {
        const { object, property } = node;
        if (
          object.type === 'Identifier' &&
          schemaNames.has(object.name) &&
          !node.computed &&
          property.type === 'Identifier' &&
          PARSE_METHODS.has(property.name)
        ) {
          context.report({ node, messageId: 'parse', data: { method: property.name } });
        }
      },
    };
  },
};
