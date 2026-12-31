/**
 * One ACP session per Tau chat, and each turn projected into the durable log.
 *
 * V2: `session/new` happens once per chat, `session/prompt` once per turn,
 * `session/cancel` stops the prompt and nothing else, and `session/close` ends
 * the session on relinquish, host close or idle eviction. Correctness comes
 * from `session/resume`, never from the process staying alive: a cold start
 * resumes (or, for an adapter that only advertises `loadSession`, loads) and
 * only a session neither can restore starts fresh.
 *
 * OQ-X2 answered thin: `session/update` becomes the *same* provider messages a
 * Tau run records, so one client projection renders both and no second
 * transcript store exists. The mapping is deliberately lossy where ACP carries
 * presentation rather than history:
 *
 * | ACP `session/update` | Durable event |
 * | --- | --- |
 * | `agent_message_chunk` | accumulated, then one `message.appended` assistant message per ACP message id |
 * | `agent_thought_chunk` | accumulated, then one `message.appended` assistant message carrying a `thinking` block — the same shape a Tau turn's reasoning takes |
 * | `tool_call` | `message.appended` `tool-input`, `toolName` = the agent's own programmatic tool name, content = its raw input, `call` = the agent's own id, kind, title, status, native name, locations, rendered content and `_meta`; a call that arrives already terminal also writes its `tool-output` row |
 * | `tool_call_update` (`completed`/`failed`) | `message.appended` `tool-output`, content = raw output, `isError` on `failed`, `call` = the fullest facts seen, at their final status |
 * | `tool_call_update` (`pending`/`in_progress`) | merged into the open call's facts; no row of its own, so a refinement the terminal update omits still reaches the result |
 * | `usage_update`, `PromptResponse.usage` | **durable**: the turn's last assistant message carries `metadata.usage`, `metadata.responseModel` and the vendor's own cost report under `tauInternal` |
 * | `config_option_update` | **durable**: the session record's model, so the selector cannot drift from what the agent is actually running (VSC3) |
 * | `session_info_update.title` | **durable**: reported as this chat's title candidate; `updatedAt` is dropped (the log's own `recordedAt` is the honest clock) |
 * | `current_mode_update`, plans, commands | **durable latest value**: one `acp-session` assistant envelope is replaced in-place during the turn and replayed through the shared data-part path |
 * | `compaction_*` | never sent: an agent may only send these to a client that advertised the capability, and `initialize` does not |
 *
 * Every ruling above is explicit on purpose (V13): a variant that is dropped is
 * dropped for a stated reason, so the next reader can tell "decided against"
 * from "never looked at".
 *
 * The `call` field is the *shared* tool vocabulary, not an external one (N11):
 * a Tau-dispatched call records the same shape, so one client projection
 * renders both and no `tau_external_tool` namespace exists.
 *
 * Every message carries `tauInternal.origin = 'external'` so a reader can tell
 * an agent-executed tool call from one Tau dispatched itself — an additive
 * marker on existing metadata, never a new event type.
 *
 * `session/request_permission` becomes the host's durable approval inbox
 * (OQ-X4), and the client filesystem methods are confined to the session `cwd`
 * and read-only over Tau's own control metadata inside it (I-MASK): SP-4
 * observed a real adapter writing outside its directory, so both boundaries are
 * enforced here rather than trusted.
 *
 * **A notification only reaches the log while a turn is in flight.** That is
 * the replay guard the `session/load` fallback needs: an adapter streams the
 * whole conversation back inside the load request, and re-appending it would
 * duplicate the chat on every cold start. There is no turn open then, so there
 * is nowhere for a replayed update to go.
 */

import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { lstat, realpath } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { permissionObservationOf, redactPermissionMetadata } from '#acp/provider-permission.js';

import { CreateElicitationRequest as CreateElicitationRequestGuards } from '@agentclientprotocol/sdk';
import type {
  AgentCapabilities,
  AuthMethod,
  ClientCapabilities,
  ContentBlock,
  CreateElicitationRequest,
  Implementation,
  McpServer,
  PermissionOption,
  PromptResponse,
  SessionConfigOption,
  SessionUpdate,
  StopReason,
  Usage as AcpUsage,
} from '@agentclientprotocol/sdk';

import type { ExternalAgentTurn } from '@taucad/agent-host/launcher';
import { messageIdSchema, providerPermissionSchema, toolCallIdSchema } from '@taucad/agent-host/wire';
import type {
  AcpSessionId,
  AgentHostId,
  ExternalAgentLogin,
  ExternalAgentStop,
  InterruptId,
  MessageId,
  ProviderPermissionObservation,
  ProviderPermissionResolution,
  ToolCallId,
} from '@taucad/agent-host/wire';
import type {
  ExternalAgentLogEvent,
  JsonObject,
  JsonValue,
  ProviderMessage,
  ProviderMessageMetadata,
  ToolInputProviderMessage,
} from '@taucad/agent-host';

import type { GrokNotification } from '#acp/grok-notifications.js';
import { grokPromptUsageOf, grokVendorCostOf } from '#acp/grok-usage.js';
import type { GrokPromptUsage } from '#acp/grok-usage.js';
import { initialGrokNotificationState, grokNotificationAfter, finishGrokPresentation } from '#acp/grok-presentation.js';
import type { GrokPresentation } from '#acp/grok-presentation.js';
import { acpAdapterEnvironment } from '#acp/spawn.js';
import type { AcpWireFrame } from '#acp/spawn.js';
import { resolveAcpAdapterExecutable } from '#acp/locate.js';
import type { AcpExecutableFileSystem } from '#acp/locate.js';
import type { AcpAdapter } from '#acp/registry.js';
import { maskedPathCode } from '@taucad/agent-tools/registry';
import { seemsBinary } from '@taucad/filesystem/content-metadata';
import { NodeFsProvider } from '@taucad/filesystem/backend/node';
import { classify } from '@taucad/filesystem/path-registry';
import {
  getParametersInputSchema,
  getParametersOutputSchema,
  applyParameterOperationInputSchema,
  applyParameterOperationOutputSchema,
} from '@taucad/chat/schemas/tools/parameter';
import {
  machineActionInputSchema,
  machineActionOutputSchema,
  stopMachineInputSchema,
  stopMachineOutputSchema,
  getPrintProfilesInputSchema,
  getPrintProfilesOutputSchema,
  requestJobInputSchema,
  requestJobOutputSchema,
  checkJobInputSchema,
  checkJobOutputSchema,
  listMachinesInputSchema,
  listMachinesOutputSchema,
  getMachineInputSchema,
  getMachineOutputSchema,
} from '@taucad/chat/schemas/tools/machine';
import { exportModelInputSchema, exportModelOutputSchema } from '@taucad/chat/schemas/tools/export-model';
import { sendFilesInputSchema, sendFilesOutputSchema } from '@taucad/chat/schemas/tools/send-files';
import { evaluateModelInputSchema, evaluateModelOutputSchema } from '@taucad/chat/schemas/tools/evaluate-model';
import { screenshotInputSchema, screenshotMcpOutputSchema } from '@taucad/chat/schemas/tools/screenshot';
import { testModelInputSchema, testModelOutputSchema } from '@taucad/chat/schemas/tools/test-model';
import {
  arrangeWorkbenchInputSchema,
  arrangeWorkbenchOutputSchema,
} from '@taucad/chat/schemas/tools/arrange-workbench';
import { askQuestionsInputSchema, askQuestionsOutputSchema } from '@taucad/chat/schemas/tools/ask-questions';
import { toolName } from '@taucad/chat/constants';
import { rpcClientErrorCodeSchema } from '@taucad/chat/schemas/rpc';
import { checkProjectManifestReplacement } from '@taucad/types';
import type { AcpRequestId } from '#host-ids.js';

const maskedPath = (message: string): Error => Object.assign(new Error(message), { code: maskedPathCode });

/** ACP protocol version this client speaks. @internal */
export const protocolVersion = 1;

/**
 * The `.agents` directory under a session or skill root, in this platform's separators.
 *
 * @param directory - The root.
 * @returns `<directory>/.agents`.
 * @internal
 */
export const agentsDirectoryOf = (directory: string): string => join(directory, '.agents');

/**
 * The `.agents/skills` directory under a session or skill root, in this platform's separators.
 *
 * @param directory - The root.
 * @returns `<directory>/.agents/skills`.
 * @internal
 */
export const agentsSkillsDirectoryOf = (directory: string): string => join(directory, '.agents', 'skills');

/** JSON-RPC code both pinned adapters answer with when the user is logged out. @internal */
export const authRequiredCode = -32_000;

/**
 * What Tau tells the agent it can do, which is what the agent offers back.
 *
 * `elicitation.form` lets Codex's `request_user_input` and Claude's
 * `AskUserQuestion` reach the person on Tau's question card instead of being
 * answered empty (agent questions blueprint D6).
 *
 * Two of these are the whole of V11's login story. `elicitation.url` is what
 * makes Codex offer its device-code flow — a verification URL and a code Tau
 * can render *wherever the human is*, including a browser paired to a remote
 * daemon. `_meta['terminal-auth']` is what makes Claude list its methods at
 * all, and it is the `_meta` form deliberately: plain `auth.terminal` promises
 * the agent that Tau will reproduce its invocation in a real interactive
 * terminal, which no Tau surface can honour. The `_meta` form asks instead for
 * a command line Tau can *show* the user (r4 §2).
 *
 * `terminal` stays `false`: neither pin ever calls a `terminal/*` method, and
 * advertising a capability Tau does not implement is a lie the protocol has no
 * way to catch (r4 §3).
 *
 * `_meta.jetbrains.air` opts into exactly one vendor extension both pins
 * implement, `sessionFailure`. Asking for that alone keeps the standard tool
 * call reports: unpatched, the pins take any `air` for the JetBrains client and
 * drop `_meta.claudeCode.toolName` and Codex's MCP metadata (Tau's patches of
 * `isAirClient`). Without it a usage limit arrives twice — as
 * assistant prose, then as a bare `-32603 Internal error` with a stack trace on
 * stderr. With it the turn ends `end_turn` and names the failure once, typed,
 * in the response's `_meta` (see {@link airSessionFailureOf}).
 *
 * @internal
 */
export const clientCapabilities: ClientCapabilities = {
  fs: { readTextFile: true, writeTextFile: true },
  terminal: false,
  elicitation: { url: {}, form: {} },
  _meta: {
    'terminal-auth': true,
    jetbrains: { air: { version: 1, capabilities: ['sessionFailure'] } },
  },
};

/**
 * Milliseconds of quiet before a streamed assistant block is committed.
 *
 * Text arrives as chunks and the durable log stores whole messages, so *some*
 * boundary has to exist. Idle is the honest one: a tool call, a permission
 * request or the end of the turn also flush, but an agent that narrates and
 * then works for two minutes must not leave the transcript empty until it is
 * done.
 */
const textIdleFlushDelay = 250;

/** What one ACP turn reported beyond the durable log. @public */
export type AcpTurnOutcome = {
  readonly stopReason: StopReason;
  /** ACP session id, so a later turn can prompt the same conversation. */
  readonly acpSessionId: AcpSessionId;
  /**
   * The model the session was actually on when the turn ended.
   *
   * Read back from `configOptions` rather than echoed from the request: an
   * agent may move its own session with `config_option_update` mid-turn, and a
   * selector that keeps showing what Tau *asked for* would be lying about which
   * model the user's account is being billed for (V6).
   */
  readonly model?: string | undefined;
  /** Title the agent proposed for this conversation, when it sent one. */
  readonly title?: string | undefined;
  /** Session-cumulative vendor usage retained only to derive the next turn's delta. */
  readonly usage?: AcpUsage | undefined;
  /** Non-model configuration values the session actually confirmed. */
  readonly configuration: Readonly<Record<string, string | boolean>>;
};

/** The durable seams one turn needs; the session itself owns no chat state. @public */
export type AcpPromptTurn = Pick<ExternalAgentTurn, 'append' | 'appendSession' | 'approve' | 'publishLive' | 'signal'>;

/**
 * Whether the agent advertised one capability.
 *
 * ACP spells "supported" as an empty object and "not supported" as `null` or an
 * omitted field, so presence — not truthiness — is the test.
 *
 * @param capability - The capability field as `initialize` reported it.
 * @returns `true` when the agent advertised it.
 * @internal
 */
export const advertised = (capability: unknown): boolean => capability !== null && capability !== undefined;

/** @internal */
export const isPresent = <Value>(value: Value): value is NonNullable<Value> => value !== null && value !== undefined;

/* A vendor string a durable row requires to be non-empty: an empty one is absent (launch audit E-3). */
const named = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);

/** The `call.toolCallId` recorded for a vendor call that names none, or one no tool-call id parses. */
export const unnamedVendorCallId = toolCallIdSchema.parse('unnamed');

/* The vendor's call id, parsed where its update becomes a durable row: one it names that no tool-call id parses (one
 * over 8192 characters, since a tool-call id admits any characters) is recorded as unnamed rather than refusing the
 * row (E-3). */
const vendorCallId = (value: unknown): ToolCallId => {
  const parsed = toolCallIdSchema.safeParse(value);
  return parsed.success ? parsed.data : unnamedVendorCallId;
};

/**
 * A path is inside the session's own directory, and reachable there at the
 * intended access, or it is refused.
 *
 * The path registry answers both intents: the revision control plane is
 * `hidden`, so a read of it is refused exactly as a write is, and the host's
 * records are `read-only`, so the agent may read back the account of its own
 * turn and never author it.
 *
 * @param cwd - Absolute session working directory.
 * @param path - Path the agent asked for.
 * @param intent - Whether the agent is reading or writing.
 * @returns The resolved absolute path.
 * @throws When the path escapes the working directory, or the registry refuses that access.
 */
const confine = async (cwd: string, path: string, intent: 'read' | 'write'): Promise<string> => {
  const resolved = resolve(cwd, path);
  const backingRoot = await realpath(cwd);
  // Agents may canonicalize the session root (macOS /var is /private/var).
  if (![resolve(cwd), backingRoot].some((root) => resolved === root || resolved.startsWith(root + sep))) {
    throw maskedPath(`This agent may only read and write inside ${cwd}.`);
  }

  let existing = resolved;
  for (;;) {
    try {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each failed probe identifies the only parent that can be probed next.
      await lstat(existing);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
      const parent = resolve(existing, '..');
      if (parent === existing) {
        throw error;
      }
      existing = parent;
    }
  }
  const backingExisting = await realpath(existing);
  const backing = resolve(backingExisting, relative(existing, resolved));
  const backingRelative = relative(backingRoot, backing);
  if (isAbsolute(backingRelative) || backingRelative === '..' || backingRelative.startsWith(`..${sep}`)) {
    throw maskedPath(`This agent may only read and write inside ${cwd}.`);
  }
  const rootedPath = backingRelative.split(sep).join('/');
  const { agentAccess } = classify(rootedPath);
  if (agentAccess === 'hidden') {
    throw maskedPath(`No path under ${rootedPath} exists for this agent.`);
  }
  if (intent === 'write' && agentAccess !== 'read-write') {
    throw maskedPath(`This agent may read but not write ${rootedPath}; Tau records that itself.`);
  }
  return rootedPath;
};

/**
 * Serve one `fs/read_text_file`, honouring the window ACP allows (r4 §1.6).
 *
 * `line` is 1-based and `limit` counts lines, both optional and both `null` on
 * the wire when an agent sends the field without a value.
 *
 * @param cwd - Absolute session working directory.
 * @param params - The path, and the optional line window.
 * @param skillDirectories - Published skill roots available for reading only.
 * @returns The file's text, or the requested slice of its lines.
 */
export const readSessionTextFile = async (
  cwd: string,
  params: { readonly path: string; readonly line?: unknown; readonly limit?: unknown },
  skillDirectories: readonly string[] = [],
): Promise<string> => {
  let path: string;
  try {
    path = await confine(cwd, params.path, 'read');
  } catch (error) {
    const [skillRoot, ...remaining] = skillDirectories;
    if (skillRoot === undefined || !(error instanceof Error) || !('code' in error) || error.code !== maskedPathCode) {
      throw error;
    }
    try {
      return await readSessionTextFile(skillRoot, { ...params, path: resolve(cwd, params.path) }, remaining);
    } catch (skillError) {
      if (skillError instanceof Error && 'code' in skillError && skillError.code === maskedPathCode) {
        throw error;
      }
      throw skillError;
    }
  }
  const provider = new NodeFsProvider(cwd);
  const bytes = await provider.readFile(path);
  let content: string;
  try {
    if (seemsBinary(bytes)) {
      throw new TypeError('Binary file');
    }
    content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new TypeError(
      'ACP fs/read_text_file supports UTF-8 text only. Images must be delivered as image content blocks.',
    );
  }
  /* `unknown`, because ACP spells "no window" as an omitted field *and* as an
   * explicit JSON `null`, and a reader that trusted the declared type would
   * turn the second one into line zero and drop the file's first line. */
  const line = typeof params.line === 'number' ? params.line : undefined;
  const limit = typeof params.limit === 'number' ? params.limit : undefined;
  if (line === undefined && limit === undefined) {
    return content;
  }
  const from = Math.max((line ?? 1) - 1, 0);
  const lines = content.split('\n');
  return lines.slice(from, limit === undefined ? undefined : from + limit).join('\n');
};

/**
 * Serve one `fs/write_text_file`, creating the parent the agent implied.
 *
 * An agent that writes `src/new/thing.ts` has decided the directory exists;
 * refusing with `ENOENT` makes it retry with a shell it may not have (r4 §1.6).
 *
 * @param cwd - Absolute session working directory.
 * @param params - The path and the content to write.
 */
export const writeSessionTextFile = async (
  cwd: string,
  params: { readonly path: string; readonly content: string },
): Promise<void> => {
  const provider = new NodeFsProvider(cwd);
  const target = await confine(cwd, params.path, 'write');
  /* The one content rule on this path, shared with Tau's own file tools: the
   * manifest stays a valid authored declaration (manifest recovery blueprint R8). */
  if (target === 'tau.json') {
    const refusal = checkProjectManifestReplacement(new TextEncoder().encode(params.content));
    if (refusal !== undefined) {
      throw Object.assign(new Error(refusal), { code: 'VALIDATION_ERROR' });
    }
  }
  await provider.writeFile(target, params.content);
};

// oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- an ACP payload is JSON by construction of its transport.
/** @internal */
export const asJson = (value: unknown): JsonValue => (value === undefined ? null : (value as JsonValue));

/** @internal */
export const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- a JSON object is a string-keyed record.
      (value as Record<string, unknown>)
    : undefined;

/** One AIR `sessionFailure`, reduced to what a surface renders. @internal */
export type AcpSessionFailure = ExternalAgentStop['failure'] & { readonly severity: string };

/**
 * The AIR `sessionFailure` an agent attached to a prompt response or a
 * `session_info_update`, if it attached one.
 *
 * Only `severity: 'error'` is returned: a `warning` is an agent retrying on its
 * own, which this turn has not failed from.
 *
 * @param meta - The `_meta` the agent sent.
 * @returns The failure, or `undefined` when there is none or it is a warning.
 * @internal
 */
export const airSessionFailureOf = (meta: unknown): AcpSessionFailure | undefined => {
  const failure = asRecord(asRecord(asRecord(asRecord(meta)?.['jetbrains'])?.['air'])?.['sessionFailure']);
  const { category, severity, title, actions } = failure ?? {};
  if (typeof category !== 'string' || severity !== 'error' || typeof title !== 'string') {
    return undefined;
  }
  return {
    category,
    severity,
    title,
    actions: Array.isArray(actions) ? actions.filter((action): action is string => typeof action === 'string') : [],
  };
};

/**
 * When an exhausted limit refreshes, and the agent's own name for its window.
 *
 * Epoch seconds, as both vendors report it. It rides the chat's session record
 * (W10 EA-R9), so a stop after an eviction or a restart can still name it.
 *
 * @public
 */
export type AcpLimitReset = { readonly resetsAt: number; readonly window?: string };

/**
 * One reported reset, kept only when it is a usable epoch second.
 *
 * @param resetsAt - The reset as the agent reported it, unvalidated.
 * @param window - The window name, when the agent named one Tau understands.
 * @returns The reset, or `undefined` when there is no usable one.
 */
const limitResetOf = (resetsAt: unknown, window: string | undefined): AcpLimitReset | undefined =>
  typeof resetsAt === 'number' && Number.isInteger(resetsAt) && resetsAt > 0
    ? { resetsAt, ...(window === undefined ? {} : { window }) }
    : undefined;

/**
 * The reset Claude Code reported on a `usage_update`, folded into the held one.
 *
 * The pinned adapter forwards the CLI's `rate_limit_event` verbatim as
 * `_meta['_claude/rateLimit']`, one update per status change. Only a `rejected`
 * status is a limit the person is sitting behind; any other status the CLI
 * reports means it has lifted, so the held reset goes. An update carrying no
 * report Tau can read changes nothing: unreadable is not "allowed again".
 *
 * @param prior - The reset held from an earlier update of this session.
 * @param meta - The `_meta` of the update that just arrived.
 * @returns The reset to hold now.
 * @internal
 */
export const claudeLimitReset = (prior: AcpLimitReset | undefined, meta: unknown): AcpLimitReset | undefined => {
  const report = asRecord(asRecord(meta)?.['_claude/rateLimit']);
  const status = report?.['status'];
  if (typeof status !== 'string') {
    return prior;
  }
  if (status !== 'rejected') {
    return undefined;
  }
  const window = report?.['rateLimitType'];
  return limitResetOf(report?.['resetsAt'], typeof window === 'string' ? window : undefined) ?? prior;
};

/**
 * Whether a stop is the kind of limit a reset time actually clears.
 *
 * Both adapters file a context-window or budget exhaustion as `limit` too, with
 * `new_session` as the only action: nothing refreshes those, and stamping the
 * account's reset on one would have the card announce a time in place of the
 * agent's true sentence.
 *
 * @param stop - The AIR failure the agent sent.
 * @returns Whether waiting for a reset can make this stop go away.
 * @internal
 */
export const limitWithReset = (stop: AcpSessionFailure): boolean =>
  stop.category === 'limit' && !stop.actions.includes('new_session');

/** Claude's window vocabulary for the window lengths `codex-acp` measures in minutes. */
const codexWindowNames: Record<number, string> = { 300: 'five_hour', 10_080: 'seven_day' };

/**
 * The reset the patched `codex-acp` attached beside its AIR failure.
 *
 * Codex sends no reset on `usage_update` at all: its snapshot reaches the
 * adapter on `account/rateLimits/updated`, and the patch forwards the earliest
 * exhausted window of it as `_meta['_codex/rateLimit']` on the same response
 * that carries the failure. Its window is a length in minutes, translated here
 * into the one vocabulary a surface reads (Claude's).
 *
 * @param meta - The `_meta` of the prompt response.
 * @returns The reset, or `undefined` when the adapter attached none.
 * @internal
 */
export const codexLimitReset = (meta: unknown): AcpLimitReset | undefined => {
  const report = asRecord(asRecord(meta)?.['_codex/rateLimit']);
  const minutes = report?.['windowMinutes'];
  return limitResetOf(report?.['resetsAt'], typeof minutes === 'number' ? codexWindowNames[minutes] : undefined);
};

/**
 * The sentence inside a provider error body an agent passed through as a title.
 *
 * Codex forwards some vendor refusals verbatim, so a title can be the raw
 * `{"type":"error","error":{"message":…}}` JSON rather than prose (seen live
 * for a model a ChatGPT account may not use).
 *
 * @param title - The failure title as the agent sent it.
 * @returns The body's `error.message`, or the title unchanged.
 * @internal
 */
export const providerSentence = (title: string): string => {
  if (!title.startsWith('{')) {
    return title;
  }
  try {
    const message = asRecord(asRecord(JSON.parse(title))?.['error'])?.['message'];
    return typeof message === 'string' && message !== '' ? message : title;
  } catch {
    return title;
  }
};

/**
 * Whether an ACP restore failure proves that only the old session is unavailable.
 *
 * @param error - Failure returned by `session/load` or `session/resume`: its code and message.
 * @returns Whether opening a fresh session is safe.
 * @internal
 */
export const recoverableSessionLoss = (error: unknown): boolean => {
  const code = asRecord(error)?.['code'];
  const message = asRecord(error)?.['message'];
  return (
    code === -32_002 ||
    code === -32_601 ||
    (code === -32_602 && typeof message === 'string' && /unknown session/iu.test(message))
  );
};

/**
 * Where a sign-in command will be shown: the host's platform and its own runtime.
 *
 * @internal
 */
export type AcpLoginHost = {
  /** Selects the quoting: POSIX shells, or PowerShell on `win32`. */
  readonly platform: NodeJS.Platform;
  /** The executable that runs module adapters on this host, which is never a user's sign-in command. */
  readonly execPath: string;
};

/** Characters a POSIX shell never splits or expands, so an argument of only these needs no quotes. */
const posixPlainArgument = /^[\w@%+=:,./-]+$/u;

/** Characters that make PowerShell split or expand an unquoted argument. */
const powerShellSpecial = /[\s"'`$]/u;

/**
 * One argument, quoted for the shell of `platform`.
 *
 * @param argument - The argument as the program receives it.
 * @param platform - Host platform; `win32` quotes for PowerShell.
 * @returns The argument as the user types it.
 */
const shellArgument = (argument: string, platform: NodeJS.Platform): string => {
  if (platform === 'win32') {
    /* Inside double quotes PowerShell's escape character is the backtick. */
    const escaped = argument.replaceAll(/[`"$]/gu, '`$&');
    return argument !== '' && !powerShellSpecial.test(argument) ? argument : `"${escaped}"`;
  }
  return posixPlainArgument.test(argument) ? argument : `'${argument.replaceAll("'", String.raw`'\''`)}'`;
};

/**
 * A whole invocation, as a line the user can paste into the host's shell.
 *
 * PowerShell treats a quoted first word as a string, not a command, so a
 * quoted program is written with the call operator `&`.
 *
 * @param command - Program to run, as an absolute path or a bare name.
 * @param args - Arguments exactly as the program receives them, before quoting.
 * @param platform - Host platform, which picks POSIX or PowerShell quoting.
 * @returns Every word quoted where needed, joined by spaces, ready to paste.
 * @internal
 */
export const shellCommandLine = (command: string, args: readonly string[], platform: NodeJS.Platform): string => {
  const program = shellArgument(command, platform);
  const quoted = [program, ...args.map((argument) => shellArgument(argument, platform))].join(' ');
  return platform === 'win32' && program.startsWith('"') ? `& ${quoted}` : quoted;
};

/**
 * The invocation a `terminal-auth` method wants the *user* to run.
 *
 * Claude hands back `_meta['terminal-auth'] = {command, args, label}` when the
 * client advertised the `_meta` capability, which is a whole invocation Tau can
 * present as copyable text. X6 stands: Tau never runs it, and the credential it
 * produces stays in the vendor's own store on the user's machine.
 *
 * @param method - One method from `InitializeResponse.authMethods`.
 * @returns The program and its arguments, or `undefined` when the method has none.
 */
const terminalInvocationOf = (
  method: AuthMethod,
): { readonly command: string; readonly args: readonly string[] } | undefined => {
  const terminal = asRecord(asRecord(method._meta)?.['terminal-auth']);
  const command = terminal?.['command'];
  if (!terminal || typeof command !== 'string' || command === '') {
    return undefined;
  }
  const { args } = terminal;
  return {
    command,
    args: Array.isArray(args) ? args.filter((entry): entry is string => typeof entry === 'string') : [],
  };
};

/**
 * The sign-in command line an advertised method surfaces, if it is one a user can run.
 *
 * An adapter describes sign-in as its *own* process invocation (F1): Claude's
 * adapter names `process.execPath` and its module path, which on a Tau host is
 * Tau's runtime (the desktop's Electron helper) running a file inside the app.
 * That command never works in the user's terminal, so it is dropped here and
 * the method keeps only its name and description.
 *
 * @param method - One advertised method.
 * @param adapter - Adapter that advertised it.
 * @param host - Where the command will be shown.
 * @returns The quoted command line, or `undefined`.
 */
const terminalCommandOf = (method: AuthMethod, adapter: AcpAdapter, host: AcpLoginHost): string | undefined => {
  const invocation = terminalInvocationOf(method);
  if (
    invocation === undefined ||
    invocation.command === host.execPath ||
    (adapter.modulePath !== undefined && invocation.args.includes(adapter.modulePath))
  ) {
    return undefined;
  }
  return shellCommandLine(invocation.command, invocation.args, host.platform);
};

/**
 * Tau's own sign-in command for an agent, from its profile.
 *
 * A CLI found on PATH (or with no recorded source) keeps the profile's bare
 * command. A CLI found only at a declared fallback is not on the user's PATH
 * either, so its leading word becomes the quoted absolute path Tau found
 * (Finding 8).
 *
 * @param adapter - The resolved adapter.
 * @param host - Where the command will be shown.
 * @returns The command line, or `undefined` when the profile has none.
 */
const cliLoginCommandOf = (adapter: AcpAdapter, host: AcpLoginHost): string | undefined => {
  const { loginCommand, cli, executablePath } = adapter;
  if (
    loginCommand === undefined ||
    adapter.executableSource !== 'fallback' ||
    executablePath === undefined ||
    cli === undefined ||
    (loginCommand !== cli && !loginCommand.startsWith(`${cli} `))
  ) {
    return loginCommand;
  }
  return `${shellCommandLine(executablePath, [], host.platform)}${loginCommand.slice(cli.length)}`;
};

/** This process, which is the host every surface of a running daemon shows commands for. */
const thisHost: AcpLoginHost = { platform: process.platform, execPath: process.execPath };

/**
 * The login facts a surface renders, from what the agent advertised (VSC4).
 *
 * Tau's own `cli-login` method comes first, because it is the one command known
 * to work in the user's terminal. An advertised method whose command is that
 * same line serves as it and takes its place, so the command is never listed
 * twice. Every other method follows in the agent's order, with any host-runtime
 * command dropped and every surfaced command quoted for the host's shell.
 *
 * @param adapter - Agent the user has to log in to, including its CLI login fallback.
 * @param authMethods - Methods `initialize` listed.
 * @param host - Where the commands will be shown; this process by default.
 * @returns The payload of both the refusal and the durable login interrupt.
 * @internal
 */
export const loginOf = (
  adapter: AcpAdapter,
  authMethods: readonly AuthMethod[],
  host: AcpLoginHost = thisHost,
): ExternalAgentLogin => {
  const cliLogin = cliLoginCommandOf(adapter, host);
  const advertised = authMethods.map((method) => {
    const terminalCommand = terminalCommandOf(method, adapter, host);
    return {
      id: method.id,
      name: method.name,
      ...(method.description ? { description: method.description } : {}),
      ...(terminalCommand ? { terminalCommand } : {}),
    };
  });
  const serving = advertised.find((method) => cliLogin !== undefined && method.terminalCommand === cliLogin);
  const first =
    serving ??
    (cliLogin === undefined
      ? undefined
      : { id: 'cli-login', name: `Sign in to ${adapter.displayName}`, terminalCommand: cliLogin });
  return {
    kind: 'external-agent-login',
    agentId: adapter.id,
    authMethods: [...(first ? [first] : []), ...advertised.filter((method) => method !== serving)],
  };
};

/**
 * Session variables a sign-in CLI needs to hand its page to the default browser.
 *
 * Linux's `xdg-open` finds the desktop session through these; the adapter
 * itself never opens a browser, so its allowlist does not carry them. None
 * names a credential.
 */
const acpLoginBrowserEnvironment: readonly string[] = ['DISPLAY', 'WAYLAND_DISPLAY', 'DBUS_SESSION_BUS_ADDRESS'];

/**
 * What Tau's sign-in tab starts for one agent: its own CLI, never a shell (ACP agent policy rule 10).
 *
 * @public
 */
export type AcpLoginLaunch = {
  /** Absolute path of the agent's CLI, the same file its adapter runs. */
  readonly file: string;
  /** The profile's `loginArgs`, exactly as the CLI receives them. */
  readonly args: readonly string[];
  /** The adapter's own environment, plus the browser-session variables. */
  readonly env: NodeJS.ProcessEnv;
  /**
   * The command the login card shows, shown before the user presses Enter: the bare login command for a CLI on
   * `PATH`, the quoted absolute path for one found outside it (D10). `file` is what runs either way.
   */
  readonly commandLine: string;
};

/**
 * The agent's own sign-in, as a structured launch rather than a shell line.
 *
 * The CLI is located again first, so a file that moved or vanished since
 * discovery is found anew or refused (ACP agent policy rule 4), and the
 * environment is the one {@link acpAdapterEnvironment} gives the adapter, so the
 * login lands in the configuration directory the agent reads. Tau reads no
 * variable value here; it forwards names.
 *
 * @param adapter - A discovered adapter.
 * @param options - Environment, platform and file system; this process's by default.
 * @returns The launch, or `undefined` when the profile declares no `loginArgs`.
 * @throws An error with `code: 'CLI_NOT_FOUND'` when the CLI is no longer anywhere it is searched for.
 * @public
 */
export const acpLoginLaunch = (
  adapter: AcpAdapter,
  options: {
    readonly environment?: NodeJS.ProcessEnv | undefined;
    readonly platform?: NodeJS.Platform | undefined;
    readonly fileSystem?: AcpExecutableFileSystem | undefined;
  } = {},
): AcpLoginLaunch | undefined => {
  if (adapter.loginArgs === undefined || adapter.cli === undefined) {
    return undefined;
  }
  /* Treated as a fallback so a PATH file that vanished is searched for again too. */
  const resolved = resolveAcpAdapterExecutable(
    adapter.executablePath === undefined ? adapter : { ...adapter, executableSource: 'fallback' },
    options,
  );
  const file = resolved.executablePath;
  if (file === undefined) {
    return undefined;
  }
  const base = options.environment ?? process.env;
  const env = acpAdapterEnvironment(base, resolved);
  /* The CLI is its own program, never this process's runtime. */
  delete env['ELECTRON_RUN_AS_NODE'];
  for (const name of acpLoginBrowserEnvironment) {
    if (base[name] !== undefined) {
      env[name] = base[name];
    }
  }
  const platform = options.platform ?? process.platform;
  /* The card names the CLI by where discovery found it; a file found anew names where it was found. */
  const executableSource = file === adapter.executablePath ? adapter.executableSource : resolved.executableSource;
  const shown = cliLoginCommandOf({ ...resolved, executableSource }, { platform, execPath: process.execPath });
  return {
    file,
    args: adapter.loginArgs,
    env,
    commandLine: shown ?? shellCommandLine(file, adapter.loginArgs, platform),
  };
};

/**
 * The login a URL elicitation is asking the user to complete.
 *
 * Codex offers its device-code flow *only* to a client that advertised
 * `elicitation.url`, and drives it entirely through this request: the URL is
 * where the user signs in, and the code — which the agent puts in `_meta`, and
 * repeats in its own message — is what that page asks for.
 *
 * @param agentId - Agent waiting on the login.
 * @param request - The `elicitation/create` parameters as received.
 * @returns The login facts, or `undefined` for a mode Tau cannot present; the
 * `url` is dropped unless it is one a browser will actually open.
 * @internal
 */
export const urlLoginOf = (agentId: string, request: CreateElicitationRequest): ExternalAgentLogin | undefined => {
  if (!CreateElicitationRequestGuards.isUrl(request)) {
    return undefined;
  }
  const code = asRecord(request._meta)?.['code'];
  /* One guard at the writer beats one per surface: the banner, the CLI and the
   * TUI all render this record as a link, and only a page the user can open is
   * a login. A `javascript:` or `data:` url is dropped rather than refused —
   * the code and the agent's own message are still the affordance (4-review S7). */
  const protocol = URL.parse(request.url)?.protocol;
  const url = protocol === 'http:' || protocol === 'https:' ? request.url : undefined;
  return {
    kind: 'external-agent-login',
    agentId,
    authMethods: [],
    elicitationId: request.elicitationId,
    ...(url === undefined ? {} : { url }),
    ...(typeof code === 'string' ? { code } : {}),
  };
};

/** One `tool_call` or `tool_call_update`, whichever carried the facts. */
type AcpToolUpdate = Extract<SessionUpdate, { sessionUpdate: 'tool_call' | 'tool_call_update' }>;

type JsonSchema = {
  safeParse(value: unknown): { readonly success: true; readonly data: unknown } | { readonly success: false };
};

const tauMcpSchemas = {
  [toolName.getParameters]: {
    input: getParametersInputSchema,
    output: getParametersOutputSchema,
  },
  [toolName.applyParameterOperation]: {
    input: applyParameterOperationInputSchema,
    output: applyParameterOperationOutputSchema,
  },
  [toolName.machineAction]: {
    input: machineActionInputSchema,
    output: machineActionOutputSchema,
  },
  [toolName.stopMachine]: {
    input: stopMachineInputSchema,
    output: stopMachineOutputSchema,
  },
  [toolName.getPrintProfiles]: {
    input: getPrintProfilesInputSchema,
    output: getPrintProfilesOutputSchema,
  },
  [toolName.requestJob]: {
    input: requestJobInputSchema,
    output: requestJobOutputSchema,
  },
  [toolName.checkJob]: {
    input: checkJobInputSchema,
    output: checkJobOutputSchema,
  },
  [toolName.listMachines]: {
    input: listMachinesInputSchema,
    output: z.object({ value: listMachinesOutputSchema }).transform(({ value }) => value),
  },
  [toolName.getMachine]: {
    input: getMachineInputSchema,
    output: z.object({ value: getMachineOutputSchema }).transform(({ value }) => value),
  },

  [toolName.arrangeWorkbench]: { input: arrangeWorkbenchInputSchema, output: arrangeWorkbenchOutputSchema },
  [toolName.evaluateModel]: { input: evaluateModelInputSchema, output: evaluateModelOutputSchema },
  [toolName.testModel]: { input: testModelInputSchema, output: testModelOutputSchema },
  [toolName.screenshot]: { input: screenshotInputSchema, output: screenshotMcpOutputSchema },
  [toolName.exportModel]: { input: exportModelInputSchema, output: exportModelOutputSchema },
  [toolName.sendFiles]: { input: sendFilesInputSchema, output: sendFilesOutputSchema },
  /* The endpoint supplies the chat, so an external call carries none. */
  [toolName.askQuestions]: { input: askQuestionsInputSchema.omit({ chatId: true }), output: askQuestionsOutputSchema },
} as const;

/** Tau MCP errors emitted outside the shared business RPC schema. */
const tauMcpHostErrorCodes = new Set([
  'AGENT_HOST_ERROR',
  'INVALID_TOOL_CALL_ID',
  'MACHINE_TOOL_ERROR',
  'MCP_RUN_INACTIVE',
  'RUNTIME_UNAVAILABLE',
  'STALE_EVALUATION',
  'TOOL_ERROR',
  'TOOL_INPUT_VALIDATION_FAILED',
  'TOOL_NOT_ALLOWED',
  'TOOL_NOT_FOUND',
]);

type NormalizedTauMcpCall = {
  readonly toolName: keyof typeof tauMcpSchemas;
  /** The validated arguments; absent only while Claude is still streaming them. */
  readonly arguments?: JsonValue;
  readonly outputSchema: JsonSchema;
  readonly grokServerName?: string;
  /** Claude Code hands back the result as text: `structuredContent` as JSON, or the failure's own text. */
  readonly claude?: true;
};

const normalizedTauMcpCall = (
  update: AcpToolUpdate,
  serverName: string | undefined,
  agentId: string,
): NormalizedTauMcpCall | undefined => {
  const input = asRecord(update.rawInput);
  const grokTool = asRecord(asRecord(update._meta)?.['x.ai/tool']);
  const grok = agentId === 'grok' && grokTool?.['name'] === 'use_tool' && grokTool['namespace'] === 'grok_build';
  const qualifiedName = input?.['tool_name'];
  const grokPrefix = `${serverName}__`;
  /* Claude names an MCP tool `mcp__<server>__<tool>` and passes its arguments as the whole input. */
  const claudeName = asRecord(asRecord(update._meta)?.['claudeCode'])?.['toolName'];
  const claudePrefix = `mcp__${serverName}__`;
  const claude = agentId === 'claude' && typeof claudeName === 'string' && claudeName.startsWith(claudePrefix);
  const name = grok
    ? typeof qualifiedName === 'string' && qualifiedName.startsWith(grokPrefix)
      ? qualifiedName.slice(grokPrefix.length)
      : undefined
    : claude
      ? claudeName.slice(claudePrefix.length)
      : input?.['tool'];
  if (
    serverName === undefined ||
    (!grok && !claude && (input?.['server'] !== serverName || asRecord(update._meta)?.['is_mcp_tool_call'] !== true)) ||
    typeof name !== 'string' ||
    !Object.hasOwn(tauMcpSchemas, name)
  ) {
    return undefined;
  }
  const schema = tauMcpSchemas[name as keyof typeof tauMcpSchemas];
  const parsed = schema.input.safeParse(grok ? input?.['tool_input'] : claude ? input : input?.['arguments']);
  if (claude) {
    /* Claude announces the call before it has streamed the arguments, and a
     * call's identity cannot change once it is logged, so the name alone
     * qualifies it; the arguments join once they validate. */
    return {
      toolName: name as keyof typeof tauMcpSchemas,
      ...(parsed.success ? { arguments: asJson(parsed.data) } : {}),
      outputSchema: schema.output,
      claude: true,
    };
  }
  return parsed.success
    ? {
        toolName: name as keyof typeof tauMcpSchemas,
        arguments: asJson(parsed.data),
        outputSchema: schema.output,
        ...(grok ? { grokServerName: serverName } : {}),
      }
    : undefined;
};

const shortError = (value: unknown, fallback: string): string => {
  const message = asRecord(value)?.['message'];
  const text = typeof value === 'string' ? value : typeof message === 'string' ? message : JSON.stringify(value);
  return (text || fallback).slice(0, 2000);
};

const mcpResult = (
  rawOutput: unknown,
  tool: NormalizedTauMcpCall,
  failed: boolean,
): { readonly content: JsonValue; readonly isError: boolean } => {
  let envelope = asRecord(rawOutput);
  if (tool.grokServerName !== undefined) {
    const output = asRecord(envelope?.['output']);
    const text = output?.['OkayOutput'];
    const qualified =
      envelope?.['type'] === 'MCP' &&
      envelope['server_name'] === tool.grokServerName &&
      envelope['tool_name'] === tool.toolName;
    let structuredContent: unknown;
    if (qualified && typeof text === 'string') {
      try {
        // Grok joins Tau's summary text and the final structured JSON block into one string.
        const json =
          (tool.toolName === toolName.screenshot && /^Captured \d+ CAD views?\./u.test(text)) ||
          (tool.toolName === toolName.testModel && /^GeoSpec [a-z-]+: \d+ passed, \d+ failed/u.test(text))
            ? text.slice(text.lastIndexOf('\n') + 1)
            : text;
        structuredContent = JSON.parse(json);
      } catch {
        /* Invalid JSON is refused by the output schema below. */
      }
    }
    envelope = qualified
      ? {
          result: {
            structuredContent,
            content: typeof text === 'string' ? [{ type: 'text', text }] : [],
            isError: failed,
          },
        }
      : undefined;
  }
  if (tool.claude === true) {
    /* Claude Code replaces a result's text with its `structuredContent` as
     * JSON, in the final block after any non-text block it rendered (a
     * screenshot's `[Resource link: …]` lines), and a failure keeps its
     * `CODE: message` text. */
    const blocks: readonly unknown[] | undefined =
      typeof rawOutput === 'string'
        ? [{ type: 'text', text: rawOutput }]
        : Array.isArray(rawOutput)
          ? rawOutput
          : undefined;
    const value = asRecord(blocks?.at(-1))?.['text'];
    const text = typeof value === 'string' ? value : '';
    let structuredContent: unknown;
    if (!failed && text !== '') {
      try {
        structuredContent = JSON.parse(text);
      } catch {
        /* Not JSON: refused by the output schema below. */
      }
    }
    envelope = blocks === undefined ? undefined : { result: { structuredContent, content: blocks, isError: failed } };
  }
  if (!envelope) {
    return {
      content: { errorCode: 'MCP_TRANSPORT_ERROR', message: 'Tau MCP returned no result envelope.' },
      isError: true,
    };
  }
  if (envelope['error'] !== null && envelope['error'] !== undefined) {
    return {
      content: { errorCode: 'MCP_TRANSPORT_ERROR', message: shortError(envelope['error'], 'Tau MCP failed.') },
      isError: true,
    };
  }
  const result = asRecord(envelope['result']);
  if (!result) {
    return {
      content: { errorCode: 'MCP_TRANSPORT_ERROR', message: 'Tau MCP returned no tool result.' },
      isError: true,
    };
  }
  if (result['isError'] === true || failed) {
    const structured = asRecord(result['structuredContent']);
    if (typeof structured?.['errorCode'] === 'string' && typeof structured['message'] === 'string') {
      return {
        content: { errorCode: structured['errorCode'], message: structured['message'] },
        isError: true,
      };
    }
    const content = Array.isArray(result['content'])
      ? result['content']
          .map((block) => asRecord(block))
          .flatMap((block) => (typeof block?.['text'] === 'string' ? [block['text']] : []))
          .join('\n')
      : '';
    /* Codex drops `structuredContent` from every `isError` result (all 134
     * recorded failures), so the code survives only as the `CODE: message`
     * text Tau's MCP failure writes; read it back so the category stays. */
    const coded = /^([A-Z][A-Z\d]*(?:_[A-Z\d]+)*): (.+)$/su.exec(content);
    const code = coded?.[1];
    const rpcCode = rpcClientErrorCodeSchema.safeParse(code);
    const knownCode = rpcCode.success ? rpcCode.data : code && tauMcpHostErrorCodes.has(code) ? code : undefined;
    return {
      content:
        coded && knownCode
          ? { errorCode: knownCode, message: coded[2]!.slice(0, 2000) }
          : { errorCode: 'MCP_TOOL_ERROR', message: content.slice(0, 2000) || `${tool.toolName} failed.` },
      isError: true,
    };
  }
  const parsed = tool.outputSchema.safeParse(result['structuredContent']);
  const clipped =
    Array.isArray(result['content']) &&
    result['content'].some((block) => {
      const text = asRecord(block)?.['text'];
      return typeof text === 'string' && /…\d+ chars truncated…/u.test(text);
    });
  const missing = result['structuredContent'] === undefined;
  const blocks: readonly unknown[] = Array.isArray(result['content']) ? result['content'] : [];
  let textBytes = 0;
  for (const block of blocks) {
    const value = asRecord(block)?.['text'];
    if (typeof value === 'string') {
      textBytes += Buffer.byteLength(value, 'utf8');
    }
  }
  const shape = `${String(blocks.length)} content blocks, ${String(textBytes)} text bytes`;
  return parsed.success
    ? { content: asJson(parsed.data), isError: false }
    : {
        content: {
          errorCode: clipped ? 'MCP_RESULT_TRUNCATED' : missing ? 'MCP_RESULT_MISSING' : 'MCP_RESULT_INVALID',
          message: clipped
            ? `The ${tool.toolName} result was truncated before Tau received its structured output (${shape}).`
            : missing
              ? `Tau MCP returned no structured ${tool.toolName} result (${shape}).`
              : `Tau MCP returned an invalid ${tool.toolName} result (${shape}).`,
        },
        isError: true,
      };
};

/**
 * Remove rendered blocks already carried by the canonical MCP result.
 *
 * @param facts - Complete external tool-call projection.
 * @param tool - Qualified Tau MCP identity, when present.
 * @param rawOutput - Raw adapter result envelope.
 * @returns The projection without byte-equivalent duplicate result blocks.
 */
const withoutDuplicateMcpContent = (
  facts: NonNullable<ToolInputProviderMessage['call']>,
  tool: NormalizedTauMcpCall | undefined,
  rawOutput: unknown,
): NonNullable<ToolInputProviderMessage['call']> => {
  if (!tool) {
    return facts;
  }
  /* The canonical Tau tool name, whatever the adapter spelled (Claude's `mcp__tau__test_model`). */
  if (!Array.isArray(facts.content)) {
    return { ...facts, nativeName: tool.toolName };
  }
  const normalized = rawOutput === undefined ? undefined : mcpResult(rawOutput, tool, facts.status === 'failed');
  const result = normalized?.isError === false ? asRecord(normalized.content) : undefined;
  const images = Array.isArray(result?.['images']) ? result['images'] : [];
  const content = facts.content.filter((item) => {
    const candidate: unknown = item;
    const block = asRecord(candidate)?.['content'] ?? candidate;
    const rendered = asRecord(block);
    if (
      rendered?.['type'] === 'image' &&
      images.some(
        (image) =>
          asRecord(image)?.['dataUrl'] === `data:${String(rendered['mimeType'])};base64,${String(rendered['data'])}`,
      )
    ) {
      return false;
    }
    return !(
      rawOutput === undefined &&
      tool.toolName === toolName.screenshot &&
      (rendered?.['type'] === 'image' || rendered?.['type'] === 'audio')
    );
  });
  const { content: _content, ...rest } = facts;
  return content.length === 0
    ? { ...rest, nativeName: tool.toolName }
    : { ...rest, nativeName: tool.toolName, content };
};

/**
 * Where the emitter's *programmatic* tool name is read from, in order.
 *
 * ACP's own `ToolCall.name` is experimental and no shipping adapter sets it,
 * so the chain continues into the places they do use: Claude puts the native
 * name in `_meta.claudeCode.toolName`, Grok Build in its canonical
 * `_meta["x.ai/tool"].name` (a key with a dot, so that path is written as its
 * keys), and Codex routes an MCP call's tool through `rawInput.tool`. It is one
 * ordered chain rather than a per-agent switch because they never collide
 * (V-W3), so a future adapter that adopts the standard field is served by the
 * first entry with no change anywhere. `AcpAgentProfile.nativeToolName`
 * overrides it per agent.
 *
 * @public
 */
export const acpNativeToolNamePaths: readonly AcpFieldPath[] = [
  'name',
  '_meta.claudeCode.toolName',
  ['_meta', 'x.ai/tool', 'name'],
  'rawInput.tool',
];

/** A field of a notification: a dotted path, or its keys when one holds a dot. @public */
export type AcpFieldPath = string | readonly string[];

/**
 * The emitter's *programmatic* tool name, from wherever it actually put it.
 *
 * @param update - The tool-call notification as received.
 * @param paths - Paths to try, in order.
 * @returns The programmatic name, or `undefined` when only a title exists.
 */
const nativeToolName = (update: AcpToolUpdate, paths: readonly AcpFieldPath[]): string | undefined => {
  for (const path of paths) {
    let value: unknown = update;
    for (const key of typeof path === 'string' ? path.split('.') : path) {
      value = asRecord(value)?.[key];
    }
    if (typeof value === 'string' && value !== '') {
      return value;
    }
  }
  return undefined;
};

/** Longest model name the descriptor carries (`externalAgentDescriptorSchema`). */
const modelNameLimit = 128;

/**
 * A model's name with its id appended, so two rows of one name differ (F4).
 *
 * The name gives way first when the result would pass the descriptor's bound,
 * because the id is the part that tells the rows apart.
 *
 * @param model - One listed model whose name another model shares.
 * @returns `<name> (<id>)`, at most {@link modelNameLimit} characters.
 */
const distinctModelName = (model: { readonly id: string; readonly name: string }): string => {
  const suffix = ` (${model.id})`;
  return `${model.name.slice(0, Math.max(0, modelNameLimit - suffix.length))}${suffix}`.slice(0, modelNameLimit);
};

/**
 * The model choice one session offers, in the order the agent listed it.
 *
 * Both pinned adapters spell the choice the same way — one `select` config
 * option whose category is `model` — so this reads the protocol, not a vendor.
 * Groups are flattened, because Tau's picker is one list. Models that share a
 * display name each get their id appended (F4), so every row can be told apart.
 *
 * The turn's own model refusal and the discovery probe share this one reader
 * (V5): a second parser is how the offered set and the advertised set drift.
 *
 * @param configOptions - Config options the session reported.
 * @returns The option's id, its current value, and its models, or `undefined`.
 * @public
 */
export const modelChoice = (
  configOptions: readonly SessionConfigOption[] | undefined,
):
  | {
      readonly configId: string;
      readonly currentValue: string | undefined;
      readonly models: ReadonlyArray<{ readonly id: string; readonly name: string; readonly description?: string }>;
      readonly values: readonly string[];
    }
  | undefined => {
  const option = configOptions?.find((candidate) => candidate.category === 'model');
  if (option?.type !== 'select') {
    return undefined;
  }
  const listed = option.options.flatMap((entry) =>
    ('options' in entry ? entry.options : [entry]).map((value) => ({
      id: value.value,
      name: value.name,
      /* A default alias names its target here ("Opus 5.5"), which the picker resolves. */
      ...(value.description ? { description: value.description.slice(0, 256) } : {}),
    })),
  );
  const counts = Map.groupBy(listed, (model) => model.name);
  const models = listed.map((model) =>
    (counts.get(model.name)?.length ?? 0) > 1 ? { ...model, name: distinctModelName(model) } : model,
  );
  return {
    configId: option.id,
    currentValue: option.currentValue,
    models,
    values: models.map((model) => model.id),
  };
};

/** Options for {@link openAcpSession}. @public */
export type OpenAcpSessionOptions = {
  readonly adapter: AcpAdapter;
  /** Absolute working directory; the agent's `cwd` and its filesystem fence. */
  readonly cwd: string;
  /** MCP servers offered to the session — normally just Tau's own. */
  readonly mcpServers?: readonly McpServer[] | undefined;
  /** Standard ACP roots used by the adapter's native skill discovery. */
  readonly additionalDirectories?: readonly string[] | undefined;
  /** Existing ACP session to restore rather than create. */
  readonly acpSessionId?: AcpSessionId | undefined;
  /** Cumulative usage remembered with that session. */
  readonly priorUsage?: AcpUsage | undefined;
  /** The limit reset the chat's record holds, so a stop in a new session can still name it (W10 F8). */
  readonly limit?: AcpLimitReset | undefined;
  /** Existing durable ACP session-state envelope to replace across reconnects. */
  readonly sessionMessageId?: MessageId | undefined;
  readonly onFrame?: ((frame: AcpWireFrame) => void) | undefined;
  readonly createId: () => string;
  /** Cancels session bootstrap before it becomes reusable. */
  readonly signal?: AbortSignal | undefined;
};

/**
 * What `initialize` said about the agent on the other end (V11).
 *
 * Kept rather than discarded because every one of these is a fact a surface
 * has to be able to render: what the agent can do, how a logged-out user logs
 * in, and who it says it is. The descriptor's `externalAgents` profile reads
 * them from here through the session handle.
 *
 * @public
 */
export type AcpAgentFacts = {
  /** The version the agent answered with; a mismatch never reaches a session. */
  readonly protocolVersion: number;
  readonly agentCapabilities: AgentCapabilities | undefined;
  /** Login methods the agent offered, in its own order; empty when it needs none. */
  readonly authMethods: readonly AuthMethod[];
  readonly agentInfo: Implementation | undefined;
  /** This pinned connection negotiated the optional settings readback extension. */
  readonly permissionReadback?: boolean | undefined;
};

/** One live ACP session: an adapter child, its connection, and the vendor session. @public */
export type AcpSession = {
  /** The vendor session this connection is prompting. */
  readonly acpSessionId: AcpSessionId;
  /** What the agent advertised at `initialize`. */
  readonly agent: AcpAgentFacts;
  /** Config options as the session last reported them, `config_option_update` and pushed model lists included. */
  readonly configOptions: readonly SessionConfigOption[] | undefined;
  /**
   * Resolves once the agent has pushed its own model list after the open (Grok's `_x.ai/models/update`),
   * by which time {@link AcpSession.configOptions} holds it. Stays pending for an agent that never pushes one.
   */
  readonly modelListPushed: Promise<void>;
  /** The mode the agent last reported, when it pushed one. */
  readonly modeId: string | undefined;
  /** `true` when a requested session could be neither resumed nor loaded. */
  readonly contextLost: boolean;
  /** The vendor's cumulative usage as of the last turn whose report is durable; the next turn's baseline. */
  readonly usage: AcpUsage | undefined;
  /** The limit reset this session is behind, if the agent reported one. */
  readonly limit: AcpLimitReset | undefined;
  /** The title the agent last proposed for this conversation. */
  readonly title: string | undefined;
  /** Resolves when the connection is gone, however it went. */
  readonly closed: Promise<void>;
  /** Select a model on an idle discovery session to read its configuration options. */
  probeModel(model: string): Promise<readonly SessionConfigOption[] | undefined>;
  /**
   * Run one turn against this session.
   *
   * @param prompt - Prompt text, or the content blocks to send verbatim.
   * @param turn - The run's durable seams; its signal cancels the prompt only.
   * @param model - Model this turn wants, applied only when it is not current.
   * @param configuration - Other exact ACP configuration ids and values selected by the client.
   */
  prompt(
    prompt: string | readonly ContentBlock[],
    turn: AcpPromptTurn,
    model?: string,
    configuration?: Readonly<Record<string, string | boolean>>,
  ): Promise<AcpTurnOutcome>;
  /** End the vendor session where the agent advertises it, then kill the child. */
  close(): Promise<void>;
};

/** One turn's projection of `session/update` into the durable log. */
type TurnProjection = {
  /** The chat title the agent proposed, if any. */
  readonly title: string | undefined;
  update(update: SessionUpdate): void;
  grokNotification(notification: GrokNotification): void;
  sessionState(state: AcpSessionPresentation): void;
  approve(
    request: Parameters<ExternalAgentTurn['approve']>[0],
    readback?: { readonly observe: () => Promise<ProviderPermissionObservation> },
  ): ReturnType<ExternalAgentTurn['approve']>;
  /**
   * The vendor's own end-of-turn report, before the last block is committed.
   *
   * `PromptResponse` arrives after every notification, so this is the last
   * thing the turn learns and the first thing its final message must carry.
   */
  report(input: {
    readonly usage?: AcpUsage | undefined;
    readonly model?: string | undefined;
    readonly grokUsage?: GrokPromptUsage | undefined;
  }): void;
  flush(): Promise<void>;
};

/** Latest replaceable presentation facts for one ACP session. @internal */
export type AcpSessionPresentation = Partial<GrokPresentation> & {
  readonly hostId?: AgentHostId | undefined;
  readonly sessionId?: AcpSessionId | undefined;
  readonly title?: string | undefined;
  readonly plan?: JsonValue | undefined;
  readonly commands: readonly JsonValue[];
  readonly configOptions: readonly JsonValue[];
  readonly modeId?: string | undefined;
  readonly modes?: readonly JsonValue[] | undefined;
};

/** @internal */
export const emptySessionPresentation: AcpSessionPresentation = { commands: [], configOptions: [] };

/**
 * Non-model configuration values the session currently confirms.
 *
 * @internal
 * @param options - Config options as the session last reported them.
 * @returns Each non-model option's current value, by id.
 */
export const confirmedConfiguration = (
  options: readonly SessionConfigOption[] | undefined,
): Readonly<Record<string, string | boolean>> =>
  Object.fromEntries(
    (options ?? []).flatMap((option) =>
      option.category !== 'model' &&
      (typeof option.currentValue === 'string' || typeof option.currentValue === 'boolean')
        ? [[option.id, option.currentValue]]
        : [],
    ),
  );

/**
 * Apply one ACP session-presentation update using the protocol's replacement semantics.
 *
 * @param state - Current presentation state.
 * @param update - ACP update to apply.
 * @returns The replacement presentation state.
 * @internal
 */
export const presentationAfter = (state: AcpSessionPresentation, update: SessionUpdate): AcpSessionPresentation => {
  switch (update.sessionUpdate) {
    case 'plan': {
      return { ...state, plan: asJson({ type: 'items', entries: update.entries }) };
    }
    case 'plan_update': {
      return { ...state, plan: asJson(update.plan) };
    }
    case 'plan_removed': {
      const planId = asRecord(state.plan)?.['planId'];
      return planId === undefined || planId === update.planId ? { ...state, plan: undefined } : state;
    }
    case 'available_commands_update': {
      return { ...state, commands: update.availableCommands.map((command) => asJson(command)) };
    }
    case 'config_option_update': {
      return { ...state, configOptions: update.configOptions.map((option) => asJson(option)) };
    }
    case 'current_mode_update': {
      return { ...state, modeId: update.currentModeId };
    }
    case 'session_info_update': {
      return typeof update.title === 'string' && update.title !== '' ? { ...state, title: update.title } : state;
    }
    default: {
      return state;
    }
  }
};

/**
 * This turn's share of a counter ACP reports as a running session total.
 *
 * @param current - What the agent has counted for the session so far.
 * @param prior - What it had counted at the end of the previous turn.
 * @returns The difference, never negative — a counter that went backwards is a
 * vendor bug Tau reports as zero rather than as a credit.
 */
const sinceLastTurn = (current: number, prior: number): number => Math.max(current - prior, 0);

/**
 * The vendor's token report, in the shape Tau's own turns record.
 *
 * Every ACP counter is a **session** total — "Total input tokens across all
 * turns" — while `metadata.usage` is a per-turn figure that Tau's own readers
 * sum (`chat-details-usage.tsx`, `chat.utils.ts`). Stamping the cumulative
 * figure makes turn N report the whole session and the chat total run
 * `N(N+1)/2 ×` the truth, so the difference is what is stamped and the vendor's
 * own running totals are kept verbatim under `tauInternal.vendorUsage`.
 *
 * Costs are **zero on purpose**, not unknown: ACP reports no per-category
 * price, Tau did not sell this turn, and filling these with anything else would
 * present a vendor's own billing as a Tau charge (V6). What the vendor *did*
 * report about money is kept verbatim under `tauInternal.vendorCost`, labelled
 * as its own.
 *
 * @param usage - The agent's report, from `PromptResponse`.
 * @param prior - What the same session reported at the end of the previous turn.
 * @returns The `metadata.usage` value for the turn's last assistant message.
 */
const usageMetadata = (usage: AcpUsage, prior: AcpUsage | undefined): ProviderMessageMetadata['usage'] => ({
  input: sinceLastTurn(usage.inputTokens, prior?.inputTokens ?? 0),
  output: sinceLastTurn(usage.outputTokens, prior?.outputTokens ?? 0),
  cacheRead: sinceLastTurn(usage.cachedReadTokens ?? 0, prior?.cachedReadTokens ?? 0),
  cacheWrite: sinceLastTurn(usage.cachedWriteTokens ?? 0, prior?.cachedWriteTokens ?? 0),
  ...(typeof usage.thoughtTokens === 'number'
    ? { reasoning: sinceLastTurn(usage.thoughtTokens, prior?.thoughtTokens ?? 0) }
    : {}),
  totalTokens: sinceLastTurn(usage.totalTokens, prior?.totalTokens ?? 0),
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
});

/**
 * The agent's own running totals, as it reported them, for the record.
 *
 * @param usage - The agent's report, from `PromptResponse`.
 * @returns Its numeric counters, verbatim; `_meta` and nulls are dropped.
 */
const vendorUsageOf = (usage: AcpUsage): JsonObject => {
  const totals: Record<string, number> = {};
  for (const [key, value] of Object.entries(usage)) {
    if (typeof value === 'number') {
      totals[key] = value;
    }
  }
  return totals;
};

/**
 * Normalize Grok's per-prompt counters to the cumulative ACP usage contract.
 * @internal
 * @param response - Completed prompt response.
 * @param agentId - The selected adapter.
 * @param prior - Last durably recorded session totals.
 * @returns Standard usage, or validated Grok totals including this turn.
 */
export const promptUsageOf = (
  response: PromptResponse,
  agentId: string,
  prior: AcpUsage | undefined,
): AcpUsage | undefined => {
  if (isPresent(response.usage) || agentId !== 'grok') {
    return response.usage ?? undefined;
  }
  const usage = grokPromptUsageOf(response._meta);
  if (usage === undefined) {
    return undefined;
  }
  return {
    inputTokens:
      (prior?.inputTokens ?? 0) +
      Math.max(0, usage.inputTokens - (usage.cachedReadTokens ?? 0) - (usage.cacheCreationTokens ?? 0)),
    outputTokens: (prior?.outputTokens ?? 0) + usage.outputTokens,
    totalTokens: (prior?.totalTokens ?? 0) + usage.totalTokens,
    cachedReadTokens: (prior?.cachedReadTokens ?? 0) + (usage.cachedReadTokens ?? 0),
    cachedWriteTokens: (prior?.cachedWriteTokens ?? 0) + (usage.cacheCreationTokens ?? 0),
    ...(usage.reasoningTokens === undefined
      ? {}
      : { thoughtTokens: (prior?.thoughtTokens ?? 0) + usage.reasoningTokens }),
  };
};

/**
 * Project one turn's updates into the chat's durable log.
 *
 * @internal
 * @param options - The turn's seams, the id source, and the agent's own id.
 * @returns The projection this turn routes notifications through.
 */
// oxlint-disable-next-line eslint/max-lines-per-function -- one turn is one ordered projection; splitting the update switch from the handlers that feed it would hide the ordering this function exists to keep.
export const createTurnProjection = (options: {
  readonly turn: AcpPromptTurn;
  readonly requestId?: AcpRequestId | undefined;
  readonly createId: () => string;
  readonly agentId: string;
  /** The pinned connection negotiated settings readback; never inferred from a tool update. */
  readonly permissionReadback?: boolean | undefined;
  /** Where this agent puts a call's native name; defaults to {@link acpNativeToolNamePaths}. */
  readonly nativeToolName?: readonly AcpFieldPath[] | undefined;
  /** The session's cumulative usage as of the end of the previous turn; see {@link usageMetadata}. */
  readonly priorUsage?: AcpUsage | undefined;
  /** Host-attested Tau MCP server name configured for this session. */
  readonly tauMcpServerName?: string | undefined;
  /** Session-owned writer used to replace one state row across turns. */
  readonly publishSessionState?: ((state: AcpSessionPresentation) => Promise<void>) | undefined;
}): TurnProjection => {
  const { turn } = options;
  const append = async (events: readonly ExternalAgentLogEvent[]): Promise<void> => {
    for (const event of events) {
      const row = [event];
      try {
        // oxlint-disable-next-line no-await-in-loop -- each acknowledged row must precede the next.
        await turn.append(row);
      } catch {
        // Retry only this write, never a projection or a partially committed batch.
        // The durable appender rolls back rejected writes; poisoned handles refuse retry.
        // oxlint-disable-next-line no-await-in-loop -- one bounded retry retains the exact event and message identity.
        await turn.append(row);
      }
    }
  };
  /**
   * The assistant block being accumulated, flushed at a real boundary.
   *
   * `kind` is what the agent was doing when it wrote the chunk: an
   * `agent_message_chunk` is text, an `agent_thought_chunk` is reasoning, and
   * the two never merge into one block.
   */
  type AssistantBlock = {
    readonly sourceId: string;
    readonly kind: 'text' | 'thinking';
    phase?: string;
    reasoningSummary?: string;
    summaryIndex?: number;
    readonly durableId: MessageId;
    readonly startedAtMs: number;
    text: string;
    committed: boolean;
    finalCommitted?: boolean;
    endedAt?: number | undefined;
  };
  const assistantBlocks = new Map<string, AssistantBlock>();
  let pending: AssistantBlock | undefined;
  let lastBlock: AssistantBlock | undefined;
  let finalized = false;
  const observationStopped = (): boolean => finalized || turn.signal.aborted;
  const requestedPermissionCalls = new Set<string>();
  const ambiguousPermissionCalls = new Set<string>();
  const permissionDecisions = new Map<
    string,
    {
      interruptId: InterruptId;
      resolution: ProviderPermissionResolution;
      observed?: boolean;
      readback?: { readonly observe: () => Promise<ProviderPermissionObservation> };
    }
  >();
  let finalCarrierId: MessageId | undefined;
  /**
   * Tool calls awaiting their result, with the fullest facts seen so far, so a
   * `tool_call_update` names its input and an `in_progress` refinement is not
   * lost when the terminal update repeats none of it.
   */
  const openToolCalls = new Map<
    string,
    {
      readonly toolName: string;
      readonly callId: ToolCallId;
      readonly tauMcp?: NormalizedTauMcpCall | undefined;
      facts: NonNullable<ToolInputProviderMessage['call']>;
      input: JsonValue;
      inputMessage: ToolInputProviderMessage;
      /** A Claude Tau MCP call whose arguments do not meet the tool's schema yet: its row says its input streams. */
      argumentsPending?: true;
      rawOutput?: unknown;
    }
  >();
  /**
   * Vendor ids the agent gave a second call while an earlier one was open (two calls with no id share one). A later
   * update under such an id cannot say which call it means, so for the rest of the turn none is attributed to a call
   * and no stored input describes a permission request.
   */
  const ambiguousToolCalls = new Set<string>();
  /** Marks a reused open id ambiguous, dropping any persistent decision recorded for it, which no readback can pair. */
  const markAmbiguous = (toolCallId: string): void => {
    ambiguousToolCalls.add(toolCallId);
    ambiguousPermissionCalls.add(toolCallId);
    permissionDecisions.delete(toolCallId);
  };
  const externalMetadata = { tauInternal: { kind: 'external-tool', origin: 'external', agentId: options.agentId } };
  const tauMcpMetadata = {
    tauInternal: { ...externalMetadata.tauInternal, presentation: 'tau-mcp' },
  };
  /* Claude names a Tau MCP call before its arguments arrive. Until they meet the tool's schema the row is the tool's
   * own, still streaming its input: its content is what the agent has sent so far, never an input to show. */
  const tauMcpStreamingMetadata = {
    tauInternal: { ...tauMcpMetadata.tauInternal, inputStreaming: true },
  };
  const toolInputMetadata = (
    tauMcp: NormalizedTauMcpCall | undefined,
    argumentsPending: boolean,
  ): ToolInputProviderMessage['metadata'] =>
    tauMcp === undefined ? externalMetadata : argumentsPending ? tauMcpStreamingMetadata : tauMcpMetadata;
  /**
   * What the agent reported about itself, rather than about the work.
   *
   * Accumulated across the turn and stamped onto its *last* assistant message
   * once, at the final flush: usage is cumulative in both places ACP reports it,
   * so stamping every block would make one turn's tokens count as many.
   */
  const reported: {
    usage?: AcpUsage | undefined;
    grokUsage?: GrokPromptUsage | undefined;
    model?: string | undefined;
    title?: string | undefined;
    /** The vendor's own money report — its number, its currency, its label. */
    cost?: JsonValue | undefined;
    /** Context window occupancy as the agent last measured it. */
    context?: JsonValue | undefined;
  } = {};
  let sessionPresentation = emptySessionPresentation;
  let grokState = initialGrokNotificationState();
  let activityMessageId: MessageId | undefined;
  let activityCommitted = false;
  let sessionMessageId: MessageId | undefined;
  let sessionCommitted = false;

  /* Serialized: the durable log is ordered, and ACP delivers notifications as
   * fast as the agent produces them. */
  let projection = Promise.resolve();
  let projectionFailure: { error: unknown } | undefined;
  const enqueue = (work: () => Promise<void>): void => {
    const prior = projection;
    projection = (async () => {
      await prior;
      if (projectionFailure) {
        return;
      }
      try {
        await work();
      } catch (error) {
        projectionFailure = { error };
      }
    })();
  };
  const settleProjection = async (): Promise<void> => {
    await projection;
    if (projectionFailure) {
      throw projectionFailure.error;
    }
  };

  /**
   * The metadata one assistant message carries, attribution included.
   *
   * `final` is the turn's last flush, and only it carries the vendor's report:
   * every ACP usage number is cumulative, so a second stamped message would be
   * summed with the first and double the turn (V6).
   *
   * @param final - Whether this is the turn's last committed block.
   * @returns Attribution for every block, plus the vendor's report on the last.
   */
  const messageMetadata = (
    final: boolean,
    streamState?: 'checkpoint' | 'final',
    block?: AssistantBlock,
  ): ProviderMessageMetadata => {
    const { usage, model, cost, context } = reported;
    return {
      ...(block?.phase === undefined ? {} : { phase: block.phase }),
      ...(block?.reasoningSummary === undefined ? {} : { reasoningSummary: block.reasoningSummary }),
      /* `model` *and* `responseModel`: the first is what ran, the second is what
       * every existing usage reader already looks for, and for an external turn
       * they are the same fact — Tau never substitutes a model here. */
      ...(!final || model === undefined ? {} : { model, responseModel: model }),
      ...(!final || usage === undefined ? {} : { usage: usageMetadata(usage, options.priorUsage) }),
      ...(block?.kind === 'thinking'
        ? {
            reasoningTimings: [
              {
                contentIndex: 0,
                startedAtMs: block.startedAtMs,
                // oxlint-disable-next-line tau-lint/no-time-unit-suffix -- Canonical provider metadata uses this established key.
                ...(block.endedAt === undefined ? {} : { endedAtMs: block.endedAt }),
              },
            ],
          }
        : {}),
      tauInternal: {
        ...externalMetadata.tauInternal,
        ...(streamState === undefined ? {} : { streamState }),
        ...(!final || usage === undefined ? {} : { vendorUsage: vendorUsageOf(usage) }),
        ...(!final || cost === undefined ? {} : { vendorCost: cost }),
        ...(!final || reported.grokUsage === undefined ? {} : { vendorPromptUsage: asJson(reported.grokUsage) }),
        ...(!final || context === undefined ? {} : { vendorContext: context }),
      },
    };
  };

  let idleFlush: NodeJS.Timeout | undefined;
  const flushBlock = async (final = false, checkpoint = false, block?: AssistantBlock): Promise<void> => {
    if (idleFlush) {
      clearTimeout(idleFlush);
      idleFlush = undefined;
    }
    if (!block || block.text === '') {
      return;
    }
    if (!checkpoint && block.endedAt === undefined) {
      block.endedAt = Date.now();
      await turn.publishLive?.({
        type: block.kind === 'text' ? 'text-end' : 'thinking-end',
        messageId: block.durableId,
        contentIndex: 0,
        content: block.text,
        ...(block.kind === 'thinking' ? { timestamp: block.endedAt } : {}),
        ...(block.phase === undefined ? {} : { phase: block.phase }),
        ...(block.reasoningSummary === undefined ? {} : { reasoningSummary: block.reasoningSummary }),
      });
    }
    const message: ProviderMessage = {
      id: block.durableId,
      role: 'assistant',
      content: asJson([
        block.kind === 'text' ? { type: 'text', text: block.text } : { type: 'thinking', thinking: block.text },
      ]),
      metadata: messageMetadata(final, checkpoint ? 'checkpoint' : 'final', block),
    };
    await append([
      block.committed
        ? { type: 'message.envelope-replaced', messageId: block.durableId, replacement: message }
        : { type: 'message.appended', message },
    ]);
    block.committed = true;
    block.finalCommitted = !checkpoint;
    if (!checkpoint && pending === block) {
      pending = undefined;
    }
  };

  /** Commit a resumable named block without ending its SDK stream. */
  const flushBoundary = async (): Promise<void> => {
    const block = pending;
    await flushBlock(false, block?.sourceId !== 'anonymous', block);
    if (block?.sourceId !== 'anonymous' && pending === block) {
      pending = undefined;
    }
  };

  /** Replace the turn's one ACP session-state row instead of appending every update. */
  const publishSessionState = async (): Promise<void> => {
    await flushBoundary();
    if (options.publishSessionState) {
      await options.publishSessionState(sessionPresentation);
      return;
    }
    sessionMessageId ??= messageIdSchema.parse(options.createId());
    const content = asJson({
      type: 'acp-session',
      agentId: options.agentId,
      ...(sessionPresentation.hostId === undefined ? {} : { hostId: sessionPresentation.hostId }),
      commands: sessionPresentation.commands,
      configOptions: sessionPresentation.configOptions,
      ...(sessionPresentation.sessionId === undefined ? {} : { sessionId: sessionPresentation.sessionId }),
      ...(sessionPresentation.title === undefined ? {} : { title: sessionPresentation.title }),
      ...(sessionPresentation.plan === undefined ? {} : { plan: sessionPresentation.plan }),
      ...(sessionPresentation.modeId === undefined ? {} : { modeId: sessionPresentation.modeId }),
      ...(sessionPresentation.modes === undefined ? {} : { modes: sessionPresentation.modes }),
    });
    const message: ProviderMessage = {
      id: sessionMessageId,
      role: 'assistant',
      content: [content],
      metadata: externalMetadata,
    };
    await append([
      sessionCommitted
        ? { type: 'message.envelope-replaced', messageId: sessionMessageId, replacement: message }
        : { type: 'message.appended', message },
    ]);
    sessionCommitted = true;
  };

  /** Keep each turn's observations beside its own transcript, independent of chat configuration. */
  const publishGrokPresentation = async (): Promise<void> => {
    await flushBoundary();
    const state = grokState.presentation;
    const message: ProviderMessage = {
      id: (activityMessageId ??= messageIdSchema.parse(options.createId())),
      role: 'assistant',
      content: [asJson({ type: 'acp-activity', agentId: options.agentId, ...state })],
      metadata: externalMetadata,
    };
    await append([
      activityCommitted
        ? { type: 'message.envelope-replaced', messageId: message.id, replacement: message }
        : { type: 'message.appended', message },
    ]);
    activityCommitted = true;
  };

  /**
   * Rich ACP blocks are already MCP-compatible JSON; keep them intact.
   *
   * @param content - Rich block to append.
   * @returns When the durable append has completed.
   */
  const publishRichBlock = async (content: ContentBlock): Promise<void> => {
    await flushBoundary();
    await append([
      {
        type: 'message.appended',
        message: {
          id: messageIdSchema.parse(options.createId()),
          role: 'assistant',
          content: [asJson(content)],
          metadata: externalMetadata,
        },
      },
    ]);
  };

  /**
   * The agent's own facts about one call, in the durable vocabulary.
   *
   * ACP spells "absent" as `null` in most of these fields and the durable log
   * spells it by omission, so a null is dropped rather than recorded as a
   * value. Anything else the agent sent — `_meta` included — is carried
   * through, because the log preserves facts it has no field for (D14).
   *
   * @param update - The `tool_call` or `tool_call_update` as received.
   * @returns The `call` projection for the message this update records.
   */
  const callFacts = (update: AcpToolUpdate): NonNullable<ToolInputProviderMessage['call']> => {
    const nativeName = nativeToolName(update, options.nativeToolName ?? acpNativeToolNamePaths);
    /* The row schema refuses an empty id or path; a refused row would blind the rest of the turn (E-3). */
    const locations = update.locations?.filter((location) => location.path !== '');
    return {
      toolCallId: vendorCallId(update.toolCallId),
      ...(isPresent(update.kind) ? { kind: update.kind } : {}),
      ...(isPresent(update.title) ? { title: update.title } : {}),
      ...(isPresent(update.status) ? { status: update.status } : {}),
      ...(nativeName ? { nativeName } : {}),
      ...(isPresent(locations)
        ? {
            locations: locations.map(({ line, ...location }) =>
              typeof line === 'number' ? { ...location, line } : location,
            ),
          }
        : {}),
      ...(isPresent(update.content) ? { content: asJson(update.content) } : {}),
      ...(isPresent(update._meta) ? { meta: asJson(update._meta) } : {}),
    };
  };

  /**
   * Record the result row for a call whose facts have reached a terminal status.
   *
   * A non-terminal update carries no result: it refines the call in place, and
   * the refinement is merged into the open record so the eventual result row
   * carries it even when the terminal update repeats none of it (Codex's
   * `applyPatch` sends its diff once, at `in_progress`).
   *
   * @param update - The tool-call notification as received.
   */
  const projectToolResult = async (update: AcpToolUpdate): Promise<void> => {
    const open = openToolCalls.get(update.toolCallId);
    if (!open) {
      return;
    }
    const updatedFacts = callFacts(update);
    const mergedFacts = { ...open.facts, ...updatedFacts };
    const previousContent = open.facts.content;
    if (Array.isArray(previousContent) && Array.isArray(updatedFacts.content)) {
      const previous: readonly JsonValue[] = previousContent;
      const updated: readonly JsonValue[] = updatedFacts.content;
      mergedFacts.content = [
        ...previous,
        ...updated.filter((block) => !previous.some((prior) => isDeepStrictEqual(prior, block))),
      ];
    }
    const rawOutput = update.rawOutput === undefined ? open.rawOutput : update.rawOutput;
    const updatedTauMcp = normalizedTauMcpCall(update, options.tauMcpServerName, options.agentId);
    const tauMcp = open.tauMcp ?? updatedTauMcp;
    const facts = withoutDuplicateMcpContent(mergedFacts, tauMcp, rawOutput);
    /* A Claude call's arguments are whatever it last sent: validated, or as sent while they do not yet validate. */
    const argumentsPending =
      tauMcp?.claude === true &&
      (update.rawInput === undefined ? open.argumentsPending === true : updatedTauMcp?.arguments === undefined);
    const input =
      update.rawInput === undefined
        ? open.input
        : tauMcp === undefined
          ? asJson(update.rawInput)
          : (updatedTauMcp?.arguments ?? (tauMcp.claude === true ? asJson(update.rawInput) : open.input));
    const terminal = update.status === 'completed' || update.status === 'failed';
    /* A settled call's input is final: arguments that never validated are shown as sent, beside the result. */
    const inputMessage = {
      ...open.inputMessage,
      call: facts,
      content: input,
      metadata: toolInputMetadata(tauMcp, argumentsPending && !terminal),
    };
    if (!terminal) {
      const { argumentsPending: _pending, ...rest } = open;
      openToolCalls.set(update.toolCallId, {
        ...rest,
        tauMcp,
        facts: mergedFacts,
        input,
        inputMessage,
        ...(argumentsPending ? { argumentsPending } : {}),
        ...(rawOutput === undefined ? {} : { rawOutput }),
      });
      await append([
        {
          type: 'message.envelope-replaced',
          messageId: inputMessage.id,
          replacement: inputMessage,
        },
      ]);
      const progress = update.rawOutput === undefined ? update.content : update.rawOutput;
      /* A call still streaming its arguments has produced nothing: Claude's empty `content` is no progress. */
      if (progress !== undefined && !argumentsPending) {
        await turn.publishLive?.({
          type: 'tool-output-update',
          messageId: inputMessage.id,
          contentIndex: 0,
          toolCallId: open.callId,
          toolName: open.toolName,
          output: asJson(progress),
          isError: false,
        });
      }
      return;
    }
    const result = tauMcp === undefined ? undefined : mcpResult(rawOutput, tauMcp, update.status === 'failed');
    /* A bare MCP abort follows a stopped turn. A completed tool error remains
     * authoritative even if Stop races with its projection. */
    const error = asRecord(result?.content);
    const bareAbort =
      error?.['errorCode'] === 'MCP_TOOL_ERROR' &&
      (error['message'] === 'This operation was aborted' || error['message'] === 'The turn was cancelled.');
    const normalized =
      result?.isError === true && turn.signal.aborted && bareAbort
        ? { content: { errorCode: 'USER_INTERRUPTED', message: 'Interrupted by user.' }, isError: true }
        : result;
    const { content: _content, ...outputFacts } = facts;
    await append([
      {
        type: 'message.envelope-replaced',
        messageId: inputMessage.id,
        replacement: inputMessage,
      },
      {
        type: 'message.appended',
        message: {
          id: messageIdSchema.parse(options.createId()),
          role: 'tool-output',
          toolCallId: open.callId,
          toolName: open.toolName,
          call: tauMcp === undefined ? facts : outputFacts,
          content: normalized?.content ?? asJson(rawOutput ?? facts.content ?? { status: update.status }),
          isError: normalized?.isError ?? update.status === 'failed',
          metadata: tauMcp === undefined ? externalMetadata : tauMcpMetadata,
        },
      },
    ]);
    openToolCalls.delete(update.toolCallId);
  };

  /** Ends an open call without a result, keeping the fullest facts seen, as a turn's end does. */
  const closeAsItStands = async (open: {
    readonly facts: NonNullable<ToolInputProviderMessage['call']>;
    readonly inputMessage: ToolInputProviderMessage;
  }): Promise<void> =>
    append([
      {
        type: 'message.envelope-replaced',
        messageId: open.inputMessage.id,
        replacement: { ...open.inputMessage, call: open.facts },
      },
    ]);

  const projectToolCall = async (update: Extract<SessionUpdate, { sessionUpdate: 'tool_call' }>): Promise<void> => {
    await flushBoundary();
    const callId = toolCallIdSchema.parse(options.createId());
    const inputMessageId = messageIdSchema.parse(options.createId());
    const facts = callFacts(update);
    const tauMcp = normalizedTauMcpCall(update, options.tauMcpServerName, options.agentId);
    /* The first non-empty name: an empty title is no name, and the row schema refuses an empty one (E-3). */
    const callToolName =
      named(tauMcp?.toolName) ?? named(facts.nativeName) ?? named(update.title) ?? named(update.kind) ?? 'tool';
    const input = tauMcp?.arguments ?? asJson(update.rawInput ?? { title: update.title });
    const argumentsPending = tauMcp?.claude === true && tauMcp.arguments === undefined;
    const inputMessage: ToolInputProviderMessage = {
      id: inputMessageId,
      role: 'tool-input',
      toolCallId: callId,
      toolName: callToolName,
      call: withoutDuplicateMcpContent(facts, tauMcp, undefined),
      content: input,
      metadata: toolInputMetadata(tauMcp, argumentsPending),
    };
    const earlier = openToolCalls.get(update.toolCallId);
    /* The agent named a call it has not finished (two calls with no id share one): no later update can say which call
     * it means. Both calls close as they stand, as a turn's end closes an open call, rather than either showing the
     * other's result; only this notification's own facts are the newer call's. */
    const ambiguous = earlier !== undefined || ambiguousToolCalls.has(update.toolCallId);
    if (ambiguous) {
      markAmbiguous(update.toolCallId);
    }
    openToolCalls.set(update.toolCallId, {
      toolName: callToolName,
      callId,
      facts,
      tauMcp,
      input,
      inputMessage,
      ...(argumentsPending ? { argumentsPending } : {}),
    });
    if (earlier !== undefined) {
      await closeAsItStands(earlier);
    }
    await append([
      {
        type: 'message.appended',
        message: inputMessage,
      },
    ]);
    /* A call that arrives already finished gets no `tool_call_update`, and a
     * `tool-input` row with no `tool-output` is a part that hangs until the next
     * user message demotes it to an interruption the user never caused. */
    await projectToolResult(update);
    const unfinished = openToolCalls.get(update.toolCallId);
    if (ambiguous && unfinished !== undefined) {
      openToolCalls.delete(update.toolCallId);
      await closeAsItStands(unfinished);
    }
  };

  // oxlint-disable-next-line eslint/complexity -- one branch per `session/update` variant is the point (V13): every variant carries an explicit ruling here, and a `default` would turn the next protocol addition into a silent drop.
  const project = async (update: SessionUpdate): Promise<void> => {
    if (
      sessionPresentation.activity?.status === 'running' &&
      ['agent_message_chunk', 'agent_thought_chunk', 'tool_call', 'tool_call_update'].includes(update.sessionUpdate)
    ) {
      const { activity: _activity, ...rest } = sessionPresentation;
      sessionPresentation = rest;
      const { activity: _grokActivity, ...grokPresentation } = grokState.presentation;
      grokState = { ...grokState, presentation: grokPresentation };
      await publishGrokPresentation();
    }
    switch (update.sessionUpdate) {
      case 'agent_message_chunk':
      case 'agent_thought_chunk': {
        if (update.content.type !== 'text') {
          await publishRichBlock(update.content);
          return;
        }
        const kind = update.sessionUpdate === 'agent_message_chunk' ? 'text' : 'thinking';
        const sourceId = update.messageId ?? 'anonymous';
        const key = `${kind}:${sourceId}`;
        if (pending?.kind !== undefined && pending.kind !== kind) {
          await flushBoundary();
        } else if (pending && pending.sourceId !== sourceId) {
          await flushBoundary();
        }
        const priorBlock = update.messageId === undefined ? pending : assistantBlocks.get(key);
        const block: AssistantBlock = (priorBlock?.endedAt === undefined ? priorBlock : undefined) ?? {
          sourceId,
          kind,
          durableId: messageIdSchema.parse(options.createId()),
          startedAtMs: Date.now(),
          text: '',
          committed: false,
        };
        // Only Codex's pinned adapter owns this extension. Unknown phase values
        // survive transport but never become inferred progress in the UI.
        const phase =
          options.agentId === 'codex' && kind === 'text'
            ? asRecord(asRecord(update._meta)?.['codex'])?.['phase']
            : undefined;
        if (typeof phase === 'string') {
          block.phase = phase;
        }
        const summary =
          options.agentId === 'codex' && kind === 'thinking'
            ? asRecord(asRecord(asRecord(update._meta)?.['codex'])?.['reasoningSummary'])
            : undefined;
        const summaryIndex = summary?.['index'];
        const summaryText = summary?.['text'];
        if (
          typeof summaryIndex === 'number' &&
          Number.isSafeInteger(summaryIndex) &&
          summaryIndex >= 0 &&
          typeof summaryText === 'string' &&
          summaryText !== '' &&
          summaryIndex >= (block.summaryIndex ?? 0)
        ) {
          block.reasoningSummary =
            summaryIndex === block.summaryIndex ? (block.reasoningSummary ?? '') + summaryText : summaryText;
          block.summaryIndex = summaryIndex;
        }
        if (update.messageId !== undefined) {
          assistantBlocks.set(key, block);
        }
        const delta = update.content.text;
        if (block.text === '' || block.endedAt !== undefined) {
          block.endedAt = undefined;
          await turn.publishLive?.({
            type: kind === 'text' ? 'text-start' : 'thinking-start',
            messageId: block.durableId,
            contentIndex: 0,
            ...(kind === 'thinking' ? { timestamp: block.startedAtMs } : {}),
            ...(block.phase === undefined ? {} : { phase: block.phase }),
            ...(block.reasoningSummary === undefined ? {} : { reasoningSummary: block.reasoningSummary }),
          });
        }
        block.text += delta;
        pending = block;
        lastBlock = block;
        await turn.publishLive?.({
          type: kind === 'text' ? 'text-delta' : 'thinking-delta',
          messageId: block.durableId,
          contentIndex: 0,
          delta,
          offset: block.text.length - delta.length,
          ...(block.phase === undefined ? {} : { phase: block.phase }),
          ...(block.reasoningSummary === undefined ? {} : { reasoningSummary: block.reasoningSummary }),
        });
        if (idleFlush) {
          clearTimeout(idleFlush);
        }
        idleFlush = setTimeout(() => {
          idleFlush = undefined;
          enqueue(async () => flushBlock(false, true, pending));
        }, textIdleFlushDelay);
        idleFlush.unref();
        return;
      }

      case 'tool_call': {
        await projectToolCall(update);
        return;
      }
      case 'tool_call_update': {
        await projectToolResult(update);
        return;
      }

      /* The agent's own report about itself. Held, not appended: it is
       * cumulative, so it belongs to the turn rather than to whichever block
       * happened to be open when it arrived. */
      case 'usage_update': {
        reported.context = { used: update.used, size: update.size };
        if (update.cost) {
          /* The vendor's number, its currency and its own label — never
           * converted into a Tau price, and never summed with one (V6). */
          reported.cost = { amount: update.cost.amount, currency: update.cost.currency, reportedBy: options.agentId };
        }
        break;
      }
      case 'plan':
      case 'plan_update':
      case 'plan_removed':
      case 'available_commands_update':
      case 'config_option_update':
      case 'current_mode_update': {
        sessionPresentation = presentationAfter(sessionPresentation, update);
        await publishSessionState();
        return;
      }
      case 'session_info_update': {
        sessionPresentation = presentationAfter(sessionPresentation, update);
        if (typeof update.title === 'string' && update.title !== '') {
          reported.title = update.title;
        }
        await publishSessionState();
        break;
      }
      // No default: the remaining variants are the session's own, handled at the connection.
    }
  };

  return {
    update: (update) => {
      enqueue(async () => {
        if (finalized) {
          return;
        }
        if (update.sessionUpdate === 'tool_call_update' || update.sessionUpdate === 'tool_call') {
          /* A call that reuses an open id must not have its readback paired with the earlier call's decision. */
          if (update.sessionUpdate === 'tool_call' && openToolCalls.has(update.toolCallId)) {
            markAmbiguous(update.toolCallId);
          }
          const decision = permissionDecisions.get(update.toolCallId);
          const terminal = update.status === 'completed' || update.status === 'failed';
          let observation = options.permissionReadback
            ? permissionObservationOf(update._meta?.['tau/permissionPersistence'])
            : undefined;
          // Wire readback belongs only to the negotiated Codex adapter. Native Grok uses the host reader.
          if (observation?.provider !== 'codex') {
            observation = undefined;
          }
          if (decision?.readback && !decision.observed && terminal && !turn.signal.aborted) {
            decision.observed = true;
            try {
              observation = permissionObservationOf(await decision.readback.observe());
              if (observation?.provider !== 'grok') {
                observation = undefined;
              }
            } catch {
              // Optional settings observation must never swallow the provider's actual tool result.
              observation = undefined;
            }
          }
          if (
            !observationStopped() &&
            decision &&
            permissionDecisions.get(update.toolCallId) === decision &&
            observation &&
            terminal &&
            observation.toolCallId === update.toolCallId &&
            observation.optionId === decision.resolution.optionId
          ) {
            permissionDecisions.delete(update.toolCallId);
            await append([
              {
                type: 'message.appended',
                message: {
                  id: messageIdSchema.parse(options.createId()),
                  role: 'assistant',
                  content: [
                    asJson({
                      type: 'provider-permission-observation',
                      interruptId: decision.interruptId,
                      resolution: { ...decision.resolution, observation },
                    }),
                  ],
                  metadata: {
                    tauInternal: {
                      kind: 'provider-permission-observation',
                      origin: 'external',
                      agentId: options.agentId,
                    },
                  },
                },
              },
            ]);
          }
          // The adapter sends a separate terminal readback notification before the ordinary tool result.
          // Consuming it as a completion would discard the real output that follows.
          if (
            options.permissionReadback &&
            update._meta &&
            'tau/permissionPersistence' in update._meta &&
            update.sessionUpdate === 'tool_call_update' &&
            Object.keys(update).every((key) => ['sessionUpdate', 'toolCallId', 'status', '_meta'].includes(key))
          ) {
            return;
          }
          // The extension is parsed above; unvalidated metadata must not survive in ordinary tool facts.
          if (update._meta && 'tau/permissionPersistence' in update._meta) {
            const metadata = Object.fromEntries(
              Object.entries(update._meta).filter(([key]) => key !== 'tau/permissionPersistence'),
            );
            await project({ ...update, _meta: metadata });
          } else {
            await project(update);
          }
          return;
        }
        await project(update);
      });
    },
    grokNotification: (notification) => {
      if (options.agentId !== 'grok' || finalized) {
        return;
      }
      enqueue(async () => {
        const next = grokNotificationAfter(grokState, notification, {
          sessionId: sessionPresentation.sessionId ?? '',
          promptId: options.requestId,
        });
        if (next === grokState) {
          return;
        }
        grokState = next;
        sessionPresentation = { ...sessionPresentation, ...next.presentation };
        if (next.presentation.servedModel !== undefined) {
          reported.model = next.presentation.servedModel;
        }
        await publishGrokPresentation();
      });
    },
    sessionState: (state) => {
      enqueue(async () => {
        sessionPresentation = { ...sessionPresentation, ...state };
        await publishSessionState();
      });
    },
    approve: async (request, readback) => {
      await settleProjection();
      await flushBoundary();
      const payload = asRecord(request.payload);
      const requestedCall = asRecord(payload?.['toolCall']);
      const toolCallId = requestedCall?.['toolCallId'];
      const open = typeof toolCallId === 'string' ? openToolCalls.get(toolCallId) : undefined;
      if (typeof toolCallId === 'string') {
        if (requestedPermissionCalls.has(toolCallId) || ambiguousToolCalls.has(toolCallId)) {
          ambiguousPermissionCalls.add(toolCallId);
        }
        requestedPermissionCalls.add(toolCallId);
        permissionDecisions.delete(toolCallId);
      }
      const decide = async (approval: Parameters<ExternalAgentTurn['approve']>[0]) => {
        const resolution = await turn.approve(approval);
        const permission = providerPermissionSchema.safeParse(payload?.['providerPermission']).data;
        const codexReadback =
          options.permissionReadback === true &&
          resolution.optionId === 'allow_always' &&
          permission?.readback === 'config-layers';
        const grokReadback =
          readback !== undefined &&
          resolution.optionId === 'always-allow' &&
          permission?.readback === 'permission-file';
        if (
          !turn.signal.aborted &&
          !finalized &&
          typeof toolCallId === 'string' &&
          !ambiguousPermissionCalls.has(toolCallId) &&
          resolution.outcome === 'approved' &&
          (codexReadback || grokReadback) &&
          permission.options.some(
            (option) => option.optionId === resolution.optionId && option.requestedScope === 'persistent',
          )
        ) {
          permissionDecisions.set(toolCallId, {
            interruptId: resolution.interruptId,
            resolution: { outcome: resolution.outcome, optionId: resolution.optionId },
            ...(readback ? { readback } : {}),
          });
        }
        return resolution;
      };
      if (!open) {
        return decide(request);
      }
      const title =
        (typeof requestedCall?.['title'] === 'string' && requestedCall['title'] !== ''
          ? requestedCall['title']
          : open.facts.title) ?? open.toolName;
      const safeInput = redactPermissionMetadata(open.input);
      const summary = JSON.stringify(safeInput).slice(0, 500);
      return decide({
        prompt: `Allow ${title}${summary === 'null' ? '' : ` with ${summary}`}?`,
        payload: redactPermissionMetadata(
          asJson({
            ...payload,
            toolCall: { ...open.facts, ...requestedCall, title },
            input: safeInput,
          }),
        ),
      });
    },
    report: (input) => {
      reported.usage = input.usage ?? reported.usage;
      reported.model = grokState.presentation.servedModel ?? input.model ?? reported.model;
      reported.grokUsage = input.grokUsage ?? reported.grokUsage;
      if (input.grokUsage !== undefined) {
        reported.cost = asJson(grokVendorCostOf(input.grokUsage)) ?? undefined;
      }
    },
    get title(): string | undefined {
      return reported.title;
    },
    flush: async () => {
      if (finalized) {
        return;
      }
      await settleProjection();
      if (
        options.agentId === 'grok' &&
        (sessionPresentation.activity !== undefined || sessionPresentation.subagents !== undefined)
      ) {
        const finished = finishGrokPresentation(grokState.presentation);
        const { activity: _activity, ...rest } = sessionPresentation;
        sessionPresentation = { ...rest, ...finished };
        grokState = { ...grokState, presentation: finished };
        await publishGrokPresentation();
      }
      for (const open of openToolCalls.values()) {
        // Preserve undecided media if cancellation or transport loss prevents a terminal result.
        // oxlint-disable-next-line no-await-in-loop -- durable call order is retained.
        await closeAsItStands(open);
      }
      openToolCalls.clear();
      const open = [...assistantBlocks.values()].filter((block) => block.text !== '' && !block.finalCommitted);
      if (pending?.sourceId === 'anonymous' && pending.text !== '') {
        open.push(pending);
      }
      const carrier = lastBlock && open.includes(lastBlock) ? lastBlock : open.at(-1);
      for (const block of open) {
        if (block !== carrier) {
          // oxlint-disable-next-line no-await-in-loop -- message order is the projection contract.
          await flushBlock(false, false, block);
        }
      }
      const carried = carrier !== undefined;
      await flushBlock(true, false, carrier);
      if (
        carried ||
        (reported.usage === undefined &&
          reported.model === undefined &&
          reported.cost === undefined &&
          reported.context === undefined)
      ) {
        finalized = true;
        return;
      }
      /* A turn whose last act was a tool call has no open block to stamp, and
       * the vendor's report is the one fact that has nowhere else to live: an
       * empty assistant message carries it rather than losing it (V6). It
       * renders as the usage footer alone — there is no text to show. */
      await append([
        {
          type: 'message.appended',
          message: {
            id: (finalCarrierId ??= messageIdSchema.parse(options.createId())),
            role: 'assistant',
            content: [],
            metadata: messageMetadata(true),
          },
        },
      ]);
      finalized = true;
    },
  };
};

/**
 * The option id an approval resolution names, or the closest kind that stands in.
 *
 * The decider's own option wins whenever the agent still offers it; the kind
 * fallback is only for a client that answered with an outcome alone. A stale
 * explicit id is cancelled rather than widened.
 *
 * @internal
 * @param options - Options the agent offered.
 * @param resolution - What the decider answered.
 * @returns The option id to send back, or `undefined` to cancel.
 */
export const chooseOption = (
  options: readonly PermissionOption[],
  resolution: { readonly outcome: string; readonly optionId?: string | undefined },
): string | undefined => {
  const pick = (...kinds: ReadonlyArray<PermissionOption['kind']>): string | undefined =>
    kinds.flatMap((kind) => options.filter((option) => option.kind === kind)).at(0)?.optionId;
  const family = resolution.outcome === 'approved' ? 'allow' : 'reject';
  const chosen = options.find((option) => option.optionId === resolution.optionId && option.kind.startsWith(family));
  if (resolution.optionId !== undefined) {
    return chosen?.optionId;
  }
  if (resolution.outcome === 'approved') {
    /* A bare Approve is one turn's consent, never a standing grant: the banner
     * offers Approve/Reject, so `allow_once` is the only option it can mean
     * (review 1-review S4). */
    return pick('allow_once');
  }
  return resolution.outcome === 'denied' ? pick('reject_once') : undefined;
};
