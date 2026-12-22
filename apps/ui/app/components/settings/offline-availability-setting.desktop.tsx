/**
 * Desktop stand-in for `#components/settings/offline-availability-setting.js`. The desktop app boots from its packaged
 * files and registers no service worker, so Settings shows no offline row, and the renderer must not carry
 * `app/offline/` (`check-desktop-payload.mts`), which the web row reads.
 *
 * @returns Nothing.
 */
export function OfflineAvailabilitySetting(): undefined {
  return undefined;
}
