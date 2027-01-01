/**
 * The program lane of a BRep table view: what a unit knows of the tables its panes show, the word program of the one
 * on screen, and what to do with a drag sample. Pure functions over plain state, held by `cadMachine`.
 *
 * The program comes from a second request for the build on screen (`parametric: true`), never from another build. Its
 * outputs apply only to its own table, so a pane showing any other content takes the kernel lane. Every committed
 * table that arrives is compared with the program before it, and a parameter whose words differ is demoted for the
 * life of its source and structure. Demotions are session knowledge and never enter an artifact's bytes. The comparison
 * runs in a worker, and until it has answered no program of that source plans a drag.
 */
import type { DemotionMask, TableCheck } from '@taucad/brep-lift-core/check';
import type { ArtifactOutput, FaceTable, ParametricArtifact, TracedArtifact } from '@taucad/brep-table-core';
import type { ScalarKernelCause, ScalarLevel, ScalarPreviewPlan, ScalarReason } from '@taucad/scalar-core';
import type { Evaluation, Rendering, RuntimeDocument } from '@taucad/runtime';
import type { BrepTablePreviewSource } from '@taucad/viewer/graphics/three/materials/brep-table-preview-source';
import { parameterEntryPath } from '@taucad/types';
import type { ParameterLaneEngine } from '#machines/parameter-lane-engine.client.js';
import { canonicalJson, sha256BytesSync } from '@taucad/utils/hash';

type Values = Readonly<Record<string, unknown>>;
type SuccessfulRendering = Extract<Rendering, { success: true }>;

/** The largest table whose program is asked for, in bytes: a second artifact is a second uninterrupted validation. */
export const parametricTableLimit = 1024 * 1024;

/** The view request a pane's table answered; its program is asked for with the same one. */
export type TableRequest = Readonly<{ view: string; options?: Values; instance?: string }>;

/** A table a pane has on screen, as its mesh read it. */
export type ShownTable = Readonly<{
  /** The document that built it. Evaluation ids start again in each worker, so one alone names no build. */
  documentId: RuntimeDocument['id'];
  /** The pane's own rendering: the plain table, also while the mesh shows the same table with its program. */
  rendering: SuccessfulRendering;
  request: TableRequest;
  /** The bytes on screen, by identity. */
  content: Uint8Array<ArrayBuffer>;
  table: FaceTable;
  /** Present when `content` is a parametric artifact, with a program or without one. */
  artifact?: ParametricArtifact;
  /** The values of the parameter record when the table came on screen, over the source's defaults. */
  record: Values;
  /** The bytes those values were read from: `null` when there is no record file, `undefined` when they are not known. */
  // oxlint-disable-next-line typescript/no-restricted-types -- the parameter authority's own word for an absent file.
  recordBytes: Uint8Array<ArrayBuffer> | null | undefined;
  /** Where the pane's view takes the steps of a drag. */
  preview: Pick<BrepTablePreviewSource, 'show' | 'clear'>;
  /** Whether a drag no program can follow may be drawn as an estimate between the kernel's answers. */
  isAnchor?: boolean;
}>;

/** The program previews are planned with, and the values its table was built at. */
type TableProgram = Readonly<{
  content: Uint8Array<ArrayBuffer>;
  artifact: TracedArtifact;
  values: Values;
  source: string;
  build: string;
}>;

/** A kernel answer the drag in hand was given, or the committed table it began from. */
export type AnchorBuild = Readonly<{
  build: string;
  content: Uint8Array<ArrayBuffer>;
  table: FaceTable;
  /** The hash of its rendering. */
  hash: string;
  values: Values;
}>;

/** What a drag that the kernel answers can be drawn from between two answers. */
export type ParameterAnchors = Readonly<{
  /** The tables that came on screen, all of one source, newest first; empty where no pane allows an estimate. */
  builds: readonly AnchorBuild[];
  source: string | undefined;
  /** The samples the kernel's last evaluations were of, newest first. */
  samples: ReadonlyArray<Readonly<{ build: string; sample: TableSample }>>;
  /** The sample the picture should show now: ahead of the one the kernel was sent. */
  wanted: TableSample | undefined;
  /** A pane could not draw an estimate, so the rest of the drag has none. */
  isRefused: boolean;
}>;

/** A committed table to compare with the program before it, by the bytes of both. */
export type TableComparison = Readonly<{
  /** The program's artifact. */
  previous: Uint8Array<ArrayBuffer>;
  arrived: Uint8Array<ArrayBuffer>;
  /** Every parameter whose value differs between the two builds. */
  changed: Values;
  source: string;
  /** The arrived table's build: its other answers have the same table. */
  build: string;
}>;

/**
 * Why the kernel answers every drag for now, whatever the program can say of a parameter: `no-program`, the build on
 * screen has none yet or none that is checked, or the drag in hand or a value just committed is past it; `other-view`,
 * a pane beside the table shows something the program does not draw; or `failed-build`, nothing answers a drag until a
 * build succeeds.
 */
export type LaneBlock = 'no-program' | 'other-view' | 'failed-build';

/** How each parameter can be previewed, by JSON pointer: the program's own answer with this session's demotions. */
export type ParameterLevels = Readonly<
  Record<
    string,
    Readonly<{
      level: ScalarLevel;
      reason: ScalarReason;
      detail?: string;
      /** Set on a parameter the program could answer while it cannot be used. */
      blocked?: LaneBlock;
    }>
  >
>;

/** The lane of the last drag step, and why it was the kernel's. */
export type ParameterLaneStep =
  | Readonly<{ lane: 'program' }>
  | Readonly<{
      lane: 'kernel';
      /** Why the program did not answer; empty when nothing failed and the lane is held for the rest of the drag. */
      causes: readonly ScalarKernelCause[];
      /** `first-order` parameters whose words the program does not all have. */
      approximate?: readonly string[];
      /** The view could not draw the program's step. */
      refused?: true;
    }>;

/** A drag step the program answers: the words the pane writes, with no kernel run. Never persisted. */
export type TablePreview = Readonly<{
  /** The rendering it applies to. */
  hash: string;
  content: Uint8Array<ArrayBuffer>;
  plan: Extract<ScalarPreviewPlan, { lane: 'program' }>;
  /** The sample itself, for the kernel lane when the view refuses the step. */
  parameters: Record<string, unknown>;
  /** The record under it: what the kernel builds, and so what its answer is an answer for, is the two together. */
  record?: TableSample['record'];
  /** The sample was allowed only because it runs no kernel, so a refusal drops it. */
  isKernelFree: boolean;
  /** The value was committed, and the kernel's table is on its way. */
  isReleased?: true;
  /** The drag's builds that were asked for after a program's step was made: their tables are newer than the step. */
  laterBuilds?: ReadonlyArray<Evaluation['id']>;
  /** The words of an estimate between two kernel answers. Absent, the program computed the step. */
  outputs?: readonly ArtifactOutput[];
}>;

/** What a unit holds for its table views. */
export type ParameterLane = Readonly<{
  /** The panes on a table view, whether or not they have a table of the document on screen. */
  tablePanes: readonly string[];
  /** The table each pane has on screen, by viewer id. */
  shown: Readonly<Record<string, ShownTable>>;
  /** The lane's arithmetic, once a program has been asked for; without it no table has a program to plan with. */
  engine: ParameterLaneEngine | undefined;
  /** The newest program. It stays after its table is replaced, to check the tables that follow. */
  program: TableProgram | undefined;
  /** What the second request answered, by table request: `rendering` is absent when it gave nothing to show. */
  answers: Readonly<
    Record<
      string,
      Readonly<{ documentId: RuntimeDocument['id']; evaluationId: Evaluation['id']; rendering?: SuccessfulRendering }>
    >
  >;
  /** Parameters that failed a check, by source and then by structure. */
  demotions: Readonly<Record<string, DemotionMask>>;
  /** The levels of the last program or untraced artifact on screen: they stay while the next build has none yet. */
  levels: ParameterLevels;
  step: ParameterLaneStep | undefined;
  /** How often the drag in hand has waited in vain for the program of a build of its own. */
  vainWaits: number;
  /** Comparisons still to be made, oldest first. They outlive their document, as what they find does. */
  comparisons: readonly TableComparison[];
  /** The last comparison asked for. */
  compared: Pick<TableComparison, 'previous' | 'build'> | undefined;
  /** What the last comparison found. */
  check: TableCheck | undefined;
  /** Builds whose own program is not used: a comparison that would have vouched for it could not be made. */
  unchecked: ReadonlyArray<Pick<TableComparison, 'source' | 'build'>>;
  /** Arrived tables that differed from the program. */
  mismatches: number;
  /** The kernel's answers to the drag in hand. */
  anchors: ParameterAnchors;
}>;

const noAnchors: ParameterAnchors = {
  builds: [],
  source: undefined,
  samples: [],
  wanted: undefined,
  isRefused: false,
};

/** A unit with no table view. */
export const emptyParameterLane: ParameterLane = {
  tablePanes: [],
  shown: {},
  engine: undefined,
  program: undefined,
  answers: {},
  demotions: {},
  levels: {},
  step: undefined,
  vainWaits: 0,
  comparisons: [],
  compared: undefined,
  check: undefined,
  unchecked: [],
  mismatches: 0,
  anchors: noAnchors,
};

const isObject = (value: unknown): value is Values =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** `patch` over `base`: objects merge, an array takes a patch of its components, anything else is replaced. */
export const merged = (base: unknown, patch: unknown): unknown => {
  if (!isObject(patch)) {
    return patch;
  }
  if (Array.isArray(base)) {
    const next: unknown[] = [...(base as unknown[])];
    for (const [key, value] of Object.entries(patch)) {
      next[Number(key)] = merged(next[Number(key)], value);
    }
    return next;
  }
  const next: Record<string, unknown> = isObject(base) ? { ...base } : {};
  for (const [key, value] of Object.entries(patch)) {
    next[key] = merged(next[key], value);
  }
  return next;
};

/** The JSON pointer of every scalar; a vector's components have their own, as its slots do. */
export const scalarPointers = (value: unknown, prefix = ''): Array<readonly [string, unknown]> =>
  typeof value === 'object' && value !== null
    ? Object.entries(value).flatMap(([key, entry]) =>
        scalarPointers(entry, `${prefix}/${key.replaceAll('~', '~0').replaceAll('/', '~1')}`),
      )
    : [[prefix, value]];

/** Every parameter whose value differs between two builds; one that is gone is `undefined`, which no slot holds. */
export const changedValues = (before: Values, after: Values): Record<string, unknown> => {
  const known = new Map(scalarPointers(before));
  const changed: Record<string, unknown> = {};
  for (const [pointer, value] of scalarPointers(after)) {
    if (!known.has(pointer) || !Object.is(known.get(pointer), value)) {
      changed[pointer] = value;
    }
    known.delete(pointer);
  }
  for (const pointer of known.keys()) {
    changed[pointer] = undefined;
  }
  return changed;
};

/** Whether the program was traced at these values. A record edited while its table was on its way is not its table's. */
const isBuiltAt = ({ scalarSlotValue }: ParameterLaneEngine, { slots }: TracedArtifact, values: Values): boolean => {
  const byPointer = new Map(scalarPointers(values));
  return slots.every((slot) => {
    const value = scalarSlotValue(slot, byPointer.get(slot.pointer));
    // Unit-bearing text is converted in the kernel alone, so it says nothing here.
    return value === undefined || Math.abs(value - slot.base) <= 1e-9 * Math.max(1, Math.abs(slot.base));
  });
};

const levelRank: Readonly<Record<ScalarLevel, number>> = { exact: 0, pose: 1, 'first-order': 2, structural: 3 };

/** A parameter with several slots is only as good as its worst. */
const levelsOf = ({ slots, structural }: Pick<ParametricArtifact, 'slots' | 'structural'>): ParameterLevels => {
  const levels: Record<string, ParameterLevels[string]> = {};
  for (const { pointer, level, reason, detail } of slots) {
    const known = levels[pointer];
    if (known === undefined || levelRank[level] > levelRank[known.level]) {
      levels[pointer] = { level, reason, ...(detail === undefined ? {} : { detail }) };
    }
  }
  for (const { pointer, reason, detail } of structural) {
    levels[pointer] = { level: 'structural', reason, ...(detail === undefined ? {} : { detail }) };
  }
  return levels;
};

/**
 * The levels of the program in hand, or of an answer with none, which says why every parameter is the kernel's. A
 * build with neither yet keeps the levels before it, so the controls do not change with each edit.
 */
const levelsFor = (
  { engine, program, levels }: ParameterLane,
  { artifact }: ShownTable,
  mask: DemotionMask,
): ParameterLevels => {
  if (artifact !== undefined && artifact.capability !== 'traced') {
    return levelsOf(artifact);
  }
  return engine === undefined || program === undefined
    ? levels
    : levelsOf(engine.applyDemotions(program.artifact, mask));
};

/**
 * What a build's words depend on besides its parameters: demotions hold for one source and one set of options. The
 * entry's parameter record is one of the files a build reads, and a commit writes it, so it is left out: its values are
 * compared one by one.
 */
const sourceOf = ({ rendering, request }: ShownTable, evaluateOptions: Values): string | undefined => {
  if (rendering.sourceRevision === undefined) {
    return undefined;
  }
  const { entry, files } = rendering.sourceRevision;
  const { [parameterEntryPath(entry)]: _record, ...sources } = files;
  return canonicalJson({ entry, files: sources, request, evaluateOptions });
};

/**
 * Whether a table was built from the parameter record its values were read from. An agent or another tab can write the
 * record while a build is on its way to the screen, and that build's table says nothing of the new values.
 */
const isBuiltFromRecord = ({ rendering: { sourceRevision }, recordBytes }: ShownTable): boolean =>
  sourceRevision !== undefined &&
  recordBytes !== undefined &&
  // A build that found no record names none.
  (sourceRevision.files[parameterEntryPath(sourceRevision.entry)] ?? 'missing') ===
    (recordBytes === null ? 'missing' : `sha256:${sha256BytesSync(recordBytes)}`);

/** The key a table request's answer is held under. */
export const tableRequestKey = (request: TableRequest): string => canonicalJson(request);

/** What the unit knows of the build a table belongs to. */
export type BuildFacts = Readonly<{
  /** The evaluation the unit's current values were built by, or `undefined` while an edit is on its way. */
  evaluationId: Evaluation['id'] | undefined;
  defaults: Values;
  evaluateOptions: Values;
  /** The last sample of a drag the kernel has a part in: what its tables were built at, over the record. */
  dragged: Values | undefined;
}>;

/** One build of one document. */
export type Build = Readonly<{ documentId: RuntimeDocument['id']; evaluationId: Evaluation['id'] }>;

const buildKey = ({ documentId, evaluationId }: Build): string => canonicalJson([documentId, evaluationId]);

/**
 * Whether the program in hand is this build's own.
 *
 * @param lane - The unit's lane.
 * @param build - The build.
 * @returns `true` when it is.
 */
export function isProgramOfBuild({ program }: ParameterLane, build: Build | undefined): boolean {
  return program !== undefined && build !== undefined && program.build === buildKey(build);
}

/**
 * The lane once its document has closed: no table, program or answer outlives the document that made it, and what this
 * session learnt of its sources stays.
 *
 * @param lane - The unit's lane.
 * @returns The next lane.
 */
export function withoutTables({ engine, demotions, tablePanes, comparisons }: ParameterLane): ParameterLane {
  return { ...emptyParameterLane, engine, demotions, tablePanes, comparisons };
}

/**
 * A pane no longer shows a table. The program stays, to check the tables that follow in other panes.
 *
 * @param lane - The unit's lane.
 * @param viewer - The pane.
 * @returns The next lane; the same one when the pane showed no table.
 */
export function leaveTable(lane: ParameterLane, viewer: string): ParameterLane {
  const { [viewer]: left, ...shown } = lane.shown;
  return left === undefined ? lane : { ...lane, shown };
}

/**
 * The panes that draw a preview: those with the table it was planned from on screen. Panes get a new build's table one
 * by one, and each keeps the preview until its own.
 *
 * @param lane - The unit's lane.
 * @param preview - The preview.
 * @returns The panes.
 */
export function panesOfPreview(
  { shown }: ParameterLane,
  { content }: Pick<TablePreview, 'content'>,
): readonly string[] {
  return Object.keys(shown).filter((viewer) => shown[viewer]?.content === content);
}

/** How many kernel answers of a drag are kept: a pointer that turns back finds those of the way out. */
const keptAnchors = 8;

/** The anchors once a table is on screen: a committed one begins them anew, and one of a drag joins those before it. */
const withAnchor = (
  anchors: ParameterAnchors,
  shown: ShownTable,
  { source, evaluationId, defaults }: Pick<BuildFacts, 'evaluationId' | 'defaults'> & { source: string | undefined },
): ParameterAnchors => {
  const { documentId, rendering, content, table } = shown;
  if (shown.isAnchor !== true || source === undefined) {
    return noAnchors;
  }
  const build = buildKey({ documentId, evaluationId: rendering.evaluationId });
  if (anchors.builds.some((known) => known.build === build)) {
    // The pane beside shows it already, or the same table came with its program.
    const isSame = anchors.builds.some((known) => known.content === content);
    const builds = anchors.builds.map((known) => (known.build === build ? { ...known, content, table } : known));
    return isSame ? anchors : { ...anchors, builds };
  }
  const sample = anchors.samples.find((known) => known.build === build)?.sample;
  if (
    rendering.transient ? sample === undefined : rendering.evaluationId !== evaluationId || !isBuiltFromRecord(shown)
  ) {
    // Nothing says what it was built at.
    return rendering.transient ? anchors : noAnchors;
  }
  const values = merged(merged(defaults, sample?.record ?? shown.record), sample?.parameters ?? {}) as Values;
  const newest: AnchorBuild = { build, content, table, hash: rendering.hash, values };
  if (!rendering.transient) {
    return { ...noAnchors, source, builds: [newest] };
  }
  const before = anchors.source === source ? anchors.builds : [];
  return { ...anchors, source, builds: [newest, ...before].slice(0, keptAnchors) };
};

/**
 * The kernel has evaluated a sample of the drag: the table that comes of it is an anchor at the sample's values.
 *
 * @param lane - The unit's lane.
 * @param build - The evaluation, and the document it is of.
 * @param sample - The sample it was sent.
 * @returns The next lane; the same one where no pane allows an estimate.
 */
export function noteSample(lane: ParameterLane, build: Build, sample: TableSample): ParameterLane {
  const { anchors } = lane;
  return anchors.builds.length === 0
    ? lane
    : {
        ...lane,
        anchors: {
          ...anchors,
          samples: [{ build: buildKey(build), sample }, ...anchors.samples].slice(0, keptAnchors),
        },
      };
}

/** Whether the panes show different answers of the drag: each gets the next one in its own time. */
export const isBetweenAnswers = ({ shown, anchors }: ParameterLane, viewers: readonly string[]): boolean =>
  viewers.some((viewer) => shown[viewer]?.content !== anchors.builds[0]?.content) &&
  viewers.every((viewer) => anchors.builds.some(({ content }) => content === shown[viewer]?.content));

/**
 * A pane's table came on screen. A committed table is to be compared with the program before it, whether it was
 * just built or came from a cache; one that carries its own program is planned with once that is done. A drag's table
 * is not compared, because its release's will be, but its own program takes the drag over from the kernel.
 *
 * @param lane - The unit's lane.
 * @param change - The pane, and its table.
 * @param facts - What the unit knows of the build.
 * @returns The next lane.
 */
export function showTable(
  lane: ParameterLane,
  { viewer, shown }: Readonly<{ viewer: string; shown: ShownTable }>,
  { evaluationId, defaults, evaluateOptions, dragged }: BuildFacts,
): ParameterLane {
  const source = sourceOf(shown, evaluateOptions);
  const next: ParameterLane = {
    ...lane,
    shown: { ...lane.shown, [viewer]: shown },
    anchors: withAnchor(lane.anchors, shown, { source, evaluationId, defaults }),
  };
  const { transient } = shown.rendering;
  // The values of a table an edit has already superseded are not known.
  if (shown.rendering.evaluationId !== evaluationId || source === undefined || !isBuiltFromRecord(shown)) {
    return next;
  }
  const committed = merged(defaults, shown.record) as Values;
  const values = transient && dragged !== undefined ? (merged(committed, dragged) as Values) : committed;
  let program = lane.program?.source === source ? lane.program : undefined;
  const mask = lane.demotions[source] ?? {};
  let { comparisons, compared } = lane;
  const { engine } = lane;
  const build = buildKey({ documentId: shown.documentId, evaluationId });
  if (program !== undefined && !transient) {
    const changed = changedValues(program.values, values);
    // Where no value changed a program claims nothing, and a build's second answer has the table of its first.
    if (Object.keys(changed).length > 0 && (compared?.previous !== program.content || compared.build !== build)) {
      compared = { previous: program.content, build };
      comparisons = [...comparisons, { ...compared, arrived: shown.content, changed, source }];
    }
  }
  const isUnchecked = lane.unchecked.some((known) => known.source === source && known.build === build);
  if (
    engine !== undefined &&
    !isUnchecked &&
    shown.artifact?.capability === 'traced' &&
    isBuiltAt(engine, shown.artifact, values)
  ) {
    program = { content: shown.content, artifact: shown.artifact, values, source, build };
    // Planning nothing prepares the program's evaluator, so the first drag sample does not wait for it.
    engine.planPreview(engine.applyDemotions(shown.artifact, mask), {});
  }
  return {
    ...next,
    program,
    comparisons,
    compared,
    levels: levelsFor({ ...lane, program }, shown, mask),
  };
}

/**
 * A comparison has ended. The parameters it blames are demoted for the source, in the program on screen too.
 *
 * @param lane - The unit's lane.
 * @param comparison - The comparison.
 * @param check - What it found, or `undefined` when it could not be made: a program nothing vouches for is not used,
 *   the one in hand or the compared build's own, whenever it comes.
 * @returns The next lane.
 */
export function answerComparison(
  lane: ParameterLane,
  comparison: TableComparison,
  check: TableCheck | undefined,
): ParameterLane {
  const { engine, program, shown } = lane;
  const { source, build } = comparison;
  const next: ParameterLane = { ...lane, comparisons: lane.comparisons.filter((other) => other !== comparison) };
  const isOfSource = program?.source === source;
  if (check === undefined) {
    const unchecked = [...lane.unchecked, { source, build }];
    return isOfSource
      ? { ...next, program: undefined, unchecked: [...unchecked, { source, build: program.build }] }
      : { ...next, unchecked };
  }
  const known = lane.demotions[source] ?? {};
  const mask = engine?.addDemotions(known, check) ?? known;
  const answered: ParameterLane = {
    ...next,
    check,
    mismatches: lane.mismatches + (check.outcome === 'differs' ? 1 : 0),
  };
  if (mask === known) {
    return answered;
  }
  // The levels of an artifact with no program are its own, whatever the program before it is found to do.
  const isUntraced = Object.values(shown).some(
    ({ artifact }) => artifact !== undefined && artifact.capability !== 'traced',
  );
  return {
    ...answered,
    demotions: { ...lane.demotions, [source]: mask },
    ...(engine !== undefined && isOfSource && !isUntraced
      ? { levels: levelsOf(engine.applyDemotions(program.artifact, mask)) }
      : {}),
  };
}

/** A build's table whose program is asked for. */
export type AskedTable = Build &
  Readonly<{
    request: TableRequest;
    /** The table itself, when it is on screen and came with its program: only the arithmetic is missing. */
    shown?: ShownTable;
  }>;

/**
 * The table whose program is still to be asked for. It need not be on screen yet: a pane that shows an earlier build's
 * table soon shows this one's, and a program asked for at once is there when the table is. The size of the table on
 * screen decides whether it is within {@link parametricTableLimit}. One answer is kept for each request, so a request is
 * made once for a build. A table that came with its program counts too, until the lane has the arithmetic to use it.
 *
 * @param lane - The unit's lane.
 * @param build - The build of the unit's current values, or `undefined` while an edit is on its way.
 * @returns What to ask for, or `undefined` when there is nothing to ask.
 */
export function tableWithoutProgram(lane: ParameterLane, build: Build | undefined): AskedTable | undefined {
  if (build === undefined) {
    return undefined;
  }
  for (const shown of Object.values(lane.shown)) {
    const { documentId, rendering, request, content, table, artifact } = shown;
    if (
      documentId !== build.documentId ||
      lane.answers[tableRequestKey(request)]?.evaluationId === build.evaluationId
    ) {
      continue;
    }
    if (artifact !== undefined && rendering.evaluationId === build.evaluationId) {
      if (artifact.capability === 'traced' && lane.engine === undefined) {
        return { ...build, request, shown };
      }
    } else if ((artifact === undefined ? content : table.bytes).byteLength <= parametricTableLimit) {
      return { ...build, request };
    }
  }
  return undefined;
}

/** What the second request answered for a table. */
export type TableAnswer = Readonly<{
  asked: AskedTable;
  rendering: SuccessfulRendering | undefined;
  engine?: ParameterLaneEngine;
}>;

/**
 * Keep what the second request answered; the pane shows it in place of the plain table. A table that came with its
 * program is planned with from here on, if a pane still shows it.
 *
 * @param lane - The unit's lane.
 * @param answer - The table asked for, its rendering with a program when there is one, and the arithmetic to use it.
 * @param facts - What the unit knows of the build.
 * @returns The next lane.
 */
export function answerTable(
  lane: ParameterLane,
  { asked, rendering, engine = lane.engine }: TableAnswer,
  facts: BuildFacts,
): ParameterLane {
  const { documentId, evaluationId, shown } = asked;
  const next: ParameterLane = {
    ...lane,
    engine,
    answers: {
      ...lane.answers,
      [tableRequestKey(asked.request)]: { documentId, evaluationId, ...(rendering === undefined ? {} : { rendering }) },
    },
  };
  const viewer = shown === undefined ? undefined : Object.keys(lane.shown).find((pane) => lane.shown[pane] === shown);
  return shown === undefined || viewer === undefined ? next : showTable(next, { viewer, shown }, facts);
}

/**
 * A pane came to a table view, or left it for another view or for good. One that leaves shows no table any more.
 *
 * @param lane - The unit's lane.
 * @param viewer - The pane.
 * @param isTable - Whether the pane is on a table view now.
 * @returns The next lane; the same one when nothing changed.
 */
export function setTablePane(lane: ParameterLane, viewer: string, isTable: boolean): ParameterLane {
  const isKnown = lane.tablePanes.includes(viewer);
  if (isTable) {
    return isKnown ? lane : { ...lane, tablePanes: [...lane.tablePanes, viewer] };
  }
  const left = leaveTable(lane, viewer);
  if (!isKnown) {
    return left;
  }
  const tablePanes = left.tablePanes.filter((pane) => pane !== viewer);
  // With no pane to draw in, the tables of the drag are of no more use.
  return { ...left, tablePanes, ...(tablePanes.length === 0 ? { anchors: noAnchors } : {}) };
}

/** Whether every pane has the program's table on screen, and no check of its source is owed: the only time it can plan. */
const isProgramShown = ({ program, shown, comparisons }: ParameterLane, viewers: readonly string[]): boolean =>
  program !== undefined &&
  !comparisons.some(({ source }) => source === program.source) &&
  Object.values(shown).some(({ content }) => content === program.content) &&
  viewers.every((viewer) => shown[viewer]?.content === program.content);

const noLevels: ParameterLevels = {};
/** Kept by the levels they come from: a row reads its level on every snapshot, and compares it by identity. */
const blockedLevels = new WeakMap<ParameterLevels, Partial<Record<LaneBlock, ParameterLevels>>>();
const withBlock = (levels: ParameterLevels, blocked: LaneBlock): ParameterLevels => {
  const known = blockedLevels.get(levels);
  const next =
    known?.[blocked] ??
    Object.fromEntries(
      Object.entries(levels).map(([pointer, entry]) => [
        pointer,
        entry.level === 'exact' || entry.level === 'pose' ? { ...entry, blocked } : entry,
      ]),
    );
  blockedLevels.set(levels, { ...known, [blocked]: next });
  return next;
};

/** The last answer for a record: every row asks on every snapshot, and a plan runs the program. */
const recordPlans = new WeakMap<
  Values,
  Readonly<{ program: unknown; mask: unknown; defaults: Values; isDrawn: boolean }>
>();

/**
 * Whether the program can draw the record's values: every drag is planned over them, so one it cannot draw, as a value
 * committed past a guard, sends each drag to the kernel until that commit's own table is on screen.
 */
const isRecordDrawn = (
  lane: ParameterLane,
  record: Values | undefined,
  facts: Readonly<{ viewers: readonly string[]; defaults: Values }>,
): boolean => {
  const { program } = lane;
  if (record === undefined || program === undefined) {
    return true;
  }
  const mask = lane.demotions[program.source];
  const known = recordPlans.get(record);
  if (known?.program === program && known.mask === mask && known.defaults === facts.defaults) {
    return known.isDrawn;
  }
  const plan = planTableStep(lane, { parameters: {}, record }, facts);
  const isDrawn = plan !== undefined && 'preview' in plan;
  recordPlans.set(record, { program, mask, defaults: facts.defaults, isDrawn });
  return isDrawn;
};

/**
 * What a drag of each parameter does at this moment, on the terms {@link planTableStep} plans one.
 *
 * @param lane - The unit's lane.
 * @param facts - Every pane that presents the unit, the source's defaults and the record's current values, which can be
 *   ahead of the table on screen, whether the kernel answers the drag in hand, and whether the last build failed, after
 *   which the unit follows no drag.
 * @returns The levels, the same object while nothing changes; empty while no pane is on a table view.
 */
export function currentLevels(
  lane: ParameterLane,
  {
    viewers,
    defaults,
    record,
    isKernelDrag,
    isFailed,
  }: Readonly<{
    viewers: readonly string[];
    defaults: Values;
    record: Values | undefined;
    isKernelDrag: boolean;
    isFailed: boolean;
  }>,
): ParameterLevels {
  const { levels, tablePanes, shown } = lane;
  if (tablePanes.length === 0) {
    return noLevels;
  }
  if (isFailed) {
    return withBlock(levels, 'failed-build');
  }
  if (!isKernelDrag && isProgramShown(lane, viewers) && isRecordDrawn(lane, record, { viewers, defaults })) {
    return levels;
  }
  // Tables asked for with other options are never the program's; a table on its way to a pane soon is.
  const isOtherView =
    viewers.some((viewer) => !tablePanes.includes(viewer)) ||
    new Set(Object.values(shown).map(({ request }) => tableRequestKey(request))).size > 1;
  return withBlock(levels, isOtherView ? 'other-view' : 'no-program');
}

/** One drag sample. */
export type TableSample = Readonly<{
  parameters: Record<string, unknown>;
  /** The record's current values, which can be ahead of the table on screen. */
  record?: Values;
  isKernelFree?: boolean;
}>;

/** The program's answer to a sample, whatever is on screen: every parameter that differs from its table's build. */
const planSample = (
  { program, demotions }: ParameterLane,
  engine: ParameterLaneEngine,
  { parameters, record, defaults }: TableSample & Readonly<{ defaults: Values }>,
): ScalarPreviewPlan | undefined => {
  if (program === undefined) {
    return undefined;
  }
  const committed = record === undefined ? program.values : (merged(defaults, record) as Values);
  return engine.planPreview(
    engine.applyDemotions(program.artifact, demotions[program.source] ?? {}),
    changedValues(program.values, merged(committed, parameters) as Values),
  );
};

/**
 * Plan a drag sample with the program: every parameter that differs from its table's build, not only the dragged one.
 *
 * @param lane - The unit's lane.
 * @param sample - The sample.
 * @param facts - The source's defaults, and every pane that presents the unit. A pane showing anything but the
 *   program's table would stand still in the program lane, so the kernel answers for all of them.
 * @returns The preview, or why the kernel answers; `undefined` when the unit has no program on screen.
 */
export function planTableStep(
  lane: ParameterLane,
  sample: TableSample,
  { viewers, defaults }: Readonly<{ viewers: readonly string[]; defaults: Values }>,
): Readonly<{ preview: TablePreview }> | Readonly<{ step: ParameterLaneStep }> | undefined {
  const { engine, program } = lane;
  const shown = Object.values(lane.shown).find(({ content }) => content === program?.content);
  if (engine === undefined || program === undefined || shown === undefined || !isProgramShown(lane, viewers)) {
    return undefined;
  }
  const plan = planSample(lane, engine, { ...sample, defaults });
  if (plan === undefined) {
    return undefined;
  }
  if (plan.lane === 'program') {
    const { parameters, record, isKernelFree = false } = sample;
    const { hash } = shown.rendering;
    return { preview: { hash, content: program.content, plan, parameters, record, isKernelFree } };
  }
  return {
    step:
      plan.lane === 'anchors'
        ? { lane: 'kernel', causes: [], approximate: plan.approximate }
        : { lane: 'kernel', causes: plan.causes },
  };
}

/**
 * What a drag sample waits for that the program of the build in hand would draw: the `check` of an arrived table, or that
 * `program` itself, on its way from the kernel or to a pane.
 */
export type LaneWait = 'check' | 'program';

/** Every pane that presents the unit, the source's defaults, and the build of the unit's current values. */
type WaitFacts = Readonly<{ viewers: readonly string[]; defaults: Values; build: Build | undefined }>;

/**
 * Whether the build's program can be expected to draw a sample: the one before it does, or nothing says otherwise. It
 * plans the sample, so ask {@link awaitedByLane} first.
 *
 * @param lane - The unit's lane.
 * @param sample - The sample.
 * @param facts - What the unit knows of the build.
 * @returns Whether waiting for that program is of use to the sample.
 */
export const isDrawExpected = (
  lane: ParameterLane,
  sample: TableSample,
  { defaults, build }: Pick<WaitFacts, 'defaults' | 'build'>,
): boolean => {
  const { engine, program, levels, unchecked } = lane;
  if (build === undefined) {
    return false;
  }
  if (engine !== undefined && program !== undefined) {
    return planSample(lane, engine, { ...sample, defaults })?.lane === 'program';
  }
  return (
    !unchecked.some((known) => known.build === buildKey(build)) &&
    scalarPointers(sample.parameters).every(([pointer]) =>
      [undefined, 'exact', 'pose'].includes(levels[pointer]?.level),
    )
  );
};

/**
 * What is on its way to the panes, whatever the sample. It plans nothing.
 *
 * @param lane - The unit's lane.
 * @param facts - Every pane that presents the unit, and the build of its current values.
 * @returns `undefined` when waiting would change nothing for any sample: a pane that shows something else, or a build
 *   that has no program.
 */
export function awaitedByLane(
  lane: ParameterLane,
  { viewers, build }: Pick<WaitFacts, 'viewers' | 'build'>,
): LaneWait | undefined {
  const { program, comparisons, answers } = lane;
  const panes = viewers.flatMap((viewer) => lane.shown[viewer] ?? []);
  const [first] = panes;
  if (build === undefined || first === undefined || panes.length < viewers.length) {
    return undefined;
  }
  const request = tableRequestKey(first.request);
  if (panes.some((pane) => tableRequestKey(pane.request) !== request)) {
    return undefined;
  }
  if (program !== undefined && comparisons.some(({ source }) => source === program.source)) {
    return 'check';
  }
  if (tableWithoutProgram(lane, build) !== undefined) {
    return 'program';
  }
  const answer = answers[request];
  const content = answer?.evaluationId === build.evaluationId ? answer.rendering?.artifact.content : undefined;
  // On every screen and still not planned with, it is of no use to a drag.
  return content !== undefined && panes.some((pane) => pane.content !== content) ? 'program' : undefined;
}

/**
 * What a sample that {@link planTableStep} does not draw waits for.
 *
 * @param lane - The unit's lane.
 * @param sample - The sample.
 * @param facts - The source's defaults, every pane that presents the unit, and the build of its current values.
 * @returns `undefined` when waiting would change nothing: a value past a guard, a pane that shows something else, a check
 *   that could not be made, or a build that has no program.
 */
export function awaitedByStep(lane: ParameterLane, sample: TableSample, facts: WaitFacts): LaneWait | undefined {
  const awaited = awaitedByLane(lane, facts);
  return awaited !== undefined && isDrawExpected(lane, sample, facts) ? awaited : undefined;
}
