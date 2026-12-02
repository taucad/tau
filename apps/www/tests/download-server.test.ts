import { afterEach, describe, expect, it } from 'vitest';
import { channelOf, clearDownloadChannelCache, readDownloadChannel } from '#app/download.server.js';
import { projection } from '#www/download-catalog.fixture.js';
import type { Fetcher } from '#www/installer-catalog.js';

/** A downloads origin that answers each URL with a status, or a body for the catalog. */
const origin = (answers: Record<string, number | unknown>) => {
  const asked: string[] = [];
  const fetcher: Fetcher = async (url, init) => {
    asked.push(`${init.method ?? 'GET'} ${url}`);
    const answer = answers[url] ?? 404;
    if (typeof answer === 'number') {
      return new Response(undefined, { status: answer });
    }
    return new Response(typeof answer === 'string' ? answer : JSON.stringify(answer), { status: 200 });
  };
  return { asked, fetcher };
};

describe('download page server read', () => {
  afterEach(() => {
    clearDownloadChannelCache();
  });

  it('tells the channel from the www alias the edge function proxies', () => {
    expect(channelOf(new URL('https://staging--taucad-marketing-review.netlify.app/download/'))).toBe('staging');
    expect(channelOf(new URL('https://prod--taucad-marketing-review.netlify.app/download/'))).toBe('production');
    expect(channelOf(new URL('http://127.0.0.1:4173/download/'))).toBe('production');
  });

  it('reads the catalog, the Intel DMG and the APT source file at the URLs the page names', async () => {
    const { asked, fetcher } = origin({
      'https://downloads.tau.new/latest/installers.json': projection(),
      'https://downloads.tau.new/latest/Tau-macos-x64.dmg': 200,
      'https://downloads.tau.new/apt/tau.sources': 404,
    });
    const state = await readDownloadChannel({ channel: 'production', isEnabled: true, fetcher, now: 0 });
    expect(asked.sort()).toEqual([
      'GET https://downloads.tau.new/apt/tau.sources',
      'GET https://downloads.tau.new/latest/installers.json',
      'HEAD https://downloads.tau.new/latest/Tau-macos-x64.dmg',
    ]);
    expect(state).toMatchObject({ channel: 'production', hasIntelDmg: true, hasAptSources: false });
    expect(typeof state.catalog === 'string' ? state.catalog : state.catalog.map(({ platform }) => platform)).toEqual([
      'mac',
      'macIntel',
      'windows',
      'linux',
      'linuxPortable',
    ]);
  });

  it('prints the APT commands only once the staging source file answers', async () => {
    const { fetcher } = origin({ 'https://downloads.taucad.dev/apt/tau-staging.sources': 'Types: deb\n' });
    const state = await readDownloadChannel({ channel: 'staging', isEnabled: true, fetcher, now: 0 });
    expect(state).toMatchObject({
      catalog: 'failed',
      hasIntelDmg: false,
      hasAptSources: true,
      aptFingerprint: undefined,
    });
  });

  it("reads the key fingerprint from the source file's comment line (#3034)", async () => {
    const fingerprint = '0123456789ABCDEF0123456789ABCDEF01234567';
    const { fetcher } = origin({
      'https://downloads.taucad.dev/apt/tau-staging.sources': [
        `# Tau staging APT repository. Signed-By holds its public key, primary fingerprint ${fingerprint}.`,
        'Types: deb',
        'URIs: https://downloads.taucad.dev/apt',
      ].join('\n'),
    });
    const state = await readDownloadChannel({ channel: 'staging', isEnabled: true, fetcher, now: 0 });
    expect(state).toMatchObject({ hasAptSources: true, aptFingerprint: fingerprint });
  });

  it('takes only a 200 within the size limit as the published source file', async () => {
    const answers = async (sources: () => Response): Promise<boolean> => {
      const state = await readDownloadChannel({
        channel: 'staging',
        isEnabled: true,
        fetcher: async (url) =>
          url.endsWith('/apt/tau-staging.sources') ? sources() : new Response(undefined, { status: 404 }),
        now: 0,
      });
      clearDownloadChannelCache();
      return state.hasAptSources;
    };
    expect(await answers(() => new Response('Types: deb\n'))).toBe(true);
    expect(await answers(() => new Response(undefined, { status: 204 }))).toBe(false);
    expect(await answers(() => new Response(`Types: deb\n${'#'.repeat(70_000)}`))).toBe(false);
  });

  it('reads nothing but the Intel DMG while the catalog is switched off', async () => {
    const { asked, fetcher } = origin({});
    const state = await readDownloadChannel({ channel: 'production', isEnabled: false, fetcher, now: 0 });
    expect(state).toEqual({
      channel: 'production',
      catalog: 'off',
      hasIntelDmg: false,
      hasAptSources: false,
      aptFingerprint: undefined,
    });
    expect(asked).toEqual(['HEAD https://downloads.tau.new/latest/Tau-macos-x64.dmg']);
  });

  it('serves one read for a minute, then asks again', async () => {
    const { asked, fetcher } = origin({});
    await readDownloadChannel({ channel: 'production', isEnabled: true, fetcher, now: 0 });
    await readDownloadChannel({ channel: 'production', isEnabled: true, fetcher, now: 59_000 });
    expect(asked).toHaveLength(3);
    await readDownloadChannel({ channel: 'production', isEnabled: true, fetcher, now: 61_000 });
    expect(asked).toHaveLength(6);
  });

  it('renders the failure state when the origin cannot be reached', async () => {
    const fetcher: Fetcher = async () => {
      throw new TypeError('fetch failed');
    };
    expect(await readDownloadChannel({ channel: 'production', isEnabled: true, fetcher, now: 0 })).toEqual({
      channel: 'production',
      catalog: 'failed',
      hasIntelDmg: undefined,
      hasAptSources: false,
      aptFingerprint: undefined,
    });
  });
});
