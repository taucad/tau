/**
 * Reconciling the device's working-copy rows against a discovery pass (project identity blueprint, Discovery
 * classification), as pure decisions the storage calls carry out.
 *
 * Discovery reports each directory with no status that depends on another directory (I1). For each identified
 * directory `D` carrying project id `P` in a completely scanned root, the library decides by the classification table:
 *
 * | Observation | Action |
 * | --- | --- |
 * | A row names `D` and holds `P` | None |
 * | A row names `D`, holds another id and is separating into `P` (W9) | None: the separation finishes it |
 * | A row names `D` and holds another id | Drop that row and its device state; register `D` |
 * | No row names `D`; one row for `P` names a vacant place in a complete root, `D` the only new copy of `P` | Re-point it |
 * | No row names `D`, any other case | Register a row, `origin: 'discovered'` |
 * | A row names a vacant place in a complete root, and nothing re-pointed it | Delete the row and its device state |
 * | A row's root is not completely scanned | Keep it; never re-point it; it still counts as held |
 * | A row's root is no longer a root (its workspace row is gone) | The move rule may re-point it; else delete it |
 *
 * The pass nominates and storage decides (fast-path W7 slot; index-contract review A1): the two rows that drop a row
 * take their vacancy from a `probe` of the row's own place for its own project id, never from the pass. A probe that
 * answers `held` or `unknown` keeps the row; `unknown` is never `absent`, and a failure is never `vacant`. Registration
 * and reconciliation write device rows only, never a project file (I4).
 *
 * @module
 */
import type { ProjectRootDiscoveryStatus } from '@taucad/filesystem';
import { remoteUrlsOf } from '@taucad/filesystem/git-config-remotes';
import type { WorkingCopyId } from '@taucad/project-core/project-id';
import type { CloudHeld, OwnRecordDevices, WorkingCopyRow } from '@taucad/files-ui/filesystem/working-copy-row';
import type { LibraryDiscoveryEntry } from '#types/library-discovery.types.js';

/** A directory the pass read whole, with the project id it carries. */
export type ValidEntry = Extract<LibraryDiscoveryEntry, { status: 'valid' }>;

/** What a probe of a row's own place read for the row's own project id (fast-path FW3). */
export type RowProbe = 'held' | 'vacant' | 'unknown';

/**
 * What a directory's `.git` says about where its bytes came from (F8, OQ19, OQ20): its own record devices, whether it
 * names a cloud repository, and whether it carries a hold record. `devices` is absent when it holds none.
 */
export type CopyEvidence = Readonly<{
  devices?: OwnRecordDevices;
  cloudRepository: boolean;
  held: boolean;
}>;

/** What a reconciliation reads. */
export type ReconcileInput = Readonly<{
  rows: readonly WorkingCopyRow[];
  /** The pass's entries, an unfinished operation's own directories already left out. */
  entries: readonly LibraryDiscoveryEntry[];
  /** Each root's status, by storage-root key. */
  /** Each scanned root's completeness by its key; an alias root is resolved by `rootKeyOf`, not listed here. */
  rootStatuses: ReadonlyMap<string, ProjectRootDiscoveryStatus['status']>;
  /** The workspace rows that exist: a webaccess row naming none is dangling. */
  knownWorkspaces: ReadonlySet<string>;
  /** Places an unfinished operation claims: their rows are left as they are. */
  quarantined: ReadonlySet<string>;
  /** The storage-root key a row names; `undefined` for a row no pass reads (a memory root). */
  rootKeyOf: (row: WorkingCopyRow) => string | undefined;
  /** The probe of each nominated row's place (`rowsToProbe`); a row with none counts as `unknown`. */
  probes: ReadonlyMap<WorkingCopyId, RowProbe>;
  /** Evidence read from new directories and rows' places, by place key; what was not read is absent. */
  evidence?: ReadonlyMap<string, CopyEvidence>;
}>;

/** Why a row and its device state go. */
export type DropReason = 'identity-changed' | 'gone' | 'dangling';

/** What a reconciliation decided. */
export type Reconciliation = Readonly<{
  /** Rows the pass found where they name, holding their id. */
  known: ReadonlyArray<Readonly<{ row: WorkingCopyRow; entry: ValidEntry }>>;
  /** Rows moved to the directory their copy now is in (a move or rename, flat-layout D8). */
  repoints: ReadonlyArray<Readonly<{ row: WorkingCopyRow; entry: ValidEntry }>>;
  /** New directories to register by the key rule, in place order. */
  registrations: ReadonlyArray<Readonly<{ entry: ValidEntry }>>;
  /** Rows to delete with their device state. */
  drops: ReadonlyArray<Readonly<{ row: WorkingCopyRow; reason: DropReason }>>;
  /** Directories neither listed nor registered this pass: their place is unproven, or a repair is offered. */
  blocked: readonly ValidEntry[];
}>;

/** The key a place is compared by: its root and its directory. */
export const placeKey = (storageRootKey: string, relativeDirectory: string): string =>
  `${storageRootKey}\u0000${relativeDirectory}`;

const entryPlace = (entry: LibraryDiscoveryEntry): string =>
  placeKey(entry.locator.storageRootKey, entry.locator.relativeDirectory);

/** The place a row names, or `undefined` for a row no pass reads. */
export const rowPlace = (input: Pick<ReconcileInput, 'rootKeyOf'>, row: WorkingCopyRow): string | undefined => {
  const root = input.rootKeyOf(row);
  return root === undefined ? undefined : placeKey(root, row.providerBasePath);
};

type RowState = 'known' | 'dangling' | 'unavailable' | 'unreadable' | 'quarantined' | 'nominated';

const isDangling = (input: ReconcileInput, row: WorkingCopyRow): boolean =>
  row.backend === 'webaccess' && !input.knownWorkspaces.has(row.workspaceId);

/** Where a row stands before any probe. */
const stateOf = (
  input: ReconcileInput,
  row: WorkingCopyRow,
  entries: ReadonlyMap<string, LibraryDiscoveryEntry>,
): RowState => {
  if (isDangling(input, row)) {
    return 'dangling';
  }
  const root = input.rootKeyOf(row);
  if (root === undefined) {
    return 'unavailable';
  }
  const place = placeKey(root, row.providerBasePath);
  const entry = entries.get(place);
  /* The pass read the row's own directory holding its id: it is there, however its root reported (table row 1). */
  /* A row whose separation is under way holds its copy under either id: the identity write may have landed (W9). */
  if (
    entry !== undefined &&
    'projectId' in entry &&
    (entry.projectId === row.projectId || entry.projectId === row.separating?.projectId)
  ) {
    return entry.status === 'valid' ? 'known' : 'unreadable';
  }
  if (input.rootStatuses.get(root) !== 'complete') {
    return 'unavailable';
  }
  if (entry !== undefined && !('projectId' in entry)) {
    /* A project merely unreadable this pass keeps its row. */
    return 'unreadable';
  }
  return input.quarantined.has(place) ? 'quarantined' : 'nominated';
};

const entriesByPlace = (entries: readonly LibraryDiscoveryEntry[]): ReadonlyMap<string, LibraryDiscoveryEntry> =>
  new Map(entries.map((entry) => [entryPlace(entry), entry] as const));

/**
 * The rows whose place in a complete root does not show their own id: the only rows a probe is asked about.
 *
 * @param input - The rows and the pass.
 * @returns The rows to probe.
 */
export const rowsToProbe = (input: Omit<ReconcileInput, 'probes'>): WorkingCopyRow[] => {
  const entries = entriesByPlace(input.entries);
  const withProbes = { ...input, probes: new Map() };
  return input.rows.filter((row) => stateOf(withProbes, row, entries) === 'nominated');
};

const sharesDevice = (devices: OwnRecordDevices | undefined, current: readonly string[]): boolean =>
  devices !== undefined &&
  current.some((device) => devices.current.includes(device) || devices.retired.includes(device));

/**
 * Pair rows whose place went vacant with the new directories of their project (the move rule, OQ23): one with one, or
 * by the record devices stored on each row against those a new directory holds, which travel with a directory as its
 * project id does. A pair must be unique both ways; what still ties is left unpaired.
 */
const pairMoves = (
  movable: readonly WorkingCopyRow[],
  fresh: readonly ValidEntry[],
  evidence: ReadonlyMap<string, CopyEvidence> | undefined,
): Map<WorkingCopyRow, ValidEntry> => {
  const pairs = new Map<WorkingCopyRow, ValidEntry>();
  if (movable.length === 1 && fresh.length === 1) {
    pairs.set(movable[0]!, fresh[0]!);
    return pairs;
  }
  const currentOf = (entry: ValidEntry): readonly string[] => evidence?.get(entryPlace(entry))?.devices?.current ?? [];
  for (const row of movable) {
    const matches = fresh.filter((entry) => sharesDevice(row.recordDevices, currentOf(entry)));
    if (matches.length !== 1) {
      continue;
    }
    const [entry] = matches as [ValidEntry];
    const rivals = movable.filter((other) => sharesDevice(other.recordDevices, currentOf(entry)));
    if (rivals.length === 1) {
      pairs.set(row, entry);
    }
  }
  return pairs;
};

/**
 * Decide a pass's reconciliation by the classification table.
 *
 * @param input - The rows, the pass, the probes of nominated rows and any evidence read.
 * @returns What to keep, re-point, register, drop and hold back.
 */
export const reconcileWorkingCopies = (input: ReconcileInput): Reconciliation => {
  const entries = entriesByPlace(input.entries);
  const known: Array<{ row: WorkingCopyRow; entry: ValidEntry }> = [];
  const drops: Array<{ row: WorkingCopyRow; reason: DropReason }> = [];
  const movable: WorkingCopyRow[] = [];
  /* Places a kept row still names: a new directory there is neither registered nor listed this pass. */
  const heldPlaces = new Set<string>();
  const unavailable: WorkingCopyRow[] = [];
  for (const row of input.rows) {
    const state = stateOf(input, row, entries);
    const place = rowPlace(input, row);
    switch (state) {
      case 'known': {
        known.push({ row, entry: entries.get(place!) as ValidEntry });
        break;
      }
      case 'dangling': {
        movable.push(row);
        break;
      }
      case 'nominated': {
        if (input.probes.get(row.workingCopyId) !== 'vacant') {
          heldPlaces.add(place!);
        } else if (entries.has(place!)) {
          drops.push({ row, reason: 'identity-changed' });
        } else {
          movable.push(row);
        }
        break;
      }
      case 'unavailable': {
        /* Kept and still held: a directory the pass saw at its place is never a second row's. */
        unavailable.push(row);
        if (place !== undefined) {
          heldPlaces.add(place);
        }
        break;
      }
      default: {
        if (place !== undefined) {
          heldPlaces.add(place);
        }
      }
    }
  }
  const named = new Set(known.map(({ entry }) => entryPlace(entry)));
  const blocked: ValidEntry[] = [];
  const fresh: ValidEntry[] = [];
  for (const entry of input.entries) {
    if (entry.status !== 'valid' || named.has(entryPlace(entry))) {
      continue;
    }
    if (heldPlaces.has(entryPlace(entry))) {
      blocked.push(entry);
      continue;
    }
    /* A duplicated workspace row (audit row 12): a row of this id names the same directory in a known workspace that
     * is away, so this is most likely that folder admitted again. It is held back for the binding repair, as the
     * `route-blocked` status did, instead of registering a second row. */
    const repairable =
      entry.locator.backend === 'webaccess' &&
      unavailable.some(
        (row) =>
          row.projectId === entry.projectId &&
          row.backend === 'webaccess' &&
          row.providerBasePath === entry.locator.relativeDirectory,
      );
    if (repairable) {
      blocked.push(entry);
      continue;
    }
    fresh.push(entry);
  }
  const repoints: Array<{ row: WorkingCopyRow; entry: ValidEntry }> = [];
  const paired = new Set<ValidEntry>();
  const deferred = new Set<WorkingCopyRow>();
  const { evidence } = input;
  for (const projectId of new Set(movable.map((row) => row.projectId))) {
    const rows = movable.filter((row) => row.projectId === projectId);
    const candidates = fresh.filter((entry) => entry.projectId === projectId);
    /* Devices pair a move only when every candidate's were read: one that could not be read may be the moved copy
     * itself, so the group waits for a later pass, its rows and device state kept and its directories held back
     * (unknown is never absent). The one-with-one move needs no devices. */
    if (
      evidence !== undefined &&
      !(rows.length === 1 && candidates.length === 1) &&
      rows.some((row) => row.recordDevices !== undefined) &&
      candidates.some((entry) => !evidence.has(entryPlace(entry)))
    ) {
      for (const row of rows) {
        deferred.add(row);
      }
      blocked.push(...candidates);
      continue;
    }
    for (const [row, entry] of pairMoves(rows, candidates, evidence)) {
      repoints.push({ row, entry });
      paired.add(entry);
    }
  }
  const repointed = new Set(repoints.map(({ row }) => row));
  for (const row of movable) {
    if (!repointed.has(row) && !deferred.has(row)) {
      drops.push({ row, reason: isDangling(input, row) ? 'dangling' : 'gone' });
    }
  }
  const held = new Set(blocked);
  return {
    known,
    repoints,
    registrations: fresh.filter((entry) => !paired.has(entry) && !held.has(entry)).map((entry) => ({ entry })),
    drops,
    blocked,
  };
};

/**
 * Whether a new working copy is a byte copy of a sibling, and so held from the cloud (F8, OQ1, OQ20). It is when one of
 * its current record devices is among a sibling's own, current or retired (a backup taken before the live copy's device
 * was retired still matches); when it carries a hold record (a copy of a held copy is held); and, ruled by the operator,
 * when it names a cloud repository and the comparison cannot be made because one side has no devices. Evidence that
 * could not be read holds: a wrong hold costs one click, a wrong join cannot be undone outside History.
 *
 * @param candidate - The new directory's evidence; `undefined` when it could not be read.
 * @param siblings - Each other copy's own devices on this device; `undefined` for one with none known.
 * @returns The hold to record, or `undefined` for a copy that joins as any clone does.
 */
export const detectByteCopy = (
  candidate: CopyEvidence | undefined,
  siblings: ReadonlyArray<OwnRecordDevices | undefined>,
): CloudHeld | undefined => {
  if (siblings.length === 0) {
    return undefined;
  }
  if (candidate === undefined) {
    return { devices: [] };
  }
  const current = candidate.devices?.current ?? [];
  if (candidate.held || siblings.some((devices) => sharesDevice(devices, current))) {
    return { devices: [...current] };
  }
  const uncomparable =
    current.length === 0 ||
    siblings.some((devices) => devices === undefined || devices.current.length + devices.retired.length === 0);
  return uncomparable && candidate.cloudRepository ? { devices: [...current] } : undefined;
};

/** The control-plane files byte-copy detection reads, under a copy's directory; none is versioned or pushed. */
export const copyEvidenceFiles = {
  /** Each actor form's record device, and the retired ones (`@taucad/revisions` ops log). */
  devices: '.git/ops-devices.json',
  /** The copy's git config, whose remotes say whether it names a cloud repository (OQ19). */
  config: '.git/config',
  /** A held copy's hold record (`@taucad/revisions` cloud hold). */
  hold: '.git/tau-cloud-hold.json',
} as const;

const recordDevicePattern = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/u;

const recordDeviceIds = (value: unknown): string[] =>
  (Array.isArray(value) ? value : typeof value === 'object' && value !== null ? Object.values(value) : []).filter(
    (id): id is string => typeof id === 'string' && recordDevicePattern.test(id),
  );

/**
 * Read a directory's byte-copy evidence (F8): its own record devices, whether a remote names this project's cloud
 * repository (`/v1/git/<projectId>.git`), and whether a hold record is there.
 *
 * @param read - Reads one control-plane file under the directory: its text, `undefined` when the file is not there,
 *   and a throw for any other failure.
 * @param projectId - The project the directory carries.
 * @returns The evidence; `undefined` when a file was there but could not be read or parsed, which holds.
 */
export const readCopyEvidence = async (
  read: (path: string) => Promise<string | undefined>,
  projectId: string,
): Promise<CopyEvidence | undefined> => {
  let texts: Array<string | undefined>;
  try {
    texts = await Promise.all([
      read(copyEvidenceFiles.devices),
      read(copyEvidenceFiles.config),
      read(copyEvidenceFiles.hold),
    ]);
  } catch {
    return undefined;
  }
  const [devicesText, configText, holdText] = texts;
  let devices: OwnRecordDevices | undefined;
  if (devicesText !== undefined) {
    let stored: unknown;
    try {
      stored = JSON.parse(devicesText);
    } catch {
      return undefined;
    }
    if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) {
      return undefined;
    }
    const current = recordDeviceIds(Reflect.get(stored, 'devices'));
    const retired = recordDeviceIds(Reflect.get(stored, 'retired'));
    devices = current.length + retired.length === 0 ? undefined : { current, retired };
  }
  const cloudPath = `/v1/git/${encodeURIComponent(projectId)}`;
  const cloudRepository = remoteUrlsOf(configText ?? '').some((url) =>
    url
      .replace(/\/+$/u, '')
      .replace(/\.git$/u, '')
      .endsWith(cloudPath),
  );
  return { ...(devices === undefined ? {} : { devices }), cloudRepository, held: holdsFrom(holdText, projectId) };
};

/**
 * Whether a hold record's text holds the directory from the cloud: any record does, one that cannot be parsed included,
 * except one naming a separation into the very project the directory now carries (W9). That record is a separation
 * whose identity write landed; the copy's next open deletes it, and until then it is no evidence of a byte copy.
 */
const holdsFrom = (holdText: string | undefined, projectId: string): boolean => {
  if (holdText === undefined) {
    return false;
  }
  try {
    const record: unknown = JSON.parse(holdText);
    return !(
      typeof record === 'object' &&
      record !== null &&
      Reflect.get(record, 'separated') === projectId &&
      Reflect.get(record, 'completing') !== true
    );
  } catch {
    return true;
  }
};

/* ------------------------------------------------------------------------------------------------------------------ */
/*
 * The copied folder a held copy is in, for the choice a person makes once for the whole folder (project identity W9,
 * OQ1 option B: "for a whole folder that was copied, W9 offers the choice once for the folder").
 *
 * The workspace layer gives a copied folder a new workspace id when it is connected (reconnect blueprint I2), but it
 * keeps no durable record that the workspace is a copy: `minted` is answered once and never stored, and a new folder is
 * minted the same way. So a folder is recognised by what it holds: a connected workspace, or a folder picked on the
 * desktop, holding at least two held copies. Home and the browser's own stores are never a copied folder.
 *
 * A copy is held when its row still carries the byte-copy hold it was registered with (it has not opened here), or
 * when its own `.git` holds a hold record. Evidence that cannot be read is not counted: the choice is recorded only for
 * copies known to be held, and each copy applies it only while its open finds it held.
 */

/**
 * The folder a row's directory is in, as the once-per-folder choice names it: a connected workspace by its id, or a
 * picked desktop folder by its path.
 *
 * @param row - The row.
 * @returns The folder's key; `undefined` for Home and the browser's own stores.
 */
export const copiedFolderKey = (row: WorkingCopyRow): string | undefined => {
  if (row.backend === 'webaccess') {
    return `webaccess\u0000${row.workspaceId}`;
  }
  return row.backend === 'node' && row.path !== undefined ? `node\u0000${row.path}` : undefined;
};

/**
 * The held copies in the folder of one held copy: that copy first, then every other copy in the same folder that is
 * held. A row a separation is under way on is not offered the choice again.
 *
 * @param rows - Every working-copy row.
 * @param own - The held copy the person is choosing for; the caller knows it is held.
 * @param readEvidence - Reads a copy's own `.git` evidence; `undefined` when it could not be read.
 * @returns The keys, `own` first; empty when `own` is in no copied folder.
 */
export const heldCopiesInFolder = async (
  rows: readonly WorkingCopyRow[],
  own: WorkingCopyId,
  readEvidence: (row: WorkingCopyRow) => Promise<CopyEvidence | undefined>,
): Promise<WorkingCopyId[]> => {
  const self = rows.find((row) => row.workingCopyId === own);
  const folder = self === undefined ? undefined : copiedFolderKey(self);
  if (folder === undefined) {
    return [];
  }
  const others = rows.filter(
    (row) => row.workingCopyId !== own && row.separating === undefined && copiedFolderKey(row) === folder,
  );
  const held = await Promise.all(
    others.map(async (row) => {
      if (row.cloudHeld !== undefined) {
        return true;
      }
      const evidence = await readEvidence(row);
      return evidence?.held === true;
    }),
  );
  return [own, ...others.filter((_, index) => held[index]).map((row) => row.workingCopyId)];
};
