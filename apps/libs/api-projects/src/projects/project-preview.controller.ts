/* oxlint-disable new-cap, @typescript-eslint/consistent-type-imports -- Nest decorators and runtime DI metadata. */
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpException,
  HttpStatus,
  Param,
  Put,
  Res,
  StreamableFile,
} from '@nestjs/common';
import type { OnModuleInit } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { createHash } from 'node:crypto';
import { UseAuth, User } from '@taucad/api-auth';
import { ProjectAccessService } from '#collaboration/project-access.service.js';
import { PublicationRateLimiterService } from '@taucad/api-redis';
import { projectPreviewMaximumBytes } from '@taucad/api-git-core/project-preview-key';
import { projectPreviewContentType, ProjectPreviewDto } from '#projects/project-preview.dto.js';
import { ProjectPreviewService } from '#projects/project-preview.service.js';
import { DatabaseService } from '@taucad/api-database';
import { assertActiveProjectLocked } from '@taucad/api-database/project-lifecycle';
import type { ProjectId } from '@taucad/project-core/project-id';
import { projectIdPipe } from '#id-pipes.js';
import type { UserId } from '@taucad/types/user-id';

@Controller({ path: 'projects', version: '1' })
@UseAuth()
export class ProjectPreviewController implements OnModuleInit {
  public constructor(
    private readonly access: ProjectAccessService,
    private readonly previews: ProjectPreviewService,
    private readonly rateLimiter: PublicationRateLimiterService,
    private readonly databaseService: DatabaseService,
    private readonly adapterHost: HttpAdapterHost,
  ) {}

  @Get(':projectId/preview')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  public async get(
    @Param('projectId', projectIdPipe) projectId: ProjectId,
    @User('id') userId: UserId,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<StreamableFile | undefined> {
    const { ownerId } = await this.access.authorize(projectId, userId, 'read');
    const bytes = await this.previews.get({ ownerId, projectId });
    await this.access.authorize(projectId, userId, 'read');
    if (!bytes) {
      void reply.status(HttpStatus.NO_CONTENT);
      return undefined;
    }
    void reply.header('etag', `"${createHash('sha256').update(bytes).digest('hex')}"`);
    return new StreamableFile(bytes, { type: 'image/webp', length: bytes.length });
  }

  // eslint-disable-next-line max-params-no-constructor/max-params-no-constructor -- Nest parameter decorators bind project, session, body and conditional header independently.
  @Put(':projectId/preview')
  @Header('Cache-Control', 'private, no-store')
  public async put(
    @Param('projectId', projectIdPipe) projectId: ProjectId,
    @User('id') userId: UserId,
    @Body() body: ProjectPreviewDto,
    @Headers('if-none-match') ifNoneMatch?: string,
  ): Promise<{ version: string }> {
    const { ownerId } = await this.access.authorize(projectId, userId, 'write');
    const budget = await this.rateLimiter.consumeDailyBudget({ key: `project:preview:${userId}`, limit: 1000 });
    if (!budget.allowed) {
      throw new HttpException('Too many preview updates today', HttpStatus.TOO_MANY_REQUESTS);
    }
    if (ifNoneMatch !== undefined && ifNoneMatch !== '*') {
      throw new BadRequestException('Expected If-None-Match: *');
    }
    await this.access.authorize(projectId, userId, 'write');
    return this.databaseService.database.transaction(async (transaction) => {
      await assertActiveProjectLocked(transaction, projectId, userId);
      // Keep deletion waiting until the bounded object-store write settles. A response-time check cannot undo a PUT.
      return this.previews.put({ ownerId, projectId, bytes: body.image, createOnly: ifNoneMatch === '*' });
    });
  }

  public onModuleInit(): void {
    const fastify = this.adapterHost.httpAdapter.getInstance<FastifyInstance>();
    if (!fastify.hasContentTypeParser(projectPreviewContentType)) {
      fastify.addContentTypeParser(
        projectPreviewContentType,
        { parseAs: 'buffer', bodyLimit: projectPreviewMaximumBytes },
        (_request, body, done) => {
          done(null, { image: body });
        },
      );
    }
  }
}
