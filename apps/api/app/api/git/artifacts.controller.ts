/* oxlint-disable new-cap, @typescript-eslint/consistent-type-imports -- NestJS decorators are factories and DI metadata needs runtime class imports */
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Ip,
  Param,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { PipeTransform } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { hostDeviceOf, PublicAuth, UseAuth, User } from '@taucad/api-auth';
import type { ArtifactFile } from '@taucad/api-git-core/forwarding/git-executor';
import { artifactIdSchema } from '@taucad/api-git-core/git-ids';
import type { ArtifactId } from '@taucad/api-git-core/git-ids';
import { projectIdPipe } from '@taucad/api-projects/id-pipes';
import { ifNoneMatchSatisfied } from '@taucad/api-projects/publications/publications.controller';
import type { ProjectId } from '@taucad/project-core/project-id';
import type { UserId } from '@taucad/types/user-id';
import { PublishArtifactDto } from '#api/git/artifacts.dto.js';
import type { AccountArtifacts, ArtifactFiles, ArtifactView, VisitedArtifact } from '#api/git/artifacts.dto.js';
import { ArtifactsService } from '#api/git/artifacts.service.js';
import type { ArtifactCaller } from '#api/git/artifacts.service.js';

const artifactIdPipe: PipeTransform<string, ArtifactId> = {
  transform(value) {
    const parsed = artifactIdSchema.safeParse(value);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'ARTIFACT_ID_INVALID',
        message: 'Not an artifact id.',
      });
    }
    return parsed.data;
  },
};

/** A query's text. One that is given twice, or not at all, matches nothing. */
const textPipe: PipeTransform<unknown, string> = {
  transform: (value) => (typeof value === 'string' ? value : ''),
};

const callerOf = (projectId: ProjectId, userId: UserId, request: FastifyRequest): ArtifactCaller => ({
  projectId,
  userId,
  viaDevice: hostDeviceOf(request.raw)?.deviceId,
});

/**
 * Somebody made this file and somebody else opens it, on the API's own origin. So a browser may neither guess its kind
 * nor run anything in it, it is offered to be saved under its own name, and it is asked for again every time, so that a
 * link that was taken back shows nothing more.
 */
const sendFile = (
  { reply, request }: { readonly reply: FastifyReply; readonly request: FastifyRequest },
  file: ArtifactFile,
  path: string,
): void => {
  const name = path.slice(path.lastIndexOf('/') + 1);
  void reply
    .header('etag', file.etag)
    .header('cache-control', 'private, no-cache')
    .header('x-content-type-options', 'nosniff')
    .header('content-security-policy', "default-src 'none'; sandbox")
    .header('referrer-policy', 'no-referrer')
    .header('x-robots-tag', 'noindex')
    .header(
      'content-disposition',
      `attachment; filename*=UTF-8''${encodeURIComponent(name).replaceAll(/['()*]/gu, (sign) => `%${sign.codePointAt(0)!.toString(16).toUpperCase()}`)}`,
    );
  const held = request.headers['if-none-match'];
  if (held !== undefined && ifNoneMatchSatisfied(held, file.etag)) {
    void reply.status(HttpStatus.NOT_MODIFIED).send();
    return;
  }
  void reply.header('content-type', file.contentType).send(Buffer.from(file.bytes));
};

/** `/v1/projects/:projectId/artifacts`: what a project's members do with its artifacts. */
@Controller({ path: 'projects/:projectId/artifacts', version: '1' })
@UseAuth()
export class ArtifactsController {
  public constructor(private readonly artifacts: ArtifactsService) {}

  @Get()
  public async list(
    @Param('projectId', projectIdPipe) projectId: ProjectId,
    @User('id') userId: UserId,
    @Req() request: FastifyRequest,
  ): Promise<{ readonly artifacts: readonly ArtifactView[] }> {
    return this.artifacts.list(callerOf(projectId, userId, request));
  }

  // eslint-disable-next-line max-params-no-constructor/max-params-no-constructor -- NestJS parameter decorators bind independent request facets
  @Get(':artifactId')
  public async open(
    @Param('projectId', projectIdPipe) projectId: ProjectId,
    @Param('artifactId', artifactIdPipe) artifactId: ArtifactId,
    @User('id') userId: UserId,
    @Req() request: FastifyRequest,
  ): Promise<ArtifactView & ArtifactFiles> {
    return this.artifacts.open(callerOf(projectId, userId, request), artifactId);
  }

  // eslint-disable-next-line max-params-no-constructor/max-params-no-constructor -- NestJS parameter decorators bind independent request facets
  @Get(':artifactId/files')
  // oxlint-disable-next-line max-params -- NestJS parameter decorators bind independent request facets.
  public async file(
    @Param('projectId', projectIdPipe) projectId: ProjectId,
    @Param('artifactId', artifactIdPipe) artifactId: ArtifactId,
    @Query('path', textPipe) path: string,
    @User('id') userId: UserId,
    @Req() request: FastifyRequest,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const file = await this.artifacts.file(callerOf(projectId, userId, request), { id: artifactId, path });
    sendFile({ reply, request }, file, path);
  }

  /** Publishes a file or folder of a version under an id the client made up, or its next number. It starts private. */
  // eslint-disable-next-line max-params-no-constructor/max-params-no-constructor -- NestJS parameter decorators bind independent request facets
  @Put(':artifactId')
  // oxlint-disable-next-line max-params -- NestJS parameter decorators bind independent request facets.
  public async publish(
    @Param('projectId', projectIdPipe) projectId: ProjectId,
    @Param('artifactId', artifactIdPipe) artifactId: ArtifactId,
    @Body() body: PublishArtifactDto,
    @User('id') userId: UserId,
    @Req() request: FastifyRequest,
  ): Promise<ArtifactView> {
    return this.artifacts.publish(callerOf(projectId, userId, request), artifactId, body);
  }

  // eslint-disable-next-line max-params-no-constructor/max-params-no-constructor -- NestJS parameter decorators bind independent request facets
  @Delete(':artifactId')
  @HttpCode(HttpStatus.NO_CONTENT)
  public async remove(
    @Param('projectId', projectIdPipe) projectId: ProjectId,
    @Param('artifactId', artifactIdPipe) artifactId: ArtifactId,
    @User('id') userId: UserId,
    @Req() request: FastifyRequest,
  ): Promise<void> {
    await this.artifacts.remove(callerOf(projectId, userId, request), artifactId);
  }

  /** Makes the link, or gives the one that is there. */
  // eslint-disable-next-line max-params-no-constructor/max-params-no-constructor -- NestJS parameter decorators bind independent request facets
  @Put(':artifactId/link')
  public async share(
    @Param('projectId', projectIdPipe) projectId: ProjectId,
    @Param('artifactId', artifactIdPipe) artifactId: ArtifactId,
    @User('id') userId: UserId,
    @Req() request: FastifyRequest,
  ): Promise<ArtifactView> {
    return this.artifacts.share(callerOf(projectId, userId, request), artifactId);
  }

  /** Takes the link back. It never opens anything again. */
  // eslint-disable-next-line max-params-no-constructor/max-params-no-constructor -- NestJS parameter decorators bind independent request facets
  @Delete(':artifactId/link')
  public async takeBack(
    @Param('projectId', projectIdPipe) projectId: ProjectId,
    @Param('artifactId', artifactIdPipe) artifactId: ArtifactId,
    @User('id') userId: UserId,
    @Req() request: FastifyRequest,
  ): Promise<ArtifactView> {
    return this.artifacts.takeBack(callerOf(projectId, userId, request), artifactId);
  }
}

/** `/v1/artifacts`: the artifacts of all projects the caller owns or was invited to, in one answer. */
@Controller({ path: 'artifacts', version: '1' })
@UseAuth()
export class AccountArtifactsController {
  public constructor(private readonly artifacts: ArtifactsService) {}

  @Get()
  public async list(@User('id') userId: UserId, @Req() request: FastifyRequest): Promise<AccountArtifacts> {
    return this.artifacts.listAll({ userId, viaDevice: hostDeviceOf(request.raw)?.deviceId });
  }
}

/**
 * `/v1/artifacts/:projectId/:artifactId?key=…`: what a link opens, without signing in.
 *
 * The key is in the query because request logs and traces leave that out (`loggingRedactQueryPaths`).
 */
@Controller({ path: 'artifacts/:projectId/:artifactId', version: '1' })
export class ArtifactVisitsController {
  public constructor(private readonly artifacts: ArtifactsService) {}

  // eslint-disable-next-line max-params-no-constructor/max-params-no-constructor -- NestJS parameter decorators bind independent request facets
  @Get()
  @PublicAuth()
  // oxlint-disable-next-line max-params -- NestJS parameter decorators bind independent request facets.
  public async visit(
    @Param('projectId', projectIdPipe) projectId: ProjectId,
    @Param('artifactId', artifactIdPipe) id: ArtifactId,
    @Query('key', textPipe) key: string,
    @Ip() ip: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<VisitedArtifact> {
    void reply.header('cache-control', 'no-store').header('x-robots-tag', 'noindex');
    return this.artifacts.visit({ projectId, id, key, ip });
  }

  // eslint-disable-next-line max-params-no-constructor/max-params-no-constructor -- NestJS parameter decorators bind independent request facets
  @Get('files')
  @PublicAuth()
  // oxlint-disable-next-line max-params -- NestJS parameter decorators bind independent request facets.
  public async file(
    @Param('projectId', projectIdPipe) projectId: ProjectId,
    @Param('artifactId', artifactIdPipe) id: ArtifactId,
    @Query('key', textPipe) key: string,
    @Query('path', textPipe) path: string,
    @Ip() ip: string,
    @Req() request: FastifyRequest,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const file = await this.artifacts.visitFile({ projectId, id, key, ip }, path);
    sendFile({ reply, request }, file, path);
  }
}
