/**
 * Count the writes that reach one provider on a versioned path with no open write scope naming them (STO-25 E1a; Tau
 * Brain `research/filesystem-speed-unified-design.md`, the writer table's gate: "an instrumented provider fails any
 * write to a versioned path that no open mark names").
 *
 * Each mutating method on the instance is replaced by a wrapper that, before it delegates, asks the write seam which
 * scopes are open on this provider and records every path the call names that none covers. A path a scope the seam
 * opened for an unscoped write covers is recorded apart: correct, and counted. A call the provider makes on itself
 * while answering a recorded one (a batch's own `writeFile`) is not looked at again. Node-only, test-only: reachable
 * through the package's internal `#*` imports and deliberately absent from `exports`.
 *
 * Its ceilings:
 * - Coverage is by path, not by caller: a scope open on a path covers every write to it while open, so a raw write
 *   racing a scoped one on the same path is not counted. The gate says the same ("no open mark names").
 * - Calls chained inside an instrumented call (a batch's own primitives, a move's copy) are not looked at, so a
 *   provider that wrote outside the paths its call named would not be caught.
 * - A `''` prefix covers the whole provider: a scope over the root covers every path on it.
 *
 * @module
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { BatchEntry } from '#changeset.js';
import type { FileSystemProvider, PathPolicy } from '#types.js';
import { openWriteScopes } from '#write-seam.js';
import type { WriteScope } from '#write-seam.js';

/** The paths each mutating provider method names, from its arguments. */
const writtenPaths: Readonly<Record<string, (arguments_: readonly unknown[]) => readonly string[]>> = {
  writeFile: ([path]) => [String(path)],
  appendFile: ([path]) => [String(path)],
  writeFileStream: ([path]) => [String(path)],
  writeFileChecked: ([input]) => [String((input as { path: unknown }).path)],
  deleteFileChecked: ([input]) => [String((input as { path: unknown }).path)],
  mkdir: ([path]) => [String(path)],
  unlink: ([path]) => [String(path)],
  rmdir: ([path]) => [String(path)],
  setFileMode: ([path]) => [String(path)],
  rename: ([from, to]) => [String(from), String(to)],
  applyBatch: ([entries]) =>
    (entries as readonly BatchEntry[]).flatMap((entry) =>
      entry.op === 'move' ? [entry.from, entry.to] : [entry.path],
    ),
};

const trimmed = (path: string): string => path.replaceAll(/^\/+|\/+$/gu, '');

/** A linked checkout's tree, `.tau/checkouts/<projectId>/<id>/<rest>` on its project's storage root. */
const checkoutPath = /^\.tau\/checkouts\/[^/]+\/[^/]+(?:\/(?<rest>.*))?$/u;

/** Whether a path is a root-level staging directory's or the old origin staging's, outside by path rule. */
const isStaging = (relative: string): boolean => relative === '.tau-staging' || relative.startsWith('.tau-staging/');

/**
 * Whether a path of a root that is one project is versioned: the policy's answer for it, or, inside a linked
 * checkout's tree, for the path in that tree; the origin's old staging directory and the project directory itself are
 * outside by path rule.
 *
 * @param policy - The path policy composition passes (`tauPathPolicy`).
 * @param path - A provider path of a root that is one project.
 * @returns Whether a write to it must be scoped.
 * @public
 */
export const isVersionedPath = (policy: PathPolicy, path: string): boolean => {
  const relative = trimmed(path);
  const checkout = checkoutPath.exec(relative);
  if (checkout !== null) {
    const rest = checkout.groups?.['rest'] ?? '';
    return rest !== '' && policy.classify(rest).versioned;
  }
  if (relative === '' || isStaging(relative)) {
    return false;
  }
  return policy.classify(relative).versioned;
};

/**
 * Whether a path of a root of project directories is versioned: a linked checkout's tree as in
 * {@link isVersionedPath}; the root's own `.tau-staging` and `.tau` outside; otherwise the policy's answer for what
 * follows the project directory, the directory itself outside.
 *
 * @param policy - The path policy composition passes (`tauPathPolicy`).
 * @param path - A provider path of a root that holds project directories.
 * @returns Whether a write to it must be scoped.
 * @public
 */
export const isVersionedRootPath = (policy: PathPolicy, path: string): boolean => {
  const relative = trimmed(path);
  if (checkoutPath.test(relative)) {
    return isVersionedPath(policy, relative);
  }
  if (isStaging(relative) || relative === '.tau' || relative.startsWith('.tau/')) {
    return false;
  }
  const slash = relative.indexOf('/');
  return slash !== -1 && isVersionedPath(policy, relative.slice(slash + 1));
};

const covers = (scope: WriteScope, path: string): boolean =>
  scope.paths.some((named) => trimmed(named) === path) ||
  (scope.prefixes ?? []).some((prefix) => {
    const root = trimmed(prefix);
    return root === '' || path === root || path.startsWith(`${root}/`);
  });

/** The writes one instrumented provider has seen. @public */
export type InstrumentedWrites = Readonly<{
  /** Versioned paths written with no open scope naming them, in call order. */
  unmarked: () => readonly string[];
  /** Versioned paths written only under a scope the seam opened for an unscoped write. */
  unscoped: () => readonly string[];
  /** Forget what was seen. */
  reset: () => void;
  /** Put the provider's own methods back. */
  restore: () => void;
}>;

/** Set while a looked-at call runs, so the provider's calls on itself are not looked at again. */
const insideCall = new AsyncLocalStorage<true>();

/**
 * Instrument every mutating method of `provider` until {@link InstrumentedWrites.restore}.
 *
 * @param provider - The instance the authority writes, or the view its registry hands out.
 * @param versioned - Whether a provider path must be scoped; {@link isVersionedPath} for a root that is one project.
 * @returns What it has seen, and how to reset and restore it.
 * @public
 */
export const instrumentWrites = (
  provider: FileSystemProvider,
  versioned: (path: string) => boolean,
): InstrumentedWrites => {
  const unmarked: string[] = [];
  const unscoped: string[] = [];
  const own = new Map<string, PropertyDescriptor | undefined>();
  for (const [name, pathsOf] of Object.entries(writtenPaths)) {
    const method: unknown = Reflect.get(provider, name);
    if (typeof method !== 'function') {
      continue;
    }
    own.set(name, Object.getOwnPropertyDescriptor(provider, name));
    const original = method as (...arguments_: unknown[]) => unknown;
    Object.defineProperty(provider, name, {
      configurable: true,
      writable: true,
      value: function instrumented(this: unknown, ...arguments_: unknown[]): unknown {
        if (insideCall.getStore() !== true) {
          const scopes = openWriteScopes(provider);
          for (const path of pathsOf(arguments_).map((path) => trimmed(path))) {
            if (!versioned(path)) {
              continue;
            }
            const covering = scopes.filter((scope) => covers(scope, path));
            if (covering.length === 0) {
              unmarked.push(path);
            } else if (covering.every((scope) => scope.unscoped === true)) {
              unscoped.push(path);
            }
          }
        }
        return insideCall.run(true, () => Reflect.apply(original, this, arguments_));
      },
    });
  }
  return {
    unmarked: () => [...unmarked],
    unscoped: () => [...unscoped],
    reset: () => {
      unmarked.length = 0;
      unscoped.length = 0;
    },
    restore: () => {
      for (const [name, descriptor] of own) {
        if (descriptor === undefined) {
          Reflect.deleteProperty(provider, name);
        } else {
          Object.defineProperty(provider, name, descriptor);
        }
      }
    },
  };
};
