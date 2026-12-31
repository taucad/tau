import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { HttpException, HttpStatus, Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { IncomingMessage } from 'node:http';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Environment } from '@taucad/api-core';
import type { RedisService } from '@taucad/api-redis';
import { attachHostDevice } from '@taucad/api-auth';
import { testUserId } from '@taucad/types/testing/user-id.fixture';
import {
  gitRequestsPerUserPerWindow,
  gitRequestsPerWindow,
  quotaRefusalMarker,
} from '@taucad/api-git-core/git.constants';
import {
  clientRulesOf,
  firstBackupOf,
  GitController,
  loggedPushRefLimit,
  receivePackOutcome,
  receivePackRefResults,
  syncOutcomeOf,
} from '#api/git/git.controller.js';
import { countedHookRefusalCodes, unflaggedPagingRefusalCodes } from '@taucad/api-git-core/hook-refusals';
import { TauMetrics } from '@taucad/telemetry';
import type { GitExecution } from '@taucad/api-git-core/forwarding/git-execution';
import type { GitLfsService } from '#api/git/git-lfs.service.js';
import type { GitAccess, GitRepositoryService } from '#api/git/git.service.js';
import { PublicationRateLimiterService } from '@taucad/api-redis';
import type { MetricsService } from '@taucad/api-observability/metrics';
import { examplePrefixedId, exampleId } from '@taucad/ids/testing';
import { idPrefix } from '@taucad/ids';
import { generateProjectId, projectIdSchema } from '@taucad/project-core/project-id';
import type { ProjectId } from '@taucad/project-core/project-id';
import { pairedDeviceIdSchema } from '@taucad/project-core/paired-device-id';

const projectIdOf = (seed: string) => projectIdSchema.parse(examplePrefixedId(idPrefix.project, seed));

/**
 * D22 / charter I11 / L6-F3: every Hosted Remote route spends a per-`(user,
 * project)` budget before it authorizes or hydrates anything, and a spent
 * budget is a `429` carrying `Retry-After`.
 *
 * The limiter is the real one over a Redis whose `eval` keeps the counters the
 * Lua script would, so the key, the window and the wait are all the product's.
 */
const countingRedis = (): RedisService => {
  const counters = new Map<string, number>();
  return {
    client: {
      // oxlint-disable-next-line max-params -- `eval(script, numberOfKeys, key, expiry, count)` is Redis's own signature
      eval: async (_script: string, _keys: number, key: string, _expiry: string, count: string): Promise<number> => {
        const next = (counters.get(key) ?? 0) + Number(count);
        counters.set(key, next);
        return next;
      },
    },
  } as unknown as RedisService;
};

const replyStub = (): {
  reply: FastifyReply;
  headers: Record<string, string>;
} => {
  const headers: Record<string, string> = {};
  const reply = {
    elapsedTime: 12,
    header: (name: string, value: string) => {
      headers[name] = value;
      return reply;
    },
  };
  return { reply: reply as unknown as FastifyReply, headers };
};

/** A request no cloud host came through: the owner's own session. */
const ownRequest = (): FastifyRequest => ({ raw: mock<IncomingMessage>(), headers: {} }) as unknown as FastifyRequest;

/** A request the git transport admitted as the cloud host `agent_cloud` of `user-owner`. */
const hostRequest = (projectId: ProjectId): FastifyRequest => {
  const raw = mock<IncomingMessage>();
  attachHostDevice(raw, {
    ownerId: testUserId('user-owner'),
    deviceId: exampleId(pairedDeviceIdSchema, 'agent_cloud'),
    projectId,
  });
  return { raw, headers: {} } as unknown as FastifyRequest;
};

describe('GitController request budget (D22)', () => {
  it('answers the request past the window with 429 and Retry-After, before authorizing it', async () => {
    let authorized = 0;
    const repositories = {
      authorizeRequest: async () => {
        authorized += 1;
        return {
          projectId: projectIdOf('w9'),
          ownerId: testUserId('user-owner'),
          role: 'read',
          remainingBytes: 0,
          storageLimitBytes: 0,
        };
      },
      advertiseRefs: async () => new Uint8Array(),
    } as unknown as GitRepositoryService;
    const controller = new GitController(
      { get: () => 'https://api.tau.test' } as unknown as ConfigService<Environment, true>,
      repositories,
      {} as unknown as GitLfsService,
      new PublicationRateLimiterService(countingRedis()),
    );

    for (let request = 0; request < gitRequestsPerWindow.rpc; request += 1) {
      // oxlint-disable-next-line no-await-in-loop -- sequential by definition: the budget is a count
      await controller.infoRefs(
        `${projectIdOf('w9')}.git`,
        'git-upload-pack',
        testUserId('user-reader'),
        ownRequest(),
        replyStub().reply,
      );
    }
    const { reply, headers } = replyStub();
    await expect(
      controller.infoRefs(
        `${projectIdOf('w9')}.git`,
        'git-upload-pack',
        testUserId('user-reader'),
        ownRequest(),
        reply,
      ),
    ).rejects.toMatchObject({
      status: 429,
      response: { code: 'GIT_RATE_LIMITED' },
    });
    expect(Number(headers['retry-after'])).toBeGreaterThan(0);
    expect(authorized).toBe(gitRequestsPerWindow.rpc);

    /* The budget is per `(user, project)`: another caller on the same project
       is untouched by the first one's loop. */
    await expect(
      controller.infoRefs(
        `${projectIdOf('w9')}.git`,
        'git-upload-pack',
        testUserId('user-someone-else'),
        ownRequest(),
        replyStub().reply,
      ),
    ).resolves.toBeDefined();
  });

  /* I11 / RV-W9: cycling project ids cannot buy unbounded authorization reads,
     because one account-wide budget is spent ahead of every project's. */
  it('refuses an account cycling project ids once its account-wide window is spent', async () => {
    let authorized = 0;
    const controller = new GitController(
      { get: () => 'https://api.tau.test' } as unknown as ConfigService<Environment, true>,
      {
        authorizeRequest: async () => {
          authorized += 1;
          return { projectId: projectIdOf('w9'), ownerId: 'user-owner', role: 'read' };
        },
        advertiseRefs: async () => new Uint8Array(),
      } as unknown as GitRepositoryService,
      {} as unknown as GitLfsService,
      new PublicationRateLimiterService(countingRedis()),
    );

    for (let request = 0; request < gitRequestsPerUserPerWindow; request += 1) {
      // oxlint-disable-next-line no-await-in-loop -- sequential by definition: the budget is a count
      await controller.infoRefs(
        generateProjectId(),
        'git-upload-pack',
        testUserId('user-cycler'),
        ownRequest(),
        replyStub().reply,
      );
    }
    const { reply, headers } = replyStub();
    await expect(
      controller.infoRefs(projectIdOf('fresh'), 'git-upload-pack', testUserId('user-cycler'), ownRequest(), reply),
    ).rejects.toMatchObject({
      status: 429,
    });
    expect(headers['retry-after']).toBeDefined();
    expect(authorized).toBe(gitRequestsPerUserPerWindow);
  });

  it('carries the owner’s hydrate-budget wait as Retry-After', async () => {
    const controller = new GitController(
      { get: () => 'https://api.tau.test' } as unknown as ConfigService<Environment, true>,
      {
        authorizeRequest: async () => ({
          projectId: projectIdOf('w9'),
          ownerId: testUserId('user-owner'),
          role: 'read',
        }),
        advertiseRefs: async () => {
          throw new HttpException(
            {
              code: 'GIT_HYDRATE_BUDGET_EXHAUSTED',
              message: 'spent',
              retryAfterSeconds: 3600,
            },
            HttpStatus.TOO_MANY_REQUESTS,
          );
        },
      } as unknown as GitRepositoryService,
      {} as unknown as GitLfsService,
      new PublicationRateLimiterService(countingRedis()),
    );
    const { reply, headers } = replyStub();

    await expect(
      controller.infoRefs(projectIdOf('w9'), 'git-upload-pack', testUserId('user-reader'), ownRequest(), reply),
    ).rejects.toMatchObject({
      status: 429,
    });
    expect(headers['retry-after']).toBe('3600');
  });
});

describe('GitController cloud host attribution (W10, D21)', () => {
  it('should authorize a push the git transport admitted as a cloud host via that device, and the owner own push via none', async () => {
    const authorized: Array<{ viaDevice?: string | undefined }> = [];
    const controller = new GitController(
      { get: () => 'https://api.tau.test' } as unknown as ConfigService<Environment, true>,
      {
        authorizeRequest: async (args: { viaDevice?: string | undefined }) => {
          authorized.push(args);
          return {
            projectId: projectIdOf('w1'),
            ownerId: testUserId('user-owner'),
            role: 'write',
            remainingBytes: 1,
            storageLimitBytes: 1,
          };
        },
        receivePack: async () => ({
          report: new Uint8Array(),
          historyBefore: false,
        }),
      } as unknown as GitRepositoryService,
      {} as unknown as GitLfsService,
      new PublicationRateLimiterService(countingRedis()),
    );
    const push = async (request: FastifyRequest): Promise<void> => {
      const { reply } = replyStub();
      Reflect.set(reply, 'raw', {
        once: () => undefined,
        writableFinished: true,
      });
      await controller.receivePack(projectIdOf('w1'), testUserId('user-owner'), request, reply);
    };

    await push(hostRequest(projectIdOf('w1')));
    await push(ownRequest());

    expect(authorized.map((args) => args.viaDevice)).toEqual(['agent_cloud', undefined]);
  });
});

describe('GitController cloud host budgets (RV-W10 F1, F2)', () => {
  it('should spend a cloud host its own request windows, so a host at its budget leaves the owner admitted', async () => {
    const authorized: Array<{ viaDevice?: string | undefined }> = [];
    const controller = new GitController(
      { get: () => 'https://api.tau.test' } as unknown as ConfigService<Environment, true>,
      {
        authorizeRequest: async (args: { viaDevice?: string | undefined }) => {
          authorized.push(args);
          return {
            projectId: projectIdOf('w1'),
            ownerId: testUserId('user-owner'),
            role: 'write',
            remainingBytes: 0,
            storageLimitBytes: 0,
          };
        },
        advertiseRefs: async () => new Uint8Array(),
      } as unknown as GitRepositoryService,
      {} as unknown as GitLfsService,
      new PublicationRateLimiterService(countingRedis()),
    );

    for (let request = 0; request < gitRequestsPerWindow.rpc; request += 1) {
      // oxlint-disable-next-line no-await-in-loop -- sequential by definition: the budget is a count
      await controller.infoRefs(
        projectIdOf('w1'),
        'git-upload-pack',
        testUserId('user-owner'),
        hostRequest(projectIdOf('w1')),
        replyStub().reply,
      );
    }
    await expect(
      controller.infoRefs(
        projectIdOf('w1'),
        'git-upload-pack',
        testUserId('user-owner'),
        hostRequest(projectIdOf('w1')),
        replyStub().reply,
      ),
    ).rejects.toMatchObject({ status: 429 });

    await expect(
      controller.infoRefs(
        projectIdOf('w1'),
        'git-upload-pack',
        testUserId('user-owner'),
        ownRequest(),
        replyStub().reply,
      ),
    ).resolves.toBeDefined();
    expect(authorized[0]?.viaDevice).toBe('agent_cloud');
    expect(authorized.at(-1)?.viaDevice).toBeUndefined();
  });

  it('should authorize the removal verb as the cloud host, which the service holds at write', async () => {
    const authorized: Array<{ viaDevice?: string | undefined; mode?: string }> = [];
    const controller = new GitController(
      { get: () => 'https://api.tau.test' } as unknown as ConfigService<Environment, true>,
      {
        authorize: async (args: { viaDevice?: string | undefined; mode?: string }) => {
          authorized.push(args);
          throw new HttpException({ code: 'GIT_REF_REMOVAL_OWNER_ONLY' }, HttpStatus.FORBIDDEN);
        },
      } as unknown as GitRepositoryService,
      {} as unknown as GitLfsService,
      new PublicationRateLimiterService(countingRedis()),
    );

    await expect(
      controller.removeRef(
        projectIdOf('w1'),
        'refs/heads/conflicts/main/device-b',
        testUserId('user-owner'),
        hostRequest(projectIdOf('w1')),
        replyStub().reply,
      ),
    ).rejects.toMatchObject({ status: 403 });
    expect(authorized).toEqual([expect.objectContaining({ mode: 'finalize', viaDevice: 'agent_cloud' })]);
  });
});

/** WP12 (cloud backup admission, contracts § 4): git-lfs's lock check gets empty lists, not a 404. */
describe('GitController LFS lock verification', () => {
  it('should answer a member empty lock lists in the git-lfs media type after a read authorization', async () => {
    const authorized: Array<{ projectId?: string; mode?: string; viaDevice?: string | undefined }> = [];
    const controller = new GitController(
      { get: () => 'https://api.tau.test' } as unknown as ConfigService<Environment, true>,
      {
        authorize: async (args: { projectId?: string; mode?: string; viaDevice?: string | undefined }) => {
          authorized.push(args);
          const access: Partial<GitAccess> = {};
          return access;
        },
      } as unknown as GitRepositoryService,
      {} as unknown as GitLfsService,
      new PublicationRateLimiterService(countingRedis()),
    );
    const statuses: number[] = [];
    const { reply, headers } = replyStub();
    (reply as unknown as { status: (code: number) => FastifyReply }).status = (code) => {
      statuses.push(code);
      return reply;
    };

    await expect(
      controller.lfsLocksVerify(`${projectIdOf('wp12')}.git`, testUserId('user-owner'), ownRequest(), reply),
    ).resolves.toEqual({
      ours: [],
      theirs: [],
    });
    expect(authorized).toEqual([
      { projectId: projectIdOf('wp12'), userId: 'user-owner', mode: 'read', viaDevice: undefined },
    ]);
    expect(headers['content-type']).toBe('application/vnd.git-lfs+json');
    expect(statuses).toEqual([200]);
  });

  it('should refuse a caller the project does not admit', async () => {
    const controller = new GitController(
      { get: () => 'https://api.tau.test' } as unknown as ConfigService<Environment, true>,
      {
        authorize: async () => {
          throw new HttpException({ code: 'GIT_PROJECT_NOT_FOUND' }, HttpStatus.NOT_FOUND);
        },
      } as unknown as GitRepositoryService,
      {} as unknown as GitLfsService,
      new PublicationRateLimiterService(countingRedis()),
    );

    await expect(
      controller.lfsLocksVerify(projectIdOf('wp12'), testUserId('user-stranger'), ownRequest(), replyStub().reply),
    ).rejects.toMatchObject({ status: 404 });
  });
});

/**
 * W36 D1: git answers a refused ref with HTTP 200, so a push's outcome is read
 * from its report-status, plain or inside side-band 1, never from the status.
 */
describe('receivePackOutcome', () => {
  const pkt = (line: string): string => `${(line.length + 4).toString(16).padStart(4, '0')}${line}`;
  const report = (...lines: string[]): Uint8Array<ArrayBuffer> =>
    Buffer.from(`${lines.map((line) => pkt(line)).join('')}0000`);
  const sideBand = (...lines: string[]): Uint8Array<ArrayBuffer> =>
    report(`\u0001${lines.map((line) => pkt(line)).join('')}0000`);

  it.each([
    ['an accepted push', report('unpack ok\n', 'ok refs/heads/main\n'), 'ok'],
    ['an accepted push over side-band', sideBand('unpack ok\n', 'ok refs/heads/main\n'), 'ok'],
    ['a non-fast-forward refusal', report('unpack ok\n', 'ng refs/heads/main non-fast-forward\n'), 'ref_rejected'],
    [
      'a hook refusal over side-band',
      sideBand('unpack ok\n', 'ng refs/heads/main pre-receive hook declined\n'),
      'ref_rejected',
    ],
    [
      'a quota refusal from the pre-receive hook',
      report(
        `\u0002${quotaRefusalMarker} — this push needs 10 bytes more than the plan allows.\n`,
        '\u0001',
        'unpack ok\n',
        'ng refs/heads/main pre-receive hook declined\n',
      ),
      'quota_refused',
    ],
    ['an unpack failure', report('unpack index-pack abnormal exit\n', 'ng refs/heads/main unpacker error\n'), 'error'],
    ['the flush-only probe before a large push, which is not a push', Buffer.from('0000'), undefined],
  ])('maps %s', (_label, body, outcome) => {
    expect(receivePackOutcome(body)).toBe(outcome);
  });

  /* A refusal answered with HTTP 200 is named in the API's own log: each ref, `ok` or `ng` with its reason. */
  it('reads every ref’s answer, plain or over side-band, and nothing for the flush-only probe', () => {
    expect(
      receivePackRefResults(
        sideBand('unpack ok\n', 'ok refs/tau/ops/device-a\n', 'ng refs/heads/main non-fast-forward\n'),
      ),
    ).toStrictEqual([
      { ref: 'refs/tau/ops/device-a', status: 'ok' },
      { ref: 'refs/heads/main', status: 'ng', reason: 'non-fast-forward' },
    ]);
    expect(receivePackRefResults(report('unpack ok\n', 'ok refs/heads/main\n'))).toStrictEqual([
      { ref: 'refs/heads/main', status: 'ok' },
    ]);
    expect(receivePackRefResults(Buffer.from('0000'))).toStrictEqual([]);
  });

  it('keeps control bytes out and bounds what it reads', () => {
    const [refused] = receivePackRefResults(report(`ng refs/heads/main ${'x'.repeat(400)}\u0002\n`));
    expect(refused?.reason).toBe('x'.repeat(160));
    expect(loggedPushRefLimit).toBe(20);
  });
});

describe('syncOutcomeOf', () => {
  it.each([
    [new HttpException({ code: 'GIT_QUOTA_EXCEEDED' }, HttpStatus.PAYLOAD_TOO_LARGE), 'quota_refused'],
    [new HttpException({ code: 'GIT_SYNC_NOT_ENTITLED' }, HttpStatus.FORBIDDEN), 'unauthorized'],
    [new HttpException({ code: 'PROJECT_NOT_FOUND' }, HttpStatus.NOT_FOUND), 'unauthorized'],
    [new HttpException({ code: 'GIT_PUSH_RACE_LOST' }, HttpStatus.SERVICE_UNAVAILABLE), 'conflict'],
    /* W14 Finding 3: a retryable capacity refusal is busy, so availability is not read off it. */
    [new HttpException({ code: 'GIT_LEASE_OWNER_BUSY' }, HttpStatus.SERVICE_UNAVAILABLE), 'busy'],
    [new HttpException({ code: 'GIT_LEASE_DISK_FULL' }, HttpStatus.SERVICE_UNAVAILABLE), 'busy'],
    [new HttpException({ code: 'GIT_SERVICE_RESTARTING' }, HttpStatus.SERVICE_UNAVAILABLE), 'busy'],
    [new HttpException({ code: 'GIT_HYDRATE_BUDGET_EXHAUSTED' }, HttpStatus.TOO_MANY_REQUESTS), 'busy'],
    [new HttpException({ code: 'GIT_RATE_LIMITED' }, HttpStatus.TOO_MANY_REQUESTS), 'busy'],
    /* DW2: a freeze held past its 5 s is the remote telling the client to wait 1 s, not a failure. */
    [new HttpException({ code: 'GIT_REPOSITORY_FROZEN' }, HttpStatus.TOO_MANY_REQUESTS), 'busy'],
    /* A 503 without a capacity code is not a refusal a client is told to wait out. */
    [new HttpException('This project’s storage account is unavailable.', HttpStatus.SERVICE_UNAVAILABLE), 'error'],
    [new HttpException({ code: 'GIT_REPOSITORY_INCOMPLETE' }, HttpStatus.INTERNAL_SERVER_ERROR), 'error'],
    [new Error('socket hang up'), 'error'],
  ])('maps %o to %s', (error, outcome) => {
    expect(syncOutcomeOf(error)).toBe(outcome);
  });
});

describe('GitController sync telemetry', () => {
  const metrics = () => ({
    syncOperations: { add: vi.fn() },
    syncOperationDuration: { record: vi.fn() },
    gitRequestStageDuration: { record: vi.fn() },
    syncPackBytes: { record: vi.fn() },
    syncRefusals: { add: vi.fn() },
    syncHookRefusals: { add: vi.fn() },
  });
  const controllerWith = (
    repositories: Partial<GitRepositoryService>,
    recorded: ReturnType<typeof metrics>,
    execution?: Pick<GitExecution, 'mode' | 'affinity'>,
  ) =>
    new GitController(
      { get: () => 'https://api.tau.test' } as unknown as ConfigService<Environment, true>,
      repositories as GitRepositoryService,
      {} as unknown as GitLfsService,
      new PublicationRateLimiterService(countingRedis()),
      recorded as unknown as MetricsService,
      execution,
    );
  const access = {
    projectId: projectIdOf('d1'),
    ownerId: testUserId('user-owner'),
    role: 'owner',
    remainingBytes: 1,
    storageLimitBytes: 1,
  };
  const push = {
    raw: mock<IncomingMessage>(),
    headers: {},
  } as unknown as FastifyRequest;

  it('counts a push git refused inside its 200 as ref_rejected, once', async () => {
    const recorded = metrics();
    const controller = controllerWith(
      {
        authorizeRequest: async () => access as unknown as GitAccess,
        receivePack: async () => ({
          report: Buffer.from('000eunpack ok\n0028ng refs/heads/main non-fast-forward\n0000'),
          historyBefore: true,
        }),
      },
      recorded,
    );

    const { reply: stub } = replyStub();
    const reply = {
      header: stub.header,
      raw: { once: vi.fn() },
    } as unknown as FastifyReply;
    await controller.receivePack(`${projectIdOf('d1')}.git`, testUserId('user-owner'), push, reply);

    expect(recorded.syncOperations.add).toHaveBeenCalledExactlyOnceWith(1, {
      'tau.sync.operation': 'push',
      outcome: 'ref_rejected',
    });
  });

  /* The refused ref and its reason reach the log: a 200 in the request log is not a landed push. */
  it('logs each ref’s answer, warning when one was refused', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    try {
      const answers = [
        Buffer.from('000eunpack ok\n0028ng refs/heads/main non-fast-forward\n0000'),
        Buffer.from('000eunpack ok\n0017ok refs/heads/main\n0000'),
      ];
      const controller = controllerWith(
        {
          authorizeRequest: async () => access as unknown as GitAccess,
          receivePack: async () => ({
            report: answers.shift() ?? Buffer.from('0000'),
            historyBefore: true,
          }),
        },
        metrics(),
      );
      const { reply: stub } = replyStub();
      const reply = {
        header: stub.header,
        raw: { once: vi.fn() },
      } as unknown as FastifyReply;

      await controller.receivePack(`${projectIdOf('d1')}.git`, testUserId('user-owner'), push, reply);
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        {
          projectId: projectIdOf('d1'),
          outcome: 'ref_rejected',
          refs: [
            {
              ref: 'refs/heads/main',
              status: 'ng',
              reason: 'non-fast-forward',
            },
          ],
        },
        'A push was refused for some refs',
      );
      await controller.receivePack(`${projectIdOf('d1')}.git`, testUserId('user-owner'), push, reply);
      expect(log).toHaveBeenCalledWith(
        {
          projectId: projectIdOf('d1'),
          outcome: 'ok',
          refs: [{ ref: 'refs/heads/main', status: 'ok' }],
        },
        'A push updated its refs',
      );
      /* The flush-only probe names no ref, and is not logged as a push. */
      log.mockClear();
      await controller.receivePack(`${projectIdOf('d1')}.git`, testUserId('user-owner'), push, reply);
      expect(log).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
      log.mockRestore();
    }
  });

  /* DB1, W14 SLO-7: the advertisement is answered from the manifest, and its count and latency are its own. */
  it.each(['git-upload-pack', 'git-receive-pack'] as const)(
    'counts a served %s advertisement as advertise ok with its latency, and no push or fetch',
    async (service) => {
      const recorded = metrics();
      const controller = controllerWith(
        {
          authorizeRequest: async () => access as unknown as GitAccess,
          advertiseRefs: async () => Buffer.from('0000'),
        },
        recorded,
      );

      await controller.infoRefs(
        `${projectIdOf('d1')}.git`,
        service,
        testUserId('user-owner'),
        ownRequest(),
        replyStub().reply,
      );

      expect(recorded.syncOperations.add).toHaveBeenCalledExactlyOnceWith(1, {
        'tau.sync.operation': 'advertise',
        outcome: 'ok',
      });
      expect(recorded.syncOperationDuration.record).toHaveBeenCalledExactlyOnceWith(expect.any(Number), {
        'tau.sync.operation': 'advertise',
        outcome: 'ok',
        'tau.git.execution': 'in_process',
        'tau.git.affinity': 'off',
      });
      expect(recorded.syncRefusals.add).not.toHaveBeenCalled();
    },
  );

  /* Hosted Remote Storage DV1: in-process, forwarded and rendezvous latencies are told apart on the histogram alone. */
  it.each([
    [{ mode: 'in_process', affinity: 'off' }],
    [{ mode: 'forwarded', affinity: 'off' }],
    [{ mode: 'forwarded', affinity: 'rendezvous' }],
  ] as const)('labels push latency with where git ran (%o), and keeps the count unlabelled', async (execution) => {
    const recorded = metrics();
    const controller = controllerWith(
      {
        authorizeRequest: async () => access as unknown as GitAccess,
        receivePack: async () => ({
          report: Buffer.from('000eunpack ok\n0017ok refs/heads/main\n0000'),
          historyBefore: true,
        }),
      },
      recorded,
      execution,
    );

    const { reply: stub } = replyStub();
    const reply = {
      header: stub.header,
      raw: { once: vi.fn() },
    } as unknown as FastifyReply;
    await controller.receivePack(`${projectIdOf('d1')}.git`, testUserId('user-owner'), push, reply);

    expect(recorded.syncOperations.add).toHaveBeenCalledExactlyOnceWith(1, {
      'tau.sync.operation': 'push',
      outcome: 'ok',
    });
    expect(recorded.syncOperationDuration.record).toHaveBeenCalledExactlyOnceWith(expect.any(Number), {
      'tau.sync.operation': 'push',
      outcome: 'ok',
      'tau.git.execution': execution.mode,
      'tau.git.affinity': execution.affinity,
    });
  });

  it('counts a push refused for quota at the advertisement as quota_refused', async () => {
    const recorded = metrics();
    const controller = controllerWith(
      {
        authorizeRequest: async () => {
          throw new HttpException({ code: 'GIT_QUOTA_EXCEEDED' }, HttpStatus.PAYLOAD_TOO_LARGE);
        },
      },
      recorded,
    );

    await expect(
      controller.infoRefs(
        `${projectIdOf('d1')}.git`,
        'git-receive-pack',
        testUserId('user-owner'),
        ownRequest(),
        replyStub().reply,
      ),
    ).rejects.toBeInstanceOf(HttpException);

    expect(recorded.syncOperations.add).toHaveBeenCalledExactlyOnceWith(1, {
      'tau.sync.operation': 'push',
      outcome: 'quota_refused',
    });
  });

  /* W14 N1: every typed refusal by code, beside the outcome, so a lost race is a share of pushes. */
  it.each([
    ['GIT_LEASE_OWNER_BUSY', HttpStatus.SERVICE_UNAVAILABLE, 'busy'],
    ['GIT_LEASE_DISK_FULL', HttpStatus.SERVICE_UNAVAILABLE, 'busy'],
    ['GIT_HYDRATE_BUDGET_EXHAUSTED', HttpStatus.TOO_MANY_REQUESTS, 'busy'],
    ['GIT_SERVICE_RESTARTING', HttpStatus.SERVICE_UNAVAILABLE, 'busy'],
    ['GIT_REPOSITORY_FROZEN', HttpStatus.TOO_MANY_REQUESTS, 'busy'],
    ['GIT_PUSH_RACE_LOST', HttpStatus.SERVICE_UNAVAILABLE, 'conflict'],
    ['GIT_PUSH_NOT_COMMITTABLE', HttpStatus.UNPROCESSABLE_ENTITY, 'error'],
    ['GIT_REPOSITORY_CEILING_EXCEEDED', HttpStatus.PAYLOAD_TOO_LARGE, 'quota_refused'],
  ] as const)(
    'counts a push refused %s (HTTP %i) as one refusal by that code, outcome %s',
    async (code, status, outcome) => {
      const recorded = metrics();
      const controller = controllerWith(
        {
          authorizeRequest: async () => access as unknown as GitAccess,
          receivePack: async () => {
            throw new HttpException({ code, message: 'refused' }, status);
          },
        },
        recorded,
      );
      const { reply: stub } = replyStub();
      const reply = {
        header: stub.header,
        raw: { once: vi.fn() },
      } as unknown as FastifyReply;

      await expect(
        controller.receivePack(`${projectIdOf('d1')}.git`, testUserId('user-owner'), push, reply),
      ).rejects.toBeInstanceOf(HttpException);

      expect(recorded.syncRefusals.add).toHaveBeenCalledExactlyOnceWith(1, {
        'tau.sync.operation': 'push',
        'tau.sync.refusal.code': code,
        'http.response.status_code': status,
      });
      expect(recorded.syncOperations.add).toHaveBeenCalledExactlyOnceWith(1, {
        'tau.sync.operation': 'push',
        outcome,
      });
    },
  );

  it('counts a fetch refused with an undeclared code as other, and a thrown non-HTTP error as no refusal', async () => {
    const recorded = metrics();
    let call = 0;
    const controller = controllerWith(
      {
        authorizeRequest: async () => access as unknown as GitAccess,
        uploadPack: async () => {
          call += 1;
          if (call === 1) {
            throw new HttpException({ code: 'PROJECT_NOT_FOUND', message: 'no' }, HttpStatus.NOT_FOUND);
          }
          throw new Error('socket hang up');
        },
      },
      recorded,
    );
    const { reply: stub } = replyStub();
    const reply = {
      header: stub.header,
      raw: { once: vi.fn() },
    } as unknown as FastifyReply;

    await expect(
      controller.uploadPack(`${projectIdOf('d1')}.git`, testUserId('user-owner'), push, reply),
    ).rejects.toBeInstanceOf(HttpException);
    await expect(
      controller.uploadPack(`${projectIdOf('d1')}.git`, testUserId('user-owner'), push, reply),
    ).rejects.toThrow('socket hang up');

    expect(recorded.syncRefusals.add).toHaveBeenCalledExactlyOnceWith(1, {
      'tau.sync.operation': 'fetch',
      'tau.sync.refusal.code': 'other',
      'http.response.status_code': HttpStatus.NOT_FOUND,
    });
  });

  it('counts a request refused by the per-window budget as GIT_RATE_LIMITED for its operation', async () => {
    const recorded = metrics();
    const controller = new GitController(
      { get: () => 'https://api.tau.test' } as unknown as ConfigService<Environment, true>,
      { authorizeRequest: async () => access } as unknown as GitRepositoryService,
      {} as unknown as GitLfsService,
      {
        consumeWindowBudget: async () => ({
          allowed: false,
          count: 1,
          retryAfterSeconds: 7,
        }),
      } as unknown as PublicationRateLimiterService,
      recorded as unknown as MetricsService,
    );

    await expect(
      controller.infoRefs(
        `${projectIdOf('d1')}.git`,
        'git-receive-pack',
        testUserId('user-owner'),
        ownRequest(),
        replyStub().reply,
      ),
    ).rejects.toMatchObject({ response: { code: 'GIT_RATE_LIMITED' } });

    expect(recorded.syncRefusals.add).toHaveBeenCalledExactlyOnceWith(1, {
      'tau.sync.operation': 'push',
      'tau.sync.refusal.code': 'GIT_RATE_LIMITED',
      'http.response.status_code': HttpStatus.TOO_MANY_REQUESTS,
    });
  });

  /* Cloud backup admission D12 (WP2a, R3-1): hook codes on their own counter, with the first-backup flag. */
  describe('hook refusals', () => {
    const pkt = (line: string): string => `${(line.length + 4).toString(16).padStart(4, '0')}${line}`;
    /** A side-band push answer: the hook's lines on band 2, the report-status inside band 1. */
    const refusedReport = (messages: string): Uint8Array<ArrayBuffer> =>
      Buffer.from(
        `${pkt(`\u0002${messages}`)}${pkt(`\u0001${pkt('unpack ok\n')}${pkt('ng refs/heads/main pre-receive hook declined\n')}0000`)}0000`,
        'latin1',
      );
    const pushWith = (headers: Record<string, string>) =>
      ({ raw: mock<IncomingMessage>(), headers }) as unknown as FastifyRequest;

    it('declares in the registry exactly the codes the report reader counts under', () => {
      expect(TauMetrics.syncHookRefusals.attributes.shape['tau.sync.refusal.code'].options).toEqual([
        ...countedHookRefusalCodes,
      ]);
    });

    it('seeds every first-backup series, and the retired, check-failed, unknown and other codes for every flag, at zero at boot', () => {
      const recorded = metrics();
      controllerWith({}, recorded).onModuleInit();
      expect(countedHookRefusalCodes).toHaveLength(22);
      expect(unflaggedPagingRefusalCodes).toHaveLength(7);
      expect(recorded.syncHookRefusals.add).toHaveBeenCalledTimes(22 * 3 + 7 * 2 * 3);
      expect(recorded.syncHookRefusals.add).toHaveBeenCalledWith(0, {
        'tau.sync.refusal.code': 'GIT_PUSH_FILE_TOO_LARGE',
        'tau.sync.first_backup': 'true',
        'tau.sync.client_rules': 'none',
      });
      for (const firstBackup of ['false', 'unknown']) {
        for (const code of ['GIT_PUSH_RECORD_UNREADABLE', 'GIT_PUSH_CHECK_FAILED', 'unknown', 'other']) {
          expect(recorded.syncHookRefusals.add).toHaveBeenCalledWith(0, {
            'tau.sync.refusal.code': code,
            'tau.sync.first_backup': firstBackup,
            'tau.sync.client_rules': 'older',
          });
        }
      }
      expect(recorded.syncHookRefusals.add).not.toHaveBeenCalledWith(
        0,
        expect.objectContaining({
          'tau.sync.refusal.code': 'GIT_PUSH_FILE_TOO_LARGE',
          'tau.sync.first_backup': 'false',
        }),
      );
      expect(recorded.syncHookRefusals.add.mock.calls.every(([value]) => value === 0)).toBe(true);
    });

    /* The reported incident recurring after WP2a: a kept guard refuses `main` on a first backup. */
    it('counts a refused first backup once per code and logs codes, never the sentence, ref or commit', async () => {
      const recorded = metrics();
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      try {
        const controller = controllerWith(
          {
            authorizeRequest: async () => access as unknown as GitAccess,
            receivePack: async () => ({
              report: refusedReport(
                'Tau-Code: GIT_PUSH_FILE_TOO_LARGE 1\nTau: refused commit history — individual project files must be 100 MiB or smaller.\nTau:   crank.stl (120000000 bytes)\nTau: nothing was written.\n',
              ),
              historyBefore: false,
            }),
          },
          recorded,
        );
        const { reply: stub } = replyStub();
        const reply = {
          header: stub.header,
          raw: { once: vi.fn() },
        } as unknown as FastifyReply;
        await controller.receivePack(
          `${projectIdOf('d1')}.git`,
          testUserId('user-owner'),
          pushWith({ 'user-agent': 'git/2.55.0' }),
          reply,
        );

        expect(recorded.syncHookRefusals.add).toHaveBeenCalledExactlyOnceWith(1, {
          'tau.sync.refusal.code': 'GIT_PUSH_FILE_TOO_LARGE',
          'tau.sync.first_backup': 'true',
          'tau.sync.client_rules': 'none',
        });
        expect(warn).toHaveBeenCalledExactlyOnceWith(
          {
            projectId: projectIdOf('d1'),
            pusher: 'user-owner',
            codes: [{ code: 'GIT_PUSH_FILE_TOO_LARGE', count: 1 }],
            terminal: true,
            /* eslint-disable @typescript-eslint/naming-convention -- the log fields the Loki rules read */
            first_backup: 'true',
            client_rules: 'none',
            /* eslint-enable @typescript-eslint/naming-convention -- end of the log fields */
            durationMs: expect.any(Number) as unknown as number,
            client: 'git/2.55.0',
          },
          'A push was refused',
        );
        const logged = JSON.stringify(warn.mock.calls);
        expect(logged).not.toContain('crank.stl');
        expect(logged).not.toContain('refs/heads/main');
        expect(logged).not.toContain('100 MiB');
      } finally {
        warn.mockRestore();
      }
    });

    it('labels an older worker unknown, and reads the client rules header', async () => {
      const recorded = metrics();
      const controller = controllerWith(
        {
          authorizeRequest: async () => access as unknown as GitAccess,
          receivePack: async () => ({
            report: refusedReport('Tau: refused for a reason\n'),
            historyBefore: undefined,
          }),
        },
        recorded,
      );
      const { reply: stub } = replyStub();
      const reply = {
        header: stub.header,
        raw: { once: vi.fn() },
      } as unknown as FastifyReply;
      await controller.receivePack(
        `${projectIdOf('d1')}.git`,
        testUserId('user-owner'),
        pushWith({ 'tau-client-rules': '1' }),
        reply,
      );
      expect(recorded.syncHookRefusals.add).toHaveBeenCalledExactlyOnceWith(1, {
        'tau.sync.refusal.code': 'unknown',
        'tau.sync.first_backup': 'unknown',
        'tau.sync.client_rules': 'current',
      });
      expect(firstBackupOf(true)).toBe('false');
      expect(clientRulesOf(undefined)).toBe('none');
      expect(clientRulesOf(' ')).toBe('none');
      expect(clientRulesOf('0')).toBe('older');
      expect(clientRulesOf(['1'])).toBe('current');
    });

    it('counts nothing for a ref git refused itself, and keeps that push on its own log line', async () => {
      const recorded = metrics();
      const controller = controllerWith(
        {
          authorizeRequest: async () => access as unknown as GitAccess,
          receivePack: async () => ({
            report: Buffer.from('000eunpack ok\n0028ng refs/heads/main non-fast-forward\n0000'),
            historyBefore: true,
          }),
        },
        recorded,
      );
      const { reply: stub } = replyStub();
      const reply = {
        header: stub.header,
        raw: { once: vi.fn() },
      } as unknown as FastifyReply;
      await controller.receivePack(`${projectIdOf('d1')}.git`, testUserId('user-owner'), push, reply);
      expect(recorded.syncHookRefusals.add).not.toHaveBeenCalled();
    });
  });
});
