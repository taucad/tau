import { describe, expect, it } from 'vitest';

// `it.fails` rows. Vitest flips an expected failure on each attempt, so under `retry: 1` the first row passes its first
// attempt and is not retried; the second is flipped to a failure on both attempts. Neither is a flake event.
describe('expected failures', () => {
  it.fails('fails every attempt, as expected', () => {
    expect(1).toBe(2);
  });

  it.fails('passes unexpectedly', () => {
    expect(1).toBe(1);
  });
});
