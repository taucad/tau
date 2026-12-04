/**
 * The admission fold against its finite model (STO-25 E2c exit). A port of the unified design's
 * `admission-model.cjs` (Brain `research/artifacts/filesystem-capability-redesign/runs/ud/`), with the model's own
 * fold replaced by the real one: the facts are the model's automata, the fold is `reduceAdmission`, and the invariants
 * are stated over three history variables set only by a fact's own transition, never by the fold.
 *
 * Differences from the explorer, each forced by the real fold:
 *
 * - The fold starts a unit in the step of the fact that enabled it, so the model's `unit*.start`, `failed(chunk)` and
 *   `restart` steps happen inside the fact's step, and the fold picks the unit (the viewer first once its chunk is
 *   ready). The environment keeps `urgent.commit` and each running unit's commit or failure.
 * - A viewer that failed in its own commit is `failed`, not restarted by a ready chunk; only `chunkFailed` restarts.
 * - The remote and the checkout are values the fold compares, so `remote.change` and `checkout.change` toggle each
 *   between two names. States that differ only in those names are explored once (the fold only compares them for
 *   equality, so the two are symmetric). A new checkout's report names only the checkout: its reading is its own.
 * - F3 is a step property (a unit leaves `waiting` only once this checkout reached `entryReady`): a unit a person
 *   already has keeps its mount across a new checkout, whose `entryReady` is still owed.
 * - The model's `historyReloads` changes the environment; a mutant of the fold must change the fold, so here it makes
 *   the transcript read the live chats facet, which also sends a shown history back to "loading" (S10).
 *
 * E2d reruns it with the chat lane split into input and transcript (design revision 8, the outbox rule): the input lane
 * is enabled at `entryReady` and never by the chats or the focused chat (F6, F7, S11, and L1 with the input lane), and
 * the composer-binding deadline is one more environment step, `binding.stalled`, that only yields the transcript
 * lane's typed failure (F8, L1). The twelfth mutant guards the input on `chatsOnce`.
 */
import { describe, expect, it } from 'vitest';
import { foreignEventChanges } from '@taucad/xstate-testing/paths';
import type { ProjectReadiness } from '@taucad/revisions';
import {
  admissionLogic,
  admissionRules,
  admissionUnits,
  initialAdmission,
  reduceAdmission,
  urgentKey,
} from '#machines/admission.logic.js';
import type { AdmissionContext, AdmissionEvent, AdmissionFacts, AdmissionRules } from '#machines/admission.logic.js';

/** The model's readiness levels 0–3. */
const levels: readonly ProjectReadiness[] = ['connected', 'treeReady', 'entryReady', 'materialized'];
const level = (context: AdmissionContext): number => levels.indexOf(context.readiness ?? 'connected');

type Model = Readonly<{ fold: AdmissionContext; hEntry: boolean; hChats: boolean; hLanded: boolean }>;
type History = Partial<Pick<Model, 'hEntry' | 'hChats' | 'hLanded'>>;

const mutantRules: Readonly<Record<string, AdmissionRules>> = {
  // R1: `entryOnce` latches at `treeReady`.
  latchEntryAtTreeReady: {
    ...admissionRules,
    latch: (c) => ({ ...admissionRules.latch(c), entryOnce: c.entryOnce || level(c) >= 1 }),
  },
  // R2: `chatsOnce` latches while the chats facet reads `loading`.
  latchChatsWhileLoading: {
    ...admissionRules,
    latch: (c) => ({
      ...admissionRules.latch(c),
      chatsOnce: admissionRules.latch(c).chatsOnce || c.chats === 'loading',
    }),
  },
  // R3: the outside path's latch sets at `entryReady`.
  latchLandedAtEntryReady: {
    ...admissionRules,
    latch: (c) => ({ ...admissionRules.latch(c), landedOnce: c.landedOnce || level(c) >= 2 }),
  },
  // R5: heavy units start without `entryOnce`.
  unitsWithoutEntry: {
    ...admissionRules,
    mayStart: (c, urgent) => admissionRules.mayStart({ ...c, entryOnce: true }, urgent),
  },
  // R8: a shown history goes back to "loading" (here: the transcript reads the live chats facet).
  historyReloads: {
    ...admissionRules,
    outputs: (c) => {
      const o = admissionRules.outputs(c);
      return o.transcript === 'empty' || o.transcript === 'messages'
        ? { ...o, transcript: c.chats === 'ready' || c.chats === 'disabled' ? o.transcript : 'loading' }
        : o;
    },
  },
  // Round 2 G9: the binding reads the live facets instead of the latches.
  composerReadsLiveFacets: {
    ...admissionRules,
    outputs: (c) => ({
      ...admissionRules.outputs(c),
      chatBound: c.route === 'ok' && level(c) >= 2 && c.chats === 'ready' && c.focused === 'known',
    }),
  },
  // Round 2 G8: the viewer unit has no failure when its chunk fails.
  viewerUnitNeverFails: {
    ...admissionRules,
    pick: (c) => {
      const picked = admissionRules.pick(c);
      return picked.chunkFailed
        ? { chunkFailed: false, unit: admissionUnits.find((u) => u !== 'viewer' && c.units[u] === 'waiting') }
        : picked;
    },
  },
  // Round 3 H5: a turn starts on `writable` alone.
  turnOnWritableAlone: {
    ...admissionRules,
    outputs: (c) => {
      const o = admissionRules.outputs(c);
      return { ...o, turnMayStart: o.chatBound && c.writable };
    },
  },
  // Round 3 H10: a unit starts before the urgent lanes committed.
  unitStartsBeforeUrgentCommit: {
    ...admissionRules,
    mayStart: (c, urgent) => admissionRules.mayStart({ ...c, committed: urgent }, urgent),
  },
  // Fix round 1: a new checkout keeps `entryOnce` and `landedOnce`.
  noCheckoutReset: {
    ...admissionRules,
    merge: (c, facts) => ({ ...admissionRules.merge(c, facts), entryOnce: c.entryOnce, landedOnce: c.landedOnce }),
  },
  // E2d: the input lane guarded on `chatsOnce`, as the revision 6 chat lane was.
  inputOnChatsOnce: {
    ...admissionRules,
    outputs: (c) => {
      const o = admissionRules.outputs(c);
      return { ...o, inputSendable: o.inputSendable && c.chatsOnce };
    },
  },
  // R4: two heavy units run together.
  twoUnitsTogether: {
    ...admissionRules,
    mayStart: (c, urgent) =>
      admissionRules.mayStart({ ...c, units: { viewer: 'waiting', workbench: 'waiting', other: 'waiting' } }, urgent),
  },
};

const otherRemote = (remote: string | undefined): string => (remote === 'r0' ? 'r1' : 'r0');
const otherCheckout = (checkout: string | undefined): string => (checkout === 'c0' ? 'c1' : 'c0');

const unitStates = { waiting: 0, running: 1, committed: 2, failed: 3, chunkFailed: 4 } as const;
/* The state key: every value of the fold but the remote's and the checkout's names (symmetry), and the history. */
const keyOf = ({ fold: c, hEntry, hChats, hLanded }: Model): string =>
  [
    c.route,
    c.readiness,
    Number(c.treeWriteFailed),
    Number(c.writable),
    Number(c.importFailed),
    c.remote === undefined ? '-' : '+',
    c.chats,
    c.focused,
    c.history,
    c.chunk,
    Number(c.bindingStalled),
    Number(c.entryOnce),
    Number(c.chatsOnce),
    Number(c.landedOnce),
    unitStates[c.units.viewer],
    unitStates[c.units.workbench],
    unitStates[c.units.other],
    c.committed ?? 'x',
    Number(hEntry),
    Number(hChats),
    Number(hLanded),
  ].join(',');

type Report = {
  reachableStates: number;
  transitions: number;
  statesAtRest: number;
  safety: Record<string, number>;
  atRestButNotEnded: number;
  cannotComeToRest: number;
};

const explore = (rules: AdmissionRules, start: Model): Report => {
  const { outputs } = rules;
  const urgent = (c: AdmissionContext): string => urgentKey(outputs(c));
  const anyRunning = (c: AdmissionContext): boolean => admissionUnits.some((u) => c.units[u] === 'running');

  /** Every step the environment may take: a label, the fold's next state and the history after it. */
  const steps = (s: Model): Array<readonly [string, Model]> => {
    const { fold: c } = s;
    const out: Array<readonly [string, Model]> = [];
    const step = (label: string, event: AdmissionEvent, history: History = {}): void => {
      out.push([label, { ...s, ...history, fold: reduceAdmission(c, event, rules) }]);
    };
    const facts = (label: string, patch: Partial<AdmissionFacts>, history: History = {}): void => {
      step(label, { type: 'admission.facts', facts: patch }, history);
    };
    const ready = level(c);
    if (c.route === 'none') {
      facts('route.ok', { route: 'ok', chunk: 'loading' });
      facts('route.refused', { route: 'refused' });
      return out;
    }
    if (c.route === 'refused') {
      return out;
    }
    // The urgent lanes' commit fact: what the fold says for them has reached the screen.
    if (c.committed !== urgent(c)) {
      step('urgent.commit', { type: 'admission.urgentCommitted', outputs: urgent(c) });
    }
    // Readiness of the current tree.
    if (c.treeWriteFailed) {
      facts('treeWrite.retry', { treeWriteFailed: false });
    } else {
      if (ready === 0) {
        facts('treeReady', { readiness: 'treeReady' });
      }
      if (ready === 1) {
        facts('entryReady', { readiness: 'entryReady' }, { hEntry: true });
        facts('treeWriteFailed', { treeWriteFailed: true });
      }
      if (ready === 2 && c.writable) {
        facts('materialized', { readiness: 'materialized' }, { hLanded: true });
      }
      if (ready === 2) {
        facts('treeWriteFailed', { treeWriteFailed: true });
      }
    }
    // `writable`: false only while a cold open's tree write names a commit no ref holds.
    if (!c.writable && ready >= 2 && !c.importFailed) {
      facts('importEnded', { writable: true });
      facts('importFailed', { importFailed: true });
    }
    if (c.importFailed) {
      facts('import.retry', { importFailed: false });
    }
    // A pull: a new tree over a checkout that has a head; the reading and the chats facet regress.
    if (ready === 3 && c.writable && !c.treeWriteFailed) {
      const chats = c.chats === 'ready' ? 'loading' : c.chats;
      facts('pull.newTree', { readiness: 'treeReady', chats });
      if (c.focused === 'known') {
        facts('pull.chatGone', { readiness: 'treeReady', focused: 'none', history: 'none', chats });
      }
    }
    // A different remote: the named reset of `chatsOnce`.
    if (c.chatsOnce && c.chats !== 'disabled' && ready === 3) {
      facts(
        'remote.change',
        { remote: otherRemote(c.remote), chats: 'unknown', focused: 'none', history: 'none' },
        { hChats: false },
      );
    }
    // A different checkout: the named reset of `entryOnce` and `landedOnce`. Its chats are a new query, unless there
    // are none to ask for.
    if (ready === 3 && !c.treeWriteFailed) {
      const disabled = c.chats === 'disabled';
      facts(
        'checkout.change',
        {
          checkout: otherCheckout(c.checkout),
          ...(disabled ? {} : { chats: 'unknown', focused: 'none', history: 'none' }),
        },
        { hEntry: false, hLanded: false, ...(disabled ? {} : { hChats: false }) },
      );
    }
    // The chats facet.
    if (c.chats === 'unknown') {
      facts('chats.loading', { chats: 'loading' });
      facts('chats.disabled', { chats: 'disabled' }, { hChats: true });
    }
    if (c.chats === 'loading') {
      facts('chats.ready', { chats: 'ready' }, { hChats: true });
      facts('chats.failed', { chats: 'failed' });
    }
    if (c.chats === 'failed') {
      facts('chats.retry', { chats: 'loading' });
      facts('chats.lateAnswer', { chats: 'ready' }, { hChats: true });
    }
    // The focused chat and its history.
    if (c.focused === 'none' && c.chatsOnce) {
      facts('focus.asked', { focused: 'asked' });
    }
    if (c.focused === 'asked') {
      facts('focus.known', { focused: 'known', history: 'loading' });
      facts('focus.error', { focused: 'error' });
    }
    if (c.focused === 'error') {
      facts('focus.retry', { focused: 'asked' });
      facts('focus.lateAnswer', { focused: 'known', history: 'loading' });
    }
    if (c.focused === 'known') {
      facts('chat.switch', { focused: 'asked', history: 'none' });
    }
    if (c.history === 'loading') {
      facts('history.empty', { history: 'empty' });
      facts('history.nonEmpty', { history: 'nonEmpty' });
      facts('history.failed', { history: 'failed' });
    }
    if (c.history === 'failed') {
      facts('history.retry', { history: 'loading' });
    }
    // The composer-binding deadline (E2d): 30 s after `chatsOnce` with the chat still not bound.
    if (c.chatsOnce && !c.bindingStalled && !outputs(c).chatBound) {
      facts('binding.stalled', { bindingStalled: true });
    }
    // A bind clears the deadline's failure; a later unbind starts it again.
    if (c.bindingStalled && outputs(c).chatBound) {
      facts('binding.cleared', { bindingStalled: false });
    }
    // The viewer chunk.
    if (c.chunk === 'loading') {
      facts('chunk.ready', { chunk: 'ready' });
      facts('chunk.failed', { chunk: 'failed' });
    }
    if (c.chunk === 'failed') {
      facts('chunk.retry', { chunk: 'loading' });
    }
    // Each running unit commits or fails.
    for (const unit of admissionUnits) {
      if (c.units[unit] === 'running') {
        step(`${unit}.committed`, { type: 'admission.unitCommitted', unit });
        step(`${unit}.failed`, { type: 'admission.unitFailed', unit });
      }
    }
    return out;
  };

  /* The composer-binding deadline yields its fact, and a bind clears it (E2d). */
  const deadlineOwed = (c: AdmissionContext): boolean => {
    const { chatBound } = outputs(c);
    return c.bindingStalled ? chatBound : c.chatsOnce && !chatBound;
  };

  /* A pending ask yields its fact or its typed failure under weak fairness; retries carry no obligation. */
  const pending = ({ fold: c }: Model): boolean => {
    if (c.route === 'none') {
      return true;
    }
    if (c.route !== 'ok') {
      return false;
    }
    const ready = level(c);
    return (
      (!c.treeWriteFailed && ready < 3 && !(ready === 2 && !c.writable && c.importFailed)) ||
      (!c.writable && ready >= 2 && !c.importFailed) ||
      c.chats === 'unknown' ||
      c.chats === 'loading' ||
      (c.focused === 'none' && c.chatsOnce) ||
      c.focused === 'asked' ||
      c.history === 'loading' ||
      c.chunk === 'loading' ||
      anyRunning(c) ||
      c.committed !== urgent(c) ||
      deadlineOwed(c)
    );
  };

  /* The chat lane's two halves have ended (E2d): the input sends or says why, the transcript binds or fails typed. */
  const chatLanesEnded = (c: AdmissionContext, blocked: boolean): Readonly<{ input: boolean; chat: boolean }> => {
    const o = outputs(c);
    return {
      input: o.inputSendable || o.inputReason === 'importFailed' || blocked,
      chat:
        o.chatBound || o.chatError || o.laneFailed === 'stalled' || blocked || (!c.chatsOnce && c.chats === 'failed'),
    };
  };

  /* L1: every lane has ended: enabled, or failed with a typed reason shown. */
  const ended = ({ fold: c, hEntry }: Model): boolean => {
    const o = outputs(c);
    if (o.errorPage) {
      return true;
    }
    if (!o.shell) {
      return false;
    }
    const blocked = !hEntry && c.treeWriteFailed;
    const unitEnded = (unit: (typeof admissionUnits)[number]): boolean =>
      c.units[unit] === 'committed' || c.units[unit] === 'failed' || c.units[unit] === 'chunkFailed' || blocked;
    const { input, chat } = chatLanesEnded(c, blocked);
    const turn =
      o.turnMayStart || o.turnReason === 'importFailed' || o.turnReason === 'treeWriteFailed' || (!o.chatBound && chat);
    const editor =
      (o.closureEditable && o.outsideEditable) || o.editReason === 'importFailed' || c.treeWriteFailed || blocked;
    return admissionUnits.every((unit) => unitEnded(unit)) && input && chat && turn && editor;
  };

  const allowsUnbind = /^(chat\.switch|pull\.chatGone|remote\.change|checkout\.change)/; // S4's named exceptions
  const seen = new Map<string, Model>([[keyOf(start), start]]);
  const queue: Model[] = [start];
  const edges: Array<readonly [string, string]> = [];
  const safety: Record<string, number> = {};
  let transitions = 0;
  const bad = (id: string): void => {
    safety[id] = (safety[id] ?? 0) + 1;
  };
  // The queue grows while it is read: a breadth-first walk.
  for (const s of queue) {
    const { fold: c } = s;
    const o = outputs(c);
    // Invariants over facts (history variables), not over the fold's latches.
    if (o.chatBound && !(s.hEntry && s.hChats && c.focused === 'known')) {
      bad('F1 chat bound before entryReady, the chats or a focused chat');
    }
    if (o.outsideEditable && !(s.hLanded && c.writable)) {
      bad('F2 outside path editable before it landed or before writable');
    }
    if (o.closureEditable && !(s.hEntry && c.writable)) {
      bad('F2b closure path editable before entryReady or before writable');
    }
    if (o.turnMayStart && !(c.writable && level(c) === 3 && !c.treeWriteFailed)) {
      bad('F4 a turn while a tree write is open or failed');
    }
    if (o.transcript === 'empty' && c.history !== 'empty') {
      bad('F5 "empty" without an empty history');
    }
    if (o.inputSendable && !s.hEntry) {
      bad('F6 Send before entryReady');
    }
    if (o.shell && s.hEntry && !o.inputSendable) {
      bad('F7 Send not enabled at entryReady');
    }
    if (o.laneFailed !== undefined && !s.hChats) {
      bad('F8 the binding deadline failed the lane before the chats');
    }
    if (admissionUnits.filter((u) => c.units[u] === 'running').length > 1) {
      bad('S6 two units at once');
    }
    for (const [label, n] of steps(s)) {
      transitions++;
      const on = outputs(n.fold);
      if (o.chatBound && !on.chatBound && !allowsUnbind.test(label)) {
        bad('S4 chat unbound by something other than a chat switch, a removed chat or a new remote');
      }
      for (const u of admissionUnits) {
        if (c.units[u] === 'committed' && n.fold.units[u] !== 'committed') {
          bad('S5 a committed unit taken down');
        }
        if (c.units[u] === 'waiting' && n.fold.units[u] !== 'waiting' && !n.hEntry) {
          bad('F3 a heavy unit before entryReady');
        }
        if (c.units[u] !== 'running' && n.fold.units[u] === 'running' && n.fold.committed !== urgent(n.fold)) {
          bad('S9 a unit started before the urgent lanes committed');
        }
      }
      // S11's exception: a new checkout's Send waits for its own entryReady.
      if (o.inputSendable && !on.inputSendable && !label.startsWith('checkout.change')) {
        bad('S11 Send disabled again');
      }
      if (c.writable && !n.fold.writable) {
        bad('S7 writable regressed');
      }
      // S8's exception: a new checkout's documents wait for its own entryReady.
      if (o.closureEditable && !on.closureEditable && !label.startsWith('checkout.change')) {
        bad('S8 an editable document made read-only');
      }
      if (
        (o.transcript === 'empty' || o.transcript === 'messages') &&
        on.transcript === 'loading' &&
        !allowsUnbind.test(label)
      ) {
        bad('S10 shown history went back to loading');
      }
      const k = keyOf(n);
      edges.push([keyOf(s), k]);
      if (!seen.has(k)) {
        seen.set(k, n);
        queue.push(n);
      }
    }
  }
  const quiescent = [...seen.values()].filter((s) => !pending(s));
  const atRestButNotEnded = quiescent.filter((s) => !ended(s)).length;
  // L2: from every reachable state a state at rest can be reached.
  const reverse = new Map<string, string[]>();
  for (const [from, to] of edges) {
    const list = reverse.get(to);
    if (list === undefined) {
      reverse.set(to, [from]);
    } else {
      list.push(from);
    }
  }
  const canRest = new Set(quiescent.map((s) => keyOf(s)));
  const stack = [...canRest];
  while (stack.length > 0) {
    for (const from of reverse.get(stack.pop()!) ?? []) {
      if (!canRest.has(from)) {
        canRest.add(from);
        stack.push(from);
      }
    }
  }
  const cannotComeToRest = [...seen.keys()].filter((k) => !canRest.has(k)).length;
  return {
    reachableStates: seen.size,
    transitions,
    statesAtRest: quiescent.length,
    safety,
    atRestButNotEnded,
    cannotComeToRest,
  };
};

/** The three starts, each reached through the real fold from its facts. */
const starts = (): Readonly<Record<'cold' | 'warm' | 'local', Model>> => {
  const begin = (facts: Partial<AdmissionFacts>, history: History): Model => ({
    fold: reduceAdmission(initialAdmission, { type: 'admission.facts', facts }),
    hEntry: false,
    hChats: false,
    hLanded: false,
    ...history,
  });
  const settled = { checkout: 'c0', readiness: 'materialized', writable: true } as const;
  return {
    cold: begin({ checkout: 'c0', remote: 'r0' }, {}),
    warm: begin({ ...settled, remote: 'r0' }, { hEntry: true, hLanded: true }),
    local: begin({ ...settled, chats: 'disabled' }, { hEntry: true, hLanded: true, hChats: true }),
  };
};

const violationsOf = (report: Report): string[] => [
  ...Object.entries(report.safety).map(([id, n]) => `${id} (${n})`),
  ...(report.atRestButNotEnded > 0 ? [`L1 at rest but not ended (${report.atRestButNotEnded})`] : []),
  ...(report.cannotComeToRest > 0 ? [`L2 cannot come to rest (${report.cannotComeToRest})`] : []),
];

describe('admission fold (MC-R20)', () => {
  it('should leave its context unchanged for every foreign event', () => {
    expect(foreignEventChanges(admissionLogic)).toEqual([]);
  });

  it('should keep the context identity for an event that changes nothing', () => {
    const before = reduceAdmission(initialAdmission, { type: 'admission.facts', facts: { route: 'ok' } });
    expect(reduceAdmission(before, { type: 'admission.facts', facts: { route: 'ok' } })).toBe(before);
    expect(reduceAdmission(before, { type: 'admission.unitCommitted', unit: 'viewer' })).toBe(before);
  });

  // A new checkout resets its latches and the reading they were read from; only its own reading latches them again.
  it.each([
    { name: 'without a reading of its own', facts: { checkout: 'c1' }, entryOnce: false, landedOnce: false },
    {
      name: 'with its own entryReady',
      facts: { checkout: 'c1', readiness: 'entryReady' },
      entryOnce: true,
      landedOnce: false,
    },
    {
      name: 'with its own materialized reading',
      facts: { checkout: 'c1', readiness: 'materialized' },
      entryOnce: true,
      landedOnce: true,
    },
  ] as const)('should latch a new checkout $name only from that reading', ({ facts, entryOnce, landedOnce }) => {
    const landed = reduceAdmission(initialAdmission, {
      type: 'admission.facts',
      facts: { route: 'ok', checkout: 'c0', readiness: 'materialized', treeWriteFailed: true },
    });
    expect(landed).toMatchObject({ entryOnce: true, landedOnce: true });

    const next = reduceAdmission(landed, { type: 'admission.facts', facts });

    expect(next).toMatchObject({ entryOnce, landedOnce, treeWriteFailed: false });
    expect(next.readiness).toBe('readiness' in facts ? facts.readiness : undefined);
  });
});

describe('admission fold against its model (E2c)', () => {
  // The design's counts for its own fold are 163,532 / 106,487 / 24,047 (without a checkout change). With it, the real
  // fold reached 178,478 / 153,173 / 44,879 states; with E2d's split (the input lane and the binding deadline) it
  // reaches 409,940 / 360,542 / 112,562. Each floor is about 90% of that, so a model that stops exploring fails here
  // rather than passing on a smaller space.
  it.each([
    ['cold', 369_000],
    ['warm', 324_000],
    ['local', 101_000],
  ] as const)(
    'should hold every invariant and both liveness properties from the %s start',
    (name, floor) => {
      const report = explore(admissionRules, starts()[name]);
      expect(violationsOf(report)).toEqual([]);
      expect(report.statesAtRest).toBeGreaterThan(0);
      expect(report.reachableStates).toBeGreaterThanOrEqual(floor);
    },
    120_000,
  );

  // Each mutant fails the cold start's exploration on the property the design's table names for it.
  it.each([
    ['latchEntryAtTreeReady', 'F3'],
    ['latchChatsWhileLoading', 'F1'],
    ['latchLandedAtEntryReady', 'F2'],
    ['unitsWithoutEntry', 'F3'],
    ['historyReloads', 'S10'],
    ['composerReadsLiveFacets', 'S4'],
    ['viewerUnitNeverFails', 'L1'],
    ['turnOnWritableAlone', 'F4'],
    ['unitStartsBeforeUrgentCommit', 'S9'],
    ['twoUnitsTogether', 'S6'],
    ['noCheckoutReset', 'F2b'],
    ['inputOnChatsOnce', 'F7'],
  ] as const)(
    'should catch the %s mutant by %s',
    (mutant, property) => {
      const violations = violationsOf(explore(mutantRules[mutant]!, starts().cold));
      expect(violations.some((violation) => violation.startsWith(`${property} `))).toBe(true);
    },
    120_000,
  );
});
