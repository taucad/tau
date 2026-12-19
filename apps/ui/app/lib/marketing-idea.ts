/**
 * The marketing homepage's hand-off to Home's composer.
 *
 * The homepage (`apps/www`) has a composer of its own. Submitting it stores what the visitor typed in this origin's
 * `sessionStorage` and opens Home; the text never enters an address, a cookie or a request. Home reads it once, puts
 * it in its composer as an edit the visitor can change, and does not send it: the visitor presses Send.
 *
 * The two literals are one contract with `heroIdeaStorageKey` and `heroIdeaTextLimit` in
 * `apps/www/src/environment.ts` (and the literals the homepage's head script repeats in `apps/www/src/entry.ts`).
 * The apps do not import each other, so a test on each side pins the values.
 */
export const marketingIdeaStorageKey = 'tau-hero-idea';

/** The longest idea the homepage hands over, in characters. A longer stored value is not the homepage's. */
export const marketingIdeaTextLimit = 4000;

/**
 * Take the idea the marketing homepage left for Home's composer, at most once: the key is removed as it is read, so
 * a reload or a later visit to Home starts empty.
 * @returns The trimmed idea, or `undefined` when there is none, it is blank or over-long, or storage is blocked.
 */
export const takeMarketingIdea = (): string | undefined => {
  try {
    const stored = sessionStorage.getItem(marketingIdeaStorageKey) ?? undefined;
    if (stored === undefined) {
      return undefined;
    }
    sessionStorage.removeItem(marketingIdeaStorageKey);
    const idea = stored.trim();
    return idea === '' || idea.length > marketingIdeaTextLimit ? undefined : idea;
  } catch {
    // Blocked storage: Home opens with whatever its own draft holds.
    return undefined;
  }
};
