import { Globe, XCircle } from 'lucide-react';
import type { AdmittedToolPart } from '@taucad/chat/schemas/tool-part-admission';
import { toolName } from '@taucad/chat/constants';
import {
  ChatToolCard,
  ChatToolCardHeader,
  ChatToolCardIcon,
  ChatToolCardTitle,
  ChatToolCardContent,
} from '@taucad/chat-ui/components/chat-tool-card';
import { ChatToolDescription } from '@taucad/chat-ui/components/chat-tool-text';
import { ChatToolLabel } from '@taucad/chat-ui/components/chat-tool-label';
import { ChatToolError } from '#components/chat/chat-tool-error.js';
import { ExternalLink } from '@taucad/editor-ui/components/external-link';
import { WebFavicon } from '#routes/w.$workspace.$project/web-favicon.js';
import { displayAddress, registrableDomain, WebSourceLink } from '#routes/w.$workspace.$project/web-source-link.js';

/** The marker the gateway puts before a page it could not read, and the advice it puts after the reason. */
const failurePrefix = '[Extraction failed]';
const failureAdvice = 'Try a different source via web_search.';

/** Longest page title the card shows before it is cut. */
const titleLimit = 90;

/** One page as the card reads it: where it ended up after redirects, and its title or why it could not be read. */
export type BrowsedPage = {
  readonly url: string;
  readonly title?: string;
  readonly failure?: string;
};

/** The first heading in a page's text, which the gateway writes as a `#` line: the page's own title. */
const titleOf = (content: string): string | undefined => {
  const heading = content
    .split('\n', 40)
    .map((line) => line.trim())
    .find((line) => /^#{1,3} \S/u.test(line));
  if (heading === undefined) {
    return undefined;
  }
  const title = heading.replace(/^#+ /u, '').trim();
  return title.length > titleLimit ? `${title.slice(0, titleLimit - 1)}…` : title;
};

/**
 * The pages a `web_browser` call returned, read from its output rather than the URLs it asked for: each page's final
 * address, its title, or the reason it could not be read.
 *
 * @param output - The call's pages.
 * @returns The pages in order.
 */
export const browsedPagesOf = (
  output: ReadonlyArray<{ readonly url: string; readonly content: string }>,
): readonly BrowsedPage[] =>
  output.map(({ url, content }) => {
    if (content.startsWith(failurePrefix)) {
      const reason = content.slice(failurePrefix.length).replace(failureAdvice, '').trim().replace(/\.$/u, '');
      return { url, failure: reason === '' ? 'couldn’t read it' : reason };
    }
    const title = titleOf(content);
    return title === undefined ? { url } : { url, title };
  });

/** The gateway's words for a call where no page could be read, which lead its list of reasons. */
const noPagesPreamble = 'Could not extract content from the requested URLs:';

/**
 * A failed call's error text with the gateway's markers taken out, so its reason reads "HTTP 404 Not Found" rather
 * than "[Extraction failed] HTTP 404 Not Found. Try a different source via web_search.".
 *
 * @param errorText - The failed part's error text.
 * @returns The same failure, its message in plain words.
 */
export const plainBrowseFailure = (errorText: string): string => {
  const clean = (message: string): string =>
    message
      .replace(noPagesPreamble, '')
      .replaceAll(failurePrefix, '')
      .replaceAll(failureAdvice, '')
      .replaceAll(/\s+/gu, ' ')
      .trim();
  let envelope: unknown;
  try {
    envelope = JSON.parse(errorText);
  } catch {
    return clean(errorText) || errorText;
  }
  if (typeof envelope !== 'object' || envelope === null || !('message' in envelope)) {
    return errorText;
  }
  const { message } = envelope;
  return typeof message === 'string' ? JSON.stringify({ ...envelope, message: clean(message) || message }) : errorText;
};

/** Whether a URL still being written is whole enough to name: it parses, and its host has a dot and a TLD. */
const isWholeUrl = (url: string): boolean => {
  if (!URL.canParse(url)) {
    return false;
  }
  const labels = new URL(url).hostname.split('.');
  return labels.length >= 2 && (labels.at(-1)?.length ?? 0) >= 2;
};

function PendingCard({ domains }: { readonly domains: readonly string[] }): React.JSX.Element {
  return (
    <ChatToolCard variant='minimal' status='loading' isCollapsible={false}>
      <ChatToolCardHeader>
        <ChatToolCardIcon icon={Globe} />
        <ChatToolCardTitle>
          <ChatToolLabel verb='Reading'>
            <ChatToolDescription>{domains.length === 0 ? 'pages…' : `${domains.join(', ')}…`}</ChatToolDescription>
          </ChatToolLabel>
        </ChatToolCardTitle>
      </ChatToolCardHeader>
    </ChatToolCard>
  );
}

const pagesPhrase = (count: number): string => `${String(count)} ${count === 1 ? 'page' : 'pages'}`;

/** The settled card: how many pages were read, each by site and title, a failed one with its reason. */
function BrowsedCard({ pages }: { readonly pages: readonly BrowsedPage[] }): React.JSX.Element {
  const read = pages.filter((page) => page.failure === undefined);
  const failed = pages.length - read.length;
  const only = pages.length === 1 ? pages[0] : undefined;
  const onlyAddress = only === undefined ? undefined : (displayAddress(only.url) ?? only.url);
  const detail =
    only === undefined
      ? failed === 0
        ? pagesPhrase(pages.length)
        : `${String(read.length)} of ${pagesPhrase(pages.length)}`
      : (only.title ?? onlyAddress);
  /* One page whose header already says where it is has nothing more to show. */
  const hasBody = only === undefined || only.title !== undefined || only.failure !== undefined;
  const isAllFailed = read.length === 0;

  return (
    <ChatToolCard
      variant='minimal'
      status={isAllFailed ? 'error' : 'ready'}
      isDefaultOpen={false}
      isCollapsible={hasBody}
    >
      <ChatToolCardHeader>
        {isAllFailed ? (
          <ChatToolCardIcon icon={XCircle} tone='error' />
        ) : only === undefined ? (
          <ChatToolCardIcon icon={Globe} />
        ) : (
          <WebFavicon url={only.url} alt='' className='size-3 shrink-0 rounded-sm' />
        )}
        <ChatToolCardTitle>
          <ChatToolLabel verb={isAllFailed ? 'Couldn’t read' : 'Read'}>
            <ChatToolDescription>
              {hasBody ? (
                detail
              ) : (
                /* No disclosure holds this page's source row, so its address in the header is the link. */
                <ExternalLink href={only.url} arrowSize='xs' underline='hover'>
                  {detail}
                </ExternalLink>
              )}
            </ChatToolDescription>
          </ChatToolLabel>
        </ChatToolCardTitle>
      </ChatToolCardHeader>
      {hasBody ? (
        <ChatToolCardContent className='border-l-0'>
          <div className='border-l border-foreground/20 pl-4'>
            <div className='flex flex-col'>
              {pages.map((page, index) => (
                <WebSourceLink
                  // oxlint-disable-next-line react/no-array-index-key -- two asked URLs may redirect to one page.
                  key={`${page.url}-${String(index)}`}
                  url={page.url}
                  /* A single page's header already carries its title; its row says where it is. */
                  {...(page.title === undefined || only !== undefined ? {} : { title: page.title })}
                  {...(page.failure === undefined ? {} : { failure: page.failure })}
                />
              ))}
            </div>
          </div>
        </ChatToolCardContent>
      ) : undefined}
    </ChatToolCard>
  );
}

/**
 * The transcript's record of one `web_browser` call: how many of the pages it asked for it read, and each page by
 * site and title, a page it could not read with the reason.
 *
 * @param props - The tool part this message carries.
 * @param props.part - The `web_browser` invocation, in whatever state it is in.
 * @returns The card.
 */
export function ChatMessageToolWebBrowser({
  part,
}: {
  readonly part: AdmittedToolPart<typeof toolName.webBrowser>;
}): React.JSX.Element | undefined {
  switch (part.state) {
    case 'input-available':
    case 'input-streaming': {
      const urls = (part.input?.urls ?? []).filter((url): url is string => typeof url === 'string');
      /* While the input streams, the last URL may still be half typed. */
      const settled = part.state === 'input-streaming' ? urls.slice(0, -1) : urls;
      const domains = [
        ...new Set(settled.filter((url) => isWholeUrl(url)).flatMap((url) => registrableDomain(url) ?? [])),
      ];
      return <PendingCard domains={domains} />;
    }

    case 'output-available': {
      return <BrowsedCard pages={browsedPagesOf(part.output)} />;
    }

    case 'output-error': {
      const urls = (part.input?.urls ?? []).filter((url): url is string => typeof url === 'string');
      const domains = [...new Set(urls.flatMap((url) => registrableDomain(url) ?? []))];
      const action =
        urls.length > 1
          ? `open ${pagesPhrase(urls.length)}`
          : domains[0] === undefined
            ? 'open the page'
            : `open ${domains[0]}`;
      return (
        <ChatToolError errorText={plainBrowseFailure(part.errorText)} icon={Globe} noun='web visit' action={action} />
      );
    }

    case 'approval-requested':
    case 'approval-responded':
    case 'output-denied': {
      throw new Error(`Unexpected ${toolName.webBrowser} state: ${part.state}`);
    }
  }
}
