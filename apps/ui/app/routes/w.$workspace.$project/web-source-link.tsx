import { XCircle } from 'lucide-react';
import { ExternalLink } from '@taucad/editor-ui/components/external-link';
import { WebFavicon } from '#routes/w.$workspace.$project/web-favicon.js';

/** Second-level labels under a two-letter country code that a site registers beneath (`co.uk`, `com.au`). */
const publicSecondLevels: ReadonlySet<string> = new Set([
  'ac',
  'co',
  'com',
  'edu',
  'go',
  'gov',
  'ne',
  'net',
  'or',
  'org',
]);

/**
 * The site a link belongs to, as a person names it: the registrable domain with its top-level domain, without `www.`
 * or other subdomains (`help.prusa3d.com` reads `prusa3d.com`, `www.bbc.co.uk` reads `bbc.co.uk`).
 *
 * @param url - A full URL.
 * @returns The domain, or `undefined` for text that is not a URL yet.
 */
export const registrableDomain = (url: string): string | undefined => {
  if (!URL.canParse(url)) {
    return undefined;
  }
  const host = new URL(url).hostname.toLowerCase().replace(/^www\./u, '');
  const labels = host.split('.').filter((label) => label !== '');
  if (labels.length <= 2 || labels.every((label) => /^\d+$/u.test(label))) {
    return host;
  }
  const topLevel = labels.at(-1)!;
  const secondLevel = labels.at(-2)!;
  const take = topLevel.length === 2 && publicSecondLevels.has(secondLevel) ? 3 : 2;
  return labels.slice(-take).join('.');
};

/** Longest path a source row shows before it is cut. */
const pathLimit = 60;

/**
 * A link's host and path without its scheme, `www.`, query or trailing slash: `help.prusa3d.com/article/inserts`.
 *
 * @param url - A full URL.
 * @returns The readable address, bounded; `undefined` for text that is not a URL.
 */
export const displayAddress = (url: string): string | undefined => {
  if (!URL.canParse(url)) {
    return undefined;
  }
  const parsed = new URL(url);
  const host = parsed.hostname.replace(/^www\./u, '');
  let path = parsed.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    /* A malformed escape reads as written. */
  }
  path = path.replace(/\/$/u, '');
  const address = `${host}${path}`;
  return address.length > pathLimit ? `${address.slice(0, pathLimit - 1)}…` : address;
};

/**
 * One web source: its site's icon and name, then its title or, without one, its address; or why it could not be read.
 *
 * @param props - The source.
 * @param props.url - Where the source is.
 * @param props.title - The source's title, when known.
 * @param props.failure - Why the page could not be read, when it could not.
 * @returns The row.
 */
export function WebSourceLink({
  url,
  title,
  failure,
}: {
  readonly url: string;
  readonly title?: string;
  readonly failure?: string;
}): React.JSX.Element {
  const domain = registrableDomain(url) ?? url;
  const address = displayAddress(url);
  /* An address on the site itself reads as its path beside the site's name, never the name twice. */
  const place = address?.startsWith(`${domain}/`) ? address.slice(domain.length) : address;
  const detail = failure ?? title ?? (place === domain ? undefined : place);

  return (
    <ExternalLink
      href={url}
      arrowSize='xs'
      tone='muted'
      underline='hover'
      className='flex w-full min-w-0 items-center gap-2 py-0.5 text-xs'
    >
      {failure === undefined ? (
        <WebFavicon url={url} alt={domain} />
      ) : (
        <XCircle className='size-3.5 shrink-0 text-feature' aria-hidden />
      )}
      <span className='shrink-0 font-medium'>{domain}</span>
      {detail === undefined ? undefined : (
        <>
          <span className='text-muted-foreground/50'>-</span>
          <span className='min-w-0 truncate'>
            {failure === undefined ? undefined : <span className='sr-only'>Couldn’t read: </span>}
            {detail}
          </span>
        </>
      )}
    </ExternalLink>
  );
}
