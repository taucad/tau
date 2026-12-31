import type { FastifyReply, FastifyRequest } from 'fastify';
import { NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { examplePrefixedId } from '@taucad/ids/testing';
import { idPrefix } from '@taucad/ids';
import { projectIdSchema } from '@taucad/project-core/project-id';
import { testUserId } from '@taucad/types/testing/user-id.fixture';
import type { GitAccess, GitRepositoryService } from '#api/git/git.service.js';
import { GitVersionsController } from '#api/git/versions.controller.js';

const projectId = projectIdSchema.parse(examplePrefixedId(idPrefix.project, 'versions'));
const userId = testUserId('user_reader');
const name = 'ab'.repeat(32);
const request = mock<FastifyRequest>({ raw: {} });

const create = () => {
  const repositories = mock<GitRepositoryService>();
  const access = mock<GitAccess>();
  repositories.authorize.mockResolvedValue(access);
  const reply = mock<FastifyReply>();
  reply.header.mockReturnValue(reply);
  return { repositories, access, reply, controller: new GitVersionsController(repositories) };
};

describe('versions of a project by name', () => {
  it('should send a version to someone who may read the project, and keep it out of caches', async () => {
    const { controller, repositories, access, reply } = create();
    repositories.readVersion.mockResolvedValue(new Uint8Array([1, 2]));
    await controller.version(projectId, name, 'house', userId, request, reply);
    expect(repositories.authorize).toHaveBeenCalledWith({ projectId, userId, mode: 'read', viaDevice: undefined });
    expect(repositories.readVersion).toHaveBeenCalledWith(access, { name, folder: 'house' });
    expect(reply.header).toHaveBeenCalledWith('cache-control', 'no-store');
    expect(reply.send).toHaveBeenCalledWith(Buffer.from([1, 2]));
  });

  it('should ask nothing of the storage for someone who may not', async () => {
    const { controller, repositories, reply } = create();
    repositories.authorize.mockRejectedValue(new NotFoundException());
    await expect(controller.version(projectId, name, '', userId, request, reply)).rejects.toThrow(NotFoundException);
    await expect(controller.name(projectId, '0'.repeat(40), userId, request)).rejects.toThrow(NotFoundException);
    expect(repositories.readVersion).not.toHaveBeenCalled();
    expect(repositories.nameVersion).not.toHaveBeenCalled();
  });

  it.each([
    ['a short name', name.slice(1), ''],
    ['a branch', 'main', ''],
    ['two folders', name, ['a', 'b']],
    ['a folder longer than any', name, 'a'.repeat(2000)],
  ])('should refuse %s', async (_name, version, folder) => {
    const { controller, repositories, reply } = create();
    await expect(controller.version(projectId, version, folder, userId, request, reply)).rejects.toMatchObject({
      status: 400,
    });
    expect(repositories.authorize).not.toHaveBeenCalled();
  });

  it('should give the name of a commit', async () => {
    const { controller, repositories } = create();
    repositories.nameVersion.mockResolvedValue(name);
    await expect(controller.name(projectId, '0'.repeat(40), userId, request)).resolves.toEqual({ name });
    await expect(controller.name(projectId, 'main', userId, request)).rejects.toMatchObject({ status: 400 });
  });
});
