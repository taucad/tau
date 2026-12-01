/**
 * Test support for the trust rule (E1b-2): providers bound to a trust table that the rule can find, rows that carry
 * ids, and an engine the switch allows.
 *
 * Rows carry ids only once E1b-1's record writes them, and the seam exports a provider's binding only once E1b-1 adds
 * `trustBindingOf`; until then these stand in for both, so the rule is tested against seeded rows (the lane's brief).
 * Test-only: reachable through the package's internal `#*` imports and absent from `exports`.
 *
 * @module
 */
import { sha256Bytes } from '@taucad/utils/hash';
import { bindTrust } from '#write-seam.js';
import type { TrustBinding } from '#write-seam.js';
import { gitBlobOid, overrideTrustReader, ruleFiles, trustAnswer, trustContextOf } from '#backend/trust-rule.js';
import type { SeamBinding, TrustAnswer, TrustContext, TrustEnvironment, TrustStore } from '#backend/trust-rule.js';
import { exactPathKey, openTrustTable } from '#backend/trust-table.js';
import type { PathKey, RowIds, TrustRow, TrustTable } from '#backend/trust-table.js';
import { MemoryProvider } from '#backend/memory-provider.js';
import { resetEpoch } from '#backend/canary.js';
import { ChangeEventBus } from '#change-event-bus.js';
import { MountTable } from '#mount-table.js';
import { ProviderRegistry } from '#provider-registry.js';
import { ResourceQueue } from '#resource-queue.js';
import { WorkspaceFileService } from '#workspace-file-service.js';
import type { PathPolicy } from '#types.js';
import type { TrustMode } from '#backend/trust-switch.js';

/** A Chromium user agent: the engine table allows Blink. */
export const chromiumUserAgent =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const bindings = new WeakMap<TrustStore, SeamBinding>();

/**
 * Bind a provider to the trust table, as `bindTrust` does, and let the rule find the binding.
 *
 * @param provider - The provider, or a view of one.
 * @param binding - The binding.
 * @returns The provider.
 */
export const bindSeeded = <Provider extends TrustStore>(provider: Provider, binding: TrustBinding): Provider => {
  bindTrust(provider, binding);
  bindings.set(provider, { ...binding, provider });
  return provider;
};

/**
 * Read bindings from {@link bindSeeded}, in a realm whose engine and Web Locks the switch allows (or as given).
 *
 * @param environment - The engine and Web Locks; Chromium with Web Locks by default.
 * @returns What restores the realm's own reader.
 */
export const seedTrustReader = (environment?: TrustEnvironment): (() => void) => {
  const realm = environment ?? { userAgent: chromiumUserAgent, webLocks: true };
  return overrideTrustReader({
    binding: (provider) => bindings.get(provider as TrustStore),
    environment: () => realm,
  });
};

let databaseSequence = 0;

/** A fresh table with its `origin` record, as registration makes it, and its database's name. */
export const newSeededTable = async (): Promise<{
  table: TrustTable;
  name: string;
}> => {
  const name = `tau-fs-trust-rule-${String(databaseSequence++)}`;
  const table = openTrustTable(name)!;
  await table.chooseKey(exactPathKey);
  return { table, name };
};

/**
 * Both ids of some bytes.
 *
 * @param content - The bytes.
 * @returns Their blob id and SHA-256.
 */
export const idsOf = async (content: Uint8Array<ArrayBuffer>): Promise<Required<RowIds>> => ({
  blobOid: await gitBlobOid(content),
  sha256: await sha256Bytes(content),
});

/**
 * Put rows straight into the table's `rows` store, as a newer build's record writes them.
 *
 * @param name - The table's database.
 * @param rows - The rows.
 */
export const putRows = async (name: string, rows: readonly TrustRow[]): Promise<void> => {
  // oxlint-disable-next-line tau-lint/no-direct-indexeddb -- test support: writes the trust table's own rows.
  const request = indexedDB.open(name, 1);
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    request.addEventListener('success', () => {
      resolve(request.result);
    });
    request.addEventListener('error', () => {
      reject(request.error ?? new Error('open failed'));
    });
  });
  try {
    const transaction = database.transaction(['rows'], 'readwrite');
    for (const row of rows) {
      transaction.objectStore('rows').put(row);
    }
    await new Promise<void>((resolve, reject) => {
      transaction.addEventListener('complete', () => {
        resolve();
      });
      transaction.addEventListener('error', () => {
        reject(transaction.error ?? new Error('put failed'));
      });
    });
  } finally {
    database.close();
  }
};

/**
 * Give a root's file rows the ids `ids` names for each path (by default, those of the bytes on disk now), as the record
 * that wrote them would have.
 *
 * @param input - The table and its database, the root id, where the files are read, and the ids for a path.
 */
export const seedIds = async ({
  table,
  name,
  root,
  storage,
  ids,
}: Readonly<{
  table: TrustTable;
  name: string;
  root: string;
  storage: Pick<TrustStore, 'readFile'>;
  ids?: (path: string) => Promise<RowIds | undefined>;
}>): Promise<void> => {
  const rows = await table.rows(root);
  const seeded = await Promise.all(
    rows
      .filter((row) => row.size >= 0)
      .map(async (row) => {
        const value = ids === undefined ? await idsOf(await storage.readFile(row.path)) : await ids(row.path);
        return value === undefined ? row : { ...row, ids: value };
      }),
  );
  await putRows(name, seeded);
};

/**
 * A table whose records carry the ids of what each recorded path holds when it is recorded, under the writer's token,
 * as E1b-1's record writes them.
 *
 * @param input - The table, its database and where the files are read.
 * @returns The table.
 */
export const recordingIds = ({
  table,
  name,
  storage,
}: Readonly<{
  table: TrustTable;
  name: string;
  storage: Pick<TrustStore, 'readFile'>;
}>): TrustTable => ({
  ...table,
  record: async (input) => {
    const ids = await Promise.all(
      input.rows.map(async (row) => {
        if (row.stat === undefined) {
          return undefined;
        }
        try {
          return await idsOf(await storage.readFile(row.path));
        } catch {
          /* A keyed path the storage spells otherwise: no ids, so the row means "measure". */
          return undefined;
        }
      }),
    );
    await table.record(input);
    const recorded = await Promise.all(
      input.rows.map(async (row, index) => {
        const stored = await table.row(row.root, row.path);
        const value = ids[index];
        return stored === undefined || value === undefined || stored.size < 0 ? undefined : { ...stored, ids: value };
      }),
    );
    await putRows(
      name,
      recorded.filter((row) => row !== undefined),
    );
  },
});

/**
 * A view of `storage` with its own slots, so each realm binds its own view of the one storage.
 *
 * @param storage - The storage.
 * @returns The view.
 */
export const realmSlots = (storage: MemoryProvider): MemoryProvider => {
  const slots = new Map<symbol, unknown>();
  return new Proxy(storage, {
    get: (target, property) => {
      if (typeof property === 'symbol' && slots.has(property)) {
        return slots.get(property);
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === 'function' ? (value as (...arguments_: unknown[]) => unknown).bind(target) : value;
    },
    set: (target, property, value) => {
      if (typeof property === 'symbol') {
        slots.set(property, value);
        return true;
      }
      return Reflect.set(target, property, value, target);
    },
  });
};

/** The storage root key the worlds' tokens are named under. */
export const trustStorageRootKey = 'memory:trust';

/** Project directories on one memory storage, a table whose records carry ids, and the live realm bound to both. */
export type TrustWorld = Readonly<{
  storage: MemoryProvider;
  /** The table the live realm is bound to: a spy on it is a spy on what the rule reads. */
  table: TrustTable;
  name: string;
  live: MemoryProvider;
  context: TrustContext;
  /** The path policy every realm of the world binds with (injected, D6). */
  policy: PathPolicy;
}>;

/**
 * A world whose epoch the first reset raised, so its canary is planted.
 *
 * @param options - The path policy, and the row key (exact by default).
 * @returns The world.
 */
export const newTrustWorld = async ({
  policy,
  key = exactPathKey,
}: Readonly<{ policy: PathPolicy; key?: PathKey }>): Promise<TrustWorld> => {
  const storage = new MemoryProvider();
  const { table: inner, name } = await newSeededTable();
  await resetEpoch({ table: inner, store: storage });
  const table = recordingIds({ table: inner, name, storage });
  const live = bindRealm({ storage, policy }, 'realm-live', { table, key });
  return { storage, table, name, live, context: trustContextOf(live, 'on')!, policy };
};

/**
 * Bind a realm's own view of `storage`: to `table`, or, without one, to write unmarked.
 *
 * @param world - The storage, and the path policy the realm binds with.
 * @param realm - The realm's owner id.
 * @param options - Its table, if it has one, and its row key (exact by default).
 * @returns The view.
 */
export const bindRealm = (
  { storage, policy }: Pick<TrustWorld, 'storage' | 'policy'>,
  realm: string,
  options: Readonly<{ table?: TrustTable; key?: PathKey }> = {},
): MemoryProvider =>
  bindSeeded(realmSlots(storage), {
    ...(options.table === undefined ? {} : { table: options.table }),
    realm,
    key: options.key ?? exactPathKey,
    layout: 'project-directories',
    policy,
    storageRootKey: trustStorageRootKey,
  });

/**
 * The trust rule's answer for `proj`, its stat pass over `paths` (view paths; each listed as `spell` spells it).
 *
 * @param world - The world.
 * @param paths - The files to judge.
 * @param spell - How the listing spells a path.
 * @returns The answer.
 */
export const ruleAnswer = async (
  world: TrustWorld,
  paths: readonly string[],
  spell: (path: string) => string = (path) => path,
): Promise<TrustAnswer> =>
  trustAnswer({
    context: world.context,
    root: 'proj',
    files: async () => {
      const entries = await Promise.all(
        paths.map(async (path) => {
          const stat = await world.storage.stat(`proj/${path}`).catch(() => undefined);
          return stat?.type === 'file' ? [{ path: spell(path), size: stat.size, mtimeMs: stat.mtimeMs }] : [];
        }),
      );
      return ruleFiles(world.context, 'proj', entries.flat());
    },
  });

/**
 * A service over the world's storage with `proj` mounted at `/proj` from the live realm's view, its trust option as
 * given.
 *
 * @param world - The world.
 * @param trust - The option.
 * @returns The service.
 */
export const trustService = (world: TrustWorld, trust: TrustMode = 'on'): WorkspaceFileService => {
  const mountTable = new MountTable();
  mountTable.mount('/proj', world.live, {
    class: 'authored',
    backend: 'memory',
    storageRootKey: trustStorageRootKey,
    providerBasePath: 'proj',
  });
  return new WorkspaceFileService({
    providerRegistry: new ProviderRegistry({
      databasePrefix: `tau-trust-service-${String(databaseSequence++)}`,
    }),
    resourceQueue: new ResourceQueue(),
    eventBus: new ChangeEventBus(),
    mountTable,
    policy: world.policy,
    trust,
  });
};

/**
 * The paths an answer trusts.
 *
 * @param pending - The answer, as the rule resolves it.
 * @returns Its trusted entries.
 */
export const trustedOf = async (pending: Promise<TrustAnswer>): Promise<TrustAnswer['trusted']> => {
  const answer = await pending;
  return answer.trusted;
};

/**
 * The paths an answer does not trust, and why.
 *
 * @param pending - The answer, as the rule resolves it.
 * @returns Its untrusted entries.
 */
export const untrustedOf = async (pending: Promise<TrustAnswer>): Promise<TrustAnswer['untrusted']> => {
  const answer = await pending;
  return answer.untrusted;
};

/**
 * The id `proj` is keyed by.
 *
 * @param storage - The storage it is on.
 * @returns Its `root-id`.
 */
export const projRootId = async (storage: Pick<TrustStore, 'readFile'>): Promise<string> => {
  const id = await storage.readFile('proj/.tau/index/root-id', 'utf8');
  return id.trim();
};
