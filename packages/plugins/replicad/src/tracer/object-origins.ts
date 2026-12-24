/**
 * Where each object of the library came from: the values that may have shaped it (charter W33, D27).
 *
 * A script can come by a library object with nobody watching: a pattern takes it out of another object, a callback is
 * handed it, module scope made it. What shaped such an object is unknown, and nothing seen later says it: neither what
 * it is asked, nor what it is given, nor a method that gives it back. So:
 *
 * 1. The first record of an object decides. It has an origin when the library gives it, or an operation makes it, from
 *    values that do not include it. In every other case its origin is unknown.
 * 2. An unknown origin stays unknown.
 * 3. A known origin only grows.
 *
 * `recordOrigin` is the only code that writes an origin, so the three hold for every caller.
 * `reachOf` gives every parameter to a value whose origin is unknown.
 *
 * @internal
 */
import { isKernelObject, isScalar } from '@taucad/scalar-core/tracer';

/** The values that may have shaped an object; `unknown` when the trace did not see where it came from. @internal */
export type Origin = 'unknown' | ReadonlySet<unknown>;

/** Origins by object. An object with no entry was never recorded: its origin is unknown as well. @internal */
export type Origins = ReadonlyMap<unknown, Origin>;

/** What a record says of an object. @internal */
export type OriginEvent =
  /** The library gave it, or an operation made it, from these values. */
  | 'given'
  /** It was asked, handed over or changed, with these values. */
  | 'used';

/** The origins of one trace, and the one way to write them. @internal */
export type OriginLedger = {
  readonly origins: Origins;
  /**
   * Record what one event says of an object.
   * @param object - An object of the library.
   * @param event - Whether the event says where the object came from.
   * @param from - The values it came from, or was used with. Arrays and plain objects are read now: a script may change them.
   */
  readonly recordOrigin: (object: unknown, event: OriginEvent, from: readonly unknown[]) => void;
};

/**
 * The scalars and objects in a value as it is now, through arrays and plain objects.
 * @param value - What a script gave the library, or was given.
 * @returns The parts, without the containers.
 * @internal
 */
export const partsOf = (value: unknown): readonly unknown[] => {
  const parts = new Set<unknown>();
  const seen = new Set<unknown>();
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const item = pending.pop();
    if (typeof item !== 'object' || item === null || seen.has(item)) {
      continue;
    }
    seen.add(item);
    const prototype = isScalar(item) ? undefined : (Object.getPrototypeOf(item) as unknown);
    if (Array.isArray(item) || prototype === Object.prototype || prototype === null) {
      for (const { value: held } of Object.values(Object.getOwnPropertyDescriptors(item)) as Array<{
        value?: unknown;
      }>) {
        pending.push(held);
      }
    } else {
      parts.add(item);
    }
  }
  return [...parts];
};

/**
 * Start the origins of a trace.
 * @returns An empty ledger.
 * @internal
 */
export const createOriginLedger = (): OriginLedger => {
  const origins = new Map<unknown, 'unknown' | Set<unknown>>();
  return {
    origins,
    recordOrigin(object, event, from) {
      const parts = partsOf(from);
      const origin = origins.get(object);
      if (origin === undefined) {
        const isKnown = event === 'given' && !parts.includes(object);
        origins.set(object, isKnown ? new Set(parts) : 'unknown');
      } else if (origin !== 'unknown') {
        for (const part of parts) {
          origin.add(part);
        }
      }
    },
  };
};

/**
 * The library's objects in a value.
 * @param value - An answer of the library, or what a script gave it.
 * @returns The objects, through arrays and plain objects.
 * @internal
 */
export const libraryObjectsIn = (value: unknown): readonly unknown[] =>
  partsOf(value).filter((part) => isKernelObject(part));
