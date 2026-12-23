/**
 * Which files the branded-id rules hold, and how much. Apart from the rules' other definitions so that
 * `scripts/src/check-id-kinds.ts`, which writes the kind index those read, runs while the index is stale or conflicted.
 */

import { existsSync } from 'node:fs';
import path from 'node:path';

/**
 * Files the rules leave alone except for `id-declaration`'s cast clause: tests, and what only tests load (testing policy
 * holds both to that clause alone).
 */
const NON_SOURCE = [
  // `x.test.ts`, `x.test.fixture.ts`, `x.test.worker.ts`.
  /\.(?:test|spec|test-d|bench|stories)(?:\.[\w-]+)*\.[cm]?[jt]sx?$/u,
  // `x.fixture.ts`, `x.test-harness.tsx`, `x.test-utils.ts`, `section-view-test-bridge-api.ts`.
  /\.(?:fixture|test-(?:fixture|harness|support|utils))\.[cm]?[jt]sx?$|-test-bridge(?:-api)?\.[cm]?[jt]sx?$/u,
  // `vitest.config.ts`, `x.vitest.browser.config.ts`.
  /(?:^|[./])vitest(?:\.[\w-]+)*\.config\.[cm]?[jt]s$/u,
  /(?:^|\/)(?:testing|test|scripts|generated|[^/]+-e2e|\[__e2e\][^/]*)\//u,
  // An example's checks of its own model.
  /^libs\/tau-examples\/.+\/spec\//u,
];

/** Generated code and declaration files are never linted for ids. */
const GENERATED = /(?:^|\/)generated\/|\.gen\.ts$|\.d\.[cm]?ts$/u;

/** Workspace roots found by walking up from a directory to its `nx.json`, cached per directory. */
const rootCache = new Map();

/**
 * The workspace root that holds `directory`: the nearest ancestor with an `nx.json`.
 *
 * @param {string} directory - An absolute directory.
 * @returns {string | undefined}
 */
const workspaceRootOf = (directory) => {
  if (rootCache.has(directory)) {
    return rootCache.get(directory);
  }
  const parent = path.dirname(directory);
  const root = existsSync(path.join(directory, 'nx.json'))
    ? directory
    : parent === directory
      ? undefined
      : workspaceRootOf(parent);
  rootCache.set(directory, root);
  return root;
};

/**
 * The workspace-relative path of a file under `apps/`, `libs/` or `packages/`. An absolute filename is made relative
 * to the workspace root that holds it (its nearest `nx.json`), so a checkout under a directory named `apps` or a lint
 * run from a project directory reads the same path; a relative filename is already workspace-relative.
 *
 * @param {string} filename - `context.filename`, absolute or workspace-relative.
 * @returns {string | undefined} The path from `apps/`, `libs/` or `packages/`, or `undefined` outside them.
 */
export const workspacePath = (filename) => {
  const normalized = filename.replaceAll('\\', '/');
  let relative = normalized;
  if (path.isAbsolute(filename)) {
    const root = workspaceRootOf(path.dirname(filename));
    if (root === undefined) {
      return undefined;
    }
    relative = path.relative(root, filename).replaceAll('\\', '/');
  }
  return /^(?:apps|libs|packages)\//u.test(relative) ? relative : undefined;
};

/**
 * How the branded-id rules treat a file.
 *
 * @param {string} filename - `context.filename`.
 * @returns {'source' | 'test' | 'helper' | 'none'} `source` for a file every clause applies to, `test` for one only
 *   the cast clause applies to, `helper` for `libs/ids/src`, and `none` outside `apps/`, `libs/` and `packages/`.
 */
export const idScope = (filename) => {
  const relative = workspacePath(filename);
  if (relative === undefined || GENERATED.test(relative)) {
    return 'none';
  }
  if (relative.startsWith('libs/ids/src/')) {
    return 'helper';
  }
  return NON_SOURCE.some((pattern) => pattern.test(relative)) ? 'test' : 'source';
};
