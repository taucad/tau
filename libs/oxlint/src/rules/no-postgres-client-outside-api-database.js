/**
 * @typedef {import('eslint').Rule.RuleModule} RuleModule
 */

/**
 * Every PostgreSQL client Tau opens goes through `createPostgresClient` in `@taucad/api-database/postgres-client`,
 * which requires verified TLS for any database off the local machine (incident
 * 2026-12-17-database-connections-without-tls). A value import of `postgres` elsewhere could open a plaintext
 * client again, so production source may import the package for its types only. Tests, test harnesses and e2e
 * suites, which talk to a local database, are exempt.
 */
const packageName = 'postgres';
const factoryFile = 'apps/libs/api-database/src/postgres-client.ts';

/**
 * @param {string} filename
 * @returns {boolean}
 */
const isExempt = (filename) => {
  const path = filename.replaceAll('\\', '/');
  return (
    path.endsWith(factoryFile) ||
    /\.(?:test|spec|test-d)\.[cm]?[jt]sx?$/u.test(path) ||
    /(?:^|\/)testing\//u.test(path) ||
    /(?:^|\/)apps\/libs\/api-testing\//u.test(path) ||
    /(?:^|\/)apps\/[^/]+-e2e\//u.test(path)
  );
};

/**
 * Whether an import brings in a runtime value: not `import type`, and at least one specifier that is not
 * `type`-qualified (a side-effect import counts too).
 *
 * @param {import('estree').ImportDeclaration & { importKind?: string }} node
 * @returns {boolean}
 */
const importsValue = (node) =>
  node.importKind !== 'type' &&
  (node.specifiers.length === 0 ||
    node.specifiers.some((specifier) => /** @type {{ importKind?: string }} */ (specifier).importKind !== 'type'));

/** @type {RuleModule} */
export const noPostgresClientOutsideApiDatabaseRule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Open PostgreSQL clients only through createPostgresClient, which enforces verified TLS.',
    },
    messages: {
      valueImport:
        "Do not import 'postgres' as a value outside @taucad/api-database: use createPostgresClient from '@taucad/api-database/postgres-client', which requires verified TLS. Type-only imports are fine.",
    },
    schema: [],
  },
  create(context) {
    if (isExempt(context.filename)) {
      return {};
    }
    return {
      ImportDeclaration(node) {
        if (node.source.value === packageName && importsValue(node)) {
          context.report({ node, messageId: 'valueImport' });
        }
      },
      ImportExpression(node) {
        if (node.source.type === 'Literal' && node.source.value === packageName) {
          context.report({ node, messageId: 'valueImport' });
        }
      },
    };
  },
};
