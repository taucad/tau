import { desktopDownloadLabel, detectArchitecture, detectDesktopPlatform } from '#www/downloads.js';
import type { PlatformId } from '#www/downloads.js';

/**
 * Name the visitor's system on the calls to action that lead to the download page (home and pricing). The download
 * page itself renders the visitor's view from `downloadView`.
 */
export const initializeHostDownload = (): void => {
  const hostPlatform = detectDesktopPlatform(navigator);
  if (!hostPlatform) {
    return;
  }
  for (const link of document.querySelectorAll('[data-host-download="page"]')) {
    if (link instanceof HTMLElement) {
      link.innerHTML = desktopDownloadLabel(hostPlatform);
    }
  }
};

/**
 * Who is visiting, from browser hints only; nothing is stored or sent.
 * @param browser - The navigator.
 * @returns The visitor's platform (Intel and Apple silicon Macs alike are `mac`) and CPU family when the browser says.
 */
export const detectVisitor = async (
  browser: Parameters<typeof detectDesktopPlatform>[0] & Parameters<typeof detectArchitecture>[0],
): Promise<{
  host: PlatformId | undefined;
  architecture: 'arm' | 'x86' | undefined;
}> => {
  const platform = detectDesktopPlatform(browser);
  const host = platform === 'macIntel' ? 'mac' : platform;
  return {
    host,
    architecture: host === 'mac' ? await detectArchitecture(browser) : undefined,
  };
};

/**
 * Open the platform section a link or the address names. The fragment names the section's content, which a current
 * browser reveals on its own; this opens the enclosing `details` where it does not, and on in-page clicks.
 * @param signal - The page lifetime.
 * @returns Nothing to clean up beyond the signal; returned for symmetry with the page's other initializers.
 */
export const openLinkedSection = (signal: AbortSignal): (() => void) => {
  const open = (fragment: string): boolean => {
    const target = fragment ? document.querySelector(`#${CSS.escape(fragment)}`) : null;
    const section = target?.closest('details');
    if (!section) {
      return false;
    }
    section.open = true;
    section.scrollIntoView({ block: 'start' });
    return true;
  };
  try {
    open(decodeURIComponent(location.hash.slice(1)));
  } catch {
    // A malformed fragment such as `#%` names no section.
  }
  document.addEventListener(
    'click',
    (event) => {
      const link = event.target instanceof Element ? event.target.closest('a[href^="#"]') : null;
      const fragment = link?.getAttribute('href')?.slice(1) ?? '';
      if (link && open(fragment)) {
        event.preventDefault();
        history.replaceState(history.state, '', `#${fragment}`);
      }
    },
    { signal },
  );
  return () => undefined;
};
