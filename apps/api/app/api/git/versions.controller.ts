/* oxlint-disable new-cap, @typescript-eslint/consistent-type-imports -- NestJS decorators are factories and DI metadata needs runtime class imports */
import { BadRequestException, Controller, Get, Param, Query, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { hostDeviceOf, UseAuth, User } from '@taucad/api-auth';
import { projectIdPipe } from '@taucad/api-projects/id-pipes';
import type { ProjectId } from '@taucad/project-core/project-id';
import type { UserId } from '@taucad/types/user-id';
import { GitRepositoryService } from '#api/git/git.service.js';

const maximumFolderCharacters = 1024;

const invalid = (message: string): BadRequestException =>
  new BadRequestException({ code: 'GIT_VERSION_INVALID', message });

/**
 * The versions of a project by the SHA-256 names that `git~tau-` links carry.
 *
 * A name is an address and not a permission: only someone who may read the project gets an answer, and everyone else
 * is told it does not exist (`404`), as on every git surface. Whoever opens the answer checks it against the name.
 */
@Controller({ path: 'projects', version: '1' })
@UseAuth()
export class GitVersionsController {
  public constructor(private readonly repositories: GitRepositoryService) {}

  /**
   * `GET /v1/projects/:projectId/git/versions?commit=<commit>`: the name a link gives a version.
   *
   * @param projectId - The project.
   * @param commit - The version's commit, as the repository names it.
   * @param userId - The authenticated caller.
   * @param request - Carries the cloud host a device call came through.
   * @returns The name, 64 lowercase hexadecimal digits.
   */
  // eslint-disable-next-line max-params-no-constructor/max-params-no-constructor -- NestJS parameter decorators bind independent request facets
  @Get(':projectId/git/versions')
  public async name(
    @Param('projectId', projectIdPipe) projectId: ProjectId,
    @Query('commit') commit: unknown,
    @User('id') userId: UserId,
    @Req() request: FastifyRequest,
  ): Promise<{ readonly name: string }> {
    if (typeof commit !== 'string' || !/^[0-9a-f]{40}$/u.test(commit)) {
      throw invalid('commit is 40 lowercase hexadecimal digits.');
    }
    const viaDevice = hostDeviceOf(request.raw)?.deviceId;
    const access = await this.repositories.authorize({ projectId, userId, mode: 'read', viaDevice });
    return { name: await this.repositories.nameVersion(access, commit) };
  }

  /**
   * `GET /v1/projects/:projectId/git/versions/:name?folder=<path>`: that version's folder, as Git's own objects.
   *
   * @param projectId - The project.
   * @param name - The version's SHA-256 name.
   * @param folder - The folder; absent or empty for the whole version.
   * @param userId - The authenticated caller.
   * @param request - Carries the cloud host a device call came through.
   * @param reply - Carries the objects.
   */
  // eslint-disable-next-line max-params-no-constructor/max-params-no-constructor -- NestJS parameter decorators bind independent request facets
  @Get(':projectId/git/versions/:name')
  // oxlint-disable-next-line max-params -- NestJS parameter decorators bind independent request facets.
  public async version(
    @Param('projectId', projectIdPipe) projectId: ProjectId,
    @Param('name') name: string,
    @Query('folder') folder: unknown,
    @User('id') userId: UserId,
    @Req() request: FastifyRequest,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const path = folder ?? '';
    if (!/^[0-9a-f]{64}$/u.test(name) || typeof path !== 'string' || path.length > maximumFolderCharacters) {
      throw invalid('A version is 64 lowercase hexadecimal digits, and its folder a path.');
    }
    const viaDevice = hostDeviceOf(request.raw)?.deviceId;
    const access = await this.repositories.authorize({ projectId, userId, mode: 'read', viaDevice });
    const objects = await this.repositories.readVersion(access, { name, folder: path });
    void reply
      .header('content-type', 'application/x-tau-git-objects')
      .header('content-encoding', 'gzip')
      /* The content never changes, but who may read it can. */
      .header('cache-control', 'no-store')
      .header('x-content-type-options', 'nosniff')
      .send(Buffer.from(objects));
  }
}
