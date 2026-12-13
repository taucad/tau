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
