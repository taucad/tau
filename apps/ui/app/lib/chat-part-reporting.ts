/* eslint-disable @typescript-eslint/naming-convention -- Sentry tag and context keys are snake_case wire names. */
import type { ToolName } from '@taucad/chat';
import { uiMessageTools } from '@taucad/chat';
import { recordErrorDetails } from '#lib/error-details.js';
import { reportUiError } from '#lib/error-reporting.js';

/*
 * Chat tool part reports (chat tool part isolation blueprint R2, "Sentry behaviour"). A part that fails to render is
 * `chat.tool_part_failed` at `error`; a part the gate demotes is `chat.tool_part_unreadable` at `warning`. Each is
 * sent once per part identity (`ErrorDetails.dedupeKey`), grouped by tool, and carries no chat content: no message
 * text, input, output, `errorText`, Zod message, received value or original exception message. The tool is named
 * only from the registry (agent-observability policy § 5). Loaded with the lazy chat only, never on Home's path.
 */

/**
 * How a part names its tool: a registry tool, a dynamic tool, a registry tool under MCP, or a retired tool; or, for a
 * failure that is not a tool's, a whole message (ring 2) or a part that is not a tool part.
 */
export type ToolKind = 'static' | 'dynamic' | 'external' | 'retired' | 'message' | 'part';

/** The tool label a report carries, from the allowlist. */
export type ToolPartLabel = Readonly<{ tool: string; toolKind: ToolKind }>;

/** Which containment ring caught a failure. */
export type ToolPartBoundary = 'part' | 'message' | 'panel';

/** Where the failed part was shown. */
export type ToolPartSurface = 'transcript' | 'packages-panel';

/** Why the gate demoted a part. */
export type ToolPartUnreadableReason = 'input' | 'output' | 'shape';

/** The part a report is about: random ids, never content. */
type ToolPartIdentity = Readonly<{
  /** The tool, as the part names it; reported only through {@link reportableToolLabel}. */
  tool: string;
  toolKind: ToolKind;
  /** The part's state; reported only when it is a state the SDK defines. */
  partState: string;
  // oxlint-disable-next-line tau-lint/branded-id-signature -- the AI SDK's message part ids, which have no id kind yet; reported only as context, never as tags.
  chatId?: string;
  // oxlint-disable-next-line tau-lint/branded-id-signature -- the AI SDK's message part ids, which have no id kind yet; reported only as context, never as tags.
  messageId: string;
  // oxlint-disable-next-line tau-lint/branded-id-signature -- the AI SDK's message part ids, which have no id kind yet; reported only as context, never as tags.
  toolCallId?: string;
  partIndex?: number;
}>;

/** What the boundary knows of a part that failed to render. */
export type ToolPartFailureContext = ToolPartIdentity &
  Readonly<{
    boundary: ToolPartBoundary;
    surface: ToolPartSurface;
    /** React's component stack: component names only. */
    componentStack?: string;
  }>;

/** One schema issue: its Zod code and the schema keys of its path, never its message or the received value. */
export type ToolPartIssue = Readonly<{ code: string; path: readonly PropertyKey[] }>;

/** What the gate knows of a part it demoted. */
export type ToolPartUnreadableContext = ToolPartIdentity &
  Readonly<{
    reason: ToolPartUnreadableReason;
    /** The schema issues; the caller passes schema keys only (a record's own keys as `*`). */
    issues?: readonly ToolPartIssue[];
  }>;

const failedEvent = 'chat.tool_part_failed';
const unreadableEvent = 'chat.tool_part_unreadable';

/** The states a tool part can be in (`ai` `UIToolInvocation`); any other value is reported as `unknown`. */
const partStates = new Set([
  'input-streaming',
  'input-available',
  'approval-requested',
  'approval-responded',
  'output-available',
  'output-error',
  'output-denied',
]);

const identifierPattern = /^[A-Za-z_$][\w$]{0,63}$/u;
const idPattern = /^[\w.:-]{1,128}$/u;
const codePattern = /^[\w.-]{1,64}$/u;
const pathKeyPattern = /^[\w$-]{1,64}$/u;
/** The most issues, and path keys per issue, one report carries. */
const issueLimit = 10;
const pathDepthLimit = 8;

/** The part types a non-tool part reports under, as `part:<type>`: a fixed set, never the part's own type string. */
const reportablePartTypes = new Set(['text', 'reasoning', 'file', 'source-url', 'source-document', 'step-start']);

/**
 * The label a non-tool part reports under: `part:<type>`, where `<type>` is `text`, `reasoning`, `file`, `source-url`,
 * `source-document`, `data` (any `data-*` part), `step-start` or `other`.
 *
 * @param type - The part's type, as received (with or without `part:`).
 * @returns The allowlisted label.
 */
const partTypeLabel = (type: unknown): string => {
  const name = typeof type === 'string' && type.startsWith('part:') ? type.slice('part:'.length) : type;
  if (typeof name === 'string' && reportablePartTypes.has(name)) {
    return `part:${name}`;
  }
  return typeof name === 'string' && (name === 'data' || name.startsWith('data-')) ? 'part:data' : 'part:other';
};

/** The label a whole message reports under, when ring 2 catches its failure. */
export const messageLabel: ToolPartLabel = { tool: 'message', toolKind: 'message' };

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null;

/**
 * Whether a name is a tool in Tau's registry (`uiMessageTools`).
 *
 * @param name - The candidate.
 * @returns Whether it is a registered `ToolName`.
 */
export const isRegisteredToolName = (name: unknown): name is ToolName =>
  typeof name === 'string' && Object.hasOwn(uiMessageTools, name);

/**
 * The allowlisted label for a tool a caller names: a registered `ToolName` for a static part, `dynamic`,
 * `external:<nativeName>` when the native name is registered, or `retired`; `message` for a whole message, and
 * `part:<type>` from a fixed set for a part that is not a tool part. A name the registry does not hold, such as a
 * free-form MCP tool name, is never returned.
 *
 * @param tool - The tool as the part names it (for an external part, its native name, with or without `external:`).
 * @param toolKind - How the part names it.
 * @returns The label and its kind, corrected where the name is not allowed.
 */
export const reportableToolLabel = (tool: string, toolKind: ToolKind): ToolPartLabel => {
  switch (toolKind) {
    case 'static': {
      return isRegisteredToolName(tool) ? { tool, toolKind } : { tool: 'retired', toolKind: 'retired' };
    }
    case 'external': {
      const nativeName = tool.startsWith('external:') ? tool.slice('external:'.length) : tool;
      return isRegisteredToolName(nativeName)
        ? { tool: `external:${nativeName}`, toolKind }
        : { tool: 'dynamic', toolKind: 'dynamic' };
    }
    case 'dynamic': {
      return { tool: 'dynamic', toolKind };
    }
    case 'retired': {
      return { tool: 'retired', toolKind };
    }
    case 'message': {
      return messageLabel;
    }
    case 'part': {
      return { tool: partTypeLabel(tool), toolKind };
    }
  }
};

/**
 * The allowlisted label of a persisted part: `tool-<name>` is its registered name, or `retired` when the registry no
 * longer holds it; a `dynamic-tool` part is `external:<nativeName>` when its Tau metadata names a registered tool,
 * else `dynamic`. Any other part is `part:<type>`, its type from a fixed set (`text`, `reasoning`, `file`, `source-url`,
 * `source-document`, `data`, `step-start` or `other`), so its failures never group with a retired tool's.
 *
 * @param part - A message part, as persisted or streamed.
 * @returns Its label and kind.
 */
export const toolPartLabel = (part: unknown): ToolPartLabel => {
  const type = isRecord(part) ? part['type'] : undefined;
  if (type === 'dynamic-tool' && isRecord(part)) {
    const metadata = part['toolMetadata'];
    const tau = isRecord(metadata) && isRecord(metadata['tau']) ? metadata['tau'] : undefined;
    const nativeName = tau?.['nativeName'];
    return typeof nativeName === 'string' && isRegisteredToolName(nativeName)
      ? { tool: `external:${nativeName}`, toolKind: 'external' }
      : { tool: 'dynamic', toolKind: 'dynamic' };
  }
  if (typeof type === 'string' && type.startsWith('tool-')) {
    return reportableToolLabel(type.slice('tool-'.length), 'static');
  }
  return { tool: partTypeLabel(type), toolKind: 'part' };
};

/**
 * The name reported for a thrown value: its constructor's name (`TypeError`), never its message. A name that does
 * not look like an identifier is `Error`; a thrown primitive is `NonError`.
 *
 * @param error - The thrown value.
 * @returns The name.
 */
export const reportableErrorName = (error: unknown): string => {
  if (!isRecord(error) && typeof error !== 'function') {
    return 'NonError';
  }
  const constructor: unknown = Reflect.get(error, 'constructor');
  const constructorName: unknown = typeof constructor === 'function' ? constructor.name : undefined;
  return typeof constructorName === 'string' && identifierPattern.test(constructorName) ? constructorName : 'Error';
};

const reportableState = (state: string): string => (partStates.has(state) ? state : 'unknown');

const reportableId = (id: string | undefined): string | undefined =>
  id !== undefined && idPattern.test(id) ? id : undefined;

/** V8's stack frame lines: everything above the first is the header, which quotes the message. */
const v8FramePattern = /^\s+at\s/u;

/**
 * The original stack under a new header: V8's header (`TypeError: <message>`, which may span lines) is removed, and
 * only frame lines are kept. Other engines put no message in the stack, so theirs is kept as it is.
 */
const stackWithHeader = (original: Error, stack: string, header: string): string => {
  const originalHeader = `${original.name}: ${original.message}`;
  const body = stack.startsWith(originalHeader) ? stack.slice(originalHeader.length) : stack;
  const frames = body.split('\n').filter((line) => v8FramePattern.test(line));
  return frames.length === 0 && body === stack ? stack : [header, ...frames].join('\n');
};

/**
 * A tool part that failed to render, as Sentry sees it: a fixed message naming the tool and state, the original
 * stack (for source maps) and the original constructor's name. The original message is never kept (OQ6): exception
 * text can quote the part's content, as a `JSON.parse` `SyntaxError` does.
 */
export class ToolPartRenderError extends Error {
  public override readonly name = 'ToolPartRenderError';
  /** The original error's constructor name, reported as `error_name`. */
  public readonly errorName: string;

  /**
   * @param tool - The allowlisted tool label.
   * @param state - The reportable part state.
   * @param original - What the part's renderer threw.
   */
  public constructor(tool: string, state: string, original: unknown) {
    super(`Tool part failed to render: ${tool}/${state}`);
    this.errorName = reportableErrorName(original);
    const originalStack = original instanceof Error ? original.stack : undefined;
    if (original instanceof Error && typeof originalStack === 'string' && originalStack !== '') {
      this.stack = stackWithHeader(original, originalStack, `ToolPartRenderError: ${this.message}`);
    }
  }
}

/** A part the gate demoted, as Sentry sees it: a fixed message naming the tool, state and reason. */
export class ToolPartUnreadableError extends Error {
  public override readonly name = 'ToolPartUnreadableError';
}

/** The identity of a part for one event: one report per event, chat, message, call and state. */
const partDedupeKey = (event: string, part: ToolPartIdentity, state: string): string =>
  [event, part.chatId ?? '', part.messageId, part.toolCallId ?? `#${String(part.partIndex ?? '')}`, state].join(':');

/** The `tau_chat_part` context: random ids kept out of tags for cardinality, each only when it looks like an id. */
const chatPartContext = (part: ToolPartIdentity): Record<string, unknown> => {
  const messageId = reportableId(part.messageId);
  const toolCallId = reportableId(part.toolCallId);
  const partIndex = Number.isSafeInteger(part.partIndex) && (part.partIndex ?? -1) >= 0 ? part.partIndex : undefined;
  return {
    ...(messageId === undefined ? {} : { message_id: messageId }),
    ...(toolCallId === undefined ? {} : { tool_call_id: toolCallId }),
    ...(partIndex === undefined ? {} : { part_index: partIndex }),
  };
};

/**
 * Report a tool part that failed to render, once per part identity (`chatId:messageId:toolCallId:state`), however
 * often it fails again on retry or re-render: as `chat.tool_part_failed` at `error`, grouped by tool and error name.
 * The thrown value itself records the same key, so the root hook's copy of it is dropped as a duplicate.
 *
 * @param error - What the part's renderer threw (the boundary's `componentDidCatch` error).
 * @param context - The part and the boundary that caught it.
 * @returns What `reportUiError` returns.
 */
export const reportToolPartFailure = async (
  error: unknown,
  context: ToolPartFailureContext,
): Promise<string | undefined> => {
  const { tool, toolKind } = reportableToolLabel(context.tool, context.toolKind);
  const state = reportableState(context.partState);
  const dedupeKey = partDedupeKey(failedEvent, context, state);
  recordErrorDetails(error, { dedupeKey });
  const failure = new ToolPartRenderError(tool, state, error);
  const { errorName } = failure;
  return reportUiError(failure, {
    level: 'error',
    fingerprint: [failedEvent, tool, errorName],
    tags: {
      tau_event: failedEvent,
      tool,
      tool_kind: toolKind,
      part_state: state,
      boundary: context.boundary,
      surface: context.surface,
      error_name: errorName,
    },
    contexts: {
      tau_chat_part: chatPartContext(context),
      ...(context.componentStack ? { react: { componentStack: context.componentStack } } : {}),
    },
    dedupeKey,
  });
};

/** A path key as reported: an index, or a key that looks like one (`*` otherwise). */
const reportablePathKey = (key: PropertyKey): string | number => {
  if (typeof key === 'number') {
    return key;
  }
  return typeof key === 'string' && pathKeyPattern.test(key) ? key : '*';
};

/**
 * An issue as one string, `code@key.key`: its code and path keys, each only when it looks like a code or a key. A
 * string, because Sentry normalizes context three levels deep and an issue object at the fourth arrives as `[Object]`.
 */
const reportableIssue = (issue: ToolPartIssue): string => {
  const code = codePattern.test(issue.code) ? issue.code : 'unknown';
  const path = issue.path.slice(0, pathDepthLimit).map((key) => String(reportablePathKey(key)));
  return path.length === 0 ? code : `${code}@${path.join('.')}`;
};

/**
 * Report a tool part the gate demoted, once per part identity: as `chat.tool_part_unreadable` at `warning`, grouped
 * by tool, state and reason, with the schema issues' codes and path keys only, each as `code@key.key`.
 *
 * @param context - The part, the reason and the schema issues.
 * @returns What `reportUiError` returns.
 */
export const reportToolPartUnreadable = async (context: ToolPartUnreadableContext): Promise<string | undefined> => {
  const { tool, toolKind } = reportableToolLabel(context.tool, context.toolKind);
  const state = reportableState(context.partState);
  return reportUiError(new ToolPartUnreadableError(`Tool part unreadable: ${tool}/${state}/${context.reason}`), {
    level: 'warning',
    fingerprint: [unreadableEvent, tool, state, context.reason],
    tags: { tau_event: unreadableEvent, tool, tool_kind: toolKind, part_state: state, reason: context.reason },
    contexts: {
      tau_chat_part: {
        ...chatPartContext(context),
        issues: (context.issues ?? []).slice(0, issueLimit).map((issue) => reportableIssue(issue)),
      },
    },
    dedupeKey: partDedupeKey(unreadableEvent, context, state),
  });
};
