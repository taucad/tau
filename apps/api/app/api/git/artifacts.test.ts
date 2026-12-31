import type { FastifyReply, FastifyRequest } from 'fastify';
import { ForbiddenException, GoneException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { examplePrefixedId } from '@taucad/ids/testing';
import { idPrefix } from '@taucad/ids';
import { redactUrlQuery } from '@taucad/api-observability/logger-factory';
import type { GitExecutor, GrantFacts } from '@taucad/api-git-core/forwarding/git-executor';
import { artifactIdSchema, gitCallerIdSchema } from '@taucad/api-git-core/git-ids';
import type { PublicationRateLimiterService } from '@taucad/api-redis';
import { projectIdSchema } from '@taucad/project-core/project-id';
import { testUserId } from '@taucad/types/testing/user-id.fixture';
import { ArtifactsController, ArtifactVisitsController } from '#api/git/artifacts.controller.js';
import { ArtifactsService } from '#api/git/artifacts.service.js';
import type { GitAccess, GitRepositoryService } from '#api/git/git.service.js';

const projectId = projectIdSchema.parse(examplePrefixedId(idPrefix.project, 'artifacts'));
const userId = testUserId('user_maker');
const id = artifactIdSchema.parse('a1'.repeat(16));
const key = 'b2'.repeat(16);
const ip = '192.0.2.1';
const held = { id, title: 'Bracket', path: 'reports/bracket', commit: 'c'.repeat(40), number: 1, publishedAt: 'now' };
const { key: _none, ...seen } = { ...held, key };
const files = [{ path: 'report.md', bytes: 3 }];
const caller = { projectId, userId, viaDevice: undefined };
const link = { projectId, id, key, ip };

const create = ({ role = 'write' }: { role?: GitAccess['role'] } = {}) => {
  const repositories = mock<GitRepositoryService>();
  const executor = mock<GitExecutor>();
  const facts = mock<GrantFacts>();
  const rateLimiter = mock<PublicationRateLimiterService>();
  const config = mock<ConfigService<{ TAU_FRONTEND_URL: string }, true>>();
  config.get.mockReturnValue('https://tau.example');
  const access = mock<GitAccess>({ projectId, role, callerId: gitCallerIdSchema.parse(userId) });
  repositories.authorize.mockResolvedValue(access);
  repositories.visitorAccess.mockResolvedValue(access);
  repositories.askArtifacts.mockImplementation(async (_access, _change, ask) => ask(executor, facts));
  rateLimiter.consumeWindowBudget.mockResolvedValue({ allowed: true, count: 1, retryAfterSeconds: 1 });
  const service = new ArtifactsService(repositories, rateLimiter, config);
  const reply = mock<FastifyReply>();
  reply.header.mockReturnValue(reply);
  reply.status.mockReturnValue(reply);
  return { repositories, executor, facts, rateLimiter, service, reply };
};

describe('a project’s artifacts, for its members', () => {
  it('should give a link only while an artifact is shared, with the key where no browser sends it', async () => {
    const { service, executor } = create();
    executor.artifact.mockResolvedValue({ artifacts: [{ ...held, key }, held] });
    await expect(service.list(caller)).resolves.toEqual({
      artifacts: [{ ...seen, link: `https://tau.example/a/${projectId}/${id}#${key}` }, held],
    });
  });

  it('should publish without asking for room in the plan', async () => {
    const { service, executor, facts, repositories } = create();
    executor.artifact.mockResolvedValue(held);
    const asked = { title: held.title, path: held.path, commit: held.commit };
    await expect(service.publish(caller, id, asked)).resolves.toEqual(held);
    expect(repositories.authorize).toHaveBeenCalledWith({ ...caller, mode: 'finalize' });
    expect(executor.artifact).toHaveBeenCalledWith(facts, {
      operation: 'artifact-publish',
      question: { id, ...asked },
    });
  });

  it('should take a link back whatever the plan says, but not for a reader', async () => {
    const writer = create();
    writer.executor.artifact.mockResolvedValue(held);
    await expect(writer.service.takeBack(caller, id)).resolves.toEqual(held);
    expect(writer.repositories.authorize).toHaveBeenCalledWith({ ...caller, mode: 'read' });
    expect(writer.executor.artifact).toHaveBeenCalledWith(writer.facts, {
      operation: 'artifact-share',
      question: { id, share: false },
    });

    const reader = create({ role: 'read' });
    await expect(reader.service.takeBack(caller, id)).rejects.toThrow(ForbiddenException);
    await expect(reader.service.remove(caller, id)).rejects.toThrow(ForbiddenException);
    expect(reader.executor.artifact).not.toHaveBeenCalled();
  });

  it('should ask nothing for somebody who is not a member', async () => {
    const { service, repositories, executor } = create();
    repositories.authorize.mockRejectedValue(new NotFoundException());
    await expect(service.list(caller)).rejects.toThrow(NotFoundException);
    await expect(service.share(caller, id)).rejects.toThrow(NotFoundException);
    await expect(service.file(caller, { id, path: 'report.md' })).rejects.toThrow(NotFoundException);
    expect(executor.artifact).not.toHaveBeenCalled();
    expect(executor.artifactFile).not.toHaveBeenCalled();
  });
});

describe('an artifact’s link', () => {
  it('should tell a visitor the title, number, time and files, and nothing else', async () => {
    const { service, executor, facts, repositories } = create();
    executor.artifact.mockResolvedValue({ ...held, key, files });
    await expect(service.visit(link)).resolves.toEqual({ title: 'Bracket', number: 1, publishedAt: 'now', files });
    expect(executor.artifact).toHaveBeenCalledWith(facts, { operation: 'artifact-visit', question: { id, key } });
    expect(repositories.authorize).not.toHaveBeenCalled();
  });

  it('should answer the same for no project, a deleted one and a link that was taken back', async () => {
    const none = create();
    none.repositories.visitorAccess.mockResolvedValue(undefined);
    const deleted = create();
    deleted.executor.artifact.mockRejectedValue(new GoneException({ code: 'GIT_REPOSITORY_DELETED' }));
    const back = create();
    back.executor.artifact.mockRejectedValue(new NotFoundException({ code: 'ARTIFACT_NOT_FOUND' }));
    for (const { service } of [none, deleted, back]) {
      // oxlint-disable-next-line no-await-in-loop -- one answer after the other
      await expect(service.visit(link)).rejects.toMatchObject({
        status: 404,
        response: { code: 'ARTIFACT_NOT_FOUND' },
      });
    }
  });

  it('should not call a server that is restarting a link that is gone', async () => {
    const { service, executor } = create();
    executor.artifact.mockRejectedValue(new ServiceUnavailableException());
    await expect(service.visit(link)).rejects.toMatchObject({ status: 503 });
  });

  it('should ask nothing for an address that asks too often', async () => {
    const { service, rateLimiter, repositories } = create();
    rateLimiter.consumeWindowBudget.mockResolvedValue({ allowed: false, count: 601, retryAfterSeconds: 9 });
    await expect(service.visit(link)).rejects.toMatchObject({ status: 429, response: { retryAfterSeconds: 9 } });
    expect(repositories.visitorAccess).not.toHaveBeenCalled();
  });

  it('should keep the key out of request logs', () => {
    expect(redactUrlQuery(`/v1/artifacts/${projectId}/${id}/files?key=${key}&path=a.png`)).not.toContain(key);
  });
});

describe('a file of an artifact', () => {
  const etag = '"d3"';
  const file = { bytes: new Uint8Array([1, 2]), contentType: 'image/png', etag };

  it('should be sent so that a browser runs nothing in it and asks again every time', async () => {
    const { service, executor, reply } = create();
    executor.artifactFile.mockResolvedValue(file);
    const request = mock<FastifyRequest>({ headers: { 'if-none-match': undefined } });
    const controller = new ArtifactVisitsController(service);
    await controller.file(projectId, id, key, "views/it's front.png", ip, request, reply);
    expect(reply.header).toHaveBeenCalledWith('content-security-policy', "default-src 'none'; sandbox");
    expect(reply.header).toHaveBeenCalledWith('x-content-type-options', 'nosniff');
    expect(reply.header).toHaveBeenCalledWith('cache-control', 'private, no-cache');
    expect(reply.header).toHaveBeenCalledWith('content-disposition', "attachment; filename*=UTF-8''it%27s%20front.png");
    expect(reply.send).toHaveBeenCalledWith(Buffer.from([1, 2]));
  });

  it('should not be sent again to a browser that has it, and only after the link was checked', async () => {
    const { service, executor, reply } = create();
    executor.artifactFile.mockResolvedValue(file);
    const request = mock<FastifyRequest>({ headers: { 'if-none-match': etag } });
    await new ArtifactsController(service).file(projectId, id, 'a.png', userId, request, reply);
    expect(executor.artifactFile).toHaveBeenCalledOnce();
    expect(reply.status).toHaveBeenCalledWith(304);
    expect(reply.send).toHaveBeenCalledWith();
  });
});
