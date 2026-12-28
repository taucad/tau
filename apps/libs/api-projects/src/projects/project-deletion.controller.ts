/* oxlint-disable new-cap, @typescript-eslint/consistent-type-imports -- Nest decorators and runtime DI metadata. */
import { Controller, Delete, Get, Header, Inject, Param, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { FastifyReply } from 'fastify';
import { UseAuth, User } from '@taucad/api-auth';
import { DatabaseService } from '@taucad/api-database';
import type { Environment } from '@taucad/api-core';
import { gitExecutorKey } from '@taucad/api-git-core/forwarding/git-executor';
import type { GitExecutor } from '@taucad/api-git-core/forwarding/git-executor';
import { executorTombstoneFence } from '@taucad/api-git-core/forwarding/tombstone-fence';
import type { ProjectRepositoryId } from '@taucad/api-git-core/project-repository-id';
import {
  completeProjectDeletion,
  readOwnedProjectDeletion,
  requestProjectDeletion,
} from '@taucad/api-git-core/project-deletion';
import type { ProjectDeletionStatus } from '@taucad/api-git-core/project-deletion';
import { projectRepositoryIdPipe } from '#id-pipes.js';
import type { UserId } from '@taucad/types/user-id';

/*
 * Deliberately lenient (ID1): the routes take a project repository id, not `projectIdPipe`'s project id, so a project
 * stored under an older id format can still be deleted. This is the recovery path for such rows; a later sweep must not
 * tighten it (the repository id admits every project id and every older one, ID3e).
 */
@Controller({ path: 'projects', version: '1' })
@UseAuth()
export class ProjectDeletionController {
  public constructor(
    private readonly databaseService: DatabaseService,
    private readonly config: ConfigService<Environment, true>,
    /* DC1: the tombstone is committed by tau-storage; tau-api holds no repository write. */
    @Inject(gitExecutorKey) private readonly executor: GitExecutor,
  ) {}

  @Get(':projectId/deletion')
  @Header('Cache-Control', 'private, no-store')
  public async status(
    @Param('projectId', projectRepositoryIdPipe) projectId: ProjectRepositoryId,
    @User('id') userId: UserId,
  ): Promise<ProjectDeletionStatus> {
    return readOwnedProjectDeletion(this.databaseService.database, projectId, userId);
  }

  @Delete(':projectId')
  @Header('Cache-Control', 'private, no-store')
  public async delete(
    @Param('projectId', projectRepositoryIdPipe) projectId: ProjectRepositoryId,
    @User('id') userId: UserId,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<ProjectDeletionStatus> {
    await requestProjectDeletion({
      database: this.databaseService.database,
      projectId,
      userId,
      enabled: this.config.get('TAU_PROJECT_DELETION_ENABLED', false, { infer: true }),
    });
    const result = await completeProjectDeletion({
      database: this.databaseService.database,
      fence: executorTombstoneFence(this.executor),
      projectId,
    });
    void reply.status(result.state === 'deleted' ? 200 : 202);
    return result;
  }
}
