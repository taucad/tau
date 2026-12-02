import { describe, expect, it } from 'vitest';

// An `it.fails` row whose body fails as expected: Vitest flips the attempt to a pass, so even under the CI retry it runs
// once and is no retried pass.
describe('one expected failure', () => {
  it.fails('fails every attempt, as expected', () => {
    expect(1).toBe(2);
  });
});
