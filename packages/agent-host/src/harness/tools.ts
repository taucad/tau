import type {
  AfterToolCallContext,
  AfterToolCallResult,
  AgentTool,
  AgentToolResult,
} from '@earendil-works/pi-agent-core';
import type { ImageContent, TextContent } from '@earendil-works/pi-ai';
import { util as zodUtility } from 'zod';
import { toolCallIdSchema } from '@taucad/project-core/chat-history-id';
import type {
  HostToolApproval,
  HostToolExecutionMode,
  HostToolInvocation,
  HostToolResult,
  ToolRegistry,
} from '#waist/ports.js';
import type { JsonValue } from '#log/event-types.js';
import { captureReferencePattern, nameScreenshotImages } from '#harness/screenshot-attachments.js';
import type { StoredRunId } from '#wire/stored-ids.js';

const bracketArrayAlias = /^(files|include|exclude)\[(0|[1-9][0-9]*)\]$/u;
const pathFields = new Map<string, string>([
  ['read_file', 'targetFile'],
  ['edit_file', 'targetFile'],
  ['create_file', 'targetFile'],
  ['delete_file', 'targetFile'],
  ['evaluate_model', 'targetFile'],
  ['export_model', 'targetFile'],
  ['screenshot', 'targetFile'],
  ['request_job', 'targetFile'],
  ['check_job', 'targetFile'],
  ['list_directory', 'path'],
  ['grep', 'path'],
  ['glob_search', 'path'],
]);

/**
 * What each Tau tool does, in ACP's `ToolKind` vocabulary.
 *
 * N11: a Tau-dispatched call records the same `call` facts an external agent's
 * does, so one client projection renders both. ACP's enum is the whole
 * taxonomy — there is no `list`, `render` or `export` — so `list_directory` is
 * a `read` (which is also what Codex maps its own `listFiles` to) and the two
 * calls with no honest fit are `other`. A Tau tool never reaches the generic
 * card anyway; its bespoke renderer is chosen by name.
 *
 * The literal lives here, beside {@link pathFields}, because this package is
 * published and `@taucad/chat` — where the tool *names* are declared — is not.
 *
 * @public
 */
export const tauToolKinds = new Map<string, string>([
  ['read_file', 'read'],
  ['list_directory', 'read'],
  ['grep', 'search'],
  ['glob_search', 'search'],
  ['web_search', 'fetch'],
  ['web_browser', 'fetch'],
  ['create_file', 'edit'],
  ['edit_file', 'edit'],
  ['arrange_workbench', 'edit'],
  ['delete_file', 'delete'],
  ['evaluate_model', 'execute'],
  ['get_parameters', 'read'],
  ['apply_parameter_operation', 'edit'],
  ['test_model', 'execute'],
  ['export_model', 'execute'],
  ['screenshot', 'other'],
  ['send_files', 'other'],
  ['history', 'read'],
  ['use_skill', 'other'],
  ['update_todos', 'edit'],
  ['ask_questions', 'other'],
  ['install_packages', 'edit'],
  ['list_machines', 'read'],
  ['get_machine', 'read'],
  ['machine_action', 'other'],
  ['stop_machine', 'other'],
  ['get_print_profiles', 'read'],
  ['request_job', 'other'],
  ['check_job', 'read'],
  ['shell', 'execute'],
]);

const normalizeBracketArrays = (input: Record<string, unknown>): Record<string, unknown> => {
  const aliases = new Map<string, Array<{ readonly index: number; readonly key: string; readonly value: unknown }>>();
  for (const [key, value] of Object.entries(input)) {
    const match = bracketArrayAlias.exec(key);
    if (!match) {
      continue;
    }
    const field = match[1]!;
    const values = aliases.get(field) ?? [];
    values.push({ index: Number(match[2]), key, value });
    aliases.set(field, values);
  }
  if (aliases.size === 0) {
    return input;
  }

  const sorted = [...aliases].map(([field, values]) => [field, values.toSorted((a, b) => a.index - b.index)] as const);
  if (
    sorted.some(
      ([field, values]) => Object.hasOwn(input, field) || values.some((value, index) => value.index !== index),
    )
  ) {
    return input;
  }

  const healedKeys = new Set(sorted.flatMap(([, values]) => values.map(({ key }) => key)));
  const normalized = Object.fromEntries(Object.entries(input).filter(([key]) => !healedKeys.has(key)));
  for (const [field, values] of sorted) {
    normalized[field] = values.map(({ value }) => value);
  }
  return normalized;
};

const uriScheme = /^[A-Za-z][A-Za-z0-9+.-]*:/u;

const normalizeProjectPath = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const candidate = value.startsWith('/') && !value.startsWith('//') ? value.slice(1) : value;
  if (candidate.startsWith('/') || candidate.includes('\\') || uriScheme.test(candidate)) {
    return undefined;
  }
  for (const character of candidate) {
    const point = character.codePointAt(0);
    if (point !== undefined && (point <= 0x1f || (point >= 0x7f && point <= 0x9f))) {
      return undefined;
    }
  }

  const segments: string[] = [];
  for (const segment of candidate.split('/')) {
    if (segment === '' || segment === '.') {
      continue;
    }
    if (segment === '..') {
      if (segments.pop() === undefined) {
        return undefined;
      }
      continue;
    }
    segments.push(segment);
  }
  const normalized = segments.join('/');
  return normalized === value ? undefined : normalized;
};

/** Canonicalize the two model-emitted alias families accepted by Tau tools. @public */
export const normalizeToolInput = (toolName: string, input: unknown): unknown => {
  if (!zodUtility.isObject(input)) {
    return input;
  }

  let normalized = toolName === 'test_model' ? normalizeBracketArrays(input) : input;
  if (toolName === 'test_model' && Array.isArray(normalized['files'])) {
    const { files } = normalized as { readonly files: unknown[] };
    const repaired = files.map((value) => normalizeProjectPath(value) ?? value);
    if (repaired.some((value, index) => value !== files[index])) {
      normalized = { ...normalized, files: repaired };
    }
    return normalized;
  }

  const field = pathFields.get(toolName);
  if (!field || !Object.hasOwn(normalized, field)) {
    return normalized;
  }
  const repaired = normalizeProjectPath(normalized[field]);
  return repaired === undefined ? normalized : { ...normalized, [field]: repaired };
};

const isPiContent = (value: unknown): value is TextContent | ImageContent =>
  zodUtility.isObject(value) &&
  ((value['type'] === 'text' && typeof value['text'] === 'string') ||
    (value['type'] === 'image' && typeof value['data'] === 'string' && typeof value['mimeType'] === 'string'));

const dataUrl = /^data:([^;,]+);base64,(.+)$/u;

/**
 * Turn a `screenshot` result into image blocks and one short instruction.
 *
 * Detected by shape rather than by tool name because both call sites that
 * build model-visible content from a durable result — the live tool execution
 * in {@link createAgentTools} and the rehydration in
 * `providerMessageToPi` — must agree, and the transport rebuilds pi's context
 * from the durable row on every request (`piContextFor`). Stringifying instead
 * cost ~27 500 tokens per 1600² view: six of them were ~165 000 against a
 * 200 000-token window, and compaction measured that and failed the run.
 *
 * Each capture the host named or stored adds one line naming its reference, the
 * `path` `send_files` takes to hand it over (chat file delivery blueprint, WP6).
 * A card picture is never named: it is the card's, not the model's.
 *
 * @param value - A durable tool result.
 * @returns Image blocks, or `undefined` when the result carries no capture.
 */
const screenshotContent = (value: JsonValue): Array<TextContent | ImageContent> | undefined => {
  if (!zodUtility.isObject(value) || !Array.isArray(value['images'])) {
    return undefined;
  }
  const candidates: unknown[] = value['images'];
  const references: string[] = [];
  const images = candidates.flatMap((image): Array<TextContent | ImageContent> => {
    if (!zodUtility.isObject(image) || typeof image['dataUrl'] !== 'string') {
      return [];
    }
    const match = dataUrl.exec(image['dataUrl']);
    if (!match) {
      return [];
    }
    const name = typeof image['angle'] === 'string' ? image['angle'] : image['view'];
    if (typeof image['path'] === 'string' && captureReferencePattern.test(image['path']) && typeof name === 'string') {
      references.push(`\n${name}: ${image['path']}`);
    }
    return [{ type: 'image', mimeType: match[1]!, data: match[2]! }];
  });
  if (images.length === 0) {
    return undefined;
  }
  // What the images leave out of the viewer, such as a section cut they cannot draw.
  const message = typeof value['message'] === 'string' ? ` ${value['message']}` : '';
  return [
    {
      type: 'text',
      text: `Captured ${images.length} screenshot(s).${message} You are now a quality inspector, not the designer. Examine every surface for defects, discontinuities, artifacts, or geometry that does not match design intent.${references.join('')}`,
    },
    ...images,
  ];
};

/** Convert a durable JSON tool result into pi's model-visible content blocks. @public */
export const toPiToolContent = (content: JsonValue): Array<TextContent | ImageContent> => {
  if (Array.isArray(content)) {
    const blocks: unknown[] = content;
    if (blocks.every((block) => isPiContent(block))) {
      return [...blocks];
    }
  }
  return (
    screenshotContent(content) ?? [
      { type: 'text', text: typeof content === 'string' ? content : JSON.stringify(content) },
    ]
  );
};

/** Original host result retained behind pi's model-visible tool content. @public */
export type HostToolExecutionDetails = HostToolResult & { readonly substituted: boolean };

type HostAgentTool = Omit<AgentTool, 'execute' | 'executionMode'> & {
  /**
   * How a call runs beside the other calls of its response; the session's gate schedules by it. It is not pi's
   * `executionMode`, which stays unset: pi runs every batch in its parallel mode and order comes from the gate.
   */
  readonly gateMode: HostToolExecutionMode;
  // eslint-disable-next-line max-params -- Pi's AgentTool contract supplies these four invocation values.
  readonly execute: (
    toolCallId: string,
    input: unknown,
    signal?: AbortSignal,
    onUpdate?: (partial: AgentToolResult<HostToolExecutionDetails>) => void,
  ) => Promise<AgentToolResult<HostToolExecutionDetails>>;
};

/** Optional eager/cache result source checked before the real tool registry. @public */
export type ToolResultSubstituter = (
  invocation: HostToolInvocation,
) => Promise<HostToolResult | undefined> | HostToolResult | undefined;

type CreateAgentToolsOptions = {
  readonly registry: ToolRegistry;
  readonly substitute?: ToolResultSubstituter | undefined;
  /** The run every dispatch from these tools belongs to (V19). */
  readonly runId: StoredRunId;
  /** The run's durable approval, when its host has one; forwarded on every invocation. */
  readonly approve?: HostToolApproval | undefined;
};

/** Wrap the waist tool registry as pi `AgentTool`s, including T4 result substitution. @public */
export const createAgentTools = (options: CreateAgentToolsOptions): HostAgentTool[] =>
  options.registry.list().map((definition) => ({
    name: definition.name,
    label: definition.name,
    description: definition.description,
    parameters: definition.inputSchema,
    gateMode: definition.executionMode ?? 'sequential',
    prepareArguments: (input) => normalizeToolInput(definition.name, input),
    // eslint-disable-next-line max-params -- Pi's AgentTool contract supplies these four invocation values.
    execute: async (toolCallId, input, signal, onUpdate): Promise<AgentToolResult<HostToolExecutionDetails>> => {
      const invocation: HostToolInvocation = {
        // Pi hands over the id the provider minted; it becomes Tau's here.
        toolCallId: toolCallIdSchema.parse(toolCallId),
        toolName: definition.name,
        input: input as JsonValue,
        signal: signal ?? new AbortController().signal,
        runId: options.runId,
        ...(options.approve === undefined ? {} : { approve: options.approve }),
        ...(onUpdate === undefined
          ? {}
          : {
              onUpdate: (partial: HostToolResult) => {
                onUpdate({
                  content: toPiToolContent(partial.content),
                  details: { ...partial, substituted: false },
                });
              },
            }),
      };
      let substituted: HostToolResult | undefined;
      let result: HostToolResult;
      try {
        substituted = await options.substitute?.(invocation);
        result = substituted ?? (await options.registry.invoke(invocation));
      } catch (error) {
        if (!invocation.signal.aborted) {
          throw error;
        }
        result = { content: { errorCode: 'USER_INTERRUPTED', message: 'Interrupted by user.' }, isError: true };
      }
      /* A capture is named by its reference before the model reads it, as the stored row will name it. */
      const named = { ...result, content: await nameScreenshotImages(result.content) };
      return {
        content: toPiToolContent(named.content),
        details: { ...named, substituted: substituted !== undefined },
      };
    },
  }));

/** Restore the waist's explicit error bit after pi executes a wrapped tool. @public */
export const applyHostToolResult = (context: Pick<AfterToolCallContext, 'result'>): AfterToolCallResult | undefined => {
  const details = context.result.details as HostToolExecutionDetails | undefined;
  return details ? { isError: details.isError } : undefined;
};
