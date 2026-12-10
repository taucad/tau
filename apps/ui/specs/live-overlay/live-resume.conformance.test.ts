/*
 * `LiveResume.tla` (chat reconnect charter D5 to D7, invariants I5 to I7) and the code it describes.
 *
 * The manifest ties the model to the code that holds its rules, by symbol where a file holds more: the launcher's
 * live fan-out (`createFanOut`), the per-subscriber conflation buffer, the page's live projection
 * (`projectAgentHostLiveEvent`) and its fold of an assistant row (`assistantChunks`, which folds a checkpoint row:
 * `FoldDurable`), the host's tail (`live-tail.ts`, W2: what a subscriber is sent first, and when a block leaves it) and
 * the relaying worker's tail sync (`live-relay.ts`, its binding in `browser/leadership.ts` and the holder's `liveTail`
 * answer, W3: what a subscriber of a worker that does not hold the writer is sent, and when). Each is a reviewed
 * source: a change to one adds a file under `LiveResume/reviews/`. W4 adds the page's filter (`live-anchor.ts`).
 *
 * The committed traces are the covering suites of two labelled graph exports, each with every rule on and the
 * checkpoint fold under programme control's ruling: `LiveResume` (`LiveResume.export.cfg`: one block of two units on
 * the writer's own worker, two subscriptions, losses and final rows) and `LiveResumeRelayGraph`
 * (`LiveResumeRelayGraph.export.cfg`: one block of one unit, one subscription on a relaying worker that may hear the
 * holder late, no change of holder, no fence). Neither holds a fence or a change of generation; W3's un-anchoring on
 * `lt` (`UnanchorOnLt`) is checked by TLC in `target` and `target-relay-drop`, and W3's and W4's rows for those are
 * built from the named counterexamples (`relay-fence-ShownIsPrefix`, `relay-drop-ShownIsPrefix`,
 * `checkpoint-fold-ShownIsPrefix`). The rows that replay the traces
 * against the code land red first in the package that creates the code they run against: the host's late subscriber
 * in `packages/agent-host/src/launchers/live-resume.assumptions.test.ts` (W2), the relay's in the same file (W3), and
 * the page's filter here (W4). Until then this file checks, for each graph, that the traces are behaviours of it,
 * that they take every action it allows, and that none of them shows text the host did not produce. The covering
 * suites fold checkpoints only into unanchored blocks, so one behaviour of `LiveResume` is written by hand: a checkpoint
 * of one unit folded into an anchored block, which keeps what it shows until the unit's live delta is delivered.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { driftManifestProblems, hashFiles } from '@taucad/formal/drift';
import { canonicalJson, readSpecGraph, suiteBehaviours, walkPaths } from '@taucad/formal/graph';
import type { CoveringSuite, SpecView, WalkPath } from '@taucad/formal/graph';

const specs = import.meta.dirname;
const workspace = path.resolve(specs, '../../../..');
const modules = ['LiveResume', 'LiveResumeRelayGraph'];
const ofLiveResume = (name: string): boolean =>
  modules.some((module) => name === module || name.startsWith(`${module}.`));
const configs = readdirSync(specs)
  .filter((file) => ofLiveResume(file) && file.endsWith('.cfg'))
  .sort();

/**
 * The LiveResume entries of the directory's `expected.json`, hashed, so an edit to another family's entry leaves this
 * manifest alone while a changed LiveResume verdict or graph still requires a review of the model.
 */
const expectedHash = (): string => {
  const expected = JSON.parse(readFileSync(path.join(specs, 'expected.json'), 'utf8')) as Record<
    string,
    Record<string, unknown>
  >;
  const ours = Object.fromEntries(
    Object.entries(expected).map(([section, entries]) => [
      section,
      Object.fromEntries(Object.entries(entries).filter(([name]) => ofLiveResume(name))),
    ]),
  );
  return createHash('sha256').update(canonicalJson(ours)).digest('hex');
};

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
        tables: { ...hashFiles(specs, configs), 'expected.json#LiveResume': expectedHash() },
        // Acknowledged by a new file in reviews/ per change, so independent changes merge (FM-R13).
        reviewed: {
          // FoldDurable: the fold of a checkpoint row into a block the page streamed (charter C16, spec plan § 1).
          [`${projection}#assistantChunks`]: sliceHash(projection, 'const assistantChunks = (', '\n};\n'),
          // Subscribe and Publish: what a subscriber is sent, and from when.
          [`${fanOut}#createFanOut`]: sliceHash(fanOut, 'const createFanOut = ', '\n};\n'),
          // The conflation the model treats as transparent: offset-less deltas of one block merge, nothing else.
          // The tail, its retirement and its subscriber budget (`KeepTail`, `StartOnly`, `BlockRetire`, `DropOnHandover`,
          // `DropAtCap`, `SubBudget`).
          ...hashFiles(workspace, [
            'packages/agent-host/src/launchers/live-conflater.ts',
            'packages/agent-host/src/launchers/live-tail.ts',
          ]),
          // The relaying worker's tail sync (`Answer`, `RelayFrame`, `UnanchorOnLt`): ask, discard until lt, un-anchor;
          // the binding that hears the holder, answers an `ls` and routes an `lt`; and the holder's tail it answers with.
          ...hashFiles(workspace, [
            'packages/agent-host/src/browser/leadership.ts',
            'packages/agent-host/src/browser/live-relay.ts',
          ]),
          [`${fanOut}#liveTail`]: sliceHash(fanOut, '    liveTail: (chatId) => {', '\n    },'),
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

  // The covering suite folds checkpoints only into unanchored blocks, so this behaviour is written by hand: W4's page row
  // replays it against the real page path (filter, projection, fold, reducer) to show that a fold leaves an anchored
  // block alone and the delta the row holds is applied once.
  it('should leave an anchored block unchanged by a nonempty checkpoint fold, then apply the delta the row holds once', () => {
    const graph = readSpecGraph(path.join(specs, 'LiveResume', 'graph.json'));
    const step = (action: string, view: SpecView): WalkPath['steps'][number] => ({
      action: canonicalJson(action),
      view,
    });
    const trace = (shownAfterFold: number): WalkPath => ({
      initial: { sub: false, started: [false] },
      steps: [
        step('Subscribe', { sub: true, wire: [] }),
        step('Start', { started: [true] }),
        step('Deliver', { anchored: [true], shown: [0], wire: [] }),
        step('Produce', { produced: [1], shown: [0] }),
        step('Checkpoint', { durable: ['checkpoint'], durableLen: [1] }),
        step('FoldDurable', { cpFolded: [true], anchored: [true], shown: [shownAfterFold] }),
        step('Deliver', { anchored: [true], shown: [1], misplaced: false, over: false, wire: [] }),
      ],
    });
    expect(walkPaths(graph, [trace(0)])).toEqual([]);
    // A fold that raised the anchored block to the row's content is not a behaviour of the model.
    expect(walkPaths(graph, [trace(1)])).toEqual([
      expect.objectContaining({ step: 6, action: canonicalJson('FoldDurable') }),
    ]);
  });

  describe.each(modules)('committed traces of %s', (module) => {
    const graph = readSpecGraph(path.join(specs, module, 'graph.json'));
    const suite = JSON.parse(readFileSync(path.join(specs, module, 'suite.json'), 'utf8')) as CoveringSuite;
    const behaviours = suiteBehaviours(graph, suite);
    // An edge's label is the canonical JSON of the step's `act`.

    it('should start every behaviour at an initial state and name only states of the graph', () => {
      // `suiteBehaviours` reads an unknown index as `{}`, which agrees with every state, so the walk alone would pass it.
      const malformed = suite.behaviours.filter(
        (behaviour) =>
          behaviour.length === 0 ||
          !graph.initial.includes(behaviour[0] ?? -1) ||
          behaviour.some((state) => graph.views[state] === undefined),
      );
      expect(malformed).toEqual([]);
    });

    it('should hold only behaviours of the committed graph', () => {
      expect(
        walkPaths(
          graph,
          behaviours.map(([initial, ...rest]) => {
            if (initial === undefined) {
              throw new Error(`${module}/suite.json holds an empty behaviour`);
            }
            return { initial, steps: rest.map((view) => ({ action: canonicalJson(view['act']), view })) };
          }),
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
