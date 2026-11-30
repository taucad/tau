import { describe, expect, it } from 'vitest';

let attempts = 0;

// An `it.fails` row whose body passes its first attempt and fails its second. Vitest flips each attempt, so the first
// is a failure ("Expect test to fail") and the retry is a pass: a pass and a failure on the same inputs, which is a
// flake event like any other retried pass.
describe('expected failure that flakes', () => {
  it.fails('passes once, then fails', () => {
    attempts += 1;
    expect(attempts).toBe(1);
  });
});
