/** Windows sandbox charter W7b: read and judge the app's own records of the first candidate's one click on Set up. */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

/** One Windows sandbox record from the app log: a state reading, a refusal, or the Set up action's progress. */
export type WindowsSandboxRecord = Readonly<{ at: string; event: string; detail: Readonly<Record<string, unknown>> }>;

const recordLine = /^(\S+) [A-Z]+ (sandbox\.state|sandbox\.refusal|windows-sandbox\.set-up) (\{.*\})$/u;

/**
 * The Windows sandbox records the app logged at or after `since`, in log order. The app renames `desktop.log` to
 * `desktop.1.log` over 5 MiB (`apps/desktop/src/main/diagnostics.ts`), so a byte offset can belong to either file;
 * each line's own timestamp cannot, so both files are read, the rotated one first.
 *
 * @param logs - The profile's `logs` directory.
 * @param since - An ISO time on this host's clock, taken before the launch whose records are wanted.
 * @returns The records, oldest first.
 */
export const readWindowsSandboxRecords = async (logs: string, since: string): Promise<WindowsSandboxRecord[]> => {
  const texts = await Promise.all(
    ['desktop.1.log', 'desktop.log'].map(async (name) =>
      readFile(join(logs, name), 'utf8').catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          return '';
        }
        throw error;
      }),
    ),
  );
  return texts
    .join('\n')
    .split('\n')
    .flatMap((line) => {
      const match = recordLine.exec(line);
      if (!match?.[1] || !match[2] || !match[3] || match[1] < since) {
        return [];
      }
      return [{ at: match[1], event: match[2], detail: z.record(z.string(), z.unknown()).parse(JSON.parse(match[3])) }];
    });
};

/**
 * Judge the records of one click on Set up after an update that found a v1 sandbox: before the action starts, the app
 * read the sandbox as `needs-repair` for "migrate"; then the action logged exactly `started`, in that state, and
 * `set-up`.
 *
 * @param records - {@link readWindowsSandboxRecords} since the stage's launch.
 * @returns `pending` while the action has not settled, `converted` once it has as it must.
 * @throws {Error} When the action settled any other way, or the migrate reading did not come before it.
 */
export const judgeWindowsSandboxSetUp = (records: readonly WindowsSandboxRecord[]): 'pending' | 'converted' => {
  const isAction = (record: WindowsSandboxRecord): boolean => record.event === 'windows-sandbox.set-up';
  const actions = records.filter((record) => isAction(record));
  if (!actions.some((record) => record.detail['status'] !== undefined && record.detail['status'] !== 'started')) {
    return 'pending';
  }
  const before = records.slice(
    0,
    records.findIndex((record) => isAction(record)),
  );
  if (
    !before.some(
      (record) => record.detail['state'] === 'needs-repair' && String(record.detail['reason']).startsWith('migrate'),
    ) ||
    actions.length !== 2 ||
    actions[0]?.detail['status'] !== 'started' ||
    actions[0].detail['state'] !== 'needs-repair' ||
    actions[1]?.detail['status'] !== 'set-up'
  ) {
    throw new Error(
      `Set up Tau's sandbox did not convert the v1 install in one click: ${JSON.stringify(records).slice(0, 4000)}`,
    );
  }
  return 'converted';
};
