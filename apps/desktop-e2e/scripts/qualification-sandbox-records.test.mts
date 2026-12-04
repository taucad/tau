/** Purpose: Prove the first candidate's Set up records are read across log rotation and judged in their order. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
/* oxlint-disable no-restricted-imports -- Test the owning record seam. */
import { judgeWindowsSandboxSetUp, readWindowsSandboxRecords } from './qualification-sandbox-records.mjs';
import type { WindowsSandboxRecord } from './qualification-sandbox-records.mjs';
/* oxlint-enable no-restricted-imports */

const line = (at: string, event: string, detail: Record<string, unknown>): string =>
  `${at} ${event === 'sandbox.refusal' ? 'ERROR' : 'INFO'} ${event} ${JSON.stringify(detail)}`;
const migrate = { state: 'needs-repair', reason: 'migrate: the sandbox was set up by an earlier Tau' };
const record = (event: string, detail: Record<string, unknown>): WindowsSandboxRecord => ({
  at: '2026-12-04T09:00:00.000Z',
  event,
  detail,
});
let directory: string | undefined;
afterEach(async () => {
  if (directory) {
    await rm(directory, { recursive: true, force: true });
  }
});

test('reads the records of this launch from the rotated log and its replacement', async () => {
  directory = await mkdtemp(join(tmpdir(), 'tau-sandbox-records-'));
  // The replacement is shorter than the byte offset the route took in the rotated file: an offset would skip it.
  await writeFile(
    join(directory, 'desktop.1.log'),
    [
      line('2026-12-04T08:59:00.000Z', 'sandbox.state', { state: 'ready' }),
      'x'.repeat(4096),
      line('2026-12-04T09:00:01.000Z', 'sandbox.refusal', migrate),
    ].join('\n'),
  );
  await writeFile(
    join(directory, 'desktop.log'),
    [
      line('2026-12-04T09:00:02.000Z', 'windows-sandbox.set-up', { status: 'started', state: 'needs-repair' }),
      line('2026-12-04T09:00:03.000Z', 'kernel.stderr', { chunk: 'x' }),
      line('2026-12-04T09:00:40.000Z', 'windows-sandbox.set-up', { status: 'set-up' }),
    ].join('\n'),
  );
  const records = await readWindowsSandboxRecords(directory, '2026-12-04T09:00:00.000Z');
  expect(records.map((entry) => [entry.event, entry.detail['status'] ?? entry.detail['state']])).toEqual([
    ['sandbox.refusal', 'needs-repair'],
    ['windows-sandbox.set-up', 'started'],
    ['windows-sandbox.set-up', 'set-up'],
  ]);
  expect(judgeWindowsSandboxSetUp(records)).toBe('converted');
});

test('reads an unrotated log alone', async () => {
  directory = await mkdtemp(join(tmpdir(), 'tau-sandbox-records-'));
  await writeFile(join(directory, 'desktop.log'), line('2026-12-04T09:00:01.000Z', 'sandbox.state', migrate));
  expect(await readWindowsSandboxRecords(directory, '2026-12-04T09:00:00.000Z')).toHaveLength(1);
});

test('waits while the action has only started', () => {
  expect(
    judgeWindowsSandboxSetUp([
      record('sandbox.state', migrate),
      record('windows-sandbox.set-up', { status: 'started', state: 'needs-repair' }),
    ]),
  ).toBe('pending');
});

test('requires the migrate reading before the action starts', () => {
  expect(() =>
    judgeWindowsSandboxSetUp([
      record('windows-sandbox.set-up', { status: 'started', state: 'needs-repair' }),
      record('windows-sandbox.set-up', { status: 'set-up' }),
      record('sandbox.state', migrate),
    ]),
  ).toThrow(/did not convert the v1 install in one click/u);
});

test('refuses a cancelled or repeated action', () => {
  expect(() =>
    judgeWindowsSandboxSetUp([
      record('sandbox.refusal', migrate),
      record('windows-sandbox.set-up', { status: 'started', state: 'needs-repair' }),
      record('windows-sandbox.set-up', { status: 'cancelled' }),
    ]),
  ).toThrow(/one click/u);
  expect(() =>
    judgeWindowsSandboxSetUp([
      record('sandbox.refusal', migrate),
      record('windows-sandbox.set-up', { status: 'started', state: 'needs-repair' }),
      record('windows-sandbox.set-up', { status: 'set-up' }),
      record('windows-sandbox.set-up', { status: 'set-up' }),
    ]),
  ).toThrow(/one click/u);
});
