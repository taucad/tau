// @vitest-environment node
/**
 * Differential test of what is drawn over a table against the Lean model `specs/lean/BrepTableLayers.lean`.
 *
 * The corpus is every state of the rule with every event, compared with the committed `specs/lean/corpus/base.trace`; the
 * TypeScript then answers every question, and its lines must equal the Lean goldens `base.expected`.
 * `viewer:formal:lean` regenerates the goldens and fails on stale ones, so this test needs no Lean. `FORMAL_UPDATE=1`
 * rewrites the trace, and `node tools/formal/src/cli.ts update packages/viewer` the goldens; the oracle's header is the
 * line-format reference.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { nextBrepTableLayers, noLayer } from '#graphics/three/materials/brep-table-layers.js';
import type { BrepTableLayerEvent } from '#graphics/three/materials/brep-table-layers.js';

const corpusFile = (extension: string): string =>
  fileURLToPath(new URL(`../../../../specs/lean/corpus/base.${extension}`, import.meta.url));
const isUpdating = process.env['FORMAL_UPDATE'] === '1';

const events = ['pose', 'rest', 'refused', 'ended', 'replaced', 'step:1', 'step:2', 'step:3'];

const trace = [
  'T states-and-events',
  ...[-1, 0, 1, 2].flatMap((shown) =>
    ['0 0', '0 1', '1 0', '1 1'].flatMap((flags) => events.map((event) => `L ${shown} ${flags} ${event}`)),
  ),
];

const eventOf = (text: string): BrepTableLayerEvent => {
  const [type, step] = text.split(':');
  return type === 'step' ? { type, step: Number(step) } : { type: type as 'pose' };
};

const answer = (line: string): string => {
  const [command, shown, isNew, isPosed, event] = line.split(' ');
  if (command !== 'L') {
    return line;
  }
  const { layers, clear, draw } = nextBrepTableLayers(
    { shown: Number(shown), isNew: isNew === '1', isPosed: isPosed === '1' },
    eventOf(event!),
  );
  return `L ${layers.shown} ${Number(layers.isNew)} ${Number(layers.isPosed)} ${clear ?? noLayer} ${draw ?? noLayer}`;
};

describe('what is drawn over a table (Lean goldens)', () => {
  it('should ask what the committed corpus asks', () => {
    if (isUpdating) {
      writeFileSync(corpusFile('trace'), `${trace.join('\n')}\n`);
    }
    expect(readFileSync(corpusFile('trace'), 'utf8')).toBe(`${trace.join('\n')}\n`);
  });

  it.skipIf(isUpdating)('should answer as the model does', () => {
    const goldens = readFileSync(corpusFile('expected'), 'utf8').trimEnd().split('\n');
    expect(trace.map((line) => answer(line))).toEqual(goldens);
  });
});
