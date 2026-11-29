import { data, useLoaderData } from 'react-router';
import type { LoaderFunctionArgs } from 'react-router';
import { catalogOff, DownloadContent } from '#www/download-page.js';
import type { DownloadChannelState } from '#www/installer-catalog.js';
import { MarketingPage } from '#app/marketing-page.js';
import { siteConfiguration } from '#app/config.server.js';
import { channelOf, readDownloadChannel } from '#app/download.server.js';
import { loader as loadMarketingPage } from '#app/route-loader.server.js';

/**
 * The marketing page's data, plus what the channel's downloads origin publishes (decision D6): the installer catalog,
 * whether the Intel beta DMG is there, and whether the APT source file is. Read with a short cache; a failure renders
 * the page's failure state.
 */
// oxlint-disable-next-line typescript/explicit-module-boundary-types -- React Router derives serialized route data from the loader.
export async function loader(args: LoaderFunctionArgs) {
  const page = loadMarketingPage(args);
  const downloads = await readDownloadChannel({
    channel: channelOf(args.url),
    isEnabled: siteConfiguration().installerCatalog,
  });
  return data({ ...page.data, downloads }, page.init ?? undefined);
}

/**
 * @param state - What the server read from the channel; without it, the catalog is switched off.
 * @returns The download page's content.
 */
export const content = (state: DownloadChannelState = catalogOff): React.JSX.Element => (
  <DownloadContent state={state} />
);

export default function Page(): React.JSX.Element {
  const { downloads } = useLoaderData<typeof loader>();
  return <MarketingPage>{content(downloads)}</MarketingPage>;
}
