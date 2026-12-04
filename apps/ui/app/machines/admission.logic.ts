/**
 * The admission fold (STO-25 E2c; filesystem speed unified design, "Admission: one fold, no holds"). A reducer over
 * the open's facts that says which lanes are enabled and which heavy unit may mount. No timer: every output is a
 * function of the facts and of three latches, each set by its own fact and reset only by a named cause.
 *
 * | Latch        | Set when                                                       | Reset by                       |
 * | ------------ | -------------------------------------------------------------- | ------------------------------ |
 * | `entryOnce`  | this checkout's reading reaches `entryReady`                   | a different checkout           |
 * | `chatsOnce`  | the chats facet first reads `ready` or `disabled`              | a different checkout or remote |
 * | `landedOnce` | this checkout's reading reaches `materialized` (the outside path landed) | a different checkout |
 *
 * Rules 1–4: a lane reads only its own facts; heavy units (workbench, viewer, other panes) start one at a time, only
 * once `entryOnce` holds, no unit runs and the urgent lanes' outputs are the ones last committed (`urgentCommitted`);
 * the fold starts a unit itself in the step of the fact that enabled it, and the page mounts it and reports its
 * commit or failure; the viewer unit fails at once on a failed chunk and starts again when the chunk arrives.
 *
 * A different checkout also drops the reading and the tree write failure the latches were read from: they are the old
 * checkout's, so a report naming only the new checkout cannot latch `entryOnce` again from them.
 *
 * The file check is not the fold's lane: it belongs to the viewer stage (A15e), which shows its wait on screen while
 * the open goes on without it (T9).
 *
 * `writable`, `importFailed` and `landedOnce`'s outside path are E4c's facts: the fold carries them as inputs, and the
 * turn and editor lanes stay on today's placement until E4c emits them.
 *
 * The chat lane is two lanes (E2d, the outbox rule of End state C). The input lane takes typing from the route fact, as
 * unbound text, and Send from `entryOnce` into the durable per-device outbox; it never reads `chatsOnce` or the focused
 * chat, and only a different checkout disables Send again. The transcript lane is `chatBound` (the transcript and draft
 * binding) and `transcript`. The composer-binding deadline (`bindingStalled`, 30 s from `chatsOnce`) only yields the
 * transcript lane's typed failure, `laneFailed: 'stalled'`; it decides nothing else.
 *
 * The finite model this fold is checked against is `admission.model.test.ts` (a port of the design's
 * `admission-model.cjs`): its invariants are stated over history variables the fold cannot see.
 *
 * @module
 */
import { createLogic } from 'xstate';
import { reachesReadiness } from '@taucad/revisions';
import type { ProjectReadiness } from '@taucad/revisions';

/** The heavy units, in the order the fold prefers when more than one may start. @public */
export const admissionUnits = ['viewer', 'workbench', 'other'] as const;
/** One heavy unit: a pane that mounts as one synchronous commit. @public */
export type AdmissionUnit = (typeof admissionUnits)[number];
/** Where a unit is. `chunkFailed` is the viewer's failure on `viewerChunkFailed`, which a ready chunk restarts. @public */
export type AdmissionUnitState = 'waiting' | 'running' | 'committed' | 'failed' | 'chunkFailed';

/** The facts the fold reads, each from its own emitter. @public */
export type AdmissionFacts = Readonly<{
  route: 'none' | 'ok' | 'refused';
  /** The revision status's checkout id. */
  checkout: string | undefined;
  readiness: ProjectReadiness | undefined;
  treeWriteFailed: boolean;
  /** E4c: the head is durable. No UI emitter yet. */
  writable: boolean;
  /** E4c: the import failed. No UI emitter yet. */
  importFailed: boolean;
  remote: string | undefined;
  chats: 'unknown' | 'loading' | 'ready' | 'disabled' | 'failed';
  focused: 'none' | 'asked' | 'known' | 'error';
  history: 'none' | 'loading' | 'empty' | 'nonEmpty' | 'failed';
  chunk: 'idle' | 'loading' | 'ready' | 'failed';
  /** E2d: the composer-binding deadline ran out (30 s from `chatsOnce`) before the chat bound. Reset with `chatsOnce`. */
  bindingStalled: boolean;
}>;

/** The fold's context: the facts as last reported, the latches, the units and the urgent outputs last committed. @public */
export type AdmissionContext = AdmissionFacts &
  Readonly<{
    entryOnce: boolean;
    chatsOnce: boolean;
    landedOnce: boolean;
    units: Readonly<Record<AdmissionUnit, AdmissionUnitState>>;
    /** The urgent outputs (`urgentKey`) the page last reported on screen. */
    committed: string | undefined;
  }>;

/** The fold's input. @public */
export type AdmissionEvent =
  | Readonly<{ type: 'admission.facts'; facts: Partial<AdmissionFacts> }>
  | Readonly<{ type: 'admission.urgentCommitted'; outputs: string }>
  | Readonly<{ type: 'admission.unitCommitted'; unit: AdmissionUnit }>
  | Readonly<{ type: 'admission.unitFailed'; unit: AdmissionUnit }>;

/** What the transcript shows. @public */
export type AdmissionTranscript = 'none' | 'loading' | 'empty' | 'messages' | 'error';
/** Why a turn may not start or a document is read-only. @public */
export type AdmissionReason =
  | 'none'
  | 'opening'
  | 'importFailed'
  | 'treeWrite'
  | 'treeWriteFailed'
  | 'chat'
  | 'notLanded';

/** The lanes' outputs. @public */
export type AdmissionOutputs = Readonly<{
  shell: boolean;
  errorPage: boolean;
  /** E2d input lane: the composer takes typing, as unbound text, from the route fact. */
  inputTypeable: boolean;
  /** E2d input lane: Send writes to the outbox, from `entryOnce`; never waits for the chats or the focused chat. */
  inputSendable: boolean;
  /** Why Send is not enabled: `opening`, or `importFailed` before `entryOnce`. */
  inputReason: AdmissionReason;
  /** The transcript and draft binding (the transcript lane). */
  chatBound: boolean;
  /** The transcript lane's typed failure from the composer-binding deadline, while the chat is not bound. */
  laneFailed: 'stalled' | undefined;
  transcript: AdmissionTranscript;
  chatError: boolean;
  turnMayStart: boolean;
  turnReason: AdmissionReason;
  /** A document over a path in the entry closure is editable. */
  closureEditable: boolean;
  /** A document over a path outside the entry closure is editable. */
  outsideEditable: boolean;
  editReason: AdmissionReason;
}>;

/** The fold's rules, as separate parts so the model test can mutate one at a time. @public */
export type AdmissionRules = Readonly<{
  /** The context a facts report leaves before latching: the facts merged and each latch's named reset applied. */
  merge: (context: AdmissionContext, facts: Partial<AdmissionFacts>) => AdmissionContext;
  latch: (context: AdmissionContext) => Pick<AdmissionContext, 'entryOnce' | 'chatsOnce' | 'landedOnce'>;
  /** Whether a unit may start, given the urgent outputs (`urgentKey`) the fold says now. */
  mayStart: (context: AdmissionContext, urgent: string) => boolean;
  outputs: (context: AdmissionContext) => AdmissionOutputs;
  /** The unit admission takes when it may start one, after marking a viewer whose chunk failed. */
  pick: (context: AdmissionContext) => Readonly<{ chunkFailed: boolean; unit: AdmissionUnit | undefined }>;
}>;

/** The fold before any fact. @public */
export const initialAdmission: AdmissionContext = {
  route: 'none',
  checkout: undefined,
  readiness: undefined,
  treeWriteFailed: false,
  writable: false,
  importFailed: false,
  remote: undefined,
  chats: 'unknown',
  focused: 'none',
  history: 'none',
  chunk: 'idle',
  bindingStalled: false,
  entryOnce: false,
  chatsOnce: false,
  landedOnce: false,
  units: { viewer: 'waiting', workbench: 'waiting', other: 'waiting' },
  committed: undefined,
};

const merge: AdmissionRules['merge'] = (context, facts) => {
  const merged = { ...context, ...facts };
  const otherCheckout = merged.checkout !== context.checkout;
  const otherRemote = otherCheckout || merged.remote !== context.remote;
  return {
    ...merged,
    // A new checkout's reading and tree write are its own reports, not the old checkout's.
    readiness: otherCheckout ? facts.readiness : merged.readiness,
    treeWriteFailed: otherCheckout ? (facts.treeWriteFailed ?? false) : merged.treeWriteFailed,
    entryOnce: !otherCheckout && merged.entryOnce,
    landedOnce: !otherCheckout && merged.landedOnce,
    chatsOnce: !otherRemote && merged.chatsOnce,
    // The deadline is started on `chatsOnce`: a new one starts it again.
    bindingStalled: otherRemote ? (facts.bindingStalled ?? false) : merged.bindingStalled,
  };
};

const latch: AdmissionRules['latch'] = (context) => ({
  entryOnce: context.entryOnce || reachesReadiness(context.readiness, 'entryReady'),
  chatsOnce: context.chatsOnce || context.chats === 'ready' || context.chats === 'disabled',
  landedOnce: context.landedOnce || reachesReadiness(context.readiness, 'materialized'),
});

const anyRunning = (context: AdmissionContext): boolean =>
  admissionUnits.some((unit) => context.units[unit] === 'running');

/* What the transcript shows once the shell is up. */
const transcriptOf = (context: AdmissionContext, chatError: boolean): AdmissionTranscript => {
  if (chatError) {
    return 'error';
  }
  if (context.focused === 'known' && context.history === 'empty') {
    return 'empty';
  }
  return context.focused === 'known' && context.history === 'nonEmpty' ? 'messages' : 'loading';
};

/* Why a turn may not start, given that it may not. */
const turnWaitOf = (context: AdmissionContext, waiting: AdmissionReason, treeOpen: boolean): AdmissionReason => {
  if (!context.writable) {
    return waiting;
  }
  if (context.treeWriteFailed) {
    return 'treeWriteFailed';
  }
  return treeOpen ? 'treeWrite' : 'chat';
};

/* The input lane (E2d): typing on the route fact, Send on `entryOnce`, and never on the chats or the focused chat. */
const inputLane = (
  context: AdmissionContext,
  shell: boolean,
  waiting: AdmissionReason,
): Pick<AdmissionOutputs, 'inputTypeable' | 'inputSendable' | 'inputReason'> => {
  const inputSendable = shell && context.entryOnce;
  return { inputTypeable: shell, inputSendable, inputReason: inputSendable ? 'none' : waiting };
};

/* The composer-binding deadline's typed failure: only while `chatsOnce` holds and the chat is not bound. */
const laneFailedOf = (context: AdmissionContext, chatBound: boolean): AdmissionOutputs['laneFailed'] =>
  context.bindingStalled && context.chatsOnce && !chatBound ? 'stalled' : undefined;

const outputs: AdmissionRules['outputs'] = (context) => {
  const shell = context.route === 'ok';
  const chatBound = shell && context.entryOnce && context.chatsOnce && context.focused === 'known';
  const chatError =
    (context.chats === 'failed' && !context.chatsOnce) || context.focused === 'error' || context.history === 'failed';
  const transcript = shell ? transcriptOf(context, chatError) : 'none';
  const treeOpen = !reachesReadiness(context.readiness, 'materialized') || context.treeWriteFailed;
  const turnMayStart = chatBound && context.writable && !treeOpen;
  const waiting: AdmissionReason = context.importFailed ? 'importFailed' : 'opening';
  const turnReason = turnMayStart ? 'none' : turnWaitOf(context, waiting, treeOpen);
  const closureEditable = shell && context.entryOnce && context.writable;
  const outsideEditable = shell && context.writable && context.landedOnce;
  const editReason: AdmissionReason = closureEditable ? 'none' : context.writable ? 'notLanded' : waiting;
  return {
    shell,
    errorPage: context.route === 'refused',
    ...inputLane(context, shell, waiting),
    chatBound,
    laneFailed: laneFailedOf(context, chatBound),
    transcript,
    chatError,
    turnMayStart,
    turnReason,
    closureEditable,
    outsideEditable,
    editReason,
  };
};

/**
 * The urgent lanes' outputs as one comparable value: what the page reports with `admission.urgentCommitted` once it
 * has committed them.
 *
 * @param output - The fold's outputs.
 * @returns The key.
 * @public
 */
export const urgentKey = (output: AdmissionOutputs): string =>
  `${output.shell ? 1 : 0}${output.inputSendable ? 1 : 0}${output.chatBound ? 1 : 0}${output.transcript}`;

const mayStart: AdmissionRules['mayStart'] = (context, urgent) =>
  context.entryOnce && !anyRunning(context) && context.committed === urgent;

const pick: AdmissionRules['pick'] = ({ units, chunk }) => {
  const chunkFailed = units.viewer === 'waiting' && chunk === 'failed';
  const viewer = (units.viewer === 'waiting' || units.viewer === 'chunkFailed') && chunk === 'ready';
  return {
    chunkFailed,
    unit: viewer ? 'viewer' : admissionUnits.find((unit) => unit !== 'viewer' && units[unit] === 'waiting'),
  };
};

/** The fold's rules as designed. @public */
export const admissionRules: AdmissionRules = { merge, latch, mayStart, outputs, pick };

const admit = (context: AdmissionContext, rules: AdmissionRules): AdmissionContext => {
  if (!rules.mayStart(context, urgentKey(rules.outputs(context)))) {
    return context;
  }
  const { chunkFailed, unit } = rules.pick(context);
  const units: Record<AdmissionUnit, AdmissionUnitState> = { ...context.units };
  if (chunkFailed) {
    units.viewer = 'chunkFailed';
  }
  if (unit !== undefined) {
    units[unit] = 'running';
  }
  return chunkFailed || unit !== undefined ? { ...context, units } : context;
};

/**
 * One step of the fold. Facts merge; a different checkout resets every latch and the reading they were read from, and a
 * different remote `chatsOnce`; the latches are then set from the current facts and a unit admitted when one may start.
 *
 * @param context - The fold's context.
 * @param event - The input.
 * @param rules - The rules; the model test passes mutants.
 * @returns The next context; `context` itself when nothing changed.
 * @public
 */
export const reduceAdmission = (
  context: AdmissionContext,
  event: AdmissionEvent,
  rules: AdmissionRules = admissionRules,
): AdmissionContext => {
  let next: AdmissionContext;
  switch (event.type) {
    case 'admission.facts': {
      next = rules.merge(context, event.facts);
      break;
    }
    case 'admission.urgentCommitted': {
      next = { ...context, committed: event.outputs };
      break;
    }
    case 'admission.unitCommitted':
    case 'admission.unitFailed': {
      if (context.units[event.unit] !== 'running') {
        return context;
      }
      const state = event.type === 'admission.unitCommitted' ? 'committed' : 'failed';
      next = { ...context, units: { ...context.units, [event.unit]: state } };
      break;
    }
  }
  const latched = admit({ ...next, ...rules.latch(next) }, rules);
  return admissionChanged(context, latched) ? latched : context;
};

const factKeys = Object.keys(initialAdmission) as ReadonlyArray<keyof AdmissionContext>;

/* Whether two contexts differ in any value: an event that changes nothing keeps the context's identity. */
const admissionChanged = (left: AdmissionContext, right: AdmissionContext): boolean =>
  factKeys.some((key) =>
    key === 'units' ? admissionUnits.some((unit) => left.units[unit] !== right.units[unit]) : left[key] !== right[key],
  );

const admissionEventTypes: ReadonlySet<string> = new Set<AdmissionEvent['type']>([
  'admission.facts',
  'admission.urgentCommitted',
  'admission.unitCommitted',
  'admission.unitFailed',
]);

/** The admission fold (MC-R20): pure and total over its input, and it ignores every other event. @public */
export const admissionLogic = createLogic<AdmissionContext, unknown, AdmissionEvent | Readonly<{ type: string }>>({
  id: 'admission',
  context: initialAdmission,
  run: ({ context, event }) => {
    if (!admissionEventTypes.has(event.type)) {
      return undefined;
    }
    const next = reduceAdmission(context, event as AdmissionEvent);
    return next === context ? undefined : { context: next };
  },
});

/**
 * The lanes' outputs.
 *
 * @param context - The fold's context.
 * @returns The outputs.
 * @public
 */
export const selectAdmissionOutputs = (context: AdmissionContext): AdmissionOutputs => outputs(context);

/**
 * Whether the fold has admitted `unit`: it may mount (it is running, or has committed or failed).
 *
 * @param context - The fold's context.
 * @param unit - The unit.
 * @returns True once the unit may mount.
 * @public
 */
export const selectUnitAdmitted = (context: AdmissionContext, unit: AdmissionUnit): boolean =>
  context.units[unit] !== 'waiting' && context.units[unit] !== 'chunkFailed';
