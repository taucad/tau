/**
 * The one renderer for a tool call Tau did not dispatch.
 *
 * ACP is the boundary vocabulary (V3): an external agent's call arrives as a
 * `dynamic-tool` part whose `tau` tool metadata carries the emitter's own
 * `kind`, `title`, `status`, `locations` and rendered content. This switches on
 * that `kind` — never on the agent — so a new adapter, or a tool no one has
 * seen, renders through the same ten branches instead of falling to the
 * unknown-part card. Tau's own tools keep their bespoke renderers; this is the
 * floor, not their replacement.
 *
 * Every string here was written by the agent, so it is untrusted: titles and
 * text are stripped of control and bidirectional-override characters, folded
 * onto one line and bounded before they reach the DOM (the CLI's `oneLine` is
 * the same idea at the same boundary).
 */

import {
  ArrowRight,
  Brain,
  FileText,
  Globe,
  Pencil,
  Plug,
  Repeat,
  Search,
  Terminal,
  Trash2,
  Wrench,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import type { DynamicToolUIPart } from 'ai';
import type { MyMessagePart } from '@taucad/chat';
import type { AdmittedDynamicToolPart } from '@taucad/chat/schemas/tool-part-admission';
import { isRecord } from '@taucad/utils/schema';
// The subpath, not the `@taucad/chat/rpc` barrel: the barrel carries every RPC handler into the transcript.
import { createFileEditDiffStats } from '@taucad/chat/rpc/client-text-mutation';
import { parseToolErrorEnvelope } from '@taucad/chat/utils';
import {
  ChatToolCard,
  ChatToolCardBody,
  ChatToolCardContent,
  ChatToolCardHeader,
  ChatToolCardIcon,
  ChatToolCardList,
  ChatToolCardListItem,
  ChatToolCardTitle,
} from '@taucad/chat-ui/components/chat-tool-card';
import { ChatToolCappedList } from '@taucad/chat-ui/components/chat-tool-capped-list';
import { ChatToolHeadline } from '@taucad/chat-ui/components/chat-tool-headline';
import { ChatToolProse } from '@taucad/chat-ui/components/chat-tool-prose';
import { failedOutcomeOf } from '@taucad/chat-ui/utils/tool-outcome';
import { countOf } from '@taucad/chat-ui/utils/count-of';
import { ChatToolError } from '#components/chat/chat-tool-error.js';
import { CollapsibleFileOperation } from '#components/chat/chat-tool-file-operation.js';
import { CodeBlockContent, Pre } from '@taucad/editor-ui/components/code/code-block';
import { FileLink } from '@taucad/files-ui/components/files/file-link';
import { ChatMessageMedia } from '#routes/w.$workspace.$project/chat-message-media.js';
import type { ChatMedia } from '#routes/w.$workspace.$project/chat-message-media.js';
import { summarizeExternalCall } from '@taucad/chat-ui/utils/external-call-summary';
import { externalMcpTool, toolIdWords } from '@taucad/chat-ui/utils/assistant-message-activity';
import type { McpToolName } from '@taucad/chat-ui/utils/assistant-message-activity';
import { externalToolOutputText } from '@taucad/chat-ui/utils/external-tool-output';
import { externalCommandOf } from '@taucad/chat-ui/utils/shell-command-summary';

/** ACP's whole `ToolKind` taxonomy, in the order the protocol declares it. @see https://agentclientprotocol.com */
export const externalToolKinds = [
  'read',
  'edit',
  'delete',
  'move',
  'search',
  'execute',
  'think',
  'fetch',
  'switch_mode',
  'other',
] as const;

/** How one ACP tool kind is presented. */
type ExternalToolPresentation = {
  readonly icon: LucideIcon;
  readonly verb: string;
  readonly activeVerb: string;
  /**
   * Which body the card renders. `list` shows locations and text, `diff` shows
   * one file-operation card per diff block, `command` shows the captured
   * output, `path` shows the file the call named, and `text` is the honest home
   * for a call whose vocabulary Tau has no shape for.
   */
  readonly body: 'list' | 'diff' | 'command' | 'path' | 'text';
};

const presentations = {
  read: { icon: FileText, verb: 'Read', activeVerb: 'Reading', body: 'list' },
  edit: { icon: Pencil, verb: 'Edited', activeVerb: 'Editing', body: 'diff' },
  delete: { icon: Trash2, verb: 'Deleted', activeVerb: 'Deleting', body: 'path' },
  move: { icon: ArrowRight, verb: 'Moved', activeVerb: 'Moving', body: 'path' },
  search: { icon: Search, verb: 'Searched', activeVerb: 'Searching', body: 'list' },
  execute: { icon: Terminal, verb: 'Ran', activeVerb: 'Running', body: 'command' },
  think: { icon: Brain, verb: 'Thought', activeVerb: 'Thinking', body: 'text' },
  fetch: { icon: Globe, verb: 'Fetched', activeVerb: 'Fetching', body: 'list' },
  // eslint-disable-next-line @typescript-eslint/naming-convention -- ACP's own `ToolKind` spelling.
  switch_mode: { icon: Repeat, verb: 'Switched mode', activeVerb: 'Switching mode', body: 'text' },
  other: { icon: Wrench, verb: 'Ran', activeVerb: 'Running', body: 'text' },
} as const satisfies Record<(typeof externalToolKinds)[number], ExternalToolPresentation>;

/**
 * How a call of this kind is presented.
 *
 * Total by construction: an absent kind, and a kind from a protocol version
 * this build has never seen, both resolve to `other` — which is a real card,
 * not a placeholder, because "an agent did something we have no vocabulary for"
 * is a permanent state of affairs (D14).
 *
 * @param kind - The emitter's `ToolKind`, if it sent one.
 * @returns The presentation for that kind.
 */
export const externalToolPresentation = (kind: string | undefined): ExternalToolPresentation =>
  (presentations as Record<string, ExternalToolPresentation | undefined>)[kind ?? ''] ?? presentations.other;

/* Control bytes, and the bidirectional overrides that let a title reorder the
 * text around it. Tab and newline survive, then fold into the space collapse. */
// oxlint-disable-next-line no-control-regex -- matching these exact code points is the point of this pattern.
const unsafeDisplay = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu;

/**
 * Fold agent-authored text onto one bounded, inert line.
 *
 * @param text - Text an agent wrote.
 * @param limit - Longest string to keep before eliding.
 * @returns The same text, stripped, collapsed and truncated.
 */
export const sanitizeAgentText = (text: string, limit = 200): string => {
  const folded = text.replaceAll(unsafeDisplay, '').replaceAll(/\s+/gu, ' ').trim();
  return folded.length > limit ? `${folded.slice(0, limit)}…` : folded;
};

/**
 * Make agent-authored text inert line by line, keeping its lines: control and override bytes go, each line's trailing
 * space goes, blank runs close up to one blank line, and the whole is bounded.
 *
 * @param text - Text an agent wrote.
 * @param limit - Longest string to keep before eliding.
 * @returns The same text, stripped and bounded, still on its own lines.
 */
export const sanitizeAgentBlock = (text: string, limit = 4000): string => {
  const lines = text
    .replaceAll('\r\n', '\n')
    .split('\n')
    .map((line) => line.replaceAll(unsafeDisplay, '').replaceAll('\t', '  ').trimEnd());
  const kept = lines
    .filter((line, index) => line !== '' || (index > 0 && lines[index - 1] !== ''))
    .join('\n')
    .trim();
  return kept.length > limit ? `${kept.slice(0, limit)}…` : kept;
};

/** The envelope fields the error card reads; any other field an agent sent is dropped. */
const failureEnvelopeFields = ['errorCode', 'message', 'toolName', 'toolCallId'] as const;

/**
 * Bound a failed call's error text for the error card.
 *
 * A structured failure is parsed first and bounded field by field: cutting the
 * serialized envelope would break the JSON the card reads its reason from, and
 * a stopped call's envelope carries the tool name, which for a shell call is the
 * whole command.
 *
 * @param errorText - The failed part's error text.
 * @returns The same failure, inert and bounded, still parseable when it was.
 */
export const sanitizeAgentFailure = (errorText: string): string => {
  const envelope = parseToolErrorEnvelope(errorText);
  if (envelope === undefined) {
    return sanitizeAgentBlock(errorText, 400);
  }
  return JSON.stringify(
    Object.fromEntries(
      failureEnvelopeFields.flatMap((field) => {
        const value = envelope[field];
        return typeof value === 'string'
          ? [[field, field === 'message' ? sanitizeAgentBlock(value, 400) : sanitizeAgentText(value, 200)]]
          : [];
      }),
    ),
  );
};

/**
 * Strip a path an agent authored of everything that can reorder what is read.
 *
 * `locations` and diff paths are agent-authored strings like every other field
 * on these blocks, and a `U+202E` in one reorders the displayed path exactly as
 * it would a title (3-review S4). Only the unsafe code points go: the folding
 * {@link sanitizeAgentText} does would eat the spaces a real filename may
 * contain, and this string still has to read as a path.
 *
 * @param path - A path an agent reported.
 * @returns The same path with no control or bidirectional-override bytes.
 */
export const sanitizeAgentPath = (path: string): string => path.replaceAll(unsafeDisplay, '');

type AcpFacts = {
  readonly kind?: string;
  readonly title?: string;
  readonly nativeName?: string;
  readonly locations: readonly string[];
  readonly content: readonly unknown[];
};

const stringAt = (record: Record<string, unknown> | undefined, key: string): string | undefined =>
  typeof record?.[key] === 'string' ? record[key] : undefined;

/**
 * Read the emitter's facts off the part's tool metadata.
 *
 * A refinement that only ever arrived at `in_progress` — Codex sends its diff
 * exactly once, before the call completes — reaches the durable result row
 * rather than the call row, and the SDK carries a part's metadata from the call
 * chunk alone. So the result is the second place content is looked for.
 *
 * @param part - The dynamic tool part.
 * @param output - The call's result, once it has one.
 * @returns The facts this card renders from.
 */
const factsOf = (part: DynamicToolUIPart, output: unknown): AcpFacts => {
  const facts = isRecord(part.toolMetadata?.['tau']) ? part.toolMetadata['tau'] : {};
  const locations = Array.isArray(facts['locations']) ? facts['locations'] : [];
  return {
    ...(stringAt(facts, 'kind') === undefined ? {} : { kind: stringAt(facts, 'kind') }),
    ...(stringAt(facts, 'title') === undefined ? {} : { title: stringAt(facts, 'title') }),
    ...(stringAt(facts, 'nativeName') === undefined ? {} : { nativeName: stringAt(facts, 'nativeName') }),
    locations: locations.flatMap((location: unknown) => {
      const path = stringAt(isRecord(location) ? location : undefined, 'path');
      return path === undefined ? [] : [path];
    }),
    content: Array.isArray(facts['content']) ? facts['content'] : Array.isArray(output) ? output : [],
  };
};

/** Diff blocks the agent rendered; a `null` `oldText` is a file it created. */
const diffBlocks = (
  content: readonly unknown[],
): ReadonlyArray<{ path: string; oldText: string | undefined; newText: string }> =>
  content
    .flatMap((block) => {
      if (!isRecord(block) || block['type'] !== 'diff' || typeof block['path'] !== 'string') {
        return [];
      }
      return [
        {
          path: block['path'],
          oldText: typeof block['oldText'] === 'string' ? block['oldText'] : undefined,
          newText: typeof block['newText'] === 'string' ? block['newText'] : '',
        },
      ];
    })
    .filter(
      (diff, index, diffs) =>
        diffs.findIndex(
          (candidate) =>
            candidate.path === diff.path && candidate.oldText === diff.oldText && candidate.newText === diff.newText,
        ) === index,
    );

/** The ACP content blocks a call rendered, unwrapped from their `{type:'content'}` envelopes. */
const contentBlocks = (facts: AcpFacts): ReadonlyArray<Record<string, unknown>> =>
  facts.content.flatMap((block) =>
    isRecord(block) && block['type'] === 'content' && isRecord(block['content']) ? [block['content']] : [],
  );

/**
 * One media block as the transcript renders it: a `file-ref` the host moved
 * into the chat's attachments, or an inline ACP/MCP `image`/`audio` block.
 */
const mediaOfBlock = (block: Record<string, unknown>): ChatMedia | undefined => {
  const mimeType = stringAt(block, 'mimeType');
  if (mimeType === undefined) {
    return undefined;
  }
  const path = stringAt(block, 'path');
  if (block['type'] === 'file-ref' && path !== undefined) {
    const filename = stringAt(block, 'filename');
    return { url: path, mediaType: mimeType, ...(filename === undefined ? {} : { filename }) };
  }
  const data = stringAt(block, 'data');
  return (block['type'] === 'image' || block['type'] === 'audio') && data !== undefined
    ? { url: `data:${mimeType};base64,${data}`, mediaType: mimeType }
    : undefined;
};

/**
 * Media the call produced: its rendered content, then an MCP result's own
 * content — a foreign MCP server's image rides only there (codex-acp puts the
 * whole `CallToolResult` under `rawOutput.result`). Each file shows once.
 */
const externalToolMedia = (facts: AcpFacts, output: unknown): readonly ChatMedia[] => {
  const result = isRecord(output) && isRecord(output['result']) ? output['result'] : undefined;
  const resultBlocks = Array.isArray(result?.['content']) ? result['content'].filter(isRecord) : [];
  const seen = new Set<string>();
  return [...contentBlocks(facts), ...resultBlocks].flatMap((block) => {
    const media = mediaOfBlock(block);
    if (media === undefined || seen.has(media.url)) {
      return [];
    }
    seen.add(media.url);
    return [media];
  });
};

/**
 * The media a finished external call produced, in the order its card shows them: what its activity line previews.
 *
 * @param part - The admitted dynamic part.
 * @returns Its media; empty until the call has output.
 */
export const externalPartMedia = (part: AdmittedDynamicToolPart): readonly ChatMedia[] => {
  const output = part.state === 'output-available' ? part.output : undefined;
  return externalToolMedia(factsOf(part, output), output);
};

/**
 * Text the agent rendered, from its content blocks and its raw output.
 *
 * A `{type:'terminal'}` block is deliberately ignored: Tau advertises no
 * terminal capability, so no terminal was ever created and its id resolves to
 * nothing. Both adapters send the same bytes as text or `formatted_output`.
 * An embedded text `resource` reads as its text, and a `resource_link` the
 * call's locations do not already name reads as its name.
 */
const bodyText = (facts: AcpFacts, output: unknown): string => {
  const blocks = contentBlocks(facts).flatMap((block) => {
    const resource = block['type'] === 'resource' && isRecord(block['resource']) ? block['resource'] : undefined;
    const link = block['type'] === 'resource_link' ? stringAt(block, 'uri') : undefined;
    const text =
      stringAt(block, 'text') ??
      (resource === undefined ? undefined : stringAt(resource, 'text')) ??
      (link === undefined || facts.locations.includes(link)
        ? undefined
        : (stringAt(block, 'title') ?? stringAt(block, 'name')));
    return text === undefined ? [] : [text];
  });
  const formatted = externalToolOutputText(output);
  if (formatted !== undefined && !blocks.includes(formatted)) {
    blocks.push(formatted);
  }
  return blocks.join('\n');
};

/** A command's exit code, as either adapter reports it: `exit_code` (Codex, Claude) or `exitCode` (a shell result). */
const exitCodeOf = (output: unknown): number | undefined => {
  if (!isRecord(output)) {
    return undefined;
  }
  const code = output['exit_code'] ?? output['exitCode'];
  return typeof code === 'number' ? code : undefined;
};

/**
 * A failed command's verb, the shell card's for the same ending: "Failed (exit 2)", "Timed out", "Ended by SIGKILL".
 *
 * @param output - The command's result.
 * @returns The verb.
 */
const failedCommandVerbOf = (output: unknown): string => {
  const exitCode = exitCodeOf(output);
  if (exitCode !== undefined) {
    return `Failed (exit ${String(exitCode)})`;
  }
  const status = isRecord(output) ? output['status'] : undefined;
  const signal = isRecord(output) ? output['signal'] : undefined;
  if (status === 'timed-out') {
    return 'Timed out';
  }
  return status === 'signalled' && typeof signal === 'string' ? `Ended by ${sanitizeAgentText(signal, 20)}` : 'Failed';
};

const isPreliminary = (part: DynamicToolUIPart): boolean => Reflect.get(part, 'preliminary') === true;

const cardStatus = (part: DynamicToolUIPart): 'loading' | 'ready' | 'error' =>
  part.state === 'input-streaming' || part.state === 'input-available' || isPreliminary(part)
    ? 'loading'
    : part.state === 'output-error'
      ? 'error'
      : 'ready';

type ExternalHeading = {
  readonly icon: LucideIcon;
  readonly verb: string;
  readonly activeVerb: string;
  readonly detail: string;
  readonly activeDetail: string;
  /** Whether the detail is a raw command, set in monospace. */
  readonly isCommand: boolean;
  /** What leads the body: the command, once the header no longer shows it. */
  readonly bodyPrefix: string;
  /** Files the call read, linked in its body. */
  readonly locations: readonly string[];
  /** Alternative text for media the call produced: the agent's own name for the action. */
  readonly mediaAlt: string;
};

/**
 * The header for a call.
 *
 * A command that only explored reads as what it explored ("Read skill
 * cad-picogk") and its body leads with the command it ran. Any other call
 * reads its own title, without the verb that title repeats ("Search for x"
 * under "Searched" reads "Searched for x").
 *
 * @param part - The dynamic tool part.
 * @param facts - Its ACP facts.
 * @param label - Its sanitized title.
 * @returns The heading in both tenses.
 */
const headingOf = (part: DynamicToolUIPart, facts: AcpFacts, label: string): ExternalHeading => {
  const presentation = externalToolPresentation(facts.kind);
  const summary = summarizeExternalCall({ ...facts, input: part.input });
  if (summary !== undefined) {
    const command = presentation.body === 'command' ? externalCommandOf(part.input) : undefined;
    return {
      ...summary,
      icon: externalToolPresentation(summary.kind).icon,
      isCommand: false,
      bodyPrefix: command === undefined ? '' : `$ ${command}\n`,
      mediaAlt: label,
    };
  }
  const { icon, verb, activeVerb, body } = presentation;
  const lowerLabel = label.toLowerCase();
  const titleVerbs = facts.kind === 'search' ? [verb, activeVerb, 'Search'] : [verb, activeVerb];
  const repeatedVerb = titleVerbs.find((candidate) => {
    const lowerCandidate = candidate.toLowerCase();
    return lowerLabel === lowerCandidate || lowerLabel.startsWith(`${lowerCandidate} `);
  });
  const detail = repeatedVerb === undefined ? label : label.slice(repeatedVerb.length).trimStart();
  return {
    icon,
    verb,
    activeVerb,
    detail,
    activeDetail: detail,
    isCommand: body === 'command',
    bodyPrefix: '',
    locations: facts.locations,
    mediaAlt: detail === '' ? label : detail,
  };
};

/**
 * A bare tool id read as words: `request_print` reads "request print". Only a plain snake_case id is rewritten; a
 * qualified MCP name or an agent's own title keeps its spelling.
 *
 * @param name - The tool's id.
 * @returns The id in words, or the id as it came.
 */
const readableToolName = (name: string): string =>
  /^[a-z][a-z\d]*(?:_[a-z\d]+)+$/u.test(name) ? name.replaceAll('_', ' ') : name;

/** Input keys that name what an MCP call acted on, most telling first; a path or link reads bare, the rest quoted. */
const mcpSubjectKeys = ['path', 'file_path', 'filePath', 'file', 'uri', 'url', 'query', 'q', 'search', 'name', 'title'];
const mcpBareSubjectKeys: ReadonlySet<string> = new Set(['path', 'file_path', 'filePath', 'file', 'uri', 'url']);

/** Longest subject the header carries; a longer one is left to the body rather than cut. */
const mcpSubjectLimit = 80;

/**
 * The one input argument that says what an MCP call acted on, when its input names one plainly: a path, a link, a
 * query or a name. Codex nests the tool's arguments under `arguments`; Claude sends them bare.
 */
const mcpSubjectOf = (input: unknown): string | undefined => {
  const record = isRecord(input) && isRecord(input['arguments']) ? input['arguments'] : input;
  if (!isRecord(record)) {
    return undefined;
  }
  for (const key of mcpSubjectKeys) {
    const value = record[key];
    if (typeof value !== 'string') {
      continue;
    }
    const subject = sanitizeAgentText(value, mcpSubjectLimit + 1);
    if (subject === '' || subject.length > mcpSubjectLimit || value.includes('\n')) {
      return undefined;
    }
    return mcpBareSubjectKeys.has(key) ? subject : `“${subject}”`;
  }
  return undefined;
};

/** What an MCP server returned: its content blocks, its structured result, and whether it reported a failure. */
type McpResult = {
  readonly blocks: ReadonlyArray<Record<string, unknown>>;
  readonly structured: unknown;
  readonly isError: boolean;
  /** Codex's own failure text, beside the result. */
  readonly error?: string;
};

/**
 * Read an MCP `CallToolResult` from wherever the adapter put it: codex-acp nests it under `result` with an `error`
 * beside it, Claude's adapter passes the result or its content array as the output.
 */
const mcpResultOf = (output: unknown): McpResult => {
  const error = isRecord(output) && typeof output['error'] === 'string' ? output['error'] : undefined;
  const result = isRecord(output) && isRecord(output['result']) ? output['result'] : output;
  if (Array.isArray(result)) {
    return { blocks: result.filter((block) => isRecord(block)), structured: undefined, isError: false };
  }
  if (typeof result === 'string') {
    return { blocks: [{ type: 'text', text: result }], structured: undefined, isError: false };
  }
  if (!isRecord(result)) {
    return { blocks: [], structured: undefined, isError: false, ...(error === undefined ? {} : { error }) };
  }
  return {
    blocks: Array.isArray(result['content']) ? result['content'].filter(isRecord) : [],
    structured: result['structuredContent'],
    isError: result['isError'] === true,
    ...(error === undefined ? {} : { error }),
  };
};

/** What a call that reported its own failure said: its `error` beside the result, then the result's text. */
const reportedFailureText = (output: unknown): string => {
  const result = mcpResultOf(output);
  return sanitizeAgentBlock(
    [result.error, ...result.blocks.map((block) => stringAt(block, 'text'))]
      .filter((text): text is string => text !== undefined && text.trim() !== '')
      .join('\n') || 'The tool reported a failure without saying why.',
    400,
  );
};

const parseJson = (text: string): unknown => {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
    return undefined;
  }
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return undefined;
  }
};

/** Keys whose value names a result row, in the order a row reads them: its id, its title, then its state. */
const rowIdKeys = ['identifier', 'key', 'number', 'id'];
const rowTitleKeys = ['title', 'name', 'summary', 'subject', 'path', 'url', 'text', 'description'];
const rowStateKeys = ['state', 'status'];
/** Array keys that hold a result's rows, most telling first. */
const rowListKeys = ['results', 'items', 'issues', 'nodes', 'data', 'entries', 'records', 'files', 'matches'];

const scalarText = (value: unknown): string | undefined => {
  if (typeof value === 'string') {
    return value.trim() === '' ? undefined : value;
  }
  return typeof value === 'number' || typeof value === 'boolean' ? String(value) : undefined;
};

const firstScalar = (record: Record<string, unknown>, keys: readonly string[]): string | undefined => {
  for (const key of keys) {
    const value = record[key];
    const text = scalarText(value) ?? (isRecord(value) ? scalarText(value['name']) : undefined);
    if (text !== undefined) {
      return text;
    }
  }
  return undefined;
};

/** One result row as one line: `CAD-101 · Bracket redesign · In Progress`. */
const rowLine = (row: unknown): string => {
  const scalar = scalarText(row);
  if (scalar !== undefined) {
    return sanitizeAgentText(scalar, 160);
  }
  if (!isRecord(row)) {
    return '';
  }
  const fields = [firstScalar(row, rowIdKeys), firstScalar(row, rowTitleKeys), firstScalar(row, rowStateKeys)].filter(
    (field): field is string => field !== undefined,
  );
  const line =
    fields.length > 0
      ? fields
      : Object.values(row)
          .flatMap((value) => scalarText(value) ?? [])
          .slice(0, 3);
  return sanitizeAgentText(line.join(' · '), 160);
};

/** A structured result in a few lines: how many rows and each row's key fields, or a flat record's fields. */
type StructuredSummary = { readonly heading?: string; readonly lines: readonly string[] };

const countPhrase = (count: number, noun: string): string => {
  const singular = noun.endsWith('ies') ? `${noun.slice(0, -3)}y` : noun.endsWith('s') ? noun.slice(0, -1) : noun;
  return countOf(count, singular, noun);
};

/** Longest field name a structured result's line carries; a server names its own fields. */
const mcpKeyLimit = 40;

const structuredSummaryOf = (value: unknown): StructuredSummary | undefined => {
  if (Array.isArray(value)) {
    return { heading: countPhrase(value.length, 'results'), lines: value.map((row) => rowLine(row)) };
  }
  if (!isRecord(value)) {
    return undefined;
  }
  const listKey =
    rowListKeys.find((key) => Array.isArray(value[key])) ?? Object.keys(value).find((key) => Array.isArray(value[key]));
  if (listKey !== undefined) {
    const rows = value[listKey] as unknown[];
    const noun = rowListKeys.includes(listKey) && listKey !== 'data' ? listKey : 'results';
    return { heading: countPhrase(rows.length, noun), lines: rows.map((row) => rowLine(row)) };
  }
  const lines = Object.entries(value).flatMap(([key, field]) => {
    const text = scalarText(field) ?? (isRecord(field) ? rowLine(field) : undefined);
    return text === undefined || text === ''
      ? []
      : [`${sanitizeAgentText(toolIdWords(key), mcpKeyLimit)}: ${sanitizeAgentText(text, 140)}`];
  });
  return lines.length === 0 ? undefined : { lines };
};

type McpBody = { readonly summary?: StructuredSummary; readonly text: string };

/** Whether two parsed JSON values hold the same data, whatever order their keys were written in. */
const isSameJson = (left: unknown, right: unknown): boolean => {
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((item, index) => isSameJson(item, right[index]))
    );
  }
  if (isRecord(left) && isRecord(right)) {
    const keys = Object.keys(left);
    return (
      keys.length === Object.keys(right).length &&
      keys.every((key) => Object.hasOwn(right, key) && isSameJson(left[key], right[key]))
    );
  }
  return Object.is(left, right);
};

/**
 * The body of an MCP result: its structured content as a summary and its text blocks as written. A text block that is
 * only the structured content serialized (as the MCP spec asks servers to send) is read as the structure, never shown
 * as JSON.
 */
const mcpBodyOf = (result: McpResult, fallbackText: string): McpBody => {
  const texts = result.blocks.flatMap((block) => {
    const resource = block['type'] === 'resource' && isRecord(block['resource']) ? block['resource'] : undefined;
    const text = stringAt(block, 'text') ?? (resource === undefined ? undefined : stringAt(resource, 'text'));
    return text === undefined || text.trim() === '' ? [] : [text];
  });
  const joined = texts.length > 0 ? texts.join('\n\n') : fallbackText;
  const parsedText = parseJson(joined);
  const structured = result.structured ?? parsedText;
  const summary = structuredSummaryOf(structured);
  /* Only text that is the structure itself is dropped: a distinct JSON note beside it (a warning) stays. */
  const isSerializedStructure =
    parsedText !== undefined && (result.structured === undefined || isSameJson(parsedText, result.structured));
  const text = summary !== undefined && isSerializedStructure ? '' : sanitizeAgentBlock(joined);
  return { ...(summary === undefined ? {} : { summary }), text };
};

/** Whether an MCP card has anything to open: a summary, text, or the files the call names. */
const hasMcpBody = (body: McpBody, locations: readonly string[]): boolean =>
  body.summary !== undefined || body.text !== '' || locations.length > 0;

function McpSummaryList({ summary }: { readonly summary: StructuredSummary }): React.JSX.Element {
  const lines = summary.lines.filter((line) => line !== '');
  return (
    <div className='text-xs'>
      {summary.heading === undefined ? null : <p className='pb-0.5 text-muted-foreground'>{summary.heading}</p>}
      <ChatToolCappedList
        label={summary.heading ?? 'Result'}
        rows={lines.map((line, index) => (
          // oxlint-disable-next-line eslint/no-array-index-key -- result rows have no id of their own and may repeat.
          <ChatToolCardListItem key={`row-${String(index)}`}>{line}</ChatToolCardListItem>
        ))}
      />
    </div>
  );
}

/** The files a call names, each one link: the child is what is read, the prop is what is opened. */
function LocationList({ locations }: { readonly locations: readonly string[] }): React.JSX.Element {
  return (
    <ChatToolCardList>
      {locations.map((path) => (
        <ChatToolCardListItem key={path} icon={FileText}>
          <FileLink path={path}>{sanitizeAgentPath(path)}</FileLink>
        </ChatToolCardListItem>
      ))}
    </ChatToolCardList>
  );
}

/** A command's output as written, in the code face, on its own lines, wrapped and bounded in height. */
export function AgentTextBlock({ text }: { readonly text: string }): React.JSX.Element {
  return (
    <CodeBlockContent>
      <Pre className='max-h-64 overflow-auto text-xs [overflow-wrap:anywhere] whitespace-pre-wrap'>{text}</Pre>
    </CodeBlockContent>
  );
}

/**
 * Words an agent or a server wrote, in the reading face, on their own lines and bounded in height. Chosen by the call's
 * kind, never by sniffing the text: command output stays in {@link AgentTextBlock}.
 */
function AgentProseBlock({ text }: { readonly text: string }): React.JSX.Element {
  return (
    <div className='max-h-64 scroll-shadows-y overflow-y-auto'>
      <ChatToolProse text={text} />
    </div>
  );
}

/**
 * An MCP line's outcome: `no results` for an empty settled call, else what it acted on, still running with an ellipsis.
 *
 * @param subject - The argument the call acted on, when one is plain.
 * @param isLoading - Whether the call is still running.
 * @param isEmpty - Whether it settled with nothing to show.
 * @returns The outcome, or `undefined`.
 */
const mcpOutcomeOf = (subject: string | undefined, isLoading: boolean, isEmpty: boolean): string | undefined => {
  if (isEmpty) {
    return 'no results';
  }
  return subject === undefined ? undefined : `${subject}${isLoading ? '…' : ''}`;
};

/**
 * A settled or running ACP call's line: its verb and what it acted on. A failed command says how it ended where the eye
 * lands, as the shell card does ("Failed (exit 2) npm test"), and names the command it ran.
 *
 * @param heading - The call's heading in both tenses.
 * @param call - The call's input and result, and whether it is running or a failed command.
 * @param call.input - The call's input, for a failed command's text.
 * @param call.output - The call's result, for a failed command's ending.
 * @param call.isLoading - The call is still running.
 * @param call.isFailedCommand - The call is a command that failed.
 * @returns The verb, the target and whether the target is code.
 */
const externalLineOf = (
  heading: ExternalHeading,
  {
    input,
    output,
    isLoading,
    isFailedCommand,
  }: {
    readonly input: unknown;
    readonly output: unknown;
    readonly isLoading: boolean;
    readonly isFailedCommand: boolean;
  },
): { readonly verb: string; readonly detail: string; readonly isCode: boolean } => {
  const failedCommand = isFailedCommand ? externalCommandOf(input) : undefined;
  if (isFailedCommand) {
    return {
      verb: failedCommandVerbOf(output),
      detail: sanitizeAgentText(failedCommand ?? heading.detail),
      isCode: failedCommand !== undefined || heading.isCommand,
    };
  }
  return {
    verb: isLoading ? heading.activeVerb : heading.verb,
    detail: sanitizeAgentText(isLoading ? heading.activeDetail : heading.detail),
    isCode: heading.isCommand,
  };
};

/**
 * A foreign MCP server's tool call: "Called list issues on linear", with the argument it acted on when one is plain,
 * and its result as rows and text, never as a raw id or JSON.
 */
function McpToolCall({
  part,
  mcp,
  facts,
}: {
  readonly part: AdmittedDynamicToolPart;
  readonly mcp: McpToolName;
  readonly facts: AcpFacts;
}): ReactNode {
  const output = part.state === 'output-available' ? part.output : undefined;
  const status = cardStatus(part);
  const isLoading = status === 'loading';
  const tool = sanitizeAgentText(toolIdWords(mcp.tool), 80);
  const server = sanitizeAgentText(mcp.server, 60);
  const subject = mcpSubjectOf(part.input);
  const target = `${tool} on ${server}`;
  const detail = `${tool}${subject === undefined ? '' : ` ${subject}`} on ${server}`;
  const action = `call ${tool} on ${server}`;
  const result = mcpResultOf(output);
  const media = externalToolMedia(facts, output);

  if (part.state === 'output-error' || result.isError || result.error !== undefined) {
    const errorText =
      part.state === 'output-error' ? sanitizeAgentFailure(part.errorText) : reportedFailureText(output);
    return <ChatToolError errorText={errorText} action={action} />;
  }

  const body = isLoading ? { text: '' } : mcpBodyOf(result, bodyText(facts, output));
  const hasBody = hasMcpBody(body, facts.locations);
  const outcome = mcpOutcomeOf(subject, isLoading, !isLoading && !hasBody && media.length === 0);
  const header = (
    <ChatToolCardHeader>
      <ChatToolCardIcon icon={Plug} />
      <ChatToolCardTitle>
        <ChatToolHeadline
          verb={isLoading ? 'Calling' : 'Called'}
          target={isLoading && subject === undefined ? `${target}…` : target}
          targetText={target}
          targetFloor={40}
          outcome={outcome}
        />
      </ChatToolCardTitle>
    </ChatToolCardHeader>
  );
  const mediaList =
    media.length === 0 ? null : (
      <div className='mt-1 flex flex-col gap-2'>
        {media.map((item) => (
          <ChatMessageMedia key={item.url} media={item} alt={detail} />
        ))}
      </div>
    );

  if (!hasBody) {
    return (
      <>
        <ChatToolCard variant='minimal' status={status} isCollapsible={false}>
          {header}
        </ChatToolCard>
        {mediaList}
      </>
    );
  }
  return (
    <div>
      <ChatToolCard variant='minimal' status={status} isDefaultOpen={false}>
        {header}
        <ChatToolCardContent>
          <ChatToolCardBody>
            {facts.locations.length === 0 ? null : <LocationList locations={facts.locations} />}
            {body.summary === undefined ? null : <McpSummaryList summary={body.summary} />}
            {body.text === '' ? null : <AgentProseBlock text={body.text} />}
          </ChatToolCardBody>
        </ChatToolCardContent>
      </ChatToolCard>
      {mediaList}
    </div>
  );
}

/**
 * One external agent's tool call, rendered from the ACP facts it sent.
 *
 * @param part - The dynamic tool part the log projection produced.
 * @returns The card for this call.
 */
// oxlint-disable-next-line eslint/max-lines-per-function -- one kind switch and the bodies it selects; splitting them would hide the mapping this component exists to be.
export function ChatMessageToolExternal({ part }: { readonly part: AdmittedDynamicToolPart }): ReactNode {
  const output = part.state === 'output-available' ? part.output : undefined;
  const facts = factsOf(part, output);
  const mcp = externalMcpTool(part);
  if (mcp !== undefined) {
    return <McpToolCall part={part} mcp={mcp} facts={facts} />;
  }
  const { body } = externalToolPresentation(facts.kind);
  const status = cardStatus(part);
  const isLoading = status === 'loading';
  const label = sanitizeAgentText(facts.title ?? readableToolName(facts.nativeName ?? part.toolName));
  const heading = headingOf(part, facts, label);
  const { icon } = heading;

  const activeDetail = sanitizeAgentText(heading.activeDetail);
  /* What the call set out to do, in the words of its running line: "finish reading main.ts". */
  const action = `finish ${`${heading.activeVerb.toLowerCase()} ${activeDetail}`.trim()}`;
  if (part.state === 'output-error') {
    return <ChatToolError errorText={sanitizeAgentFailure(part.errorText)} action={action} />;
  }

  /* The tone is the activity line's count (blueprint R4): one predicate decides both. */
  // oxlint-disable-next-line typescript/consistent-type-assertions -- an admitted dynamic part is this message part.
  const isFailed = failedOutcomeOf({ ...part, type: 'dynamic-tool' } as MyMessagePart);
  const isFailedCommand = isFailed && body === 'command';
  if (isFailed && !isFailedCommand) {
    /* A call that reported its own failure reads as one, as an MCP call's does. */
    return <ChatToolError errorText={reportedFailureText(output)} action={action} />;
  }

  const {
    verb: displayVerb,
    detail,
    isCode,
  } = externalLineOf(heading, {
    input: part.input,
    output,
    isLoading,
    isFailedCommand,
  });

  const diffs = diffBlocks(facts.content);
  if (body === 'diff' && diffs.length > 0) {
    return (
      <>
        {diffs.map((diff) => (
          <CollapsibleFileOperation
            key={diff.path}
            operation={diff.oldText === undefined ? 'create' : 'edit'}
            /* One prop is both this card's label and its link target, so the
             * strip happens here: a path carrying an override byte is not a
             * path any Tau surface should read out *or* open. */
            targetFile={sanitizeAgentPath(diff.path)}
            toolStatus={part.state}
            diffStats={createFileEditDiffStats(diff.oldText ?? '', diff.newText)}
            /* Like a Tau edit's row: the file's new text, to copy, unless the edit emptied it. */
            {...(diff.newText === '' ? {} : { copyContent: diff.newText })}
          />
        ))}
      </>
    );
  }

  const text = `${heading.bodyPrefix}${bodyText(facts, output)}`;
  const hasBody = text !== '' || heading.locations.length > 0;
  /* A parsed read links its files just as an adapter-labelled read does. */
  const locationItems = heading.locations.map((path) => (
    <ChatToolCardListItem key={path} icon={FileText}>
      {/* The child is what is read; the prop is what is opened. */}
      <FileLink path={path}>{sanitizeAgentPath(path)}</FileLink>
    </ChatToolCardListItem>
  ));
  /* The call's product, not its log: shown open under the card, as Codex shows a render. */
  const media = externalToolMedia(facts, output);
  const mediaList =
    media.length === 0 ? null : (
      <div className='mt-1 flex flex-col gap-2'>
        {media.map((item) => (
          <ChatMessageMedia key={item.url} media={item} alt={heading.mediaAlt} />
        ))}
      </div>
    );

  const header = (
    <ChatToolCardHeader>
      <ChatToolCardIcon icon={icon} {...(isFailed ? ({ tone: 'error' } as const) : {})} />
      <ChatToolCardTitle>
        <ChatToolHeadline verb={displayVerb} target={detail} isCode={isCode} />
      </ChatToolCardTitle>
    </ChatToolCardHeader>
  );

  if (!hasBody) {
    return (
      <>
        <ChatToolCard variant='minimal' status={status} isCollapsible={false}>
          {header}
        </ChatToolCard>
        {mediaList}
      </>
    );
  }

  return (
    <div {...(isLoading ? { role: 'status', 'aria-busy': true } : {})}>
      <ChatToolCard variant='minimal' status={status} isDefaultOpen={false}>
        {header}
        <ChatToolCardContent>
          <ChatToolCardBody>
            {body === 'command' || body === 'text' ? (
              <>
                {locationItems.length === 0 ? null : <ChatToolCardList>{locationItems}</ChatToolCardList>}
                {body === 'command' ? (
                  <AgentTextBlock text={sanitizeAgentBlock(text)} />
                ) : (
                  <AgentProseBlock text={sanitizeAgentBlock(text)} />
                )}
              </>
            ) : (
              <ChatToolCardList>
                {locationItems}
                {text
                  .split('\n')
                  .filter((line) => line.trim() !== '')
                  .map((line, index) => (
                    // oxlint-disable-next-line eslint/no-array-index-key -- agent output lines have no id and repeat.
                    <ChatToolCardListItem key={`line-${String(index)}`}>{sanitizeAgentText(line)}</ChatToolCardListItem>
                  ))}
              </ChatToolCardList>
            )}
          </ChatToolCardBody>
        </ChatToolCardContent>
      </ChatToolCard>
      {mediaList}
    </div>
  );
}
