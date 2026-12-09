/**
 * The owner marker beside a linked checkout's tree, shared by the browser and native legs (project identity OQ6).
 *
 * A tree in a checkouts area shared by every working copy of a project carries `<tree>.owner.json`: the directory whose
 * registry it belongs to, that directory's record devices, and, when the tree was taken from a vacant owner, which one
 * (`claimedFrom`). The devices let a renamed owner take its tree back, and `claimedFrom` lets another copy that finds
 * the tree taken that way keep its own record rather than drop it. Each leg says what an owner is: a root-relative
 * directory in the browser, the repository's canonical path on disk.
 */

/** What a marker says; `owner` is `undefined` when the tree has no marker. */
export type CheckoutOwnerMarker = Readonly<{
  owner: string | undefined;
  devices: readonly string[];
  claimedFrom?: string;
}>;

/** The marker that stands for no marker at all: a tree written before markers. */
export const noOwnerMarker: CheckoutOwnerMarker = Object.freeze({ owner: undefined, devices: Object.freeze([]) });

/**
 * Where a tree's marker is: beside the tree, never inside it.
 *
 * @param tree - Where the tree is, in whatever namespace the leg uses.
 * @returns `<tree>.owner.json`.
 */
export const ownerMarkerPath = (tree: string): string => `${tree}.owner.json`;

/**
 * Read a marker's text.
 *
 * @param text - The marker file's contents.
 * @returns The marker, or `undefined` when it cannot be read, which is never taken for no marker.
 */
export const parseOwnerMarker = (text: string): CheckoutOwnerMarker | undefined => {
  try {
    const marker: unknown = JSON.parse(text);
    if (typeof marker !== 'object' || marker === null) {
      return undefined;
    }
    const owner: unknown = Reflect.get(marker, 'owner');
    const devices: unknown = Reflect.get(marker, 'devices');
    const claimedFrom: unknown = Reflect.get(marker, 'claimedFrom');
    if (typeof owner !== 'string') {
      return undefined;
    }
    return {
      /* A project at the storage root's own top is named `''`. */
      owner,
      devices: Array.isArray(devices) ? devices.filter((device): device is string => typeof device === 'string') : [],
      ...(typeof claimedFrom === 'string' ? { claimedFrom } : {}),
    };
  } catch {
    return undefined;
  }
};

/**
 * A marker's text.
 *
 * @param owner - The tree's owner.
 * @param marker - The owner's current record devices, and the vacant owner the tree was taken from, if any.
 * @returns The file's contents.
 */
export const ownerMarkerText = (
  owner: string,
  marker: Readonly<{ devices: readonly string[]; claimedFrom?: string | undefined }>,
): string => {
  const { devices, claimedFrom } = marker;
  return `${JSON.stringify({ version: 1, owner, devices, ...(claimedFrom === undefined ? {} : { claimedFrom }) })}\n`;
};

/**
 * A copy's current record devices, as its `.git/ops-devices.json` holds them: what a marker names.
 *
 * @param text - The file's contents.
 * @returns The devices, sorted; none when the file cannot be read.
 */
export const currentRecordDevicesIn = (text: string): readonly string[] => {
  try {
    const stored: unknown = JSON.parse(text);
    const devices: unknown = typeof stored === 'object' && stored !== null ? Reflect.get(stored, 'devices') : undefined;
    return typeof devices === 'object' && devices !== null
      ? Object.values(devices)
          .filter((device): device is string => typeof device === 'string')
          .toSorted()
      : [];
  } catch {
    return [];
  }
};

/**
 * Whether a copy may take a vacant owner's tree: it holds one of the record devices the marker names. Neither side
 * having a device is no match.
 *
 * @param marker - The tree's marker.
 * @param devices - The copy's current record devices.
 * @returns Whether they share a device.
 */
export const sharesRecordDevice = (marker: CheckoutOwnerMarker, devices: readonly string[]): boolean =>
  marker.devices.some((device) => devices.includes(device));
