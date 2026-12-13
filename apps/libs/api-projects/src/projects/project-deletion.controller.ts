/* oxlint-disable new-cap, @typescript-eslint/consistent-type-imports -- Nest decorators and runtime DI metadata. */
import { BadRequestException, Controller, Delete, Get, Header, Inject, Param, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { FastifyReply } from 'fastify';
import { UseAuth, User } from '@taucad/api-auth';
import { DatabaseService } from '@taucad/api-database';
import type { Environment } from '@taucad/api-core';
import { gitExecutorKey } from '@taucad/api-git-core/forwarding/git-executor';
import type { GitExecutor } from '@taucad/api-git-core/forwarding/git-executor';
import { executorTombstoneFence } from '@taucad/api-git-core/forwarding/tombstone-fence';
import { isProjectRepositoryId } from '@taucad/api-git-core/git.constants';
import {
  completeProjectDeletion,
  readOwnedProjectDeletion,
  requestProjectDeletion,
} from '@taucad/api-git-core/project-deletion';
import type { ProjectDeletionStatus } from '@taucad/api-git-core/project-deletion';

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
    @Param('projectId') projectId: string,
    @User('id') userId: string,
  ): Promise<ProjectDeletionStatus> {
    this.validateId(projectId);
    return readOwnedProjectDeletion(this.databaseService.database, projectId, userId);
  }

  @Delete(':projectId')
  @Header('Cache-Control', 'private, no-store')
  public async delete(
    @Param('projectId') projectId: string,
    @User('id') userId: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<ProjectDeletionStatus> {
    this.validateId(projectId);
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

  /**
   * Deliberately lenient (ID1): the repository-id check, not `projectIdPipe`, so a project stored under an older id
   * format can still be deleted. This is the recovery path for such rows; a later sweep must not tighten it.
   */
  private validateId(projectId: string): void {
    if (!isProjectRepositoryId(projectId)) {
      throw new BadRequestException({ code: 'PROJECT_ID_INVALID', message: 'Not a project id' });
    }
  }
}
