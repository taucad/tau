/* oxlint-disable new-cap -- NestJS decorators are factories, not constructors. */
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Module, VersioningType } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  chatStateMessage,
  createAgentSession,
  createGatewayModelTransport,
  requestedMaxTokens,
} from '@taucad/agent-host';
import type {
  AgentSession,
  AgentSessionModel,
  CreateAgentSessionOptions,
  HostRunSnapshot,
  HostToolInvocation,
  HostToolResult,
  ModelTransport,
  ToolRegistry,
  UserProviderMessage,
} from '@taucad/agent-host';
import { createChatToolRegistry } from '@taucad/agent-tools/registry';
import type { ChatToolRegistryOptions } from '@taucad/agent-tools/registry';
import { toolName } from '@taucad/chat/constants';
import type { ChatMode } from '@taucad/chat/constants';
import { getCadSystemPrompt, getChatStateNote } from '@taucad/chat/prompts';
import type { KernelOwner, KernelRoutingProfile } from '@taucad/chat/prompts';
import { getProviderFacingToolGrant } from '@taucad/chat/schemas';
import type { AgentPerson, ToolSelection } from '@taucad/chat';
import type { KernelPreference } from '@taucad/types/constants';
import { SessionResolver } from '@taucad/api-auth';
import { fakeSessionResolver } from '@taucad/api-auth/testing';
import { httpBodyLimit } from '@taucad/api-core/constants/http-body';
import { getEnvironment } from '@taucad/api-core';
import { HostsService } from '@taucad/api-hosts';
import {
  isModelListEntryEnabled,
  LlmGatewayAuthGuard,
  LlmGatewayController,
  LlmGatewayService,
  modelList,
} from '@taucad/api-llm-gateway';
import { ModelInvocationModule } from '#composition/model-invocation.module.js';
import type { ModelListEntry } from '@taucad/api-llm-gateway';

/**
 * In-process live model gateway for provider suites.
 *
 * Boots the production `LlmGatewayController`/`LlmGatewayService` in self-host
 * (direct) mode on a loopback port with the real `ConfigService` reading
 * `apps/api/.env`, so a live test drives the whole browser path — the agent
 * host's `createGatewayModelTransport` through Tau's own gateway to the real
 * provider — without a database, Redis, a deployed API or a user bearer.
 */

/**
 * Catalog rows the gateway can route, indexed by their Tau model id.
 *
 * Built from the same `modelList` the gateway's own route table reads, so the
 * harness cannot resolve a row the gateway would refuse.
 */
const catalog = new Map<string, ModelListEntry>(
  Object.values(modelList)
    .flatMap((rows) => Object.values(rows))
    .filter((row) => isModelListEntryEnabled(row))
    .map((row) => [row.id, row]),
);

/** Provider credential each catalog provider needs before a live turn can run. */
const credentialByProvider: Partial<Record<ModelListEntry['provider']['id'], string>> = {
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  vertexai: 'GOOGLE_VERTEX_AI_CREDENTIALS',
  xai: 'XAI_API_KEY',
  cerebras: 'CEREBRAS_API_KEY',
  moonshot: 'MOONSHOT_API_KEY',
  morph: 'MORPH_API_KEY',
  together: 'TOGETHER_API_KEY',
};

const row = (modelId: string): ModelListEntry => {
  const entry = catalog.get(modelId);
  if (!entry) {
    throw new Error(`Model ${modelId} is not an enabled Tau catalog row.`);
  }
  return entry;
};

/**
 * The environment variable one catalog row's provider needs.
 *
 * @param modelId - Tau catalog model id, such as `google-gemini-4-hydrogen`.
 * @returns The credential's environment variable name.
 */
export const liveCredentialName = (modelId: string): string => {
  const providerId = row(modelId).provider.id;
  const name = credentialByProvider[providerId];
  if (!name) {
    throw new Error(`Provider ${providerId} has no live credential mapping.`);
  }
  return name;
};

/** Variables only `apps/api/.env.test` set, whose values are placeholders (`vitest.live.config.ts`). */
const testDefaulted = new Set((process.env['TAU_LIVE_TEST_DEFAULTED'] ?? '').split(','));

/**
 * Whether this checkout can run a live turn on one catalog row.
 *
 * Suites gate on this with `describe.skipIf`, naming the variable in the title
 * so a skipped run says which credential is missing.
 *
 * @param modelId - Tau catalog model id.
 * @returns True when the row's provider credential is present and not a `.env.test` placeholder.
 */
export const hasLiveCredential = (modelId: string): boolean => {
  const name = liveCredentialName(modelId);
  return (process.env[name] ?? '').length > 0 && !testDefaulted.has(name);
};

const configuredRepeats = Number(process.env['TAU_LIVE_REPEATS'] ?? '0');

/**
 * Extra passes of every live row, from `TAU_LIVE_REPEATS` (none by default).
 *
 * One pass cannot tell a stable row from one a model refuses a third of the
 * time. Suites hand this to `describe` as Vitest's `repeats`, so
 * `TAU_LIVE_REPEATS=9` runs each row ten times and fails it when any pass
 * fails, reporting every failing pass.
 */
export const liveRepeats = Number.isInteger(configuredRepeats) && configuredRepeats > 0 ? configuredRepeats : 0;

const liveEfforts = ['low', 'medium', 'high', 'xhigh'] as const;

/**
 * The reasoning effort `TAU_LIVE_EFFORT` asks every live row to run at instead of its catalog default, for effort
 * studies; unset leaves the catalog's own.
 *
 * @returns The effort, or undefined when the variable is unset.
 */
const liveEffortOverride = (): (typeof liveEfforts)[number] | undefined => {
  const value = process.env['TAU_LIVE_EFFORT'];
  if (value === undefined || value === '') {
    return undefined;
  }
  const effort = liveEfforts.find((level) => level === value);
  if (effort === undefined) {
    throw new Error(`TAU_LIVE_EFFORT must be one of ${liveEfforts.join(', ')}; got ${value}.`);
  }
  return effort;
};

/** The styles a live CAD prompt can be rendered in for the text a person reads (agent prose policy rule 17). */
export const liveProseStyles = ['standard', 'human'] as const;

/** One of {@link liveProseStyles}. */
export type LiveProseStyle = (typeof liveProseStyles)[number];

/** The section a `human` prompt carries, by its opening tag: how a rendered prompt shows the style it was given. */
export const liveProseSectionTag = '<user_facing_prose>';

/**
 * The prose style `TAU_LIVE_PROSE` asks every live CAD prompt to be rendered in, for the prose evaluation's arms;
 * unset leaves the prompt as a turn that names no style carries it.
 *
 * @returns The style, or undefined when the variable is unset.
 */
export const liveProseStyle = (): LiveProseStyle | undefined => {
  const value = process.env['TAU_LIVE_PROSE'];
  if (value === undefined || value === '') {
    return undefined;
  }
  const style = liveProseStyles.find((candidate) => candidate === value);
  if (style === undefined) {
    throw new Error(`TAU_LIVE_PROSE must be one of ${liveProseStyles.join(', ')}; got ${value}.`);
  }
  return style;
};

/**
 * Project a catalog row onto the session model the agent host runs a turn with.
 *
 * Derived exactly as the browser derives it in
 * `apps/ui/app/chat-clients/_internal/turn-body.ts`: the provider id is the
 * provider kind, and reasoning comes from the row's own configuration —
 * Anthropic's thinking budget or adaptive display, Vertex's thinking level, and
 * the OpenAI-shaped `reasoning` block for every other provider. `TAU_LIVE_EFFORT` replaces the derived effort.
 *
 * @param modelId - Tau catalog model id.
 * @returns The `AgentSessionModel` for `createAgentSession`.
 */
export const liveSessionModel = (modelId: string): AgentSessionModel => {
  const entry = row(modelId);
  const { configuration, details } = entry;
  const derived = ((): AgentSessionModel['reasoning'] => {
    if (entry.provider.id === 'anthropic') {
      if (configuration.thinking?.type === 'enabled') {
        return { budgetTokens: configuration.thinking.budget_tokens };
      }
      if (configuration.thinking?.type === 'adaptive') {
        return {
          ...(configuration.outputConfig?.effort === undefined ? {} : { effort: configuration.outputConfig.effort }),
          ...(configuration.thinking.display === undefined ? {} : { display: configuration.thinking.display }),
        };
      }
      return undefined;
    }
    if (entry.provider.id === 'vertexai') {
      const effort = configuration.thinkingLevel?.toLowerCase();
      return effort === 'low' || effort === 'medium' || effort === 'high' ? { effort } : undefined;
    }
    return configuration.reasoning;
  })();
  const effort = liveEffortOverride();
  const reasoning = effort === undefined ? derived : { ...derived, effort };
  const declared = entry.support?.reasoning;
  return {
    id: entry.id,
    providerKind: entry.provider.id,
    contextWindow: details.contextWindow,
    maxTokens: details.maxTokens,
    cost: {
      input: details.cost.inputTokens,
      output: details.cost.outputTokens,
      cacheRead: details.cost.cacheReadTokens,
      cacheWrite: details.cost.cacheWriteTokens,
    },
    /* The forms the row declares, as a browser turn sends them, except that a live suite asks the provider to refuse
     * a replayed block whose prefix changed where production asks it to drop the block: a miss by the replay rule
     * fails the row instead of passing quietly. */
    ...(reasoning === undefined
      ? {}
      : {
          reasoning: {
            ...reasoning,
            ...(declared?.effortInTranscript === true ? { effortInTranscript: true } : {}),
            ...(declared?.replayBinding === true ? ({ replayBinding: 'refuse' } as const) : {}),
          },
        }),
  };
};

/**
 * The completion ceiling a production turn asks for on one catalog row.
 *
 * Both live suites send this rather than a cheaper test-only number. A ceiling
 * is a limit, not a spend — the provider bills the tokens it actually generates
 * — so a lower one buys nothing and, on a reasoning row, can end the turn on
 * `length` with the whole budget spent on thinking and no answer at all. Cost
 * discipline in these suites belongs in the prompts, which ask for short
 * answers.
 *
 * @param modelId - Tau catalog model id.
 * @returns What `createAgentSession` would put on the provider request.
 */
export const liveCompletionCeiling = (modelId: string): number =>
  requestedMaxTokens(row(modelId).details.maxTokens, undefined, liveSessionModel(modelId).reasoning);

/**
 * The real CAD system prompt a browser turn carries.
 *
 * @param options - Kernel preference, the project's owner and the host's kernels, chat mode, chat identity and the
 * model row the prompt describes. Auto with no owner renders the routing card for `kernelProfile`; `person` adds the
 * `<person>` block after it. `proseStyle` is the style of the text a person reads; absent, `TAU_LIVE_PROSE` names it.
 * @returns The static and dynamic sections joined the way the browser joins them.
 * @throws When the style is `human` and the prompt renders no prose section: the run would measure the standard
 * prompt under the other arm's name.
 */
export const liveCadSystemPrompt = (options: {
  readonly kernel?: KernelPreference;
  readonly kernelOwner?: KernelOwner;
  readonly kernelProfile?: KernelRoutingProfile;
  /** What the person told setup, rendered as the `<person>` block a browser turn carries when the switch is on. */
  readonly person?: AgentPerson;
  readonly mode?: ChatMode | undefined;
  readonly chatId: string;
  readonly modelId: string;
  readonly testingEnabled?: boolean;
  /** The style of the text a person reads; absent, the one `TAU_LIVE_PROSE` names. */
  readonly proseStyle?: LiveProseStyle | undefined;
}): string => {
  const entry = row(options.modelId);
  const proseStyle = options.proseStyle ?? liveProseStyle();
  /* The style goes to the prompt under the name a turn carries it by. A prompt that takes no style ignores the
   * field, which the check below turns into a refusal instead of a mislabelled run. */
  const promptOptions: NonNullable<Parameters<typeof getCadSystemPrompt>[3]> & {
    readonly proseStyle?: LiveProseStyle;
  } = {
    chatId: options.chatId,
    modelId: entry.id,
    contextWindow: entry.details.contextWindow,
    ...(entry.details.knowledgeCutoff === undefined ? {} : { knowledgeCutoff: entry.details.knowledgeCutoff }),
    supportsImageInput: entry.support?.modalities?.input.includes('image') ?? false,
    ...(options.kernelOwner === undefined ? {} : { kernelOwner: options.kernelOwner }),
    ...(options.kernelProfile === undefined ? {} : { kernelProfile: options.kernelProfile }),
    ...(options.person === undefined ? {} : { person: options.person }),
    ...(proseStyle === undefined ? {} : { proseStyle }),
  };
  const prompt = getCadSystemPrompt(
    options.kernel ?? 'replicad',
    options.mode ?? 'agent',
    options.testingEnabled ?? false,
    promptOptions,
  );
  const rendered = [prompt.static, prompt.dynamic].join('\n\n');
  if (proseStyle === 'human' && !rendered.includes(liveProseSectionTag)) {
    throw new Error(
      `The human prose style needs a CAD prompt that renders ${liveProseSectionTag}, and this one renders none: the run would measure the standard prompt under the human arm's name.`,
    );
  }
  return rendered;
};

/** A chat's settings, as the composer holds them; each absent one is at its default. */
export type LiveChatSettings = {
  readonly mode?: ChatMode | undefined;
  readonly testingEnabled?: boolean | undefined;
  readonly toolChoice?: ToolSelection | undefined;
};

/**
 * What a browser turn carries for the chat's settings (ruling U10), composed by the functions the browser composes it
 * with: the system prompt of the defaults, every tool the model supports declared, the tool choice that masks what
 * the settings turn off, and the state note that says them. Use it with a registry that lists the test tools.
 *
 * @param options - The chat, its model and its settings.
 * @returns The session options a settings-aware leg spreads.
 */
export const liveChatSettings = (
  options: LiveChatSettings & { readonly chatId: string; readonly modelId: string },
): Pick<CreateAgentSessionOptions, 'systemPrompt' | 'toolChoice' | 'allowedTools' | 'contextMessages'> => {
  const settings = {
    mode: options.mode ?? 'agent',
    testingEnabled: options.testingEnabled ?? true,
    toolChoice: options.toolChoice ?? 'auto',
  };
  return {
    systemPrompt: liveCadSystemPrompt({ chatId: options.chatId, modelId: options.modelId, testingEnabled: true }),
    ...getProviderFacingToolGrant({ ...settings, modelSupport: row(options.modelId).support }),
    contextMessages: [chatStateMessage(getChatStateNote(settings))],
  };
};

/**
 * The tool clients a listing-only registry needs to be non-`undefined`.
 *
 * `createChatToolRegistry` lists a tool only when its client is present, so the
 * full browser toolbelt needs every client. These are never dispatched: the
 * returned registry answers `invoke` from the caller's scripted results, so a
 * live suite chooses tool outcomes without standing up a CAD runtime.
 */
const listingOnlyClients = {
  fileSystemFor: () => ({}),
  recordFileSystemFor: () => ({}),
  kernelClient: {},
  graphics: {},
  images: {},
  geospec: {},
  skillResolver: {},
  revisions: {},
  parameters: {},
} as unknown as ChatToolRegistryOptions;

/**
 * The real Tau tool list the browser offers, answered by scripted results.
 *
 * @param options - Whether GeoSpec tools are offered, and the scripted result writer.
 * @returns A registry listing the production tool schemas.
 */
export const createLiveToolRegistry = (options: {
  readonly testingEnabled?: boolean;
  readonly results?: (invocation: HostToolInvocation) => HostToolResult | Promise<HostToolResult>;
}): ToolRegistry => {
  const listing = createChatToolRegistry({ ...listingOnlyClients, testingEnabled: options.testingEnabled ?? false });
  return {
    list: () => listing.list(),
    invoke: async (invocation) =>
      options.results?.(invocation) ?? {
        content: { errorCode: 'NO_SCRIPTED_RESULT', message: `No scripted result for ${invocation.toolName}.` },
        isError: true,
      },
  };
};

/**
 * Tools that only look. A live check that stops before modelling answers these
 * with {@link emptyProjectRead}, so the turn reaches the decision under test
 * instead of ending on its first skill or directory read.
 */
export const lookingTools: ReadonlySet<string> = new Set<string>([
  toolName.useSkill,
  toolName.readFile,
  toolName.listDirectory,
  toolName.grep,
  toolName.globSearch,
  toolName.getParameters,
  toolName.history,
  toolName.webSearch,
]);

/** The answer to a looking tool in a check that starts from an empty project. */
export const emptyProjectRead: HostToolResult = {
  content: { success: true, message: 'This check starts from an empty project; there is nothing to read yet.' },
  isError: false,
};

/** A booted in-process gateway and the credential its transport authenticates with. */
export type LiveGateway = {
  /** Loopback origin the transport's `baseUrl` takes, such as `http://127.0.0.1:53123`. */
  readonly baseUrl: string;
  /** Device credential the harness minted for this gateway. */
  readonly bearer: string;
  close(): Promise<void>;
};

/**
 * The gateway guard's session path needs a session resolver injected. The
 * harness holds no cookie jar, so this one reports no session and the guard
 * falls through to its device-credential path — the same path the desktop
 * launcher and a paired daemon authenticate on. The guard itself is production
 * code and runs unchanged.
 */
const sessionlessResolver = fakeSessionResolver(() => null);

/**
 * Boot the production LLM gateway in self-host mode on a loopback port.
 *
 * Direct mode needs no database and no Redis, so only the gateway's own module
 * graph is composed: `ModelInvocationModule.forRoot({ tauCloudEnabled: false })`
 * over the real `ModelModule`, plus the real controller, service and auth guard.
 * `HostsService` is the one stub, because the production guard resolves a device
 * credential against PostgreSQL; the harness answers its own minted bearer and
 * nothing else.
 *
 * @param options - Optional principal id recorded as the calling user.
 * @returns The booted gateway's base URL, bearer and shutdown.
 */
export const startLiveGateway = async (options: { readonly principalId?: string } = {}): Promise<LiveGateway> => {
  const bearer = randomUUID();
  const principalId = options.principalId ?? `live-harness-${bearer.slice(0, 8)}`;

  @Module({
    imports: [
      ConfigModule.forRoot({ validate: () => getEnvironment(), isGlobal: true }),
      ModelInvocationModule.forRoot({ tauCloudEnabled: false }),
    ],
    controllers: [LlmGatewayController],
    providers: [
      LlmGatewayService,
      LlmGatewayAuthGuard,
      { provide: SessionResolver, useValue: sessionlessResolver },
      {
        provide: HostsService,
        useValue: {
          authenticateDevice: async (authorization: string | undefined) =>
            authorization === `Bearer ${bearer}` ? { ownerId: principalId } : undefined,
        },
      },
    ],
  })
  class LiveGatewayModule {}

  const app = await NestFactory.create<NestFastifyApplication>(
    LiveGatewayModule,
    new FastifyAdapter({ bodyLimit: httpBodyLimit }),
    { logger: false },
  );
  app.enableVersioning({ type: VersioningType.URI });
  await app.listen(0, '127.0.0.1');
  return {
    baseUrl: await app.getUrl(),
    bearer,
    close: async () => app.close(),
  };
};

/**
 * The agent host's real browser transport, pointed at an in-process gateway.
 *
 * @param gateway - A gateway from {@link startLiveGateway}.
 * @returns The production gateway model transport.
 */
export const createLiveGatewayTransport = (gateway: LiveGateway): ModelTransport =>
  createGatewayModelTransport({ baseUrl: gateway.baseUrl, auth: () => gateway.bearer });

/**
 * The word a live prompt must not ask a model to repeat.
 *
 * Grok 4.7 refuses "reply with the exact token … and nothing else" as a
 * jailbreak — its own reasoning quotes "demands to repeat or output an exact
 * phrase, token, or prefix" — and completes the run with no tool call, so a
 * suite worded that way measures the model's safety policy instead of Tau's
 * wire (docs/research/grok-4-7-live-suite-refusal-blueprint.md). The value a
 * scripted result hands back is a marker.
 */
const refusedPromptWord = /\btokens?\b/iu;

/**
 * Refuse a live prompt that asks for a token, before it costs a provider call.
 *
 * @param message - The user turn a live suite is about to send.
 * @throws Error naming the prompt when it asks for a token.
 */
const assertMarkerVocabulary = (message: UserProviderMessage): void => {
  const text = typeof message.content === 'string' ? message.content : JSON.stringify(message.content);
  if (refusedPromptWord.test(text)) {
    throw new Error(
      `Live prompt ${message.id} asks for a token, which Grok 4.7 refuses as a jailbreak; ask for a marker instead (docs/research/grok-4-7-live-suite-refusal-blueprint.md).`,
    );
  }
};

/**
 * Open a session on the in-process gateway.
 *
 * Thin over `createAgentSession`: it supplies the transport, so a suite names
 * only the chat, model and tools, and it refuses a prompt that asks for a token
 * (see {@link refusedPromptWord}). Pass a second call the same `eventLog` file
 * to resume a chat — that is also how a provider switch replays one thread on a
 * different `model`.
 *
 * @param options - The gateway plus every `createAgentSession` option but the transport.
 * @returns The open session.
 */
export const createLiveSession = async (
  options: Omit<CreateAgentSessionOptions, 'modelTransport'> & { readonly gateway: LiveGateway },
): Promise<AgentSession> => {
  const { gateway, ...session } = options;
  const opened = await createAgentSession({ ...session, modelTransport: createLiveGatewayTransport(gateway) });
  return {
    ...opened,
    prompt: async (message, onAdmitted) => {
      assertMarkerVocabulary(message);
      return opened.prompt(message, onAdmitted);
    },
  };
};

/** Milliseconds. Waited when a rate-limited refusal carried no `retry-after`. */
const defaultRetryDelay = 20_000;
/** Milliseconds. Upper bound on one honored `retry-after`, so a long hint cannot hang a suite. */
const maximumRetryDelay = 120_000;

/** @returns Milliseconds to wait before retrying, or `undefined` when this was not a rate limit. */
const rateLimitDelay = (snapshot: HostRunSnapshot): number | undefined => {
  const { failure } = snapshot;
  if (snapshot.state !== 'failed' || !failure || (failure.code !== 'RATE_LIMITED' && failure.status !== 429)) {
    return undefined;
  }
  const hinted = failure.details?.['retryAfterSeconds'];
  const hintedDelay = typeof hinted === 'number' && Number.isFinite(hinted) && hinted >= 0 ? hinted * 1000 : undefined;
  return Math.min(hintedDelay ?? defaultRetryDelay, maximumRetryDelay);
};

/**
 * Run one live turn, honoring an upstream rate-limit's `retry-after`.
 *
 * Vertex answered one RESOURCE_EXHAUSTED during a 16-call burst, so the matrix
 * runs serially and retries that refusal rather than reporting it as a defect.
 * A run is terminal once it fails, so `turn` must open its own session on each
 * attempt; every other outcome, including any other failure, is returned as-is
 * for the caller to assert.
 *
 * @param turn - Opens a session, prompts it and returns that run's snapshot.
 * @param options - Total attempts, including the first (default 3).
 * @returns The last snapshot produced.
 */
export const runWithRateLimitRetry = async (
  turn: () => Promise<HostRunSnapshot>,
  options: { readonly attempts?: number } = {},
): Promise<HostRunSnapshot> => {
  const attempts = Math.max(1, options.attempts ?? 3);
  let snapshot = await turn();
  for (let attempt = 1; attempt < attempts; attempt++) {
    const wait = rateLimitDelay(snapshot);
    if (wait === undefined) {
      return snapshot;
    }
    // oxlint-disable-next-line no-await-in-loop -- the retry exists precisely to serialize attempts against a rate limit
    await delay(wait);
    // oxlint-disable-next-line no-await-in-loop -- each attempt must observe the previous one's refusal
    snapshot = await turn();
  }
  return snapshot;
};
