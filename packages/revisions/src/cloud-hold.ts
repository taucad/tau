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
 * creates it runs once, before the copy's first write:
 *
 * 1. writes the hold record, marked `completing`, naming the cloud remote it is about to remove: the conclusion is
 *    on disk before the rotation destroys the evidence it was drawn from;
 * 2. drops every linked-checkout record the copy inherited, leaving every tree where it is (OQ6, I14);
 * 3. retires every current record device, so the copy and its source never push under one device (OQ12, I9);
 * 4. removes the cloud remote, and rewrites the record without `completing`.
 *
 * A crash anywhere after 1 leaves a `completing` record, and the next open in any client finishes the step: a repeated
 * retirement only adds ids this copy already owns. The record is unversioned control plane, beside `ops-devices.json`,
 * and only the person's choice deletes it: **Keep in sync** restores the remote it names, when that remote is the
 * project's own cloud repository, and **Make a separate project** first rewrites it naming the project the copy becomes
 * (`separated`), so the first open under that project deletes it (W9).
 *
 * **Two clients of one shared folder** (two browser profiles, or a browser beside a native host) each hold their own
 * lock, and the browser has no exclusive create or compare-and-set to exclude the other. The step is therefore made
 * convergent instead of exclusive: every write only adds a hold (none but the choice removes one), a client re-reads the
 * record before it writes one and keeps the remote any record names, and the device file keeps every device any client
 * recorded (`#ops-ref.js`). Whatever the interleaving, the copy ends held, its inherited devices retired and every
 * device a client wrote under its own (I9, I13).
 *
 * @module
 */

import type { RecordDeviceId } from '@taucad/project-core/record-device-id';
import { controlPlaneFiles, jsonRecord, readControlRecord, writeControlRecord } from '#control-plane-records.js';
import type { ControlPlaneFiles } from '#control-plane-records.js';
import type { RevisionFileSystem } from '#revision-effects.types.js';
import { RevisionPortError } from '#revision-port.js';
import type { RevisionPort } from '#revision-port.js';
import { remoteKindOf } from '#remotes.js';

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
  /** The first-open step that wrote it has not finished: the next open finishes it. */
  completing?: true;
  /**
   * **Make a separate project** is under way and names the project the copy becomes: the first open under that
   * project deletes the record, and an open under any other keeps the copy held, with no remote to restore.
   */
  separated?: string;
  /**
   * Set by {@link readCloudHold}, never written: a record is there and this host cannot parse it. It is still a hold,
   * and **Keep in sync** restores only this project's own cloud address in its place (W9).
   */
  unreadable?: true;
}>;

/**
 * A copy's own record devices, current and retired, as every open reports them (OQ20): the device stores them on the
 * copy's row, so a sibling whose folder is away can still be compared with a new directory.
 *
 * @public
 */
export type OwnRecordDevices = Readonly<{
  current: readonly RecordDeviceId[];
  retired: readonly RecordDeviceId[];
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
  const completing: unknown = Reflect.get(value, 'completing');
  const separated: unknown = Reflect.get(value, 'separated');
  return (
    (completing === undefined || completing === true) &&
    /* A separation names a project id, which a retry writes as the copy's identity (W9 review). */
    (separated === undefined || (typeof separated === 'string' && /^proj_[\dA-Za-z]{21}$/u.test(separated))) &&
    (remote === undefined ||
      (typeof remote === 'object' &&
        remote !== null &&
        typeof Reflect.get(remote, 'name') === 'string' &&
        typeof Reflect.get(remote, 'url') === 'string'))
  );
};

/**
 * Parse a hold record's text, as every reader of it does: the revisions' own reads, and a library resuming a separation
 * from the record a crash left (W9 review), so neither takes a record the other refuses.
 *
 * @param text - The record's bytes as text.
 * @returns The record, or `{ version: 1, unreadable: true }` for one this host cannot parse.
 * @public
 */
export const parseCloudHold = (text: string): CloudHoldRecord => {
  try {
    const parsed: unknown = JSON.parse(text);
    return isHoldRecord(parsed) ? parsed : { version: 1, unreadable: true };
  } catch {
    return { version: 1, unreadable: true };
  }
};

/**
 * Read a copy's hold record.
 *
 * A record this host cannot parse is still a hold: reading it as none would let the copy join the cloud, which a
 * wrong hold costs one click to undo and a wrong join cannot (OQ1).
 *
 * @param files - The copy's control-plane files.
 * @returns The record; `{ version: 1, unreadable: true }` for one that is there but unreadable; `undefined` when
 *   there is none.
 * @public
 */
export const readCloudHold = async (files: ControlPlaneFiles): Promise<CloudHoldRecord | undefined> => {
  const text = await readControlRecord(files, cloudHoldPath, { accepts: jsonRecord(() => true) });
  return text === undefined ? undefined : parseCloudHold(text);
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
 * Delete a copy's hold record, and any whole `.writing` sibling a reader would answer from in its place: the person
 * chose (W9). The siblings go first, so a failure leaves the record itself, and every reader still sees a hold.
 *
 * @param files - The copy's control-plane files.
 * @public
 */
export const deleteCloudHold = async (files: ControlPlaneFiles): Promise<void> => {
  const name = cloudHoldPath.slice(cloudHoldPath.lastIndexOf('/') + 1);
  const entries = await files.readdir('.git');
  const siblings = entries.filter((entry) => entry.startsWith(`${name}.`) && entry.endsWith('.writing'));
  for (const path of [...siblings.map((entry) => `.git/${entry}`), cloudHoldPath]) {
    // oxlint-disable-next-line no-await-in-loop -- the few siblings, then the record.
    await files.unlink(path).catch((error: unknown) => {
      const { code, name: errorName } = (error ?? {}) as { code?: unknown; name?: unknown };
      if (code !== 'ENOENT' && errorName !== 'NotFoundError') {
        throw error;
      }
    });
  }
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

/**
 * Whether a hold record is on disk, by one read of the file: the check every call to the cloud makes before its
 * request. A record is only ever renamed into place whole, so a missing file is no hold.
 *
 * @param records - The copy's records filesystem (its live checkout).
 * @returns `true` while the copy's `.git` holds a hold record.
 * @public
 */
export const hasCloudHold = async (records: RevisionFileSystem): Promise<boolean> => {
  try {
    await controlPlaneFiles(records).readFile(cloudHoldPath, 'utf8');
    return true;
  } catch (error) {
    const { code, name } = (error ?? {}) as { code?: unknown; name?: unknown };
    if (code === 'ENOENT' || code === 'ENOTDIR' || name === 'NotFoundError') {
      return false;
    }
    throw error;
  }
};

/* A remote address as Git compares two: scheme and host case-folded, no trailing slash, `.git` optional. */
const comparableUrl = (url: string): string => {
  const trimmed = url
    .trim()
    .replace(/\/+$/u, '')
    .replace(/\.git$/u, '');
  try {
    const parsed = new URL(trimmed);
    return `${parsed.protocol}//${parsed.host.toLowerCase()}${parsed.pathname.replace(/\/+$/u, '')}`;
  } catch {
    return trimmed;
  }
};

/**
 * Whether two remote addresses name one repository.
 *
 * @param left - One address.
 * @param right - The other.
 * @returns `true` when they are the same repository's address.
 * @public
 */
export const sameRemoteUrl = (left: string, right: string): boolean => comparableUrl(left) === comparableUrl(right);

/**
 * The project a Tau Cloud repository address names (`/v1/git/<projectId>`, with or without the `.git` the Git API
 * also accepts), at any API address and under any remote name; `undefined` for an address that names none (W9).
 *
 * @param url - A remote's address.
 * @returns The project id it names.
 */
export const cloudProjectOf = (url: string | undefined): string | undefined =>
  url === undefined ? undefined : /\/v1\/git\/(proj_[\dA-Za-z]{21})(?:\.git)?\/?$/u.exec(url)?.[1];

/** What {@link guardCloudHold} asks of its host. @public */
export type CloudHoldGuard = Readonly<{
  /** Whether the copy is held now: its hold record, or a first-open step still owed. */
  held: () => Promise<boolean>;
  /** The project's cloud repository address, where the host knows it. */
  cloudUrl: () => string | undefined;
  /**
   * Whether an address is the copy's own project's cloud repository at any API address (`cloudProjectOf`), so a host
   * that cannot name the cloud's address now (safe mode) still knows its remote (W9 review).
   */
  ownCloudRepository?: (url: string) => boolean;
}>;

/* The one check: whether a remote is the cloud's, and the copy is held. */
const cloudRefusal = (
  port: RevisionPort,
  guard: CloudHoldGuard,
): ((remote: string | Readonly<{ name: string; url?: string }>) => Promise<void>) => {
  const cloudAddress = (url: string | undefined): boolean => {
    let cloud: string | undefined;
    try {
      cloud = guard.cloudUrl();
    } catch {
      /* A host that cannot name the project's cloud address names no call to it either. */
      cloud = undefined;
    }
    return (
      url !== undefined &&
      (guard.ownCloudRepository?.(url) === true || (cloud !== undefined && sameRemoteUrl(url, cloud)))
    );
  };
  const refusal = (): RevisionPortError =>
    new RevisionPortError(
      'CLOUD_HELD',
      'This copy was made outside Tau. Choose to keep it in sync or make it a separate project first.',
    );
  const refuse = async (remote: string | Readonly<{ name: string; url?: string }>): Promise<void> => {
    const name = typeof remote === 'string' ? remote : remote.name;
    const url = typeof remote === 'string' ? undefined : remote.url;
    if (remoteKindOf(name) === 'tau' || cloudAddress(url)) {
      if (await guard.held()) {
        throw refusal();
      }
      return;
    }
    /* Another name with no address: resolved through the store's own list, and only while the copy is held. */
    if (url !== undefined || !(await guard.held())) {
      return;
    }
    const remotes = await port.listRemotes();
    const recorded = remotes.find((candidate) => candidate.name === name);
    if (recorded !== undefined && (recorded.kind === 'tau' || cloudAddress(recorded.url))) {
      throw refusal();
    }
  };
  return refuse;
};

/*
 * A large-object transfer has no remote of its own: a host asks a remote it picks from the store's list (the first one
 * on the browser leg), so while the copy is held a transfer is refused whenever the store names the cloud at all. One
 * with no cloud remote left reaches none, and a held copy keeps filling from its own store and other remotes.
 */
const transferRefusal = (port: RevisionPort, guard: CloudHoldGuard): (() => Promise<void>) => {
  const refuse = cloudRefusal(port, guard);
  return async () => {
    if (!(await guard.held())) {
      return;
    }
    for (const remote of await port.listRemotes()) {
      // oxlint-disable-next-line no-await-in-loop -- a store names a handful of remotes; the first cloud one refuses.
      await refuse(remote);
    }
  };
};

/**
 * A port that refuses every call to the cloud while its copy is held (OQ1, OQ19, I13): a listing, a fetch, a push and
 * a write that records the cloud remote are refused `CLOUD_HELD` before any request. A remote is the cloud's when it
 * carries the reserved name, or its address is the project's cloud repository's (the host's address for it, or one
 * the guard's `ownCloudRepository` recognises), a named remote resolved through the store's own list. A large-object fetch, and a tree read that may fetch one (any but `largeObjects: 'local'`), are
 * refused while the store names the cloud remote.
 *
 * @param port - The copy's port.
 * @param guard - Whether it is held, and where its cloud repository is.
 * @returns The guarded port.
 * @public
 */
export const guardCloudHold = (port: RevisionPort, guard: CloudHoldGuard): RevisionPort => {
  const refuse = cloudRefusal(port, guard);
  const refuseTransfer = transferRefusal(port, guard);
  return Object.freeze({
    ...port,
    readTree: async (...args: Parameters<RevisionPort['readTree']>) => {
      if (args[1]?.largeObjects !== 'local') {
        await refuseTransfer();
      }
      return port.readTree(...args);
    },
    ...(port.fetchLargeObjects === undefined
      ? {}
      : {
          fetchLargeObjects: async (...args: Parameters<NonNullable<RevisionPort['fetchLargeObjects']>>) => {
            await refuseTransfer();
            return port.fetchLargeObjects!(...args);
          },
        }),
    listRemoteRefs: async (...args: Parameters<RevisionPort['listRemoteRefs']>) => {
      await refuse(args[0]);
      return port.listRemoteRefs(...args);
    },
    fetch: async (input: Parameters<RevisionPort['fetch']>[0]) => {
      await refuse(input.remote);
      return port.fetch(input);
    },
    push: async (input: Parameters<RevisionPort['push']>[0]) => {
      await refuse(input.remote);
      return port.push(input);
    },
    setRemote: async (input: Parameters<RevisionPort['setRemote']>[0]) => {
      await refuse(input);
      return port.setRemote(input);
    },
  });
};

/**
 * Refuse a remote the copy would record or reach while it is held, before anything else of the call happens.
 *
 * @param port - The guarded port's underlying store, for a named remote's address.
 * @param guard - The copy's guard.
 * @param remote - The remote.
 * @throws RevisionPortError `CLOUD_HELD` when it is the cloud and the copy is held.
 * @public
 */
export const refuseCloudWhileHeld = async (
  port: RevisionPort,
  guard: CloudHoldGuard,
  remote: Readonly<{ name: string; url?: string }>,
): Promise<void> => cloudRefusal(port, guard)(remote);
