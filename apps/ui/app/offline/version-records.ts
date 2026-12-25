/**
 * The worker's version records that a page reads (offline PWA blueprint revision 6, H2 and H3; OW4): the state cache's
 * `active` and `previous` pointers, the "install started" and "boot tier stored" records, and a build's whole record.
 * `service-worker-store.ts` writes them and reads them too.
 *
 * Its own module, importing only `pwa-messages.ts`, so the page (`pwa-registration.ts`, `offline-availability.ts`)
 * reads them without pulling the worker's store into the server or page graph, where it would be split into a chunk
 * named after a worker module (`scripts/check-server-output.mts`), as `quota-error.ts` does for the quota check.
 */
import { bootTierStoredPath, installStartedPath, versionSettledPath, versionWholePath } from '#offline/pwa-messages.js';

/** A cache as a version record's reader uses it. */
type RecordCache = Pick<Cache, 'match'>;

/** Where the state cache keeps the build id of the worker that activated last (H2). */
export const activeVersionPath = '/__tau/active';

/** Where the state cache keeps the build id of the version that worker replaced (H2). */
export const previousVersionPath = '/__tau/previous';

/**
 * The key a version record is stored under: its path on the origin, which no deploy serves.
 *
 * @param origin - The origin.
 * @param path - The record's path.
 * @returns The record's key.
 */
export const recordKey = (origin: string, path: string): string => new URL(path, origin).href;

/**
 * A record's JSON, or `undefined` when it is not stored or does not parse.
 *
 * @param state - The version records' cache.
 * @param key - The record's key.
 * @returns The parsed record.
 */
export const readJsonRecord = async (state: RecordCache, key: string): Promise<unknown> => {
  const stored = await state.match(key);
  if (stored === undefined) {
    return undefined;
  }
  try {
    return (await stored.json()) as unknown;
  } catch {
    return undefined;
  }
};

const readBuildIdAt = async (state: RecordCache, key: string): Promise<number | undefined> => {
  const stored = await state.match(key);
  const text = stored === undefined ? '' : await stored.text();
  const buildId = /^\d+$/u.test(text) ? Number(text) : Number.NaN;
  return Number.isSafeInteger(buildId) && buildId > 0 ? buildId : undefined;
};

/** The `active` and `previous` pointers of the state cache: build ids, each absent when not stored. */
export type VersionPointers = Readonly<{ active?: number; previous?: number }>;

/**
 * The state cache's `active` and `previous` pointers.
 *
 * @param state - The state cache.
 * @param origin - The worker's origin.
 * @returns Both pointers.
 */
export const readVersionPointers = async (state: RecordCache, origin: string): Promise<VersionPointers> => {
  const [active, previous] = await Promise.all([
    readBuildIdAt(state, recordKey(origin, activeVersionPath)),
    readBuildIdAt(state, recordKey(origin, previousVersionPath)),
  ]);
  return { ...(active === undefined ? {} : { active }), ...(previous === undefined ? {} : { previous }) };
};

/** The "install started" record (H3): the install's nonce, its build and when it started. */
export type InstallStarted = Readonly<{ nonce: string; buildId: number; time: number }>;

/**
 * The newest "install started" record, or `undefined`.
 *
 * @param state - The version records' cache.
 * @param origin - The origin.
 * @returns The record.
 */
export const readInstallStarted = async (state: RecordCache, origin: string): Promise<InstallStarted | undefined> => {
  const parsed = await readJsonRecord(state, recordKey(origin, installStartedPath));
  const record = parsed as Partial<InstallStarted> | undefined;
  return typeof record?.nonce === 'string' && typeof record.buildId === 'number' && typeof record.time === 'number'
    ? { nonce: record.nonce, buildId: record.buildId, time: record.time }
    : undefined;
};

/**
 * The nonce of a build's "boot tier stored" record, or `undefined` when none is stored.
 *
 * @param state - The version records' cache.
 * @param origin - The origin.
 * @param buildId - The build.
 * @returns The nonce.
 */
export const readBootTierStored = async (
  state: RecordCache,
  origin: string,
  buildId: number,
): Promise<string | undefined> => {
  const parsed = (await readJsonRecord(state, recordKey(origin, `${bootTierStoredPath}${String(buildId)}`))) as
    | { nonce?: unknown }
    | undefined;
  return typeof parsed?.nonce === 'string' ? parsed.nonce : undefined;
};

/** The whole record of a build (Whole): the superseded entries it was made whole with. */
export type VersionWhole = Readonly<{ superseded: readonly string[] }>;

/**
 * A build's whole record, or `undefined` when its version is not whole.
 *
 * @param state - The version records' cache.
 * @param origin - The origin.
 * @param buildId - The build.
 * @returns The record.
 */
export const readVersionWhole = async (
  state: RecordCache,
  origin: string,
  buildId: number,
): Promise<VersionWhole | undefined> => {
  const parsed = (await readJsonRecord(state, recordKey(origin, `${versionWholePath}${String(buildId)}`))) as
    | { superseded?: unknown }
    | undefined;
  return Array.isArray(parsed?.superseded)
    ? { superseded: parsed.superseded.filter((url): url is string => typeof url === 'string') }
    : undefined;
};

/** Why a settled version lacks an entry (OW7, Failure classes): refused to the worker alone, or answered an HTTP error twice. */
export type MissingReason = 'blocked' | 'refused';

/** One entry a settled version lacks: its URL and why. */
export type MissingEntry = Readonly<{ url: string; reason: MissingReason }>;

/**
 * The settled record of a build (OW7, Settled versions): the worker has stored everything this browser will give it.
 * `missing` lists each entry it lacks with its reason, in fill order; `superseded` the entries a deploy changed or
 * dropped; `shells` whether every answered class's closure is stored.
 */
export type VersionSettled = Readonly<{
  superseded: readonly string[];
  missing: readonly MissingEntry[];
  shells: boolean;
}>;

const isMissingEntry = (value: unknown): value is MissingEntry => {
  const entry = value as Partial<MissingEntry> | undefined;
  return typeof entry?.url === 'string' && (entry.reason === 'blocked' || entry.reason === 'refused');
};

/**
 * A build's settled record, or `undefined` when none is stored, it does not parse, or the build's whole record is
 * stored too: a reader that finds both takes whole (the worker writes whole first and deletes the settled record after
 * it).
 *
 * @param state - The version records' cache.
 * @param origin - The origin.
 * @param buildId - The build.
 * @returns The record.
 */
export const readVersionSettled = async (
  state: RecordCache,
  origin: string,
  buildId: number,
): Promise<VersionSettled | undefined> => {
  const parsed = (await readJsonRecord(state, recordKey(origin, `${versionSettledPath}${String(buildId)}`))) as
    | { superseded?: unknown; missing?: unknown; shells?: unknown }
    | undefined;
  if (!Array.isArray(parsed?.missing) || typeof parsed.shells !== 'boolean') {
    return undefined;
  }
  if ((await readVersionWhole(state, origin, buildId)) !== undefined) {
    return undefined;
  }
  return {
    superseded: Array.isArray(parsed.superseded)
      ? parsed.superseded.filter((url): url is string => typeof url === 'string')
      : [],
    missing: parsed.missing.filter((entry) => isMissingEntry(entry)),
    shells: parsed.shells,
  };
};
