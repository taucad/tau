import { createActor, createAsyncLogic } from 'xstate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OfflineAvailabilityRow } from '#offline/offline-availability-row.machine.js';

const request = vi.hoisted(() => ({
  write: vi.fn(async (_factory: unknown, _requested: boolean): Promise<void> => undefined),
  announce: vi.fn(),
  factory: {} as unknown,
}));

vi.mock('#offline/offline-request.js', () => ({
  pageOfflineRequestStore: () => request.factory,
  readOfflineRequest: async () => false,
  saveDataOn: () => true,
  writeOfflineRequest: request.write,
  announceOfflineRequest: request.announce,
}));

const { offlineAvailabilityRefresh, offlineAvailabilityRowMachine, offlineRowStatus } =
  await import('#offline/offline-availability-row.machine.js');

const row = (requested: boolean, whole = false): OfflineAvailabilityRow => ({
  supported: true,
  saveData: true,
  requested,
  availability: { whole, bytesLeft: undefined, bytesTotal: undefined, settled: undefined, cause: undefined },
});

/** A row machine whose readings are counted and answered from `next`, or held until `release` when `hold` is set. */
const harness = () => {
  const reads = { count: 0, next: row(false), hold: false, release: (): void => undefined };
  const machine = offlineAvailabilityRowMachine.provide({
    actors: {
      readRow: createAsyncLogic<OfflineAvailabilityRow>({
        run: async () => {
          reads.count += 1;
          const answer = reads.next;
          if (reads.hold) {
            await new Promise<void>((resolve) => {
              reads.release = resolve;
            });
          }
          return answer;
        },
      }),
    },
  });
  return { reads, actor: createActor(machine) };
};

beforeEach(() => {
  vi.useFakeTimers();
  request.write.mockClear();
  request.announce.mockClear();
  request.factory = {};
});

afterEach(() => {
  vi.useRealTimers();
});

describe('offlineAvailabilityRowMachine (OW4)', () => {
  it('should read at once and again every refresh while it runs', async () => {
    const { reads, actor } = harness();
    actor.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(reads.count).toBe(1);
    expect(actor.getSnapshot().context.row).toEqual(row(false));

    reads.next = row(false, true);
    await vi.advanceTimersByTimeAsync(offlineAvailabilityRefresh - 1);
    expect(reads.count).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(reads.count).toBe(2);
    expect(actor.getSnapshot().context.row?.availability?.whole).toBe(true);
    actor.stop();
  });

  it('should read nothing more once stopped', async () => {
    const { reads, actor } = harness();
    actor.start();
    await vi.advanceTimersByTimeAsync(0);
    actor.stop();
    await vi.advanceTimersByTimeAsync(offlineAvailabilityRefresh * 5);
    expect(reads.count).toBe(1);
  });

  it('should show the choice at once, store it, announce it and read again, dropping a reading in flight', async () => {
    const { reads, actor } = harness();
    actor.start();
    await vi.advanceTimersByTimeAsync(0);

    // A reading taken before the write is held, then answers the old request after the switch turned.
    reads.hold = true;
    await vi.advanceTimersByTimeAsync(offlineAvailabilityRefresh);
    expect(actor.getSnapshot().value).toBe('reading');
    actor.send({ type: 'requestChanged', requested: true });
    expect(actor.getSnapshot().context.row?.requested).toBe(true);
    reads.hold = false;
    reads.next = row(true);
    reads.release();
    await vi.advanceTimersByTimeAsync(0);

    expect(request.write).toHaveBeenCalledExactlyOnceWith(request.factory, true);
    expect(request.announce).toHaveBeenCalledOnce();
    expect(actor.getSnapshot().context.row?.requested).toBe(true);
    expect(actor.getSnapshot().value).toBe('waiting');
    actor.stop();
  });

  it('should announce even when the write fails, and read again', async () => {
    request.write.mockRejectedValueOnce(new Error('IndexedDB refused'));
    const { reads, actor } = harness();
    actor.start();
    await vi.advanceTimersByTimeAsync(0);
    actor.send({ type: 'requestChanged', requested: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(request.announce).toHaveBeenCalledOnce();
    expect(reads.count).toBe(2);
    actor.stop();
  });

  it('should store and announce nothing without IndexedDB', async () => {
    request.factory = undefined;
    const { actor } = harness();
    actor.start();
    await vi.advanceTimersByTimeAsync(0);
    actor.send({ type: 'requestChanged', requested: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(request.write).not.toHaveBeenCalled();
    expect(request.announce).not.toHaveBeenCalled();
    actor.stop();
  });
});

describe('offlineRowStatus (OW7)', () => {
  const reading = (
    availability: Partial<NonNullable<OfflineAvailabilityRow['availability']>>,
  ): OfflineAvailabilityRow => ({
    supported: true,
    saveData: false,
    requested: false,
    availability: {
      whole: false,
      bytesLeft: 512,
      bytesTotal: 2048,
      settled: undefined,
      cause: undefined,
      ...availability,
    },
  });

  it('should say settled with every shell stored, and that Tau cannot open offline when a shell’s closure is missing', () => {
    expect(offlineRowStatus(reading({ settled: { count: 1, paths: ['/assets/a.js'], shells: true } }))).toStrictEqual({
      kind: 'settled',
      missing: 1,
    });
    expect(offlineRowStatus(reading({ settled: { count: 3, paths: ['/assets/a.js'], shells: false } }))).toStrictEqual({
      kind: 'cannot-open',
      missing: 3,
    });
  });

  it('should say why the download is not going on: paused for headroom, stopped for quota, data saver', () => {
    expect(offlineRowStatus(reading({ cause: 'no-headroom' }))).toStrictEqual({ kind: 'no-headroom' });
    expect(offlineRowStatus(reading({ cause: 'quota' }))).toStrictEqual({ kind: 'quota' });
    expect(offlineRowStatus({ ...reading({}), saveData: true })).toStrictEqual({ kind: 'save-data' });
    expect(offlineRowStatus({ ...reading({}), saveData: true, requested: true })).toStrictEqual({ kind: 'filling' });
  });

  it('should say whole over any cause, and unsupported where no worker can run', () => {
    expect(offlineRowStatus(reading({ whole: true, cause: 'quota' }))).toStrictEqual({ kind: 'whole' });
    expect(offlineRowStatus({ ...reading({}), supported: false })).toStrictEqual({ kind: 'unsupported' });
  });
});
