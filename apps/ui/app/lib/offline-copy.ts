/**
 * What Tau says when the page reads offline and something needs what it cannot reach: code that is not on this device
 * yet, or a part of Tau that needs the server (Progressive Loading Policy rule 19; offline PWA blueprint WP4). Each
 * surface reads its words here, so none tells an offline person to reload, which fetches nothing new.
 */

/** The title of every offline notice. */
export const offlineTitle = 'You’re offline';

/** Code the page needs did not load and the page reads offline now (`readCodeLoadFailureOutcome` reads `offline`). */
export const codeNotOnDeviceCopy: readonly [string, string] = [
  offlineTitle,
  'This part of Tau isn’t on this device yet. Go online, then try again.',
];

/** A part of Settings that reads or writes the server, in place of its controls while offline. */
export const settingsNeedConnectionCopy: readonly [string, string] = [
  offlineTitle,
  'These settings need a connection. Go online to change them.',
];

/** One setting that reads or writes the server, in its own description while offline. */
export const settingNeedsConnectionCopy: readonly [string, string] = [
  offlineTitle,
  'This setting needs a connection. Go online to change it.',
];

/** Buying credits needs the server: the Add credits dialog's line while offline. */
export const purchaseNeedsConnectionCopy: readonly [string, string] = [offlineTitle, 'Go online to buy credits.'];

/** The one action after code did not load offline: a new realm once the page is online (FP9: no retry in place). */
export const offlineRetryLabel = 'Try again';

/** A page that needs the server, opened offline: Tau's own notice in place of the browser's error page (Q4 A). */
export const pageNeedsConnectionCopy: readonly [string, string] = [
  offlineTitle,
  'This page needs a connection. Go online, then try again.',
];

/** The notice's way back into Tau: Home, which opens offline from the worker. */
export const offlineHomeLabel = 'Go to Home';

/**
 * Settings → Filesystem's "Make Tau available offline" row (offline PWA blueprint revision 6, OW4): its title, which
 * also names its switch and its settings catalogue entry.
 */
export const offlineAvailabilityTitle = 'Make Tau available offline';

/** The row's description, the same as its catalogue entry's. */
export const offlineAvailabilityDescription = 'Download all of Tau so it opens without a connection';

/** The row's status once the worker's whole record says the version is whole. */
export const offlineAvailableCopy = 'Available offline on this device';

/** The row's status while the version is not whole. */
export const offlineNotYetCopy = 'Not available offline yet';

/**
 * The row's status once the version is settled and Tau still opens offline (OW7): everything is stored except the files
 * this browser refused (a content blocker, a network filter).
 *
 * @param missing - How many files are missing.
 * @returns The line.
 */
export const offlineSettledCopy = (missing: number): string =>
  `Available offline, except ${String(missing)} ${missing === 1 ? 'file' : 'files'} this browser blocked`;

/** The row's status once the version is settled without a file Tau needs to open (OW7). */
export const offlineCannotOpenCopy = 'This browser can’t open Tau offline';

/** Why, under {@link offlineCannotOpenCopy}. */
export const offlineCannotOpenDetailCopy =
  'It blocked files Tau needs to start. A content blocker or network filter may be refusing them.';

/** Why the download waits under data saver until the person turns the switch on (OW7). */
export const offlineSaveDataCopy = 'Paused while your browser saves data. Turn this on to download anyway.';

/** Why the download stopped: the browser's storage for Tau is full (OW7). */
export const offlineQuotaCopy = 'Couldn’t download the rest: storage is full. Free up space on this device.';

/** Why the download waits: the rest would leave too little free storage for projects (OW7). */
export const offlineNoHeadroomCopy =
  'Couldn’t download the rest: not enough free storage. Free up space on this device.';

/**
 * The row's progress line while the version is not whole.
 *
 * @param left - The bytes still to download, formatted.
 * @returns The line.
 */
export const offlineBytesLeftCopy = (left: string): string => `${left} left to download`;

/** The row's progress bar's accessible name. */
export const offlineProgressLabel = 'Offline download progress';

/** Why the switch reads on and cannot be turned off without `Save-Data`: Tau downloads itself anyway. */
export const offlineAutomaticCopy = 'Your browser isn’t saving data, so Tau downloads itself for offline use.';

/** The row's status where no service worker can run (an unsupported browser, a private window, a dev build). */
export const offlineUnsupportedCopy = 'This browser can’t keep Tau offline';
