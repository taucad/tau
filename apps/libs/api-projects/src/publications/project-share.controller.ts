/* oxlint-disable new-cap -- NestJS parameter decorators */
import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Patch,
  Post,
  Res,
  ServiceUnavailableException,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { shareCard } from '@taucad/share-card';
import { MetricsService } from '@taucad/api-observability/metrics';
import { ZodSerializerDto } from 'nestjs-zod';
import { AuthGuard, OptionalAuth, OptionalUser, UseAuth, User } from '@taucad/api-auth';
import {
  InviteProjectShareAccessDto,
  ProjectShareAccessGrantDto,
  ProjectShareAccessInviteResponseDto,
  ProjectShareDto,
  ProjectShareEnvelopeDto,
  PublicationViewResponseDto,
  UpdateProjectShareDto,
} from '#publications/publications.dto.js';
import { fileRequestFailureOutcome, ifNoneMatchSatisfied } from '#publications/publications.controller.js';
import { PublicationsService } from '#publications/publications.service.js';
import { ShareCardCache } from '#publications/share-card-cache.js';
import type { ProjectShareAccessId, ProjectShareId } from '@taucad/project-core/publication-id';
import type { ProjectId } from '@taucad/project-core/project-id';
import { accessIdPipe, projectIdPipe, shareIdPipe } from '#id-pipes.js';
import type { UserId } from '@taucad/types/user-id';

/**
 * The owner's side of a project's one stable cloud link (stable cloud link
 * blueprint D1): read it, change who can open it, stop sharing, and manage the
 * invited people. Every route needs the project's owner.
 */
@Controller({ path: 'projects', version: '1' })
@UseGuards(AuthGuard)
export class ProjectShareController {
  public constructor(private readonly publicationsService: PublicationsService) {}

  @Get(':id/share')
  @UseAuth()
  @ZodSerializerDto(ProjectShareEnvelopeDto)
  public async getProjectShare(
    @Param('id', projectIdPipe) projectId: ProjectId,
    @User('id') ownerId: UserId,
  ): Promise<ProjectShareEnvelopeDto> {
    return this.publicationsService.getProjectShareEnvelope({ projectId, ownerId });
  }

  @Patch(':id/share')
  @UseAuth()
  @ZodSerializerDto(ProjectShareDto)
  public async updateProjectShare(
    @Param('id', projectIdPipe) projectId: ProjectId,
    @User('id') ownerId: UserId,
    @Body() body: UpdateProjectShareDto,
  ): Promise<ProjectShareDto> {
    return this.publicationsService.updateProjectShare({ projectId, ownerId, visibility: body.visibility });
  }

  /** "Stop sharing": on every plan, idempotent. */
  @Delete(':id/share')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseAuth()
  public async stopProjectShare(
    @Param('id', projectIdPipe) projectId: ProjectId,
    @User('id') ownerId: UserId,
  ): Promise<void> {
    await this.publicationsService.stopProjectShare({ projectId, ownerId });
  }

  @Post(':id/share/access')
  @HttpCode(HttpStatus.CREATED)
  @UseAuth()
  @ZodSerializerDto(ProjectShareAccessInviteResponseDto)
  public async inviteAccess(
    @Param('id', projectIdPipe) projectId: ProjectId,
    @User('id') ownerId: UserId,
    @Body() body: InviteProjectShareAccessDto,
  ): Promise<ProjectShareAccessInviteResponseDto> {
    return this.publicationsService.inviteProjectShareAccess({
      projectId,
      ownerId,
      recipientEmail: body.email,
      notifyRecipient: body.notifyRecipient,
    });
  }

  @Delete(':id/share/access/:accessId')
  @UseAuth()
  @ZodSerializerDto(ProjectShareAccessGrantDto)
  public async revokeAccess(
    @Param('id', projectIdPipe) projectId: ProjectId,
    @Param('accessId', accessIdPipe) accessId: ProjectShareAccessId,
    @User('id') ownerId: UserId,
  ): Promise<ProjectShareAccessGrantDto> {
    return this.publicationsService.revokeProjectShareAccess({ projectId, ownerId, accessId });
  }
}

/** What `cardFileSlug` writes; the name is cosmetic, so any well-formed one is answered. */
const cardFileNamePattern = /^[\da-z-]{1,64}\.jpg$/u;
const cardCacheControl = 'public, no-cache';

/**
 * The viewer's side of a cloud link: `GET /v1/shares/:shareId` answers the
 * version the link shows. Only a link id resolves; an old `pub_…` id is `404`.
 */
@Controller({ path: 'shares', version: '1' })
@UseGuards(AuthGuard)
export class SharesController {
  public constructor(
    private readonly publicationsService: PublicationsService,
    private readonly cards: ShareCardCache,
    private readonly metrics: MetricsService,
  ) {}

  @Get(':shareId')
  @OptionalAuth()
  @ZodSerializerDto(PublicationViewResponseDto)
  public async getShare(
    @Param('shareId', shareIdPipe) shareId: ProjectShareId,
    @OptionalUser('id') viewerUserId: UserId | undefined,
  ): Promise<PublicationViewResponseDto> {
    return this.publicationsService.getShareForViewer({ shareId, viewerUserId });
  }

  /**
   * The picture a chat app shows for a public link. The route never reads the session, so an owner's cookie cannot
   * turn a private link into a picture. `no-cache` with an ETag makes every use ask again, so the card stops with the
   * link.
   */
  // eslint-disable-next-line max-params-no-constructor/max-params-no-constructor -- NestJS parameter decorators bind the route's independent request facets.
  @Get(':shareId/card/:fileName')
  @OptionalAuth()
  public async getShareCard(
    @Param('shareId', shareIdPipe) shareId: ProjectShareId,
    @Param('fileName') fileName: string,
    @Headers('if-none-match') ifNoneMatch: string | undefined,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<StreamableFile | undefined> {
    try {
      if (!cardFileNamePattern.test(fileName)) {
        throw new NotFoundException('Not found');
      }
      const card = await this.publicationsService.getShareCard({ shareId });
      const etag = `"${card.key}"`;
      if (ifNoneMatch !== undefined && ifNoneMatchSatisfied(ifNoneMatch, etag)) {
        this.metrics.shareCardRequestsTotal.add(1, { outcome: 'revalidated' });
        void reply.headers({ etag, 'cache-control': cardCacheControl });
        void reply.status(HttpStatus.NOT_MODIFIED);
        return undefined;
      }

      const bytes = await this.cards.get(card.key, card.render);
      this.metrics.shareCardRequestsTotal.add(1, { outcome: 'served' });
      void reply.headers({ etag, 'cache-control': cardCacheControl });
      return new StreamableFile(bytes, {
        type: shareCard.mimeType,
        length: bytes.byteLength,
        disposition: `inline; filename="${card.fileName}"`,
      });
    } catch (error) {
      this.metrics.shareCardRequestsTotal.add(1, { outcome: fileRequestFailureOutcome(error) });
      if (error instanceof ServiceUnavailableException) {
        void reply.header('retry-after', '5');
      }
      throw error;
    }
  }
}
