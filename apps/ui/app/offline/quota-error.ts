/**
 * Whether a storage write failed on the origin's quota, shared by the service worker (`service-worker-routing.ts`,
 * `service-worker-store.ts`) and the page (`kernel-pack-store.ts`).
 *
 * Its own module, importing nothing, so a page module reaches it without pulling the worker's routing module into the
 * server or page graph (`scripts/check-server-output.mts`).
 */

/**
 * Whether an error is the origin's storage quota.
 *
 * @param error - The rejection of a cache or IndexedDB write.
 * @returns `true` for a quota error in any engine.
 */
export const isQuotaError = (error: unknown): boolean => {
  // A `DOMException` is not an `Error` instance in every engine.
  const name = typeof error === 'object' && error !== null ? (error as { name?: unknown }).name : undefined;
  return name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED';
};
