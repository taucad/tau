/* oxlint-disable max-params, no-await-in-loop, no-eval, no-restricted-imports, tau-lint/no-bare-time-identifier, typescript/consistent-type-definitions, typescript/no-restricted-types -- Vitest command callbacks add their context parameter to the explicit external-target contract, and config-time modules cannot use test aliases. `no-eval` is the external-target contract itself: `evaluateTarget`, `evaluateTargetLocator` and `waitForTarget` take a function SOURCE across the browser↔node command boundary — nothing else survives that serialization — and the page reconstitutes it. The sources are spec literals, never page-derived input. */
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import type { ChildProcess } from 'node:child_process';
import { mkdir, open, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import type { Server } from 'node:http';
import { release } from 'node:os';
import { isAbsolute, resolve } from 'node:path';
import { promisify } from 'node:util';
import { gunzipSync } from 'node:zlib';
import type { BrowserCommand, BrowserCommandContext } from 'vitest/node';
import { captureChatLogs, chatLogDestination, writeChatLog } from '@taucad/formal/capture';
import { localDatabaseName } from '@taucad/utils/worktree-database';
import type {
  AgentHostGatewayFixtureOptions,
  ProjectionImportWork,
  TargetClickOptions,
  TargetCookie,
  TargetDiagnostics,
  TargetGithubAuthorization,
  TargetGithubIdentity,
  TargetLinkedGithub,
  TargetLinkedGithubState,
  TargetMouseOptions,
  TargetReadOptions,
  TargetRequestFailure,
  TargetState,
  TargetSurface,
  TargetTauBillingOperation,
  TargetTauTestAccount,
  TargetViewport,
  TargetWebGpuProfile,
  TargetWebGpuQualificationReport,
  TargetWorker,
  TargetWorkerFlowEvidence,
} from './external-target.ts';
import { maskAutomationFromAnalytics } from './analytics-bot-mask.ts';
import { testBaseURL } from './base-url.ts';
import { classifyWebGpuAdapter, webGpuLaunchArguments } from './webgpu-profile.ts';
import { styleRecalcTraceCategories, summarizeStyleRecalc } from './style-recalc-trace.ts';
import type { StyleRecalcSummary, StyleTraceEvent } from './style-recalc-trace.ts';
import { listTauServeChats, readTauServeFile, startTauServeFixture } from './tau-serve-fixture.ts';
import type { TauServeFixture, TauServeFixtureOptions } from './tau-serve-fixture.ts';
import {
  validateProjectionFixtureBytes,
  generateProjectionDirectory,
  validateProjectionDirectory,
} from './projection-fixture-validation.ts';
import type { ProjectionFixtureProof, ProjectionDirectoryReceipt } from './projection-fixture-validation.ts';
import { browserHostScript, createGatewayScriptWalk } from './agent-host-gateway-script.ts';
import { completeGithubAuthorization } from './github-identity.ts';
import { flagStateInitScript, flagStateVariable, resolveFlagState } from './flag-state.ts';
import type { FlagStateName } from './flag-state.ts';
import { startLinkedGithubFixture } from './linked-github-fixture.ts';
import { startCloudRepositoryStandIn } from './cloud-repository-stand-in.ts';
import type { CloudRepositoryStandIn } from './cloud-repository-stand-in.ts';
import {
  cloudLoadTierVariable,
  cloudStandInBody,
  consentCookieName,
  cloudStandInPaths,
  fileManagerWorkerPath,
} from './cloud-stand-ins.ts';
import type {
  CloudRequestCounts,
  CloudRequestName,
  CloudStandInDelays,
  CloudStandInEndpoint,
  CloudStandInFailures,
  CloudRepositoryRecord,
  CloudRepositoryServed,
} from './cloud-stand-ins.ts';
import type { LinkedGithubFixture } from './linked-github-fixture.ts';
import type { GatewayScriptTurn, GatewayScriptWalk, GatewayTurnCount } from './agent-host-gateway-script.ts';

type ProviderContext = BrowserCommandContext['context'];
type TargetPage = Awaited<ReturnType<ProviderContext['newPage']>>;
type CdpSession = Awaited<ReturnType<ProviderContext['newCDPSession']>>;

/** Refusal the agent-host gateway fixture answers with while it is armed. */
type AgentHostGatewayFailure = {
  readonly status: number;
  readonly message: string;
  /**
   * The wire error type, which is what decides the run's coded failure.
   *
   * Tau's own gateway refuses with one of `gatewayErrorCodes` here, and
   * `gatewayErrorCode` maps anything else — an upstream provider's own
   * `api_error`, for one — to `UNKNOWN_GATEWAY_ERROR`, which
   * `isResumableRunFailure` rejects. So the default refusal is one the turn
   * cannot continue from and *Try again* rewinds; a row that means to exercise
   * a *resumable* refusal (I1: one run, two attempts) has to name a code the
   * host can continue, exactly as the gateway would.
   */
  readonly type?: string;
};

/** Where a gateway request is parked, and which turn it belongs to. */
type AgentHostGatewayGate = {
  /** `request` parks before any byte is answered; `stream` parks mid-response. */
  readonly kind: 'request' | 'stream';
  /** The user text of the turn this request asks for. */
  readonly turn: string;
};

type ParkedGate = AgentHostGatewayGate & { readonly release: () => void };

/** What the fixture is holding and what it has been asked, right now. */
export type AgentHostGatewayState = {
  /** Bounded actual SSE writes, for correlating held provider output with channel delivery. */
  readonly emitted: ReadonlyArray<{
    readonly request: number;
    readonly turn: string;
    readonly event: string;
    readonly at: number;
    readonly text?: string;
  }>;
  /** Every request parked at a gate, oldest first. Its length is the pending count. */
  readonly parked: readonly AgentHostGatewayGate[];
  /** Per-turn provider-call counts, in the order the turns were first asked. */
  readonly turns: readonly GatewayTurnCount[];
};

type Session = {
  geospecFault?: TargetDiagnostics['geospecFault'];
  geospecWasm?: Promise<TargetDiagnostics['geospecWasm']>;
  readonly agentHostApiRequests: string[];
  readonly agentHostGatewayRequests: unknown[];
  readonly consoleMessages: Array<{
    readonly text: string;
    readonly type: string;
    /** The source the message names: the script that logged it, or the resource a network error is about. */
    readonly url?: string;
  }>;
  readonly context: ProviderContext;
  /** The DevTools session of each page whose CPU profile `uiCpuProfile` is recording. */
  readonly cpuProfiles: Map<
    TargetSurface,
    {
      readonly cdp: CdpSession;
      readonly navigationStartSeconds: number;
      readonly stopWorkers?: (path: string) => Promise<void>;
      readonly snapshotWorkers?: (path: string) => Promise<void>;
    }
  >;
  readonly pageErrors: string[];
  /** The DevTools session and collected events of each page whose style recalculations `uiStyleRecalcTrace` records. */
  readonly styleRecalcTraces: Map<TargetSurface, { readonly cdp: CdpSession; readonly events: StyleTraceEvent[] }>;
  /** Requests the page made that failed or answered 4xx/5xx, as `observePage` saw them. */
  readonly requestFailures: TargetRequestFailure[];
  readonly posthogEvents: Array<{ readonly event: string; readonly decoded: string }>;
  readonly posthogRequests: string[];
  readonly primary: TargetPage;
  readonly workerIds: WeakMap<object, string>;
  nextWorkerId: number;
  readonly agentHostGatewayGates: ParkedGate[];
  readonly agentHostGatewayEmitted: Array<AgentHostGatewayState['emitted'][number]>;
  agentHostGatewayFailure?: AgentHostGatewayFailure | undefined;
  /** Armed by `uiHoldNextAgentHostGatewayRequest`; consumed by the next request. */
  agentHostGatewayRequestHold?: boolean;
  agentHostGatewayServer?: Server;
  agentHostGatewayWalk?: GatewayScriptWalk;
  /** The GitHub-linked project's far side, while a spec has one (R15). */
  linkedGithub?: LinkedGithubFixture;
  /** The stand-in project's Tau Cloud repository, while a spec serves one (WP10). */
  cloudRepository?: CloudRepositoryStandIn;
  /** The stand-in API serving the model catalog on the API origin, while a spec has one. */
  modelCatalogApi?: Server;
  /** What `uiSetTargetOffline` last said, so a routed fixture answers offline too. */
  offline?: boolean;
  secondary?: TargetPage;
  /** The context of a secondary page opened with its own storage (`uiOpenIsolatedSecondaryTarget`), closed with it. */
  secondaryContext?: ProviderContext;
  testUserEmail?: string;
  tracing: boolean;
};

const sessions = new Map<string, Session>();

/** The cloud-build tier's stand-in API for one target context: how long each answer is held, and what was asked. */
type CloudStandIns = {
  delays: CloudStandInDelays;
  /** The HTTP status each endpoint answers with instead of its body, for the requests that arrive from now on. */
  failures: CloudStandInFailures;
  readonly counts: Record<CloudRequestName, number>;
  /** The answers parked by a `'held'` delay, each given when the spec releases its endpoint. */
  readonly parked: Array<{ readonly endpoint: CloudStandInEndpoint; readonly release: (answer: boolean) => void }>;
};
const cloudStandIns = new WeakMap<ProviderContext, CloudStandIns>();
const observedDownloads = new WeakMap<
  TargetPage,
  Array<Promise<{ readonly base64: string; readonly suggestedFilename: string } | Error>>
>();

const hostFixtureProcesses = new Map<string, ChildProcess>();
const outputRoot = resolve(
  import.meta.dirname,
  '../../../..',
  'out/test-results/vitest-browser/apps/ui-e2e/test-output',
);

const tauApiUrl = process.env['TAU_E2E_API_URL'] ?? 'http://localhost:4000';
const execFileAsync = promisify(execFile);

const assertTauTestEmail = (email: string): void => {
  if (!/^[a-z0-9._@-]+$/u.test(email)) {
    throw new Error('UI E2E test-account email contains unsupported characters.');
  }
};

const queryTauDatabase = async (statement: string): Promise<string> => {
  const result = await execFileAsync(
    'docker',
    [
      'exec',
      'tau-postgres',
      'psql',
      '-At',
      '-v',
      'ON_ERROR_STOP=1',
      '-U',
      'dev_user',
      '-d',
      localDatabaseName(),
      '-c',
      statement,
    ],
    { encoding: 'utf8' },
  );
  return result.stdout.trim();
};

const executeTauDatabase = async (statement: string): Promise<void> => {
  await queryTauDatabase(statement);
};

const runDevelopmentBillingAccount = async (
  action: 'close' | 'fund',
  email: string,
  creditAtoms?: string,
): Promise<void> => {
  await execFileAsync(
    process.execPath,
    [
      '--env-file-if-exists=apps/api/.env',
      '--import',
      '@oxc-node/core/register',
      'apps/api/app/testing/development-billing-account.ts',
      action,
      '--email',
      email,
      ...(creditAtoms === undefined ? [] : ['--atoms', creditAtoms]),
    ],
    {
      cwd: resolve(import.meta.dirname, '../../../..'),
      encoding: 'utf8',
      // eslint-disable-next-line @typescript-eslint/naming-convention -- process environment contract
      env: { ...process.env, BILLING_ENVIRONMENT: 'development' },
    },
  );
};

const deleteTauTestUser = async (email: string): Promise<void> => {
  assertTauTestEmail(email);
  const statement = `DELETE FROM "user" WHERE email = '${email}';`;
  try {
    await executeTauDatabase(statement);
  } catch (error) {
    /* `billing.require_financial_closure` rejects the delete while a funded
     * owner binding is retained; run the development closure first, as the
     * desktop-e2e seeder does. */
    if (!String(error).includes('financial closure must precede auth deletion')) {
      throw error;
    }
    await runDevelopmentBillingAccount('close', email);
    await executeTauDatabase(statement);
  }
};

const sessionFor = (commandContext: BrowserCommandContext): Session => {
  const session = sessions.get(commandContext.sessionId);
  if (!session) {
    throw new Error('UI E2E target session is not open.');
  }
  return session;
};

const pageFor = (session: Session, surface: TargetSurface = 'primary'): TargetPage => {
  if (surface === 'primary') {
    return session.primary;
  }
  if (!session.secondary) {
    throw new Error('UI E2E secondary target page is not open.');
  }
  return session.secondary;
};

const observePage = (session: Session, page: TargetPage): void => {
  page.on('console', (message) =>
    session.consoleMessages.push({
      text: message.text(),
      type: message.type(),
      ...(message.location().url ? { url: message.location().url } : {}),
    }),
  );
  page.on('pageerror', (error) => session.pageErrors.push(error.message));
  page.on('requestfailed', (request) =>
    session.requestFailures.push({
      url: request.url(),
      resourceType: request.resourceType(),
      failure: request.failure()?.errorText ?? 'failed',
    }),
  );
  page.on('response', (response) => {
    if (response.status() >= 400) {
      session.requestFailures.push({
        url: response.url(),
        resourceType: response.request().resourceType(),
        failure: `HTTP ${String(response.status())}`,
      });
    }
  });
};

/** Close an HTTP server and every connection it still holds. */
const closeServer = async (server: Server): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    });
    server.closeAllConnections();
  });

const disposeSession = async (session: Session): Promise<void> => {
  const errors: unknown[] = [];
  /* A held stand-in answer is let go unanswered, so no route handler outlives its context. */
  for (const parked of cloudStandIns.get(session.context)?.parked.splice(0) ?? []) {
    parked.release(false);
  }
  for (const gate of session.agentHostGatewayGates.splice(0)) {
    gate.release();
  }
  if (session.agentHostGatewayServer) {
    const server = session.agentHostGatewayServer;
    session.agentHostGatewayServer = undefined;
    try {
      await closeServer(server);
    } catch (error) {
      errors.push(error);
    }
  }
  if (session.modelCatalogApi) {
    const api = session.modelCatalogApi;
    session.modelCatalogApi = undefined;
    try {
      await closeServer(api);
    } catch (error) {
      errors.push(error);
    }
  }
  if (session.testUserEmail) {
    try {
      await deleteTauTestUser(session.testUserEmail);
    } catch (error) {
      errors.push(error);
    }
  }
  if (session.linkedGithub) {
    const fixture = session.linkedGithub;
    session.linkedGithub = undefined;
    try {
      await fixture.dispose();
    } catch (error) {
      errors.push(error);
    }
  }
  if (session.cloudRepository) {
    const repository = session.cloudRepository;
    session.cloudRepository = undefined;
    try {
      await repository.dispose();
    } catch (error) {
      errors.push(error);
    }
  }
  if (session.tracing) {
    try {
      await session.context.tracing.stop();
    } catch (error) {
      errors.push(error);
    }
    session.tracing = false;
  }
  if (session.secondaryContext) {
    const isolated = session.secondaryContext;
    session.secondaryContext = undefined;
    try {
      await isolated.close();
    } catch (error) {
      errors.push(error);
    }
  }
  try {
    await session.context.close();
  } catch (error) {
    errors.push(error);
  }
  await session.geospecWasm;
  if (errors.length > 0) {
    throw new AggregateError(errors, 'UI E2E target cleanup failed.');
  }
};

export const uiAuthenticateTauTestUser: BrowserCommand<[account: TargetTauTestAccount]> = async (
  commandContext,
  account,
) => {
  assertTauTestEmail(account.email);
  const session = sessionFor(commandContext);
  session.testUserEmail = account.email;
  await session.context.addInitScript((apiUrl) => {
    Object.defineProperty(globalThis, 'ENV', {
      configurable: true,
      value: Object.fromEntries([['TAU_API_URL', apiUrl]]),
      writable: true,
    });
  }, tauApiUrl);
  const headers = { origin: testBaseURL };
  const signUp = await session.context.request.post(`${tauApiUrl}/v1/auth/sign-up/email`, {
    data: {
      email: account.email,
      name: account.name,
      password: account.password,
    },
    headers,
  });
  if (!signUp.ok()) {
    /* `INVALID_ORIGIN` is the usual one: the API at TAU_E2E_API_URL trusts only
     * its own TAU_FRONTEND_URL, which must be this run's origin. */
    const body = await signUp.text();
    throw new Error(
      `Tau test-account sign-up failed with HTTP ${signUp.status()} from ${tauApiUrl} for origin ${testBaseURL}: ${body.slice(0, 200)}`,
    );
  }

  await executeTauDatabase(`UPDATE "user" SET email_verified = true WHERE email = '${account.email}';`);
  await runDevelopmentBillingAccount('fund', account.email, account.creditAtoms);
  const signIn = await session.context.request.post(`${tauApiUrl}/v1/auth/sign-in/email`, {
    data: { email: account.email, password: account.password },
    headers,
  });
  if (!signIn.ok()) {
    throw new Error(`Tau test-account sign-in failed with HTTP ${signIn.status()}.`);
  }
};

export const uiReadTauVertexOperations: BrowserCommand<[email: string], TargetTauBillingOperation[]> = async (
  _commandContext,
  email,
) => {
  assertTauTestEmail(email);
  const result = await queryTauDatabase(`
    SELECT COALESCE(json_agg(json_build_object(
      'operationId', operation.id,
      'customerState', operation.customer_state,
      'executionStatus', operation.execution_status,
      'meteringStatus', operation.metering_status,
      'outputTokens', operation.output_tokens::text,
      'reasoningTokens', operation.reasoning_tokens::text,
      'terminalRevision', operation.terminal_revision::text
    ) ORDER BY operation.admitted_at), '[]'::json)::text
    FROM billing.credit_operation AS operation
    JOIN billing.billing_owner_binding AS binding ON binding.account_id = operation.account_id
    JOIN "user" AS auth_user ON auth_user.id = binding.auth_user_id
    WHERE auth_user.email = '${email}' AND operation.provider_id = 'vertexai';
  `);
  return JSON.parse(result) as TargetTauBillingOperation[];
};

export const uiOpenTarget: BrowserCommand<
  [
    options?: {
      deviceScaleFactor?: number;
      hasTouch?: boolean;
      isMobile?: boolean;
      consentBanner?: boolean;
      serviceWorker?: boolean;
    },
  ]
> = async (commandContext, options) => {
  if (commandContext.provider.name !== 'playwright') {
    throw new TypeError(`UI E2E requires the Playwright provider, received '${commandContext.provider.name}'.`);
  }
  const existing = sessions.get(commandContext.sessionId);
  if (existing) {
    await disposeSession(existing);
    sessions.delete(commandContext.sessionId);
  }
  const browser = commandContext.context.browser();
  if (!browser) {
    throw new Error('Vitest Playwright browser is unavailable.');
  }
  const { consentBanner = false, serviceWorker = false, ...contextOptions } = options ?? {};
  /* The web app's service worker (PL7) stays out of every spec that did not ask for it: once installed it answers
     shells and precached chunks itself, so a spec's request holds, delays and failures would stop applying from its
     second navigation on, depending on when the install finished. */
  const context = await browser.newContext({ ...contextOptions, serviceWorkers: serviceWorker ? 'allow' : 'block' });
  context.setDefaultTimeout(10_000);
  if (!consentBanner) {
    /* The app's first-visit analytics banner stays out of every spec that did not ask for it: Do Not Track
       suppresses it and changes nothing else in the app, so no spec decides analytics by accident. */
    await context.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, 'doNotTrack', { configurable: true, get: () => '1' });
    });
  }
  /* FL4: every context opens in the run's named flag state (`TAU_E2E_FLAG_STATE`, all off when unset). */
  await context.addInitScript({ content: flagStateInitScript(resolveFlagState(process.env[flagStateVariable])) });
  const primary = await context.newPage();
  const session: Session = {
    agentHostApiRequests: [],
    agentHostGatewayGates: [],
    agentHostGatewayEmitted: [],
    agentHostGatewayRequests: [],
    consoleMessages: [],
    context,
    cpuProfiles: new Map(),
    pageErrors: [],
    requestFailures: [],
    posthogEvents: [],
    posthogRequests: [],
    primary,
    styleRecalcTraces: new Map(),
    workerIds: new WeakMap(),
    nextWorkerId: 0,
    tracing: false,
  };
  observePage(session, primary);
  if (process.env['TAU_E2E_TRACE'] !== 'false') {
    await context.tracing.start({ screenshots: true, snapshots: true });
    session.tracing = true;
  }
  sessions.set(commandContext.sessionId, session);
};

/** The page stopped answering mid-capture (closed or navigated away); not a capture fault. */
class ChatLogPageReadError extends Error {
  public constructor(cause: unknown) {
    super('The page closed while its chat logs were captured.', { cause });
  }
}

/** Bytes of one chat log moved per page round trip, so no log is ever held whole in this process. */
const chatLogChunkBytes = 1_048_576;

/**
 * Copies every `.tau/chats/<chatId>/events.jsonl` in the page's OPFS, the same walk
 * `readHomeGlobText` does, to `destination`. Each log is streamed in bounded chunks: a
 * 1000-turn history is over 130 MB, and returning it from one `page.evaluate` held several
 * copies of it in this process at once (e2e-nightly 46302771008 ran out of memory there).
 * A closed or navigated-away page yields nothing: capture is evidence for `formal:logs`,
 * never a reason to fail teardown.
 */
const captureOpfsChatLogs = async (page: TargetPage, destination: string): Promise<void> => {
  let logs: Array<{ chatId: string; size: number }>;
  try {
    logs = await page.evaluate(async () => {
      const found: Array<{ chatId: string; file: File }> = [];
      const walk = async (directory: FileSystemDirectoryHandle, depth: number): Promise<void> => {
        for await (const handle of directory.values()) {
          if (handle.kind !== 'directory') {
            continue;
          }
          if (handle.name === '.tau') {
            const chats = await handle.getDirectoryHandle('chats').catch(() => undefined);
            for await (const chat of chats?.values() ?? []) {
              const file =
                chat.kind === 'directory' ? await chat.getFileHandle('events.jsonl').catch(() => undefined) : undefined;
              if (file) {
                found.push({ chatId: chat.name, file: await file.getFile() });
              }
            }
          } else if (depth > 0) {
            await walk(handle, depth - 1);
          }
        }
      };
      await walk(await navigator.storage.getDirectory(), 3);
      (globalThis as typeof globalThis & { __tauChatLogCapture?: File[] }).__tauChatLogCapture = found.map(
        ({ file }) => file,
      );
      return found.map(({ chatId, file }) => ({ chatId, size: file.size }));
    });
  } catch {
    return;
  }
  const chunks = async function* (index: number, size: number): AsyncGenerator<Uint8Array<ArrayBuffer>> {
    for (let offset = 0; offset < size; offset += chatLogChunkBytes) {
      const dataUrl = await page
        .evaluate(
          async ({ index: fileIndex, start, end }) => {
            const file = (globalThis as typeof globalThis & { __tauChatLogCapture: File[] }).__tauChatLogCapture[
              fileIndex
            ]!;
            return new Promise<string>((resolve, reject) => {
              const reader = new FileReader();
              reader.addEventListener('load', () => {
                resolve(reader.result as string);
              });
              reader.addEventListener('error', () => {
                reject(reader.error ?? new Error('Chat log chunk read failed.'));
              });
              reader.readAsDataURL(file.slice(start, end));
            });
          },
          { index, start: offset, end: Math.min(offset + chatLogChunkBytes, size) },
        )
        .catch((error: unknown) => {
          throw new ChatLogPageReadError(error);
        });
      const bytes = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
      yield new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    }
  };
  try {
    for (const [index, { chatId, size }] of logs.entries()) {
      await writeChatLog(destination, chatId, chunks(index, size));
    }
  } catch (error) {
    // A page that closed mid-capture yields no further logs (writeChatLog removed the partial one); a write fault still fails.
    if (!(error instanceof ChatLogPageReadError)) {
      throw error;
    }
  } finally {
    await page
      .evaluate(() => {
        delete (globalThis as typeof globalThis & { __tauChatLogCapture?: File[] }).__tauChatLogCapture;
      })
      .catch(() => undefined);
  }
};

export const uiCloseTarget: BrowserCommand = async (commandContext) => {
  const session = sessions.get(commandContext.sessionId);
  if (!session) {
    return;
  }
  sessions.delete(commandContext.sessionId);
  /* Field trace validation (formal-verification policy): keep every chat log this
   * session wrote, from OPFS and from the daemon's workspace, before disposal
   * removes them. `formal:logs` validates the copies against ChatLog.tla. */
  const logs = chatLogDestination('ui-e2e', commandContext.testPath);
  await captureOpfsChatLogs(session.primary, logs);
  const daemon = tauServeFixtures.get(commandContext.sessionId);
  if (daemon) {
    await captureChatLogs(daemon.workspace, logs);
  }
  await disposeSession(session);
  /* A spec that fails mid-vertical must not leak a daemon, its two stub
   * servers and a temp workspace onto the machine. */
  if (daemon) {
    tauServeFixtures.delete(commandContext.sessionId);
    await daemon.dispose();
  }
  const fixture = hostFixtureProcesses.get(commandContext.sessionId);
  if (fixture) {
    hostFixtureProcesses.delete(commandContext.sessionId);
    fixture.kill('SIGTERM');
    await Promise.race([
      new Promise<void>((resolve) => {
        fixture.once('exit', () => {
          resolve();
        });
      }),
      new Promise<void>((resolve) => {
        setTimeout(resolve, 5000);
      }),
    ]);
  }
};

export const uiStartHostFixture: BrowserCommand<[], string> = async (commandContext) => {
  const fixture = spawn(process.execPath, ['--import', 'tsx', resolve('apps/ui-e2e/src/support/host-fixture.ts')], {
    cwd: resolve('.'),
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  });
  hostFixtureProcesses.set(commandContext.sessionId, fixture);
  const started = new Promise<string>((resolve, reject) => {
    fixture.once('message', (message: unknown) => {
      if (typeof message === 'object' && message !== null && 'url' in message && typeof message.url === 'string') {
        resolve(message.url);
      } else {
        reject(new Error('Host browser fixture reported an invalid address.'));
      }
    });
    fixture.once('exit', (code, signal) => {
      reject(new Error(`Host browser fixture exited before ready (${String(code)}, ${String(signal)}).`));
    });
  });
  return started;
};

/**
 * Park one request at a gate until a spec releases it.
 *
 * Gates are a list, not one resolver: two chats can be mid-run at once, and a
 * request-entry hold and a stream hold can be pending together. The entry is
 * removed when it resolves, so `parked` is what is waiting *now*.
 */
const parkAtGate = async (session: Session, kind: 'request' | 'stream', turn: string): Promise<void> => {
  const gate = Promise.withResolvers<void>();
  const entry: ParkedGate = { kind, turn, release: gate.resolve };
  session.agentHostGatewayGates.push(entry);
  try {
    await gate.promise;
  } finally {
    const index = session.agentHostGatewayGates.indexOf(entry);
    if (index !== -1) {
      session.agentHostGatewayGates.splice(index, 1);
    }
  }
};

/* Newest first: a single-resolver fixture overwrote its resolver, so the gate a
 * bare release answered was always the most recent one. */
const releaseGate = (session: Session, kind: ParkedGate['kind'], turn: string | undefined, absent: string): void => {
  const index = session.agentHostGatewayGates.findLastIndex(
    (gate) => gate.kind === kind && (turn === undefined || gate.turn.includes(turn)),
  );
  if (index === -1) {
    throw new Error(absent);
  }
  /* Removed here, not only in `parkAtGate`'s `finally`: that runs a microtask
   * later, and two releases in a row would otherwise both answer the same gate
   * and leave the second request parked. */
  const [gate] = session.agentHostGatewayGates.splice(index, 1);
  gate!.release();
};

/* eslint-disable @typescript-eslint/naming-convention -- Anthropic's provider wire uses snake_case. */
/**
 * Write one scripted assistant turn onto Anthropic's streaming wire: an
 * optional `thinking` block, an optional `text` block, then a `tool_use` block
 * per scripted call. A gated turn parks after the text and before the tools,
 * where the run is on screen and provably unfinished.
 */
const writeScriptedTurn = async (options: {
  readonly currentRequest: number;
  readonly session: Session;
  readonly turn: GatewayScriptTurn;
  /** The user text of the turn this response answers, so its gate is addressable. */
  readonly turnKey: string;
  readonly writeEvent: (event: string, data: unknown) => void;
}): Promise<void> => {
  const { currentRequest, session, turn, turnKey, writeEvent } = options;
  const pause = async (required = turn.gated === true): Promise<void> => {
    if (required) {
      await parkAtGate(session, 'stream', turnKey);
    }
  };
  let index = 0;
  writeEvent('message_start', {
    type: 'message_start',
    message: {
      id: `browser-host-e2e-message-${String(currentRequest)}`,
      type: 'message',
      role: 'assistant',
      content: [],
      model: 'anthropic-claude-opus-4.8',
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: turn.usage.inputTokens, output_tokens: 0 },
    },
  });
  const reasoningBlocks = turn.reasoningBlocks?.map((reasoningBlock) => [reasoningBlock]) ?? [
    turn.reasoningChunks ?? (turn.reasoning === undefined ? [] : [turn.reasoning]),
  ];
  for (const [reasoningBlockIndex, reasoningChunks] of reasoningBlocks.entries()) {
    if (reasoningChunks.length === 0) {
      continue;
    }
    writeEvent('content_block_start', {
      type: 'content_block_start',
      index,
      content_block: { type: 'thinking', thinking: '' },
    });
    for (const reasoning of reasoningChunks) {
      writeEvent('content_block_delta', {
        type: 'content_block_delta',
        index,
        delta: { type: 'thinking_delta', thinking: reasoning },
      });
      if (turn.gateChunks) {
        await pause(true);
      }
    }
    writeEvent('content_block_delta', {
      type: 'content_block_delta',
      index,
      delta: {
        type: 'signature_delta',
        signature: `browser-host-e2e-signature-${String(currentRequest)}-${String(reasoningBlockIndex)}`,
      },
    });
    writeEvent('content_block_stop', { type: 'content_block_stop', index });
    index += 1;
  }
  const textChunks = turn.textChunks ?? (turn.text === undefined ? [] : [turn.text]);
  if (textChunks.length === 0) {
    await pause();
  } else {
    writeEvent('content_block_start', {
      type: 'content_block_start',
      index,
      content_block: { type: 'text', text: '' },
    });
    for (const text of textChunks) {
      writeEvent('content_block_delta', {
        type: 'content_block_delta',
        index,
        delta: { type: 'text_delta', text },
      });
      if (turn.gateChunks) {
        await pause(true);
      }
    }
    await pause();
    writeEvent('content_block_stop', { type: 'content_block_stop', index });
    index += 1;
  }
  for (const [callIndex, call] of (turn.toolCalls ?? []).entries()) {
    writeEvent('content_block_start', {
      type: 'content_block_start',
      index,
      content_block: {
        type: 'tool_use',
        id: `browser-host-e2e-call-${String(currentRequest)}-${String(callIndex)}`,
        name: call.name,
        input: {},
      },
    });
    writeEvent('content_block_delta', {
      type: 'content_block_delta',
      index,
      delta: {
        type: 'input_json_delta',
        partial_json: JSON.stringify(call.args),
      },
    });
    writeEvent('content_block_stop', { type: 'content_block_stop', index });
    index += 1;
  }
  writeEvent('message_delta', {
    type: 'message_delta',
    delta: {
      stop_reason: (turn.toolCalls?.length ?? 0) > 0 ? 'tool_use' : 'end_turn',
      stop_sequence: null,
    },
    usage: { output_tokens: turn.usage.outputTokens },
  });
  writeEvent('message_stop', { type: 'message_stop' });
};
/* eslint-enable @typescript-eslint/naming-convention -- The Anthropic wire fixture ends here. */

/**
 * The API's own enabled catalog rows, as `/v1/models` answers them.
 *
 * @param contextWindow - Replaces the context window every row advertises, when given.
 * @returns The catalog rows.
 */
const realModelCatalog = async (contextWindow?: number): Promise<unknown[]> => {
  const { isModelListEntryEnabled, modelList, modelListEntryToModel } =
    // eslint-disable-next-line @nx/enforce-module-boundaries -- This e2e-only catalog stub deliberately uses the API's real rows.
    await import('../../../libs/api-llm-gateway/src/models/model.constants.js');
  return (
    Object.values(modelList)
      .flatMap((entries) => Object.values(entries))
      .filter((entry) => isModelListEntryEnabled(entry))
      // The window a row advertises is the compaction budget `agentHostConfig`
      // hands the host, so overriding it is how a vertical crosses the compaction
      // threshold on scripted usage instead of on real megabytes.
      .map((entry) => {
        const model = modelListEntryToModel(entry);
        return contextWindow === undefined ? model : { ...model, details: { ...model.details, contextWindow } };
      })
  );
};

/**
 * Answer the page's `/v1/deployment` as a self-host API does (W4 of the unified model transport): runs take the
 * unfunded transport. For stacks whose API is absent, where the agent host would otherwise read the answer as unknown
 * and refuse every run before its first model call.
 */
const routeSelfHostDeployment = async (session: Session): Promise<void> => {
  await session.context.route(/\/v1\/deployment(?:\?|$)/u, async (route) => {
    await route.fulfill({
      status: 200,
      headers: {
        'access-control-allow-origin': new URL(testBaseURL).origin,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ version: 1, edition: 'self-host', billing: { funded: false }, maxAgeSeconds: 300 }),
    });
  });
};

/**
 * Answer the page's `/v1/models` with `catalog`, as the API would to this origin's credentialed fetch, after
 * `latency` milliseconds.
 */
const routeModelCatalog = async (session: Session, catalog: readonly unknown[], latency = 0): Promise<void> => {
  await session.context.route(/\/v1\/models(?:\?|$)/u, async (route) => {
    if (latency > 0) {
      await new Promise((resolve) => {
        setTimeout(resolve, latency);
      });
    }
    await route.fulfill({
      status: 200,
      headers: {
        'access-control-allow-credentials': 'true',
        'access-control-allow-origin': new URL(testBaseURL).origin,
        'content-type': 'application/json',
      },
      body: JSON.stringify(catalog),
    });
  });
};

/**
 * Serve the browser the API's real model catalog without an API, so a model label can resolve to its display name.
 * Only the page's requests are answered: the UI server's own catalog prefetch still goes to `TAU_API_URL`.
 * `latency` (milliseconds) holds each answer, as a slow API would, so a label drawn before the catalog is seen.
 */
export const uiInstallModelCatalogFixture: BrowserCommand<[latency?: number]> = async (commandContext, latency) => {
  await routeModelCatalog(sessionFor(commandContext), await realModelCatalog(), latency);
};

/** How long the UI server is given to render with the catalog; covers its 30 s failure backoff. Milliseconds. */
const serverCatalogDeadline = 40_000;

/**
 * Whether the UI server renders Home with the model catalog, polling for up to {@link serverCatalogDeadline}. Each
 * document request is what makes the server prefetch, and a prefetch that failed earlier holds it back for its backoff.
 *
 * @param catalogId - A catalog row's id, which the server's HTML carries once it has the catalog.
 * @returns Whether it did before the deadline.
 */
const waitForServerCatalog = async (catalogId: string): Promise<boolean> => {
  const deadline = Date.now() + serverCatalogDeadline;
  for (let attempt = 0; Date.now() < deadline; attempt += 1) {
    if (attempt > 0) {
      await new Promise((resolve) => {
        setTimeout(resolve, 1000);
      });
    }
    const html = await fetch(testBaseURL)
      .then(async (response) => response.text())
      .catch(() => '');
    if (html.includes(catalogId)) {
      return true;
    }
  }
  return false;
};

/**
 * Serve the API's real model catalog on the API origin itself (`TAU_E2E_API_URL`, else `http://localhost:4000`), so
 * the UI server's own catalog prefetch finds it as it would in production, then wait until that server renders with
 * it. Every other path is dropped unanswered, as an absent API would be, so nothing else about the tier changes. When
 * the origin already has an API that answers `/v1/models`, that API is used instead. The stand-in closes with the
 * target.
 *
 * @returns Whether the UI server renders with the catalog: false when its build has no server-side prefetch.
 */
export const uiStartModelCatalogApi: BrowserCommand<[], { readonly serverHasCatalog: boolean }> = async (
  commandContext,
) => {
  const session = sessionFor(commandContext);
  if (session.modelCatalogApi) {
    throw new Error('The model catalog API stand-in is already running for this session.');
  }
  const origin = new URL(tauApiUrl);
  const catalog = (await realModelCatalog()) as ReadonlyArray<{ readonly id: string }>;
  const body = JSON.stringify(catalog);
  const api = createServer((request, response) => {
    if (!request.url?.startsWith('/v1/models')) {
      request.socket.destroy();
      return;
    }
    response.writeHead(200, {
      'access-control-allow-credentials': 'true',
      'access-control-allow-origin': request.headers.origin ?? new URL(testBaseURL).origin,
      'content-type': 'application/json',
    });
    response.end(body);
  });
  try {
    /* No host: both `127.0.0.1` and `::1`, whichever `localhost` resolves to first. */
    await new Promise<void>((resolve, reject) => {
      api.once('error', reject);
      api.listen(Number(origin.port || 80), () => {
        api.off('error', reject);
        resolve();
      });
    });
    session.modelCatalogApi = api;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') {
      throw error;
    }
    const existing = await fetch(new URL('/v1/models', origin)).catch(() => undefined);
    if (!existing?.ok) {
      throw new Error(`${origin.origin} is taken by something that does not serve /v1/models.`, { cause: error });
    }
  }
  const [first] = catalog;
  if (!first) {
    throw new Error('The API model catalog has no enabled rows.');
  }
  return { serverHasCatalog: await waitForServerCatalog(first.id) };
};

const cloudStandInEndpoint = (pathname: string): CloudStandInEndpoint | undefined =>
  (Object.keys(cloudStandInPaths) as CloudStandInEndpoint[]).find((endpoint) =>
    cloudStandInPaths[endpoint].test(pathname),
  );

/** Whether this run is the cloud-build load tier (`ui-e2e:test:e2e:cloud-load` sets `TAU_E2E_CLOUD_LOAD`). */
export const uiIsCloudLoadTier: BrowserCommand<[], boolean> = () => process.env[cloudLoadTierVariable] === 'true';

/**
 * The cloud-build tier's stand-in API (`cloud-stand-ins.ts`): answer `get-session`, `/v1/projects` and
 * `/v1/agents` on the API origin for every page the target context opens, as the API would answer the signed-in
 * stand-in owner, and count each request and each request for the file-manager worker's script. No API runs and
 * nothing is signed: every other path on the API origin is refused at once, as an absent API refuses it, so an API
 * that happens to listen locally changes nothing. A route a spec registers later for one path (the model catalog
 * fixture) still answers that path. Each answer is held for its delay in `delays` (milliseconds, or `'held'` until
 * `uiReleaseCloudStandIn`), so a spec forces what a slow answer shows. Routing
 * turns off the context's HTTP cache, so a second request for the worker is a request, not a cache read. Call it
 * before the first navigation.
 */
export const uiInstallCloudStandIns: BrowserCommand<[delays?: CloudStandInDelays]> = async (
  commandContext,
  delays = {},
) => {
  const { context } = sessionFor(commandContext);
  if (cloudStandIns.has(context)) {
    throw new Error('The cloud stand-ins are already installed for this target.');
  }
  const standIns: CloudStandIns = {
    delays: { ...delays },
    failures: {},
    counts: { session: 0, projects: 0, agents: 0, fileManagerWorker: 0 },
    parked: [],
  };
  cloudStandIns.set(context, standIns);
  /* A visitor who has answered the analytics offer: the server renders no banner, so Do Not Track
     (`uiOpenTarget`) never removes one from `body` after hydration, which a load row would count. */
  await context.addCookies([
    {
      name: consentCookieName,
      value: encodeURIComponent(JSON.stringify({ status: 'declined', version: 1 })),
      url: testBaseURL,
    },
  ]);
  const apiOrigin = new URL(tauApiUrl).origin;
  context.on('request', (request) => {
    if (fileManagerWorkerPath.test(new URL(request.url()).pathname)) {
      standIns.counts.fileManagerWorker += 1;
    }
  });
  await context.route(
    (url) => url.origin === apiOrigin,
    async (route, request) => {
      const endpoint = cloudStandInEndpoint(new URL(request.url()).pathname);
      if (endpoint === undefined) {
        await route.abort('connectionrefused');
        return;
      }
      const headers = {
        'access-control-allow-credentials': 'true',
        'access-control-allow-origin': request.headers()['origin'] ?? new URL(testBaseURL).origin,
        vary: 'origin',
      };
      if (request.method() === 'OPTIONS') {
        await route.fulfill({
          status: 204,
          headers: {
            ...headers,
            'access-control-allow-methods': 'GET,POST,OPTIONS',
            'access-control-allow-headers': request.headers()['access-control-request-headers'] ?? '*',
          },
        });
        return;
      }
      standIns.counts[endpoint] += 1;
      /* Read on arrival: a request held below answers as configured when it arrived, not when it is released. */
      const failure = standIns.failures[endpoint];
      const delay = standIns.delays[endpoint] ?? 0;
      if (delay === 'held') {
        const answer = await new Promise<boolean>((resolve) => {
          standIns.parked.push({ endpoint, release: resolve });
        });
        if (!answer) {
          /* The target is closing: its context drops the request. */
          return;
        }
      } else if (delay > 0) {
        await new Promise((resolve) => {
          setTimeout(resolve, delay);
        });
      }
      await route.fulfill(
        failure === undefined
          ? {
              status: 200,
              headers: { ...headers, 'content-type': 'application/json' },
              body: JSON.stringify(cloudStandInBody(endpoint)),
            }
          : {
              status: failure,
              headers: { ...headers, 'content-type': 'application/json' },
              body: JSON.stringify({ error: 'stand-in failure' }),
            },
      );
    },
  );
  /* One build (adaptive app deployment mode W12): the cloud-load tier's stand-in API is Tau Cloud's, so its
   * deployment route answers funded. A spec's own deployment route, registered later, still wins. */
  if (process.env[cloudLoadTierVariable] === 'true') {
    await routeDeploymentAnswer(context, 'funded');
  }
};

/** Change how long each stand-in answer is held, for the requests that arrive from now on. */
export const uiSetCloudStandInDelays: BrowserCommand<[delays: CloudStandInDelays]> = (commandContext, delays) => {
  const standIns = cloudStandIns.get(sessionFor(commandContext).context);
  if (!standIns) {
    throw new Error('The cloud stand-ins are not installed; call uiInstallCloudStandIns first.');
  }
  standIns.delays = { ...delays };
};

/** Answer each endpoint named in `failures` with that HTTP status, for the requests that arrive from now on. */
export const uiSetCloudStandInFailures: BrowserCommand<[failures: CloudStandInFailures]> = (
  commandContext,
  failures,
) => {
  const standIns = cloudStandIns.get(sessionFor(commandContext).context);
  if (!standIns) {
    throw new Error('The cloud stand-ins are not installed; call uiInstallCloudStandIns first.');
  }
  standIns.failures = { ...failures };
};

/** Give every held answer for `endpoint` now, and answer its later requests at once. */
export const uiReleaseCloudStandIn: BrowserCommand<[endpoint: CloudStandInEndpoint]> = (commandContext, endpoint) => {
  const standIns = cloudStandIns.get(sessionFor(commandContext).context);
  if (!standIns) {
    throw new Error('The cloud stand-ins are not installed; call uiInstallCloudStandIns first.');
  }
  standIns.delays = { ...standIns.delays, [endpoint]: 0 };
  for (const parked of standIns.parked.filter((entry) => entry.endpoint === endpoint)) {
    standIns.parked.splice(standIns.parked.indexOf(parked), 1);
    parked.release(true);
  }
};

/** How many times each stand-in answer and the file-manager worker were requested; with `reset`, count from zero. */
export const uiReadCloudRequestCounts: BrowserCommand<[reset?: boolean], CloudRequestCounts> = (
  commandContext,
  reset = false,
) => {
  const standIns = cloudStandIns.get(sessionFor(commandContext).context);
  if (!standIns) {
    throw new Error('The cloud stand-ins are not installed; call uiInstallCloudStandIns first.');
  }
  const counts = { ...standIns.counts };
  if (reset) {
    for (const name of Object.keys(standIns.counts) as CloudRequestName[]) {
      standIns.counts[name] = 0;
    }
  }
  return counts;
};

/**
 * Serve the stand-in project's Tau Cloud repository on the API origin for this target (WP10): smart HTTP by
 * `git http-backend`, and its catalogue as 404 (`cloud-repository-stand-in.ts`). Call it after
 * `uiInstallCloudStandIns` and before the first navigation.
 */
export const uiServeCloudStandInRepository: BrowserCommand<[], CloudRepositoryServed> = async (commandContext) => {
  const session = sessionFor(commandContext);
  if (session.cloudRepository) {
    throw new Error('This target already serves the stand-in repository.');
  }
  session.cloudRepository = await startCloudRepositoryStandIn({
    context: session.context,
    apiOrigin: new URL(tauApiUrl).origin,
    pageOrigin: new URL(testBaseURL).origin,
  });
  return session.cloudRepository.served;
};

/** Every request event the stand-in repository recorded so far, oldest first, and the API requests left unanswered. */
export const uiReadCloudRepositoryRecord: BrowserCommand<[], CloudRepositoryRecord> = (commandContext) => {
  const repository = sessionFor(commandContext).cloudRepository;
  if (!repository) {
    throw new Error('This target serves no stand-in repository; call uiServeCloudStandInRepository first.');
  }
  return repository.record();
};

/** CDP sessions holding a page's CPU throttle; the rate lasts only while its session stays attached. */
const cpuThrottlingSessions = new WeakMap<TargetPage, CdpSession>();

/**
 * Slow the page's CPU by `rate` (1 is no throttle) through Chromium's `Emulation.setCPUThrottlingRate`. The rate holds
 * across reloads of the same page, so a spec sets it before the navigation it measures.
 */
export const uiEmulateCpuThrottling: BrowserCommand<[rate: number, surface?: TargetSurface]> = async (
  commandContext,
  rate,
  surface,
) => {
  const session = sessionFor(commandContext);
  const page = pageFor(session, surface);
  let cdp = cpuThrottlingSessions.get(page);
  if (!cdp) {
    cdp = await session.context.newCDPSession(page);
    cpuThrottlingSessions.set(page, cdp);
  }
  await cdp.send('Emulation.setCPUThrottlingRate', { rate });
};

export const uiInstallAgentHostGatewayFixture: BrowserCommand<
  [script?: readonly GatewayScriptTurn[], options?: AgentHostGatewayFixtureOptions]
> = async (commandContext, script = browserHostScript, options = {}) => {
  const session = sessionFor(commandContext);
  let geospecFaultActive = options.geospecFault !== undefined;
  await session.context.route(/\/geospec_engine_native(?:-[\w-]+)?\.wasm(?:\?.*)?$/u, async (route) => {
    if (geospecFaultActive && options.geospecFault !== undefined) {
      const kind = options.geospecFault;
      session.geospecFault = {
        kind,
        url: session.geospecFault?.url ?? route.request().url(),
        requests: (session.geospecFault?.requests ?? 0) + 1,
      };
      if (kind === 'missing') {
        await route.abort('failed');
      } else {
        await route.fulfill({
          status: 200,
          headers: { 'content-type': 'application/wasm', 'x-tau-geospec-fault': 'corrupt' },
          body: Buffer.from([0, 1, 2, 3]),
        });
      }
      return;
    }
    if (session.geospecWasm !== undefined) {
      await route.continue();
      return;
    }
    // Capture and forward this intercepted request once, not a second asset fetch.
    // APIResponse.body is decoded; inspector Response.body can evict this large asset.
    session.geospecWasm = (async () => {
      try {
        const response = await route.fetch();
        const bytes = await response.body();
        const headers = response.headers();
        // The decoded body must not advertise its old compressed framing.
        delete headers['content-encoding'];
        delete headers['transfer-encoding'];
        headers['content-length'] = String(bytes.byteLength);
        await route.fulfill({ status: response.status(), headers, body: bytes });
        const sourceBytes = await readFile(createRequire(import.meta.url).resolve('geospec-engine/wasm-binary'));
        /* The engine the product pins: `geospec-engine` at the workspace catalog pin, as `apps/ui` resolves it
         * (5db230f608). The spec held this identity in env vars no lane ever set, so it could not pass anywhere;
         * they stay an override for a lane that pins another product. */
        const pinnedBytes =
          process.env['TAU_E2E_GEOSPEC_WASM_SHA256'] === undefined
            ? await readFile(
                createRequire(resolve(import.meta.dirname, '../../../ui/package.json')).resolve(
                  'geospec-engine/wasm-binary',
                ),
              )
            : undefined;
        return {
          url: response.url(),
          status: response.status(),
          byteLength: bytes.byteLength,
          sha256: createHash('sha256').update(bytes).digest('hex'),
          sourceSha256: createHash('sha256').update(sourceBytes).digest('hex'),
          sourceByteLength: sourceBytes.byteLength,
          expectedSha256:
            pinnedBytes === undefined
              ? process.env['TAU_E2E_GEOSPEC_WASM_SHA256']
              : createHash('sha256').update(pinnedBytes).digest('hex'),
          expectedByteLength:
            pinnedBytes === undefined
              ? process.env['TAU_E2E_GEOSPEC_WASM_BYTES'] === undefined
                ? undefined
                : Number(process.env['TAU_E2E_GEOSPEC_WASM_BYTES'])
              : pinnedBytes.byteLength,
        };
      } catch (error) {
        session.pageErrors.push(
          `GeoSpec WASM response capture failed: ${error instanceof Error ? error.message : String(error)}`,
        );
        await route.abort('failed').catch(() => undefined);
        return undefined;
      }
    })();
    await session.geospecWasm;
  });
  session.agentHostGatewayRequests.length = 0;
  session.agentHostApiRequests.length = 0;
  for (const gate of session.agentHostGatewayGates.splice(0)) {
    gate.release();
  }
  session.agentHostGatewayRequestHold = false;
  session.agentHostGatewayFailure = undefined;
  const walk = createGatewayScriptWalk(script);
  session.agentHostGatewayWalk = walk;
  session.agentHostGatewayEmitted.length = 0;
  let requestIndex = 0;
  const headers = {
    'access-control-allow-credentials': 'true',
    'access-control-allow-headers': 'accept,content-type',
    'access-control-allow-methods': 'OPTIONS,POST',
    'access-control-allow-origin': new URL(testBaseURL).origin,
    'access-control-expose-headers': 'x-tau-operation-id',
    'content-type': 'text/event-stream',
  };
  const server = createServer((request, response) => {
    // async-iife: bootstrap
    // Node owns request-listener settlement; failures become connection errors.
    void (async () => {
      try {
        if (request.method === 'OPTIONS') {
          response.writeHead(204, {
            ...headers,
            'access-control-allow-headers':
              request.headers['access-control-request-headers'] ?? headers['access-control-allow-headers'],
          });
          response.end();
          return;
        }

        const requestPath = new URL(request.url ?? '/', 'http://agent-host-gateway.invalid').pathname;
        if (request.method !== 'POST' || requestPath !== '/v1/llm/anthropic/v1/messages') {
          throw new Error(`Unexpected browser-host gateway request: ${request.method ?? 'unknown'} ${requestPath}`);
        }
        if (request.headers['anthropic-version'] !== '2023-06-01') {
          throw new Error('Browser-host Anthropic gateway request omitted anthropic-version: 2023-06-01.');
        }

        const body: string[] = [];
        request.setEncoding('utf8');
        for await (const chunk of request) {
          body.push(String(chunk));
        }
        const parsed = JSON.parse(body.join('')) as Parameters<typeof walk.record>[0] & {
          readonly tools?: readonly unknown[];
        };
        session.agentHostGatewayRequests.push(parsed);
        /* A compaction summary is the one call the host sends with no tools
         * (`compactionModelsWithTransport`, `session.ts`) and it lands between
         * the agent's own calls. It is not a turn, so it is answered off-script
         * and never reaches the walk: recording it would count as an ask of the
         * turn it summarises. `summary: ''` is the summariser failure a turn
         * must survive. Without the option the fixture behaves as it did. */
        const isSummaryRequest = options.summary !== undefined && (parsed.tools?.length ?? 0) === 0;
        const step = isSummaryRequest ? undefined : walk.record(parsed);
        // F1: park at request entry, before any byte is answered, so a spec can
        // hold its turn in `queued.dispatched` instead of racing the stream.
        if (step !== undefined && session.agentHostGatewayRequestHold === true) {
          session.agentHostGatewayRequestHold = false;
          await parkAtGate(session, 'request', step.turn);
        }
        const { agentHostGatewayFailure } = session;
        if (agentHostGatewayFailure) {
          // A coded provider refusal, not a dropped socket: the browser host
          // records it as the run's typed `RunFailureDetail`, which is what a
          // reattached terminal log has to render back.
          response.writeHead(agentHostGatewayFailure.status, {
            ...headers,
            'content-type': 'application/json',
          });
          response.end(
            JSON.stringify({
              type: 'error',
              error: {
                type: agentHostGatewayFailure.type ?? 'api_error',
                message: agentHostGatewayFailure.message,
              },
            }),
          );
          return;
        }
        const currentRequest = requestIndex++;
        const writeEvent = (event: string, data: unknown): void => {
          response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
          const delta = typeof data === 'object' && data !== null && 'delta' in data ? data.delta : undefined;
          const text =
            typeof delta === 'object' && delta !== null && 'text' in delta && typeof delta.text === 'string'
              ? delta.text
              : undefined;
          if (session.agentHostGatewayEmitted.length === 16) {
            session.agentHostGatewayEmitted.shift();
          }
          session.agentHostGatewayEmitted.push({
            request: currentRequest,
            turn: (step?.turn ?? '').slice(0, 256),
            event,
            at: Date.now(),
            ...(text === undefined ? {} : { text: text.slice(0, 256) }),
          });
        };
        response.writeHead(200, {
          ...headers,
          'cache-control': 'no-cache',
          'x-tau-operation-id': `browser-host-e2e-operation-${String(currentRequest)}`,
        });
        response.flushHeaders();
        const turn =
          step === undefined
            ? { text: options.summary, usage: { inputTokens: 40, outputTokens: 10 } }
            : walk.serve(step);
        // Streaming compilation may refetch after a fault. Keep that entire
        // first initialization failed, then retire the fault at the first terminal turn.
        if (turn.toolCalls === undefined && turn.text !== undefined) {
          geospecFaultActive = false;
        }
        await writeScriptedTurn({
          currentRequest,
          session,
          turn,
          turnKey: step?.turn ?? '',
          writeEvent,
        });
        response.end();
      } catch (error) {
        // Destroying the socket makes a rejected request invisible to the spec:
        // the gateway-request count simply never advances and the poll dies at
        // its timeout with no cause. Name the fault before dropping the wire.
        console.error('[agent-host-gateway] rejected request', error);
        response.destroy(error instanceof Error ? error : new Error(String(error)));
      }
    })();
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  // The browser-host vertical proves the API absent from the DATA path; the
  // models catalog is control-plane and is stubbed with the real catalog rows
  // so provider-aware wire gating sees genuine provider ids without a live API.
  await routeModelCatalog(session, await realModelCatalog(options.contextWindow));
  await routeSelfHostDeployment(session);
  session.agentHostGatewayServer = server;
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Agent-host gateway fixture did not bind a TCP address.');
  }
  await session.context.route(/\/v1\/llm\//u, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    url.hostname = '127.0.0.1';
    url.port = String(address.port);
    await route.continue({ url: url.href });
  });
  // A browser-placed chat's runs live in its durable log; the API never held
  // them. Record every chat-run call so a vertical can prove the reattach did
  // not ask (the API is absent from this stack, so the call would 503 anyway).
  await session.context.route(/\/v1\/chat\//u, async (route) => {
    session.agentHostApiRequests.push(new URL(route.request().url()).pathname);
    // Recorded, never redirected: the call still reaches the (absent) API
    // exactly as it did before, so this observation changes no behaviour.
    await route.continue();
  });
};

export const uiSetAgentHostGatewayFailure: BrowserCommand<[failure?: AgentHostGatewayFailure]> = (
  commandContext,
  failure,
) => {
  sessionFor(commandContext).agentHostGatewayFailure = failure;
};

export const uiReadAgentHostApiRequests: BrowserCommand<[], string[]> = (commandContext) => [
  ...sessionFor(commandContext).agentHostApiRequests,
];

/** Local SDK transport: no analytics request can leave the browser context. */
export const uiInstallPostHogFixture: BrowserCommand<[apiKey: string]> = async (commandContext, apiKey) => {
  const session = sessionFor(commandContext);
  const recorder = await readFile(
    resolve(import.meta.dirname, '../../../../node_modules/posthog-js/dist/lazy-recorder.js'),
  );
  const deadClicks = await readFile(
    resolve(import.meta.dirname, '../../../../node_modules/posthog-js/dist/dead-clicks-autocapture.js'),
  );
  await session.context.addInitScript(maskAutomationFromAnalytics);
  await session.context.addInitScript(
    ({ key }) => {
      (globalThis as typeof globalThis & { ENV?: Record<string, unknown> }).ENV = {
        ...(globalThis as typeof globalThis & { ENV?: Record<string, unknown> }).ENV,
        // eslint-disable-next-line @typescript-eslint/naming-convention -- client environment wire name
        POSTHOG_CLIENT_KEY: key,
      };
      (globalThis as typeof globalThis & { _POSTHOG_REMOTE_CONFIG?: Record<string, unknown> })._POSTHOG_REMOTE_CONFIG =
        {
          /* PostHog's remote config always states `autocapture_opt_out`; posthog-js 1.438 keeps autocapture off
           * while it is undefined (`Autocapture.isEnabled`), so a config without it captured no `$autocapture`. */
          [key]: {
            config: {
              // eslint-disable-next-line @typescript-eslint/naming-convention -- PostHog's remote config wire name.
              autocapture_opt_out: false,
              sessionRecording: { sampleRate: 1, minimumDurationMilliseconds: 0 },
            },
          },
        };
    },
    { key: apiKey },
  );
  await session.context.route(/\/api\/ph\//u, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    session.posthogRequests.push(`${request.method()} ${url.pathname}`);
    if (url.pathname.endsWith('/lazy-recorder.js')) {
      await route.fulfill({ status: 200, contentType: 'application/javascript', body: recorder });
      return;
    }
    if (url.pathname.endsWith('/dead-clicks-autocapture.js')) {
      await route.fulfill({ status: 200, contentType: 'application/javascript', body: deadClicks });
      return;
    }
    const body = request.postDataBuffer();
    if (body && (url.pathname.includes('/e/') || url.pathname.includes('/s/'))) {
      const decoded = body[0] === 31 && body[1] === 139 ? gunzipSync(body).toString('utf8') : body.toString('utf8');
      /* The PostHog client also posts form bodies (`data=<base64 JSON>`, `compression=base64`), notably from `sendBeacon` on unload. */
      const formData = decoded.startsWith('data=') ? new URLSearchParams(decoded).get('data') : null;
      const json = formData === null ? decoded : Buffer.from(formData, 'base64').toString('utf8');
      let payload: unknown = null;
      try {
        payload = JSON.parse(json);
      } catch {
        // A body this fixture cannot read records no event; throwing here would reject the route handler and fail the suite.
      }
      /* PostHog posts one event, an array of them, or a batch envelope (`{ api_key, batch: [...] }`). */
      const events: unknown[] = Array.isArray(payload)
        ? (payload as unknown[])
        : payload !== null && typeof payload === 'object' && 'batch' in payload && Array.isArray(payload.batch)
          ? (payload.batch as unknown[])
          : payload === null
            ? []
            : [payload];
      for (const event of events) {
        if (event !== null && typeof event === 'object' && 'event' in event && typeof event.event === 'string') {
          const compressed: string[] = [];
          const visit = (value: unknown): void => {
            if (typeof value === 'string' && value.codePointAt(0) === 31 && value.codePointAt(1) === 139) {
              compressed.push(gunzipSync(Buffer.from(value, 'latin1')).toString('utf8'));
            } else if (Array.isArray(value)) {
              for (const item of value) {
                visit(item);
              }
            } else if (value !== null && typeof value === 'object') {
              for (const item of Object.values(value)) {
                visit(item);
              }
            }
          };
          visit(event);
          session.posthogEvents.push({
            event: event.event,
            decoded: `${JSON.stringify(event)}\n${compressed.join('\n')}`,
          });
        }
      }
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{"flags":{}}' });
  });
};

export const uiReadPostHogSummary: BrowserCommand<
  [sentinels: readonly string[]],
  { readonly events: string[]; readonly requests: string[]; readonly present: Record<string, boolean> }
> = (commandContext, sentinels) => {
  const session = sessionFor(commandContext);
  const events = session.posthogEvents;
  return {
    events: events.map(({ event }) => event),
    requests: [...session.posthogRequests],
    present: Object.fromEntries(
      sentinels.map((sentinel) => [sentinel, events.some(({ decoded }) => decoded.includes(sentinel))]),
    ),
  };
};

/** One captured PostHog event with the properties it carried, as the fixture decoded them. */
export type PostHogCapturedEvent = Readonly<{ event: string; properties: Readonly<Record<string, unknown>> }>;

/**
 * The captured events named in `names`, in capture order, each with its decoded `properties`. A spec uses it to
 * assert an event's exact properties, where the summary only says whether a string appeared.
 */
export const uiReadPostHogEvents: BrowserCommand<[names: readonly string[]], readonly PostHogCapturedEvent[]> = (
  commandContext,
  names,
) =>
  sessionFor(commandContext)
    .posthogEvents.filter(({ event }) => names.includes(event))
    .map(({ event, decoded }) => {
      const [line = '{}'] = decoded.split('\n');
      const parsed = JSON.parse(line) as { readonly properties?: Readonly<Record<string, unknown>> };
      return { event, properties: parsed.properties ?? {} };
    });

/** Release a response parked mid-stream; omit `turn` for the newest one. */
export const uiReleaseAgentHostGatewayFixture: BrowserCommand<[turn?: string]> = (commandContext, turn) => {
  releaseGate(
    sessionFor(commandContext),
    'stream',
    turn,
    'Agent-host gateway completion is not waiting at its deterministic gate.',
  );
};

/** Hold the next request at its entry, before the gateway answers a single byte (F1). */
export const uiHoldNextAgentHostGatewayRequest: BrowserCommand = (commandContext) => {
  sessionFor(commandContext).agentHostGatewayRequestHold = true;
};

/** Release a request parked at its entry; omit `turn` for the newest one. */
export const uiReleaseAgentHostGatewayRequest: BrowserCommand<[turn?: string]> = (commandContext, turn) => {
  releaseGate(
    sessionFor(commandContext),
    'request',
    turn,
    'No agent-host gateway request is waiting at its entry gate.',
  );
};

/**
 * What the fixture holds and what it has been asked (F5).
 *
 * `parked.length` is the pending count, and `turns` separates *asks* of a turn
 * from its agent-loop continuations — one ask per attempt is the contract a
 * cumulative request total cannot express.
 */
export const uiReadAgentHostGatewayState: BrowserCommand<[], AgentHostGatewayState> = (commandContext) => {
  const session = sessionFor(commandContext);
  return {
    parked: session.agentHostGatewayGates.map(({ kind, turn }) => ({ kind, turn })),
    turns: session.agentHostGatewayWalk?.counts() ?? [],
    emitted: [...session.agentHostGatewayEmitted],
  };
};

/**
 * Wait until a request is parked at a gate, and answer which one (F2).
 *
 * A gated row used to release blind and fail inside the fixture when nothing
 * was waiting yet; the release keeps that throw, and this is the wait.
 */
export const uiWaitForAgentHostGatewayGate: BrowserCommand<
  [match?: { readonly kind?: 'request' | 'stream'; readonly turn?: string }, timeoutMilliseconds?: number],
  AgentHostGatewayGate
> = async (commandContext, match = {}, timeoutMilliseconds = 30_000) => {
  const session = sessionFor(commandContext);
  const deadline = Date.now() + timeoutMilliseconds;
  for (;;) {
    const parked = session.agentHostGatewayGates.find(
      (gate) =>
        (match.kind === undefined || gate.kind === match.kind) &&
        (match.turn === undefined || gate.turn.includes(match.turn)),
    );
    if (parked) {
      return { kind: parked.kind, turn: parked.turn };
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `No agent-host gateway request parked at ${JSON.stringify(match)} within ${String(timeoutMilliseconds)}ms; parked: ${JSON.stringify(
          session.agentHostGatewayGates.map(({ kind, turn }) => ({ kind, turn })),
        )}`,
      );
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 25);
    });
  }
};

export const uiReadAgentHostGatewayRequests: BrowserCommand<[], unknown[]> = (commandContext) => [
  ...sessionFor(commandContext).agentHostGatewayRequests,
];

/* ---------------------------------------------------------------------------
 * AV-4: a real `tau serve` daemon, serving the real serve-mode SPA (rung 1).
 * ------------------------------------------------------------------------- */

type RunningTauServe = Awaited<ReturnType<typeof startTauServeFixture>>;
const tauServeFixtures = new Map<string, RunningTauServe>();

const tauServeFor = (commandContext: BrowserCommandContext): RunningTauServe => {
  const fixture = tauServeFixtures.get(commandContext.sessionId);
  if (!fixture) {
    throw new Error('The tau serve fixture is not running for this session.');
  }
  return fixture;
};

export const uiStartTauServeFixture: BrowserCommand<[options?: TauServeFixtureOptions], TauServeFixture> = async (
  commandContext,
  options = {},
) => {
  const session = sessionFor(commandContext);
  session.agentHostApiRequests.length = 0;
  await routeTauServeStack(session, session.context);
  const fixture = await startTauServeFixture(options);
  tauServeFixtures.set(commandContext.sessionId, fixture);
  return { origin: fixture.origin, workspace: fixture.workspace };
};

/**
 * Route one browser context as a `tau serve` page's stack needs: no Tau API, and the model catalog stubbed.
 *
 * @param session - Where the page's `/v1/chat/*` attempts are recorded.
 * @param context - The context to route: the session's, or an isolated secondary one.
 */
const routeTauServeStack = async (session: Session, context: ProviderContext): Promise<void> => {
  /* The API is absent from this stack by construction: a rung-1 turn goes
   * daemon-direct. Record any `/v1/chat/*` the page still tries so the vertical
   * can assert on the absence rather than on a silent 503. */
  await context.route(/\/v1\/chat\//u, async (route) => {
    session.agentHostApiRequests.push(new URL(route.request().url()).pathname);
    await route.fulfill({
      status: 503,
      body: '{}',
      headers: { 'content-type': 'application/json' },
    });
  });
  /* The model *catalog* is metadata, not the chat data path: the daemon needs a
   * resolved provider wire on the admission it is handed, and no API runs in
   * this stack. Stubbing it leaves the AV-4 assertion — that no `/v1/chat/*`
   * request is ever made — untouched. */
  await context.route(/\/v1\/models(?:\?|$)/u, async (route) => {
    const request = route.request();
    /* `getModels` fetches with `credentials: 'include'`, and a credentialed
     * response may not answer `*` — it must echo the requesting origin and
     * allow credentials, or the browser drops it before the page sees it. */
    const origin = request.headers()['origin'] ?? '*';
    const headers = {
      'content-type': 'application/json',
      'access-control-allow-origin': origin,
      'access-control-allow-credentials': 'true',
      'access-control-allow-headers': 'accept,content-type',
      'access-control-allow-methods': 'GET,OPTIONS',
    };
    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers });
      return;
    }
    await route.fulfill({
      status: 200,
      headers,
      body: JSON.stringify([
        {
          id: 'anthropic-claude-opus-4.8',
          providerKind: 'tau-hosted',
          name: 'Claude Opus 4.8',
          slug: 'claude-opus-4-8',
          recommended: true,
          default: true,
          model: 'claude-opus-4-8',
          provider: { id: 'anthropic', name: 'Anthropic' },
          details: {
            family: 'claude',
            families: ['claude'],
            contextWindow: 200_000,
            maxTokens: 64_000,
            cost: {
              inputTokens: 5,
              outputTokens: 25,
              cacheReadTokens: 0.5,
              cacheWriteTokens: 6.25,
            },
          },
          configuration: { streaming: true },
          support: {
            tools: true,
            toolChoice: true,
            modalities: { input: ['text', 'image'], output: ['text'] },
          },
        },
      ]),
    });
  });
};

export const uiReleaseTauServeGateway: BrowserCommand = (commandContext) => {
  tauServeFor(commandContext).release();
};

/** Whether the daemon's second provider request is parked before its final answer. */
export const uiIsTauServeGatewayHeld: BrowserCommand<[], boolean> = (commandContext) =>
  tauServeFor(commandContext).secondRequestHeld();

export const uiReadTauServeFile: BrowserCommand<[relativePath: string], string | undefined> = async (
  commandContext,
  relativePath,
) => readTauServeFile(tauServeFor(commandContext).workspace, relativePath);

export const uiListTauServeChats: BrowserCommand<[], readonly string[]> = async (commandContext) =>
  listTauServeChats(tauServeFor(commandContext).workspace);

/** HA3: unplug and replug the daemon; the page keeps its document while the daemon is gone. */
export const uiRestartTauServeFixture: BrowserCommand = async (commandContext) => {
  await tauServeFor(commandContext).restart();
};

export const uiStopTauServeFixture: BrowserCommand = async (commandContext) => {
  const fixture = tauServeFixtures.get(commandContext.sessionId);
  if (!fixture) {
    return;
  }
  tauServeFixtures.delete(commandContext.sessionId);
  /* The daemon's workspace is the only copy of the chats it ran (they never reach OPFS), so keep them for
   * `formal:logs` before disposal removes the workspace, as `uiCloseTarget` does for a daemon still running. */
  await captureChatLogs(fixture.workspace, chatLogDestination('ui-e2e', commandContext.testPath));
  await fixture.dispose();
};

export const uiCaptureTargetDiagnostics: BrowserCommand<[], TargetDiagnostics> = async (commandContext) => {
  const session = sessionFor(commandContext);
  const directory = resolve(outputRoot, commandContext.sessionId);
  await mkdir(directory, { recursive: true });
  let screenshot: string | undefined;
  try {
    const screenshotBytes = await session.primary.screenshot({
      fullPage: true,
    });
    screenshot = screenshotBytes.toString('base64');
  } catch (error) {
    session.pageErrors.push(`Screenshot capture failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  let tracePath: string | undefined;
  if (session.tracing) {
    tracePath = resolve(directory, 'trace.zip');
    await session.context.tracing.stop({ path: tracePath });
    session.tracing = false;
  }
  return {
    consoleMessages: session.consoleMessages,
    pageErrors: session.pageErrors,
    screenshot,
    tracePath,
    url: session.primary.url(),
    geospecWasm: await session.geospecWasm,
  };
};

export const uiNavigateTarget: BrowserCommand<
  [path: string, surface?: TargetSurface],
  Readonly<Record<string, string>>
> = async (commandContext, path, surface) => {
  const response = await pageFor(sessionFor(commandContext), surface).goto(new URL(path, testBaseURL).href);
  if (!response) {
    throw new Error('UI E2E navigation did not return a document response.');
  }
  return response.headers();
};

export const uiReloadTarget: BrowserCommand<[surface?: TargetSurface]> = async (commandContext, surface) => {
  await pageFor(sessionFor(commandContext), surface).reload();
};

export const uiQualifyWebGpu: BrowserCommand<[profile: TargetWebGpuProfile], TargetWebGpuQualificationReport> = async (
  commandContext,
  profile,
) => {
  const session = sessionFor(commandContext);
  const page = session.primary;
  const pageReport = await page.evaluate(async (expectedProfile) => {
    type CompilationMessage = {
      readonly message?: string;
      readonly type: string;
    };
    type GpuBuffer = {
      destroy(): void;
      getMappedRange(): ArrayBuffer;
      mapAsync(mode: number): Promise<void>;
      unmap(): void;
    };
    type GpuDevice = {
      readonly lost: Promise<{
        readonly message?: string;
        readonly reason: string;
      }>;
      readonly queue: {
        onSubmittedWorkDone(): Promise<void>;
        submit(commands: readonly unknown[]): void;
      };
      addEventListener(
        type: 'uncapturederror',
        listener: (event: { readonly error?: { readonly message?: string } }) => void,
      ): void;
      removeEventListener(
        type: 'uncapturederror',
        listener: (event: { readonly error?: { readonly message?: string } }) => void,
      ): void;
      createBindGroup(descriptor: unknown): unknown;
      createBuffer(descriptor: { readonly size: number; readonly usage: number }): GpuBuffer;
      createCommandEncoder(): {
        beginComputePass(): {
          dispatchWorkgroups(count: number): void;
          end(): void;
          setBindGroup(index: number, bindGroup: unknown): void;
          setPipeline(pipeline: unknown): void;
        };
        copyBufferToBuffer(
          source: GpuBuffer,
          sourceOffset: number,
          target: GpuBuffer,
          targetOffset: number,
          size: number,
        ): void;
        finish(): unknown;
      };
      createComputePipeline(descriptor: unknown): {
        getBindGroupLayout(index: number): unknown;
      };
      createShaderModule(descriptor: { readonly code: string }): {
        getCompilationInfo(): Promise<{
          readonly messages: readonly CompilationMessage[];
        }>;
      };
      destroy(): void;
      popErrorScope(): Promise<{ readonly message?: string } | null>;
      pushErrorScope(filter: 'validation'): void;
    };
    type GpuAdapter = {
      readonly info?: {
        readonly architecture?: string;
        readonly description?: string;
        readonly device?: string;
        readonly vendor?: string;
      };
      readonly isFallbackAdapter?: boolean;
      requestDevice(): Promise<GpuDevice>;
    };
    type GpuNavigator = Navigator & {
      readonly gpu?: { requestAdapter(): Promise<GpuAdapter | null> };
    };
    type GpuConstants = typeof globalThis & {
      readonly GPUBufferUsage?: {
        readonly COPY_DST: number;
        readonly COPY_SRC: number;
        readonly MAP_READ: number;
        readonly STORAGE: number;
      };
      readonly GPUMapMode?: { readonly READ: number };
    };

    const qualificationErrors: string[] = [];
    const uncapturedErrors: string[] = [];
    const targetUrl = location.href;
    if (targetUrl === 'about:blank') {
      qualificationErrors.push('WebGPU qualification cannot run against about:blank.');
    }
    if (!isSecureContext) {
      qualificationErrors.push(`WebGPU qualification requires a secure context; received ${targetUrl}.`);
    }

    const { gpu } = navigator as GpuNavigator;
    const adapter = await gpu?.requestAdapter();
    const adapterInfo = adapter?.info;
    const explicitAdapter = adapter
      ? {
          architecture: adapterInfo?.architecture ?? '',
          description: adapterInfo?.description ?? '',
          device: adapterInfo?.device ?? '',
          fallback: adapter.isFallbackAdapter,
          vendor: adapterInfo?.vendor ?? '',
        }
      : undefined;
    const base = {
      profile: expectedProfile,
      secureContext: isSecureContext,
      targetUrl,
      userAgent: navigator.userAgent,
      hasNavigatorGpu: gpu !== undefined,
      adapterAvailable: adapter !== null && adapter !== undefined,
      adapter: explicitAdapter,
      deviceAvailable: false,
      validShaderErrors: 0,
      invalidShaderErrors: 0,
      expectedValidationError: undefined as string | undefined,
      computeReadback: undefined as number | undefined,
      expectedDeviceLossReason: undefined as string | undefined,
      uncapturedErrors,
      qualificationErrors,
    };

    if (expectedProfile === 'disabled') {
      if (adapter) {
        qualificationErrors.push('Disabled WebGPU profile returned an adapter.');
      }
      return base;
    }
    if (!gpu) {
      qualificationErrors.push('navigator.gpu is unavailable.');
      return base;
    }
    if (!adapter) {
      qualificationErrors.push('navigator.gpu.requestAdapter() returned null.');
      return base;
    }

    const device = await adapter.requestDevice();
    const onUncapturedError = (event: { readonly error?: { readonly message?: string } }): void => {
      uncapturedErrors.push(event.error?.message ?? 'Unknown WebGPU uncaptured error.');
    };
    device.addEventListener('uncapturederror', onUncapturedError);
    const loss = device.lost;
    let storage: GpuBuffer | undefined;
    let readback: GpuBuffer | undefined;
    try {
      const valid = device.createShaderModule({
        code: `@group(0) @binding(0) var<storage, read_write> output: array<u32>;
@compute @workgroup_size(1) fn main() { output[0] = 42u; }`,
      });
      device.pushErrorScope('validation');
      const invalid = device.createShaderModule({
        code: '@compute fn broken(',
      });
      const [validInfo, invalidInfo] = await Promise.all([valid.getCompilationInfo(), invalid.getCompilationInfo()]);
      const expectedValidationError = await device.popErrorScope();
      base.validShaderErrors = validInfo.messages.filter(({ type }) => type === 'error').length;
      base.invalidShaderErrors = invalidInfo.messages.filter(({ type }) => type === 'error').length;
      base.expectedValidationError = expectedValidationError?.message;
      if (base.validShaderErrors !== 0) {
        qualificationErrors.push(`Valid WGSL emitted ${base.validShaderErrors} compilation errors.`);
      }
      if (base.invalidShaderErrors === 0) {
        qualificationErrors.push('Invalid WGSL emitted no compilation errors.');
      }
      if (!base.expectedValidationError) {
        qualificationErrors.push('Invalid WGSL did not produce a scoped validation error.');
      }

      const constants = globalThis as GpuConstants;
      const usage = constants.GPUBufferUsage;
      const mapMode = constants.GPUMapMode;
      if (!usage || !mapMode) {
        qualificationErrors.push('WebGPU buffer constants are unavailable.');
      } else {
        storage = device.createBuffer({
          size: 4,
          usage: usage.STORAGE + usage.COPY_SRC,
        });
        readback = device.createBuffer({
          size: 4,
          usage: usage.MAP_READ + usage.COPY_DST,
        });
        const pipeline = device.createComputePipeline({
          compute: { entryPoint: 'main', module: valid },
          layout: 'auto',
        });
        const bindGroup = device.createBindGroup({
          entries: [{ binding: 0, resource: { buffer: storage } }],
          layout: pipeline.getBindGroupLayout(0),
        });
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginComputePass();
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, bindGroup);
        pass.dispatchWorkgroups(1);
        pass.end();
        encoder.copyBufferToBuffer(storage, 0, readback, 0, 4);
        device.queue.submit([encoder.finish()]);
        await device.queue.onSubmittedWorkDone();
        await readback.mapAsync(mapMode.READ);
        base.computeReadback = new Uint32Array(readback.getMappedRange())[0];
        readback.unmap();
        if (base.computeReadback !== 42) {
          qualificationErrors.push(`WebGPU compute returned ${String(base.computeReadback)} instead of 42.`);
        }
      }
    } catch (error) {
      qualificationErrors.push(error instanceof Error ? error.message : String(error));
    } finally {
      storage?.destroy();
      readback?.destroy();
      device.destroy();
      const lost = await loss;
      base.expectedDeviceLossReason = lost.reason;
      if (lost.reason !== 'destroyed') {
        qualificationErrors.push(`WebGPU device loss reason was '${lost.reason}', expected 'destroyed'.`);
      }
      device.removeEventListener('uncapturederror', onUncapturedError);
    }

    return { ...base, deviceAvailable: true };
  }, profile);

  const adapterClass = pageReport.adapter ? classifyWebGpuAdapter(pageReport.adapter) : undefined;
  const qualificationErrors = [...pageReport.qualificationErrors];
  if (profile !== 'disabled' && adapterClass !== profile) {
    qualificationErrors.push(`Expected ${profile} WebGPU, received ${adapterClass ?? 'no'} adapter.`);
  }
  const browser = commandContext.context.browser();
  const browserVersion = browser?.version() ?? 'unknown';
  let browserGpuDiagnostics: string | undefined;
  try {
    const cdpBrowser = browser as unknown as {
      // eslint-disable-next-line @typescript-eslint/naming-convention -- Playwright's public API uses this initialism.
      newBrowserCDPSession(): Promise<{
        detach(): Promise<void>;
        send(method: string): Promise<unknown>;
      }>;
    };
    const cdp = await cdpBrowser.newBrowserCDPSession();
    browserGpuDiagnostics = JSON.stringify(await cdp.send('SystemInfo.getInfo'));
    await cdp.detach();
  } catch {
    // CDP diagnostics are supplementary; adapter/device execution remains the qualification authority.
  }
  const launchFingerprint = JSON.stringify({
    adapter: pageReport.adapter,
    args: webGpuLaunchArguments(profile),
    browserVersion,
    platform: `${process.platform}-${process.arch}-${release()}`,
    profile,
  });
  const report = {
    ...pageReport,
    adapterClass,
    browserGpuDiagnostics,
    browserVersion,
    hostPlatform: `${process.platform}-${process.arch}-${release()}`,
    launchFingerprint,
    qualificationErrors,
  } as const;
  const directory = resolve(outputRoot, commandContext.sessionId);
  await mkdir(directory, { recursive: true });
  await writeFile(resolve(directory, `webgpu-qualification-${profile}.json`), `${JSON.stringify(report, null, 2)}\n`);
  return report;
};

export const uiSetViewport: BrowserCommand<[viewport: TargetViewport, surface?: TargetSurface]> = async (
  commandContext,
  viewport,
  surface,
) => {
  await pageFor(sessionFor(commandContext), surface).setViewportSize(viewport);
};

export const uiEmulateColorScheme: BrowserCommand<
  [colorScheme: 'dark' | 'light' | 'no-preference', surface?: TargetSurface]
> = async (commandContext, colorScheme, surface) => {
  await pageFor(sessionFor(commandContext), surface).emulateMedia({
    colorScheme,
  });
};

export const uiEmulateContrast: BrowserCommand<[contrast: 'more' | 'no-preference', surface?: TargetSurface]> = async (
  commandContext,
  contrast,
  surface,
) => {
  await pageFor(sessionFor(commandContext), surface).emulateMedia({ contrast });
};

export const uiEmulateReducedMotion: BrowserCommand<
  [reducedMotion: 'no-preference' | 'reduce', surface?: TargetSurface]
> = async (commandContext, reducedMotion, surface) => {
  await pageFor(sessionFor(commandContext), surface).emulateMedia({ reducedMotion });
};

/** CDP sessions holding a page's safe-area override; an override lasts only while its session stays attached. */
const safeAreaSessions = new WeakMap<TargetPage, CdpSession>();

/**
 * Emulate a device's safe-area insets (`env(safe-area-inset-*)`, CSS pixels) through Chromium's
 * `Emulation.setSafeAreaInsetsOverride`, or clear the override with `null`. Chromium reports the override through
 * `env()` whatever the page's `viewport-fit`, where iOS reports insets only under `viewport-fit=cover`.
 */
export const uiEmulateSafeAreaInsets: BrowserCommand<
  [
    insets: { readonly top?: number; readonly right?: number; readonly bottom?: number; readonly left?: number } | null,
    surface?: TargetSurface,
  ]
> = async (commandContext, insets, surface) => {
  const session = sessionFor(commandContext);
  const page = pageFor(session, surface);
  let cdp = safeAreaSessions.get(page);
  if (!cdp) {
    cdp = await session.context.newCDPSession(page);
    safeAreaSessions.set(page, cdp);
  }
  const values = insets ?? {};
  await cdp.send('Emulation.setSafeAreaInsetsOverride', {
    insets: {
      top: values.top ?? 0,
      topMax: values.top ?? 0,
      right: values.right ?? 0,
      rightMax: values.right ?? 0,
      bottom: values.bottom ?? 0,
      bottomMax: values.bottom ?? 0,
      left: values.left ?? 0,
      leftMax: values.left ?? 0,
    },
  });
};

export const uiEmulateForcedColors: BrowserCommand<[forcedColors: 'active' | 'none', surface?: TargetSurface]> = async (
  commandContext,
  forcedColors,
  surface,
) => {
  await pageFor(sessionFor(commandContext), surface).emulateMedia({
    forcedColors,
  });
};

export const uiClickTarget: BrowserCommand<
  [selector: string, options?: TargetClickOptions, surface?: TargetSurface]
> = async (commandContext, selector, options, surface) => {
  const { touch = false, ...clickOptions } = options ?? {};
  const locator = pageFor(sessionFor(commandContext), surface).locator(selector);
  // A tap takes the options a touch has: where on the element, whether to skip the actionability checks, how long.
  const { position, force, timeout } = clickOptions;
  await (touch ? locator.tap({ position, force, timeout }) : locator.click(clickOptions));
};

export const uiFillTarget: BrowserCommand<[selector: string, value: string, surface?: TargetSurface]> = async (
  commandContext,
  selector,
  value,
  surface,
) => {
  await pageFor(sessionFor(commandContext), surface).locator(selector).fill(value);
};

export const uiTypeTarget: BrowserCommand<[selector: string, value: string, surface?: TargetSurface]> = async (
  commandContext,
  selector,
  value,
  surface,
) => {
  await pageFor(sessionFor(commandContext), surface).locator(selector).pressSequentially(value);
};

export const uiPressTarget: BrowserCommand<[selector: string, key: string, surface?: TargetSurface]> = async (
  commandContext,
  selector,
  key,
  surface,
) => {
  await pageFor(sessionFor(commandContext), surface).locator(selector).press(key);
};

export const uiHoverTarget: BrowserCommand<[selector: string, surface?: TargetSurface]> = async (
  commandContext,
  selector,
  surface,
) => {
  await pageFor(sessionFor(commandContext), surface).locator(selector).hover();
};

export const uiFocusTarget: BrowserCommand<[selector: string, surface?: TargetSurface]> = async (
  commandContext,
  selector,
  surface,
) => {
  await pageFor(sessionFor(commandContext), surface).locator(selector).focus();
};

export const uiScrollTarget: BrowserCommand<[selector: string, surface?: TargetSurface]> = async (
  commandContext,
  selector,
  surface,
) => {
  await pageFor(sessionFor(commandContext), surface).locator(selector).scrollIntoViewIfNeeded();
};

export const uiDragTarget: BrowserCommand<[source: string, target: string, surface?: TargetSurface]> = async (
  commandContext,
  source,
  target,
  surface,
) => {
  const page = pageFor(sessionFor(commandContext), surface);
  await page.locator(source).dragTo(page.locator(target));
};

export const uiReadTarget: BrowserCommand<
  [selector: string, options?: TargetReadOptions, surface?: TargetSurface],
  TargetState
> = async (commandContext, selector, options, surface) => {
  /*
   * One read never waits. Every spec polls this, mostly for a change: an element appearing, leaving or re-rendering.
   * Locator getters such as `getAttribute` wait up to the context's 10 s action timeout for the selector to match
   * again, so a read that counted an element which then left blocked for 10 s and threw. Vitest 4's `expect.poll`
   * waited for it and then made one more attempt past its deadline; Vitest 5 rejects at the deadline instead, so the
   * blocked read failed the wait (#3077). The read takes the matches present now as handles and reads the first one.
   */
  const handles = await pageFor(sessionFor(commandContext), surface).locator(selector).elementHandles();
  const [first] = handles;
  try {
    if (!first) {
      return {
        attributes: {},
        className: '',
        count: 0,
        focused: false,
        text: null,
        visible: false,
      };
    }
    const attributes = Object.fromEntries(
      await Promise.all(
        (options?.attributes ?? []).map(async (name) => [name, await first.getAttribute(name)] as const),
      ),
    );
    let value: string | undefined;
    try {
      value = await first.inputValue();
    } catch {
      // Non-input elements have no value.
    }
    return {
      attributes,
      boundingBox: (await first.boundingBox()) ?? undefined,
      className: (await first.getAttribute('class')) ?? '',
      count: handles.length,
      focused: await first.evaluate((element) => element === document.activeElement),
      text: await first.textContent(),
      value,
      visible: await first.isVisible(),
    };
  } finally {
    await Promise.all(handles.map(async (handle) => handle.dispose()));
  }
};

export const uiEvaluateTarget: BrowserCommand<
  [source: string, argument?: unknown, surface?: TargetSurface],
  unknown
> = async (commandContext, source, argument, surface) =>
  pageFor(sessionFor(commandContext), surface).evaluate(
    ({ argument: value, source: functionSource }) =>
      (globalThis.eval(`(${functionSource})`) as (input: unknown) => unknown)(value),
    { argument, source },
  );

export const uiEvaluateTargetLocator: BrowserCommand<
  [selector: string, source: string, argument?: unknown, surface?: TargetSurface],
  unknown
> = async (commandContext, selector, source, argument, surface) =>
  pageFor(sessionFor(commandContext), surface)
    .locator(selector)
    .evaluate(
      (element, payload) =>
        (globalThis.eval(`(${payload.source})`) as (target: Element, input: unknown) => unknown)(
          element,
          payload.argument,
        ),
      { argument, source },
    );

/**
 * Put the target in another flag state for the rest of this test. Must run before the test's first navigation:
 * the app reads its flag state once, when the page loads.
 */
export const uiSetFlagState: BrowserCommand<[state: FlagStateName]> = async (commandContext, state) => {
  await sessionFor(commandContext).context.addInitScript({ content: flagStateInitScript(resolveFlagState(state)) });
};

export const uiAddInitScript: BrowserCommand<[source: string, argument?: unknown]> = async (
  commandContext,
  source,
  argument,
) => {
  await sessionFor(commandContext).primary.addInitScript({
    content: `(${source})(${JSON.stringify(argument)})`,
  });
};

/**
 * Registers an init script on the whole context rather than one page.
 *
 * `uiAddInitScript` installs on the primary page, so a page opened later — the
 * cold offline start — would evaluate without it.
 */
export const uiAddContextInitScript: BrowserCommand<[source: string, argument?: unknown]> = async (
  commandContext,
  source,
  argument,
) => {
  await sessionFor(commandContext).context.addInitScript({
    content: `(${source})(${JSON.stringify(argument)})`,
  });
};

/** Each target context's requests that `uiDelayTargetRequests` held, by URL, in the order they were held. */
const delayedTargetRequests = new WeakMap<object, string[]>();

/**
 * Each target context's open gate, shared by its holds until release: the requests held until
 * `uiReleaseTargetRequests`, and whether it was released.
 */
const targetRequestGates = new WeakMap<object, { released: boolean; readonly waiting: Array<() => void> }>();

/** A gate holds no request longer than this, so a row that fails before its release cannot leave the page hanging. */
const gateCeilingMilliseconds = 30_000;

/**
 * Holds every request of the target context whose URL matches `pattern` before it goes on (A0.10: a slow chunk): for
 * `milliseconds`, or with `'until-released'` until `uiReleaseTargetRequests` (at most 30 s), so a row's acts can be
 * ordered before what the request starts rather than raced against a fixed time. Routing turns the context's HTTP
 * cache off, so a reload fetches the chunk again and is held. The delay stays for the rest of the session.
 */
export const uiDelayTargetRequests: BrowserCommand<[pattern: string, milliseconds: number | 'until-released']> = async (
  commandContext,
  pattern,
  milliseconds,
) => {
  const session = sessionFor(commandContext);
  const held = delayedTargetRequests.get(session.context) ?? [];
  delayedTargetRequests.set(session.context, held);
  /* Holds until release share the context's open gate, so one release lets them all go on; after a release, a new
     hold opens a new gate. */
  const open = targetRequestGates.get(session.context);
  const gate = open?.released === false ? open : { released: false, waiting: [] as Array<() => void> };
  if (milliseconds === 'until-released') {
    targetRequestGates.set(session.context, gate);
  }
  await session.context.route(new RegExp(pattern, 'u'), async (route) => {
    held.push(route.request().url());
    await new Promise<void>((resolve) => {
      if (milliseconds !== 'until-released') {
        setTimeout(resolve, milliseconds);
        return;
      }
      if (gate.released) {
        resolve();
        return;
      }
      gate.waiting.push(resolve);
      setTimeout(resolve, gateCeilingMilliseconds);
    });
    await route.fallback();
  });
};

/** The deployment answers an adaptive-build row can give (adaptive app deployment mode W7). */
type DeploymentAnswerStub = 'funded' | 'unfunded';

const deploymentAnswerBodies: Record<DeploymentAnswerStub, unknown> = {
  funded: { version: 1, edition: 'cloud', billing: { funded: true, environment: 'development' }, maxAgeSeconds: 300 },
  unfunded: { version: 1, edition: 'self-host', billing: { funded: false }, maxAgeSeconds: 300 },
};

/**
 * Answer the page's `GET /v1/deployment` as a funded or an unfunded API does, for every page of the target context,
 * whatever else answers the API origin. Hold it first with `uiDelayTargetRequests` (registered after this) to make the
 * ask wait, or never call this to leave it to the API, or to the refusal of an absent one.
 */
export const uiRouteDeploymentAnswer: BrowserCommand<[answer: DeploymentAnswerStub]> = async (
  commandContext,
  answer,
) => {
  await routeDeploymentAnswer(sessionFor(commandContext).context, answer);
};

const routeDeploymentAnswer = async (context: ProviderContext, answer: DeploymentAnswerStub): Promise<void> => {
  await context.route(/\/v1\/deployment(?:\?|$)/u, async (route, request) => {
    await route.fulfill({
      status: 200,
      headers: {
        'access-control-allow-credentials': 'true',
        'access-control-allow-origin': request.headers()['origin'] ?? new URL(testBaseURL).origin,
        'content-type': 'application/json',
        vary: 'origin',
      },
      body: JSON.stringify(deploymentAnswerBodies[answer]),
    });
  });
};

/** Whether this run is the adaptive web tier (`ui-e2e:test:e2e:adaptive` sets `TAU_E2E_ADAPTIVE_TIER`). */
export const uiIsAdaptiveTier: BrowserCommand<[], boolean> = () => process.env['TAU_E2E_ADAPTIVE_TIER'] === 'true';

/** What a seeded UI server's own API stand-in answers `GET /v1/deployment` with (W11). */
type SeededDeploymentAnswer = DeploymentAnswerStub | 'blackholed';

/** The UI servers `uiStartSeededServer` started, each with its API stand-in, stopped by `uiStopSeededServers`. */
const seededServers: Array<{ ui: ChildProcess; api: Server }> = [];

const listenOnFreePort = async (server: Server): Promise<number> =>
  new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        reject(new Error('The stand-in has no TCP port.'));
        return;
      }
      resolve(address.port);
    });
  });

const freePort = async (): Promise<number> => {
  const probe = createServer();
  const port = await listenOnFreePort(probe);
  await new Promise<void>((resolve) => {
    probe.close(() => {
      resolve();
    });
  });
  return port;
};

/**
 * Start a second UI server over the tier's build whose API is a stand-in of its own (adaptive app deployment mode
 * W11), so its root loader's server-side ask gets `answer` and its per-process cache starts empty. The stand-in answers
 * the deployment route (or holds it open, `blackholed`) for the server and the page alike, and every other API path
 * `404`, so the page is signed out. Returns the server's origin.
 */
export const uiStartSeededServer: BrowserCommand<[answer: SeededDeploymentAnswer], string> = async (
  _commandContext,
  answer,
) => {
  const api = createServer((request, response) => {
    const headers = {
      'access-control-allow-credentials': 'true',
      'access-control-allow-origin': request.headers.origin ?? '*',
      vary: 'origin',
    };
    if (/^\/v1\/deployment(?:\?|$)/u.test(request.url ?? '')) {
      if (answer === 'blackholed') {
        return; // Never answered: the server's deadline and the page's own end the wait.
      }
      response.writeHead(200, { ...headers, 'content-type': 'application/json' });
      response.end(JSON.stringify(deploymentAnswerBodies[answer]));
      return;
    }
    response.writeHead(404, headers);
    response.end();
  });
  const apiPort = await listenOnFreePort(api);
  const uiPort = await freePort();
  const origin = `http://localhost:${uiPort}`;
  const uiRoot = resolve(import.meta.dirname, '../../../ui');
  const environment: NodeJS.ProcessEnv = { ...process.env };
  environment['PORT'] = String(uiPort);
  environment['NODE_ENV'] = 'production';
  environment['TAU_DEBUG'] = 'true';
  environment['TAU_API_URL'] = `http://127.0.0.1:${apiPort}`;
  environment['TAU_WEBSOCKET_URL'] = `ws://127.0.0.1:${apiPort}`;
  environment['TAU_FRONTEND_URL'] = origin;
  environment['TAU_E2E_UI_BUILD_ROOT'] = resolve(uiRoot, process.env['TAU_E2E_UI_BUILD_DIRECTORY'] ?? 'build');
  const ui = spawn(
    'node',
    ['--import', '@oxc-node/core/register', resolve(import.meta.dirname, '../../production-server.ts')],
    { cwd: uiRoot, env: environment, stdio: 'inherit' },
  );
  seededServers.push({ ui, api });
  const deadline = Date.now() + 60_000;
  for (;;) {
    if (ui.exitCode !== null) {
      throw new Error(`The seeded UI server exited with ${ui.exitCode}.`);
    }
    try {
      const response = await fetch(`${origin}/health/build`);
      if (response.ok) {
        return origin;
      }
    } catch {
      /* Not listening yet. */
    }
    if (Date.now() > deadline) {
      throw new Error(`The seeded UI server at ${origin} did not start within 60 s.`);
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 250);
    });
  }
};

/** Stop every server `uiStartSeededServer` started. */
export const uiStopSeededServers: BrowserCommand = async () => {
  for (const { ui, api } of seededServers.splice(0)) {
    ui.kill('SIGTERM');
    api.closeAllConnections();
    api.close();
  }
};

/** Fetch a document as the server renders it, with no browser: its status, its HTML and how long it took. */
export const uiFetchDocument: BrowserCommand<
  [url: string],
  Readonly<{ status: number; html: string; milliseconds: number }>
> = async (_commandContext, url) => {
  const started = performance.now();
  const response = await fetch(url);
  const html = await response.text();
  return { status: response.status, html, milliseconds: performance.now() - started };
};

/** Refuse every request of the target context whose URL matches `pattern`, as a missing file refuses it. */
export const uiFailTargetRequests: BrowserCommand<[pattern: string]> = async (commandContext, pattern) => {
  const { context } = sessionFor(commandContext);
  await context.route(new RegExp(pattern, 'u'), async (route) => {
    await route.abort('failed');
  });
};

/**
 * The served build's Cloud chunk files (`cloud-surfaces.lazy.tsx` and only it), as URL paths, read from the build's
 * module-id manifest: `TAU_E2E_UI_BUILD_DIRECTORY` under `apps/ui`, else `build`.
 */
export const uiCloudChunkPaths: BrowserCommand<[], readonly string[]> = async () => {
  const directory = process.env['TAU_E2E_UI_BUILD_DIRECTORY'] ?? 'build';
  const manifest = JSON.parse(
    await readFile(resolve(import.meta.dirname, '../../../ui', directory, 'client-module-ids.json'), 'utf8'),
  ) as {
    readonly chunks: ReadonlyArray<{
      readonly fileName: string;
      readonly modules: ReadonlyArray<{ readonly id: string }>;
    }>;
  };
  return manifest.chunks
    .filter((chunk) => chunk.modules.some((module) => module.id.endsWith('app/cloud/cloud-surfaces.lazy.tsx')))
    .map((chunk) => `/${chunk.fileName}`);
};

/**
 * The served build's service worker precache list, as URL paths (`service-worker-precache.json`, written beside the
 * client output and never served): `TAU_E2E_UI_BUILD_DIRECTORY` under `apps/ui`, else `build`. A row checks that the
 * worker holds every one before it reads anything offline (offline PWA blueprint WP1).
 */
export const uiPrecacheUrls: BrowserCommand<[], readonly string[]> = async () => {
  const directory = process.env['TAU_E2E_UI_BUILD_DIRECTORY'] ?? 'build';
  const entries = JSON.parse(
    await readFile(resolve(import.meta.dirname, '../../../ui', directory, 'service-worker-precache.json'), 'utf8'),
  ) as ReadonlyArray<{ readonly url: string }>;
  return entries.map((entry) => entry.url);
};

/** Lets every request `uiDelayTargetRequests(pattern, 'until-released')` holds go on, and the later ones through. */
export const uiReleaseTargetRequests: BrowserCommand = async (commandContext) => {
  const gate = targetRequestGates.get(sessionFor(commandContext).context);
  if (gate === undefined) {
    return;
  }
  gate.released = true;
  for (const resolve of gate.waiting.splice(0)) {
    resolve();
  }
};

/** The URLs `uiDelayTargetRequests` held in the target context so far. */
export const uiReadDelayedTargetRequests: BrowserCommand = async (commandContext) =>
  delayedTargetRequests.get(sessionFor(commandContext).context) ?? [];

/** What `uiOpenBeforeHydration` did on the served page, before its scripts had hydrated it. */
export type TargetEarlyInput = {
  /** The input was on screen before `hydrated` matched, within the wait. */
  readonly found: boolean;
  /** `hydrated` matched before the last act (screenshot, typing, Enter) was done: the acts did not all happen before hydration. */
  readonly hydratedBeforeAct: boolean;
  /** The input's box and a screenshot of it (base64 PNG) at first sight, when asked for. */
  readonly box?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly before?: string;
  /** The same box once `hydrated` matched and `settle` passed, when asked for. */
  readonly after?: string;
};

/**
 * A15 frame rows (F7, H-f, H-g): open `path` without waiting for its load, find `input` on the served page and act on
 * it the moment it is visible, as a person typing at first paint would: type `text`, then press Enter, then type
 * `afterEnter`. With `screenshots`, the input's box is captured at first sight and again after hydration (caret
 * hidden), for a pixel comparison across adoption.
 */
export const uiOpenBeforeHydration: BrowserCommand<
  [
    request: {
      readonly path: string;
      readonly input: string;
      readonly hydrated: string;
      readonly text?: string;
      readonly enter?: boolean;
      readonly afterEnter?: string;
      readonly screenshots?: boolean;
      /** The box the screenshots clip to, when not the input's own. */
      readonly region?: string;
      readonly wait: number;
      readonly settle: number;
    },
  ],
  TargetEarlyInput
> = async (commandContext, request) => {
  const page = sessionFor(commandContext).primary;
  await page.goto(new URL(request.path, testBaseURL).href, { waitUntil: 'commit' });
  const input = page.locator(request.input).first();
  const isHydrated = async (): Promise<boolean> =>
    page.evaluate((selector) => document.querySelector(selector) !== null, request.hydrated);
  const found = await input
    .waitFor({ state: 'visible', timeout: request.wait })
    .then(() => true)
    .catch(() => false);
  if (!found) {
    return { found: false, hydratedBeforeAct: await isHydrated() };
  }
  const hydratedAtSight = await isHydrated();
  const boxed = request.region === undefined ? input : page.locator(request.region).first();
  const box = (await boxed.boundingBox()) ?? undefined;
  const shot = async (clip: NonNullable<typeof box>): Promise<string> => {
    const bytes = await page.screenshot({ clip, caret: 'hide' });
    return bytes.toString('base64');
  };
  const before = request.screenshots && box ? await shot(box) : undefined;
  if (request.text !== undefined) {
    await input.focus();
    await page.keyboard.type(request.text);
  }
  if (request.enter) {
    await page.keyboard.press('Enter');
  }
  if (request.afterEnter !== undefined) {
    await page.keyboard.type(request.afterEnter);
  }
  const hydratedBeforeAct = hydratedAtSight || (await isHydrated());
  let after: string | undefined;
  if (request.screenshots && box) {
    await page.waitForSelector(request.hydrated, { timeout: 60_000 });
    await page.waitForTimeout(request.settle);
    after = await shot(box);
  }
  return { found, hydratedBeforeAct, box, before, after };
};

/** The client entry's module, as the build names it (`/assets/entry.client-<hash>.js`). */
const entryChunkRequest = /\/assets\/entry\.client-[^/?]+\.js(?:\?.*)?$/u;

/** Answer the entry's own fetch with 500 (B28), so the bundle never runs; `false` serves it again. */
const failEntryChunk = async (route: Parameters<Parameters<ProviderContext['route']>[1]>[0]): Promise<void> => {
  await route.fulfill({ status: 500, contentType: 'text/plain', body: 'entry chunk refused by the test' });
};

/**
 * Answer every request for the client entry chunk with 500 (T-B28.3), so the page has its server-rendered document and
 * no bundle; `false` lets the entry load again.
 */
export const uiFailEntryChunk: BrowserCommand<[fail: boolean]> = async (commandContext, fail) => {
  const { context } = sessionFor(commandContext);
  await (fail ? context.route(entryChunkRequest, failEntryChunk) : context.unroute(entryChunkRequest, failEntryChunk));
};

/** Cuts the context off from the network, so a cached shell is all a navigation can be served from. */
export const uiSetTargetOffline: BrowserCommand<[offline: boolean]> = async (commandContext, offline) => {
  const session = sessionFor(commandContext);
  session.offline = offline;
  await session.context.setOffline(offline);
};

/** What a load whose document was held on the network saw (U24, cloud-load row K-f); times from the navigation's origin. */
export type TargetStalledDocumentLoad = {
  /** Requests for the document the route held, the service worker's own fetch included. */
  readonly stalledRequests: number;
  readonly firstContentfulPaint: number;
  readonly responseStart: number;
};

/**
 * Open `path` on the primary page while every request for that document is held `stall` ms before it goes on to
 * the server (U24, K-f). Chromium routes a service worker's own fetches through the context, so an installed
 * offline shell's network-first fetch is held too. Waits for the first contentful paint, however late, so a stall
 * the page cannot beat is read as a paint time, never as a navigation timeout.
 */
export const uiOpenWithStalledDocument: BrowserCommand<
  [path: string, stall: number],
  TargetStalledDocumentLoad
> = async (commandContext, path, stall) => {
  const session = sessionFor(commandContext);
  const url = new URL(path, testBaseURL);
  let stalledRequests = 0;
  const matches = (candidate: URL): boolean =>
    candidate.origin === url.origin &&
    (candidate.pathname === url.pathname || candidate.pathname === `${url.pathname}/`);
  const hold = async (route: Parameters<Parameters<ProviderContext['route']>[1]>[0]): Promise<void> => {
    stalledRequests += 1;
    await new Promise((resolve) => {
      setTimeout(resolve, stall);
    });
    /* The page may be gone by now: a late answer nobody waits for is dropped. */
    await route.fallback().catch(() => undefined);
  };
  await session.context.route(matches, hold);
  try {
    const timeout = stall + 30_000;
    await session.primary.goto(url.href, { waitUntil: 'commit', timeout });
    const timing = await session.primary.waitForFunction(
      () => {
        const [paint] = performance.getEntriesByName('first-contentful-paint');
        const [navigation] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
        return paint !== undefined && navigation !== undefined
          ? { firstContentfulPaint: paint.startTime, responseStart: navigation.responseStart }
          : false;
      },
      undefined,
      { timeout },
    );
    const { firstContentfulPaint, responseStart } = (await timing.jsonValue()) as Omit<
      TargetStalledDocumentLoad,
      'stalledRequests'
    >;
    return { stalledRequests, firstContentfulPaint, responseStart };
  } finally {
    await session.context.unroute(matches, hold);
  }
};

/**
 * Route the API origin to a GitHub-linked project's far side for this context
 * (R15): a signed-in session, one GitHub account with one writable empty
 * repository, and the git proxy served by `git http-backend`. Call it before
 * the first navigation, so the page's first session read is answered.
 */
export const uiStartLinkedGithubFixture: BrowserCommand<[], TargetLinkedGithub> = async (commandContext) => {
  const session = sessionFor(commandContext);
  if (session.linkedGithub) {
    throw new Error('This target already has a linked GitHub fixture.');
  }
  session.linkedGithub = await startLinkedGithubFixture({
    context: session.context,
    apiOrigin: new URL(tauApiUrl).origin,
    pageOrigin: testBaseURL,
    isOffline: () => session.offline === true,
  });
  return session.linkedGithub.describe();
};

/**
 * Press a control that leaves for GitHub's authorize flow, finish that flow as
 * one of the two GitHub test identities, and return once the page is back on
 * Tau (C10, A4; R17). The identity's secrets are read and typed here, never
 * sent to the spec, and the context's trace is stopped first: a trace records
 * every filled value, and CI uploads it.
 *
 * Resolves with the `prompt` the authorize request carried, read off the wire,
 * including when GitHub first sends a signed-out browser to `/login` with the
 * authorize address in `return_to`.
 */
export const uiAuthorizeGithub: BrowserCommand<
  [identity: TargetGithubIdentity, trigger: string],
  TargetGithubAuthorization
> = async (commandContext, identity, trigger) => {
  const session = sessionFor(commandContext);
  if (session.tracing) {
    session.tracing = false;
    await session.context.tracing.stop();
  }
  const page = session.primary;
  const prompts: string[] = [];
  const observe = (request: { url: () => string }): void => {
    const url = new URL(request.url());
    if (url.hostname !== 'github.com') {
      return;
    }
    const returnTo = url.pathname === '/login' ? url.searchParams.get('return_to') : null;
    const authorize = returnTo === null ? url : new URL(returnTo, 'https://github.com');
    if (authorize.pathname === '/login/oauth/authorize') {
      prompts.push(authorize.searchParams.get('prompt') ?? '');
    }
  };
  page.on('request', observe);
  try {
    await page.locator(trigger).click();
    const tau = new URL(testBaseURL).origin;
    await completeGithubAuthorization(page, identity, (url) => url.origin === tau);
  } finally {
    page.off('request', observe);
  }
  const prompt = prompts.find((value) => value !== '');
  return prompt === undefined ? {} : { prompt };
};

/** What reached the linked GitHub fixture's repository so far. */
export const uiReadLinkedGithubFixture: BrowserCommand<[], TargetLinkedGithubState> = async (commandContext) => {
  const fixture = sessionFor(commandContext).linkedGithub;
  if (!fixture) {
    throw new Error('This target has no linked GitHub fixture; call uiStartLinkedGithubFixture first.');
  }
  return fixture.read();
};

export const uiWaitForTarget: BrowserCommand<
  [source: string, argument?: unknown, timeout?: number, surface?: TargetSurface]
> = async (commandContext, source, argument, timeout, surface) => {
  await pageFor(sessionFor(commandContext), surface).waitForFunction(
    ({ argument: value, source: functionSource }) =>
      (globalThis.eval(`(${functionSource})`) as (input: unknown) => unknown)(value),
    { argument, source },
    { timeout },
  );
};

export const uiKeyboardPress: BrowserCommand<[key: string, surface?: TargetSurface]> = async (
  commandContext,
  key,
  surface,
) => {
  await pageFor(sessionFor(commandContext), surface).keyboard.press(key);
};

export const uiMouseMove: BrowserCommand<
  [x: number, y: number, options?: TargetMouseOptions, surface?: TargetSurface]
> = async (commandContext, x, y, options, surface) => {
  await pageFor(sessionFor(commandContext), surface).mouse.move(x, y, options);
};

export const uiMouseDown: BrowserCommand<
  [options?: { readonly button?: 'left' | 'middle' | 'right' }, surface?: TargetSurface]
> = async (commandContext, options, surface) => {
  await pageFor(sessionFor(commandContext), surface).mouse.down(options);
};

export const uiMouseUp: BrowserCommand<
  [options?: { readonly button?: 'left' | 'middle' | 'right' }, surface?: TargetSurface]
> = async (commandContext, options, surface) => {
  await pageFor(sessionFor(commandContext), surface).mouse.up(options);
};

export const uiMouseClick: BrowserCommand<
  [x: number, y: number, options?: TargetClickOptions, surface?: TargetSurface]
> = async (commandContext, x, y, options, surface) => {
  await pageFor(sessionFor(commandContext), surface).mouse.click(x, y, options);
};

export const uiScreenshotTarget: BrowserCommand<
  [selector?: string | null, artifactName?: string, surface?: TargetSurface],
  string
> = async (commandContext, selector, artifactName, surface) => {
  const page = pageFor(sessionFor(commandContext), surface);
  const bytes = selector
    ? await page.locator(selector).screenshot({ animations: 'disabled' })
    : await page.screenshot({ animations: 'disabled', fullPage: true });
  if (artifactName) {
    const safeName = artifactName.replaceAll(/[^a-zA-Z0-9._-]+/gu, '-');
    const path = resolve(outputRoot, commandContext.sessionId, safeName);
    await mkdir(resolve(path, '..'), { recursive: true });
    await writeFile(path, bytes);
  }
  return bytes.toString('base64');
};

export const uiSampleCameraDuringClick: BrowserCommand<[selector: string, frameCount: number], unknown[]> = async (
  commandContext,
  selector,
  frameCount,
) => {
  const page = sessionFor(commandContext).primary;
  const box = await page.locator(selector).boundingBox();
  if (!box) {
    throw new Error('Viewport gizmo bounding box is unavailable.');
  }

  const samples = page.evaluate(async (count) => {
    const bridge = globalThis.__TAU_SECTION_VIEW_TEST__;
    if (!bridge) {
      throw new Error('Graphics e2e bridge is not installed.');
    }
    const frames: unknown[] = [];
    for (let index = 0; index < count; index += 1) {
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          resolve();
        });
      });
      frames.push(bridge.getCamera());
    }
    return frames;
  }, frameCount);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  return samples;
};

// Installed only in an explicitly opted-in diagnostic worker before application startup.
const installProjectionAcquisitionProbe = (): {
  installed: boolean;
  constructors: { fileHandle: boolean; directoryHandle: boolean; blob: boolean };
} => {
  type Receipt = {
    path: string;
    identity: 'observed-path' | 'unqualified-basename' | 'unknown';
    getFileCalls: number;
    /** Milliseconds. */
    getFileDuration: number;
    arrayBufferCalls: number;
    /** Milliseconds. */
    arrayBufferDuration: number;
    bytes: number;
    pending: number;
  };
  type Sample = {
    operation: 'getFile' | 'arrayBuffer';
    path: string;
    identity: Receipt['identity'];
    stack: string | undefined;
    startedAt: number;
    completedAt?: number;
    bytes?: number;
    size?: number;
    error?: string;
  };
  const paths = new WeakMap<object, string>();
  const receipts = new Map<string, Receipt>();
  const samples: Sample[] = [];
  let unretainedReceiptCalls = 0;
  let targetSamples = 0;
  let unknownSamples = 0;
  let droppedTargetSamples = 0;
  let droppedUnknownSamples = 0;
  const constructors = {
    fileHandle: typeof FileSystemFileHandle !== 'undefined',
    directoryHandle: typeof FileSystemDirectoryHandle !== 'undefined',
    blob: typeof Blob !== 'undefined',
  };
  if (!constructors.blob) {
    return { installed: false, constructors };
  }
  const receiptOf = (path: string, identity: Receipt['identity']): Receipt | undefined => {
    let receipt = receipts.get(path);
    if (receipt === undefined && receipts.size < 16) {
      receipt = {
        path,
        identity,
        getFileCalls: 0,
        getFileDuration: 0,
        arrayBufferCalls: 0,
        arrayBufferDuration: 0,
        bytes: 0,
        pending: 0,
      };
      receipts.set(path, receipt);
    }
    if (receipt === undefined) {
      unretainedReceiptCalls++;
    }
    return receipt;
  };
  const sampleOf = (
    operation: Sample['operation'],
    path: string,
    identity: Receipt['identity'],
  ): Sample | undefined => {
    if (identity === 'unknown') {
      if (unknownSamples >= 4) {
        droppedUnknownSamples++;
        return undefined;
      }
      unknownSamples++;
    } else {
      if (targetSamples >= 16) {
        droppedTargetSamples++;
        return undefined;
      }
      targetSamples++;
    }
    const sample: Sample = {
      operation,
      path,
      identity,
      stack: new Error('Acquisition caller').stack?.slice(0, 4096),
      startedAt: performance.timeOrigin + performance.now(),
    };
    samples.push(sample);
    return sample;
  };
  const directory = constructors.directoryHandle ? FileSystemDirectoryHandle.prototype.getDirectoryHandle : undefined;
  const handle = constructors.directoryHandle ? FileSystemDirectoryHandle.prototype.getFileHandle : undefined;
  const getFile = constructors.fileHandle ? FileSystemFileHandle.prototype.getFile : undefined;
  const { arrayBuffer } = Blob.prototype;
  if (directory !== undefined && handle !== undefined) {
    FileSystemDirectoryHandle.prototype.getDirectoryHandle = async function (...args) {
      const result = await directory.apply(this, args);
      paths.set(result, `${paths.get(this) ?? this.name}/${args[0]}`);
      return result;
    };
    FileSystemDirectoryHandle.prototype.getFileHandle = async function (...args) {
      const result = await handle.apply(this, args);
      paths.set(result, `${paths.get(this) ?? this.name}/${args[0]}`);
      return result;
    };
  }
  if (getFile !== undefined) {
    FileSystemFileHandle.prototype.getFile = async function () {
      const observedPath = paths.get(this);
      const path = observedPath ?? this.name;
      if (!path.endsWith('/events.jsonl') && !(observedPath === undefined && path === 'events.jsonl')) {
        return getFile.call(this);
      }
      const identity = observedPath === undefined ? 'unqualified-basename' : 'observed-path';
      const receipt = receiptOf(path, identity);
      const sample = sampleOf('getFile', path, identity);
      const start = performance.now();
      if (receipt !== undefined) {
        receipt.getFileCalls++;
        receipt.pending++;
      }
      try {
        const file = await getFile.call(this);
        paths.set(file, path);
        return file;
      } catch (error) {
        if (sample !== undefined) {
          sample.error = String(error).slice(0, 4096);
        }
        throw error;
      } finally {
        if (sample !== undefined) {
          sample.completedAt = performance.timeOrigin + performance.now();
        }
        if (receipt !== undefined) {
          receipt.getFileDuration += performance.now() - start;
          receipt.pending--;
        }
      }
    };
  }
  Blob.prototype.arrayBuffer = async function () {
    const observedPath = paths.get(this);
    const name = 'name' in this && typeof this.name === 'string' ? this.name : undefined;
    if (observedPath === undefined && name !== undefined && name !== 'events.jsonl') {
      return arrayBuffer.call(this);
    }
    const path = observedPath ?? name ?? '<unknown-blob>';
    let identity: Receipt['identity'] = 'observed-path';
    if (observedPath === undefined) {
      identity = name === undefined ? 'unknown' : 'unqualified-basename';
    } else if (path === 'events.jsonl') {
      identity = 'unqualified-basename';
    }
    const receipt = receiptOf(path, identity);
    const sample = sampleOf('arrayBuffer', path, identity);
    if (sample !== undefined) {
      sample.size = this.size;
    }
    const start = performance.now();
    if (receipt !== undefined) {
      receipt.arrayBufferCalls++;
      receipt.pending++;
    }
    try {
      const bytes = await arrayBuffer.call(this);
      if (sample !== undefined) {
        sample.bytes = bytes.byteLength;
      }
      if (receipt !== undefined) {
        receipt.bytes += bytes.byteLength;
      }
      return bytes;
    } catch (error) {
      if (sample !== undefined) {
        sample.error = String(error).slice(0, 4096);
      }
      throw error;
    } finally {
      if (sample !== undefined) {
        sample.completedAt = performance.timeOrigin + performance.now();
      }
      if (receipt !== undefined) {
        receipt.arrayBufferDuration += performance.now() - start;
        receipt.pending--;
      }
    }
  };
  Object.assign(globalThis, {
    __tauProjectionAcquisition: {
      read: () => ({
        kind: 'native-file-handle-getFile-and-Blob-arrayBuffer',
        constructors,
        unretainedReceiptCalls,
        droppedTargetSamples,
        droppedUnknownSamples,
        receipts: [...receipts.values()].map((entry) => ({ ...entry })),
        samples: samples.map((sample) => ({ ...sample })),
      }),
      restore: () => {
        if (directory !== undefined && handle !== undefined) {
          FileSystemDirectoryHandle.prototype.getDirectoryHandle = directory;
          FileSystemDirectoryHandle.prototype.getFileHandle = handle;
        }
        if (getFile !== undefined) {
          FileSystemFileHandle.prototype.getFile = getFile;
        }
        Blob.prototype.arrayBuffer = arrayBuffer;
      },
    },
  });
  return { installed: true, constructors };
};

const startWorkerCpuProfiles = async (
  cdp: CdpSession,
): Promise<{
  stop(path: string): Promise<void>;
  snapshot(path: string): Promise<void>;
}> => {
  type WorkerProfile = {
    readonly sessionId: string;
    readonly targetId: string;
    readonly url: string;
    readonly attachedAt: number;
    startedAt?: number;
    resumedAt?: number;
    acquisitionInstallation?: unknown;
    error?: string;
    ready: Promise<void>;
  };
  const workers: WorkerProfile[] = [];
  const requests = new Map<
    number,
    {
      readonly sessionId: string;
      readonly resolve: (value: unknown) => void;
      readonly reject: (error: Error) => void;
    }
  >();
  const heapChunks = new Map<string, (chunk: string) => void>();
  let nextRequest = 0;
  let stopping = false;
  const command = async (sessionId: string, method: string, params: object = {}): Promise<unknown> => {
    const id = ++nextRequest;
    const response = Promise.withResolvers<unknown>();
    requests.set(id, { sessionId, resolve: response.resolve, reject: response.reject });
    // This bounds only diagnostic protocol replies, never a product or acceptance wait.
    const replyTimer = setTimeout(
      () => {
        response.reject(new Error(`Worker profiler ${method} did not reply.`));
      },
      method === 'HeapProfiler.takeHeapSnapshot' ? 120_000 : 5000,
    );
    try {
      const [, result] = await Promise.all([
        cdp.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id, method, params }) }),
        response.promise,
      ]);
      return result;
    } finally {
      clearTimeout(replyTimer);
      requests.delete(id);
    }
  };
  cdp.on('Target.receivedMessageFromTarget', ({ sessionId, message }) => {
    const response = JSON.parse(message) as {
      id?: number;
      result?: unknown;
      error?: { message: string };
      method?: string;
      params?: { chunk?: string };
    };
    if (response.method === 'HeapProfiler.addHeapSnapshotChunk' && response.params?.chunk !== undefined) {
      heapChunks.get(sessionId)?.(response.params.chunk);
      return;
    }
    const request = response.id === undefined ? undefined : requests.get(response.id);
    if (request?.sessionId !== sessionId) {
      return;
    }
    if (response.error) {
      request.reject(new Error(response.error.message));
    } else {
      request.resolve(response.result);
    }
  });
  cdp.on('Target.detachedFromTarget', ({ sessionId }) => {
    for (const request of requests.values()) {
      if (request.sessionId === sessionId) {
        request.reject(new Error('Worker profiler target detached.'));
      }
    }
  });
  cdp.on('Target.attachedToTarget', ({ sessionId, targetInfo }) => {
    const worker: WorkerProfile = {
      sessionId,
      targetId: targetInfo.targetId,
      url: targetInfo.url,
      attachedAt: Date.now(),
      ready: Promise.resolve(),
    };
    workers.push(worker);
    worker.ready = (async () => {
      try {
        if (!stopping) {
          if (process.env['VITE_TAU_E2E_PROJECTION_MULTICHAT'] === 'true') {
            worker.acquisitionInstallation = await command(sessionId, 'Runtime.evaluate', {
              expression: `(${installProjectionAcquisitionProbe.toString()})()`,
              returnByValue: true,
            });
          }
          await command(sessionId, 'Profiler.enable');
          await command(sessionId, 'Profiler.setSamplingInterval', { interval: 100 });
          await command(sessionId, 'Profiler.start');
          worker.startedAt = Date.now();
        }
      } catch (error) {
        worker.error = String(error);
      } finally {
        try {
          await command(sessionId, 'Runtime.runIfWaitingForDebugger');
          worker.resumedAt = Date.now();
        } catch (error) {
          worker.error = `${worker.error ?? ''} Resume: ${String(error)}`;
        }
      }
    })();
  });
  await cdp.send('Target.setAutoAttach', {
    autoAttach: true,
    waitForDebuggerOnStart: true,
    flatten: false,
    filter: [{ type: 'worker' }, { exclude: true }],
  });
  const stop = async (path: string): Promise<void> => {
    stopping = true;
    const receipts = await Promise.all(
      workers.map(async (worker, index) => {
        await worker.ready;
        let profilePath: string | undefined;
        let acquisition: unknown;
        let acquisitionError: string | undefined;
        if (process.env['VITE_TAU_E2E_PROJECTION_MULTICHAT'] === 'true') {
          try {
            acquisition = await command(worker.sessionId, 'Runtime.evaluate', {
              expression:
                '(() => { const probe = globalThis.__tauProjectionAcquisition; if (!probe) return { available: false }; try { return { available: true, ...probe.read() }; } finally { probe.restore(); } })()',
              returnByValue: true,
            });
          } catch (error) {
            acquisitionError = String(error);
          }
        }
        try {
          if (worker.startedAt !== undefined) {
            const result = await command(worker.sessionId, 'Profiler.stop');
            if (typeof result !== 'object' || result === null || !('profile' in result)) {
              throw new Error('Worker profiler returned no profile.');
            }
            profilePath = `${path}.worker-${String(index)}.cpuprofile`;
            await writeFile(profilePath, JSON.stringify(result.profile));
          }
        } catch (error) {
          worker.error = `${worker.error ?? ''} Stop: ${String(error)}`;
        }
        return { ...worker, ready: undefined, profilePath, acquisition, acquisitionError, stoppedAt: Date.now() };
      }),
    );
    await cdp.send('Target.setAutoAttach', { autoAttach: false, waitForDebuggerOnStart: false, flatten: false });
    await writeFile(
      `${path}.workers.json`,
      JSON.stringify(
        {
          diagnosticOnly: true,
          workerStartupPausedForProfiler: true,
          scope:
            'Direct dedicated workers; nested workers are not covered. Attachment-to-resume delay is reported per target.',
          available: receipts.some((receipt) => receipt.profilePath !== undefined),
          workers: receipts,
        },
        null,
        2,
      ),
    );
  };
  return {
    stop,
    snapshot: async (path) => {
      const receipts = [];
      for (const [index, worker] of workers.entries()) {
        await worker.ready;
        const heapPath = `${path}.worker-${String(index)}.heapsnapshot`;
        const file = await open(heapPath, 'w');
        let writing = Promise.resolve();
        let snapshotError: string | undefined;
        let acquisition: unknown;
        let usage: unknown;
        heapChunks.set(worker.sessionId, (chunk) => {
          const previous = writing;
          const writeChunk = async (): Promise<void> => {
            await previous;
            await file.write(chunk);
          };
          writing = writeChunk();
        });
        try {
          acquisition = await command(worker.sessionId, 'Runtime.evaluate', {
            expression: 'globalThis.__tauProjectionAcquisition?.read()',
            returnByValue: true,
          });
          usage = await command(worker.sessionId, 'Runtime.getHeapUsage');
          await command(worker.sessionId, 'HeapProfiler.enable');
          await command(worker.sessionId, 'HeapProfiler.takeHeapSnapshot', { reportProgress: false });
        } catch (error) {
          snapshotError = String(error);
        } finally {
          heapChunks.delete(worker.sessionId);
          try {
            await writing;
          } finally {
            await file.close();
          }
        }
        receipts.push({
          targetId: worker.targetId,
          url: worker.url,
          heapPath,
          acquisition,
          usage,
          error: snapshotError,
        });
      }
      await writeFile(
        `${path}.workers.json`,
        JSON.stringify(
          {
            diagnosticOnly: true,
            at: Date.now(),
            workers: receipts,
            scope:
              'Direct workers only; snapshots are intrusive retained-heap observations, not peak memory or clean latency.',
          },
          null,
          2,
        ),
      );
    },
  };
};

/**
 * Run a full V8 garbage collection in one page, so a count read next sees only what the page still references. Not a
 * memory measurement: it only settles which objects a spec's weak references still reach.
 */
export const uiCollectGarbage: BrowserCommand<[surface?: TargetSurface]> = async (commandContext, surface) => {
  const session = sessionFor(commandContext);
  const cdp = await session.context.newCDPSession(pageFor(session, surface));
  try {
    await cdp.send('HeapProfiler.collectGarbage');
  } finally {
    await cdp.detach();
  }
};

/**
 * Records a CPU profile of one target page through the DevTools protocol.
 *
 * `start` begins sampling at 100 µs; `stop` ends it and writes the profile as `artifactName`
 * (a `.cpuprofile` that DevTools and speedscope open) beside the other test output. The page's
 * own `performance` entries cannot say which function held the main thread; this can.
 *
 * @param commandContext - The Vitest browser command context.
 * @param action - Whether to begin or end the recording.
 * @param artifactName - File name for the profile; required by `stop`.
 * @param surface - Which target page to profile.
 * @returns The profile's absolute path after `stop`; nothing after `start`.
 */
export const uiCpuProfile: BrowserCommand<
  [action: 'start' | 'stop' | 'snapshot', artifactName?: string, surface?: TargetSurface],
  string | undefined
> = async (commandContext, action, artifactName, surface = 'primary') => {
  const session = sessionFor(commandContext);
  if (action === 'start') {
    if (session.cpuProfiles.has(surface)) {
      throw new Error(`A CPU profile of the ${surface} page is already recording.`);
    }
    const cdp = await session.context.newCDPSession(pageFor(session, surface));
    try {
      await cdp.send('Performance.enable');
      const { metrics } = await cdp.send('Performance.getMetrics');
      const navigationStartSeconds = metrics.find((metric) => metric.name === 'NavigationStart')?.value;
      if (navigationStartSeconds === undefined) {
        throw new Error('CPU profiling needs the page navigation clock to align gesture marks.');
      }
      await cdp.send('Profiler.enable');
      await cdp.send('Profiler.setSamplingInterval', { interval: 100 });
      await cdp.send('Profiler.start');
      const workerProfiles =
        process.env['VITE_TAU_E2E_PROJECTION_DIAGNOSTICS'] === 'true' ? await startWorkerCpuProfiles(cdp) : undefined;
      session.cpuProfiles.set(surface, {
        cdp,
        navigationStartSeconds,
        ...(workerProfiles ? { stopWorkers: workerProfiles.stop, snapshotWorkers: workerProfiles.snapshot } : {}),
      });
    } catch (error) {
      await cdp.detach();
      throw error;
    }
    return undefined;
  }
  const recording = session.cpuProfiles.get(surface);
  if (!recording || !artifactName) {
    throw new Error(`Stopping a CPU profile needs a recording of the ${surface} page and an artifact name.`);
  }
  if (action === 'snapshot') {
    if (process.env['VITE_TAU_E2E_PROJECTION_MULTICHAT'] !== 'true') {
      throw new Error('Heap snapshots require the explicit multi-chat diagnostic flag.');
    }
    const path = resolve(outputRoot, commandContext.sessionId, artifactName.replaceAll(/[^a-zA-Z0-9._-]+/gu, '-'));
    await mkdir(resolve(path, '..'), { recursive: true });
    const file = await open(`${path}.renderer.heapsnapshot`, 'w');
    let writing = Promise.resolve();
    const chunk = (event: { chunk: string }): void => {
      const previous = writing;
      const writeChunk = async (): Promise<void> => {
        await previous;
        await file.write(event.chunk);
      };
      writing = writeChunk();
    };
    recording.cdp.on('HeapProfiler.addHeapSnapshotChunk', chunk);
    try {
      await recording.cdp.send('HeapProfiler.enable');
      await recording.cdp.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false });
    } finally {
      recording.cdp.off('HeapProfiler.addHeapSnapshotChunk', chunk);
      try {
        await writing;
      } finally {
        await file.close();
      }
    }
    await recording.snapshotWorkers?.(path);
    return path;
  }
  session.cpuProfiles.delete(surface);
  const { cdp, navigationStartSeconds, stopWorkers } = recording;
  const path = resolve(outputRoot, commandContext.sessionId, artifactName.replaceAll(/[^a-zA-Z0-9._-]+/gu, '-'));
  await mkdir(resolve(path, '..'), { recursive: true });
  try {
    const { profile } = await cdp.send('Profiler.stop');
    await writeFile(path, JSON.stringify(profile));
    const marks = await pageFor(session, surface).evaluate(() =>
      performance
        .getEntriesByType('mark')
        .filter((entry) => entry.name.startsWith('projection:'))
        .map((entry) => ({ name: entry.name, startTime: entry.startTime })),
    );
    await writeFile(`${path}.clock.json`, JSON.stringify({ navigationStartSeconds, marks }));
    await stopWorkers?.(path);
  } finally {
    await cdp.detach();
  }
  return path;
};

/** Milliseconds `Tracing.end` may take to deliver the trace's last events and `Tracing.tracingComplete`. */
const styleRecalcTraceCompletion = 30_000;

/**
 * Record a Chromium `devtools.timeline` trace with invalidation tracking (editor layout performance R6) and summarize
 * the style recalculations of the page's main document: how many elements each `UpdateLayoutTree` resolved. Chromium
 * only; another browser has no `Tracing` domain. A trace whose buffer overflowed (`dataLossOccurred`) or that does not
 * complete in time throws instead of summarizing a partial trace.
 *
 * @param commandContext - The Vitest browser command context.
 * @param action - Whether to begin or end the recording.
 * @param surface - Which target page to trace.
 * @returns The summary after `stop`; nothing after `start`.
 */
export const uiStyleRecalcTrace: BrowserCommand<
  [action: 'start' | 'stop', surface?: TargetSurface],
  StyleRecalcSummary | undefined
> = async (commandContext, action, surface = 'primary') => {
  const session = sessionFor(commandContext);
  if (action === 'start') {
    if (session.styleRecalcTraces.has(surface)) {
      throw new Error(`A style recalculation trace of the ${surface} page is already recording.`);
    }
    const cdp = await session.context.newCDPSession(pageFor(session, surface));
    const events: StyleTraceEvent[] = [];
    cdp.on('Tracing.dataCollected', ({ value }) => {
      /* The protocol types an event as a string map; its `args` hold numbers and objects. */
      events.push(...(value as unknown as StyleTraceEvent[]));
    });
    try {
      await cdp.send('Tracing.start', {
        traceConfig: { includedCategories: [...styleRecalcTraceCategories], recordMode: 'recordAsMuchAsPossible' },
        transferMode: 'ReportEvents',
      });
    } catch (error) {
      await cdp.detach();
      throw error;
    }
    session.styleRecalcTraces.set(surface, { cdp, events });
    return undefined;
  }
  const recording = session.styleRecalcTraces.get(surface);
  if (!recording) {
    throw new Error(`No style recalculation trace of the ${surface} page is recording.`);
  }
  session.styleRecalcTraces.delete(surface);
  const { cdp, events } = recording;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const complete = new Promise<{ dataLossOccurred: boolean }>((resolve, reject) => {
      cdp.once('Tracing.tracingComplete', resolve);
      timer = setTimeout(() => {
        reject(new Error(`The style recalculation trace did not complete within ${styleRecalcTraceCompletion} ms.`));
      }, styleRecalcTraceCompletion);
    });
    await cdp.send('Tracing.end');
    const { dataLossOccurred } = await complete;
    if (dataLossOccurred) {
      throw new Error('The style recalculation trace lost events (its buffer overflowed); its counts would be short.');
    }
    const { frameTree } = await cdp.send('Page.getFrameTree');
    return summarizeStyleRecalc(events, frameTree.frame.id);
  } finally {
    clearTimeout(timer);
    await cdp.detach();
  }
};

export const uiOpenSecondaryTarget: BrowserCommand<[path: string]> = async (commandContext, path) => {
  const session = sessionFor(commandContext);
  if (session.secondary) {
    await session.secondary.close();
  }
  session.secondary = await session.context.newPage();
  observePage(session, session.secondary);
  await session.secondary.goto(new URL(path, testBaseURL).href);
};

export const uiCloseSecondaryTarget: BrowserCommand = async (commandContext) => {
  const session = sessionFor(commandContext);
  await session.secondary?.close();
  session.secondary = undefined;
  await session.secondaryContext?.close();
  session.secondaryContext = undefined;
};

/**
 * Open a secondary page in a context of its own: a cold browser profile, with none of the primary page's storage,
 * cookies or service worker (served-folder TS-3: "a second browser context opens the same URL and finds it"). A
 * `tau serve` fixture's routes are installed on it too, so its page sees the stack the primary does.
 *
 * @param commandContext - The Vitest browser command context.
 * @param url - An absolute URL to open.
 */
export const uiOpenIsolatedSecondaryTarget: BrowserCommand<[url: string]> = async (commandContext, url) => {
  const session = sessionFor(commandContext);
  await session.secondary?.close();
  await session.secondaryContext?.close();
  const browser = commandContext.context.browser();
  if (!browser) {
    throw new Error('Vitest Playwright browser is unavailable.');
  }
  const context = await browser.newContext({ serviceWorkers: 'block' });
  context.setDefaultTimeout(10_000);
  await context.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'doNotTrack', { configurable: true, get: () => '1' });
  });
  await context.addInitScript({ content: flagStateInitScript(resolveFlagState(process.env[flagStateVariable])) });
  if (tauServeFixtures.has(commandContext.sessionId)) {
    await routeTauServeStack(session, context);
  }
  session.secondaryContext = context;
  session.secondary = await context.newPage();
  observePage(session, session.secondary);
  await session.secondary.goto(url);
};

/**
 * The dedicated workers exposed for the target page by Playwright (V21, S48(16)).
 *
 * Uses the provider's page-scoped observation without product instrumentation.
 * The selected WebKit provider does not recursively enumerate workers created
 * inside workers. An empty listing therefore cannot establish their absence or
 * qualify nested-worker cardinality.
 *
 * @param commandContext - The Vitest browser command context.
 * @param urlSubstring - Keep only workers whose script URL contains this.
 * @param surface - Which target page to count.
 * @returns Matching instances with stable identities and their script URLs.
 */
export const uiTargetWorkers: BrowserCommand<
  [urlSubstring?: string, surface?: TargetSurface],
  readonly TargetWorker[]
> = async (commandContext, urlSubstring, surface) => {
  const session = sessionFor(commandContext);
  const page = pageFor(session, surface);
  return page
    .workers()
    .map((worker) => {
      let identity = session.workerIds.get(worker);
      if (identity === undefined) {
        session.nextWorkerId += 1;
        identity = `worker-${String(session.nextWorkerId)}`;
        session.workerIds.set(worker, identity);
      }
      return { identity, url: worker.url() };
    })
    .filter(({ url }) => urlSubstring === undefined || url.includes(urlSubstring))
    .toSorted((left, right) => left.identity.localeCompare(right.identity));
};

/** Count physical operations without substituting bytes or handles in the import control. */
const projectionImportWork = (install: boolean): ProjectionImportWork => {
  type SyncHandle = { write(data: AllowSharedBufferSource, options?: { at?: number }): number };
  const scope = globalThis as typeof globalThis & {
    FileSystemSyncAccessHandle?: { prototype: SyncHandle };
    __tauProjectionImportWork?: { counts: ProjectionImportWork; restore(): void };
  };
  if (!install) {
    const probe = scope.__tauProjectionImportWork;
    if (!probe) {
      throw new Error('Projection import work probe was not installed.');
    }
    probe.restore();
    delete scope.__tauProjectionImportWork;
    return probe.counts;
  }
  if (scope.__tauProjectionImportWork) {
    throw new Error('Projection import work probe is already active.');
  }
  const counts: ProjectionImportWork = {
    syncAccessCalls: 0,
    syncWriteCalls: 0,
    syncWriteBytes: 0,
    writableCalls: 0,
    getFileCalls: 0,
    snapshotBytes: 0,
    arrayBufferCalls: 0,
    arrayBufferBytes: 0,
    streamCalls: 0,
    streamRequestedBytes: 0,
  };
  const selected = new WeakSet<object>();
  const filePrototype = FileSystemFileHandle.prototype as FileSystemFileHandle & {
    createSyncAccessHandle?: () => Promise<SyncHandle>;
  };
  const { getFile, createWritable, createSyncAccessHandle } = filePrototype;
  const { slice, arrayBuffer, stream } = Blob.prototype;
  const syncPrototype = scope.FileSystemSyncAccessHandle?.prototype;
  const write = syncPrototype?.write;
  const matches = (handle: FileSystemFileHandle) => handle.name === 'projection-import-work.bin';
  filePrototype.getFile = async function () {
    const file = await getFile.call(this);
    if (matches(this)) {
      selected.add(file);
      counts.getFileCalls++;
      counts.snapshotBytes += file.size;
    }
    return file;
  };
  filePrototype.createWritable = async function (...args) {
    if (matches(this)) {
      counts.writableCalls++;
    }
    return createWritable.apply(this, args);
  };
  if (createSyncAccessHandle) {
    filePrototype.createSyncAccessHandle = async function () {
      const handle = await createSyncAccessHandle.call(this);
      if (matches(this)) {
        counts.syncAccessCalls++;
        selected.add(handle);
      }
      return handle;
    };
  }
  if (syncPrototype && write) {
    syncPrototype.write = function (...args) {
      const written = write.apply(this, args);
      if (selected.has(this)) {
        counts.syncWriteCalls++;
        counts.syncWriteBytes += written;
      }
      return written;
    };
  }
  Blob.prototype.slice = function (...args) {
    const result = slice.apply(this, args);
    if (selected.has(this)) {
      selected.add(result);
    }
    return result;
  };
  Blob.prototype.arrayBuffer = async function () {
    const bytes = await arrayBuffer.call(this);
    if (selected.has(this)) {
      counts.arrayBufferCalls++;
      counts.arrayBufferBytes += bytes.byteLength;
    }
    return bytes;
  };
  Blob.prototype.stream = function () {
    if (selected.has(this)) {
      counts.streamCalls++;
      counts.streamRequestedBytes += this.size;
    }
    return stream.call(this);
  };
  scope.__tauProjectionImportWork = {
    counts,
    restore() {
      filePrototype.getFile = getFile;
      filePrototype.createWritable = createWritable;
      if (createSyncAccessHandle) {
        filePrototype.createSyncAccessHandle = createSyncAccessHandle;
      }
      if (syncPrototype && write) {
        syncPrototype.write = write;
      }
      Blob.prototype.slice = slice;
      Blob.prototype.arrayBuffer = arrayBuffer;
      Blob.prototype.stream = stream;
    },
  };
  return counts;
};

/** Read only the explicitly named independent import worker and its physical verification reader. */
export const uiProjectionImportWork: BrowserCommand<
  [install: boolean, workerUrl: string],
  { worker: ProjectionImportWork; reader: ProjectionImportWork }
> = async (commandContext, install, workerUrl) => {
  const page = pageFor(sessionFor(commandContext));
  const worker = page.workers().find((candidate) => candidate.url() === workerUrl);
  if (!worker) {
    throw new Error('The selected projection import worker is not running.');
  }
  const [workerWork, reader] = await Promise.all([
    worker.evaluate(projectionImportWork, install),
    page.evaluate(projectionImportWork, install),
  ]);
  return { worker: workerWork, reader };
};

/** Install/read a fixture-only probe on new catch-up ports in resident page-visible agent-host workers. */
export const uiWorkerCatchUpFlow: BrowserCommand<
  [install: boolean, surface?: TargetSurface],
  readonly TargetWorkerFlowEvidence[]
> = async (commandContext, install, surface) => {
  const page = pageFor(sessionFor(commandContext), surface);
  const workers = page.workers().filter((worker) => worker.url().includes('agent-host.worker'));
  if (workers.length === 0) {
    return [{ url: '', available: false, streams: [] }];
  }
  return Promise.all(
    workers.map(async (worker) => ({
      url: worker.url(),
      available: true,
      streams: await worker.evaluate((shouldInstall) => {
        type Stream = TargetWorkerFlowEvidence['streams'][number];
        type Probe = { streams: Map<string, Stream> };
        type Frame = {
          k?: string;
          i?: string;
          n?: string;
          s?: number;
          a?: { chatId?: string };
          d?: { answer?: { nextCursor?: number }; position?: { cursor?: number } };
        };
        const scope = globalThis as typeof globalThis & { __tauFixtureWorkerCatchUp?: Probe };
        if (shouldInstall && scope.__tauFixtureWorkerCatchUp === undefined) {
          const probe: Probe = { streams: new Map() };
          scope.__tauFixtureWorkerCatchUp = probe;
          const calls = new WeakMap<MessagePort, Map<string, Stream>>();
          const wrappers = new WeakMap<EventListenerOrEventListenerObject, EventListener>();
          const seen = new WeakSet<Event>();
          const post = MessagePort.prototype.postMessage;
          const add = MessagePort.prototype.addEventListener;
          const remove = MessagePort.prototype.removeEventListener;
          let portSequence = 0;
          MessagePort.prototype.addEventListener = function (
            this: MessagePort,
            ...[type, listener, options]: Parameters<EventTarget['addEventListener']>
          ): void {
            if (listener === null) {
              return;
            }
            if (type !== 'message') {
              add.call(this, type, listener, options);
              return;
            }
            const wrapped: EventListener = (event) => {
              const frame = (event as MessageEvent<Frame>).data;
              if (!seen.has(event)) {
                seen.add(event);
                if (frame.k === 'ss' && frame.n === 'catchUp' && frame.i && frame.a?.chatId) {
                  let requests = calls.get(this);
                  if (requests === undefined) {
                    requests = new Map();
                    calls.set(this, requests);
                    portSequence += 1;
                  }
                  const stream: Stream = {
                    id: frame.i,
                    chatId: frame.a.chatId,
                    fa: 0,
                    fw: 0,
                    su: 0,
                    lb: 0,
                    credits: 0,
                    sn: 0,
                    sc: 0,
                    se: 0,
                    lastIncomingAt: Date.now(),
                  };
                  if (probe.streams.size === 16) {
                    const oldest = probe.streams.keys().next().value;
                    if (oldest !== undefined) {
                      probe.streams.delete(oldest);
                    }
                  }
                  if (requests.size === 16) {
                    const oldest = requests.keys().next().value;
                    if (oldest !== undefined) {
                      requests.delete(oldest);
                    }
                  }
                  requests.set(frame.i, stream);
                  probe.streams.set(`${portSequence}:${frame.i}`, stream);
                } else if (frame.i && (frame.k === 'fa' || frame.k === 'fw' || frame.k === 'su' || frame.k === 'lb')) {
                  const stream = calls.get(this)?.get(frame.i);
                  if (stream !== undefined) {
                    stream[frame.k] += 1;
                    stream.lastIncomingAt = Date.now();
                    if (frame.k === 'fw' && typeof frame.s === 'number') {
                      stream.credits += frame.s;
                    }
                  }
                }
              }
              if (typeof listener === 'function') {
                listener.call(this, event);
              } else {
                listener.handleEvent(event);
              }
            };
            wrappers.set(listener, wrapped);
            add.call(this, type, wrapped, options);
          };
          MessagePort.prototype.removeEventListener = function (
            this: MessagePort,
            ...[type, listener, options]: Parameters<EventTarget['removeEventListener']>
          ): void {
            if (listener === null) {
              return;
            }
            remove.call(this, type, wrappers.get(listener) ?? listener, options);
          };
          MessagePort.prototype.postMessage = function (
            message: unknown,
            options?: Transferable[] | StructuredSerializeOptions,
          ): void {
            const frame = message as Frame | undefined;
            if (frame?.i && (frame.k === 'sn' || frame.k === 'sc' || frame.k === 'se')) {
              const stream = calls.get(this)?.get(frame.i);
              if (stream !== undefined) {
                stream[frame.k] += 1;
                stream.lastOutgoingAt = Date.now();
                const cursor = frame.d?.answer?.nextCursor ?? frame.d?.position?.cursor;
                if (typeof cursor === 'number') {
                  stream.lastCursor = cursor;
                }
              }
            }
            post.call(this, message, Array.isArray(options) ? { transfer: options } : options);
          };
        }
        return [...(scope.__tauFixtureWorkerCatchUp?.streams.values() ?? [])].map((stream) => ({ ...stream }));
      }, install),
    })),
  );
};

/**
 * The live dedicated workers the page-visible resident agent-host workers started (V21, S48(16)).
 *
 * Engine-independent nested-worker cardinality: Playwright's WebKit does not list workers created inside workers, so
 * {@link uiTargetWorkers} cannot count them there. `install` wraps `Worker` in every agent-host worker, the same
 * fixture-only scope patch {@link uiWorkerCatchUpFlow} uses, before those workers start any; an instance stays live
 * from construction until `terminate()` or until it posts its own `{ type: 'closed' }` before closing itself. A read
 * throws unless every agent-host worker carries the probe, so an empty listing always means none are running.
 *
 * @param commandContext - The Vitest browser command context.
 * @param install - Install the probe (waiting for the first agent-host worker) instead of only reading it.
 * @param urlSubstring - Keep only workers whose script URL contains this.
 * @param surface - Which target page to read.
 * @returns Live matching instances with stable identities and their script URLs.
 */
export const uiAgentHostNestedWorkers: BrowserCommand<
  [install: boolean, urlSubstring?: string, surface?: TargetSurface],
  readonly TargetWorker[]
> = async (commandContext, install, urlSubstring, surface) => {
  const page = pageFor(sessionFor(commandContext), surface);
  const hostsOf = () => page.workers().filter((worker) => worker.url().includes('agent-host.worker'));
  if (install && hostsOf().length === 0) {
    await page.waitForEvent('worker', {
      predicate: (worker) => worker.url().includes('agent-host.worker'),
      timeout: 60_000,
    });
  }
  const hosts = hostsOf();
  if (hosts.length === 0) {
    throw new Error('No agent-host worker is running to observe nested workers in.');
  }
  const listings = await Promise.all(
    hosts.map(async (host, hostIndex) =>
      host.evaluate(
        ({ shouldInstall, prefix }) => {
          type Probe = { live: Map<object, { identity: string; url: string }> };
          const scope = globalThis as typeof globalThis & { __tauFixtureNestedWorkers?: Probe };
          if (shouldInstall && scope.__tauFixtureNestedWorkers === undefined) {
            const probe: Probe = { live: new Map() };
            scope.__tauFixtureNestedWorkers = probe;
            let sequence = 0;
            const nativeWorker = globalThis.Worker;
            globalThis.Worker = class extends nativeWorker {
              public constructor(scriptUrl: string | URL, options?: WorkerOptions) {
                super(scriptUrl, options);
                sequence += 1;
                probe.live.set(this, { identity: `${prefix}-${String(sequence)}`, url: String(scriptUrl) });
                this.addEventListener('message', (event: Event) => {
                  if ((event as MessageEvent<{ type?: unknown } | undefined>).data?.type === 'closed') {
                    probe.live.delete(this);
                  }
                });
              }

              public override terminate(): void {
                probe.live.delete(this);
                super.terminate();
              }
            };
          }
          const probe = scope.__tauFixtureNestedWorkers;
          return probe === undefined ? undefined : [...probe.live.values()];
        },
        { shouldInstall: install, prefix: `host-${String(hostIndex + 1)}-nested` },
      ),
    ),
  );
  if (listings.some((listing) => listing === undefined)) {
    throw new Error('An agent-host worker is running without the nested-worker probe; install it first.');
  }
  return listings
    .flatMap((listing) => listing ?? [])
    .filter(({ url }) => urlSubstring === undefined || url.includes(urlSubstring))
    .toSorted((left, right) => left.identity.localeCompare(right.identity));
};

export const uiCookies: BrowserCommand<[], TargetCookie[]> = async (commandContext) =>
  sessionFor(commandContext).context.cookies();

export const uiAddCookies: BrowserCommand<[cookies: readonly TargetCookie[]]> = async (commandContext, cookies) => {
  await sessionFor(commandContext).context.addCookies([...cookies]);
};

export const uiGrantPermissions: BrowserCommand<[permissions: readonly string[]]> = async (
  commandContext,
  permissions,
) => {
  await sessionFor(commandContext).context.grantPermissions([...permissions], {
    origin: testBaseURL,
  });
};

export const uiChooseTargetFile: BrowserCommand<
  [
    triggerSelector: string,
    file: {
      readonly base64: string;
      readonly mimeType: string;
      readonly name: string;
    },
  ]
> = async (commandContext, triggerSelector, file) => {
  const page = sessionFor(commandContext).primary;
  const chooser = page.waitForEvent('filechooser');
  await page.locator(triggerSelector).click();
  const fileChooser = await chooser;
  await fileChooser.setFiles({
    buffer: Buffer.from(file.base64, 'base64'),
    mimeType: file.mimeType,
    name: file.name,
  });
};

export const uiDownloadTarget: BrowserCommand<
  [triggerSelector: string],
  { readonly base64: string; readonly suggestedFilename: string }
> = async (commandContext, triggerSelector) => {
  const page = sessionFor(commandContext).primary;
  const pendingDownload = page.waitForEvent('download', { timeout: 120_000 });
  await page.locator(triggerSelector).click();
  const download = await pendingDownload;
  const path = await download.path();
  if (!path) {
    throw new Error('UI E2E download did not expose a readable artifact path.');
  }
  const bytes = await readFile(path);
  return {
    base64: bytes.toString('base64'),
    suggestedFilename: download.suggestedFilename(),
  };
};

/** Write bounded binary artifact chunks; final SHA proves exact UTF8 bytes survived transport. */
export const uiWriteArtifactChunk: BrowserCommand<
  [name: string, base64: string, offset: number, finalSha256?: string],
  void
> = async (_context, name, base64, offset, finalSha256) => {
  const destination = resolve(outputRoot, name);
  if (!destination.startsWith(`${outputRoot}/`) || !Number.isSafeInteger(offset) || offset < 0) {
    throw new Error('Invalid fixture artifact destination/offset.');
  }
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.length > 65_536) {
    throw new Error('Fixture artifact chunk exceeds bound.');
  }
  await mkdir(resolve(destination, '..'), { recursive: true });
  const file = await open(destination, offset === 0 ? 'w' : 'r+');
  try {
    const stat = await file.stat();
    if (stat.size !== offset) {
      throw new Error('Fixture artifact chunks arrived out of order.');
    }
    let written = 0;
    while (written < bytes.length) {
      const result = await file.write(bytes, written, bytes.length - written, offset + written);
      if (result.bytesWritten === 0) {
        throw new Error('Fixture artifact write made no progress.');
      }
      written += result.bytesWritten;
    }
  } finally {
    await file.close();
  }
  if (finalSha256 !== undefined) {
    // Stream the proof: reading the whole artifact back would hold every byte in native memory at once.
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(destination, { highWaterMark: 65_536 })) {
      hash.update(chunk as Buffer);
    }
    if (hash.digest('hex') !== finalSha256) {
      throw new Error('Fixture artifact final byte proof failed.');
    }
  }
};

/** Validate the immutable benchmark in Node and return only exact small manifest proof. */
export const uiValidateProjectionFixture: BrowserCommand<
  [path: string, expected?: { fixtureSha256: string; historySha256: string; turns: number }],
  ProjectionFixtureProof
> = async (_context, path, expected) => {
  const bytes = await readFile(isAbsolute(path) ? path : resolve(outputRoot, path));
  if (!(bytes.buffer instanceof ArrayBuffer)) {
    throw new Error('Node fixture bytes must have an owned ArrayBuffer.');
  }
  return validateProjectionFixtureBytes(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), expected);
};

/** Generate exact raw fixture files in the existing artifact root, returning only their small proof. */
export const uiGenerateProjectionDirectory: BrowserCommand<
  [seedPath: string, seedSha256: string, turns: number, name: string],
  {
    receipt: ProjectionDirectoryReceipt;
    proof: ProjectionFixtureProof;
    expected: { fixtureSha256: string; historySha256: string; turns: number };
  }
> = async (_context, seedPath, seedSha256, turns, name) => {
  if (!/^[a-z0-9-]+$/u.test(name)) {
    throw new Error('Invalid projection directory artifact name.');
  }
  const directory = resolve(outputRoot, name);
  await mkdir(outputRoot, { recursive: true });
  const receipt = await generateProjectionDirectory({ seedPath, seedSha256, turns, destination: directory });
  const expected = {
    fixtureSha256: createHash('sha256')
      .update(await readFile(resolve(directory, 'receipt.json')))
      .digest('hex'),
    historySha256: receipt.files.find((file) => file.path === `.tau/chats/${receipt.chatId}/events.jsonl`)!.sha256,
    turns,
  };
  const proof = await validateProjectionDirectory(directory, expected);
  return { receipt, proof, expected };
};

/** Qualify a raw fixture directory before any browser import or native discovery. */
export const uiValidateProjectionDirectory: BrowserCommand<
  [path: string, expected: { fixtureSha256: string; historySha256: string; turns: number }],
  ProjectionFixtureProof
> = async (_context, path, expected) =>
  validateProjectionDirectory(isAbsolute(path) ? path : resolve(outputRoot, path), expected);

/** Read immutable fixture input in bounded binary chunks, without WebSocket-sized whole-file replies. */
export const uiReadFixtureChunk: BrowserCommand<
  [path: string, offset: number],
  { readonly base64: string; readonly eof: boolean }
> = async (_context, path, offset) => {
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new Error('Invalid fixture read offset.');
  }
  const file = await open(isAbsolute(path) ? path : resolve(outputRoot, path), 'r');
  try {
    const bytes = Buffer.alloc(65_536);
    const result = await file.read(bytes, 0, bytes.length, offset);
    const stat = await file.stat();
    return {
      base64: bytes.subarray(0, result.bytesRead).toString('base64'),
      eof: offset + result.bytesRead >= stat.size,
    };
  } finally {
    await file.close();
  }
};

/** Observe actual operator-triggered downloads without invoking product gestures. */
export const uiStartObservedDownloads: BrowserCommand<[], void> = async (commandContext) => {
  const page = sessionFor(commandContext).primary;
  if (observedDownloads.has(page)) {
    return;
  }
  const pending: Array<Promise<{ readonly base64: string; readonly suggestedFilename: string } | Error>> = [];
  observedDownloads.set(page, pending);
  page.on('download', (download) => {
    pending.push(
      (async () => {
        try {
          const path = await download.path();
          if (!path) {
            throw new Error('Observed operator download has no readable physical artifact.');
          }
          const bytes = await readFile(path);
          return { base64: bytes.toString('base64'), suggestedFilename: download.suggestedFilename() };
        } catch (error) {
          return error instanceof Error ? error : new Error(String(error));
        }
      })(),
    );
  });
};

/** Drain completed actual download bytes; errors remain evidence rather than fabricated output. */
export const uiReadObservedDownloads: BrowserCommand<
  [],
  ReadonlyArray<{ readonly base64: string; readonly suggestedFilename: string }>
> = async (commandContext) => {
  const pending = observedDownloads.get(sessionFor(commandContext).primary);
  const results = await Promise.all(pending?.splice(0) ?? []);
  return results.map((result) => {
    if (result instanceof Error) {
      throw result;
    }
    return result;
  });
};

/** Every WASM transfer each target context started since `uiStartObservedWasm`, as absolute URLs. */
const observedWasm = new WeakMap<ProviderContext, Set<string>>();

/**
 * Record every WebAssembly transfer the target starts from now on (T14). The context-level `request` and `response`
 * events include the requests of the page's dedicated workers, where the kernels compile their modules; a request
 * counts by its `.wasm` path and a response by its `application/wasm` type, so an extension-less module is caught too.
 */
export const uiStartObservedWasm: BrowserCommand = (commandContext) => {
  const { context } = sessionFor(commandContext);
  if (observedWasm.has(context)) {
    return;
  }
  const urls = new Set<string>();
  observedWasm.set(context, urls);
  context.on('request', (request) => {
    if (new URL(request.url()).pathname.endsWith('.wasm')) {
      urls.add(request.url());
    }
  });
  context.on('response', (response) => {
    if ((response.headers()['content-type'] ?? '').startsWith('application/wasm')) {
      urls.add(response.url());
    }
  });
};

/**
 * Drain the WASM URLs observed so far. With `settle`, first wait until the primary page's network has been idle for
 * Playwright's quiet window, so a module requested right after the last gesture is not missed; a page that keeps
 * its workers busy (an open project) never settles, so its reads poll instead.
 */
export const uiReadObservedWasm: BrowserCommand<[settle?: boolean], readonly string[]> = async (
  commandContext,
  settle = true,
) => {
  const session = sessionFor(commandContext);
  const urls = observedWasm.get(session.context);
  if (!urls) {
    throw new Error('WASM transfers are not observed; call uiStartObservedWasm first.');
  }
  if (settle) {
    await session.primary.waitForLoadState('networkidle');
  }
  const drained = [...urls].toSorted();
  urls.clear();
  return drained;
};

/** The path of every request each target context started since `uiStartObservedRequests`. */
const observedRequests = new WeakMap<ProviderContext, Set<string>>();

/**
 * Record the path of every request the target starts from now on, including those of its frames and dedicated
 * workers, so a spec can prove which chunks, workers and assets a surface downloads.
 */
export const uiStartObservedRequests: BrowserCommand = (commandContext) => {
  const { context } = sessionFor(commandContext);
  if (observedRequests.has(context)) {
    return;
  }
  const paths = new Set<string>();
  observedRequests.set(context, paths);
  context.on('request', (request) => {
    const url = new URL(request.url());
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      paths.add(url.pathname);
    }
  });
};

/** Drain the request paths observed so far, settling first as `uiReadObservedWasm` does. */
export const uiReadObservedRequests: BrowserCommand<[settle?: boolean], readonly string[]> = async (
  commandContext,
  settle = true,
) => {
  const session = sessionFor(commandContext);
  const paths = observedRequests.get(session.context);
  if (!paths) {
    throw new Error('Requests are not observed; call uiStartObservedRequests first.');
  }
  if (settle) {
    await session.primary.waitForLoadState('networkidle');
  }
  const drained = [...paths].toSorted();
  paths.clear();
  return drained;
};

/**
 * Refuse every request for one of these root-relative paths from now on, in the page, its frames and their dedicated
 * workers (a network error, as an absent file on a server would be), so a spec can prove the target works with only the
 * other files served. A refused request still reaches `uiStartObservedRequests`.
 */
export const uiRefuseTargetPaths: BrowserCommand<[paths: readonly string[]]> = async (commandContext, paths) => {
  const refused = new Set(paths);
  await sessionFor(commandContext).context.route(
    (url) => refused.has(url.pathname),
    async (route) => route.abort('blockedbyclient'),
  );
};

export const uiReadTargetEvents: BrowserCommand<
  [],
  {
    readonly consoleMessages: ReadonlyArray<{
      readonly text: string;
      readonly type: string;
      readonly url?: string;
    }>;
    readonly pageErrors: readonly string[];
    readonly requestFailures: readonly TargetRequestFailure[];
    readonly geospecWasm?: TargetDiagnostics['geospecWasm'];
    readonly geospecFault?: TargetDiagnostics['geospecFault'];
  }
> = async (commandContext) => {
  const session = sessionFor(commandContext);
  return {
    consoleMessages: session.consoleMessages,
    pageErrors: session.pageErrors,
    requestFailures: session.requestFailures,
    geospecWasm: await session.geospecWasm,
    geospecFault: session.geospecFault,
  };
};

export const uiBrowserCommands = {
  uiAddContextInitScript,
  uiAddCookies,
  uiAddInitScript,
  uiAuthenticateTauTestUser,
  uiAuthorizeGithub,
  uiCaptureTargetDiagnostics,
  uiChooseTargetFile,
  uiClickTarget,
  uiCloseSecondaryTarget,
  uiCloseTarget,
  uiCollectGarbage,
  uiCookies,
  uiCpuProfile,
  uiDragTarget,
  uiDownloadTarget,
  uiWriteArtifactChunk,
  uiReadFixtureChunk,
  uiValidateProjectionFixture,
  uiGenerateProjectionDirectory,
  uiValidateProjectionDirectory,
  uiStartObservedDownloads,
  uiReadObservedDownloads,
  uiStartObservedWasm,
  uiReadObservedWasm,
  uiStartObservedRequests,
  uiReadObservedRequests,
  uiRefuseTargetPaths,
  uiEmulateColorScheme,
  uiEmulateContrast,
  uiEmulateCpuThrottling,
  uiEmulateForcedColors,
  uiEmulateReducedMotion,
  uiEmulateSafeAreaInsets,
  uiEvaluateTarget,
  uiEvaluateTargetLocator,
  uiFillTarget,
  uiFocusTarget,
  uiGrantPermissions,
  uiHoverTarget,
  uiHoldNextAgentHostGatewayRequest,
  uiInstallAgentHostGatewayFixture,
  uiInstallModelCatalogFixture,
  uiStartModelCatalogApi,
  uiIsCloudLoadTier,
  uiInstallCloudStandIns,
  uiSetCloudStandInDelays,
  uiSetCloudStandInFailures,
  uiReleaseCloudStandIn,
  uiReadCloudRequestCounts,
  uiServeCloudStandInRepository,
  uiReadCloudRepositoryRecord,
  uiInstallPostHogFixture,
  uiReadAgentHostApiRequests,
  uiReadLinkedGithubFixture,
  uiReadPostHogSummary,
  uiReadPostHogEvents,
  uiReadAgentHostGatewayState,
  uiReleaseAgentHostGatewayRequest,
  uiWaitForAgentHostGatewayGate,
  uiSetAgentHostGatewayFailure,
  uiKeyboardPress,
  uiMouseClick,
  uiMouseDown,
  uiMouseMove,
  uiMouseUp,
  uiNavigateTarget,
  uiOpenIsolatedSecondaryTarget,
  uiOpenSecondaryTarget,
  uiOpenTarget,
  uiSetFlagState,
  uiPressTarget,
  uiQualifyWebGpu,
  uiReadTarget,
  uiReadAgentHostGatewayRequests,
  uiReadTauVertexOperations,
  uiDelayTargetRequests,
  uiReleaseTargetRequests,
  uiRouteDeploymentAnswer,
  uiFailTargetRequests,
  uiCloudChunkPaths,
  uiPrecacheUrls,
  uiIsAdaptiveTier,
  uiStartSeededServer,
  uiStopSeededServers,
  uiFetchDocument,
  uiReadDelayedTargetRequests,
  uiOpenBeforeHydration,
  uiReleaseAgentHostGatewayFixture,
  uiReadTargetEvents,
  uiReloadTarget,
  uiScreenshotTarget,
  uiSampleCameraDuringClick,
  uiScrollTarget,
  uiSetTargetOffline,
  uiFailEntryChunk,
  uiOpenWithStalledDocument,
  uiSetViewport,
  uiStartHostFixture,
  uiStartLinkedGithubFixture,
  uiStartTauServeFixture,
  uiStyleRecalcTrace,
  uiTargetWorkers,
  uiAgentHostNestedWorkers,
  uiProjectionImportWork,
  uiWorkerCatchUpFlow,
  uiStopTauServeFixture,
  uiRestartTauServeFixture,
  uiReleaseTauServeGateway,
  uiIsTauServeGatewayHeld,
  uiReadTauServeFile,
  uiListTauServeChats,
  uiTypeTarget,
  uiWaitForTarget,
};
