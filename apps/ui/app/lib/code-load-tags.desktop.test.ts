import { describe, expect, it } from 'vitest';
import { readCodeLoadWorkerTags, readCodeLoadWorkerTagsNow } from '#lib/code-load-tags.desktop.js';

describe('desktop code-load tags', () => {
  it('should report an uncontrolled page with an unknown version even when a container has a controller', async () => {
    const container = { controller: { postMessage: (): void => undefined } };
    // eslint-disable-next-line @typescript-eslint/naming-convention -- A Sentry tag name, filtered on by operators.
    const expected = { controlled: 'false', version_whole: 'unknown' };
    expect(readCodeLoadWorkerTagsNow(container)).toEqual(expected);
    await expect(readCodeLoadWorkerTags({ container, buildId: 7 })).resolves.toEqual(expected);
  });
});
