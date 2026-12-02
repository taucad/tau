/*
 * `LiveResume.tla` (chat reconnect charter D5 to D7, invariants I5 to I7) and the code it describes.
 *
 * The manifest ties the model to the code that holds its rules, by symbol where a file holds more: the launcher's
 * live fan-out (`createFanOut`), the per-subscriber conflation buffer, the page's live projection
 * (`projectAgentHostLiveEvent`) and its fold of an assistant row (`assistantChunks`, which folds a checkpoint row:
 * `FoldDurable`). Each is a reviewed source: a change to one adds a file under `LiveResume/reviews/`. W2 adds the
 * host's tail (`live-tail.ts`), W3 the relay module and W4 the page's filter (`live-anchor.ts`).
 *
 * The committed traces are the covering suites of two labelled graph exports, each with every rule on and the
 * checkpoint fold under programme control's ruling: `LiveResume` (`LiveResume.export.cfg`: one block of two units on
 * the writer's own worker, two subscriptions, losses and final rows) and `LiveResumeRelayGraph`
 * (`LiveResumeRelayGraph.export.cfg`: one block of one unit, one subscription on a relaying worker that may hear the
 * holder late, no change of holder, no fence). Neither holds a fence or a change of generation, which break D7 on a
 * relaying worker until W3's un-anchoring on `lt`; W3's and W4's rows for those are built from the named
 * counterexamples (`relay-fence-ShownIsPrefix`, `checkpoint-fold-ShownIsPrefix`). The rows that replay the traces
 * against the code land red first in the package that creates the code they run against: the host's late subscriber
 * in `packages/agent-host/src/launchers/live-resume.assumptions.test.ts` (W2), the relay's in the same file (W3), and
 * the page's filter here (W4). Until then this file checks, for each graph, that the traces are behaviours of it,
 * that they take every action it allows, and that none of them shows text the host did not produce.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { driftManifestProblems, hashFiles } from '@taucad/formal/drift';
import { canonicalJson, readSpecGraph, suiteBehaviours, walkPaths } from '@taucad/formal/graph';
import type { CoveringSuite } from '@taucad/formal/graph';

const specs = import.meta.dirname;
const workspace = path.resolve(specs, '../../../..');
const configs = readdirSync(specs)
  .filter(
    (file) => (file.startsWith('LiveResume.') || file.startsWith('LiveResumeRelayGraph.')) && file.endsWith('.cfg'),
  )
  .sort();

/** The text of `file` from `start` to the first `end` after it, hashed, so the manifest pins one symbol. */
const sliceHash = (file: string, start: string, end: string): string => {
  const text = readFileSync(path.join(workspace, file), 'utf8');
  const from = text.indexOf(start);
  const to = text.indexOf(end, from);
  if (from === -1 || to === -1) {
    throw new Error(`${file} no longer has the slice from ${JSON.stringify(start)}; update the LiveResume drift test`);
  }
  return createHash('sha256')
    .update(text.slice(from, to + end.length))
    .digest('hex');
};

const fanOut = 'packages/agent-host/src/launchers/agent-launcher.ts';
const projection = 'apps/libs/chat-ui/src/services/agent-host-event-projection.ts';

describe('LiveResume.tla implementation correspondence', () => {
  it('should require review of the model when the live fan-out, the conflater or the live projection changes', () => {
    expect(
      driftManifestProblems(path.join(specs, 'LiveResume/drift.json'), {
        alphabet: [],
        tables: hashFiles(specs, ['expected.json', ...configs]),
        // Acknowledged by a new file in reviews/ per change, so independent changes merge (FM-R13).
        reviewed: {
          // FoldDurable: the fold of a checkpoint row into a block the page streamed (charter C16, spec plan § 1).
          [`${projection}#assistantChunks`]: sliceHash(projection, 'const assistantChunks = (', '\n};\n'),
          // Subscribe and Publish: what a subscriber is sent, and from when.
          [`${fanOut}#createFanOut`]: sliceHash(fanOut, 'const createFanOut = ', '\n};\n'),
          // The conflation the model treats as transparent: offset-less deltas of one block merge, nothing else.
          ...hashFiles(workspace, ['packages/agent-host/src/launchers/live-conflater.ts']),
          // The rule Deliver applies behind the filter: an offset placed or dropped, an offset-less delta appended.
          [`${projection}#projectAgentHostLiveEvent`]: sliceHash(
            projection,
            'export const projectAgentHostLiveEvent = (',
            '\n};\n',
          ),
        },
        specs: hashFiles(specs, ['LiveResume.tla', 'LiveResumeRelayGraph.tla']),
      }),
    ).toEqual([]);
  });

  it('should export the tail sync of a relaying worker and the checkpoint fold, for W3 and W4 to replay', () => {
    const actions = (module: string): string[] =>
      [
        ...new Set(
          readSpecGraph(path.join(specs, module, 'graph.json')).edges.map((edge) => JSON.parse(edge[2]) as string),
        ),
      ].sort();
    expect(actions('LiveResume')).toEqual(expect.arrayContaining(['Checkpoint', 'FoldDurable', 'Lost', 'Resubscribe']));
    expect(actions('LiveResumeRelayGraph')).toEqual(
      expect.arrayContaining(['Answer', 'Checkpoint', 'FoldDurable', 'Heartbeat', 'Post', 'RelayFrame', 'Resubscribe']),
    );
  });

  describe.each(['LiveResume', 'LiveResumeRelayGraph'])('committed traces of %s', (module) => {
    const graph = readSpecGraph(path.join(specs, module, 'graph.json'));
    const suite = JSON.parse(readFileSync(path.join(specs, module, 'suite.json'), 'utf8')) as CoveringSuite;
    const behaviours = suiteBehaviours(graph, suite);
    // An edge's label is the canonical JSON of the step's `act`.

    it('should hold only behaviours of the committed graph', () => {
      expect(
        walkPaths(
          graph,
          behaviours.map(([initial = {}, ...rest]) => ({
            initial,
            steps: rest.map((view) => ({ action: canonicalJson(view['act']), view })),
          })),
        ),
      ).toEqual([]);
    });

    it('should take every action the export allows', () => {
      const taken = new Set(
        behaviours.flatMap((behaviour) => behaviour.slice(1).map((view) => canonicalJson(view['act']))),
      );
      expect([...taken].sort()).toEqual([...new Set(graph.edges.map((edge) => edge[2]))].sort());
    });

    it('should never show text the host did not produce', () => {
      const shown = behaviours.flat().filter((view) => view['misplaced'] === true || view['over'] === true);
      expect(shown).toEqual([]);
    });
  });
});
