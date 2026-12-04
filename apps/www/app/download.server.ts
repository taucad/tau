import { channels } from '#www/downloads.js';
import { probeFile, readAptSources, readInstallerCatalog } from '#www/installer-catalog.js';
import type { DownloadChannelState, Fetcher } from '#www/installer-catalog.js';

/**
 * The channel a request is for. Staging and production are two aliases of one www Netlify site, which the app's edge
 * function proxies (`MARKETING_ORIGIN` in tau-cloud): `staging--…` serves taucad.dev, `prod--…` serves tau.new.
 * @param url - The URL the www server received.
 * @returns The download channel.
 */
export const channelOf = (url: URL): keyof typeof channels =>
  url.hostname.startsWith('staging--') || url.hostname === 'taucad.dev' ? 'staging' : 'production';

/** How long one read serves later requests; the CDN keeps the page 600 s on top of this. */
const cacheMilliseconds = 60_000;
/** The page waits this long for the downloads origin before it renders the failure state. */
const timeoutMilliseconds = 3000;
const cache = new Map<string, { at: number; value: Promise<DownloadChannelState> }>();

const read = async (
  channel: keyof typeof channels,
  isEnabled: boolean,
  fetcher: Fetcher,
): Promise<DownloadChannelState> => {
  const signal = AbortSignal.timeout(timeoutMilliseconds);
  const { origin, sources } = channels[channel];
  const [catalog, hasIntelDmg, aptSources] = await Promise.all([
    isEnabled
      ? readInstallerCatalog(channel, signal, fetcher).catch((): 'failed' => 'failed')
      : Promise.resolve<'off'>('off'),
    probeFile(`${origin}/latest/Tau-macos-x64.dmg`, signal, fetcher),
    isEnabled
      ? readAptSources(`${origin}/apt/${sources}`, signal, fetcher)
      : Promise.resolve({ published: false, fingerprint: undefined }),
  ]);
  return {
    channel,
    catalog,
    hasIntelDmg,
    hasAptSources: aptSources.published,
    aptFingerprint: aptSources.fingerprint,
  };
};

/**
 * Read the channel's catalog and the files the page depends on, with a short in-memory cache. A failure is cached
 * like an answer, so a down origin is asked at most once a minute per server instance.
 * @param options - The channel, whether the deploy reads the catalog, and the fetch to use.
 * @param options.channel - The download channel.
 * @param options.isEnabled - `WWW_INSTALLER_CATALOG`.
 * @param options.fetcher - The fetch to use; tests pass their own.
 * @param options.now - The clock; tests pass their own.
 * @returns What the page renders on first paint.
 */
export const readDownloadChannel = async ({
  channel,
  isEnabled,
  fetcher = fetch,
  now = Date.now(),
}: {
  channel: keyof typeof channels;
  isEnabled: boolean;
  fetcher?: Fetcher;
  now?: number;
}): Promise<DownloadChannelState> => {
  const key = `${channel}:${isEnabled}`;
  const hit = cache.get(key);
  if (hit && now - hit.at < cacheMilliseconds) {
    return hit.value;
  }
  const value = read(channel, isEnabled, fetcher);
  cache.set(key, { at: now, value });
  return value;
};

/** Forget every cached read; for tests. */
export const clearDownloadChannelCache = (): void => {
  cache.clear();
};
