import { useState } from 'react';

/**
 * The last defined `value`: the live one while it is defined, then the one before it went `undefined`.
 *
 * A dialog that takes `open` from a target and renders its text from `useRetained(target)` keeps its words while it
 * closes, instead of rendering a blank name for the frames it animates out.
 */
export function useRetained<T extends NonNullable<unknown>>(value: T | undefined): T | undefined {
  const [retained, setRetained] = useState(value);
  if (value !== undefined && !Object.is(value, retained)) {
    /* Adjusting state during render (React's "storing information from previous renders"): no extra commit. */
    setRetained(value);
  }
  return value ?? retained;
}
