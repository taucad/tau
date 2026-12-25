/**
 * The external-agent run kind: `ExternalAgentPort`, backed by ACP adapters.
 *
 * **One session per chat, in the project's own tree.** V2 retires the per-run
 * workspace copy: an external agent works where a Tau turn works — the
 * workspace authority root in direct mode — and every turn of a chat prompts
 * the *same* vendor session, so turn two can see turn one's files and remembers
 * turn one's conversation.
 *
 * The adapter child and its connection are a cache keyed by agent and chat,
 * bounded by an idle timer and a small LRU cap. Correctness never depends on
 * that cache: an evicted session is restored with `session/resume` (r1 §3a), so
 * dropping one is a cost, not a semantic change.
 *
 * SP-4 Result 3 still stands — a user's own CLI config (`approval_policy =
 * "never"`, trusted project) beats the ACP mode, so product copy must not
 * promise per-action approval for external agents. What confines the agent is
 * the session `cwd` and the client filesystem fence in `session.ts`, and, when
 * a chat asks for it, a revision checkout rather than the authority root.
 */

import { acpSessionIdSchema, agentHostIdSchema, messageIdSchema, storedRunIdSchema } from '@taucad/agent-host/wire';
import { createHash, randomUUID } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { createActor } from 'xstate';
import type { Actor } from 'xstate';
import type { ContentBlock, McpServer, StopReason, Usage as AcpUsage } from '@agentclientprotocol/sdk';

import { isPersonsMessage, isResumableRunFailure, materializeAttachments, reduceEventLog } from '@taucad/agent-host';
import type {
  DocumentBlockBuilder,
  ExternalAgentPort,
  ExternalAgentPrewarm,
  ExternalAgentTurn,
  JsonObject,
  JsonValue,
  ProviderMessage,
  RunLifecycleEvent,
} from '@taucad/agent-host';
import { createNodeAttachmentReader } from '@taucad/agent-host/node';
import { createSkillBundleRegistry } from '@taucad/agent-tools/registry';
import { tauMcpInstructions } from '@taucad/mcp';
import { tauMcpKernelDigest } from '@taucad/chat/prompts/kernel-routing-digest';
import { isRecord } from '@taucad/utils/schema';
import type { QuestionRecordFileSystem } from '@taucad/chat/rpc';
import { replyStyleBlock, replyStyleSent } from '#acp/reply-style.js';

import { failureError } from '#acp/acp-session.machine.js';
import type { AcpFailure, AcpTurnResult } from '#acp/acp-session.machine.js';
import { provideAcpSession } from '#acp/acp-session-logic.js';
import { acpSessionsMachine } from '#acp/acp-sessions.machine.js';
import type { AcpAcquire, AcpPrewarm } from '#acp/acp-sessions.machine.js';
import { createAcpMediaStore } from '#acp/media.js';
import type { AgentMediaTranscoder } from '#acp/media.js';
import type { AcpLentSeams } from '#acp/acp-session-logic.js';
import type { AcpLimitReset } from '#acp/session.js';
import type { AcpWireFrame } from '#acp/spawn.js';
import type { AcpAdapter } from '#acp/registry.js';
import type { AcpGrantLedger } from '#acp/acp-grants.js';
import type { HostSystemSkillBundle } from '#agent-tools.js';
import { defaultConfigDirectory } from '#credential-store.js';
import type { AcpSessionId, AgentHostId, ChatId, MessageId, StoredRunId } from '@taucad/agent-host/wire';
import { acpRequestIdSchema } from '#host-ids.js';
import type { AcpRequestId } from '#host-ids.js';

/** Name the daemon's own MCP server carries inside an agent session. @public */
export const tauMcpServerName = 'tau';

/**
 * Milliseconds a live session may sit idle before it is closed.
 *
 * Fifteen minutes is short enough that an abandoned chat does not hold an
 * adapter process all day. It bounds idleness only: a chat prompted every
 * fourteen minutes keeps its session for as long as it likes, which is why the
 * MCP capability's expiry is handled as an eviction of its own
 * ({@link acpCapabilityRenewalMargin}), not by this timer (r1 risk 3, review
 * 2-review S1).
 *
 * @public
 */
export const acpSessionIdleTimeout = 15 * 60 * 1000;

/**
 * Milliseconds before a capability's expiry at which its session is closed
 * instead of reused, so the next turn reopens with a fresh capability.
 *
 * @public
 */
export const acpCapabilityRenewalMargin = 60 * 60 * 1000;

/**
 * Live sessions one host keeps warm before evicting the least recently used.
 *
 * One idle Node process per open chat is the cost; four bounds it. Eviction is
 * `session/close` plus a `session/resume` on the chat's next turn, which is the
 * cold path this design already has to be correct on.
 *
 * @public
 */
export const acpLiveSessionLimit = 4;

/**
 * An external turn with its placed root: W8 TS-S4 adds `root` to `ExternalAgentTurn`, the checkout a placed attempt's
 * grant rooted it at. Typed here until then; the intersection stays compatible once the field lands.
 */
type PlacedExternalAgentTurn = ExternalAgentTurn & Readonly<{ root?: string | undefined }>;

/** Options for {@link createAcpExternalAgentPort}. @public */
export type AcpExternalAgentPortOptions = {
  /** Adapters this daemon resolved and probed. */
  readonly agents: readonly AcpAdapter[];
  /** Absolute workspace root; the agent's `cwd` in direct mode. */
  readonly workspaceRoot: string;
  /** Package-owned skills published to the adapter's native skill loader. */
  readonly systemSkillBundles?: readonly HostSystemSkillBundle[] | undefined;
  /**
   * Host-local MCP endpoint (X4). Present, every session is offered the `tau`
   * server with a capability minted for *that chat session*; absent, the agent
   * runs with its own tools only.
   */
  readonly mcp?:
    | {
        readonly url: string;
        mint(input: { readonly runId: StoredRunId; readonly chatId: ChatId }): {
          readonly token: string;
          /** ISO instant after which the endpoint rejects the token. */
          readonly expiresAt: string;
        };
        activate(input: {
          readonly token: string;
          readonly runId: StoredRunId;
          readonly chatId: ChatId;
          readonly signal: AbortSignal;
        }): () => void | Promise<void>;
      }
    | undefined;
  readonly onFrame?: ((frame: AcpWireFrame) => void) | undefined;
  readonly createId?: (() => string) | undefined;
  /** Idle milliseconds before a live session is closed; defaults to {@link acpSessionIdleTimeout}. */
  readonly idleTimeout?: number | undefined;
  /** The clock an acquire is stamped with, for the capability's renewal margin; defaults to `Date.now`. */
  readonly now?: (() => number) | undefined;
  /**
   * Where the host prepared each admitted turn to run (V19).
   *
   * The same map the project's revision tree writes: a live-checkout turn publishes the
   * workspace root, candidate mode the revision checkout the authority
   * materialized for this run. Absent — or missing this run — falls back to
   * {@link AcpExternalAgentPortOptions.workspaceRoot}, which is the direct-mode
   * answer, so a host with no revision port still runs.
   */
  readonly checkouts?: ReadonlyMap<string, { readonly cwd: string; readonly mode: string }> | undefined;
  /**
   * The host runtime's image transcoder, for agent media the chat cannot store as sent (an AVIF, a GIF, an oversized
   * JPEG): converted to JPEG before it is filed. Absent, media is filed as sent and an unstorable type stays inline.
   */
  readonly mediaTranscoder?: AgentMediaTranscoder | undefined;
  /**
   * This project's grant ledger (R2): an "Always Allow" the person gave an agent here, recorded by the host outside
   * the working tree so a replaced adapter child or a restarted host does not ask again. Absent, every request is
   * presented as the provider describes it and nothing is answered without a card.
   */
  readonly grants?: AcpGrantLedger | undefined;
};

/**
 * Where each vendor's native catalog finds skills under an additional directory: Codex reads `.agents/skills` (and Grok
 * the `.agents` plugin root), Claude Code only `.claude/skills` (observed with Claude Code 2.1.325 and `--add-dir`,
 * 2026-11-17). Both trees hold the same verified bytes; part of the digest so an older one-tree publication is not reused.
 */
const skillLayouts = ['.agents/skills', '.claude/skills'] as const;

/**
 * Publish the host's system skill bundles once per content version, under the config directory.
 *
 * @param bundles - The bundles to publish.
 * @param signal - Aborts the publication.
 * @returns The published root, or `undefined` when there is nothing to publish.
 * @internal
 */
export const publishSystemSkills = async (
  bundles: readonly HostSystemSkillBundle[] | undefined,
  signal: AbortSignal,
): Promise<{ readonly root: string } | undefined> => {
  if (!bundles || bundles.length === 0) {
    return undefined;
  }
  const registry = createSkillBundleRegistry(bundles);
  const parent = join(defaultConfigDirectory(), 'acp-skills');
  await mkdir(parent, { recursive: true, mode: 0o700 });
  /* Codex and Claude Code register this directory only with their native skill catalogs. It is
   * deliberately outside cwd and the operating-system temporary roots that a
   * workspace-write sandbox grants by default. Project skill discovery still
   * runs first and owns native precedence; an invalid project entry cannot
   * erase a valid package skill before that loader sees either candidate. */
  const digest = createHash('sha256')
    .update(
      JSON.stringify({
        layout: skillLayouts,
        bundles: registry.bundles.map((bundle) => ({
          slug: bundle.slug,
          files: bundle.files.map(({ path, sha256 }) => ({ path, sha256 })),
        })),
      }),
    )
    .digest('hex');
  const root = join(parent, digest);
  const stagingRoot = await mkdtemp(join(parent, '.staging-'));
  const verified = new Map<string, string>();
  try {
    for (const bundle of registry.bundles) {
      for (const resource of bundle.files) {
        signal.throwIfAborted();
        // oxlint-disable-next-line no-await-in-loop -- resources must be verified and published in their manifest order.
        const bytes = await readFile(new URL(resource.url), { signal });
        const fingerprint = createHash('sha256').update(bytes).digest('hex');
        if (bytes.byteLength !== resource.byteLength || fingerprint !== resource.sha256) {
          throw new Error(`System skill resource changed after generation: ${bundle.slug}/${resource.path}`);
        }
        if (resource.path === 'SKILL.md' && bytes.toString('utf8') !== bundle.body) {
          throw new Error(`System skill body does not match SKILL.md: ${bundle.slug}`);
        }
        for (const layout of skillLayouts) {
          const relative = join(layout, bundle.slug, resource.path);
          const target = join(stagingRoot, relative);
          verified.set(relative, fingerprint);
          // oxlint-disable-next-line no-await-in-loop -- each verified resource needs its parent before its atomic publication.
          await mkdir(dirname(target), { recursive: true });
          // oxlint-disable-next-line no-await-in-loop -- resources must be complete before the directory becomes visible.
          await writeFile(target, bytes, { signal });
        }
      }
    }
    try {
      await rename(stagingRoot, root);
    } catch (error) {
      /* Windows refuses to rename a directory onto an existing one with EPERM, not ENOTEMPTY. */
      const published =
        isRecord(error) &&
        (error['code'] === 'EEXIST' ||
          error['code'] === 'ENOTEMPTY' ||
          (error['code'] === 'EPERM' &&
            (await stat(root).then(
              (entry) => entry.isDirectory(),
              () => false,
            ))));
      if (!published) {
        throw error;
      }
      for (const [path, fingerprint] of verified) {
        // oxlint-disable-next-line no-await-in-loop -- verify the existing immutable publication before native discovery.
        const published = await readFile(join(root, path), { signal });
        if (createHash('sha256').update(published).digest('hex') !== fingerprint) {
          throw new Error(`Published system skill resource changed: ${path}`);
        }
      }
    }
    // Ponytail: retain one tree per content version; GC needs vendor-session reference ownership, not a connection TTL.
    return { root };
  } finally {
    await rm(stagingRoot, { recursive: true, force: true });
  }
};

const record = (value: unknown): Record<string, JsonValue> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- a durable message body is JSON by construction of the log.
      (value as Record<string, JsonValue>)
    : undefined;

/**
 * One durable message block as the protocol carries it.
 *
 * An image is a *block*, not a dropped attachment: `session.prompt` refuses it
 * loudly when the agent cannot read one, which is the whole point of carrying
 * it this far (V12). A `resource_link` passes through for the same reason — the
 * agent can fetch it back through `fs/read_text_file`, which this host already
 * serves and fences.
 *
 * @param block - One entry of the user message's content array.
 * @returns The ACP block, or `undefined` for a shape ACP has no carrier for.
 */
const contentBlockOf = (block: unknown): ContentBlock | undefined => {
  const fields = record(block);
  if (typeof fields?.['text'] === 'string') {
    return { type: 'text', text: fields['text'] };
  }
  if (fields?.['type'] === 'image' && typeof fields['data'] === 'string' && typeof fields['mimeType'] === 'string') {
    return { type: 'image', data: fields['data'], mimeType: fields['mimeType'] };
  }
  if (fields?.['type'] === 'audio' && typeof fields['data'] === 'string' && typeof fields['mimeType'] === 'string') {
    return { type: 'audio', data: fields['data'], mimeType: fields['mimeType'] };
  }
  if (fields?.['type'] === 'resource_link' && typeof fields['uri'] === 'string') {
    return {
      type: 'resource_link',
      uri: fields['uri'],
      name: typeof fields['name'] === 'string' ? fields['name'] : fields['uri'],
    };
  }
  if (fields?.['type'] === 'resource') {
    const resource = record(fields['resource']);
    if (typeof resource?.['uri'] === 'string' && typeof resource['text'] === 'string') {
      return {
        type: 'resource',
        resource: {
          uri: resource['uri'],
          text: resource['text'],
          ...(typeof resource['mimeType'] === 'string' ? { mimeType: resource['mimeType'] } : {}),
        },
      };
    }
    if (typeof resource?.['uri'] === 'string' && typeof resource['blob'] === 'string') {
      return {
        type: 'resource',
        resource: {
          uri: resource['uri'],
          blob: resource['blob'],
          ...(typeof resource['mimeType'] === 'string' ? { mimeType: resource['mimeType'] } : {}),
        },
      };
    }
  }
  return undefined;
};

/**
 * One piece of Tau's own context, embedded rather than written into the tree (V12).
 *
 * @param uri - The `tau://` name this context is addressed by.
 * @param mimeType - How the agent should read it.
 * @param text - The context itself.
 * @returns The embedded resource block.
 */
const contextBlock = (uri: string, mimeType: string, text: string): ContentBlock => ({
  type: 'resource',
  resource: { uri, mimeType, text },
});

/**
 * The CAD context a Tau turn composes, as embedded resources.
 *
 * V12 supersedes the cheaper rung r4 proposed: in direct mode the agent's cwd
 * *is* the user's project, so writing an `AGENTS.md` there would put a Tau
 * control file in the authored tree (filesystem policy Rule 16) and capture it
 * into every revision. The same bytes ride the prompt instead, on the session's
 * first turn only. Current project facts still ride every turn so a session
 * resumed after another agent's edit cannot keep stale context (EQ8).
 *
 * The project's own `AGENTS.md` is not among them: the agent runs in the
 * project and reads that file from its working directory by its vendor's rule,
 * so Tau does not re-send it. The client's `memory` record carries it for Tau's
 * own agent only.
 *
 * This content is transmitted to the vendor, exactly like the tree the agent
 * already reads.
 *
 * The guidance carries the digest that asks for no kernel announcement, and the reply-style block (agent user-facing
 * prose blueprint, C9) is the last of Tau's blocks, so nothing Tau sends after it contradicts it. A vendor session is
 * sent the block once: with the guidance on its first prompt, and for a session that began without it (a chat older
 * than the block) with the guidance again on its next prompt.
 *
 * @param config - The admission config the client sent for this turn.
 * @param first - Whether this is the first prompt on the vendor session.
 * @param styled - Whether the vendor session has already been sent the reply-style block.
 * @returns The resource blocks, or none when the client sent no context.
 */
/** The MCP instructions and the kernel routing digest (automatic kernel selection blueprint D4): an ACP agent reaches no
 * plugin skill, so the digest is what tells it how to choose a kernel for an entry-less project. */
const agentGuidance = `${tauMcpInstructions}\n\n${tauMcpKernelDigest}`;

const cadContextBlocks = (
  config: ExternalAgentTurn['config'],
  first: boolean,
  styled: boolean,
): readonly ContentBlock[] => {
  if (!config) {
    return [];
  }
  const skills = config.clientContext?.skills ?? [];
  const sendsReplyStyle = !styled;
  return [
    ...(first || sendsReplyStyle ? [contextBlock('tau://agent-guidance', 'text/markdown', agentGuidance)] : []),
    ...(skills.length === 0
      ? []
      : [
          contextBlock(
            'tau://skills',
            'text/markdown',
            skills.map((skill) => `- ${skill.name}: ${skill.description}`).join('\n'),
          ),
        ]),
    ...(config.snapshot === undefined
      ? []
      : [contextBlock('tau://snapshot', 'application/json', JSON.stringify(config.snapshot))]),
    ...(sendsReplyStyle ? [replyStyleBlock] : []),
  ];
};

/** How long the handoff block one prompt carries may be, in characters, header included: the most recent turns are kept. */
const handoffCharacters = 24_000;

/** A message's plain text, or `undefined` when it carries none (tool calls, media). */
const messageText = (message: ProviderMessage): string | undefined => {
  const { content } = message as { readonly content?: unknown };
  if (typeof content === 'string') {
    return content.trim() === '' ? undefined : content;
  }
  if (!Array.isArray(content)) {
    return undefined;
  }
  const text = content
    .map((part: unknown) =>
      isRecord(part) && part['type'] === 'text' && typeof part['text'] === 'string' ? part['text'] : '',
    )
    .join('')
    .trim();
  return text === '' ? undefined : text;
};

/**
 * Where the vendor session `sessionId` ran its last turn in a transcript: the index of that turn's user message, or -1.
 * A session's opening turn names it on its marker; a later turn's marker may carry no id, and then continues the
 * session its own device and host (`deviceId`, `hostId`) most recently named. A marker naming a session id that does
 * not parse opened a fresh session, so it ends that owner's earlier one. A host id alone is not a session's
 * owner: every desktop places its own agents as `desktop`.
 */
const lastTurnOfSession = (transcript: readonly ProviderMessage[], agentId: string, sessionId: string): number => {
  /* Each owner's most recently named session: two devices' sessions of one agent interleave in a merged chat. */
  const named = new Map<string, AcpSessionId>();
  let last = -1;
  for (const [index, message] of transcript.entries()) {
    const marker = message.metadata?.tauInternal;
    if (
      message.role !== 'user' ||
      !isRecord(marker) ||
      marker['kind'] !== 'external-agent' ||
      marker['agentId'] !== agentId
    ) {
      continue;
    }
    const owner = JSON.stringify([marker['deviceId'] ?? null, marker['hostId'] ?? null]);
    const opened = marker['acpSessionId'];
    if (typeof opened === 'string') {
      /* A session id that does not parse still ends the owner's earlier session: its turn opened a fresh one, as the
       * runner reads such a record (`recordedSession`), so its turns are never credited to the earlier session. */
      const parsed = acpSessionIdSchema.safeParse(opened);
      if (parsed.success) {
        named.set(owner, parsed.data);
      } else {
        named.delete(owner);
      }
    }
    if (named.get(owner) === sessionId) {
      last = index;
    }
  }
  return last;
};

/** Keep a line within `budget` characters: its tail, marked as cut. */
const tailOf = (line: string, budget: number): string => {
  const marker = '[earlier text cut] ';
  return line.length <= budget ? line : `${marker}${line.slice(line.length - (budget - marker.length))}`;
};

/**
 * The chat's turns this vendor session has not seen, as one context block (seamless handoff, XD1).
 *
 * An agent keeps its own session: a turn Tau ran, or another device ran and sync brought into the chat's segments,
 * never reached it. A fresh session has seen none of the chat; a session it continues has seen everything up to the
 * end of its own last turn. The person's words ({@link isPersonsMessage}, never a user message Tau made for itself)
 * and the replies are carried as text, most recent kept within {@link handoffCharacters}; tool calls and media are not.
 *
 * @param turn - The turn, with the chat's merged transcript.
 * @param sessionId - The vendor session the prompt goes to, or `undefined` for a fresh one.
 * @returns The block, or none when nothing is unseen or this turn sends no new message.
 * @internal
 */
export const handoffBlocks = (
  turn: ExternalAgentTurn,
  sessionId: AcpSessionId | undefined,
): readonly ContentBlock[] => {
  const { transcript, message } = turn;
  if (transcript === undefined || message === undefined) {
    return [];
  }
  const end = transcript.findIndex((entry) => entry.id === message.id);
  const prior = end === -1 ? transcript : transcript.slice(0, end);
  let start = 0;
  if (sessionId !== undefined) {
    const own = lastTurnOfSession(prior, turn.agentId, sessionId);
    if (own === -1) {
      /* The session's own turns are gone from the history (compacted or rewound away): it saw the chat up to there,
       * and what came after cannot be told from what it saw, so nothing is resent rather than everything. */
      return [];
    }
    start = own + 1;
    while (start < prior.length && prior[start]!.role !== 'user') {
      start++;
    }
  }
  const lines = prior.slice(start).flatMap((entry) => {
    /* The person's words as theirs, never a user message Tau made for itself (the same rule an abandoned run keeps). */
    const text = isPersonsMessage(entry) || entry.role === 'assistant' ? messageText(entry) : undefined;
    return text === undefined ? [] : [{ label: `**${entry.role}**: `, text }];
  });
  if (lines.length === 0) {
    return [];
  }
  /*
   * Most recent first within the budget, counted on the block as sent: the header and each separator count. The newest
   * message alone is cut to what is left, keeping its tail.
   */
  const header =
    'Earlier turns of this chat that this session has not seen (run by Tau, or on another device), oldest first:\n\n';
  const separator = '\n\n';
  const budget = handoffCharacters - header.length;
  const kept: string[] = [];
  let size = 0;
  for (const { label, text } of lines.toReversed()) {
    const line = `${label}${text}`;
    const cost = line.length + (kept.length === 0 ? 0 : separator.length);
    if (size + cost > budget) {
      /* Who said it stays; only what they said is cut. */
      if (kept.length === 0) {
        kept.unshift(`${label}${tailOf(text, budget - label.length)}`);
      }
      break;
    }
    kept.unshift(line);
    size += cost;
  }
  return [contextBlock('tau://chat-handoff', 'text/markdown', `${header}${kept.join(separator)}`)];
};

/**
 * The prompt this turn sends, as content blocks.
 *
 * @param turn - The turn whose message carries the prompt.
 * @param session - Whether this is the first prompt of a fresh vendor session, and whether the session has already
 *   been sent the reply-style block.
 * @returns The blocks, or `undefined` when this turn only reattaches.
 */
const promptBlocksOf = (
  turn: ExternalAgentTurn,
  { first, styled }: { readonly first: boolean; readonly styled: boolean },
  handoff: readonly ContentBlock[] = [],
): readonly ContentBlock[] | undefined => {
  const { content } = turn.message ?? {};
  const blocks =
    typeof content === 'string'
      ? [{ type: 'text', text: content } satisfies ContentBlock]
      : Array.isArray(content)
        ? content.map((block) => {
            const mapped = contentBlockOf(block);
            if (!mapped) {
              throw Object.assign(new Error('This user message contains a block ACP cannot carry.'), {
                code: 'EXTERNAL_AGENT_CONTENT_UNSUPPORTED',
              });
            }
            return mapped;
          })
        : [];
  if (blocks.length === 0) {
    return undefined;
  }
  /* The user's own blocks lead: a vendor names its mirrored thread after the
   * prompt's first text (Codex titled every Tau thread "tau://agent-guidance…"). */
  return [...blocks, ...handoff, ...cadContextBlocks(turn.config, first, styled)];
};

/**
 * The chat directory of the live project, where questions are recorded (agent questions blueprint D3).
 *
 * The record lives beside the chat's log in the workspace root the person's
 * client watches, never in a candidate checkout.
 *
 * @param workspaceRoot - Absolute project root.
 * @returns Read and write access for project-relative record paths.
 */
const questionRecordFileSystem = (workspaceRoot: string): QuestionRecordFileSystem => ({
  exists: async (path) => {
    try {
      await access(join(workspaceRoot, path));
      return true;
    } catch {
      return false;
    }
  },
  readFile: async (path) => readFile(join(workspaceRoot, path), 'utf8'),
  writeFile: async (path, content) => {
    const target = join(workspaceRoot, path);
    await mkdir(dirname(target), { recursive: true });
    const temporary = `${target}.${randomUUID()}.tmp`;
    await writeFile(temporary, content);
    await rename(temporary, target);
  },
});

/**
 * A document as ACP carries it (D23): a link to the file *and* its bytes.
 *
 * Two carriers, because the adapters have no document item. A `resource` blob
 * reaches the model as raw base64 inside a text block (codex-acp's
 * `buildPromptItems`), which it can only read by hand-inflating the stream — an
 * observed ~190 s of reasoning for one PDF. The `resource_link` names the path
 * the agent's own document tooling opens; the blob stays so an agent whose
 * sandbox excludes the workspace root still receives the bytes.
 *
 * The attachment always lives under the workspace root, in every revision mode
 * ({@link createAcpExternalAgentPort}'s reader is rooted there), so the path is
 * always derivable.
 *
 * @param workspaceRoot - The root the chat's `.tau/chats` lives under.
 * @param chatId - The chat owning the attachment directory.
 * @returns The builder {@link materializeAttachments} calls per document.
 */
const acpDocumentBlock =
  (workspaceRoot: string, chatId: ChatId): DocumentBlockBuilder =>
  (hash, document, reference): readonly JsonValue[] => {
    const extension = reference.path.slice(reference.path.lastIndexOf('.'));
    return [
      {
        type: 'resource_link',
        uri: pathToFileURL(join(workspaceRoot, '.tau', 'chats', chatId, reference.path)).href,
        name: reference.filename ?? `${hash}${extension}`,
      },
      {
        type: 'resource',
        resource: {
          uri: `tau://attachments/${hash}${extension}`,
          mimeType: document.mediaType,
          blob: document.data,
        },
      },
    ];
  };

const stringField = (state: JsonObject | undefined, name: string): string | undefined => {
  const value = state?.[name];
  return typeof value === 'string' ? value : undefined;
};

/**
 * A stored host or session id, parsed by its kind. A record is read per field: an id that is text but does not parse is
 * reported and read as absent, as one that is not text always has been, so the turn opens a fresh session rather than
 * fail. An unreadable host id also leaves the record unowned (`recordedSession`).
 */
const parsedField = <Kind extends string>(
  value: JsonValue | undefined,
  schema: Readonly<{ safeParse: (value: unknown) => { success: true; data: Kind } | { success: false } }>,
  noun: 'host' | 'session',
): Kind | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    console.warn(`[host] A recorded external agent ${noun} id does not parse; it is read as absent.`);
    return undefined;
  }
  return parsed.data;
};

/**
 * What a resumed turn says when it has no new message of its own.
 *
 * A resume re-enters the vendor session that already holds this turn, so it
 * sends no user message: replaying the one the turn started from would make
 * the agent begin it again, and the host cannot re-append that message's id
 * anyway. One sentence is the whole prompt — the agent's own transcript, still
 * live in its session, is the context (R9/S11).
 */
const continuationPrompt = 'Continue from where you stopped.';

/**
 * Whether the state this attempt resumes from leaves the vendor session holding the turn.
 *
 * A turn arriving with no message is a resume. It continues the session the
 * agent stopped in when the run's last attempt ended in one of three ways:
 *
 * - The agent stopped and said trying again can work (a usage or rate limit).
 * - The person stopped it after its prompt was issued.
 * - The host is gone (`RUN_ABANDONED`): Tau closed or crashed while the agent
 *   streamed or waited for approval. The adapter is the host's child and died
 *   with it, so the vendor turn has ended, and the agent's own transcript shows
 *   how far it got. Asked to continue, it carries on or asks for the approval
 *   again (resume everywhere, revising L4 D-112).
 *
 * The first and third are `isResumableRunFailure(…, 'external')`, the rule
 * every surface asks before offering Resume, so no card offers a Resume this
 * refuses. When the session cannot be reattached, `promptOf` still refuses
 * `EXTERNAL_AGENT_RECOVERY_UNKNOWN`.
 *
 * Read from the row before this attempt's own opening rows, not from the run's
 * whole history: a resume reuses the run id, so earlier attempts' rows are
 * still there.
 *
 * @param turn - The turn being run.
 * @returns Whether the state this attempt resumes from is one the session can continue.
 */
const stopRecorded = (turn: ExternalAgentTurn): boolean => {
  const rows = turn.history.filter(
    (event): event is RunLifecycleEvent => event.runId === turn.runId && event.type === 'run.lifecycle',
  );
  /* This attempt opened with `running` (a resume) or `admitted` then
   * `running` (a first attempt); whatever precedes those rows is the state it
   * resumes from. */
  const opening = rows.findLastIndex((row) => row.state !== 'running' && row.state !== 'admitted');
  const prior = rows[opening];
  return (
    (prior?.state === 'failed' && isResumableRunFailure(prior.detail, 'external')) ||
    (prior?.state === 'cancelled' &&
      prior.detail?.code === 'USER_STOPPED' &&
      stringField(turn.state, 'acpPromptedRequestId')?.startsWith(`${turn.runId}:`) === true)
  );
};

const usageNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;

const usageField = (state: JsonObject | undefined): AcpUsage | undefined => {
  const value = state?.['acpPriorUsage'];
  if (!isRecord(value)) {
    return undefined;
  }
  const totalTokens = usageNumber(value['totalTokens']);
  const inputTokens = usageNumber(value['inputTokens']);
  const outputTokens = usageNumber(value['outputTokens']);
  const thoughtTokens = usageNumber(value['thoughtTokens']);
  const cachedReadTokens = usageNumber(value['cachedReadTokens']);
  const cachedWriteTokens = usageNumber(value['cachedWriteTokens']);
  if (totalTokens === undefined || inputTokens === undefined || outputTokens === undefined) {
    return undefined;
  }
  return {
    totalTokens,
    inputTokens,
    outputTokens,
    ...(thoughtTokens === undefined ? {} : { thoughtTokens }),
    ...(cachedReadTokens === undefined ? {} : { cachedReadTokens }),
    ...(cachedWriteTokens === undefined ? {} : { cachedWriteTokens }),
  };
};

/** The limit reset the chat's record holds, when it names a usable one. */
const limitField = (state: JsonObject | undefined): AcpLimitReset | undefined => {
  const value = state?.['limit'];
  if (!isRecord(value) || typeof value['resetsAt'] !== 'number') {
    return undefined;
  }
  return {
    resetsAt: value['resetsAt'],
    ...(typeof value['window'] === 'string' ? { window: value['window'] } : {}),
  };
};

/** The replaceable ACP session-state envelope already present in this chat. */
const committedSessionMessageId = (turn: Pick<ExternalAgentTurn, 'history' | 'agentId'>): MessageId | undefined => {
  for (const message of reduceEventLog(turn.history).toReversed()) {
    if (
      message.role === 'assistant' &&
      Array.isArray(message.content) &&
      message.content.some(
        (content) => isRecord(content) && content['type'] === 'acp-session' && content['agentId'] === turn.agentId,
      )
    ) {
      return message.id;
    }
  }
  return undefined;
};

/**
 * The chat's vendor session as its record names it, for a turn or a prewarm that runs in `cwd`: the state this host
 * owns, and the session to restore unless the record names another directory (r1 risk 7).
 */
const recordedSession = (
  turn: Pick<ExternalAgentTurn, 'agent' | 'state'>,
  cwd: string,
): Readonly<{
  hostId: AgentHostId | undefined;
  ownedState: JsonObject | undefined;
  cwdMoved: boolean;
  acpSessionId: AcpSessionId | undefined;
}> => {
  /* A vendor session and its permission selections belong to the admitted host. A host id that is text but does not
   * parse names a host this build cannot read: the record is that host's, so nothing of it is restored here, where
   * reading the host as absent would accept every host's record. */
  const recordedHost = turn.agent['hostId'];
  const hostId = parsedField(recordedHost, agentHostIdSchema, 'host');
  const hostUnreadable = typeof recordedHost === 'string' && hostId === undefined;
  const ownedState =
    !hostUnreadable && (hostId === undefined || turn.state?.['hostId'] === hostId) ? turn.state : undefined;
  const rememberedCwd = stringField(ownedState, 'cwd');
  const cwdMoved = rememberedCwd !== undefined && rememberedCwd !== cwd;
  return {
    hostId,
    ownedState,
    cwdMoved,
    acpSessionId: cwdMoved ? undefined : parsedField(ownedState?.['acpSessionId'], acpSessionIdSchema, 'session'),
  };
};

/* The parent's key for a chat's session with one agent on one host. */
const sessionKeyOf = (hostId: AgentHostId | undefined, agentId: string, chatId: ChatId): string =>
  hostId === undefined ? `${agentId}:${chatId}` : JSON.stringify([hostId, agentId, chatId]);

/**
 * Build the external-agent port over a set of resolved ACP adapters.
 *
 * @param options - Adapters, workspace root, and the optional MCP endpoint.
 * @returns The port `createAgentLauncher` routes external starts to.
 * @public
 *
 * @example <caption>Wire ACP agents into a launcher</caption>
 * ```typescript
 * import { createAcpExternalAgentPort } from '@taucad/host';
 * import type { AcpAdapter } from '@taucad/host';
 *
 * declare const agents: readonly AcpAdapter[];
 * const externalAgents = createAcpExternalAgentPort({ agents, workspaceRoot: process.cwd() });
 * console.log(externalAgents.list?.());
 * ```
 */
// oxlint-disable-next-line eslint/max-lines-per-function -- the facade turns four port calls into parent events and back; its helpers close over one parent.
export const createAcpExternalAgentPort = (options: AcpExternalAgentPortOptions): ExternalAgentPort => {
  const createId = options.createId ?? randomUUID;
  const now = options.now ?? Date.now;
  /* The chat log — and so its attachments — lives at the workspace root in
   * every mode; a candidate checkout never carries `.tau/chats`. */
  const attachments = createNodeAttachmentReader(options.workspaceRoot);
  const warnedAbsent = new Set<string>();
  /* The seams of every lent turn, by request id: the machines hold only the id (MC-R5). */
  const turns = new Map<AcpRequestId, AcpLentSeams & ExternalAgentTurn>();
  const settlements = new Map<AcpRequestId, (outcome: AcpTurnResult) => void>();
  const closes = new Map<AcpRequestId, (refusal: AcpFailure | undefined) => void>();

  /**
   * The turn with its attachment references replaced by bytes (D15, D23).
   *
   * @param turn - The admitted turn; its durable message is never mutated.
   * @returns The same turn, or a copy whose message carries images and resources.
   */
  const materializedTurn = async (turn: ExternalAgentTurn): Promise<ExternalAgentTurn> => {
    if (!turn.message) {
      return turn;
    }
    const outcome = await materializeAttachments(
      [turn.message],
      async (path) => attachments.read(turn.chatId, path),
      acpDocumentBlock(options.workspaceRoot, turn.chatId),
    );
    for (const path of outcome.absent) {
      if (!warnedAbsent.has(`${turn.chatId}/${path}`)) {
        warnedAbsent.add(`${turn.chatId}/${path}`);
        console.warn(
          `Chat ${turn.chatId}: attachment ${path} is not available on this host; the agent will not see it.`,
        );
      }
    }
    if (outcome.malformed > 0) {
      console.warn(
        `Chat ${turn.chatId}: ${String(outcome.malformed)} malformed attachment row(s) omitted; the agent will not see them.`,
      );
    }
    const [message] = outcome.messages;
    return message === turn.message || message?.role !== 'user' ? turn : { ...turn, message };
  };

  /**
   * The one server list a session keeps for its whole life.
   *
   * @param capability - The token minted for this session, if the host serves MCP.
   * @returns Tau's own server under that token, or nothing.
   */
  const tauMcpServers = (capability: { readonly token: string } | undefined): readonly McpServer[] => {
    if (!capability) {
      return [];
    }
    if (!options.mcp?.url) {
      /* A session opened before the listener bound would carry an unusable
       * server, and its resume would carry the real one: a changed `mcpServers`
       * list is exactly the teardown V7 exists to prevent (review 2-review S2). */
      throw Object.assign(new Error('This Tau Host is still starting its tool endpoint; try again in a moment.'), {
        code: 'EXTERNAL_AGENT_UNAVAILABLE',
      });
    }
    return [
      {
        type: 'http',
        name: tauMcpServerName,
        url: options.mcp.url,
        headers: [{ name: 'Authorization', value: `Bearer ${capability.token}` }],
      },
    ];
  };

  const sessionLogic = provideAcpSession({
    createId,
    ...(options.onFrame ? { onFrame: options.onFrame } : {}),
    seams: (requestId) => turns.get(requestId),
    /* The binding lives exactly as long as the lend (EA-R6). */
    bind: (requestId, token) => {
      const turn = turns.get(requestId);
      return options.mcp && token !== undefined && turn
        ? options.mcp.activate({ token, runId: turn.runId, chatId: turn.chatId, signal: turn.signal })
        : undefined;
    },
    publishSkills: async (signal) => {
      const publication = await publishSystemSkills(options.systemSkillBundles, signal);
      return publication === undefined ? [] : [publication.root];
    },
    ...(options.grants === undefined ? {} : { grants: options.grants }),
  });
  const sessionsLogic = acpSessionsMachine.provide({ actors: { acpSession: sessionLogic } });

  /* WP-18: agents (by host and id) whose last session open said they are logged out. Prewarm never opens one: a
   * prewarm is a process the person did not ask for, and only a turn may surface a sign-in. A turn that succeeds
   * clears the mark. */
  const signInNeeded = new Set<string>();
  const warmAgents = new Map<string, string>();
  const agentMark = (hostId: AgentHostId | undefined, agentId: string): string =>
    JSON.stringify([hostId ?? null, agentId]);
  const noteOutcome = (mark: string, failure: AcpFailure | undefined): void => {
    if (failure?.code === 'EXTERNAL_AGENT_AUTH_REQUIRED') {
      signInNeeded.add(mark);
    } else if (failure === undefined) {
      signInNeeded.delete(mark);
    }
  };
  let parent: Actor<typeof acpSessionsMachine> | undefined;
  /* A stopped actor is never restarted (MC-R24): a failed parent is replaced on the next call. */
  const sessions = (): Actor<typeof acpSessionsMachine> => {
    if (parent?.getSnapshot().status === 'active') {
      return parent;
    }
    const created = createActor(sessionsLogic, {
      input: {
        limit: acpLiveSessionLimit,
        idleTimeout: options.idleTimeout ?? acpSessionIdleTimeout,
        renewalMargin: acpCapabilityRenewalMargin,
      },
    });
    created.on('turnSettled', (event) => {
      settlements.get(event.requestId)?.(event.outcome);
    });
    created.on('refused', (event) => {
      settlements.get(event.requestId)?.({ ok: false, failure: event.failure });
      closes.get(event.requestId)?.(event.failure);
    });
    created.on('warmClosed', (event) => {
      const mark = warmAgents.get(event.key);
      warmAgents.delete(event.key);
      if (mark !== undefined && event.failure !== undefined) {
        noteOutcome(mark, event.failure);
      }
    });
    created.on('chatClosed', (event) => {
      closes.get(event.requestId)?.(undefined);
    });
    created.subscribe({ error: () => undefined });
    parent = created;
    created.start();
    return created;
  };

  return {
    list: () => options.agents.map((adapter) => adapter.id),
    closeChat: async (chatId) => {
      const requestId = acpRequestIdSchema.parse(`close:${createId()}`);
      const answered = new Promise<AcpFailure | undefined>((resolve) => {
        closes.set(requestId, resolve);
      });
      try {
        sessions().send({ type: 'closeChat', requestId, chatId });
        const refusal = await answered;
        if (refusal !== undefined) {
          throw failureError(refusal);
        }
      } finally {
        closes.delete(requestId);
      }
    },
    prewarm: async (input: ExternalAgentPrewarm) => {
      const adapter = options.agents.find((candidate) => candidate.id === input.agentId);
      if (!adapter) {
        return;
      }
      /* Where a direct turn runs: a placed or candidate turn runs elsewhere, so it closes this prewarm and opens its
       * own session, as a turn with another tree always has (EA-R5). */
      const cwd = options.workspaceRoot;
      const { hostId, ownedState, cwdMoved, acpSessionId } = recordedSession(input, cwd);
      const mark = agentMark(hostId, input.agentId);
      if (signInNeeded.has(mark)) {
        return;
      }
      /* A capability for the chat, bound to a run only when a turn is lent the session (EA-R6). */
      const capability = options.mcp?.mint({
        runId: storedRunIdSchema.parse(`prewarm:${createId()}`),
        chatId: input.chatId,
      });
      const sessionMessageId = committedSessionMessageId(input);
      const priorUsage = acpSessionId === undefined ? undefined : usageField(ownedState);
      const limit = limitField(ownedState);
      const prewarm: AcpPrewarm = {
        key: sessionKeyOf(hostId, input.agentId, input.chatId),
        chatId: input.chatId,
        cwd,
        at: now(),
        ...(capability === undefined ? {} : { capabilityExpiresAt: Date.parse(capability.expiresAt) }),
        opening: {
          adapter,
          ...(hostId === undefined ? {} : { hostId }),
          cwd,
          mcpServers: tauMcpServers(capability),
          ...(acpSessionId === undefined ? {} : { acpSessionId }),
          ...(priorUsage === undefined ? {} : { priorUsage }),
          ...(limit === undefined ? {} : { limit }),
          sessionMessageId: sessionMessageId ?? messageIdSchema.parse(createId()),
          sessionCommitted: sessionMessageId !== undefined,
          cwdMoved,
          /* The checkout word a direct turn's record carries, where this host has a revision tree. */
          ...(options.checkouts === undefined ? {} : { mode: 'direct' }),
          notices: true,
          ...(capability === undefined ? {} : { capabilityToken: capability.token }),
          /* The chat's record, so the prewarmed session opens in the person's stored mode pick (R6). */
          ...(ownedState === undefined ? {} : { record: ownedState }),
        },
      };
      warmAgents.set(prewarm.key, mark);
      sessions().send({ type: 'prewarm', prewarm });
    },
    run: async (turn: PlacedExternalAgentTurn) => {
      const adapter = options.agents.find((candidate) => candidate.id === turn.agentId);
      if (!adapter) {
        throw Object.assign(new Error(`This Tau Host cannot start the ${turn.agentId} agent.`), {
          code: 'EXTERNAL_AGENT_UNAVAILABLE',
        });
      }
      /* V19: direct mode is the workspace root, candidate mode the checkout the
       * host materialized for *this* run. The mode is read off the host's own
       * record of the prepared turn, never off what the agent claims. */
      const checkout = options.checkouts?.get(turn.runId);
      /* W8 TS-S4: a placed attempt runs where its grant rooted it (`turn.root`); hosts without placement fall back to
       * the run's checkout, then the workspace. */
      const cwd = turn.root ?? checkout?.cwd ?? options.workspaceRoot;
      /* A record naming a directory this turn does not run in — a pre-V2 per-run
       * copy, or the previous turn's candidate checkout — names a vendor session
       * about files this one cannot see; it starts fresh instead (r1 risk 7). */
      const { hostId, ownedState, cwdMoved, acpSessionId } = recordedSession(turn, cwd);
      /* This turn's own selection first, then what the chat's record remembered.
       * Neither: the adapter runs its own current model (V5 deleted the pin's
       * hard-coded default, so Tau never names a model the user did not pick). */
      const model =
        (typeof turn.agent['model'] === 'string' ? turn.agent['model'] : undefined) ?? stringField(ownedState, 'model');
      if (turn.message === undefined && acpSessionId === undefined) {
        throw Object.assign(new Error('The stopped agent session is unavailable. Try the turn again.'), {
          code: 'EXTERNAL_AGENT_RECOVERY_UNKNOWN',
        });
      }
      /* Minted with every acquire and used only when a child is spawned: the
       * server list a session is opened with is the one it keeps for life, and
       * Claude tears a session down when that list changes (V7). */
      const capability = options.mcp?.mint({ runId: turn.runId, chatId: turn.chatId });
      const mcpServers = tauMcpServers(capability);
      const materialized = await materializedTurn(turn);
      const selectedConfig = isRecord(turn.agent['config'])
        ? turn.agent['config']
        : isRecord(ownedState?.['config'])
          ? ownedState['config']
          : undefined;
      const configuration = selectedConfig
        ? Object.fromEntries(
            Object.entries(selectedConfig).filter(
              (entry): entry is [string, string | boolean] =>
                typeof entry[1] === 'string' || typeof entry[1] === 'boolean',
            ),
          )
        : undefined;
      const sessionMessageId = committedSessionMessageId(turn);
      const priorUsage = acpSessionId === undefined ? undefined : usageField(ownedState);
      const limit = limitField(ownedState);
      /* M1 opens attempt n+1 on every reopening, so one live turn per request id (W7 RA-S14). */
      const requestId = acpRequestIdSchema.parse(`${turn.runId}:${String(turn.attempt)}`);
      const acquire: AcpAcquire = {
        requestId,
        key: sessionKeyOf(hostId, turn.agentId, turn.chatId),
        chatId: turn.chatId,
        cwd,
        at: now(),
        ...(capability === undefined ? {} : { capabilityExpiresAt: Date.parse(capability.expiresAt) }),
        opening: {
          adapter,
          ...(hostId === undefined ? {} : { hostId }),
          cwd,
          mcpServers,
          ...(acpSessionId === undefined ? {} : { acpSessionId }),
          ...(priorUsage === undefined ? {} : { priorUsage }),
          ...(limit === undefined ? {} : { limit }),
          sessionMessageId: sessionMessageId ?? messageIdSchema.parse(createId()),
          sessionCommitted: sessionMessageId !== undefined,
          cwdMoved,
          ...(checkout?.mode === undefined ? {} : { mode: checkout.mode }),
          notices: true,
          ...(capability === undefined ? {} : { capabilityToken: capability.token }),
        },
        lend: {
          requestId,
          ...(model === undefined ? {} : { model }),
          ...(configuration === undefined ? {} : { configuration }),
          prompt: {
            /* A vendor session Tau has not prompted before has never seen Tau's CAD
             * context, so its prompt carries it (V12), the reply style included. */
            fresh: promptBlocksOf(materialized, { first: true, styled: false }, handoffBlocks(turn, undefined)),
            /* Reattached to the session the agent stopped in: it still holds the
             * turn, so a resume with no message nudges it on (R9/S11). The machine
             * takes this prompt only for the session the record names, so the
             * record's mark says whether that session has the reply style. */
            reattached:
              promptBlocksOf(
                materialized,
                { first: false, styled: replyStyleSent(ownedState) },
                acpSessionId === undefined ? [] : handoffBlocks(turn, acpSessionId),
              ) ??
              (stopRecorded(turn) ? [{ type: 'text', text: continuationPrompt } satisfies ContentBlock] : undefined),
          },
          ...(ownedState === undefined ? {} : { record: ownedState }),
        },
      };
      const outcome = new Promise<AcpTurnResult>((resolve) => {
        settlements.set(requestId, resolve);
      });
      /* A cancel is settled, not assumed (EA-R8): `run` answers when the parent does. */
      const onAbort = (): void => {
        sessions().send({ type: 'cancel', requestId });
      };
      /* Every durable row of the turn names agent media by attachment rather
       * than carrying it inline (see `createAcpMediaStore`). */
      const moveMedia = createAcpMediaStore(options.workspaceRoot, turn.chatId, options.mediaTranscoder);
      turns.set(requestId, {
        ...turn,
        append: async (events) => turn.append(await moveMedia(events)),
        questions: { chatId: turn.chatId, fileSystem: questionRecordFileSystem(options.workspaceRoot) },
      });
      turn.signal.addEventListener('abort', onAbort, { once: true });
      try {
        sessions().send({ type: 'acquire', acquire });
        if (turn.signal.aborted) {
          onAbort();
        }
        const result = await outcome;
        noteOutcome(agentMark(hostId, turn.agentId), result.ok ? undefined : result.failure);
        if (!result.ok) {
          throw failureError(result.failure);
        }
        return { stopReason: result.stopReason as StopReason };
      } finally {
        turn.signal.removeEventListener('abort', onAbort);
        turns.delete(requestId);
        settlements.delete(requestId);
      }
    },
  };
};
