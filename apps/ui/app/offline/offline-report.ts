/**
 * The worker's report records (offline PWA blueprint revision 7, Observability; OW9). The worker cannot send telemetry,
 * and a page is often not listening when it has something to report: a rebuild or a migration runs at a navigation,
 * before that page has run a script. So a report is a record first. The worker writes `{ event, props, at }` at
 * `/__tau/reports/<id>` in the version records (`tau-versions-v3`) through its gated write, keeps at most
 * {@link offlineReportLimit} records (the oldest deleted), then posts {@link offlineReportMessageType}, with no payload,
 * to its window clients. A page drains the records (`offline-telemetry.ts`) and deletes each once its event is handed
 * over. A report whose record cannot be written (storage stopped, full or gone) is lost; the state events still show
 * the stop.
 *
 * This module holds the record's path and shape, the message's type and the worker's write helper, which takes its
 * gated write, its records handle and its clients as arguments. It imports nothing, as `pwa-messages.ts` does, so the
 * worker and the page take it without each other's graph.
 */

/** Where the version records keep the report records, by id: a path no deploy serves. */
export const offlineReportPath = '/__tau/reports/';

/** `type` of the message the worker posts its window clients after it wrote a report record. It carries nothing else. */
export const offlineReportMessageType = 'tau-offline-report';

/** The most report records kept; a write past it deletes the oldest. */
export const offlineReportLimit = 50;

/** What a report says happened, by the package that writes it (Observability's `offline_report` row). */
export type OfflineReportEvent = 'rebuild' | 'quota-stop' | 'slow-skip' | 'first-use' | 'repair' | 'migrated';

/** A report's properties: Tau's own asset paths, counts and flags only, never a project or file name. */
export type OfflineReportProps = Readonly<Record<string, string | number | boolean | readonly string[]>>;

/** One report record, as stored. */
export type OfflineReport = Readonly<{
  event: OfflineReportEvent;
  props: OfflineReportProps;
  /** When the worker wrote it (epoch milliseconds). */
  at: number;
}>;

/** The message the worker posts after a write. */
export type OfflineReportMessage = Readonly<{ type: typeof offlineReportMessageType }>;

const reportEvents: ReadonlySet<string> = new Set<OfflineReportEvent>([
  'rebuild',
  'quota-stop',
  'slow-skip',
  'first-use',
  'repair',
  'migrated',
]);

/** A draw that keeps two records of one millisecond apart; not an identity, so a short random string is enough. */
const drawNonce = (): string => Math.random().toString(36).slice(2, 12);

/** Digits of the time in a record's id, so ids sort as their times do. */
const timeDigits = 15;

/**
 * The key of a report record: its path on the origin. The id starts with the zero-padded time, so the keys sort oldest
 * first.
 *
 * @param origin - The worker's origin.
 * @param at - When the report was written (epoch milliseconds).
 * @param nonce - A draw that keeps two reports of one millisecond apart.
 * @returns The record's key.
 */
export const offlineReportKey = (origin: string, at: number, nonce: string): string =>
  new URL(`${offlineReportPath}${String(Math.max(0, Math.trunc(at))).padStart(timeDigits, '0')}-${nonce}`, origin).href;

/**
 * Whether a key names a report record.
 *
 * @param origin - The worker's origin.
 * @param key - A version records key.
 * @returns `true` for a report record.
 */
export const isOfflineReportKey = (origin: string, key: string): boolean =>
  key.startsWith(new URL(offlineReportPath, origin).href);

/**
 * A stored report, or `undefined` when the value is not one.
 *
 * @param value - A record's parsed JSON.
 * @returns The report.
 */
export const parseOfflineReport = (value: unknown): OfflineReport | undefined => {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const { event, props, at } = value as Partial<Record<keyof OfflineReport, unknown>>;
  if (typeof event !== 'string' || !reportEvents.has(event) || typeof at !== 'number') {
    return undefined;
  }
  if (typeof props !== 'object' || props === null || Array.isArray(props)) {
    return undefined;
  }
  return { event: event as OfflineReportEvent, props: props as OfflineReportProps, at };
};

/**
 * Whether a message from the worker is the report message.
 *
 * @param data - The message's data.
 * @returns `true` for {@link offlineReportMessageType}.
 */
export const isOfflineReportMessage = (data: unknown): data is OfflineReportMessage =>
  typeof data === 'object' && data !== null && (data as { type?: unknown }).type === offlineReportMessageType;

/** The worker's gated write, as `service-worker-store.ts` `GatedWrite` answers. */
export type OfflineReportWrite = (cacheKey: string, response: Response) => Promise<'stored' | 'stopped'>;

/** The worker's clients as the helper uses them (`Clients.matchAll`), typed here so the page's DOM lib takes it too. */
export type OfflineReportClients = Readonly<{
  matchAll: (
    options: Readonly<{ type: 'window'; includeUncontrolled: boolean }>,
  ) => Promise<ReadonlyArray<Readonly<{ postMessage: (message: unknown) => void }>>>;
}>;

/** What the write helper takes from the worker. */
export type OfflineReportWriter = Readonly<{
  /** The worker's origin (`self.location.origin`). */
  origin: string;
  /** The gated write on the version records' handle: a refusal loses the report. */
  write: OfflineReportWrite;
  /** The version records' handle the gated write puts into, for the count and the deletion of the oldest. */
  records: Pick<Cache, 'keys' | 'delete'>;
  /** The worker's clients (`self.clients`), to tell the pages a report waits. */
  clients: OfflineReportClients;
  /** The time; `Date.now` by default. */
  now?: () => number;
  /** A draw for the id; a short random string by default (this module imports nothing, so not `@taucad/ids`). */
  newNonce?: () => string;
}>;

/**
 * Write one report record and tell the window clients (Observability). Keeps at most {@link offlineReportLimit}
 * records, deleting the oldest first. Never throws: a refused or failed write loses the report and posts nothing.
 *
 * @param writer - The origin, the gated write, the records handle and the clients.
 * @param report - The event and its properties.
 * @returns Whether the record was written.
 */
export const writeOfflineReport = async (
  writer: OfflineReportWriter,
  report: Readonly<{ event: OfflineReportEvent; props?: OfflineReportProps }>,
): Promise<boolean> => {
  try {
    const at = (writer.now ?? Date.now)();
    const nonce = (writer.newNonce ?? drawNonce)();
    const requests = await writer.records.keys();
    const existing = requests
      .map((request) => request.url)
      .filter((key) => isOfflineReportKey(writer.origin, key))
      .toSorted();
    const excess = existing.length - (offlineReportLimit - 1);
    if (excess > 0) {
      await Promise.all(existing.slice(0, excess).map(async (key) => writer.records.delete(key)));
    }
    const record: OfflineReport = { event: report.event, props: report.props ?? {}, at };
    const written = await writer.write(offlineReportKey(writer.origin, at, nonce), Response.json(record));
    if (written !== 'stored') {
      return false;
    }
    const windows = await writer.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const message: OfflineReportMessage = { type: offlineReportMessageType };
    for (const client of windows) {
      client.postMessage(message);
    }
    return true;
  } catch {
    return false;
  }
};
