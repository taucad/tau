/*
 * `LiveResume.tla` (chat reconnect charter D5 to D7, invariants I5 to I7) and the code it describes.
 *
 * The manifest ties the model to the code that holds its rules, by symbol where a file holds more: the launcher's
 * live fan-out (`createFanOut`), the per-subscriber conflation buffer, the page's live projection
 * (`projectAgentHostLiveEvent`) and its fold of an assistant row (`assistantChunks`, which folds a checkpoint row:
 * `FoldDurable`), the host's tail (`live-tail.ts`, W2: what a subscriber is sent first, and when a block leaves it) and
 * the relaying worker's tail sync (`live-relay.ts`, its binding in `browser/leadership.ts` and the holder's `liveTail`
 * answer, W3: what a subscriber of a worker that does not hold the writer is sent, and when). Each is a reviewed
 * source: a change to one adds a file under `LiveResume/reviews/`. W4 added the page's filter (`live-anchor.ts`), the
 * durable view it reads (`isDurableView`), the replacement, the anchoring and the catch-up keep in
 * `chat-projection.logic.ts`, and the resubscription in `host-attachment.ts`.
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
 * the page's filter here (W4). This file checks, for each graph, that the traces are behaviours of it, that they take
 * every action it allows, that none of them shows text the host did not produce, and that the page path renders what
 * each behaviour, and each Deliver edge that lowers `shown`, shows. The covering
 * suites fold checkpoints only into unanchored blocks, so one behaviour of `LiveResume` is written by hand: a checkpoint
 * of one unit folded into an anchored block, which keeps what it shows until the unit's live delta is delivered.
 */
import { testMessageId } from '#services/agent-ids.fixture.js';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { driftManifestProblems, hashFiles } from '@taucad/formal/drift';
import { canonicalJson, readSpecGraph, suiteBehaviours, walkPaths } from '@taucad/formal/graph';
import type { CoveringSuite, SpecGraph, SpecView, WalkPath } from '@taucad/formal/graph';
import type { SourceLiveEvent } from '@taucad/agent-host';
import {
  initialChatProjection,
  reduceChatProjection,
  selectLiveAnchor,
  selectTranscript,
} from '#machines/chat-projection.logic.js';
import type { ChatProjection, ChatProjectionEvent } from '#machines/chat-projection.logic.js';
import { lifecycleRow, logRow } from '#machines/chat-projection.fixture.js';
import { createLiveAnchor } from '#chat-clients/_internal/live-anchor.js';
import type { LiveVerdict } from '#chat-clients/_internal/live-anchor.js';
import { storedRunIdSchema } from '@taucad/agent-host/wire';
import { exampleId } from '@taucad/ids/testing';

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
const logic = 'apps/ui/app/machines/chat-projection.logic.ts';
const attachment = 'apps/ui/app/chat-clients/_internal/host-attachment.ts';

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
          // The page's filter (`Apply`'s verdicts, `Resubscribe`'s one per block, W4) and the durable view it reads
          // (`DurableView`): a checkpointed block no delta of the current subscription anchored.
          ...hashFiles(workspace, ['apps/ui/app/chat-clients/_internal/live-anchor.ts']),
          [`${logic}#isDurableView`]: sliceHash(logic, 'const isDurableView = (', ';\n'),
          // The durable view's replacement (`Apply`'s `shown' = e.len`) and the anchoring a start or an offset-0 delta
          // sets; the set emptied before every subscription (`DoSubscribe`); a catch-up keeping an anchored block.
          [`${logic}#projectAnchored`]: sliceHash(logic, 'const projectAnchored = (', '\n};\n'),
          [`${logic}#unanchor-live`]: sliceHash(logic, "  if (event.type === 'unanchor-live') {", '\n  }\n'),
          // The whole catch-up rebase: the keep, the replay's anchoring and mark, and the overlay kept for an anchor.
          [`${logic}#reconcileCapturedLive`]: sliceHash(logic, 'const reconcileCapturedLive = (', '\n};\n'),
          // What a kept or replaced block presents: its text, phase and rest, or its title and start time.
          [`${projection}#liveBlockChunks`]: sliceHash(projection, 'export const liveBlockChunks = (', '\n};\n'),
          // `Resubscribe` on the client the attachment holds, under a new token, and `DoSubscribe`.
          [`${attachment}#subscribeLiveOn`]: sliceHash(attachment, '  const subscribeLiveOn = (', '\n  };\n'),
          [`${attachment}#resubscribeLive`]: sliceHash(attachment, '  resubscribeLive = (): void => {', '\n  };\n'),
          // The filter's call sites: every live event before the projection, a staged release and a held release.
          [`${attachment}#publishLive`]: sliceHash(attachment, '  const publishLive = (', '\n  };\n'),
          [`${attachment}#releaseStaged`]: sliceHash(attachment, '  const releaseStaged = (', '\n  };\n'),
          [`${attachment}#releaseHeld`]: sliceHash(attachment, '  const releaseHeld = (', '\n  };\n'),
          // A close while the placement is decided: no subscription on a closed channel, and a loss either way.
          [`${attachment}#connectLive.close`]: sliceHash(
            attachment,
            '      let deciding = placement !== undefined;',
            '\n      subscribeLiveOn(connected, connection);',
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

/*
 * W4: the page path (the live filter `live-anchor.ts`, the projection, the checkpoint fold and the reducer) against the
 * model. One block, `text` or `thinking`, whose content is `produced` (unit i is letter i). The harness does what the
 * attachment does for one action: `Subscribe` and `Resubscribe` empty the anchored set (`unanchor-live`), `Deliver`
 * asks the filter and hands what passes to the projection, `FoldDurable` folds the block's checkpoint or final row,
 * `Lost` clears the overlay and starts a new attachment's counts. What the page renders (`selectTranscript`, the AI SDK
 * reducer) is compared with `shown` after every step.
 */
const produced = 'abcdefgh';
const page = (kind: 'text' | 'thinking' = 'text') => {
  const rows: unknown[] = [lifecycleRow(0, 'admitted'), lifecycleRow(1, 'running')];
  const answer = (from: number) =>
    ({
      type: 'batch',
      answer: {
        status: 'batch',
        sourceGeneration: 'g',
        sourceHealth: { historyIntact: true, newerHistory: false, quarantined: false },
        cursor: from,
        nextCursor: rows.length,
        endCursor: rows.length,
        events: rows.slice(from),
      },
    }) as const satisfies ChatProjectionEvent;
  let state: ChatProjection = reduceChatProjection(initialChatProjection, answer(0)).state;
  let anchor = createLiveAnchor();
  const verdicts: LiveVerdict[] = [];
  const identity = {
    chatId: 'chat_1',
    runId: storedRunIdSchema.parse('run_1'),
    messageId: testMessageId('assistant_1'),
    contentIndex: 0,
    sourceGeneration: 'g',
  };
  const send = (event: ChatProjectionEvent): void => {
    state = reduceChatProjection(state, event).state;
  };
  const row = (text: string, checkpoint: boolean): void => {
    const message = {
      id: testMessageId('assistant_1'),
      role: 'assistant',
      content: [kind === 'text' ? { type: 'text', text } : { type: 'thinking', thinking: text }],
      ...(checkpoint ? { metadata: { tauInternal: { kind: 'stream', streamState: 'checkpoint' } } } : {}),
    };
    const first = !rows.some((held) => (held as { type?: string }).type === 'message.appended');
    rows.push(
      logRow(
        rows.length,
        first
          ? { type: 'message.appended', message }
          : { type: 'message.envelope-replaced', messageId: testMessageId('assistant_1'), replacement: message },
      ),
    );
    send(answer(rows.length - 1));
  };
  const deliver = (event: SourceLiveEvent): LiveVerdict => {
    const verdict = anchor.verdict(event, selectLiveAnchor(state, identity));
    verdicts.push(verdict);
    if (verdict === 'pass') {
      const { sourceGeneration: _generation, ...modelEvent } = event;
      send({ type: 'live', event: modelEvent });
    }
    return verdict;
  };
  const type = { start: `${kind}-start`, delta: `${kind}-delta`, end: `${kind}-end` } as const;
  return {
    verdicts,
    state: () => state,
    start: () => deliver({ type: type.start, ...identity } as SourceLiveEvent),
    /** A delta of `text`, stating `offset` when given (a replayed or ACP delta), else native and offset-less. */
    delta: (text: string, offset?: number) =>
      deliver({
        type: type.delta,
        ...identity,
        delta: text,
        ...(offset === undefined ? {} : { offset }),
      } as SourceLiveEvent),
    end: (content: string) => deliver({ type: type.end, ...identity, content } as SourceLiveEvent),
    subscribe: () => {
      send({ type: 'unanchor-live' });
    },
    lost: () => {
      send({ type: 'clear-live', runId: exampleId(storedRunIdSchema, 'run_1') });
      anchor = createLiveAnchor();
    },
    checkpoint: (text: string) => {
      row(text, true);
    },
    final: (text: string) => {
      row(text, false);
    },
    /** A catch-up read: the whole log captured afresh and rebased under the overlay (`reconcileCapturedLive`). */
    catchUp: () => {
      const captured = reduceChatProjection(initialChatProjection, answer(0)).state;
      send({ type: 'catch-up', base: state, projection: captured });
    },
    shown: (): string => {
      const assistant = selectTranscript(state).findLast((message) => message.role === 'assistant');
      const part = assistant?.parts.find((candidate) => candidate.type === (kind === 'text' ? 'text' : 'reasoning'));
      return part !== undefined && 'text' in part ? part.text : '';
    },
  };
};

type WireEvent = Readonly<{ b: number; k: 'start' | 'delta' | 'end'; from: number; len: number; at: number }>;
/** A one-block model's value of a per-block variable. */
const first = <T>(field: unknown): T => (field as readonly T[])[0]!;

/** Replay one behaviour (full views, each labelled with the action that led to it) on the page path. */
const replay = (views: readonly SpecView[], kind: 'text' | 'thinking' = 'text'): string[] => {
  const chat = page(kind);
  const problems: string[] = [];
  for (const [index, next] of views.entries()) {
    const previous = views[index - 1];
    if (previous === undefined) {
      continue;
    }
    const action = next['act'] as string;
    switch (action) {
      case 'Subscribe':
      case 'Resubscribe': {
        chat.subscribe();
        break;
      }
      case 'Lost': {
        chat.lost();
        break;
      }
      case 'Deliver': {
        const event = (previous['wire'] as readonly WireEvent[])[0]!;
        const verdict =
          event.k === 'start'
            ? chat.start()
            : event.k === 'end'
              ? chat.end(produced.slice(0, event.len))
              : chat.delta(produced.slice(event.at, event.at + event.len), event.from === -1 ? undefined : event.from);
        const owes = first<boolean>(next['gap']) && !first<boolean>(previous['gap']);
        if (owes !== (verdict === 'resubscribe')) {
          problems.push(
            `step ${index}: the filter said ${verdict}, the model ${owes ? 'owes' : 'owes no'} a resubscription`,
          );
        }
        break;
      }
      case 'FoldDurable': {
        if (first<boolean>(next['cpFolded']) && !first<boolean>(previous['cpFolded'])) {
          chat.checkpoint(produced.slice(0, first<number>(next['durableLen'])));
        } else {
          chat.final(produced.slice(0, first<number>(next['produced'])));
        }
        break;
      }
      default: {
        // The host's and the relay's actions change nothing the page holds.
        break;
      }
    }
    const expected = produced.slice(0, first<number>(next['shown']));
    if (chat.shown() !== expected) {
      problems.push(
        `step ${index} (${action}): the page shows ${JSON.stringify(chat.shown())}, the model ${JSON.stringify(expected)}`,
      );
    }
  }
  return problems;
};

/** The shortest behaviour from an initial state through `edge`, as full views. */
const through = (graph: SpecGraph, edge: readonly [number, number, string]): SpecView[] => {
  const parent = new Map<number, readonly [number, string]>();
  const queue = [...graph.initial];
  const seen = new Set(queue);
  for (let head = 0; head < queue.length && !seen.has(edge[0]); head += 1) {
    const state = queue[head]!;
    for (const [from, to, label] of outgoing(graph).get(state) ?? []) {
      if (!seen.has(to)) {
        seen.add(to);
        parent.set(to, [from, label]);
        queue.push(to);
      }
    }
  }
  const states: Array<readonly [number, string]> = [[edge[1], edge[2]]];
  for (let state = edge[0]; ; ) {
    const step = parent.get(state);
    states.unshift([state, step?.[1] ?? '"Init"']);
    if (step === undefined) {
      break;
    }
    state = step[0];
  }
  return states.map(([state, label]) => ({ ...graph.views[state], act: JSON.parse(label) as string }));
};
const adjacency = new WeakMap<SpecGraph, Map<number, Array<readonly [number, number, string]>>>();
const outgoing = (graph: SpecGraph): Map<number, Array<readonly [number, number, string]>> => {
  let edges = adjacency.get(graph);
  if (edges === undefined) {
    edges = new Map();
    for (const edge of graph.edges) {
      edges.set(edge[0], [...(edges.get(edge[0]) ?? []), edge]);
    }
    adjacency.set(graph, edges);
  }
  return edges;
};

describe('LiveResume on the page path (W4: live-anchor.ts, the projection, the fold, the reducer)', () => {
  describe.each(modules)('%s', (module) => {
    const graph = readSpecGraph(path.join(specs, module, 'graph.json'));
    const suite = JSON.parse(readFileSync(path.join(specs, module, 'suite.json'), 'utf8')) as CoveringSuite;

    it.each(['text', 'thinking'] as const)(
      'should render what the model shows on every committed behaviour (%s)',
      (kind) => {
        expect(suiteBehaviours(graph, suite).flatMap((behaviour) => replay(behaviour, kind))).toEqual([]);
      },
    );

    // C17: each Deliver edge that lowers `shown` is a tail entry's delta at 0 replacing a durable view.
    it.each(['text', 'thinking'] as const)(
      'should render every Deliver edge that lowers what is shown (%s)',
      (kind) => {
        const lowering = graph.edges.filter(
          ([from, to, label]) =>
            JSON.parse(label) === 'Deliver' &&
            first<number>(graph.views[to]!['shown']) < first<number>(graph.views[from]!['shown']),
        );
        expect(lowering.length).toBe(module === 'LiveResume' ? 58 : 20);
        expect(lowering.flatMap((edge) => replay(through(graph, edge), kind))).toEqual([]);
      },
    );
  });

  it.each(['text', 'thinking'] as const)(
    "should leave an anchored %s block unchanged by a checkpoint fold and apply the delta the row holds once (W1b's walk, checkpoint-fold-ShownIsPrefix)",
    (kind) => {
      const chat = page(kind);
      chat.subscribe();
      expect(chat.start()).toBe('pass');
      expect(chat.shown()).toBe('');
      chat.checkpoint('a');
      expect(chat.shown()).toBe('');
      expect(chat.delta('a')).toBe('pass');
      expect(chat.shown()).toBe('a');
      // The fold's counterexample order: the row is folded before the block's start is delivered.
      const folded = page(kind);
      folded.subscribe();
      folded.checkpoint('a');
      expect(folded.shown()).toBe('a');
      expect(folded.start()).toBe('withhold');
      expect(folded.delta('a')).toBe('resubscribe');
      expect(folded.shown()).toBe('a');
    },
  );

  it('should keep a block the tail anchored after its one resubscription anchored across its checkpoint fold (relay-checkpoint)', () => {
    const chat = page();
    chat.subscribe();
    expect(chat.delta('b')).toBe('resubscribe');
    chat.subscribe();
    expect(chat.delta('c')).toBe('withhold');
    // The holder's tail anchors the block.
    expect(chat.start()).toBe('pass');
    expect(chat.delta('abc', 0)).toBe('pass');
    chat.checkpoint('abcd');
    expect(chat.shown()).toBe('abc');
    expect(chat.delta('d')).toBe('pass');
    expect(chat.delta('e')).toBe('pass');
    expect(chat.shown()).toBe('abcde');
    expect(chat.verdicts.filter((verdict) => verdict === 'resubscribe')).toHaveLength(1);
  });

  it("should show an unanchored block's checkpoint row, withhold its offset-less deltas with no resubscription, then replace it with a tail's delta at 0", () => {
    const chat = page();
    chat.subscribe();
    expect(chat.delta('b')).toBe('resubscribe');
    chat.subscribe();
    chat.checkpoint('abc');
    expect(chat.shown()).toBe('abc');
    expect(chat.delta('d')).toBe('withhold');
    expect(chat.shown()).toBe('abc');
    expect(chat.delta('abcd', 0)).toBe('pass');
    expect(chat.shown()).toBe('abcd');
    expect(chat.verdicts.filter((verdict) => verdict === 'resubscribe')).toHaveLength(1);
  });

  describe.each(['text', 'thinking'] as const)("D6's R1 on a %s block", (kind) => {
    /** A block in the durable view: a late subscriber folded the checkpoint row `abcd`; its tail entry holds `ab`. */
    const durableView = () => {
      const chat = page(kind);
      chat.subscribe();
      chat.checkpoint('abcd');
      expect(chat.shown()).toBe('abcd');
      return chat;
    };

    it("should show exactly a tail entry's content, shorter than the row's, apply later deltas against it and withhold its live start", () => {
      const chat = durableView();
      expect(chat.start()).toBe('withhold');
      expect(chat.delta('ab', 0)).toBe('pass');
      expect(chat.shown()).toBe('ab');
      expect(chat.delta('c')).toBe('pass');
      expect(chat.delta('d')).toBe('pass');
      expect(chat.shown()).toBe('abcd');
      expect(chat.end('abcde')).toBe('pass');
      expect(chat.shown()).toBe('abcde');
    });

    it('should clear the mark on the first replacement and apply it again whenever the anchored set is emptied', () => {
      const chat = durableView();
      chat.delta('ab', 0);
      // Anchored now: another delta at 0 is placed, not a replacement.
      expect(chat.delta('a', 0)).toBe('pass');
      expect(chat.shown()).toBe('ab');
      // A new subscription empties the anchored set: the block is in the durable view again.
      chat.subscribe();
      expect(chat.start()).toBe('withhold');
      expect(chat.delta('a', 0)).toBe('pass');
      expect(chat.shown()).toBe('a');
      // A loss clears the overlay down to the folded durable rows.
      chat.lost();
      expect(chat.shown()).toBe('abcd');
      chat.subscribe();
      expect(chat.delta('abc', 0)).toBe('pass');
      expect(chat.shown()).toBe('abc');
    });

    it('should change nothing shown for an anchored block on a fold on the live watch path and on a catch-up read', () => {
      const chat = page(kind);
      chat.subscribe();
      chat.start();
      chat.delta('a');
      chat.checkpoint('abc');
      expect(chat.shown()).toBe('a');
      chat.catchUp();
      expect(chat.shown()).toBe('a');
      expect(chat.delta('b')).toBe('pass');
      expect(chat.delta('c')).toBe('pass');
      expect(chat.shown()).toBe('abc');
    });

    it('should not undo or repeat the replacement on a checkpoint row behind the live stream, a catch-up rebase or its synthetic replay', () => {
      const chat = durableView();
      chat.delta('ab', 0);
      chat.delta('c');
      chat.delta('d');
      chat.delta('e');
      expect(chat.shown()).toBe('abcde');
      // A checkpoint row behind the live stream rebases the overlay (`replaceBlockChunks`, `reconcileCapturedLive`).
      chat.checkpoint('abcd');
      expect(chat.shown()).toBe('abcde');
      chat.catchUp();
      expect(chat.shown()).toBe('abcde');
      expect(chat.delta('f')).toBe('pass');
      expect(chat.shown()).toBe('abcdef');
      // A row ahead of the anchored block, then a catch-up: still only what the live stream applied.
      chat.checkpoint('abcdefgh');
      chat.catchUp();
      expect(chat.shown()).toBe('abcdef');
      chat.delta('g');
      expect(chat.shown()).toBe('abcdefg');
      // The block's final row closes it at its whole content.
      chat.final('abcdefgh');
      expect(chat.shown()).toBe('abcdefgh');
    });

    // R2: the fold does not cancel the block's one resubscription.
    it('should take its one resubscription when its start is still on the wire or an offset-less delta comes before a tail entry', () => {
      const chat = durableView();
      expect(chat.start()).toBe('withhold');
      expect(chat.delta('e')).toBe('resubscribe');
      expect(chat.shown()).toBe('abcd');
    });
  });
});
