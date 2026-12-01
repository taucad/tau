/**
 * The hold on a copy made outside Tau (project identity blueprint OQ1, OQ12, OQ19, OQ20).
 *
 * A folder copied in the file manager carries its source's `.git`: its cloud remote and its record devices
 * (`.git/ops-devices.json`). The device detects such a byte copy by a record device it shares with a sibling, and from
 * that copy's first open the copy is **held**: it exchanges nothing with the cloud until the person chooses **Keep in
 * sync** or **Make a separate project**.
 *
 * The hold lives in the copy's own `.git` (OQ19), so every client that opens the copy afterwards respects it: a second
 * client on the same folder, the command-line host, and a browser whose device store was cleared. The step that
 * creates it runs once, before the copy's first write, and does three things together:
 *
 * 1. retires every current record device, so the copy and its source never push under one device (OQ12, I9);
 * 2. writes the hold record, naming the cloud remote it is about to remove; the rotation has just destroyed the
 *    evidence the hold was detected by, so the conclusion is written before the next step can be lost;
 * 3. removes the cloud remote.
 *
 * A crash between 1 and 2 leaves a copy with new devices and its remote: the next open, still owed the step, retires
 * again (extra retired ids stay this copy's own) and holds. A crash between 2 and 3 leaves the record with the remote:
 * any open removes it. The record is unversioned control plane, beside `ops-devices.json`, and only the step that
 * releases the hold (W9) deletes it.
 *
 * @module
 */

import { controlPlaneFiles, jsonRecord, readControlRecord, writeControlRecord } from '#control-plane-records.js';
import type { ControlPlaneFiles } from '#control-plane-records.js';
import type { RevisionFileSystem } from '#revision-effects.types.js';

/** Where a held copy's hold is recorded: control plane, never versioned, never pushed. @public */
export const cloudHoldPath = '.git/tau-cloud-hold.json';

/**
 * A held copy's record (OQ19).
 *
 * `remote` is the cloud remote the hold removed, which **Keep in sync** restores. A copy held before it had one (a
 * copy of a project that was not backed up) has none: the hold still refuses its first connection to the cloud,
 * which is the moment OQ1 rules for it.
 *
 * @public
 */
export type CloudHoldRecord = Readonly<{
  version: 1;
  remote?: Readonly<{ name: string; url: string }>;
}>;

/**
 * A copy's own record devices, current and retired, as every open reports them (OQ20): the device stores them on the
 * copy's row, so a sibling whose folder is away can still be compared with a new directory.
 *
 * @public
 */
export type OwnRecordDevices = Readonly<{
  current: readonly string[];
  retired: readonly string[];
}>;

/**
 * What one open of a working copy established about it, told to its host once the copy's opening step settled.
 *
 * @public
 */
export type WorkingCopyOpened = Readonly<{
  /** The copy's own record devices after the open, rotation included. */
  recordDevices: OwnRecordDevices;
  /** Whether the copy's own `.git` holds a hold record: it is held from the cloud until the person chooses. */
  held: boolean;
}>;

const isHoldRecord = (value: unknown): value is CloudHoldRecord => {
  if (typeof value !== 'object' || value === null || Reflect.get(value, 'version') !== 1) {
    return false;
  }
  const remote: unknown = Reflect.get(value, 'remote');
  return (
    remote === undefined ||
    (typeof remote === 'object' &&
      remote !== null &&
      typeof Reflect.get(remote, 'name') === 'string' &&
      typeof Reflect.get(remote, 'url') === 'string')
  );
};

/**
 * Read a copy's hold record.
 *
 * A record this host cannot parse is still a hold: reading it as none would let the copy join the cloud, which a
 * wrong hold costs one click to undo and a wrong join cannot (OQ1).
 *
 * @param files - The copy's control-plane files.
 * @returns The record; `{ version: 1 }` for one that is there but unreadable; `undefined` when there is none.
 * @public
 */
export const readCloudHold = async (files: ControlPlaneFiles): Promise<CloudHoldRecord | undefined> => {
  const text = await readControlRecord(files, cloudHoldPath, { accepts: jsonRecord(() => true) });
  if (text === undefined) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(text);
    return isHoldRecord(parsed) ? parsed : { version: 1 };
  } catch {
    return { version: 1 };
  }
};

/**
 * Write a copy's hold record, whole, as every control-plane record is written.
 *
 * @param files - The copy's control-plane files.
 * @param record - The hold.
 * @public
 */
export const writeCloudHold = async (files: ControlPlaneFiles, record: CloudHoldRecord): Promise<void> => {
  await writeControlRecord(files, cloudHoldPath, `${JSON.stringify(record, undefined, 2)}\n`);
};

/**
 * Whether the copy a records filesystem belongs to is held from the cloud.
 *
 * @param records - The copy's records filesystem (its live checkout).
 * @returns `true` while its `.git` holds a hold record.
 * @public
 */
export const isCloudHeld = async (records: RevisionFileSystem): Promise<boolean> =>
  (await readCloudHold(controlPlaneFiles(records))) !== undefined;
