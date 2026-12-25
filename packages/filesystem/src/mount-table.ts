/**
 * Virtual mount-point table that routes absolute filesystem paths to their
 * backing {@link FileSystemProvider} based on longest-prefix matching.
 *
 * Enables transparent multi-backend composition: e.g. project files on IDB
 * at `/`, CDN modules on OPFS at `/node_modules/`.
 *
 * @public
 */

import type { FileSystemBackend, ProjectId, WorkingCopyId } from '@taucad/types';
import type { CheckoutId } from '@taucad/project-core/checkout-id';
import type { StoredOperationId } from '@taucad/project-core/operation-id';
import type { WorkspaceId } from '@taucad/project-core/workspace-id';
import type { FileSystemProvider } from '#types.js';
import { assertRootedPath, joinRelativePath, resolveAuthorityPath } from '@taucad/utils/path';
import type { RouteKind } from '#project-routes.js';
import { parseRoute } from '#project-routes.js';

/**
 * What the bytes behind one mount are to a revision: `authored` content a
 * revision carries, `derived` content a producer regenerates, or
 * `authority-metadata` an authority owns.
 *
 * @public
 */
export type MountPathClass = 'authored' | 'derived' | 'authority-metadata';

/** Every admitted mount class, for the fail-closed registration check. @public */
export const mountPathClasses: readonly MountPathClass[] = Object.freeze(['authored', 'derived', 'authority-metadata']);

/**
 * Common option fields shared by every {@link MountConfig} variant.
 * @public
 */
export type MountConfigCommon = {
  /**
   * Root-relative provider directory represented by the mount prefix.
   * Defaults to `''` for a provider rooted at the mount itself.
   */
  readonly providerBasePath?: string;
  /**
   * Required, with no default: an unclassified mount is a compile error, and
   * {@link MountTable.mount} refuses one at runtime. A mount whose class is a
   * guess is how derived bytes reach a revision (RC6 / S5 work 2).
   */
  readonly class: MountPathClass;
};

/**
 * Discriminated mount configuration. The compiler enforces that
 * `webaccess` mounts carry an explicit `directoryHandle` and stable
 * `workspaceId`, eliminating ambient handle state from the mount API.
 *
 * Non-webaccess mounts carry no workspace identity because their
 * persistence is bound to the origin (IndexedDB / OPFS) or to the
 * process lifetime (memory).
 *
 * @public
 */
export type MountConfig =
  | (MountConfigCommon & {
      readonly backend: 'webaccess';
      readonly directoryHandle: FileSystemDirectoryHandle;
      /** The connected folder's id, or `''` for a picked folder no workspace names: its creates are staged, no records kept. */
      readonly workspaceId: WorkspaceId | '';
    })
  | (MountConfigCommon & {
      readonly backend: 'indexeddb' | 'opfs';
    })
  | (MountConfigCommon & {
      readonly backend: 'memory';
      readonly storageRootKey: string;
    })
  | (MountConfigCommon & {
      readonly backend: 'node';
      /** Absolute host directory; the physical identity of a node root. */
      readonly path: string;
    });

/**
 * The two keys of one project route (project identity blueprint, Data model and Route resolution): the route is
 * addressed by its own key and its directory is verified against the project id it holds. Every route id is the
 * migrated key of its project id (`migratedWorkingCopyId`) until the working-copies store mints its own (W7), so no
 * route, lock or stored entry moves; no code may branch on which shape a route id has.
 * @public
 */
export type ProjectRouteKeys = {
  /** The working copy this route serves: it mounts at `/projects/<routeId>` and its writes lock `project:<routeId>`. */
  readonly routeId: WorkingCopyId;
  /** The project the route's directory must hold: what its `.tau/project.json` names. */
  readonly projectId: ProjectId;
};

/**
 * Cloneable persisted route from a virtual project route to a physical root directory.
 * WebAccess handles live once in {@link ProjectRootConfiguration.roots}; project
 * routes reference that root by `workspaceId` instead of cloning the same native
 * handle once per project.
 * @public
 */
export type ProjectRootConfig = ProjectRouteKeys &
  (
    | {
        readonly backend: 'webaccess';
        readonly workspaceId: WorkspaceId;
        /** Physical project directory: an immediate, non-dot-prefixed child of the workspace root (`<slug>`). */
        readonly providerBasePath: string;
      }
    | {
        readonly backend: 'indexeddb' | 'opfs';
        readonly providerBasePath: string;
      }
    | {
        readonly backend: 'memory';
        readonly storageRootKey: string;
        readonly providerBasePath: string;
      }
    | {
        readonly backend: 'node';
        /** Absolute host directory of the node root this project lives in. */
        readonly path: string;
        readonly providerBasePath: string;
      }
  );

/**
 * Physical root scanned for project manifests, independent of existing project routes.
 * @public
 */
export type StorageRootConfig =
  | {
      readonly backend: 'webaccess';
      readonly directoryHandle: FileSystemDirectoryHandle;
      readonly workspaceId: WorkspaceId;
    }
  | {
      readonly backend: 'indexeddb' | 'opfs';
    }
  | {
      readonly backend: 'node';
      /** Absolute host directory scanned for project manifests. */
      readonly path: string;
    };

/**
 * Persisted route for one linked checkout: git's worktree made addressable
 * (charter D4, blueprint S4).
 *
 * It rides the *project's* storage root under `.tau/checkouts/<projectId>/`, at
 * the place its working copy's registry records for it (project identity OQ6),
 * so `createRootedFileSystem('/checkouts/<routeId>/<id>')` needs no new
 * capability and Rule 15's boundary is untouched. It mounts under its working
 * copy's key (`routeId`), so two copies of one project never share a checkout
 * route. It is installed explicitly and is never a discovery candidate: `.tau`
 * is dot-prefixed, so a scan skips it by the same rule that keeps app state out
 * of project discovery.
 *
 * @public
 */
export type CheckoutRootConfig = ProjectRootConfig & {
  readonly checkoutId: CheckoutId;
};

/** Complete persisted project-route, checkout-route and discovery-root configuration. @public */
export type ProjectRootConfiguration = {
  readonly projects: readonly ProjectRootConfig[];
  /** Linked checkouts of those projects. Absent means none; the call replaces the whole set. */
  readonly checkouts?: readonly CheckoutRootConfig[];
  readonly roots: readonly StorageRootConfig[];
};

/**
 * Where one configured root stands (blueprint D1). `available` is the only
 * state whose routes mount; every other state is a status, never a rejection.
 * @public
 */
export type RootState = 'available' | 'notFound' | 'permission' | 'unreachable' | 'conflict' | 'error';

/**
 * One configured root's published status. It carries a code and never a path
 * or a message, so it can be reported as it is.
 * @public
 */
export type RootStatus = {
  /** `resolveStorageRootKey()`: `node:<path>`, `webaccess:<workspaceId>`, … */
  readonly storageRootKey: string;
  readonly backend: StorageRootConfig['backend'];
  readonly state: RootState;
  /** An errno or Tau code (`ENOENT`, `EACCES`, `AUTHORITY_ROOT_OVERLAP`, `ROOT_DEADLINE`); absent when available. */
  readonly code?: string;
};

/**
 * One configuration entry the authority skipped instead of rejecting the call.
 * @public
 */
export type SkippedConfigurationEntry = {
  readonly kind: 'root' | 'project' | 'checkout';
  readonly reason:
    | 'duplicate-root'
    | 'invalid-project-id'
    | 'invalid-workspace-id'
    | 'duplicate-route'
    | 'non-canonical-path'
    | 'checkout-rule'
    | 'duplicate-physical-route'
    | 'root-unavailable'
    | 'provider-unavailable';
  /* The keys as the entry sent them, which an `invalid-project-id` entry's are not: a report, not a parsed route. */
  // oxlint-disable-next-line tau-lint/branded-id-signature -- the id the entry sent, which may not be a project id.
  readonly projectId?: string;
  /** The route the entry asked for (project identity W2). */
  // oxlint-disable-next-line tau-lint/branded-id-signature -- the route id the entry sent, which may not be one.
  readonly routeId?: string;
  readonly storageRootKey?: string;
};

/**
 * What `configureProjectRoots` resolves with: one status per configured root,
 * in configuration order, and every entry it skipped.
 * @public
 */
export type ProjectRootConfigurationResult = {
  readonly roots: readonly RootStatus[];
  readonly skipped: readonly SkippedConfigurationEntry[];
};

/** The code a configuration rejects with when Home itself cannot be staged or admitted. @public */
export const homeRootUnavailableCode = 'HOME_ROOT_UNAVAILABLE';

/** The code of a root that missed its admission deadline. @public */
export const rootDeadlineCode = 'ROOT_DEADLINE';

/** The code of a root whose host went away after it was admitted: a re-check admits it from the next host. @public */
export const rootHostGoneCode = 'ROOT_HOST_GONE';

const rootStateByCode: ReadonlyMap<string, RootState> = new Map<string, RootState>([
  ['ENOENT', 'notFound'],
  ['ENOTDIR', 'notFound'],
  ['EACCES', 'permission'],
  ['EPERM', 'permission'],
  [rootDeadlineCode, 'unreachable'],
  ['ETIMEDOUT', 'unreachable'],
  ['EIO', 'unreachable'],
  ['ESTALE', 'unreachable'],
  ['EHOSTDOWN', 'unreachable'],
  ['AUTHORITY_ROOT_OVERLAP', 'conflict'],
]);

/**
 * The state and code one admission failure maps to (blueprint D1's error
 * mapping). The code is the error's own `code`, or its `name` when it has none.
 *
 * @param error - What the root's provider or admission threw.
 * @returns The state and the code to publish; never the message.
 * @public
 */
export function rootStateForError(error: unknown): { readonly state: RootState; readonly code: string } {
  const { code, name } = (error ?? {}) as { code?: unknown; name?: unknown };
  const resolved = typeof code === 'string' && code !== '' ? code : typeof name === 'string' ? name : 'Error';
  return { state: rootStateByCode.get(resolved) ?? 'error', code: resolved };
}

/**
 * Stable locator for a discovered project directory. `relativeDirectory` is the
 * physical directory relative to the workspace root (`<slug>`), never the
 * logical `/projects/<projectId>` route.
 * @public
 */
export type ProjectLocator =
  | {
      readonly backend: 'indexeddb' | 'opfs';
      readonly storageRootKey: string;
      readonly relativeDirectory: string;
    }
  | {
      readonly backend: 'webaccess';
      readonly storageRootKey: string;
      readonly relativeDirectory: string;
      readonly workspaceId: WorkspaceId;
    }
  | {
      readonly backend: 'node';
      readonly storageRootKey: string;
      readonly relativeDirectory: string;
      readonly path: string;
    };

/**
 * Exact scoped request for permanently removing one project directory. The directory's identity is verified against
 * `projectId`; the route revoked, while it is mounted on this directory, is `routeId`'s, so deleting one copy never
 * revokes another's.
 * @public
 */
export type PermanentDeleteProjectDirectoryInput = ProjectRouteKeys & {
  readonly providerBasePath: string;
  readonly scope: StorageRootConfig;
  /**
   * The journal waived the Trash because another copy was proven (fast-path FW3). The authority re-proves a surviving
   * copy from storage under `project:<id>` before it removes anything, and refuses (`copy-unproven`) when none holds the
   * id, so no other tab's delete can leave the id with no copy between the proof and the removal.
   */
  readonly copy?: boolean;
  /** Other known locations of the id the caller nominates (its route's directory); the authority adds its index's. */
  readonly locations?: readonly ProjectLocator[];
  /**
   * Locations under a pending delete of their own (FW3 review M2): a directory whose removal may be under way proves no
   * copy, so the authority leaves these out of its probes and its sweep.
   */
  readonly exclude?: ReadonlyArray<Readonly<{ storageRootKey: string; relativeDirectory: string }>>;
};

/**
 * What the authority read about the id's other directories under the same hold of `project:<id>` as the removal
 * (fast-path FW3). An authority older than FW3 omits both fields; a caller reads their absence as no proof.
 *
 * @public
 */
export type PermanentDeleteRemaining = {
  /** The other directories read holding the id: by a probe of a known location, or by the identity sweep. */
  readonly remaining?: readonly ProjectLocator[];
  /** Set only when `remaining` is empty: `absent` from the sweep, `unknown` when a root or a read could not answer. */
  readonly absence?: 'absent' | 'unknown';
};

/** Identity-safe outcome of permanent project-directory deletion. @public */
export type PermanentDeleteProjectDirectoryResult =
  | ({ readonly status: 'deleted' | 'absent' } & PermanentDeleteRemaining)
  | { readonly status: 'identity-mismatch'; readonly actualProjectId: ProjectId }
  | { readonly status: 'unidentifiable' }
  /** `copy` was set and no other directory holds the id now (`absent`), or one could not be read (`unknown`). */
  | {
      readonly status: 'copy-unproven';
      readonly reason: 'absent' | 'unknown';
      /** The locations that could not be read, when one could not (an unavailable folder). */
      readonly unavailable?: readonly ProjectLocator[];
    };

/** Exact scoped request for committing one journal-backed project directory. @public */
export type CommitPendingProjectDirectoryInput = {
  readonly projectId: ProjectId;
  readonly providerBasePath: string;
  readonly scope: StorageRootConfig;
  readonly files: Readonly<
    Record<string, { readonly content: Uint8Array<ArrayBuffer>; readonly mode?: '100644' | '100755' }>
  >;
  readonly manifest: Uint8Array<ArrayBuffer>;
  /**
   * The route the committed directory mounts at: its working-copy row's key (W7), parsed with `projectId` as a pair.
   * Absent, the project id's migrated key, as a journal written before W7 committed.
   */
  readonly routeId?: WorkingCopyId;
  /**
   * An import staged on the same storage root (charter D12): its staged files
   * move into the project before `files` and the manifest are written, so the
   * journal carries this locator instead of the bytes. `files` then holds only
   * what the create adds beside the import.
   */
  readonly staging?: { readonly operationId: StoredOperationId };
};

/** Identity-safe outcome of committing one journal-backed project directory. @public */
export type CommitPendingProjectDirectoryResult =
  | { readonly status: 'committed' | 'already-committed' }
  | { readonly status: 'identity-mismatch'; readonly actualProjectId: ProjectId }
  | { readonly status: 'unidentifiable-manifest' };

/**
 * Workspace scope passed to standalone-provider read operations via the
 * `{ scope }` options bag on `readFile`, `getZippedDirectory`, and
 * `readShallowDirectory`. Mirrors
 * {@link MountConfig} but without mount-only options.
 *
 * @public
 */
export type WorkspaceScope =
  | {
      readonly backend: 'webaccess';
      readonly directoryHandle: FileSystemDirectoryHandle;
      /** The connected folder's id, or `''` for a picked folder no workspace names: its creates are staged, no records kept. */
      readonly workspaceId: WorkspaceId | '';
    }
  | {
      readonly backend: 'indexeddb' | 'opfs';
    }
  | {
      readonly backend: 'memory';
      readonly storageRootKey: string;
    }
  | {
      readonly backend: 'node';
      readonly path: string;
    };

/** Authority-resolved metadata installed in the low-level mount table. @public */
export type MountMetadata = {
  readonly backend: FileSystemBackend;
  readonly storageRootKey?: string;
  readonly providerBasePath?: string;
  /** Required; {@link MountTable.mount} refuses an unclassified mount. */
  readonly class: MountPathClass;
  /**
   * What this mount is to the product. Defaults to the route its prefix
   * spells; declare it to install a mount the route grammar would otherwise
   * claim (charter D10).
   */
  readonly kind?: RouteKind;
  /** A project route's project id, whose `project:<id>` lock a write through the route also holds (W7). */
  readonly projectId?: ProjectId;
};

/**
 * A single mount entry mapping a path prefix to a provider.
 * @public
 */
export type MountEntry = {
  readonly prefix: string;
  readonly provider: FileSystemProvider;
  readonly backend: FileSystemBackend;
  readonly storageRootKey?: string;
  readonly providerBasePath: string;
  readonly class: MountPathClass;
  /**
   * What this mount is to the product, so a classifier reads the kind instead
   * of re-parsing the prefix (charter D10).
   */
  readonly kind: RouteKind;
  /**
   * Route identity carried by the prefix: a project route's id, a checkout id or a preview instance. A project route's
   * id is a working-copy key that only its pair with the route's project id parses (`workingCopyKeysSchema`), and
   * checkout and preview ids have no kind yet, so the prefix's segment is kept as it reads.
   */
  // oxlint-disable-next-line tau-lint/branded-id-signature -- one of three route kinds, read from the prefix.
  readonly routeId?: string;
  /** A project route's project id, which a minted route id does not spell (W7). */
  readonly projectId?: ProjectId;
};

/**
 * Result of resolving an absolute path against the mount table.
 * @public
 */
export type MountResolution = {
  readonly provider: FileSystemProvider;
  /** Root-relative path inside the selected provider. */
  readonly path: string;
  /** Backend type of the matching mount. */
  readonly backend: FileSystemBackend;
  /** Exact mount entry that admitted the operation. Undefined only for named physical operations. */
  readonly entry?: MountEntry;
};

/**
 * Mount table for routing filesystem paths to providers via longest-prefix matching.
 *
 * @public
 * @example <caption>Multi-backend routing</caption>
 * ```typescript
 * // Internal to the bundled runtime; not part of its published surface.
 * import { MountTable } from '@taucad/filesystem';
 * import type { FileSystemProvider } from '@taucad/filesystem';
 *
 * declare const projectProvider: FileSystemProvider;
 * declare const opfsProvider: FileSystemProvider;
 *
 * const table = new MountTable();
 * table.mount('/', projectProvider, { backend: 'indexeddb', class: 'authored' });
 * table.mount('/node_modules', opfsProvider, { backend: 'opfs', class: 'derived' });
 *
 * const { provider, path } = table.resolve('/node_modules/lodash/index.js');
 * // provider === opfsProvider, path === 'lodash/index.js'
 * ```
 */
export class MountTable {
  private _mounts: MountEntry[] = [];
  /** Derived view of {@link _mounts}, rebuilt on the next read after a change. */
  private _prefixes: readonly string[] | undefined;

  /**
   * Add a mount point. Re-sorts the table by prefix length (longest first).
   * If a mount already exists at the same prefix, it is replaced. Providers
   * are registry-owned and mounts never dispose them.
   *
   * @param prefix - Absolute path prefix (e.g. `/`, `/node_modules`).
   * @param provider - Provider to handle paths under this prefix.
   * @param config - Backend identifier and additional mount options.
   */
  public mount(prefix: string, provider: FileSystemProvider, config: MountMetadata): void {
    if (!mountPathClasses.includes(config.class)) {
      throw new TypeError(`Mount ${prefix} must declare authored | derived | authority-metadata.`);
    }
    const normalized = this._normalizePrefix(prefix);

    const existingIndex = this._mounts.findIndex((m) => m.prefix === normalized);
    if (existingIndex !== -1) {
      this._mounts.splice(existingIndex, 1);
    }

    const providerBasePath = assertRootedPath(config.providerBasePath ?? '');
    const route = parseRoute(normalized);
    this._mounts.push({
      prefix: normalized,
      provider,
      backend: config.backend,
      storageRootKey: config.storageRootKey,
      providerBasePath,
      class: config.class,
      kind: config.kind ?? route.kind,
      routeId: route.id,
      ...(config.projectId === undefined ? {} : { projectId: config.projectId }),
    });
    this._mounts.sort((a, b) => b.prefix.length - a.prefix.length);
    this._prefixes = undefined;
  }

  /**
   * Remove a mount point. Does not dispose the provider —
   * `ProviderRegistry` is its sole owner. Subsequent reads under
   * the prefix fall through to whichever broader mount covers the path
   * (typically the root mount), matching POSIX-like `umount` semantics.
   *
   * @param prefix - Mount prefix to remove.
   */
  public unmount(prefix: string): void {
    const normalized = this._normalizePrefix(prefix);
    this._mounts = this._mounts.filter((m) => m.prefix !== normalized);
    this._prefixes = undefined;
  }

  /**
   * Every live mount prefix, longest first.
   *
   * Cached because the index's boundary check reads it once per open root per
   * mutation fact, and this table is the only thing that can know when it
   * changed.
   *
   * @returns The live prefixes; the same array until the next mount change.
   */
  public get prefixes(): readonly string[] {
    this._prefixes ??= this._mounts.map((mount) => mount.prefix);
    return this._prefixes;
  }

  /**
   * Resolve an absolute path to the appropriate provider and provider-relative path.
   *
   * @param absolutePath - Absolute virtual path (e.g. `/node_modules/lodash/index.js`).
   * @returns Provider and provider-relative path.
   * @throws When no mount matches the path.
   */
  public resolve(absolutePath: string): MountResolution {
    const normalized = resolveAuthorityPath(absolutePath);

    for (const entry of this._mounts) {
      if (entry.prefix === '/') {
        const suffix = normalized === '/' ? '' : normalized.slice(1);
        return {
          provider: entry.provider,
          path: this._resolveProviderPath(entry.providerBasePath, suffix),
          backend: entry.backend,
          entry,
        };
      }

      if (normalized === entry.prefix) {
        return {
          provider: entry.provider,
          path: entry.providerBasePath,
          backend: entry.backend,
          entry,
        };
      }

      if (normalized.startsWith(entry.prefix + '/')) {
        const suffix = normalized.slice(entry.prefix.length + 1);
        const resolvedPath = this._resolveProviderPath(entry.providerBasePath, suffix);
        return { provider: entry.provider, path: resolvedPath, backend: entry.backend, entry };
      }
    }

    throw new Error(`[MountTable] No mount matches path: ${absolutePath}`);
  }

  /**
   * All mount entries, longest-prefix-first (same order as internal resolution).
   *
   * @returns Mount table entries sorted longest-prefix-first.
   * @public
   */
  public listMounts(): readonly MountEntry[] {
    return this._mounts;
  }

  /**
   * Return the exact installed mount entry at `prefix`, if present.
   *
   * @param prefix - Absolute virtual mount prefix.
   * @returns The exact entry or `undefined` when no exact mount exists.
   */
  public getExactMount(prefix: string): MountEntry | undefined {
    const normalized = this._normalizePrefix(prefix);
    return this._mounts.find((mount) => mount.prefix === normalized);
  }

  /**
   * Get child mounts under a given path (for readdir merge).
   *
   * @param path - Parent path to check for child mounts.
   * @returns Mount entries whose prefix is a direct child of the given path.
   */
  public getMountsUnder(path: string): MountEntry[] {
    const normalized = this._normalizePrefix(path);
    const parentPrefix = normalized === '/' ? '/' : normalized + '/';

    return this._mounts.filter((m) => {
      if (m.prefix === normalized) {
        return false;
      }
      if (normalized === '/') {
        const rest = m.prefix.slice(1);
        return !rest.includes('/');
      }
      if (!m.prefix.startsWith(parentPrefix)) {
        return false;
      }
      const rest = m.prefix.slice(parentPrefix.length);
      return !rest.includes('/');
    });
  }

  /**
   * The names a directory listing shows for the mounts below a path: the first segment of every mount prefix strictly
   * under it, once each. A mount two levels down (`/checkouts/<routeId>/<id>`, project identity OQ6) names its
   * intermediate directory, which no provider holds.
   *
   * @param path - Absolute directory path.
   * @returns The child names, in mount order.
   */
  public getChildNamesUnder(path: string): string[] {
    const normalized = this._normalizePrefix(path);
    const parentPrefix = normalized === '/' ? '/' : `${normalized}/`;
    const names = new Set<string>();
    for (const { prefix } of this._mounts) {
      const [name] = prefix.startsWith(parentPrefix) ? prefix.slice(parentPrefix.length).split('/') : [];
      if (prefix !== normalized && name) {
        names.add(name);
      }
    }
    return [...names];
  }

  /** Clear all mount points. */
  public dispose(): void {
    this._mounts = [];
    this._prefixes = undefined;
  }

  private _resolveProviderPath(basePath: string, suffix: string): string {
    return assertRootedPath(joinRelativePath(basePath, suffix));
  }

  private _normalizePrefix(prefix: string): string {
    return resolveAuthorityPath(prefix);
  }
}
