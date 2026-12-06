import type { DynamicToolUIPart } from 'ai';
import type { z } from 'zod';
import { isRecord } from '@taucad/utils/schema';
import { uiMessageTools } from '#schemas/tool-input.registry.js';
import {
  normalizeProjectPathToolInputAliases,
  normalizeProjectPathToolOutputAliases,
} from '#schemas/tools/project-path-input-normalizer.js';
import type { MyMessagePart, MyUIMessage } from '#types/message.types.js';
import type { ToolInvocation, ToolName } from '#types/tool.types.js';

/*
 * Display admission of tool parts (chat tool part isolation blueprint R3, "The gate"). A part reaches a card only
 * when it is valid for its state (`interrupted-tool-call-contract.md` rule 2); any other part is demoted to the
 * `output-error` form every card already renders. The gate demotes and never repairs: the fold, the host log and the
 * outgoing transcript are unchanged, and the received value is kept in `rawInput`. It is synchronous, total for any
 * JSON value (TPI-8) and pure; memoization is the caller's, through a cache it passes (TPI-7). The one memo it keeps
 * itself is of its own results, by identity, so a part it already admitted is admitted again for free when a card is
 * mounted (blueprint WP4, "The seam").
 *
 * The gate is also the only producer of an admitted part (TPI-2): a card takes an `AdmittedToolPart<K>`, which only
 * `admitToolPart` returns, in its `rendering`. The rendering is the part as a card reads it: a preliminary result shown
 * as still running, a retired tool's part as a dynamic one, and an MCP part that names a registered tool, and meets its
 * schemas, as that tool's own part.
 */

declare const admittedPartMark: unique symbol;

/**
 * The mark only the gate puts on a part: a part with it has been judged valid for its state. Type-only, nothing at
 * runtime carries it.
 * @public
 */
export type AdmittedPartMark = Readonly<{ [admittedPartMark]: true }>;

/** A registered tool's part as a card reads it, admitted by the gate (TPI-2). @public */
export type AdmittedToolPart<K extends ToolName> = ToolInvocation<K> & AdmittedPartMark;

/** A dynamic (external, MCP or retired) tool part as the generic external card reads it, admitted by the gate. @public */
export type AdmittedDynamicToolPart = DynamicToolUIPart & AdmittedPartMark;

/** A registered tool's admitted part, with the name its card is found by. @public */
export type AdmittedRegisteredToolRendering<K extends ToolName> = Readonly<{
  kind: 'tool';
  name: K;
  part: AdmittedToolPart<K>;
}>;

/**
 * What a tool part renders as: a registered tool's own card, by name, or the generic external card for a dynamic part
 * (an external agent's tool, an MCP tool Tau does not present natively, or a retired tool).
 * @public
 */
export type AdmittedToolRendering =
  | { readonly [K in ToolName]: AdmittedRegisteredToolRendering<K> }[ToolName]
  | Readonly<{ kind: 'dynamic'; part: AdmittedDynamicToolPart }>;

/** A tool part of a message: a registered (or retired) static tool's, or a dynamic one. @public */
export type ToolMessagePart = Extract<MyMessagePart, { toolCallId: unknown }>;

/**
 * Whether a message part is a tool part, the parts the gate judges and renders.
 *
 * @param part - A message part.
 * @returns True for a `tool-*` or `dynamic-tool` part.
 * @public
 */
export const isToolMessagePart = (part: MyMessagePart): part is ToolMessagePart =>
  part.type === 'dynamic-tool' || part.type.startsWith('tool-');

/** The text a demoted part shows in place of its error (OQ1). @public */
export const unreadableToolPartText = "Tau couldn't read this step's record.";

/** Why a part was not admitted as it is: its input, its output, or the shape of the part itself. @public */
export type ToolPartAdmissionReason = 'input' | 'output' | 'shape';

/**
 * One schema issue as the gate records it: the Zod issue code and the schema keys of its path, where a key the
 * schema does not declare (a record's own key) is `*`. Never a message or a received value.
 * @public
 */
export type ToolPartAdmissionIssue = Readonly<{ code: string; path: ReadonlyArray<string | number> }>;

/**
 * What the gate did with a part it did not admit as it is: `demoted` to the fixed `output-error` form, or, for an MCP
 * part that names a registered tool, shown on the `generic` external card instead of the native one.
 * @public
 */
export type ToolPartDemotion = Readonly<{
  outcome: 'demoted' | 'generic';
  reason: ToolPartAdmissionReason;
  /** The received state, or `unknown` when it is not a string. */
  partState: string;
  toolCallId: Extract<MyMessagePart, { toolCallId: unknown }>['toolCallId'] | undefined;
  issues: readonly ToolPartAdmissionIssue[];
  /** The part as received: for its identity and its allowlisted label, never for a report. */
  received: MyMessagePart;
}>;

/**
 * A part as the transcript may show it, what the gate did to it when it was not admitted as it is, and, for a tool
 * part, what it renders as.
 * @public
 */
export type ToolPartAdmission = Readonly<{
  part: MyMessagePart;
  demotion: ToolPartDemotion | undefined;
  /** The admitted part a card reads, for a tool part the gate could name; `undefined` for any other part. */
  rendering: AdmittedToolRendering | undefined;
}>;

/** A message as the transcript may show it, with each part the gate did not admit as it is. @public */
export type MessageAdmission = Readonly<{
  message: MyUIMessage;
  demotions: ReadonlyArray<ToolPartDemotion & Readonly<{ partIndex: number }>>;
}>;

/**
 * The caller's memo: an unchanged part or message object is admitted once. The fold keeps an unchanged part as the
 * same object, so a long transcript re-presented costs one lookup per message.
 * @public
 */
export type ToolPartAdmissionCache = Readonly<{
  parts: WeakMap<WeakKey, ToolPartAdmission>;
  messages: WeakMap<WeakKey, MessageAdmission>;
}>;

/** How a part or message is admitted. @public */
export type ToolPartAdmissionContext = Readonly<{ cache?: ToolPartAdmissionCache }>;

/**
 * A new admission memo, for a caller that presents transcripts repeatedly.
 *
 * @returns An empty cache.
 * @public
 */
export const createToolPartAdmissionCache = (): ToolPartAdmissionCache => ({
  parts: new WeakMap(),
  messages: new WeakMap(),
});

type ToolSchemas = Readonly<{ inputSchema: z.ZodType; outputSchema: z.ZodType }>;

type Verdict = Readonly<{ reason: ToolPartAdmissionReason; issues: readonly ToolPartAdmissionIssue[] }>;

/** The states a tool part can be in (`ai` `UIToolInvocation`). */
const toolPartStates: ReadonlySet<unknown> = new Set([
  'input-streaming',
  'input-available',
  'approval-requested',
  'approval-responded',
  'output-available',
  'output-error',
  'output-denied',
]);

/** States whose input is complete and typed (rule 2), apart from `output-available`, which also has an output. */
const completeInputStates: ReadonlySet<unknown> = new Set([
  'input-available',
  'approval-requested',
  'approval-responded',
  'output-denied',
]);

/** States whose part carries an approval the person answers by its id (`ai` `UIToolInvocation`). */
const approvalStates: ReadonlySet<unknown> = new Set(['approval-requested', 'approval-responded', 'output-denied']);

const issueLimit = 10;
const pathDepthLimit = 8;
const unwrapDepthLimit = 16;

const shapeVerdict = (key: string): Verdict => ({ reason: 'shape', issues: [{ code: 'invalid_type', path: [key] }] });

const isRegisteredName = (name: string): name is ToolName & keyof typeof uiMessageTools =>
  Object.hasOwn(uiMessageTools, name);

const registeredTool = (name: string): ToolSchemas | undefined =>
  isRegisteredName(name) ? uiMessageTools[name] : undefined;

const isPlainObject = (value: unknown): boolean => {
  if (!isRecord(value)) {
    return false;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

/* ---------------------------------------------------------------------------------------------------------------
 * Issue paths: schema keys only. A Zod path holds the received keys, and a record's keys are content (a parameter
 * name, a file name), so each key is kept only where the schema declares it.
 * ------------------------------------------------------------------------------------------------------------- */

const definitionOf = (schema: unknown): Record<string, unknown> | undefined => {
  const internals = isRecord(schema) ? schema['_zod'] : undefined;
  const definition = isRecord(internals) ? internals['def'] : undefined;
  return isRecord(definition) ? definition : undefined;
};

/** The schemas a value at this schema may be checked by, through wrappers and union arms. */
const unwrapped = (schema: unknown, depth = 0): readonly unknown[] => {
  const definition = definitionOf(schema);
  if (definition === undefined || depth > unwrapDepthLimit) {
    return [];
  }
  switch (definition['type']) {
    case 'optional':
    case 'nullable':
    case 'default':
    case 'prefault':
    case 'catch':
    case 'readonly':
    case 'nonoptional':
    case 'success': {
      return unwrapped(definition['innerType'], depth + 1);
    }
    case 'pipe': {
      return unwrapped(definition['in'], depth + 1);
    }
    case 'union': {
      const options: unknown = definition['options'];
      return Array.isArray(options) ? options.flatMap((option: unknown) => unwrapped(option, depth + 1)) : [];
    }
    case 'intersection': {
      return [...unwrapped(definition['left'], depth + 1), ...unwrapped(definition['right'], depth + 1)];
    }
    default: {
      return [schema];
    }
  }
};

const declaredChild = (schema: unknown, key: string): unknown => {
  const definition = definitionOf(schema);
  if (definition?.['type'] !== 'object') {
    return undefined;
  }
  const shape: unknown = definition['shape'];
  return isRecord(shape) && Object.hasOwn(shape, key) ? shape[key] : undefined;
};

const indexedChild = (schema: unknown, index: number): unknown => {
  const definition = definitionOf(schema);
  if (definition?.['type'] === 'array') {
    return definition['element'];
  }
  const items: unknown = definition?.['type'] === 'tuple' ? definition['items'] : undefined;
  return Array.isArray(items) ? (items as readonly unknown[])[index] : undefined;
};

const valueChild = (schema: unknown): unknown => {
  const definition = definitionOf(schema);
  return definition?.['type'] === 'record' ? definition['valueType'] : undefined;
};

const schemaPath = (schema: unknown, path: readonly PropertyKey[]): Array<string | number> => {
  let candidates = unwrapped(schema);
  const keys: Array<string | number> = [];
  for (const key of path.slice(0, pathDepthLimit)) {
    if (typeof key === 'number') {
      keys.push(key);
      candidates = candidates.flatMap((candidate) => unwrapped(indexedChild(candidate, key)));
      continue;
    }
    const declared = typeof key === 'string' ? candidates.map((candidate) => declaredChild(candidate, key)) : [];
    if (typeof key === 'string' && declared.some((child) => child !== undefined)) {
      keys.push(key);
      candidates = declared.flatMap((child) => unwrapped(child));
      continue;
    }
    keys.push('*');
    candidates = candidates.flatMap((candidate) => unwrapped(valueChild(candidate)));
  }
  return keys;
};

/**
 * Check a value against a schema: `undefined` when it passes, its issues when it does not. A refinement or transform
 * that throws is a defect of the schema, not a readable record: it is an issue, so the gate stays total (TPI-8).
 */
const check = (
  schema: z.ZodType,
  value: unknown,
  field: 'input' | 'output',
): readonly ToolPartAdmissionIssue[] | undefined => {
  try {
    const result = schema.safeParse(value);
    /* A key the schema does not declare is extra, not unreadable: a card reads only declared keys, and recorded
     * results carry such keys (a host's `success` flag on a screenshot result). Only the declared shape decides. */
    const issues = result.success ? [] : result.error.issues.filter((issue) => issue.code !== 'unrecognized_keys');
    return issues.length === 0
      ? undefined
      : issues
          .slice(0, issueLimit)
          .map((issue) => ({ code: issue.code, path: [field, ...schemaPath(schema, issue.path)] }));
  } catch {
    return [{ code: 'exception', path: [field] }];
  }
};

/* ---------------------------------------------------------------------------------------------------------------
 * The rules (blueprint "The gate", Rules).
 * ------------------------------------------------------------------------------------------------------------- */

const isPreliminary = (part: Readonly<Record<string, unknown>>): boolean => part['preliminary'] === true;

/** A part judged against its registered schemas, whatever its type names it (static, or `tau-mcp` native). */
const judgeAgainstSchemas = (
  part: Readonly<Record<string, unknown>>,
  name: string,
  tool: ToolSchemas,
): Verdict | undefined => {
  const { state } = part;
  if (state === 'output-error') {
    return typeof part['errorText'] === 'string' ? undefined : shapeVerdict('errorText');
  }
  if (state === 'input-streaming') {
    return part['input'] === undefined || isPlainObject(part['input'])
      ? undefined
      : { reason: 'input', issues: [{ code: 'invalid_type', path: ['input'] }] };
  }
  const { input } = normalizeProjectPathToolInputAliases(name, part['input']);
  const inputIssues = check(tool.inputSchema, input, 'input');
  if (inputIssues !== undefined) {
    return { reason: 'input', issues: inputIssues };
  }
  /* A preliminary result is progress, not output: it is admitted as `input-available` (`settledToolPart`). */
  if (completeInputStates.has(state) || isPreliminary(part)) {
    return undefined;
  }
  const { input: output } = normalizeProjectPathToolOutputAliases(name, part['output']);
  const outputIssues = check(tool.outputSchema, output, 'output');
  return outputIssues === undefined ? undefined : { reason: 'output', issues: outputIssues };
};

/**
 * A failed call whose input does not meet its schema, as a card may read it: the input cleared into `rawInput` and the
 * error kept (`interrupted-tool-call-contract.md`: `output-error` may preserve malformed input in `rawInput` while
 * clearing canonical `input`). A host rejects a call for its input (TOOL_INPUT_VALIDATION_FAILED) with the input the
 * model sent, and a card reads `input` as typed. `undefined` for any other part: it is shown as it is. Display only.
 */
const failedCallShown = (
  part: Readonly<Record<string, unknown>>,
  name: string,
  tool: ToolSchemas,
): Record<string, unknown> | undefined => {
  if (part['state'] !== 'output-error' || part['input'] === undefined) {
    return undefined;
  }
  const { input } = normalizeProjectPathToolInputAliases(name, part['input']);
  return check(tool.inputSchema, input, 'input') === undefined
    ? undefined
    : { ...part, input: undefined, rawInput: part['input'] };
};

/** The registered native tool an MCP part is presented as, when its Tau metadata names one. */
const tauMcpTool = (
  part: Readonly<Record<string, unknown>>,
): Readonly<{ name: string; tool: ToolSchemas }> | undefined => {
  const metadata = part['toolMetadata'];
  const tau = isRecord(metadata) ? metadata['tau'] : undefined;
  if (!isRecord(tau) || tau['presentation'] !== 'tau-mcp' || typeof tau['nativeName'] !== 'string') {
    return undefined;
  }
  const tool = registeredTool(tau['nativeName']);
  return tool === undefined ? undefined : { name: tau['nativeName'], tool };
};

/** Whether an approval is one a part may carry: an object with a string id. */
const isApproval = (approval: unknown): boolean => isRecord(approval) && typeof approval['id'] === 'string';

/**
 * The structure every tool part shares: a call id, a known state, an error text when it failed, and an approval with
 * an id when its state carries one (or when it carries one at all, as a settled call that was approved does).
 */
const judgeStructure = (part: Readonly<Record<string, unknown>>): Verdict | undefined => {
  if (typeof part['toolCallId'] !== 'string') {
    return shapeVerdict('toolCallId');
  }
  if (!toolPartStates.has(part['state'])) {
    return shapeVerdict('state');
  }
  if (part['state'] === 'output-error' && typeof part['errorText'] !== 'string') {
    return shapeVerdict('errorText');
  }
  return (approvalStates.has(part['state']) || part['approval'] !== undefined) && !isApproval(part['approval'])
    ? shapeVerdict('approval')
    : undefined;
};

/**
 * The terminal `output-error` form. A preliminary flag is dropped: a demoted part is never shown as still running. An
 * approval without an id is dropped too: nothing can answer it.
 */
const demotedPart = ({
  preliminary: _preliminary,
  approval,
  ...part
}: Readonly<Record<string, unknown>>): Record<string, unknown> => ({
  ...part,
  ...(isApproval(approval) ? { approval } : {}),
  state: 'output-error',
  input: undefined,
  rawInput: part['input'] === undefined ? part['rawInput'] : part['input'],
  output: undefined,
  errorText: unreadableToolPartText,
});

/** The MCP part without its native presentation, so the transcript shows it on the generic external card. */
const genericPart = (part: Readonly<Record<string, unknown>>): Record<string, unknown> => {
  const metadata = isRecord(part['toolMetadata']) ? part['toolMetadata'] : {};
  const tau = isRecord(metadata['tau']) ? metadata['tau'] : {};
  const { presentation: _presentation, ...generic } = tau;
  return { ...part, toolMetadata: { ...metadata, tau: generic } };
};

/* ---------------------------------------------------------------------------------------------------------------
 * The rendering: the shown part as a card reads it (blueprint "The seam"). It changes no value the gate judged.
 * ------------------------------------------------------------------------------------------------------------- */

/** A preliminary result is progress, not output: the card shows the call as still running (`settledToolPart`). */
const settledState = (part: Readonly<Record<string, unknown>>): unknown =>
  part['state'] === 'output-available' && isPreliminary(part) ? 'input-available' : part['state'];

const registeredRendering = <K extends ToolName>(
  name: K,
  part: Readonly<Record<string, unknown>>,
): AdmittedToolRendering => {
  const state = settledState(part);
  const shown = state === part['state'] ? part : { ...part, state };
  // SAFETY: the gate judged this part valid for its state against `name`'s registered schemas (or demoted it to the
  // `output-error` form every tool part type has); the mark records exactly that. Only the gate produces it (TPI-2).
  // oxlint-disable-next-line typescript/consistent-type-assertions -- the brand is type-only: the gate is its producer.
  return { kind: 'tool', name, part: shown as unknown as AdmittedToolPart<K> } as AdmittedToolRendering;
};

const dynamicRendering = (part: Readonly<Record<string, unknown>>): AdmittedToolRendering => ({
  kind: 'dynamic',
  // SAFETY: a structurally admitted dynamic part (string `toolName` and `toolCallId`, a known state); its input and
  // output stay `unknown`, as the dynamic part type has them (rule 2).
  // oxlint-disable-next-line typescript/consistent-type-assertions -- the brand is type-only: the gate is its producer.
  part: part as unknown as AdmittedDynamicToolPart,
});

/**
 * What a shown part renders as. A registered static tool renders its own card; a retired tool (a static name the
 * registry no longer holds) the generic card under its own name (`retiredToolPart`); an MCP part that names a
 * registered tool, and kept that presentation through the gate, the tool's own card.
 */
const renderingOf = (shown: MyMessagePart): AdmittedToolRendering | undefined => {
  const part: unknown = shown;
  if (!isRecord(part) || typeof part['type'] !== 'string' || typeof part['toolCallId'] !== 'string') {
    return undefined;
  }
  const { type } = part;
  if (type === 'dynamic-tool') {
    if (typeof part['toolName'] !== 'string') {
      return undefined;
    }
    const native = tauMcpTool(part);
    return native === undefined || !isRegisteredName(native.name)
      ? dynamicRendering(part)
      : registeredRendering(native.name, { ...part, type: `tool-${native.name}` });
  }
  if (!type.startsWith('tool-')) {
    return undefined;
  }
  const name = type.slice('tool-'.length);
  return isRegisteredName(name)
    ? registeredRendering(name, part)
    : dynamicRendering({ ...part, type: 'dynamic-tool', toolName: name });
};

const admitted = (part: MyMessagePart): ToolPartAdmission => ({
  part,
  demotion: undefined,
  rendering: renderingOf(part),
});

/** An admitted part, shown as a card may read it when it is a failed call with invalid input (`failedCallShown`). */
const admittedAs = (received: MyMessagePart, shown: Readonly<Record<string, unknown>> | undefined): ToolPartAdmission =>
  // SAFETY: the received tool part in its own `output-error` state with `input` cleared into `rawInput`, a form every
  // tool part type has.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- a spread of a narrowed record loses its union member.
  admitted(shown === undefined ? received : (shown as MyMessagePart));

const notAdmitted = (
  received: MyMessagePart,
  part: Readonly<Record<string, unknown>>,
  { reason, issues, outcome }: Verdict & Readonly<{ outcome: ToolPartDemotion['outcome'] }>,
): ToolPartAdmission => {
  // SAFETY: the result is the received tool part in the `output-error` form, which every tool part type has (input
  // undefined, `rawInput`, `errorText`), or the received dynamic part with one metadata key removed.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- a spread of a narrowed record loses its union member.
  const shown = (outcome === 'generic' ? genericPart(part) : demotedPart(part)) as MyMessagePart;
  return {
    part: shown,
    demotion: {
      outcome,
      reason,
      partState: typeof part['state'] === 'string' ? part['state'] : 'unknown',
      toolCallId: typeof part['toolCallId'] === 'string' ? part['toolCallId'] : undefined,
      issues,
      received,
    },
    rendering: renderingOf(shown),
  };
};

const judge = (received: MyMessagePart): ToolPartAdmission => {
  const part: unknown = received;
  if (!isRecord(part) || typeof part['type'] !== 'string') {
    return { part: received, demotion: undefined, rendering: undefined };
  }
  const { type } = part;
  const dynamic = type === 'dynamic-tool';
  if (!dynamic && !type.startsWith('tool-')) {
    return { part: received, demotion: undefined, rendering: undefined };
  }
  const structure =
    judgeStructure(part) ?? (dynamic && typeof part['toolName'] !== 'string' ? shapeVerdict('toolName') : undefined);
  if (structure !== undefined) {
    return notAdmitted(received, part, { ...structure, outcome: 'demoted' });
  }
  if (dynamic) {
    /* A dynamic part's input stays `unknown` (rule 2); an MCP part shown as a registered tool meets its schemas. */
    const native = tauMcpTool(part);
    if (native === undefined) {
      return admitted(received);
    }
    const verdict = judgeAgainstSchemas(part, native.name, native.tool);
    return verdict === undefined
      ? admittedAs(received, failedCallShown(part, native.name, native.tool))
      : notAdmitted(received, part, { ...verdict, outcome: 'generic' });
  }
  const name = type.slice('tool-'.length);
  const tool = registeredTool(name);
  /* An unknown static name is a retired tool: its structure is all the transcript reads. */
  if (tool === undefined) {
    return admitted(received);
  }
  const verdict = judgeAgainstSchemas(part, name, tool);
  return verdict === undefined
    ? admittedAs(received, failedCallShown(part, name, tool))
    : notAdmitted(received, part, { ...verdict, outcome: 'demoted' });
};

/**
 * The gate's own results, by the identity of the part it showed: a shown part admitted again (when its card mounts)
 * is the same admission, with no schema parsed. The shown part is valid for its state by construction, so admitting
 * it again would admit it as it is.
 */
const shownAdmissions = new WeakMap<WeakKey, ToolPartAdmission>();

const rememberShown = (admission: ToolPartAdmission): void => {
  const shown: unknown = admission.part;
  if (typeof shown === 'object' && shown !== null && !shownAdmissions.has(shown)) {
    shownAdmissions.set(shown, admission.demotion === undefined ? admission : { ...admission, demotion: undefined });
  }
};

/**
 * Admit one message part for display. A tool part valid for its state is returned as it is (the same object); one
 * that is not becomes the fixed `output-error` form with the received input in `rawInput`, or, for an MCP part shown
 * as a registered tool, the generic external card's form. Any other part is returned as it is. Never throws.
 *
 * A tool part's `rendering` is the admitted part its card reads (TPI-2): this function is the only producer of an
 * `AdmittedToolPart`. A part this function returned is admitted again as the same admission, with nothing parsed.
 *
 * @param part - A message part, as the fold holds it, or as a previous admission showed it.
 * @param context - The caller's memo, keyed by part identity.
 * @returns The part to show, the demotion when the gate did not admit it as it is, and what a tool part renders as.
 * @public
 */
export const admitToolPart = (part: MyMessagePart, context?: ToolPartAdmissionContext): ToolPartAdmission => {
  const key: unknown = part;
  const cacheable = typeof key === 'object' && key !== null;
  const cached = cacheable ? (shownAdmissions.get(key) ?? context?.cache?.parts.get(key)) : undefined;
  if (cached !== undefined) {
    return cached;
  }
  const admission = judge(part);
  if (cacheable) {
    context?.cache?.parts.set(key, admission);
  }
  rememberShown(admission);
  return admission;
};

/**
 * Whether a shown part is one the gate demoted: the fixed `output-error` form (OQ1). A view that leaves a tool's
 * failed record out (the task list's) still shows a demoted one, so a record Tau could not read never disappears.
 *
 * @param part - A message part, as the gate showed it.
 * @returns True for a demoted tool part.
 * @public
 */
export const isUnreadableToolPart = (part: MyMessagePart): boolean =>
  'state' in part && part.state === 'output-error' && 'errorText' in part && part.errorText === unreadableToolPartText;

/**
 * Admit every part of a message for display. An unchanged message, and a message whose parts are all admitted as
 * they are, is returned as the same object.
 *
 * @param message - A message, as the fold holds it.
 * @param context - The caller's memo, keyed by message and part identity.
 * @returns The message to show, and each demotion with its part index.
 * @public
 */
export const admitMessage = (message: MyUIMessage, context?: ToolPartAdmissionContext): MessageAdmission => {
  const key: unknown = message;
  if (!isRecord(key) || !Array.isArray(key['parts'])) {
    return { message, demotions: [] };
  }
  const cached = context?.cache?.messages.get(key);
  if (cached !== undefined) {
    return cached;
  }
  let parts: MyMessagePart[] | undefined;
  const demotions: Array<ToolPartDemotion & Readonly<{ partIndex: number }>> = [];
  for (const [partIndex, part] of message.parts.entries()) {
    const admission = admitToolPart(part, context);
    if (admission.demotion !== undefined) {
      demotions.push({ ...admission.demotion, partIndex });
    }
    if (admission.part !== part) {
      parts ??= [...message.parts];
      parts[partIndex] = admission.part;
    }
  }
  const admission: MessageAdmission = { message: parts === undefined ? message : { ...message, parts }, demotions };
  context?.cache?.messages.set(key, admission);
  return admission;
};
