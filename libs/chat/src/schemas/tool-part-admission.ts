import type { z } from 'zod';
import { isRecord } from '@taucad/utils/schema';
import { uiMessageTools } from '#schemas/tool-input.registry.js';
import {
  normalizeProjectPathToolInputAliases,
  normalizeProjectPathToolOutputAliases,
} from '#schemas/tools/project-path-input-normalizer.js';
import type { MyMessagePart, MyUIMessage } from '#types/message.types.js';

/*
 * Display admission of tool parts (chat tool part isolation blueprint R3, "The gate"). A part reaches a card only
 * when it is valid for its state (`interrupted-tool-call-contract.md` rule 2); any other part is demoted to the
 * `output-error` form every card already renders. The gate demotes and never repairs: the fold, the host log and the
 * outgoing transcript are unchanged, and the received value is kept in `rawInput`. It is synchronous, total for any
 * JSON value (TPI-8) and pure; memoization is the caller's, through a cache it passes (TPI-7).
 */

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

/** A part as the transcript may show it, and what the gate did to it when it was not admitted as it is. @public */
export type ToolPartAdmission = Readonly<{ part: MyMessagePart; demotion: ToolPartDemotion | undefined }>;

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

const issueLimit = 10;
const pathDepthLimit = 8;
const unwrapDepthLimit = 16;

const shapeVerdict = (key: string): Verdict => ({ reason: 'shape', issues: [{ code: 'invalid_type', path: [key] }] });

const registeredTool = (name: string): ToolSchemas | undefined =>
  Object.hasOwn(uiMessageTools, name) ? uiMessageTools[name as keyof typeof uiMessageTools] : undefined;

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

/** The structure every tool part shares: a call id, a known state, and an error text when it failed. */
const judgeStructure = (part: Readonly<Record<string, unknown>>): Verdict | undefined => {
  if (typeof part['toolCallId'] !== 'string') {
    return shapeVerdict('toolCallId');
  }
  if (!toolPartStates.has(part['state'])) {
    return shapeVerdict('state');
  }
  return part['state'] === 'output-error' && typeof part['errorText'] !== 'string'
    ? shapeVerdict('errorText')
    : undefined;
};

/** The terminal `output-error` form. A preliminary flag is dropped: a demoted part is never shown as still running. */
const demotedPart = ({
  preliminary: _preliminary,
  ...part
}: Readonly<Record<string, unknown>>): Record<string, unknown> => ({
  ...part,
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

const admitted = (part: MyMessagePart): ToolPartAdmission => ({ part, demotion: undefined });

const notAdmitted = (
  received: MyMessagePart,
  part: Readonly<Record<string, unknown>>,
  { reason, issues, outcome }: Verdict & Readonly<{ outcome: ToolPartDemotion['outcome'] }>,
): ToolPartAdmission => ({
  // SAFETY: the result is the received tool part in the `output-error` form, which every tool part type has (input
  // undefined, `rawInput`, `errorText`), or the received dynamic part with one metadata key removed.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- a spread of a narrowed record loses its union member.
  part: (outcome === 'generic' ? genericPart(part) : demotedPart(part)) as MyMessagePart,
  demotion: {
    outcome,
    reason,
    partState: typeof part['state'] === 'string' ? part['state'] : 'unknown',
    toolCallId: typeof part['toolCallId'] === 'string' ? part['toolCallId'] : undefined,
    issues,
    received,
  },
});

const judge = (received: MyMessagePart): ToolPartAdmission => {
  const part: unknown = received;
  if (!isRecord(part) || typeof part['type'] !== 'string') {
    return admitted(received);
  }
  const { type } = part;
  const dynamic = type === 'dynamic-tool';
  if (!dynamic && !type.startsWith('tool-')) {
    return admitted(received);
  }
  const structure =
    judgeStructure(part) ?? (dynamic && typeof part['toolName'] !== 'string' ? shapeVerdict('toolName') : undefined);
  if (structure !== undefined) {
    return notAdmitted(received, part, { ...structure, outcome: 'demoted' });
  }
  if (dynamic) {
    /* A dynamic part's input stays `unknown` (rule 2); an MCP part shown as a registered tool meets its schemas. */
    const native = tauMcpTool(part);
    const verdict = native === undefined ? undefined : judgeAgainstSchemas(part, native.name, native.tool);
    return verdict === undefined ? admitted(received) : notAdmitted(received, part, { ...verdict, outcome: 'generic' });
  }
  const name = type.slice('tool-'.length);
  const tool = registeredTool(name);
  /* An unknown static name is a retired tool: its structure is all the transcript reads. */
  const verdict = tool === undefined ? undefined : judgeAgainstSchemas(part, name, tool);
  return verdict === undefined ? admitted(received) : notAdmitted(received, part, { ...verdict, outcome: 'demoted' });
};

/**
 * Admit one message part for display. A tool part valid for its state is returned as it is (the same object); one
 * that is not becomes the fixed `output-error` form with the received input in `rawInput`, or, for an MCP part shown
 * as a registered tool, the generic external card's form. Any other part is returned as it is. Never throws.
 *
 * @param part - A message part, as the fold holds it.
 * @param context - The caller's memo, keyed by part identity.
 * @returns The part to show, and the demotion when the gate did not admit it as it is.
 * @public
 */
export const admitToolPart = (part: MyMessagePart, context?: ToolPartAdmissionContext): ToolPartAdmission => {
  const key: unknown = part;
  const cacheable = typeof key === 'object' && key !== null;
  const cached = cacheable ? context?.cache?.parts.get(key) : undefined;
  if (cached !== undefined) {
    return cached;
  }
  const admission = judge(part);
  if (cacheable) {
    context?.cache?.parts.set(key, admission);
  }
  return admission;
};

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
