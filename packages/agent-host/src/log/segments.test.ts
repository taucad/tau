import { testMessageId } from '#test/wire-ids.fixture.js';
import { describe, expect, it } from 'vitest';
import { mergeLogSegments, mergeSegmentRows, mergeSegmentsUpTo, parseLogSegments } from '#log/segments.js';
import { serializeLogEvent } from '#log/serialization.js';
import type { AgentLogEvent } from '#log/event-types.js';
import { segmentDeviceIdSchema } from '#wire/ids.js';
import { storedRunIdSchema } from '#wire/stored-ids.js';
import type { MergeableLogSegment } from '#log/segments.js';
import type { SegmentDeviceId } from '#wire/ids.js';

const encoder = new TextEncoder();

const record = (input: { leaderEpoch: string; sequence: number; recordedAt: string; text: string }): AgentLogEvent => ({
  version: 1,
  leaderEpoch: input.leaderEpoch,
  sequence: input.sequence,
  recordedAt: input.recordedAt,
  runId: storedRunIdSchema.parse(`run-${input.leaderEpoch}`),
  type: 'message.appended',
  message: {
    id: testMessageId(`${input.leaderEpoch}-${String(input.sequence)}`),
    role: 'user',
    content: input.text,
  },
});

const segment = (
  deviceId: string,
  events: readonly AgentLogEvent[],
): { deviceId: SegmentDeviceId; bytes: Uint8Array<ArrayBuffer> } => ({
  deviceId: segmentDeviceIdSchema.parse(deviceId),
  bytes: encoder.encode(events.map((event) => serializeLogEvent(event)).join('')),
});

/** The rows a writer reads as its own: a segment under no device id. */
const ownRows = (events: readonly AgentLogEvent[]): MergeableLogSegment => ({
  ...parseLogSegments([segment('own', events)])[0]!,
  deviceId: '',
});

const ids = (events: readonly AgentLogEvent[]): readonly string[] =>
  events.map((event) => (event.type === 'message.appended' ? event.message.id : event.type));

describe('mergeLogSegments', () => {
  /*
   * A device whose id changed leaves its old segment beside the new one, which holds the same rows and more. The merge
   * reads rows and writers, never segment ids: one machine holding both files and another holding only the new one
   * agree (`t7_prefix_segment`).
   */
  it('should merge one order whether a device’s rows are read from one segment or from two that overlap', () => {
    const first = record({ leaderEpoch: 'epoch-1', sequence: 0, recordedAt: '2026-09-13T06:05:00.000Z', text: 'one' });
    /* The device's clock stepped back between its terms: its file order still holds. */
    const second = record({ leaderEpoch: 'epoch-2', sequence: 0, recordedAt: '2026-09-13T06:00:00.000Z', text: 'two' });
    const other = record({
      leaderEpoch: 'epoch-o',
      sequence: 0,
      recordedAt: '2026-09-13T06:02:00.000Z',
      text: 'other',
    });

    const holdingBoth = ids(
      mergeLogSegments([
        segment('device-1', [first]),
        segment('device-2', [first, second]),
        segment('device-o', [other]),
      ]),
    );
    const holdingOne = ids(mergeLogSegments([segment('device-2', [first, second]), segment('device-o', [other])]));

    expect(holdingBoth).toEqual(holdingOne);
    expect(holdingOne.indexOf('epoch-1-0')).toBeLessThan(holdingOne.indexOf('epoch-2-0'));
  });

  /*
   * A writer merges its own rows under no device id (the empty string), and every other device sees them under the
   * writer's id. Two terms that start in the same millisecond still merge in one order on both devices.
   */
  it('should merge the same rows in one order on each device, whatever id it reads its own rows under', () => {
    const at = '2026-09-13T06:00:00.000Z';
    const phone = [record({ leaderEpoch: 'epoch-z-phone', sequence: 0, recordedAt: at, text: 'phone' })];
    const desktop = [record({ leaderEpoch: 'epoch-a-desktop', sequence: 0, recordedAt: at, text: 'desktop' })];

    const onPhone = ids(mergeSegmentRows([ownRows(phone), ...parseLogSegments([segment('device-desktop', desktop)])]));
    const onDesktop = ids(mergeSegmentRows([ownRows(desktop), ...parseLogSegments([segment('device-phone', phone)])]));

    expect(onPhone).toEqual(onDesktop);
  });

  it('orders two devices by when each leadership term started and loses no record', () => {
    const deviceA = segment('device-a', [
      record({ leaderEpoch: 'epoch-a', sequence: 0, recordedAt: '2026-09-13T06:00:00.000Z', text: 'a0' }),
      record({ leaderEpoch: 'epoch-a', sequence: 1, recordedAt: '2026-09-13T06:00:01.000Z', text: 'a1' }),
    ]);
    const deviceB = segment('device-b', [
      record({ leaderEpoch: 'epoch-b', sequence: 0, recordedAt: '2026-09-13T06:05:00.000Z', text: 'b0' }),
      record({ leaderEpoch: 'epoch-b', sequence: 1, recordedAt: '2026-09-13T06:05:01.000Z', text: 'b1' }),
    ]);

    expect(ids(mergeLogSegments([deviceB, deviceA]))).toEqual(['epoch-a-0', 'epoch-a-1', 'epoch-b-0', 'epoch-b-1']);
    expect(mergeLogSegments([deviceA, deviceB])).toHaveLength(4);
  });

  /*
   * XD1 handoff: a phone turn, a desktop turn, then a second phone turn. Under one long-lived phone term the second
   * phone turn merges ahead of the desktop's, because terms merge whole; a writer therefore opens a new term for a
   * turn another device's turn came before, and then the merge keeps the order the turns happened in.
   */
  it('merges a second phone turn after the desktop turn between them only when it opens a new term', () => {
    const desktop = segment('device-desktop', [
      record({ leaderEpoch: 'epoch-desktop', sequence: 0, recordedAt: '2026-09-13T06:05:00.000Z', text: 'desktop' }),
    ]);
    const first = record({
      leaderEpoch: 'epoch-phone',
      sequence: 0,
      recordedAt: '2026-09-13T06:00:00.000Z',
      text: 'p',
    });
    const longLived = segment('device-phone', [
      first,
      record({ leaderEpoch: 'epoch-phone', sequence: 1, recordedAt: '2026-09-13T06:10:00.000Z', text: 'again' }),
    ]);
    const rehomed = segment('device-phone', [
      first,
      record({ leaderEpoch: 'epoch-phone-2', sequence: 0, recordedAt: '2026-09-13T06:10:00.000Z', text: 'again' }),
    ]);

    expect(ids(mergeLogSegments([longLived, desktop]))).toEqual(['epoch-phone-0', 'epoch-phone-1', 'epoch-desktop-0']);
    expect(ids(mergeLogSegments([rehomed, desktop]))).toEqual(['epoch-phone-0', 'epoch-desktop-0', 'epoch-phone-2-0']);
  });

  /* A term is a run one writer owned: splitting it would invent an interleave
   * that never happened, so a later term that started first still lands whole. */
  it('keeps a leadership term contiguous even when the other term overlaps it', () => {
    const deviceA = segment('device-a', [
      record({ leaderEpoch: 'epoch-a', sequence: 0, recordedAt: '2026-09-13T06:00:00.000Z', text: 'a0' }),
      record({ leaderEpoch: 'epoch-a', sequence: 1, recordedAt: '2026-09-13T06:10:00.000Z', text: 'a1' }),
    ]);
    const deviceB = segment('device-b', [
      record({ leaderEpoch: 'epoch-b', sequence: 0, recordedAt: '2026-09-13T06:05:00.000Z', text: 'b0' }),
    ]);

    expect(ids(mergeLogSegments([deviceA, deviceB]))).toEqual(['epoch-a-0', 'epoch-a-1', 'epoch-b-0']);
  });

  it('sorts a term by sequence regardless of the order the bytes hold', () => {
    const out = segment('device-a', [
      record({ leaderEpoch: 'epoch-a', sequence: 1, recordedAt: '2026-09-13T06:00:01.000Z', text: 'a1' }),
      record({ leaderEpoch: 'epoch-a', sequence: 0, recordedAt: '2026-09-13T06:00:00.000Z', text: 'a0' }),
    ]);
    expect(ids(mergeLogSegments([out]))).toEqual(['epoch-a-0', 'epoch-a-1']);
  });

  /* The projection copies a device's segment into every other device's tree, so
   * the same term can be read twice; a record is its epoch and its sequence. */
  it('drops a record the projection copied twice rather than showing it twice', () => {
    const shared = [
      record({ leaderEpoch: 'epoch-a', sequence: 0, recordedAt: '2026-09-13T06:00:00.000Z', text: 'a0' }),
    ];
    expect(mergeLogSegments([segment('device-a', shared), segment('device-b', shared)])).toHaveLength(1);
  });

  /* A backwards clock step on one device (NTP, sleep/resume) must not reorder
   * that device's history against its own file: within a segment, append order
   * is authoritative. */
  it("keeps one device's own terms in its file's order across a backwards clock step", () => {
    const jumped = segment('device-a', [
      record({ leaderEpoch: 'epoch-1', sequence: 0, recordedAt: '2026-09-13T06:10:00.000Z', text: 'first' }),
      record({ leaderEpoch: 'epoch-2', sequence: 0, recordedAt: '2026-09-13T06:00:00.000Z', text: 'second' }),
    ]);
    expect(ids(mergeLogSegments([jumped]))).toEqual(['epoch-1-0', 'epoch-2-0']);
  });

  /* Round 16 (`t7_bounded_prefix`): the terms a reader keeps at a bound are a prefix of the whole merge. */
  it('should keep, at a bound, the prefix of the merge whose terms start by then, and name the rest', () => {
    const early = record({ leaderEpoch: 'epoch-1', sequence: 0, recordedAt: '2026-09-13T06:00:00.000Z', text: 'a' });
    const late = record({ leaderEpoch: 'epoch-2', sequence: 0, recordedAt: '2026-09-14T06:00:00.000Z', text: 'b' });
    /* The same device's next term in file order, clamped to the late term's start though its own clock reads earlier. */
    const after = record({ leaderEpoch: 'epoch-3', sequence: 0, recordedAt: '2026-09-13T07:00:00.000Z', text: 'c' });
    const other = record({ leaderEpoch: 'epoch-o', sequence: 0, recordedAt: '2026-09-13T06:30:00.000Z', text: 'o' });
    const segments = parseLogSegments([segment('device-1', [early, late, after]), segment('device-o', [other])]);

    const bounded = mergeSegmentsUpTo(segments, Date.parse('2026-09-13T12:00:00.000Z'));
    const whole = mergeLogSegments([segment('device-1', [early, late, after]), segment('device-o', [other])]);

    expect(ids(bounded.rows)).toEqual(['epoch-1-0', 'epoch-o-0']);
    expect(ids(whole).slice(0, bounded.rows.length)).toEqual(ids(bounded.rows));
    expect(bounded.newestStart).toBe(Date.parse('2026-09-13T06:30:00.000Z'));
    expect(bounded.later).toEqual([
      { leaderEpoch: 'epoch-2', startedAt: Date.parse('2026-09-14T06:00:00.000Z') },
      { leaderEpoch: 'epoch-3', startedAt: Date.parse('2026-09-14T06:00:00.000Z') },
    ]);
  });

  it('reads a chat no device has written yet as no records', () => {
    expect(mergeLogSegments([])).toEqual([]);
    expect(mergeLogSegments([segment('device-a', [])])).toEqual([]);
  });

  /* Exactly what a single log does: a torn tail is dropped, not thrown. */
  it('drops a torn tail in one segment without losing the others', () => {
    const torn = {
      deviceId: segmentDeviceIdSchema.parse('device-a'),
      bytes: encoder.encode(
        `${serializeLogEvent(record({ leaderEpoch: 'epoch-a', sequence: 0, recordedAt: '2026-09-13T06:00:00.000Z', text: 'a0' }))}{"ver`,
      ),
    };
    const whole = segment('device-b', [
      record({ leaderEpoch: 'epoch-b', sequence: 0, recordedAt: '2026-09-13T06:01:00.000Z', text: 'b0' }),
    ]);
    expect(ids(mergeLogSegments([torn, whole]))).toEqual(['epoch-a-0', 'epoch-b-0']);
  });
  // CL-A10, T7, I6 (S5 D5): the merge depends only on the set of rows.
  it('should merge identically under segment order and duplication', () => {
    const a = [
      record({ leaderEpoch: 'epoch-a', sequence: 0, recordedAt: '2026-09-13T06:00:10.000Z', text: 'a0' }),
      record({ leaderEpoch: 'epoch-c', sequence: 0, recordedAt: '2026-09-13T06:00:05.000Z', text: 'c0' }),
    ];
    const b = [record({ leaderEpoch: 'epoch-b', sequence: 0, recordedAt: '2026-09-13T06:00:07.000Z', text: 'b0' })];
    // Device b's copy of a's first term, with an earlier clock: the term's start is its earliest copy.
    const copied = [
      ...b,
      record({ leaderEpoch: 'epoch-a', sequence: 0, recordedAt: '2026-09-13T06:00:06.000Z', text: 'a0' }),
    ];
    const segments = [segment('device-a', a), segment('device-b', copied)];
    const merged = ids(mergeLogSegments(segments));
    const orders = [
      [segments[1]!, segments[0]!],
      [segments[0]!, segments[1]!, segments[0]!],
      [segments[1]!, segments[1]!, segments[0]!],
      [segment('device-b', b), segments[0]!, segments[1]!],
    ];

    for (const order of orders) {
      expect(ids(mergeLogSegments(order))).toEqual(merged);
    }
    expect(merged).toHaveLength(3);
  });

  it('should report a conflicting copy of one key', () => {
    const conflicts: unknown[] = [];
    const own = record({ leaderEpoch: 'epoch-a', sequence: 0, recordedAt: '2026-09-13T06:00:00.000Z', text: 'a0' });
    const other = record({ leaderEpoch: 'epoch-a', sequence: 0, recordedAt: '2026-09-13T06:00:00.000Z', text: 'zz' });

    const merged = mergeLogSegments([segment('device-b', [other]), segment('device-a', [own])], {
      onConflict: (conflict) => conflicts.push(conflict),
    });

    // The term's device is the smallest device id holding it; its copy is kept.
    expect(merged).toEqual([own]);
    expect(conflicts).toEqual([
      { key: { leaderEpoch: 'epoch-a', sequence: 0 }, keptDeviceId: 'device-a', droppedDeviceId: 'device-b' },
    ]);
  });

  // When the term's device holds no copy of a key, equal copies from two devices tie; the device id breaks it.
  it('should report the same kept device under any segment order', () => {
    const at = (sequence: number, text: string) =>
      record({ leaderEpoch: 'epoch-a', sequence, recordedAt: '2026-09-13T06:00:00.000Z', text });
    const segments = [
      segment('device-a', [at(0, 'a0')]),
      segment('device-c', [at(1, 'x')]),
      segment('device-b', [at(1, 'x')]),
      segment('device-d', [at(1, 'y')]),
    ];
    const reports = (ordered: typeof segments) => {
      const conflicts: unknown[] = [];
      mergeLogSegments(ordered, { onConflict: (conflict) => conflicts.push(conflict) });
      return conflicts;
    };

    expect(reports(segments)).toEqual([
      { key: { leaderEpoch: 'epoch-a', sequence: 1 }, keptDeviceId: 'device-b', droppedDeviceId: 'device-d' },
    ]);
    expect(reports(segments.toReversed())).toEqual(reports(segments));
  });
});
