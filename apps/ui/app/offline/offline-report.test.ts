/**
 * The worker's report records (offline PWA blueprint revision 7, Observability; OW9): written through the gated write,
 * at most fifty kept, the pages told; a refused write loses the report and throws nothing.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  isOfflineReportKey,
  offlineReportKey,
  offlineReportLimit,
  offlineReportMessageType,
  parseOfflineReport,
  writeOfflineReport,
} from '#offline/offline-report.js';
import type { OfflineReportWrite, OfflineReportWriter } from '#offline/offline-report.js';

const origin = 'https://tau.new';

/** The version records' handle and a gated write into it, which the test may refuse or break. */
const createWriter = (options: Readonly<{ refuse?: boolean; throws?: boolean }> = {}) => {
  const stored = new Map<string, Response>([[`${origin}/__tau/active`, new Response('7')]]);
  const posted: unknown[] = [];
  let clock = 1_800_000_000_000;
  let nonce = 0;
  const write: OfflineReportWrite = vi.fn(async (key: string, response: Response) => {
    if (options.throws === true) {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    }
    if (options.refuse === true) {
      return 'stopped' as const;
    }
    stored.set(key, response);
    return 'stored' as const;
  });
  const writer: OfflineReportWriter = {
    origin,
    write,
    records: {
      keys: async () => [...stored.keys()].map((url) => new Request(url)),
      delete: async (key: RequestInfo | URL) => stored.delete(String(key instanceof Request ? key.url : key)),
    },
    clients: {
      matchAll: async () => [
        {
          postMessage: (message: unknown) => {
            posted.push(message);
          },
        },
      ],
    },
    now: () => {
      clock += 1;
      return clock;
    },
    newNonce: () => {
      nonce += 1;
      return `n${String(nonce)}`;
    },
  };
  const reportKeys = (): string[] => [...stored.keys()].filter((key) => isOfflineReportKey(origin, key)).toSorted();
  return { stored, posted, writer, write, reportKeys };
};

describe('writeOfflineReport (OW9, Observability)', () => {
  it('should write the record through the gated write and post the message, with no payload, to the pages', async () => {
    const { stored, posted, writer, reportKeys } = createWriter();
    await expect(writeOfflineReport(writer, { event: 'rebuild', props: { boot_entries: 3 } })).resolves.toBe(true);

    const [key] = reportKeys();
    expect(key).toBe(offlineReportKey(origin, 1_800_000_000_001, 'n1'));
    expect(parseOfflineReport(await stored.get(key ?? '')?.json())).toStrictEqual({
      event: 'rebuild',
      props: { boot_entries: 3 },
      at: 1_800_000_000_001,
    });
    expect(posted).toStrictEqual([{ type: offlineReportMessageType }]);
    // The version records' other entries are left alone.
    expect(stored.has(`${origin}/__tau/active`)).toBe(true);
  });

  it('should keep at most fifty records: the fifty-first deletes the oldest', async () => {
    const { writer, reportKeys } = createWriter();
    for (let index = 0; index < offlineReportLimit; index += 1) {
      // oxlint-disable-next-line no-await-in-loop -- written in order, as a worker writes them.
      await writeOfflineReport(writer, { event: 'slow-skip' });
    }
    const first = reportKeys();
    expect(first).toHaveLength(offlineReportLimit);

    await writeOfflineReport(writer, { event: 'quota-stop' });
    const after = reportKeys();
    expect(after).toHaveLength(offlineReportLimit);
    expect(after).not.toContain(first[0]);
    expect(after.slice(0, -1)).toStrictEqual(first.slice(1));
  });

  it.each([
    ['refused', { refuse: true }],
    ['throws', { throws: true }],
  ] as const)('should lose the report and throw nothing when the write is %s, and tell no page', async (_, options) => {
    const { posted, writer, reportKeys } = createWriter(options);
    await expect(writeOfflineReport(writer, { event: 'repair' })).resolves.toBe(false);
    expect(reportKeys()).toStrictEqual([]);
    expect(posted).toStrictEqual([]);
  });

  it('should read back only well-formed reports', () => {
    expect(parseOfflineReport({ event: 'migrated', props: {}, at: 1 })).toStrictEqual({
      event: 'migrated',
      props: {},
      at: 1,
    });
    expect(parseOfflineReport({ event: 'unknown', props: {}, at: 1 })).toBeUndefined();
    expect(parseOfflineReport({ event: 'rebuild', props: [], at: 1 })).toBeUndefined();
    expect(parseOfflineReport('rebuild')).toBeUndefined();
  });
});
