/**
 * @typedef {import('eslint').Rule.RuleModule} RuleModule
 */

/**
 * A Tau Cloud project URL is built only by `@taucad/project-core/cloud-path` (route-key cloud identity charter, D1 and
 * D4 (a); TypeScript policy § 14). Its builders take a parsed `ProjectId`, so a working copy's route key (`wc_…`) does
 * not compile there. A hand-built `/v1/projects/…` or `/v1/git/…` string skips that check, so any string or
 * template-literal text that holds either prefix is reported, whatever follows it: an id, a placeholder, a concatenated
 * tail or a `new URL` path.
 */

/** The path prefixes of a cloud project's API and git resources. */
const CLOUD_PREFIXES = ['/v1/projects/', '/v1/git/'];

/**
 * Where the prefixes are legitimately spelled: the builders themselves, the server that serves them, tau-files' own
 * storage layout (`/v1/git/<ownerId>/<projectId>/…`, not the API), and the e2e support that stands in for the API.
 */
const EXEMPT = [
  /(?:^|\/)packages\/core\/project\/src\/cloud-path\.ts$/u,
  /(?:^|\/)apps\/api\//u,
  /(?:^|\/)apps\/libs\/api-[^/]+\//u,
  /(?:^|\/)apps\/files\//u,
  /(?:^|\/)libs\/file-links\/src\/path\.ts$/u,
  /(?:^|\/)apps\/[^/]+-e2e\/src\/support\//u,
  // This rule names the prefixes it looks for.
  /(?:^|\/)libs\/oxlint\/src\/rules\/cloud-url-via-builder\.js$/u,
];

/** Tests, fixtures, stories and test support, which spell the server's answers on purpose. */
const NON_SOURCE =
  /\.(?:test|spec|test-d|bench|stories|fixture)\.[cm]?[jt]sx?$|\.test-(?:harness|utils)\.[cm]?[jt]sx?$|(?:^|\/)(?:test|testing|__tests__|fixtures)\//u;

/**
 * @param {string} filename
 * @returns {string}
 */
const posix = (filename) => filename.replaceAll('\\', '/');

/**
 * The prefix a string holds, if any.
 *
 * @param {unknown} text
 * @returns {string | undefined}
 */
const prefixIn = (text) =>
  typeof text === 'string' ? CLOUD_PREFIXES.find((prefix) => text.includes(prefix)) : undefined;

/** @type {RuleModule} */
export const cloudUrlViaBuilderRule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Build a Tau Cloud project URL only with `@taucad/project-core/cloud-path`, whose builders take a parsed ' +
        '`ProjectId` (route-key cloud identity D4 (a); TypeScript policy § 14).',
    },
    messages: {
      handBuilt:
        'A hand-built `{{prefix}}` URL can carry a route key to Tau Cloud. Build it with `cloudProjectUrl`, ' +
        '`cloudGitUrl` or `cloudGitRemoteUrl` from `@taucad/project-core/cloud-path`, which take a `ProjectId`; a ' +
        'route key reaches one only through `cloudProjectOf`.',
    },
    schema: [],
  },

  create(context) {
    const path = posix(context.filename);
    if (NON_SOURCE.test(path) || EXEMPT.some((pattern) => pattern.test(path))) {
      return {};
    }
    /**
     * @param {any} node
     * @param {unknown} text
     */
    const check = (node, text) => {
      const prefix = prefixIn(text);
      if (prefix !== undefined) {
        context.report({ node, messageId: 'handBuilt', data: { prefix } });
      }
    };
    return {
      Literal(node) {
        check(node, node.value);
      },
      TemplateElement(/** @type {any} */ node) {
        check(node, node.value.cooked ?? node.value.raw);
      },
    };
  },
};
