import { channels, createDesktopDownloadCatalog } from '#www/downloads.js';
import type { QualifiedDesktopDownload } from '#www/downloads.js';

/** What the download page needs from its channel's downloads origin, read by the server (decision D6). */
export type DownloadChannelState = {
  channel: keyof typeof channels;
  /** The admitted catalog, `'failed'` when it could not be read or admitted, `'off'` when this deploy reads none. */
  catalog: readonly QualifiedDesktopDownload[] | 'failed' | 'off';
  /** Whether the channel publishes the Intel beta DMG; `undefined` when the probe could not answer. */
  hasIntelDmg: boolean | undefined;
  /** Whether the channel publishes the signed APT source file the Linux commands fetch (release work P1). */
  hasAptSources: boolean;
  /** The APT key's primary fingerprint, read from the source file's comment line; `undefined` when it has none. */
  aptFingerprint: string | undefined;
};

/** The fetch this module calls; the server loader and the browser both pass the platform's own. */
export type Fetcher = (input: string, init: RequestInit) => Promise<Response>;

/**
 * Read and admit a channel's installer catalog: one bounded, same-URL, size-limited request. The www server reads it
 * for the first paint (decision D6); the browser reads it again only to retry.
 * @param channel - The channel serving the page.
 * @param signal - The request lifetime.
 * @param fetcher - The platform's fetch.
 * @returns The admitted installers; rejects when the catalog cannot be read or admitted.
 */
export const readInstallerCatalog = async (
  channel: keyof typeof channels,
  signal: AbortSignal,
  fetcher: Fetcher = fetch,
): Promise<readonly QualifiedDesktopDownload[]> => {
  const requestLifetime = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
  const url = `${channels[channel].origin}/latest/installers.json`;
  const response = await fetcher(url, { signal: requestLifetime, redirect: 'error', credentials: 'omit' });
  if (!response.ok || (response.url && response.url !== url)) {
    throw new Error(`Installer catalog returned ${response.status}`);
  }
  const reader = response.body?.getReader();
  if (!reader) {
    throw new Error('Installer catalog has no body');
  }
  let body = '';
  let bytes = 0;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  try {
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- Bound the single streamed catalog before parsing it.
      const chunk = await reader.read();
      if (chunk.done) {
        break;
      }
      bytes += chunk.value.byteLength;
      if (bytes > 65_536) {
        throw new Error('Installer catalog exceeds its size limit');
      }
      body += decoder.decode(chunk.value, { stream: true });
    }
    body += decoder.decode();
  } finally {
    await reader.cancel();
  }
  const catalog = createDesktopDownloadCatalog({ enabled: true, channel, qualification: JSON.parse(body) as unknown });
  if (requestLifetime.aborted || !catalog) {
    throw new Error('Installer catalog read was cancelled');
  }
  return catalog;
};

/**
 * Whether a channel publishes a file: the Intel beta DMG (until the catalog says so itself, release work P2) or the
 * APT source file the Linux commands fetch (release work P1).
 * @param href - The file.
 * @param signal - The request lifetime.
 * @param fetcher - The platform's fetch.
 * @returns `true` or `false` for an answer, `undefined` when the probe cannot complete: the page never guesses.
 */
export const probeFile = async (
  href: string,
  signal: AbortSignal,
  fetcher: Fetcher = fetch,
): Promise<boolean | undefined> => {
  try {
    const response = await fetcher(href, {
      method: 'HEAD',
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      redirect: 'error',
      credentials: 'omit',
    });
    if (response.status === 404) {
      return false;
    }
    return response.ok ? true : undefined;
  } catch {
    return undefined;
  }
};

/** The comment line `writeDesktopAptSources` puts first in the source file (apps/desktop/scripts/desktop-apt-publication.mts). */
const fingerprintPattern = /^# Tau (?:production|staging) APT repository\. .*primary fingerprint ([\dA-F]{40})\.$/mu;

/**
 * Read a channel's APT source file: whether it is published, and the signing key's primary fingerprint from its
 * comment line, so the page shows the fingerprint from the file the commands install rather than a copied value.
 * @param href - The source file.
 * @param signal - The request lifetime.
 * @param fetcher - The platform's fetch.
 * @returns `published` for a 200, with the fingerprint when the comment line holds one; `false` otherwise.
 */
export const readAptSources = async (
  href: string,
  signal: AbortSignal,
  fetcher: Fetcher = fetch,
): Promise<{ published: boolean; fingerprint: string | undefined }> => {
  try {
    const response = await fetcher(href, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      redirect: 'error',
      credentials: 'omit',
    });
    if (!response.ok) {
      return { published: false, fingerprint: undefined };
    }
    const text = await response.text();
    // A deb822 file with an armored public key is a few kilobytes; anything far larger is not the file.
    return {
      published: true,
      fingerprint: text.length <= 65_536 ? fingerprintPattern.exec(text)?.[1] : undefined,
    };
  } catch {
    return { published: false, fingerprint: undefined };
  }
};
