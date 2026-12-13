import * as React from 'react';

const coarsePointerQuery = '(pointer: coarse)';

const subscribeCoarsePointer = (onChange: () => void): (() => void) => {
  if (typeof globalThis.matchMedia !== 'function') {
    return () => undefined;
  }
  const query = globalThis.matchMedia(coarsePointerQuery);
  query.addEventListener('change', onChange);
  return () => {
    query.removeEventListener('change', onChange);
  };
};
/**
 * Read once whether the primary pointer is a finger, outside React.
 *
 * @internal
 * @returns `true` under a coarse primary pointer; `false` where `matchMedia` is missing.
 */
export const readCoarsePointer = (): boolean =>
  typeof globalThis.matchMedia === 'function' && globalThis.matchMedia(coarsePointerQuery).matches;
const readNoCoarsePointer = (): boolean => false;

/**
 * Whether the primary pointer is a finger. A list under a finger opens with no highlighted row (re-review sN5).
 *
 * @internal
 * @returns `true` under a coarse primary pointer; `false` on the server.
 */
export function useIsCoarsePointer(): boolean {
  return React.useSyncExternalStore(subscribeCoarsePointer, readCoarsePointer, readNoCoarsePointer);
}
