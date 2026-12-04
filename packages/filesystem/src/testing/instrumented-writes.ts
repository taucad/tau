/**
 * Count the writes that reach one provider on a versioned path with no open mark naming them (STO-25 E1a; Tau Brain
 * `research/filesystem-speed-unified-design.md`, the writer table's gate: "an instrumented provider fails any write to
 * a versioned path that no open mark names").
 *
 * Each mutating method on the instance is replaced by a wrapper that, before it delegates, asks the write seam what is
 * open on this provider and records every path the call names that nothing covers. On a provider bound to the trust
 * table a path is covered only by an open scope whose mark the table opened (or whose root has no id, so no row can
 * name it); on a provider not bound, by an open scope. A path a scope the seam opened for an unscoped write covers is
 * recorded apart: correct, and counted. Given a {@link CallNesting}, a call the provider makes on itself while answering
 * a recorded one (a batch's own `writeFile`) is not looked at again; without one (a browser realm has no async context)
 * every call is looked at, so a provider's own calls are counted too. Test-only and free of Node imports, so the
 * browser scenario harness (`apps/ui-e2e/src/filesystem-scenarios`) instruments its OPFS provider with it; reachable
 * through the package's internal `#*` imports and deliberately absent from `exports`. Node tests use
 * `instrumented-provider.ts`, which passes the nesting.
 *
 * Its ceilings:
 * - Coverage is by path, not by caller: a mark open on a path covers every write to it while open, so a raw write
 *   racing a marked one on the same path is not counted. The gate says the same ("no open mark names").
 * - With a nesting, calls chained inside an instrumented call (a batch's own primitives, a move's copy) are not looked
 *   at, so a provider that wrote outside the paths its call named would not be caught.
 * - A `''` prefix covers the whole provider: a scope over the root covers every path on it.
 * - A `mkdir` of a root's own `.tau` directory (a project directory's, a root that is one project's, or a linked
 *   checkout tree's) is not looked at: the trust table makes it before the root's `root-id`. A `.tau` anywhere else is.
 *   Which layout a provider has is not known here, so on a root that is one project a top-level folder's `.tau`
 *   (`src/.tau`) is exempt too.
 * - Recovery's own writes (a replace completed from its staged sibling, an unfinished append cut back) are looked at,
 *   but the recovery an OPFS realm runs at `initialize()` happens before a caller can instrument the provider, so the
 *   harness never sees it. A recovery write later on is counted unmarked: the dead owner's mark names the path, but
 *   no scope of this realm does.
 *
 * @module
 */
import type { BatchEntry } from '#changeset.js';
import type { FileSystemProvider, PathPolicy } from '#types.js';
import { isVersionedRootPath, marksCover, openWriteScopes, scopeCovers } from '#write-seam.js';

/** A root's own `.tau` directory: a root that is one project's, a project directory's, or a linked checkout tree's. */
const rootTau = /^(?:[^/]+\/|\.tau\/checkouts\/[^/]+\/[^/]+\/)?\.tau$/u;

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
  completeReplaceFromSibling: ([replace]) => [String((replace as { path: unknown }).path)],
  truncateUnfinishedAppend: ([append]) => [String((append as { path: unknown }).path)],
  applyBatch: ([entries]) =>
    (entries as readonly BatchEntry[]).flatMap((entry) =>
      entry.op === 'move' ? [entry.from, entry.to] : [entry.path],
    ),
};

const trimmed = (path: string): string => path.replaceAll(/^\/+|\/+$/gu, '');

/** The writes one instrumented provider has seen. @public */
export type InstrumentedWrites = Readonly<{
  /** Versioned paths written with no open mark (or, on a provider not bound to the table, scope) naming them. */
  unmarked: () => readonly string[];
  /** Versioned paths written only under a scope the seam opened for an unscoped write. */
  unscoped: () => readonly string[];
  /** Every versioned path written, covered or not: a gate of zero above is vacuous when this is empty too. */
  observed: () => readonly string[];
  /** Forget what was seen. */
  reset: () => void;
  /** Put the provider's own methods back. */
  restore: () => void;
}>;

/** Tells a provider's own calls, made while it answers a looked-at one, from a caller's: an async context. */
export type CallNesting = Readonly<{
  /** Whether the current call runs inside a looked-at one. */
  inside: () => boolean;
  /** Run a looked-at call so that the calls it makes are inside it. */
  run: <Result>(call: () => Result) => Result;
}>;

/**
 * Instrument every mutating method of `provider` until {@link InstrumentedWrites.restore}.
 *
 * @param provider - The instance the authority writes, or the view its registry hands out.
 * @param versioned - Whether a provider path must be marked; `isVersionedPath` for a root that is one project.
 * @param nesting - How to tell the provider's own calls apart; absent, every call is looked at.
 * @returns What it has seen, and how to reset and restore it.
 * @public
 */
export const instrumentWrites = (
  provider: FileSystemProvider,
  versioned: (path: string) => boolean,
  nesting?: CallNesting,
): InstrumentedWrites => {
  const unmarked: string[] = [];
  const unscoped: string[] = [];
  const observed: string[] = [];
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
        if (nesting?.inside() !== true) {
          const scopes = openWriteScopes(provider);
          for (const path of pathsOf(arguments_).map((path) => trimmed(path))) {
            /* A root's own `.tau` directory is the trust table's `root-id` bookkeeping, made a level at a time: it holds
               no versioned bytes, and every write into it is still looked at. */
            if (!versioned(path) || (name === 'mkdir' && rootTau.test(path))) {
              continue;
            }
            observed.push(path);
            const covering = scopes.filter((scope) => scopeCovers(scope, path));
            if (covering.length === 0 || marksCover(provider, path) === false) {
              unmarked.push(path);
            } else if (covering.every((scope) => scope.unscoped === true)) {
              unscoped.push(path);
            }
          }
        }
        const call = (): unknown => Reflect.apply(original, this, arguments_);
        return nesting === undefined ? call() : nesting.run(call);
      },
    });
  }
  return {
    unmarked: () => [...unmarked],
    unscoped: () => [...unscoped],
    observed: () => [...observed],
    reset: () => {
      unmarked.length = 0;
      unscoped.length = 0;
      observed.length = 0;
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

/**
 * Which paths of a root of project directories (an OPFS provider's, whose paths start at the storage root) must be
 * marked: the write seam's own answer, for a caller outside the package.
 *
 * @param policy - The path policy composition passes (`tauPathPolicy`).
 * @returns The predicate {@link instrumentWrites} takes.
 * @public
 */
export const versionedInRoot =
  (policy: PathPolicy): ((path: string) => boolean) =>
  (path) =>
    isVersionedRootPath(policy, path);
