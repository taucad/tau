import { messageIdSchema } from '@taucad/project-core/chat-history-id';
import type { Message, ToolResultMessage } from '@earendil-works/pi-ai';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { util as zodUtility } from 'zod';
import type {
  AgentToolChoice,
  JsonValue,
  ModelSystemPromptBlock,
  TurnContextSnapshot,
  TurnModelConfig,
  UserProviderMessage,
} from '#log/event-types.js';
import { isChatStateMessage } from '#log/event-types.js';
import type { ModelCallMiddleware } from '#harness/model-call-middleware.js';
import { toJsonValue } from '#harness/session-record.js';
import type { HostToolExecutionDetails } from '#harness/tools.js';
import type { ChatId } from '@taucad/project-core/chat-id';

const codeOrTextSegment = /(```[\S\s]*?```|`[^`]*`)/g;
const doubleBackslashBeforeLetter = /\\\\([A-Za-z])/g;

/**
 * Rewrite `\(…\)` and `\[…\]` math delimiters to the `$` forms Tau's Markdown renderer reads, outside code spans.
 *
 * A renderer calls this on the text it is about to show. The durable reply keeps the provider's own bytes: a signed
 * thinking block is bound to them, and a rewritten reply is an edit every later request replays.
 *
 * @param text - Assistant text or reasoning as the provider wrote it.
 * @returns The same text with `$` and `$$` delimiters.
 * @public
 */
export const normalizeLatexDelimiters = (text: string): string => {
  const segments = text.split(codeOrTextSegment).map((segment) => {
    if (segment.startsWith('`')) {
      return segment;
    }
    const normalized = segment
      .replaceAll(String.raw`\(`, '$')
      .replaceAll(String.raw`\)`, '$')
      .replaceAll(String.raw`\[`, '$$$$')
      .replaceAll(String.raw`\]`, '$$$$')
      .replace(doubleBackslashBeforeLetter, String.raw`\$1`);
    return normalized;
  });
  return segments.join('');
};

/** Model-visible skill catalogue item supplied by the host client. @public */
export type ClientSkill = {
  readonly name: string;
  readonly description: string;
  readonly fingerprint?: string | undefined;
};

/** Portable subset of Tau's client-assembled context payload. @public */
export type ClientContext = {
  readonly skills?: readonly ClientSkill[] | undefined;
  readonly memory?: Readonly<Record<string, string>> | undefined;
};

/* The block's last line is measured under EVAL(skills-together) in `libs/chat/src/prompts/cad-agent.prompt.ts`.
 * The catalog listing sits between these two headings of the skills block. */
const skillsListHead = '**Available Skills:**';
const skillsListTail = '**How to Use Skills (Progressive Disclosure):**';

const skillsPrompt = (skills: readonly ClientSkill[]): string => `
## Skills System

You have access to a skills library that provides specialized capabilities and domain knowledge.

**Project Skills**: \`.agents/skills/\` (higher priority)

${skillsListHead}

${skills.map((skill) => `- **${skill.name}**: ${skill.description}\n  → Activate with \`use_skill({ skillName: "${skill.name}" })\` before applying`).join('\n')}

${skillsListTail}

Skills follow a **progressive disclosure** pattern - you know they exist (name + description above), but you only read the full instructions when needed:

1. **Recognize when a skill applies**: Check if the user's task matches any skill's description
2. **Activate the skill**: Call the \`use_skill\` tool with the skill name before applying its instructions
3. **Follow the instructions**: The skill file contains step-by-step guidance for the task

Activate the skills a task needs, together in one response when it needs more than one. Do not activate skills the task does not need.`;

/* Descriptive, not prescriptive (operator ruling U4): the reminder says what the file is and that this is how it reads
 * now. When to add to it is the agent's judgement, and the convention itself is described once in the system prompt. */
const memoryPrompt = (memory: Readonly<Record<string, string>>): string => `<system-reminder>
<agent_memory>
${Object.entries(memory)
  .filter(([, content]) => content.length > 0)
  .map(([path, content]) => `${path}\n${content}`)
  .join('\n\n')}
</agent_memory>

The above is the project's instruction file as it reads now, under its path. It may or may not bear on the current task.
</system-reminder>`;

/** One previously activated skill retained by the host. @public */
export type RecentSkill = {
  readonly skillName: string;
  readonly resourceUri: string;
  readonly skillPath?: string | undefined;
  readonly source?: string | undefined;
  readonly fingerprint?: string | undefined;
  readonly content?: string | undefined;
};

/** Storage seam for Tau's recently activated skill set. @public */
export type RecentSkillsPort = {
  load(chatId: ChatId): Promise<readonly RecentSkill[]>;
  remove?(chatId: ChatId, skillName: string): Promise<void>;
};

const formatRecentSkills = (skills: readonly RecentSkill[], includeContent: boolean): string =>
  `<recently_used_skills>
The following skills were activated earlier in this thread.${includeContent ? ' Preserve these exact previously-invoked instructions instead of re-reading the filesystem.' : ' This is metadata only; call use_skill again before applying a skill.'}

${skills
  .map((skill) => {
    const metadata = [
      `resource=${skill.resourceUri}`,
      skill.skillPath ? `path=${skill.skillPath}` : undefined,
      skill.source ? `source=${skill.source}` : undefined,
      skill.fingerprint ? `fingerprint=${skill.fingerprint}` : undefined,
    ]
      .filter((value): value is string => value !== undefined)
      .join(' ');
    const content =
      includeContent && skill.content
        ? `\n<skill_content name="${skill.skillName}">\n${skill.content}\n</skill_content>`
        : '';
    return `- ${skill.skillName} (${metadata})${content}`;
  })
  .join('\n')}
</recently_used_skills>`;

const resolveRecentSkills = async (options: {
  readonly chatId: ChatId;
  readonly store?: RecentSkillsPort | undefined;
  readonly currentSkills?: readonly ClientSkill[] | undefined;
}): Promise<readonly RecentSkill[]> => {
  const { store } = options;
  if (!store) {
    return [];
  }
  const current = new Map((options.currentSkills ?? []).map((skill) => [skill.name, skill.fingerprint]));
  const loaded = await store.load(options.chatId);
  const skills =
    current.size === 0
      ? loaded
      : loaded.filter((skill) => {
          const fingerprint = current.get(skill.skillName);
          return fingerprint !== undefined && fingerprint === skill.fingerprint;
        });
  const stale = current.size === 0 ? [] : loaded.filter((skill) => !skills.includes(skill));
  const { remove } = store;
  if (remove) {
    await Promise.all(stale.map(async (skill) => remove(options.chatId, skill.skillName)));
  }
  return skills;
};

const contextMessage = (input: {
  readonly id: string;
  readonly content: string;
  readonly kind: 'client-memory' | 'recent-skills' | 'skills-update';
  readonly anchorId?: string | undefined;
}): UserProviderMessage => ({
  id: messageIdSchema.parse(input.id),
  role: 'user',
  content: input.content,
  metadata: {
    tauInternal: {
      kind: input.kind,
      ...(input.anchorId === undefined ? {} : { anchorId: input.anchorId }),
      pruning: 'replace-by-id',
    },
  },
});

/** The skills catalog block of a system prompt starts here, in block and string form alike. */
const skillsBlockHead = '\n## Skills System\n';

/**
 * The skills catalog block a committed context carries in its system prefix, or `undefined` when that turn ran
 * without one.
 *
 * @param context - A turn's committed context.
 * @returns The block's exact text.
 * @internal
 */
export const pinnedSkillsBlock = (context: TurnContextSnapshot): string | undefined => {
  if (context.systemPromptBlocks !== undefined) {
    return context.systemPromptBlocks.find((block) => block.text.startsWith(skillsBlockHead))?.text;
  }
  const index = context.systemPrompt.indexOf(`\n\n${skillsBlockHead}`);
  return index === -1 ? undefined : context.systemPrompt.slice(index + 2);
};

/** The id of the tail note that carries a catalog the pinned system prefix does not. @internal */
export const skillsUpdateMessageId = messageIdSchema.parse('tau:skills-update');

const skillsUpdateNote = (skills: readonly ClientSkill[]): string => `<system-reminder>
The skills catalog changed after this chat began. The listing in the system prompt is kept as it was; the catalog now is:
${
  skills.length === 0
    ? 'empty: no skill can be activated.'
    : skills
        .map((skill) => `- **${skill.name}**: ${skill.description} → \`use_skill({ skillName: "${skill.name}" })\``)
        .join('\n')
}
</system-reminder>`;

/**
 * The catalog listing of a skills block: the part that says which skills exist. The wording around it can differ
 * between a block pinned by an earlier build and the one this build writes, and that is not a changed catalog.
 */
const catalogListing = (block: string | undefined): string | undefined => {
  const start = block?.indexOf(skillsListHead) ?? -1;
  const end = block?.indexOf(skillsListTail, start) ?? -1;
  return start === -1 || end === -1 ? block : block?.slice(start, end);
};

/**
 * Whether the chat's request history already tells the model this catalog: by the newest skills note it carries when
 * it carries one, else by the pinned block's listing. A chat whose first turn had no catalog carries `undefined` for
 * the block.
 */
const historyCarriesCatalog = (
  history: Readonly<{ previous: TurnContextSnapshot; carriedSkillsNote: string | undefined }>,
  skills: readonly ClientSkill[],
  currentSkillsBlock: string | undefined,
): boolean =>
  history.carriedSkillsNote === undefined
    ? catalogListing(pinnedSkillsBlock(history.previous)) === catalogListing(currentSkillsBlock)
    : history.carriedSkillsNote === skillsUpdateNote(skills);

/**
 * Resolve the exact browser-safe system/client context committed with one turn.
 *
 * The skills catalog is pinned per chat (prompt-cache identity I1): the block the chat's previous turn carried in its
 * cached system prefix is kept byte for byte, whether or not the catalog has since been read or changed. A catalog
 * that differs from the one the request history carries, in the newest skills note of an earlier turn's context or
 * else in the pinned block, rides as a note in this turn's context messages instead, so a change is noted once: the
 * turns after it add no note, and the history keeps the one note where it was.
 *
 * The client's state note (`chatStateMessage`) follows the same rule: it joins the turn's context only when its text
 * differs from the newest state note the history carries, and a note that says "defaults" is left out of a chat that
 * carries none. After a summary the history may no longer hold it, so the post-compaction context restates every
 * note that is not the default, and a return to the defaults this turn announces.
 *
 * @internal
 */
export const createTurnContextSnapshot = async (options: {
  readonly chatId: ChatId;
  readonly systemPrompt: string;
  readonly systemPromptBlocks?: readonly ModelSystemPromptBlock[] | undefined;
  readonly model?: TurnModelConfig | undefined;
  readonly toolChoice?: AgentToolChoice | undefined;
  readonly allowedTools?: readonly string[] | undefined;
  readonly snapshot?: JsonValue | undefined;
  readonly contextMessages?: readonly UserProviderMessage[] | undefined;
  readonly clientContext?: ClientContext | undefined;
  readonly recentSkills?: RecentSkillsPort | undefined;
  /** The chat's last committed context, whose skills block this turn pins; `undefined` on the chat's first turn. */
  readonly previousContext?: TurnContextSnapshot | undefined;
  /**
   * The newest skills note the chat's request history carries before this turn (`carriedSkillsNote`), when an earlier
   * turn's context noted a catalog change the history still holds.
   */
  readonly carriedSkillsNote?: string | undefined;
  /** The newest state note the chat's request history carries before this turn (`carriedStateNote`). */
  readonly carriedStateNote?: string | undefined;
}): Promise<TurnContextSnapshot> => {
  const skills = options.clientContext?.skills ?? [];
  const memory = options.clientContext?.memory ?? {};
  const currentSkillsBlock = skills.length === 0 ? undefined : skillsPrompt(skills);
  const skillsBlock =
    options.previousContext === undefined ? currentSkillsBlock : pinnedSkillsBlock(options.previousContext);
  const skillsNote =
    options.previousContext === undefined ||
    historyCarriesCatalog(
      { previous: options.previousContext, carriedSkillsNote: options.carriedSkillsNote },
      skills,
      currentSkillsBlock,
    )
      ? undefined
      : contextMessage({ id: skillsUpdateMessageId, kind: 'skills-update', content: skillsUpdateNote(skills) });
  const recent = await resolveRecentSkills({
    chatId: options.chatId,
    store: options.recentSkills,
    currentSkills: skills,
  });
  const memoryMessage =
    Object.keys(memory).length === 0
      ? undefined
      : contextMessage({
          id: 'tau:client-memory',
          kind: 'client-memory',
          content: memoryPrompt(memory),
        });
  const recentMessage = (includeContent: boolean): UserProviderMessage | undefined =>
    recent.length === 0
      ? undefined
      : contextMessage({
          id: `tau:recent-skills:${options.chatId}:${includeContent ? 'content' : 'summary'}`,
          kind: 'recent-skills',
          anchorId: options.chatId,
          content: formatRecentSkills(recent, includeContent),
        });
  const initialRecent = recentMessage(false);
  const postCompactionRecent = recentMessage(true);
  const stateNote = options.contextMessages?.find((message) => isChatStateMessage(message));
  const contextMessages = options.contextMessages?.filter((message) => !isChatStateMessage(message)) ?? [];
  const stateIsDefault = stateNote?.metadata?.tauInternal?.['default'] === true;
  const stateChange =
    stateNote === undefined ||
    stateNote.content === options.carriedStateNote ||
    (stateIsDefault && options.carriedStateNote === undefined)
      ? undefined
      : stateNote;
  const systemPromptBlocks = options.systemPromptBlocks
    ? [
        ...options.systemPromptBlocks.slice(0, -1),
        ...(skillsBlock === undefined
          ? []
          : ([{ type: 'text', text: skillsBlock, cacheControl: { type: 'ephemeral' } }] as const)),
        ...options.systemPromptBlocks.slice(-1),
      ]
    : undefined;
  return {
    version: 1,
    systemPrompt: systemPromptBlocks
      ? systemPromptBlocks.map((block) => block.text).join('\n\n')
      : skillsBlock === undefined
        ? options.systemPrompt
        : `${options.systemPrompt}\n\n${skillsBlock}`,
    ...(systemPromptBlocks ? { systemPromptBlocks } : {}),
    ...(options.model ? { model: options.model } : {}),
    ...(options.toolChoice ? { toolChoice: options.toolChoice } : {}),
    ...(options.allowedTools ? { allowedTools: options.allowedTools } : {}),
    ...(options.snapshot === undefined ? {} : { snapshot: options.snapshot }),
    initialMessages: [initialRecent, memoryMessage, skillsNote, ...contextMessages, stateChange].filter(
      (message): message is UserProviderMessage => message !== undefined,
    ),
    postCompactionMessages: [
      postCompactionRecent,
      memoryMessage,
      skillsNote,
      ...contextMessages,
      stateChange ?? (stateIsDefault ? undefined : stateNote),
    ].filter((message): message is UserProviderMessage => message !== undefined),
  };
};

const toolJson = (message: ToolResultMessage): unknown => {
  const details = message.details as HostToolExecutionDetails | undefined;
  if (details && 'content' in details) {
    return details.content;
  }
  if (message.content.length !== 1 || message.content[0]?.type !== 'text') {
    return undefined;
  }
  try {
    return JSON.parse(message.content[0].text) as unknown;
  } catch {
    return undefined;
  }
};

const jsonLength = (value: unknown): number => {
  try {
    return JSON.stringify(value).length;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
};

/** The most characters of one free-form detail object a trimmed verdict carries to the model. */
const modelDetailBound = 6000;

const trimKernelIssueDetails = (code: unknown, details: unknown): unknown => {
  if (jsonLength(details) <= 6000) {
    return details;
  }
  if (code !== 'GEOMETRY_INVALID' || !zodUtility.isObject(details)) {
    return { _trimmed: true, reason: 'details exceeded 6000 characters' };
  }
  const geometrySource = zodUtility.isObject(details['geometry']) ? details['geometry'] : undefined;
  const geometry = geometrySource
    ? Object.fromEntries(
        ['partName', 'partIndex', 'sourceName', 'nativeValidation', 'exportValidation', 'topology', 'hints']
          .filter((key) => geometrySource[key] !== undefined)
          .map((key) => [key, geometrySource[key]]),
      )
    : undefined;
  const compact = {
    _trimmed: true,
    ...(details['producer'] === undefined ? {} : { producer: details['producer'] }),
    ...(geometry === undefined ? {} : { geometry }),
  };
  return jsonLength(compact) <= modelDetailBound
    ? compact
    : { _trimmed: true, reason: `details exceeded ${modelDetailBound} characters` };
};

/**
 * EV-1: a `test_model` run that passed is read for its verdict, counts and provenance. Its lineage and each test's
 * claims explain a failure, and there is none; `fullResult` still names the whole record. A failed, undecided or
 * unqualified run is returned as it is.
 */
const passedRunVerdict = (summary: Record<string, unknown>): Record<string, unknown> => {
  if (summary['runStatus'] !== 'passed' || !Array.isArray(summary['failures']) || summary['failures'].length > 0) {
    return summary;
  }
  const { lineage: _lineage, tests, ...verdict } = summary;
  if (!Array.isArray(tests)) {
    return verdict;
  }
  return {
    ...verdict,
    tests: tests.map((test: unknown) => {
      if (!zodUtility.isObject(test)) {
        return test;
      }
      const { assertions: _assertions, ...row } = test;
      return row;
    }),
  };
};

/**
 * EV-1: the `evaluate_model` facts the tool description promises and the prompt relies on: the offered views, the
 * export map, bounds and part count in `summary`, and `mechanism`. `capabilities` is present only when the call asked
 * for it, and is bounded like a kernel issue's details. `build`, `tessellation`, `instances` and `projectRoot` stay
 * out of the request.
 */
const evaluatedModelFacts = (value: Record<string, unknown>): Record<string, unknown> => {
  const { capabilities } = value;
  const facts = Object.fromEntries(
    ['views', 'exports', 'summary', 'mechanism']
      .filter((key) => value[key] !== undefined)
      .map((key) => [key, value[key]]),
  );
  if (capabilities === undefined) {
    return facts;
  }
  return {
    ...facts,
    capabilities:
      jsonLength(capabilities) <= modelDetailBound
        ? capabilities
        : { _trimmed: true, reason: `capabilities exceeded ${modelDetailBound} characters` },
  };
};

const trimStructuredResult = (toolName: string, value: unknown): unknown => {
  if (!zodUtility.isObject(value)) {
    return value;
  }
  /* R4/I5: provenance survives trimming. A result stripped of the revision it was computed from
   * is exactly the unfalsifiable answer the trim is not allowed to produce. */
  const provenance = {
    ...(value['sourceRevision'] === undefined ? {} : { sourceRevision: value['sourceRevision'] }),
    ...(value['sourceRevisions'] === undefined ? {} : { sourceRevisions: value['sourceRevisions'] }),
    ...(value['revision'] === undefined ? {} : { revision: value['revision'] }),
  };
  if (toolName === 'test_model' && Array.isArray(value['failures']) && typeof value['total'] === 'number') {
    // The record owner already bounded evidence; qualification and artifact references must survive replay.
    const { passes: _passes, ...summary } = value;
    return passedRunVerdict(summary);
  }
  if (
    (toolName === 'create_file' || toolName === 'edit_file' || toolName === 'delete_file') &&
    zodUtility.isObject(value['diffStats'])
  ) {
    const diff = value['diffStats'];
    return {
      ...(toolName !== 'edit_file' && typeof value['message'] === 'string' ? { message: value['message'] } : {}),
      diffStats: { linesAdded: diff['linesAdded'], linesRemoved: diff['linesRemoved'] },
      ...provenance,
    };
  }
  if (toolName === 'screenshot' && Array.isArray(value['images'])) {
    const { images } = value as { readonly images: unknown[] };
    return {
      images: images.map((image) => (zodUtility.isObject(image) ? { view: image['view'] } : image)),
      _trimmed: true,
      ...provenance,
    };
  }
  if (toolName === 'evaluate_model' && typeof value['status'] === 'string') {
    const kernelIssues: unknown[] | undefined = Array.isArray(value['kernelIssues'])
      ? value['kernelIssues']
      : undefined;
    return {
      status: value['status'],
      ...provenance,
      ...evaluatedModelFacts(value),
      ...(kernelIssues
        ? {
            kernelIssues: kernelIssues.map((issue) => {
              if (!zodUtility.isObject(issue)) {
                return issue;
              }
              return {
                code: issue['code'],
                message: issue['message'],
                ...(issue['location'] === undefined ? {} : { location: issue['location'] }),
                severity: issue['severity'],
                ...(issue['type'] === undefined ? {} : { type: issue['type'] }),
                ...(issue['stack'] === undefined ? {} : { stack: issue['stack'] }),
                ...(issue['stackFrames'] === undefined ? {} : { stackFrames: issue['stackFrames'] }),
                ...(issue['details'] === undefined
                  ? {}
                  : { details: trimKernelIssueDetails(issue['code'], issue['details']) }),
              };
            }),
          }
        : {}),
    };
  }
  return value;
};

/**
 * Replace a tool result's model-visible content, wherever the request reads it.
 *
 * The transport does not send `content`: the session serialises `details.content`
 * (`piMessageToProvider`) and the transport rebuilds pi blocks from it
 * (`providerMessageToPi` → `toPiToolContent`), so a trim left only in `content`
 * would re-send every capture it removed. A pi block array passes through
 * `toPiToolContent` unchanged, and a second trim reads it back as already done.
 *
 * @param message - The tool result being trimmed.
 * @param content - Its replacement model-visible blocks.
 * @returns A copy whose `content` and `details.content` both carry `content`.
 */
const withModelContent = (message: ToolResultMessage, content: ToolResultMessage['content']): ToolResultMessage => {
  const details = message.details as HostToolExecutionDetails | undefined;
  return details && 'content' in details
    ? { ...message, content, details: toJsonValue({ ...details, content }) }
    : { ...message, content };
};

/** What a model that takes no image input reads in place of a capture. */
const imageOmittedText = '[screenshot image omitted: this model takes no image input]';

/*
 * WP-11 item 2: a text result's trim, by message. A step sends the whole history, so each result was parsed again on
 * every step; history messages are not mutated once recorded, so the trim is taken once in the result's life.
 */
const trimmedResults = new WeakMap<AgentMessage, AgentMessage>();

/**
 * Apply Tau's CAD-specific historical tool-result reductions to a provider view.
 *
 * Every reduction is a function of the message alone, never of its place in the history, so a step's request
 * reproduces the previous step's bytes (prompt-cache identity I1 within a run): a capture keeps its image blocks
 * however many newer captures follow, and only a model that takes no images reads text in their place, on every
 * step alike. Compaction is the one place history is rewritten.
 *
 * @public
 */
export function trimToolResultContext(
  messages: readonly Message[],
  options?: { readonly allowImageBlocks?: boolean | undefined },
): Message[];
export function trimToolResultContext(
  messages: readonly AgentMessage[],
  options?: { readonly allowImageBlocks?: boolean | undefined },
): AgentMessage[];
/** @public */
export function trimToolResultContext(
  messages: readonly AgentMessage[],
  options: { readonly allowImageBlocks?: boolean | undefined } = {},
): AgentMessage[] {
  return messages.map((message) => {
    if (message.role !== 'toolResult') {
      return message;
    }
    if (message.content.some((block) => block.type === 'image')) {
      /* `toPiToolContent` built the blocks where the result was recorded; they are sent as they are. */
      return options.allowImageBlocks === false
        ? withModelContent(
            message,
            message.content.map((block) => (block.type === 'image' ? { type: 'text', text: imageOmittedText } : block)),
          )
        : message;
    }
    const known = trimmedResults.get(message);
    if (known !== undefined) {
      return known;
    }
    const structured = toolJson(message);
    const trimmed = trimStructuredResult(message.toolName, structured);
    const sent =
      trimmed === structured ? message : withModelContent(message, [{ type: 'text', text: JSON.stringify(trimmed) }]);
    trimmedResults.set(message, sent);
    return sent;
  });
}

/** Port of Tau's ephemeral tool-result trimmer. @public */
export const createToolResultTrimmerMiddleware =
  (
    options: {
      readonly allowImageBlocks?: boolean | undefined;
    } = {},
  ): ModelCallMiddleware =>
  async (request, next) =>
    next({
      ...request,
      context: { ...request.context, messages: trimToolResultContext(request.context.messages, options) },
    });
