import type { Agent, AgentContext, AgentMessage, StreamFn } from '@earendil-works/pi-agent-core';
import type { MessageId } from '@taucad/project-core/chat-history-id';
import { estimateContextTokens, estimateMessageTokens as estimateTokens } from '@earendil-works/pi-ai/utils/estimate';
import { agentHistory } from '#harness/agent-context.js';
import { summarizeCompaction } from '#harness/compaction-summary.js';
import { createAssistantMessageEventStream, isContextOverflow } from '@earendil-works/pi-ai';
import type { Api, AssistantMessage, Model, Models, Usage, UserMessage } from '@earendil-works/pi-ai';
import { createTransportFailureDiagnostic, piMessageToProvider } from '#harness/session-record.js';
import type { SessionLogEvent, SessionRecord } from '#harness/session-record.js';
import { isPersonsMetadata } from '#log/event-types.js';
import type { CompactionTrace, ProviderMessage } from '#log/event-types.js';
import { util as zodUtility } from 'zod';

const clearedToolResultContent = '[Old tool result content cleared]';
const oversizedToolResultContent =
  '[Tool result exceeded the context window and was cleared; re-run with a narrower request]';
const recentToolResultsToKeep = 5;
/* A result the registry retained names its file (R4); `.tau/artifacts/<call>__tool-result-txt/result.txt`. */
const retainedResultPathPattern = /\.tau\/artifacts\/[\w.-]+__tool-result-txt\/result\.txt/u;
const retainedClearedPrefix = `${clearedToolResultContent.slice(0, -1)}; the full result is retained at `;

/**
 * The text a cleared tool result becomes (PH17 tier one). A result the registry retained keeps its file's path, so
 * clearing it from context leaves it retrievable with `read_file` (regression review R4).
 *
 * @param message - The result being cleared.
 * @returns The replacement text.
 * @internal
 */
export const clearedToolResultText = (message: Extract<AgentMessage, { role: 'toolResult' }>): string => {
  const path = retainedResultPathPattern.exec(JSON.stringify([message.content, message.details ?? null]))?.[0];
  return path === undefined
    ? clearedToolResultContent
    : `${retainedClearedPrefix}${path}. Read it with read_file if you need it again.]`;
};

/**
 * Whether a tool result is already a clearing marker.
 *
 * @param message - A tool result.
 * @returns `true` for a cleared or oversized-cleared marker.
 * @internal
 */
export const isClearedToolResult = (message: Extract<AgentMessage, { role: 'toolResult' }>): boolean => {
  const [block] = message.content;
  if (message.content.length !== 1 || block?.type !== 'text') {
    return false;
  }
  return (
    block.text === clearedToolResultContent ||
    block.text === oversizedToolResultContent ||
    (block.text.startsWith(retainedClearedPrefix) && block.text.endsWith('if you need it again.]'))
  );
};
const compactableTools = new Set([
  'read_file',
  'grep',
  'glob_search',
  'list_directory',
  'web_search',
  'web_browser',
  'use_skill',
  'evaluate_model',
]);

/** Typed failure used when compaction cannot restore provider headroom. @public */
export class HostCompactionError extends Error {
  public readonly code: 'SUMMARY_REQUIRED' | 'NO_EVICTABLE_HISTORY' | 'SESSION_LOG_INTEGRITY' | 'CIRCUIT_BREAKER_OPEN';
  public readonly details?: CompactionTrace | undefined;

  public constructor(
    code: 'SUMMARY_REQUIRED' | 'NO_EVICTABLE_HISTORY' | 'SESSION_LOG_INTEGRITY' | 'CIRCUIT_BREAKER_OPEN',
    message: string,
    details?: CompactionTrace,
  ) {
    super(message);
    this.name = 'HostCompactionError';
    this.code = code;
    this.details = details;
  }
}

/** Observable result of one compaction attempt. @public */
export type CompactionOutcome = {
  readonly messages: AgentMessage[];
  readonly tier?: 'tool_result_clearing' | 'summarization' | undefined;
  readonly cleared: number;
  readonly evicted: number;
  readonly details?: CompactionTrace | undefined;
};

/** Host callback that summarizes an evicted provider-history prefix. @public */
export type CompactionSummarizer = (input: {
  readonly messages: readonly AgentMessage[];
  readonly query: string;
  readonly keepContextTags: readonly string[];
  readonly previousSummary?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}) => Promise<string>;

type CreateCompactionOptions = {
  readonly agent: Agent;
  readonly record: SessionRecord;
  readonly projectHistory: () => Promise<AgentMessage[]>;
  readonly contextWindow: number;
  readonly summarize?: CompactionSummarizer | undefined;
  readonly models?: Models | undefined;
  readonly onCompaction?: ((outcome: CompactionOutcome) => void) | undefined;
  readonly onSummary?: (() => void) | undefined;
  readonly settleDiscardedToolCalls?: (() => Promise<void>) | undefined;
  readonly now?: (() => number) | undefined;
};

type ClearedToolResult = {
  readonly original: Extract<AgentMessage, { readonly role: 'toolResult' }>;
  readonly replacement: Extract<AgentMessage, { readonly role: 'toolResult' }>;
};

/**
 * The reply a turn ends on when its history could not be made to fit.
 *
 * It says nothing: the reply slot holds only what the model wrote (agent prose policy rule 14). The failure travels
 * as `errorMessage` and its coded diagnostic, which the run's failure and the chat's own card are read from.
 *
 * @param model - The model the turn was to call.
 * @param error - Why the history could not be made to fit.
 * @param timestamp - When the turn ended.
 * @returns A stream that starts and ends on the empty failed reply.
 */
const failureStream = (model: Model<Api>, error: HostCompactionError, timestamp: number) => {
  const output = createAssistantMessageEventStream();
  const diagnostic = createTransportFailureDiagnostic(error, timestamp);
  const message: AssistantMessage = {
    role: 'assistant',
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'error',
    errorMessage: error.message,
    // Without the diagnostic the terminal record keeps only the prose, and the
    // surfaces that route on a failure code see an uncoded host failure.
    ...(diagnostic ? { diagnostics: [diagnostic] } : {}),
    timestamp,
  };
  output.push({ type: 'start', partial: message });
  output.push({ type: 'error', reason: 'error', error: message });
  return output;
};

const clearOldToolResults = (
  messages: readonly AgentMessage[],
  forced: ReadonlySet<AgentMessage>,
): {
  readonly messages: AgentMessage[];
  readonly cleared: readonly ClearedToolResult[];
} => {
  const candidates = messages.flatMap((message, index) =>
    message.role === 'toolResult' &&
    !isClearedToolResult(message) &&
    (forced.has(message) ||
      (compactableTools.has(message.toolName) && message.content.every((block) => block.type !== 'image')))
      ? [{ index, message, forced: forced.has(message) }]
      : [],
  );
  const ordinary = candidates.filter((candidate) => !candidate.forced);
  const selected = [
    ...ordinary.slice(0, Math.max(0, ordinary.length - recentToolResultsToKeep)),
    ...candidates.filter((candidate) => candidate.forced),
  ];
  if (selected.length === 0) {
    return { messages: [...messages], cleared: [] };
  }
  const byIndex = new Map(selected.map(({ index, message }) => [index, message]));
  const cleared: ClearedToolResult[] = [];
  const next = messages.map((message, index) => {
    const original = byIndex.get(index);
    if (!original) {
      return message;
    }
    const replacement = clearedToolResult(original, forced.has(original));
    cleared.push({ original, replacement });
    return replacement;
  });
  return { messages: next, cleared };
};

/**
 * Where a pass starts and where it must land, as shares of the context window.
 *
 * A pass starts once a request passes `window - reserveTokens`. It rewrites the provider's cached prefix from the
 * first message it changes and makes the reasoning behind that point unreplayable, so what it pays for is the distance
 * to the next pass. Landing just under the trigger bought 26,000 tokens of distance for 112,000 rewritten; landing at
 * a fifth of the window frees more than it rewrites (provider reasoning replay contract, Finding 11 and ruling U15).
 * Both tiers land there: a summary keeps that much of the newest history, and clearing is accepted only when it gets
 * there alone.
 *
 * @param contextWindow - The model's context window, in tokens.
 * @returns The token figures a pass is decided with.
 */
const compactionSettings = (contextWindow: number) => ({
  enabled: true,
  reserveTokens: Math.max(64, Math.floor(contextWindow * 0.2)),
  /** The least a pass must leave free below the trigger, so the next message does not compact again. */
  keepRecentTokens: Math.max(32, Math.floor(contextWindow * 0.1)),
  /** The most history a pass retains verbatim. */
  landingTokens: Math.max(32, Math.floor(contextWindow * 0.2)),
});

const messageTokens = (messages: readonly AgentMessage[]): number =>
  messages.reduce((total, message) => total + estimateTokens(message), 0);

const clearedToolResult = (message: Extract<AgentMessage, { role: 'toolResult' }>, forced = false): typeof message => {
  const text = forced ? oversizedToolResultContent : clearedToolResultText(message);
  return {
    ...message,
    content: [{ type: 'text', text }],
    details: { content: text, isError: message.isError, substituted: false },
  };
};

const combineUsage = (left: CompactionTrace['summarizerUsage'], right: Usage): Usage => ({
  input: (left?.input ?? 0) + right.input,
  output: (left?.output ?? 0) + right.output,
  cacheRead: (left?.cacheRead ?? 0) + right.cacheRead,
  cacheWrite: (left?.cacheWrite ?? 0) + right.cacheWrite,
  ...((left?.cacheWrite1h ?? right.cacheWrite1h) === undefined
    ? {}
    : { cacheWrite1h: (left?.cacheWrite1h ?? 0) + (right.cacheWrite1h ?? 0) }),
  ...((left?.reasoning ?? right.reasoning) === undefined
    ? {}
    : { reasoning: (left?.reasoning ?? 0) + (right.reasoning ?? 0) }),
  totalTokens: (left?.totalTokens ?? 0) + right.totalTokens,
  cost: {
    input: (left?.cost.input ?? 0) + right.cost.input,
    output: (left?.cost.output ?? 0) + right.cost.output,
    cacheRead: (left?.cost.cacheRead ?? 0) + right.cost.cacheRead,
    cacheWrite: (left?.cost.cacheWrite ?? 0) + right.cost.cacheWrite,
    total: (left?.cost.total ?? 0) + right.cost.total,
  },
});

const summaryText = (message: AgentMessage): string | undefined => {
  const text = userText(message);
  const match = /^<summary>\n([\s\S]*)\n<\/summary>$/u.exec(text);
  return match?.[1];
};

/**
 * Whether a message is a compaction summary: a history holding one sends the committed post-compaction context
 * (RA-S10), a fold over the history rather than a session's latch.
 *
 * @internal
 * @param message - One projected message.
 * @returns `true` for a summary.
 */
export const isCompactionSummary = (message: AgentMessage): boolean => summaryText(message) !== undefined;

/**
 * {@link isCompactionSummary} over a durable row: the request assembly reads the log's envelopes, and a turn
 * committed after a summary rides with its post-compaction context (RA-S10).
 *
 * @internal
 * @param message - One durable provider message.
 * @returns `true` for a summary.
 */
export const isCompactionSummaryRow = (message: ProviderMessage): boolean => {
  if (message.role !== 'user') {
    return false;
  }
  const text =
    typeof message.content === 'string'
      ? message.content
      : Array.isArray(message.content)
        ? message.content
            .map((block) => (zodUtility.isObject(block) && typeof block['text'] === 'string' ? block['text'] : ''))
            .join('')
        : '';
  return /^<summary>\n[\s\S]*\n<\/summary>$/u.test(text);
};

const isValidCutPoint = (message: AgentMessage): boolean => message.role !== 'toolResult';

const laterCutoff = (messages: readonly AgentMessage[], after: number): number | undefined => {
  for (let index = after + 1; index < messages.length; index++) {
    if (isValidCutPoint(messages[index]!)) {
      return index;
    }
  }
  return after < messages.length && messages.at(-1)?.role !== 'user' ? messages.length : undefined;
};

const tokenBudgetCutoff = (messages: readonly AgentMessage[], keepRecentTokens: number): number => {
  const cutPoints = messages.flatMap((message, index) =>
    isValidCutPoint(message) && !isCompactionSummary(message) ? [index] : [],
  );
  let cutoff = cutPoints[0] ?? 0;
  let accumulated = 0;
  for (let index = messages.length - 1; index >= 0; index--) {
    if (!isCompactionSummary(messages[index]!)) {
      accumulated += estimateTokens(messages[index]!);
    }
    if (accumulated >= keepRecentTokens) {
      cutoff = cutPoints.find((cut) => cut >= index) ?? cutoff;
      break;
    }
  }
  if (cutoff === 0 && messages.length > 1) {
    cutoff = cutPoints.findLast((cut) => cut > 0) ?? 0;
  }
  if (messages[cutoff]?.role !== 'user') {
    const turnStart = messages.slice(0, cutoff + 1).findLastIndex((message) => message.role === 'user');
    // Keep a whole earlier turn where possible; an oversized single turn must split.
    cutoff = turnStart > 0 ? turnStart : cutoff;
  }
  while (messageTokens(messages.slice(cutoff)) > keepRecentTokens) {
    const later = laterCutoff(messages, cutoff);
    if (later === undefined) {
      break;
    }
    cutoff = later;
  }
  return cutoff;
};

const userText = (message: AgentMessage): string => {
  if (message.role !== 'user') {
    return '';
  }
  return typeof message.content === 'string'
    ? message.content
    : message.content.map((block) => (block.type === 'text' ? block.text : '')).join('');
};

const tagsOf = (text: string): readonly string[] => text.match(/<[a-z][\w:-]*(?:\s[^>]*)?>/giu) ?? [];

/**
 * Whether a message of the model's context is one the person wrote: a user row that is not a compaction summary and
 * whose metadata `isPersonsMetadata` reads as the person's (so not a safeguard nudge, an interrupt note or the
 * chat-state note). It is `isPersonsMessage` of `#log/event-types.js` for the context the model is sent, where a
 * summary and a reminder are user rows too. Provenance decides: a person's message that quotes `<system-reminder>` is
 * still theirs. Only a row that reached the context with no metadata at all is read by its form, and then only a row
 * that is wholly a reminder is Tau's.
 *
 * Compaction keeps the newest such message whole, and the safeguards count the agent's tool calls from it, so the two
 * read "the person last spoke here" from this one definition.
 *
 * @internal
 * @param message - One message of the model's context.
 * @param identities - The session's message identities, which carry each row's durable metadata.
 * @returns `true` for the person's own message.
 */
export const isPersonsContextMessage = (message: AgentMessage, identities: SessionRecord['messages']): boolean => {
  if (message.role !== 'user' || summaryText(message) !== undefined) {
    return false;
  }
  const metadata = identities.metadata(message);
  if (metadata !== undefined) {
    return isPersonsMetadata(metadata);
  }
  return !/^\s*<system-reminder>/iu.test(userText(message));
};

const lastUserText = (messages: readonly AgentMessage[]): string => {
  for (let index = messages.length - 1; index >= 0; index--) {
    const text = userText(messages[index]!);
    if (text) {
      return text;
    }
  }
  return '';
};

const keepContext = (
  messages: readonly AgentMessage[],
  identities: SessionRecord['messages'],
): { readonly tags: string[]; readonly messages: ReadonlySet<AgentMessage> } => {
  const newestByTag = new Map<string, AgentMessage>();
  const safety = new Set<AgentMessage>();
  let newestUser: AgentMessage | undefined;
  for (const message of messages) {
    const text = userText(message);
    const tags = tagsOf(text);
    for (const tag of tags) {
      if (tag.toLowerCase().includes('safety')) {
        safety.add(message);
        newestByTag.set(tag, message);
      } else if (tag.toLowerCase().includes('system-reminder')) {
        newestByTag.set(tag, message);
      }
    }
    if (isPersonsContextMessage(message, identities)) {
      newestUser = message;
    }
  }
  return {
    tags: [...newestByTag.keys()],
    messages: new Set([...safety, ...newestByTag.values(), ...(newestUser ? [newestUser] : [])]),
  };
};

const preserveDuringCompaction = (message: AgentMessage, pinned: ReadonlySet<AgentMessage>): boolean =>
  summaryText(message) === undefined && pinned.has(message);

const placeholderSummary = (messages: readonly AgentMessage[]): string => {
  const turns = Math.max(
    1,
    messages.filter((message) => message.role === 'user' && summaryText(message) === undefined).length,
  );
  return `Compaction could not summarize ${messages.length} message${messages.length === 1 ? '' : 's'} spanning ${turns} turn${turns === 1 ? '' : 's'}. The project files are the source of truth for the current work.`;
};

/** Compaction refusals: each resets the breaker, as a refused pass is not an over-budget summary. */
const compactionRefusals: ReadonlySet<string> = new Set([
  'SUMMARY_REQUIRED',
  'NO_EVICTABLE_HISTORY',
  'SESSION_LOG_INTEGRITY',
]);

/** What the durable log says about a chat's compaction (RA-S10, L2a D15). @internal */
export type CompactionFold = Readonly<{
  /** Consecutive over-budget generated summaries, across runs: the breaker opens on the third. */
  strikes: number;
  /** The last pass's measured overhead, until a later usage-bearing assistant re-measures it. */
  anchor?: NonNullable<CompactionTrace['anchor']>;
}>;

/**
 * Fold a chat's compaction state from its rows, so every admission and resume starts where the chat is, not from zero.
 *
 * A strike is an over-budget generated summary. A healthy summary, a placeholder, a tier-one clearing and a compaction
 * refusal reset the count; `CIRCUIT_BREAKER_OPEN` does not, so each gesture after the breaker opened costs at most one
 * summary (RA-Q6). The anchor is the last trace's measured overhead; a later assistant that reports usage retires it.
 *
 * @internal
 * @param events - The chat's rows, in log order.
 * @returns The fold.
 */
export const compactionFoldOf = (events: readonly SessionLogEvent[]): CompactionFold => {
  let strikes = 0;
  let anchor: CompactionFold['anchor'];
  for (const event of events) {
    if ((event.type === 'history.compacted' || event.type === 'message.envelope-replaced') && event.details) {
      anchor = event.details.anchor ?? anchor;
    } else if (
      event.type === 'message.appended' &&
      event.message.role === 'assistant' &&
      event.message.metadata?.usage !== undefined
    ) {
      anchor = undefined;
    }
    if (event.type === 'history.compacted') {
      strikes = event.details?.overBudget === true && event.details.summary !== 'placeholder' ? strikes + 1 : 0;
    } else if (event.type === 'message.envelope-replaced' && event.details?.tier === 'tool_result_clearing') {
      strikes = 0;
    } else if (
      event.type === 'run.lifecycle' &&
      event.state === 'failed' &&
      compactionRefusals.has(event.detail?.code ?? '')
    ) {
      strikes = 0;
    }
  }
  return { strikes, ...(anchor === undefined ? {} : { anchor }) };
};

/** Install two-tier compaction on pi's durable turn and overflow seams. @public */
export const installCompaction = (
  options: CreateCompactionOptions,
): {
  readonly prepareTurn: (signal?: AbortSignal) => Promise<AgentMessage[]>;
  readonly wrapStreamFn: (base: StreamFn) => StreamFn;
} => {
  const { agent } = options;
  const priorPrepare = agent.prepareNextTurn;
  const now = options.now ?? Date.now;
  let strikes = 0;
  let pendingFailure: HostCompactionError | undefined;

  /*
   * Estimate what the next request will cost the provider.
   *
   * pi anchors its estimate on the usage the last retained assistant reported,
   * because most of a real request is fixed per-call overhead — system prompt,
   * tool schemas, injected skills — that no message estimate can see (about
   * 90 %, per `docs/research/chat-compaction-cascade-fixed-overhead.md`).
   * Eviction cannot move a number the provider already reported, though, so
   * reusing that anchor after a compaction reports a context that no longer
   * exists: tier one could never report success, and the post-summary strike
   * landed on 2 so the same turn's next attempt opened the circuit breaker.
   *
   * Split the anchor instead into the overhead it implies and the messages it
   * measured, then project every candidate as that overhead plus the
   * candidate's own message estimate. On the array the anchor measured this is
   * pi's own number, eviction and tool-result clearing move it by exactly what
   * they removed, a fresh assistant re-measures the overhead by itself, and
   * nothing is counted twice.
   *
   * Once a summary is newer than the anchor, the anchor's usage no longer
   * measures these messages. pi treats such pre-summary usage as no anchor at
   * all (`_checkCompaction` in its coding agent). The overhead the compacting
   * pass measured is durable instead (`CompactionTrace.anchor`), so every later
   * admission carries it (RA-S10); a log without one falls back to the message
   * estimate until the next model call re-anchors it.
   */
  const contextTokens = (
    messages: readonly AgentMessage[],
    carried?: CompactionFold['anchor'],
  ): { readonly tokens: number; readonly anchored: boolean; readonly anchor?: CompactionFold['anchor'] } => {
    const estimate = estimateContextTokens([...messages]);
    if (estimate.lastUsageIndex === null) {
      return { tokens: estimate.tokens, anchored: false };
    }
    const anchor = messages[estimate.lastUsageIndex]!;
    // The durable id survives the per-turn rehydration that gives every message a new object identity.
    const messageId = options.record.messages.get(anchor);
    if (carried !== undefined && carried.messageId === messageId) {
      return { tokens: carried.tokens + messageTokens(messages), anchored: true, anchor: carried };
    }
    if (messages.some((message) => summaryText(message) !== undefined && message.timestamp >= anchor.timestamp)) {
      return { tokens: messageTokens(messages), anchored: false };
    }
    const tokens = Math.max(0, estimate.usageTokens - messageTokens(messages.slice(0, estimate.lastUsageIndex + 1)));
    return {
      tokens: tokens + messageTokens(messages),
      anchored: true,
      ...(messageId === undefined ? {} : { anchor: { messageId, tokens } }),
    };
  };

  const projectionId = (message: AgentMessage): MessageId => {
    const id = options.record.messages.get(message);
    if (!id) {
      throw new Error('Compaction received a message outside its durable projection.');
    }
    return id;
  };

  const prepareClearings = (cleared: readonly ClearedToolResult[]) =>
    cleared.map(({ original, replacement }) => {
      options.record.messages.transfer(original, replacement);
      return {
        messageId: projectionId(replacement),
        replacement: piMessageToProvider(replacement, options.record.messages),
      };
    });

  const persistClearings = async (
    replacements: ReturnType<typeof prepareClearings>,
    details?: CompactionTrace,
  ): Promise<void> => {
    for (const [index, { messageId, replacement }] of replacements.entries()) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Event-log cursor writes must remain ordered.
      await options.record.append({
        type: 'message.envelope-replaced',
        messageId,
        replacement,
        ...(index === 0 && details ? { details } : {}),
      });
    }
  };

  const compact = async ({
    input,
    lane,
    signal,
    force = false,
    discardedOverflowError,
  }: {
    readonly input: readonly AgentMessage[];
    readonly lane: CompactionTrace['lane'];
    readonly signal?: AbortSignal | undefined;
    readonly force?: boolean | undefined;
    readonly discardedOverflowError?: string | undefined;
  }): Promise<CompactionOutcome> => {
    /* The chat's strikes, not this session's: a fold over the log, so a new admission does not reset the breaker. */
    const fold = compactionFoldOf(await options.record.events());
    strikes = fold.strikes;
    /*
     * Measure the anchor against the untouched input, even when the overflow
     * lane forces the pass: tier one's candidate has already had tool-result
     * text removed, and measuring there would credit that text to the fixed
     * per-call overhead the provider reported.
     */
    const settings = compactionSettings(options.contextWindow);
    const trigger = contextTokens(input, fold.anchor);
    const fixedOverhead = Math.max(0, trigger.tokens - messageTokens(input));
    let summarizerAttempts = 0;
    let summarizerUsage: CompactionTrace['summarizerUsage'] = null;
    let summarizerError: string | undefined;
    let evictedCount = 0;
    let tokensAfter = trigger.tokens;
    let summaryKind: CompactionTrace['summary'];
    let overBudget = false;
    const trace = (tier: CompactionTrace['tier'], cleared: number): CompactionTrace => ({
      lane,
      tier,
      tokensBefore: trigger.tokens,
      tokensAfter,
      cleared,
      evicted: evictedCount,
      summarizerAttempts,
      summarizerUsage,
      ...(summarizerError === undefined ? {} : { summarizerError }),
      ...(summaryKind === undefined ? {} : { summary: summaryKind }),
      ...(overBudget ? { overBudget: true } : {}),
      ...(discardedOverflowError === undefined ? {} : { discardedOverflowError }),
      ...(trigger.anchor === undefined ? {} : { anchor: trigger.anchor }),
    });
    const refuse = ({
      code,
      message,
      tier,
      cleared = 0,
    }: {
      readonly code: HostCompactionError['code'];
      readonly message: string;
      readonly tier: CompactionTrace['tier'];
      readonly cleared?: number | undefined;
    }): never => {
      strikes = 0;
      throw new HostCompactionError(code, message, trace(tier, cleared));
    };
    const oversized = (force && !trigger.anchored) || trigger.tokens > options.contextWindow - settings.reserveTokens;
    if (!force && !oversized) {
      return { messages: [...input], cleared: 0, evicted: 0 };
    }
    const messageBudget = Math.max(
      32,
      options.contextWindow - settings.reserveTokens - settings.keepRecentTokens - fixedOverhead,
    );
    /*
     * Clear a result on its own only where eviction cannot take it. The model has
     * not answered it yet, so the only cut after it evicts every earlier turn with
     * it; or it is larger than a whole request, so no summarizer can read it. A
     * result the model already answered is ordinary history, evicted and
     * summarized with its turn.
     */
    const lastAnswer = input.findLastIndex((message) => message.role === 'assistant');
    const emergencyClearings = new Set(
      input.filter(
        (message, index) =>
          message.role === 'toolResult' &&
          estimateTokens(message) >
            (index > lastAnswer
              ? Math.max(messageBudget, settings.keepRecentTokens)
              : options.contextWindow - settings.reserveTokens),
      ),
    );
    const tierOne = clearOldToolResults(input, emergencyClearings);
    const tierOneTokens = fixedOverhead + messageTokens(tierOne.messages);
    /* What a summary may keep, and what clearing must reach to stand in for one. */
    const landingBudget = Math.min(messageBudget, settings.landingTokens);
    if (
      tierOne.cleared.length > 0 &&
      (emergencyClearings.size > 0 ||
        ((!force || trigger.anchored) && messageTokens(tierOne.messages) <= landingBudget))
    ) {
      tokensAfter = tierOneTokens;
      const details = trace('tool_result_clearing', tierOne.cleared.length);
      try {
        await persistClearings(prepareClearings(tierOne.cleared), details);
      } catch (error) {
        if (signal?.aborted) {
          throw error;
        }
        strikes = 0;
        throw new HostCompactionError(
          'SESSION_LOG_INTEGRITY',
          error instanceof Error ? error.message : String(error),
          details,
        );
      }
      strikes = 0;
      const outcome: CompactionOutcome = {
        messages: tierOne.messages,
        tier: 'tool_result_clearing',
        cleared: tierOne.cleared.length,
        evicted: 0,
        details,
      };
      options.onCompaction?.(outcome);
      return outcome;
    }

    const tierTwoMessages = input;
    const keep = keepContext(tierTwoMessages, options.record.messages);
    if (tierTwoMessages.length <= 1) {
      refuse({
        code: 'NO_EVICTABLE_HISTORY',
        message: 'Context is oversized but has no safe history to evict.',
        tier: 'summarization',
      });
    }
    let cutoff = tokenBudgetCutoff(tierTwoMessages, landingBudget);
    let evicted: AgentMessage[] = [];
    let summary: UserMessage;
    let messages: AgentMessage[];
    let placeholder = !options.summarize && !options.models;
    for (;;) {
      const prefix = tierTwoMessages.slice(0, cutoff);
      evicted = prefix.filter((message) => !preserveDuringCompaction(message, keep.messages));
      evictedCount = evicted.length;
      if (evicted.length === 0) {
        const later = laterCutoff(tierTwoMessages, cutoff);
        if (later !== undefined) {
          cutoff = later;
          continue;
        }
        refuse({
          code: 'NO_EVICTABLE_HISTORY',
          message: 'Context is oversized but has no safe history to evict or clear.',
          tier: 'summarization',
        });
      }
      const previousSummary = evicted.findLast((message) => summaryText(message) !== undefined);
      const previousSummaryText = previousSummary ? summaryText(previousSummary) : undefined;
      const messagesToSummarize = evicted.filter((message) => message !== previousSummary);
      if (messagesToSummarize.length === 0) {
        const later = laterCutoff(tierTwoMessages, cutoff);
        if (later !== undefined) {
          cutoff = later;
          continue;
        }
        refuse({
          code: 'NO_EVICTABLE_HISTORY',
          message: 'Context is oversized but has no safe history to evict or clear.',
          tier: 'summarization',
        });
      }
      let compactedSummary = '';
      if (!placeholder) {
        summarizerAttempts++;
        try {
          if (options.summarize) {
            // oxlint-disable-next-line eslint/no-await-in-loop -- An over-budget result must widen and summarize the new cut in the same pass.
            compactedSummary = await options.summarize({
              messages: messagesToSummarize,
              query: lastUserText(tierTwoMessages.slice(cutoff)),
              keepContextTags: keep.tags,
              previousSummary: previousSummaryText,
              signal,
            });
          } else {
            // The host already owns the cut and retained tail; summarize that exact prefix.
            // oxlint-disable-next-line eslint/no-await-in-loop -- An over-budget result widens the cut in the same pass.
            const result = await summarizeCompaction({
              messages: messagesToSummarize,
              previousSummary: previousSummaryText,
              models: options.models!,
              model: agent.state.model as Model<Api>,
              reserveTokens: settings.reserveTokens,
              signal,
            });
            compactedSummary = result.summary;
            summarizerUsage = combineUsage(summarizerUsage, result.usage);
          }
        } catch (error) {
          if (signal?.aborted) {
            throw error;
          }
          summarizerError = error instanceof Error ? error.message : String(error);
        }
        if (signal?.aborted) {
          throw new DOMException('Compaction aborted', 'AbortError');
        }
        placeholder = compactedSummary === '';
      }
      summaryKind = placeholder ? 'placeholder' : 'generated';
      compactedSummary = placeholder ? placeholderSummary(evicted) : compactedSummary;
      let latestInputTimestamp = 0;
      for (const message of evicted) {
        latestInputTimestamp = Math.max(latestInputTimestamp, message.timestamp);
      }
      summary = {
        role: 'user',
        content: [{ type: 'text', text: `<summary>\n${compactedSummary}\n</summary>` }],
        timestamp: Math.max(now(), latestInputTimestamp + 1),
      };
      const evictedSet = new Set(evicted);
      const firstIndex = tierTwoMessages.findIndex((message) => evictedSet.has(message));
      messages = tierTwoMessages.filter((message) => !evictedSet.has(message));
      messages.splice(firstIndex, 0, summary);
      tokensAfter = fixedOverhead + messageTokens(messages);
      if (messageTokens(messages) <= messageBudget) {
        break;
      }
      const later = laterCutoff(tierTwoMessages, cutoff);
      if (later === undefined) {
        overBudget = true;
        strikes = placeholder ? 0 : strikes + 1;
        if (strikes >= 3) {
          throw new HostCompactionError(
            'CIRCUIT_BREAKER_OPEN',
            'Repeated compaction could not restore provider headroom; start a new thread.',
            trace('summarization', 0),
          );
        }
        break;
      }
      cutoff = later;
    }

    const details = trace('summarization', 0);
    try {
      const piIds = evicted.map((message) => projectionId(message));
      const piIdSet = new Set(piIds);
      const toolCallIds = new Set(
        evicted.flatMap((message) => {
          if (message.role === 'toolResult') {
            return [message.toolCallId];
          }
          return message.role === 'assistant'
            ? message.content.flatMap((block) => (block.type === 'toolCall' ? [block.id] : []))
            : [];
        }),
      );
      const history = await options.record.history();
      const durableIds = history
        .filter(
          (message) =>
            piIdSet.has(message.id) || (message.role === 'tool-input' && toolCallIds.has(message.toolCallId)),
        )
        .map((message) => message.id);
      const projectedDurableIds = history
        .filter((message) => message.role !== 'tool-input' && durableIds.includes(message.id))
        .map((message) => message.id);
      if (
        piIdSet.size !== projectedDurableIds.length ||
        projectedDurableIds.some((id) => !piIdSet.has(id)) ||
        piIds.some((id) => !projectedDurableIds.includes(id))
      ) {
        throw new Error('Compaction projection diverged from durable history.');
      }
      const durableSummary = piMessageToProvider(summary, options.record.messages);
      if (signal?.aborted) {
        throw new DOMException('Compaction aborted', 'AbortError');
      }
      await options.record.append({
        type: 'history.compacted',
        evictedMessageIds: durableIds,
        summary: durableSummary,
        details,
      });
    } catch (error) {
      if (signal?.aborted) {
        throw error;
      }
      strikes = 0;
      throw new HostCompactionError(
        'SESSION_LOG_INTEGRITY',
        error instanceof Error ? error.message : String(error),
        details,
      );
    }
    if (!overBudget) {
      strikes = 0;
    }
    options.onSummary?.();
    const outcome: CompactionOutcome = {
      messages,
      tier: 'summarization',
      cleared: 0,
      evicted: evicted.length,
      details,
    };
    options.onCompaction?.(outcome);
    return outcome;
  };

  const compactionFailure = ({
    error,
    lane,
    input,
    signal,
    discardedOverflowError,
  }: {
    readonly error: unknown;
    readonly lane: CompactionTrace['lane'];
    readonly input: readonly AgentMessage[];
    readonly signal?: AbortSignal | undefined;
    readonly discardedOverflowError?: string | undefined;
  }): HostCompactionError => {
    if (signal?.aborted) {
      throw error;
    }
    if (error instanceof HostCompactionError) {
      return error;
    }
    strikes = 0;
    const { tokens } = contextTokens(input);
    return new HostCompactionError('SESSION_LOG_INTEGRITY', error instanceof Error ? error.message : String(error), {
      lane,
      tier: 'summarization',
      tokensBefore: tokens,
      tokensAfter: tokens,
      cleared: 0,
      evicted: 0,
      summarizerAttempts: 0,
      summarizerUsage: null,
      ...(discardedOverflowError === undefined ? {} : { discardedOverflowError }),
    });
  };

  const prepareTurn = async (signal?: AbortSignal): Promise<AgentMessage[]> => {
    let messages = [...agent.state.messages];
    try {
      messages = await options.projectHistory();
      agent.state.messages = agentHistory(agent, messages);
      const outcome = await compact({ input: messages, lane: 'start_of_turn', signal });
      pendingFailure = undefined;
      agent.state.messages = agentHistory(agent, outcome.messages);
      return outcome.messages;
    } catch (error) {
      /*
       * Fail the turn, not the chat. Escaping here left the run stranded on
       * `admitted` with nothing committed, so a chat whose history cannot be
       * compacted could never take another turn. The failure rides the same
       * seam the between-turn leg uses: the stream wrapper turns
       * it into this turn's coded error message.
       */
      pendingFailure = compactionFailure({ error, lane: 'start_of_turn', input: messages, signal });
      return messages;
    }
  };

  agent.prepareNextTurn = async (signal) => {
    const prior = await priorPrepare?.(signal);
    const priorContext: AgentContext = prior?.context ?? {
      messages: agent.state.messages,
      tools: agent.state.tools,
    };
    let projected = [...agent.state.messages];
    try {
      projected = await options.projectHistory();
      agent.state.messages = agentHistory(agent, projected);
      const outcome = await compact({ input: projected, lane: 'between_turn', signal });
      pendingFailure = undefined;
      agent.state.messages = agentHistory(agent, outcome.messages);
      return { ...prior, context: { ...priorContext, messages: [...agent.state.messages] } };
    } catch (error) {
      pendingFailure = compactionFailure({ error, lane: 'between_turn', input: projected, signal });
      return { ...prior, context: { ...priorContext, messages: [...agent.state.messages] } };
    }
  };

  const wrapStreamFunction =
    (base: StreamFn): StreamFn =>
    async (model, context, streamOptions) => {
      if (pendingFailure) {
        const failure = pendingFailure;
        pendingFailure = undefined;
        return failureStream(model, failure, now());
      }
      const first = await base(model, context, streamOptions);
      const message = await first.result();
      /* Only a refused call is sent again. Without the window, pi checks only its
       * provider-error case: a completed reply whose input exceeds Tau's capped
       * window was charged, and is the step's reply (RV5-F1). */
      if (!isContextOverflow(message)) {
        return first;
      }
      const discardedOverflowError = message.errorMessage;
      let projected = [...options.agent.state.messages];
      try {
        await options.settleDiscardedToolCalls?.();
        projected = await options.projectHistory();
        const emergency = await compact({
          input: projected,
          lane: 'overflow',
          signal: streamOptions?.signal,
          force: true,
          discardedOverflowError,
        });
        options.agent.state.messages = agentHistory(agent, emergency.messages);
        // Pi already applied convertToLlm/transformContext before this wrapper.
        // The durable projection is hydrated AgentMessage history, so only the
        // inner request-shaping middleware must run again for the bounded retry.
        return await base(
          model,
          { ...context, messages: agent.state.messages as typeof context.messages },
          streamOptions,
        );
      } catch (error) {
        return failureStream(
          model,
          compactionFailure({
            error,
            lane: 'overflow',
            input: projected,
            signal: streamOptions?.signal,
            discardedOverflowError,
          }),
          now(),
        );
      }
    };

  return { prepareTurn, wrapStreamFn: wrapStreamFunction };
};
