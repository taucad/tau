/* oxlint-disable new-cap, @typescript-eslint/consistent-type-imports -- NestJS decorators are factories and DI metadata needs runtime class imports */
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  Logger,
  NotFoundException,
  Optional,
  Param,
  Post,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
  StreamableFile,
  UseFilters,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { IncomingHttpHeaders } from 'node:http';
import { pipeline, Transform } from 'node:stream';
import type { Readable } from 'node:stream';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Environment } from '@taucad/api-core';
import { hostDeviceOf, UseAuth, User } from '@taucad/api-auth';
import type { OnModuleInit } from '@nestjs/common';
import {
  ceilingRefusalMarker,
  gitRequestWindowSeconds,
  gitRequestsPerUserPerWindow,
  gitRequestsPerWindow,
  hookRulesRevision,
  isGitService,
  noCacheHeaders,
  projectIdFromRepository,
  quotaRefusalMarker,
  serviceAdvertisementPrefix,
} from '@taucad/api-git-core/git.constants';
import { LfsBatchDto, LfsVerifyDto } from '#api/git/git.dto.js';
import { GitLfsService } from '#api/git/git-lfs.service.js';
import type { LfsBatchResponse, LfsQuotaRefusal } from '#api/git/git-lfs.service.js';
import { GitProtocolExceptionFilter } from '#api/git/git-protocol-exception.filter.js';
import { GitRepositoryService } from '#api/git/git.service.js';
import { RecentCallers } from '#api/git/recent-callers.js';
import { gitRetryAfterSeconds } from '@taucad/api-git-core/git-refusals';
import {
  countedHookRefusalCodes,
  readHookRefusal,
  unflaggedPagingRefusalCodes,
} from '@taucad/api-git-core/hook-refusals';
import type { HookRefusal } from '@taucad/api-git-core/hook-refusals';
import { GitRequestStages } from '#api/git/git-request-stages.js';
import type { ReceivePackReply, RefRemoval } from '#api/git/git.service.js';
import { PublicationRateLimiterService } from '@taucad/api-redis';
import { gitExecutionKey } from '@taucad/api-git-core/forwarding/git-execution';
import type { GitExecution } from '@taucad/api-git-core/forwarding/git-execution';
import { AttributeKey, TauMetrics } from '@taucad/telemetry';
import { MetricsService } from '@taucad/api-observability/metrics';
import type {
  GitOperation,
  SyncHookRefusalAttributes,
  SyncOperationAttributes,
  SyncOperationDurationAttributes,
  SyncRefusalAttributes,
} from '@taucad/api-observability/metrics';
import type { ProjectId } from '@taucad/project-core/project-id';
import type { UserId } from '@taucad/types/user-id';

type SyncOperation = SyncOperationAttributes['tau.sync.operation'];
type SyncOutcome = SyncOperationAttributes['outcome'];
type SyncRefusalCode = SyncRefusalAttributes['tau.sync.refusal.code'];

/**
 * How a push ended, read from git's report-status (`ok`/`ng` pkt-lines, possibly
 * inside side-band 1). Git answers a refused ref with HTTP 200, so this, not the
 * status code, is what tells a failed push from a good one.
 *
 * @param report - The receive-pack response body, verbatim.
 * @returns The bounded outcome label, or `undefined` for a body with no report-status:
 *   the flush-only probe git sends before a large push, which is not a push of its own.
 */
export const receivePackOutcome = (report: Uint8Array<ArrayBuffer>): SyncOutcome | undefined => {
  const text = Buffer.from(report).toString('latin1');
  if (!/[\da-f]{4}unpack /u.test(text)) {
    return undefined;
  }
  /* The pre-receive hook's sentences, relayed on side-band 2, name the refusal the `ng` line does not. */
  if (text.includes(quotaRefusalMarker) || text.includes(ceilingRefusalMarker)) {
    return 'quota_refused';
  }
  if (/[\da-f]{4}unpack (?!ok\n)/u.test(text)) {
    return 'error';
  }
  return /[\da-f]{4}ng /u.test(text) ? 'ref_rejected' : 'ok';
};

/** The most refs one push's log line names; the rest are counted. */
export const loggedPushRefLimit = 20;

/** The longest ref name or refusal reason a push's log line keeps. */
const loggedPushTextLength = 160;

/** One ref's answer in a push's report-status: `ok`, or `ng` with git's or the hook's reason. */
export type ReceivePackRefResult = Readonly<{
  ref: string;
  status: 'ok' | 'ng';
  reason?: string;
}>;

/* Control bytes (side-band markers, NULs) never reach a log line. */
const printable = (text: string): string =>
  // oxlint-disable-next-line no-control-regex -- the point is to strip control bytes.
  text.replaceAll(/[\u0000-\u001F\u007F]/gu, '').slice(0, loggedPushTextLength);

/**
 * Every ref's answer in a push's report-status (`ok <ref>`, `ng <ref> <reason>`), plain or inside side-band 1, so
 * a refusal git answers with HTTP 200 is visible in the API's own log. Only ref names and git's reasons: the body
 * carries no credential, and nothing else of it is read.
 *
 * @param report - The receive-pack response body, verbatim.
 * @returns The answers in the order git gave them; none for a body with no report-status.
 */
export const receivePackRefResults = (report: Uint8Array<ArrayBuffer>): readonly ReceivePackRefResult[] =>
  [
    ...Buffer.from(report)
      .toString('latin1')
      .matchAll(/[\da-f]{4}(ok|ng) (\S+)(?: ([^\n]*))?\n/gu),
  ].map(([, status, ref = '', reason]) =>
    Object.freeze({
      ref: printable(ref),
      status: status === 'ng' ? 'ng' : 'ok',
      ...(status === 'ng' && reason !== undefined ? { reason: printable(reason) } : {}),
    }),
  );

/**
 * The retryable capacity refusals: a lease this Machine cannot hold yet, an owner at its share, a
 * process that is stopping, the two request budgets, and a repository frozen past the hold (DW2). Each carries `Retry-After`, and each is
 * `busy`, not `error`, so an availability SLO is not read off a client being told to wait (W14
 * Finding 3, TAU-API-5). A lost manifest race is `conflict`, which is retryable too.
 */
const busyRefusalCodes: ReadonlySet<string> = new Set([
  'GIT_LEASE_OWNER_BUSY',
  'GIT_LEASE_DISK_FULL',
  'GIT_SERVICE_RESTARTING',
  'GIT_HYDRATE_BUDGET_EXHAUSTED',
  'GIT_RATE_LIMITED',
  /* DW2: a repository frozen past the hold, answered 429 with `Retry-After: 1`. */
  'GIT_REPOSITORY_FROZEN',
  /* DA6: an owner over its in-flight cap, answered 429 with a jittered `Retry-After` of 1–3 s. */
  'GIT_OWNER_IN_FLIGHT_LIMIT',
]);

/** The codes `tau.sync.refusals` names; any other code counts as `other`, so the label stays bounded. */
const declaredRefusalCodes: ReadonlySet<string> = new Set(
  TauMetrics.syncRefusals.attributes.shape['tau.sync.refusal.code'].options,
);

/**
 * The labels of one typed refusal: its code when the registry declares it, otherwise `other`. A
 * throw that is not an HTTP answer is a failure rather than a refusal, and has none.
 *
 * @param error - What the route raised.
 * @returns The code and status to count, or `undefined`.
 */
export const syncRefusalOf = (error: unknown): Omit<SyncRefusalAttributes, 'tau.sync.operation'> | undefined => {
  if (!(error instanceof HttpException)) {
    return undefined;
  }
  const { code } = error.getResponse() as { code?: unknown };
  return {
    'tau.sync.refusal.code':
      typeof code === 'string' && declaredRefusalCodes.has(code) ? (code as SyncRefusalCode) : 'other',
    'http.response.status_code': error.getStatus(),
  };
};

/**
 * The bounded outcome of a sync request that threw.
 *
 * @param error - What the route raised.
 * @returns The outcome label.
 */
export const syncOutcomeOf = (error: unknown): SyncOutcome => {
  if (!(error instanceof HttpException)) {
    return 'error';
  }
  const status: HttpStatus = error.getStatus();
  const { code } = error.getResponse() as { code?: unknown };
  if (status === HttpStatus.PAYLOAD_TOO_LARGE) {
    return 'quota_refused';
  }
  if (
    status === HttpStatus.UNAUTHORIZED ||
    status === HttpStatus.FORBIDDEN ||
    (status === HttpStatus.NOT_FOUND && code === 'PROJECT_NOT_FOUND')
  ) {
    return 'unauthorized';
  }
  if (code === 'GIT_PUSH_RACE_LOST') {
    return 'conflict';
  }
  return typeof code === 'string' && busyRefusalCodes.has(code) ? 'busy' : 'error';
};

type HookRefusalCode = SyncHookRefusalAttributes['tau.sync.refusal.code'];
type ClientRules = SyncHookRefusalAttributes['tau.sync.client_rules'];
type FirstBackup = SyncHookRefusalAttributes['tau.sync.first_backup'];

/** The header a client names the kept guards its preflight checked with (blueprint D7; WP6 sends it). */
export const clientRulesHeader = 'tau-client-rules';

/**
 * Whether a push's client checked the server's current kept guards before it sent (`Tau-Client-Rules`).
 *
 * @param header - The header's value, if any.
 * @returns `current`, `older`, or `none` when the client sent none (every build released before WP6).
 */
export const clientRulesOf = (header: string | string[] | undefined): ClientRules => {
  const value = Array.isArray(header) ? header[0] : header;
  if (value === undefined || value.trim() === '') {
    return 'none';
  }
  return value.trim() === hookRulesRevision ? 'current' : 'older';
};

/**
 * `tau.sync.first_backup` for a refused push: whether its manifest held no branch and no tag.
 *
 * @param historyBefore - What the worker answered; `undefined` from a worker below WP2a.
 * @returns The label.
 */
export const firstBackupOf = (historyBefore: boolean | undefined): FirstBackup =>
  historyBefore === undefined ? 'unknown' : historyBefore ? 'false' : 'true';

/** The client leg a push came from, from its user agent's first product token: never a version string longer than a build. */
const clientOf = (userAgent: string | undefined): string | undefined =>
  userAgent === undefined ? undefined : printable(userAgent.split(/\s/u)[0] ?? '').slice(0, 40) || undefined;

const applyHeaders = (reply: FastifyReply, headers: Readonly<Record<string, string>>): void => {
  for (const [name, value] of Object.entries(headers)) {
    void reply.header(name, value);
  }
};

/**
 * The Tau Hosted Remote (charter D1, D3, D12): one tenant-prefixed repository
 * per project in object storage, served by git's own
 * `upload-pack`/`receive-pack --stateless-rpc` over a lease hydrated per
 * request, with the git-LFS batch API in front of presigned transfers.
 *
 * Smart HTTP only. The dumb-HTTP layout and `update-server-info` are gone
 * (D12): they were a second read path over a directory that no longer exists
 * between requests.
 *
 * The API never parses what a client pushes (D25): chats are refs like any
 * other, and their bytes go into the pack unread.
 */
@Controller({ path: 'git', version: '1' })
@UseAuth()
export class GitController implements OnModuleInit {
  /**
   * This API's own browser-facing origin, which is where a git-lfs `verify`
   * action has to point. Never `request.protocol`/`request.host`: behind Fly
   * TLS terminates at the proxy and the container is reached over plain HTTP,
   * so the derived href was `http://` — and `git-lfs.service.ts` attaches the
   * caller's own Tau bearer to that action (review C24, charter I8). The
   * `Host` header is the client's, so the same line let a caller retarget its
   * own credential. `git-proxy.controller.ts` already reads the validated
   * config value exactly this way.
   */
  readonly #logger = new Logger(GitController.name);
  readonly #apiUrl: string;

  /**
   * Where git ran and how tau-storage was chosen, fixed at boot: the labels that
   * tell the in-process, forwarded and rendezvous latencies apart on
   * `tau.sync.operation.duration`.
   */
  readonly #execution: Pick<SyncOperationDurationAttributes, 'tau.git.execution' | 'tau.git.affinity'>;

  public constructor(
    configService: ConfigService<Environment, true>,
    private readonly repositories: GitRepositoryService,
    private readonly lfs: GitLfsService,
    private readonly rateLimiter: PublicationRateLimiterService,
    @Optional() private readonly metrics: MetricsService = new MetricsService(),
    @Optional()
    @Inject(gitExecutionKey)
    execution?: Pick<GitExecution, 'mode' | 'affinity'>,
    @Optional() private readonly recentCallers: RecentCallers = new RecentCallers(),
  ) {
    this.#apiUrl = configService.get('TAU_API_URL', { infer: true }).replace(/\/+$/u, '');
    this.#execution = {
      [AttributeKey.GIT_EXECUTION]: execution?.mode ?? 'in_process',
      [AttributeKey.GIT_AFFINITY]: execution?.affinity ?? 'off',
    };
  }

  // eslint-disable-next-line max-params-no-constructor/max-params-no-constructor -- NestJS parameter decorators bind independent request facets; bundling them would obscure the route contract
  @UseFilters(GitProtocolExceptionFilter)
  @Get(':repo/info/refs')
  public async infoRefs(
    @Param('repo') repository: string,
    @Query('service') service: string | undefined,
    @User('id') userId: UserId,
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<StreamableFile> {
    const projectId = this.requireProjectId(repository);
    const viaDevice = hostDeviceOf(request.raw)?.deviceId;
    const stages = this.stagesOf(reply, 'advertise');
    applyHeaders(reply, noCacheHeaders);
    await this.admitRequest(reply, {
      headers: request.headers,
      userId,
      viaDevice,
      projectId,
      family: 'rpc',
      operation: service === 'git-receive-pack' ? 'push' : 'fetch',
    });

    if (!isGitService(service)) {
      /* A missing `service` used to mean "walk the dumb layout". D12 removed
         that layout, so the only thing an unnamed service can be now is a
         client asking for a protocol this remote does not speak. */
      throw new BadRequestException({
        code: 'GIT_SERVICE_UNKNOWN',
        message: 'This remote speaks git smart HTTP only; name a service.',
      });
    }

    /* A refusal here counts against the push or fetch this advertisement opens, whose POST
       counts the attempt: a push refused for quota is refused here first. A served
       advertisement is answered from the manifest with no lease (DB1) and counts as its own
       `advertise` operation, whose latency is W14's SLO-7. */
    const startedAt = performance.now();
    const operation: SyncOperation = service === 'git-receive-pack' ? 'push' : 'fetch';
    const advertisement = await this.withRetryAfter(reply, async () => {
      const access = await this.repositories.authorizeRequest(
        { projectId, userId, mode: service === 'git-receive-pack' ? 'write' : 'read', viaDevice },
        request.raw,
      );
      return this.repositories.advertiseRefs(access, service, stages);
    }).catch((error: unknown) => {
      stages.fail();
      this.recordFailure(operation, error, startedAt);
      throw error;
    });
    stages.finish();
    this.recordSync('advertise', 'ok', startedAt);
    return new StreamableFile(
      Buffer.concat([Buffer.from(serviceAdvertisementPrefix(service), 'utf8'), advertisement]),
      { type: `application/x-${service}-advertisement` },
    );
  }

  // eslint-disable-next-line max-params-no-constructor/max-params-no-constructor -- NestJS parameter decorators bind independent request facets; bundling them would obscure the route contract
  @UseFilters(GitProtocolExceptionFilter)
  @Post(':repo/git-upload-pack')
  @HttpCode(200)
  public async uploadPack(
    @Param('repo') repository: string,
    @User('id') userId: UserId,
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<StreamableFile> {
    const projectId = this.requireProjectId(repository);
    const viaDevice = hostDeviceOf(request.raw)?.deviceId;
    const stages = this.stagesOf(reply, 'upload_pack');
    await this.admitRequest(reply, {
      headers: request.headers,
      userId,
      viaDevice,
      projectId,
      family: 'rpc',
      operation: 'fetch',
    });
    const startedAt = performance.now();
    let output: Readable;
    try {
      output = await this.withRetryAfter(reply, async () => {
        const access = await this.repositories.authorizeRequest(
          { projectId, userId, mode: 'read', viaDevice },
          request.raw,
        );
        applyHeaders(reply, noCacheHeaders);
        return this.repositories.uploadPack({
          access,
          body: request.raw,
          /* The tau-storage worker bounds a fetch's negotiation body (review C32) and a
             push's quarantine (DA3); the API streams both through unread. */
          gzipped: request.headers['content-encoding'] === 'gzip',
          abort: this.abortWhenClientLeaves(reply),
          stages,
        });
      });
    } catch (error) {
      stages.fail();
      this.recordFailure('fetch', error, startedAt);
      throw error;
    }
    stages.finish();
    /* A fetch's outcome and size are known once the pack has streamed out, not when it starts. */
    let bytes = 0;
    const counted = new Transform({
      transform(chunk: Uint8Array<ArrayBuffer>, _encoding, done) {
        bytes += chunk.byteLength;
        done(null, chunk);
      },
    });
    pipeline(output, counted, (error) => {
      if (error) {
        this.recordSync('fetch', 'error', startedAt);
        return;
      }
      this.metrics.syncPackBytes.record(bytes, {
        'tau.sync.operation': 'fetch',
      });
      this.recordSync('fetch', 'ok', startedAt);
    });
    return new StreamableFile(counted, {
      type: 'application/x-git-upload-pack-result',
    });
  }

  /**
   * A push. The whole response — headers included — is withheld until the
   * manifest commit resolves (D4, NI2), and what the client then receives is
   * git's own report-status, relayed verbatim so every per-ref `ok`/`ng` line
   * and every hook sentence reaches it unchanged (NI13).
   */
  // eslint-disable-next-line max-params-no-constructor/max-params-no-constructor -- NestJS parameter decorators bind independent request facets; bundling them would obscure the route contract
  @UseFilters(GitProtocolExceptionFilter)
  @Post(':repo/git-receive-pack')
  @HttpCode(200)
  public async receivePack(
    @Param('repo') repository: string,
    @User('id') userId: UserId,
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<StreamableFile> {
    const projectId = this.requireProjectId(repository);
    const viaDevice = hostDeviceOf(request.raw)?.deviceId;
    const stages = this.stagesOf(reply, 'receive_pack');
    await this.admitRequest(reply, {
      headers: request.headers,
      userId,
      viaDevice,
      projectId,
      family: 'rpc',
      operation: 'push',
    });
    const startedAt = performance.now();
    let answer: ReceivePackReply;
    try {
      /* D21/EQ11: a cloud host's push is the owner's, via that device. */
      answer = await this.withRetryAfter(reply, async () => {
        const access = await this.repositories.authorizeRequest(
          { projectId, userId, mode: 'write', viaDevice },
          request.raw,
        );
        applyHeaders(reply, noCacheHeaders);
        return this.repositories.receivePack({
          access,
          // D28/NI16: the pusher is the authenticated session, never the body.
          committedBy: userId,
          body: request.raw,
          gzipped: request.headers['content-encoding'] === 'gzip',
          abort: this.abortWhenClientLeaves(reply),
          stages,
        });
      });
    } catch (error) {
      stages.fail();
      this.recordFailure('push', error, startedAt);
      throw error;
    }
    stages.finish();
    const output = answer.report;
    const outcome = receivePackOutcome(output);
    if (outcome !== undefined) {
      this.recordSync('push', outcome, startedAt);
    }
    const refusal = readHookRefusal(output);
    if (refusal === undefined) {
      this.logPushRefs(projectId, outcome, receivePackRefResults(output));
    } else {
      this.recordHookRefusal(refusal, {
        projectId,
        userId,
        firstBackup: firstBackupOf(answer.historyBefore),
        clientRules: clientRulesOf(request.headers[clientRulesHeader]),
        client: clientOf(request.headers['user-agent']),
        startedAt,
      });
    }
    return new StreamableFile(Buffer.from(output), {
      type: 'application/x-git-receive-pack-result',
    });
  }

  /**
   * Git-lfs's batch API (S49). `upload` hands out presigned PUTs for the
   * objects the store is missing and refuses the whole batch with the file list
   * when they do not fit in the plan (D16); `download` hands out presigned GETs.
   */
  // eslint-disable-next-line max-params-no-constructor/max-params-no-constructor -- NestJS parameter decorators bind independent request facets; bundling them would obscure the route contract
  @Post(':repo/info/lfs/objects/batch')
  public async lfsBatch(
    @Param('repo') repository: string,
    @Body() body: LfsBatchDto,
    @User('id') userId: UserId,
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<LfsBatchResponse | LfsQuotaRefusal> {
    const projectId = this.requireProjectId(repository);
    const viaDevice = hostDeviceOf(request.raw)?.deviceId;
    const operation: SyncOperation = body.operation === 'upload' ? 'lfs_upload' : 'lfs_download';
    await this.admitRequest(reply, {
      headers: request.headers,
      userId,
      viaDevice,
      projectId,
      family: 'lfs',
      operation,
    });
    const startedAt = performance.now();
    let outcome: Awaited<ReturnType<GitLfsService['batch']>>;
    try {
      const access = await this.repositories.authorize({
        projectId,
        userId,
        mode: body.operation === 'upload' ? 'write' : 'read',
        viaDevice,
      });
      outcome = await this.lfs.batch({
        access,
        operation: body.operation,
        objects: body.objects,
        authorization: request.headers.authorization,
        endpoint: `${this.#apiUrl}/v1/git/${repository}/info/lfs/objects`,
      });
    } catch (error) {
      this.recordFailure(operation, error, startedAt);
      throw error;
    }
    this.recordSync(operation, outcome.status === 413 ? 'quota_refused' : 'ok', startedAt);
    void reply.header('content-type', 'application/vnd.git-lfs+json');
    void reply.status(outcome.status);
    return outcome.body;
  }

  // eslint-disable-next-line max-params-no-constructor/max-params-no-constructor -- NestJS parameter decorators bind independent request facets; bundling them would obscure the route contract
  @Post(':repo/info/lfs/objects/verify')
  public async lfsVerify(
    @Param('repo') repository: string,
    @Body() body: LfsVerifyDto,
    @User('id') userId: UserId,
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<void> {
    const projectId = this.requireProjectId(repository);
    const viaDevice = hostDeviceOf(request.raw)?.deviceId;
    await this.admitRequest(reply, {
      headers: request.headers,
      userId,
      viaDevice,
      projectId,
      family: 'lfs',
    });
    const access = await this.repositories.authorize({
      projectId,
      userId,
      mode: 'finalize',
      viaDevice,
    });
    const stored = await this.lfs.verify({
      access,
      oid: body.oid,
      size: body.size,
    });
    if (!stored) {
      throw new NotFoundException({
        code: 'GIT_LFS_OBJECT_MISSING',
        message: 'Object was not stored',
      });
    }
    void reply.header('content-type', 'application/vnd.git-lfs+json');
    void reply.status(200);
  }

  /**
   * Git-lfs's lock verification, which every `git push` with LFS objects calls before it uploads (cloud backup
   * admission WP12, contracts § 4). Tau has no LFS locking, so every member gets empty lists; without this route the
   * client logged a 404 on each push and fell back to "locking not supported".
   *
   * @param repository - `<projectId>` or `<projectId>.git`.
   * @param userId - The authenticated caller.
   * @param request - The request, for the cloud host it came through.
   * @param reply - The reply, for `Retry-After` and the git-lfs media type.
   * @returns Empty lock lists.
   */
  // eslint-disable-next-line max-params-no-constructor/max-params-no-constructor -- NestJS parameter decorators bind independent request facets; bundling them would obscure the route contract
  @Post(':repo/info/lfs/locks/verify')
  public async lfsLocksVerify(
    @Param('repo') repository: string,
    @User('id') userId: UserId,
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<{ ours: readonly never[]; theirs: readonly never[] }> {
    const projectId = this.requireProjectId(repository);
    const viaDevice = hostDeviceOf(request.raw)?.deviceId;
    await this.admitRequest(reply, {
      headers: request.headers,
      userId,
      viaDevice,
      projectId,
      family: 'lfs',
    });
    await this.repositories.authorize({ projectId, userId, mode: 'read', viaDevice });
    void reply.header('content-type', 'application/vnd.git-lfs+json');
    void reply.status(200);
    return { ours: [], theirs: [] };
  }

  /**
   * The audited ref-removal verb (D24, I2): the only way a conflict line
   * leaves the Hosted Remote, since the push hook refuses every deletion.
   * Owner only. A version is never removed, so a tag is refused
   * `GIT_REF_NOT_REMOVABLE`. `finalize` rather than `write` authorizes it,
   * because a removal must stay possible for an owner whose plan allowance is
   * spent — it is how they free some.
   *
   * @param repository - `<projectId>` or `<projectId>.git`.
   * @param ref - The full ref name, `refs/heads/conflicts/<line>`.
   * @param userId - The authenticated caller.
   * @param request - The request, for the cloud host it came through (which is refused).
   * @param reply - The reply, for `Retry-After`.
   * @returns The removed ref and the tip it held.
   */
  // eslint-disable-next-line max-params-no-constructor/max-params-no-constructor -- NestJS parameter decorators bind independent request facets; bundling them would obscure the route contract
  @Delete(':repo/refs')
  public async removeRef(
    @Param('repo') repository: string,
    @Query('name') ref: string | undefined,
    @User('id') userId: UserId,
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<RefRemoval> {
    const projectId = this.requireProjectId(repository);
    const viaDevice = hostDeviceOf(request.raw)?.deviceId;
    await this.admitRequest(reply, {
      headers: request.headers,
      userId,
      viaDevice,
      projectId,
      family: 'rpc',
    });
    if (ref === undefined || ref === '') {
      throw new BadRequestException({
        code: 'GIT_REF_NOT_REMOVABLE',
        message: 'Name the ref to remove.',
      });
    }
    /* A cloud host authorizes as `write` (I10), which `removeRef` refuses as
       not the owner — behind the transport's allowlist, which refuses it first. */
    const access = await this.repositories.authorize({
      projectId,
      userId,
      mode: 'finalize',
      viaDevice,
    });
    return this.withRetryAfter(reply, async () => this.repositories.removeRef({ access, ref, committedBy: userId }));
  }

  /**
   * Starts every series a backup rule reads at zero (cloud backup admission D12, R3-1): every hook code,
   * `unknown` and `other` on a first backup, and the retired codes, check-failed, `unknown` and `other` on any other push
   * (`first_backup` `false` or `unknown`, which a worker below WP2a reports), each for every client-rules value.
   * `increase()` cannot see a counter's first sample, so without this the first such refusal after a restart
   * would not page.
   */
  public onModuleInit(): void {
    const seeds: ReadonlyArray<readonly [HookRefusalCode, FirstBackup]> = [
      ...countedHookRefusalCodes.map((code) => [code, 'true'] as const),
      ...unflaggedPagingRefusalCodes.flatMap((code) => [[code, 'false'] as const, [code, 'unknown'] as const]),
    ];
    for (const [code, firstBackup] of seeds) {
      for (const rules of ['current', 'older', 'none'] as const) {
        this.metrics.syncHookRefusals.add(0, {
          'tau.sync.refusal.code': code,
          'tau.sync.first_backup': firstBackup,
          'tau.sync.client_rules': rules,
        } satisfies SyncHookRefusalAttributes);
      }
    }
  }

  /**
   * Spends one request of this caller's account-wide budget and of its budget
   * on this project (D22, I11).
   *
   * Before authorization, so a loop — on one project or cycling many — is
   * refused before it costs a database read (the reads a recent caller's
   * request starts beside sign-in stop with its first refusal); the keys are the caller's own,
   * so it cannot drain anybody else's. A cloud host is its own caller
   * (`device:<id>`, RV-W10 F1): a looping host spends its windows, never the
   * owner's on this project or any other (I10, I11).
   *
   * A refusal on a sync route is counted as a `GIT_RATE_LIMITED` refusal of
   * `operation`; it is refused before the request's own count starts.
   *
   * @throws HttpException `429` with `Retry-After` when the window is spent.
   */
  private async admitRequest(
    reply: FastifyReply,
    args: {
      headers: IncomingHttpHeaders;
      userId: UserId;
      viaDevice: string | undefined;
      projectId: ProjectId;
      family: keyof typeof gitRequestsPerWindow;
      /** The sync operation this request is, when it is one. */
      operation?: SyncOperation;
    },
  ): Promise<void> {
    const caller = args.viaDevice === undefined ? args.userId : `device:${args.viaDevice}`;
    /* Both at once: a request the account's budget refuses costs this project's budget nothing that outlives the window. */
    const budgets = await Promise.all(
      [
        { key: `git:user:${caller}`, limit: gitRequestsPerUserPerWindow },
        { key: `git:${args.family}:${caller}:${args.projectId}`, limit: gitRequestsPerWindow[args.family] },
      ].map(async (bucket) =>
        this.rateLimiter.consumeWindowBudget({ ...bucket, windowSeconds: gitRequestWindowSeconds }),
      ),
    );
    const spent = budgets.find((budget) => !budget.allowed);
    if (spent === undefined) {
      if (args.viaDevice === undefined) {
        this.recentCallers.remember(args.headers, args.userId);
      }
      return;
    }
    /* A caller over its budget starts no read before the next request is admitted. */
    this.recentCallers.forget(args.headers);
    void reply.header('retry-after', String(spent.retryAfterSeconds));
    const refusal = new HttpException(
      {
        code: 'GIT_RATE_LIMITED',
        message: 'Too many requests; retry shortly.',
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
    if (args.operation !== undefined) {
      this.recordRefusal(args.operation, refusal);
    }
    throw refusal;
  }

  /** The request's stage clock, started with the time sign-in already took. */
  private stagesOf(reply: FastifyReply, operation: GitOperation): GitRequestStages {
    return new GitRequestStages({ metrics: this.metrics, operation, elapsedMilliseconds: reply.elapsedTime });
  }

  private requireProjectId(repository: string): ProjectId {
    const projectId = projectIdFromRepository(repository);
    if (projectId === undefined) {
      throw new NotFoundException({
        code: 'GIT_REPOSITORY_NOT_FOUND',
        message: 'Repository not found',
      });
    }
    return projectId;
  }

  /**
   * The child outlives neither an incomplete response nor a client that walks
   * away: an upload-pack whose reader disappears would otherwise block on a
   * full stdout pipe. A completed response lets the child finish.
   */
  private abortWhenClientLeaves(reply: FastifyReply): AbortSignal {
    const abort = new AbortController();
    reply.raw.once('close', () => {
      if (!reply.raw.writableFinished) {
        abort.abort();
      }
    });
    return abort.signal;
  }

  /**
   * One line per push naming each ref's answer, `warn` when any was refused: git answers a refused ref with HTTP 200,
   * so the request log alone reads a refused push as a good one.
   */
  private logPushRefs(
    projectId: ProjectId,
    outcome: SyncOutcome | undefined,
    answers: readonly ReceivePackRefResult[],
  ): void {
    if (answers.length === 0) {
      return;
    }
    const fields = {
      projectId,
      outcome,
      refs: answers.slice(0, loggedPushRefLimit),
      ...(answers.length > loggedPushRefLimit ? { omittedRefs: answers.length - loggedPushRefLimit } : {}),
    };
    if (answers.some((answer) => answer.status === 'ng')) {
      this.#logger.warn(fields, 'A push was refused for some refs');
    } else {
      this.#logger.log(fields, 'A push updated its refs');
    }
  }

  /**
   * A push the hook or git's receive refused (cloud backup admission D12): one `tau.sync.hook_refusals`
   * increment per distinct code, and one `A push was refused` line naming the codes, never a sentence, ref name,
   * path or commit id. `backup-first-logs`, `backup-retired-logs` and `backup-terminal-loop` read the line.
   */
  private recordHookRefusal(
    refusal: HookRefusal,
    push: Readonly<{
      projectId: ProjectId;
      userId: UserId;
      firstBackup: FirstBackup;
      clientRules: ClientRules;
      client: string | undefined;
      startedAt: number;
    }>,
  ): void {
    for (const { code } of refusal.codes) {
      this.metrics.syncHookRefusals.add(1, {
        'tau.sync.refusal.code': code satisfies HookRefusalCode,
        'tau.sync.first_backup': push.firstBackup,
        'tau.sync.client_rules': push.clientRules,
      } satisfies SyncHookRefusalAttributes);
    }
    this.#logger.warn(
      {
        /* eslint-disable @typescript-eslint/naming-convention -- log fields the Loki rules read by these names */
        projectId: push.projectId,
        pusher: push.userId,
        codes: refusal.codes,
        terminal: refusal.terminal,
        first_backup: push.firstBackup,
        client_rules: push.clientRules,
        durationMs: Math.round(performance.now() - push.startedAt),
        ...(push.client === undefined ? {} : { client: push.client }),
        /* eslint-enable @typescript-eslint/naming-convention -- end of the log fields */
      },
      'A push was refused',
    );
  }

  /** One sync request's count and latency, recorded once where its answer is decided; the latency says where git ran. */
  private recordSync(operation: SyncOperation, outcome: SyncOutcome, startedAt: number): void {
    const attributes = {
      'tau.sync.operation': operation,
      outcome,
    } satisfies SyncOperationAttributes;
    this.metrics.syncOperations.add(1, attributes);
    this.metrics.syncOperationDuration.record((performance.now() - startedAt) / 1000, {
      ...attributes,
      ...this.#execution,
    } satisfies SyncOperationDurationAttributes);
  }

  /** A sync request that threw: its typed refusal, if it was one, then its count and latency. */
  private recordFailure(operation: SyncOperation, error: unknown, startedAt: number): void {
    this.recordRefusal(operation, error);
    this.recordSync(operation, syncOutcomeOf(error), startedAt);
  }

  /** One `tau.sync.refusals` increment for an HTTP refusal; nothing for any other throw. */
  private recordRefusal(operation: SyncOperation, error: unknown): void {
    const refusal = syncRefusalOf(error);
    if (refusal !== undefined) {
      this.metrics.syncRefusals.add(1, {
        'tau.sync.operation': operation,
        ...refusal,
      } satisfies SyncRefusalAttributes);
    }
  }

  /**
   * Attaches `Retry-After` to every 503 and service-raised 429 this controller
   * answers.
   *
   * The 503s all mean the same thing to a client: a lost manifest race (D4), a
   * worker with no lease disk (D33) and an owner already holding this worker's
   * other lease (D22) are all "come back shortly". The 429 is the owner's daily
   * hydrate budget (D22), which carries its own wait. The filter that renders a
   * git-protocol refusal writes status and body onto this same reply, so a
   * header set here survives it.
   */
  private async withRetryAfter<T>(reply: FastifyReply, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof ServiceUnavailableException) {
        void reply.header('retry-after', String(gitRetryAfterSeconds));
      } else if (error instanceof HttpException) {
        /* The daily hydrate budget's 429 names its own wait in the body. */
        const { retryAfterSeconds } = error.getResponse() as {
          retryAfterSeconds?: unknown;
        };
        if (typeof retryAfterSeconds === 'number') {
          void reply.header('retry-after', String(retryAfterSeconds));
        }
      }
      throw error;
    }
  }
}
