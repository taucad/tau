// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const rootLayoutSource = readFileSync(join(import.meta.dirname, 'root-layout.tsx'), 'utf8');

describe('root layout viewport', () => {
  /*
   * Tau detects the keyboard as a visual viewport shorter than the layout viewport; `resizes-content` would shrink
   * the layout viewport too and switch that off (Mobile UI Policy OP11 and OP52).
   */
  it('should draw under the insets and let the keyboard resize only the visual viewport', () => {
    const contents = [...rootLayoutSource.matchAll(/name='viewport'\s+content='([^']*)'/gu)].map(
      ([, content]) => content,
    );

    expect(contents).toStrictEqual([
      'width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-visual',
    ]);
  });
});
