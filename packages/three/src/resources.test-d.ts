import { expectTypeOf, test } from 'vitest';
import { createThreeResourceDisposer } from '#resources.js';

test('resources types', () => {
  expectTypeOf(createThreeResourceDisposer).returns.toEqualTypeOf<() => void>();
});
