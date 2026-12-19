type MarketingEvent = {
  event: string;

  event_id: string;
  page: string;
  placement?: string;
  campaign?: string;
  returning?: boolean;
};
type EventInput = {
  name: unknown;
  page: unknown;
  placement?: unknown;
  campaign?: unknown;
  returning?: unknown;
  eventId: unknown;
};
/** Keep all analytics payloads enumerated. Never serialize location or DOM text. */
export const allowedPages = new Set([
  '/',
  '/product/',
  '/vision/',
  '/pricing/',
  '/download/',
  '/blog/',
  '/privacy/',
  '/contact/',
  '/use-cases/',
  '/use-cases/prototyping/',
  '/use-cases/engineering/',
  '/use-cases/learning/',
]);
export const campaignCodes = new Set(['launch', 'blog', 'github', 'docs']);

/** Every `data-placement` the templates emit; the site tests hold the two in step. */
export const ctaPlacements = new Set([
  'header',
  'primary',
  'hero',
  'hero-agent',
  'hero-starter',
  'hero-download',
  'project',
  'ways-browser',
  'ways-agent',
  'ways-desktop',
  'product',
  'closing',
  'download',
  'download-web',
  'pricing-free',
  'pricing-pro',
]);

/**
 * Keep optional event properties within the first-party contract.
 * @internal
 * @param input - Untrusted caller values.
 */
export const sanitizeEvent: (input: EventInput) => MarketingEvent | undefined = ({
  name,
  page,
  placement,
  campaign,
  returning,
  eventId,
}): MarketingEvent | undefined => {
  if (
    typeof name !== 'string' ||
    typeof page !== 'string' ||
    !['marketing_page_view', 'marketing_cta_click', 'marketing_download_click'].includes(name) ||
    !allowedPages.has(page)
  ) {
    return undefined;
  }
  if (typeof eventId !== 'string' || !/^[a-f\d-]{36}$/u.test(eventId)) {
    return undefined;
  }
  return {
    event: name,
    // eslint-disable-next-line @typescript-eslint/naming-convention -- Preserve the external environment, browser or wire-contract field name.
    event_id: eventId,
    page,
    ...(typeof placement === 'string' && ctaPlacements.has(placement) ? { placement } : {}),
    ...(typeof campaign === 'string' && campaignCodes.has(campaign) ? { campaign } : {}),
    ...(typeof returning === 'boolean' ? { returning } : {}),
  };
};
