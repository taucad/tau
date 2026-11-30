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

/**
 * Whether a project-relative path is versioned: the policy's answer, except the origin's old staging directory, which
 * the writer table puts outside by path rule.
 *
 * @param policy - The path policy composition passes (`tauPathPolicy`).
 * @param path - A path read as project-relative.
 * @returns Whether a write to it must be scoped.
 * @public
 */
export const isVersionedPath = (policy: PathPolicy, path: string): boolean => {
  const relative = trimmed(path);
  if (relative === '' || relative === '.tau-staging' || relative.startsWith('.tau-staging/')) {
    return false;
  }
  return policy.classify(relative).versioned;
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
