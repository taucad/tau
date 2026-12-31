import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { buildParamsTypeBundle } from '#extract-params-types.js';

it('should hold the declarations that packages/params has now', () => {
  const checkedIn: unknown = JSON.parse(
    readFileSync(new URL('generated/params/params.bundled.json', import.meta.url), 'utf8'),
  );

  expect(checkedIn).toEqual(buildParamsTypeBundle());
});
