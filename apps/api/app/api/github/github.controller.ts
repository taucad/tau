/* oxlint-disable new-cap, @typescript-eslint/consistent-type-imports -- NestJS decorators require runtime metadata. */
/* eslint-disable max-params-no-constructor/max-params-no-constructor -- Nest parameter decorators expose independent request facets. */
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import type { PipeTransform } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AuthClient, PublicAuth, UseAuth, User } from '@taucad/api-auth';
import { GithubService, githubBranchNameOf, githubTreeHeadOf } from '#api/github/github.service.js';
import { GithubSigningKeyDto } from '#api/github/github-signing-keys.dto.js';
import { GithubSigningKeysService } from '#api/github/github-signing-keys.service.js';
import type { Environment } from '@taucad/api-core';
import { readGithubConnectionId, githubAttemptIdSchema } from '@taucad/types/github-connection-id';
import type { GithubConnectionId, GithubAttemptId } from '@taucad/types/github-connection-id';
import type { UserId } from '@taucad/types/user-id';
import type { AuthClientKind, AuthSessionId } from '@taucad/api-auth';

type AuthenticatedRequest = FastifyRequest & { session: { session: { id: AuthSessionId } } };
type StartBody = Readonly<{ returnTo?: unknown; completionMode?: unknown }>;
const pageOf = (value: string | undefined): number => {
  const page = Number(value ?? '1');
  if (!Number.isSafeInteger(page) || page < 1 || page > 10_000) {
    throw new BadRequestException({ code: 'PAGE_INVALID' });
  }
  return page;
};
const idOf = (value: string): number => {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new BadRequestException({ code: 'GITHUB_ID_INVALID' });
  }
  return id;
};
/** The attempt a completion or a cancellation names; anything that is not one is a completion that cannot be. */
const githubAttemptIdPipe = {
  transform: (value: unknown): GithubAttemptId => {
    const attemptId = githubAttemptIdSchema.safeParse(value);
    if (!attemptId.success) {
      throw new BadRequestException({ code: 'GITHUB_COMPLETION_INVALID' });
    }
    return attemptId.data;
  },
} satisfies PipeTransform<unknown, GithubAttemptId>;
/* A missing or repeated `connectionId` reached the database as `undefined` (500). */
const connectionOf = (value: unknown): string => {
  if (typeof value !== 'string' || value === '') {
    throw new BadRequestException({ code: 'GITHUB_CONNECTION_REQUIRED' });
  }
  return value;
};
/*
 * Every connection the API has stored is keyed by a UUID it minted, so a value that is not a connection id names no
 * connection: it is answered as the lookup of an unknown connection always was, after the request's other checks.
 */
const ownedConnectionOf = (value: string): GithubConnectionId => {
  const connectionId = readGithubConnectionId(value);
  if (connectionId === undefined) {
    throw new UnauthorizedException({ code: 'GITHUB_CONNECTION_NOT_FOUND' });
  }
  return connectionId;
};

@Controller({ path: 'github', version: '1' })
@UseAuth()
export class GithubController {
  private readonly frontendOrigin: string;

  public constructor(
    private readonly github: GithubService,
    private readonly signingKeys: GithubSigningKeysService,
    config: ConfigService<Environment, true>,
  ) {
    this.frontendOrigin = new URL(config.get('TAU_FRONTEND_URL', { infer: true })).origin;
  }

  @Post('connections/start')
  public async start(
    @User('id') userId: UserId,
    @AuthClient() client: AuthClientKind,
    @Req() request: AuthenticatedRequest,
    @Body() body: unknown,
  ): ReturnType<GithubService['start']> {
    this.requireOrigin(request, client);
    const { returnTo, completionMode } = typeof body === 'object' && body !== null ? (body as StartBody) : {};
    // Only an app with no page gets its answer by scheme, and it gets it no other way: that answer carries the proof.
    if ((completionMode === 'app') !== (request.headers.origin === undefined)) {
      throw new BadRequestException({ code: 'GITHUB_COMPLETION_MODE_INVALID' });
    }
    return this.github.start(userId, request.session.session.id, returnTo, completionMode);
  }

  /** GitHub's redirect target: always answers with a redirect to the completion page, never with JSON. */
  @Get('callback')
  @PublicAuth()
  public async callback(
    @Query() query: Readonly<{ state?: unknown; code?: unknown; error?: unknown }>,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const location = await this.github.callback(query);
    // Explicit status: Nest has already set 200 on the reply, and Fastify's redirect keeps a status set earlier.
    void reply.redirect(location, HttpStatus.FOUND);
  }

  @Get('configuration')
  @Header('Cache-Control', 'no-store')
  public configuration(): ReturnType<GithubService['configuration']> {
    return this.github.configuration();
  }

  @Post('connections/complete')
  @Header('Cache-Control', 'no-store')
  public async complete(
    @User('id') userId: UserId,
    @Req() request: AuthenticatedRequest,
    @Body() body: unknown,
  ): ReturnType<GithubService['complete']> {
    const { attemptId, proof } =
      typeof body === 'object' && body !== null ? (body as Readonly<{ attemptId?: unknown; proof?: unknown }>) : {};
    return this.github.complete(
      userId,
      request.session.session.id,
      githubAttemptIdPipe.transform(attemptId),
      typeof proof === 'string' ? proof : undefined,
    );
  }

  @Get('connections')
  @Header('Cache-Control', 'no-store')
  public async list(@User('id') userId: UserId): ReturnType<GithubService['list']> {
    return this.github.list(userId);
  }

  @Post('connections/:id/token')
  public async token(
    @User('id') userId: UserId,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): ReturnType<GithubService['repositoryToken']> {
    void reply.header('cache-control', 'no-store');
    const input = z
      .object({ repositoryId: z.number().int().positive(), operation: z.enum(['read', 'write']) })
      .strict()
      .safeParse(body);
    if (!input.success) {
      throw new BadRequestException({ code: 'GITHUB_TOKEN_TARGET_REQUIRED' });
    }
    return this.github.repositoryToken(userId, ownedConnectionOf(id), input.data);
  }

  @Get('connections/:id/repositories/:repositoryId/access')
  @Header('Cache-Control', 'no-store')
  public async access(
    @User('id') userId: UserId,
    @Param('id') id: string,
    @Param('repositoryId') repositoryId: string,
  ): ReturnType<GithubService['repositoryAccess']> {
    const repository = idOf(repositoryId);
    return this.github.repositoryAccess(userId, ownedConnectionOf(id), repository);
  }

  @Post('connections/:id/repositories/:repositoryId/write')
  @Header('Cache-Control', 'no-store')
  public async writeAccess(
    @User('id') userId: UserId,
    @Param('id') id: string,
    @Param('repositoryId') repositoryId: string,
    @AuthClient() client: AuthClientKind,
    @Req() request: FastifyRequest,
    @Body() body: unknown,
  ): ReturnType<GithubService['setRepositoryWrite']> {
    this.requireOrigin(request, client);
    const input = z.object({ enabled: z.boolean() }).strict().safeParse(body);
    if (!input.success) {
      throw new BadRequestException({ code: 'GITHUB_WRITE_SETTING_INVALID' });
    }
    const repository = idOf(repositoryId);
    return this.github.setRepositoryWrite(userId, ownedConnectionOf(id), {
      repositoryId: repository,
      enabled: input.data.enabled,
    });
  }

  @Delete('connections/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  public async remove(@User('id') userId: UserId, @Param('id') id: string): ReturnType<GithubService['remove']> {
    const connectionId = readGithubConnectionId(id);
    // Not a connection id: no stored connection is named by it, so there is nothing to remove, as before.
    if (connectionId === undefined) {
      return;
    }
    // First, because Tau can take nothing off the account once its access is given up.
    await this.signingKeys.forgetConnection(userId, connectionId);
    return this.github.remove(userId, connectionId);
  }

  /** Puts the device's key on the GitHub account, so that what the device signs shows there as Verified. */
  @Put('connections/:id/signing-key')
  @Header('Cache-Control', 'no-store')
  public async signingKey(
    @User('id') userId: UserId,
    @Param('id') id: string,
    @AuthClient() client: AuthClientKind,
    @Req() request: FastifyRequest,
    @Body() body: GithubSigningKeyDto,
  ): ReturnType<GithubSigningKeysService['put']> {
    this.requireOrigin(request, client);
    return this.signingKeys.put(userId, ownedConnectionOf(id), body);
  }

  @Delete('connection-attempts/:attemptId')
  @HttpCode(HttpStatus.NO_CONTENT)
  public async cancel(
    @User('id') userId: UserId,
    @Req() request: AuthenticatedRequest,
    @Param('attemptId', githubAttemptIdPipe) attemptId: GithubAttemptId,
  ): ReturnType<GithubService['cancel']> {
    return this.github.cancel(userId, request.session.session.id, attemptId);
  }

  @Get('installations')
  @Header('Cache-Control', 'no-store')
  public async installations(
    @User('id') userId: UserId,
    @Query('connectionId') connectionId: unknown,
    @Query('page') page?: string,
  ): ReturnType<GithubService['installations']> {
    const connection = connectionOf(connectionId);
    const pageNumber = pageOf(page);
    return this.github.installations(userId, ownedConnectionOf(connection), pageNumber);
  }

  @Get('repositories')
  @Header('Cache-Control', 'no-store')
  public async repositories(
    @User('id') userId: UserId,
    @Query('connectionId') connectionId: unknown,
    @Query('installationId') installationId: string,
    @Query('page') page?: string,
  ): ReturnType<GithubService['repositories']> {
    const connection = connectionOf(connectionId);
    const installation = idOf(installationId);
    const pageNumber = pageOf(page);
    return this.github.repositories(userId, ownedConnectionOf(connection), installation, pageNumber);
  }

  @Get('repositories/:id/branches')
  @Header('Cache-Control', 'no-store')
  public async branches(
    @User('id') userId: UserId,
    @Param('id') id: string,
    @Query('connectionId') connectionId: unknown,
    @Query('page') page?: string,
  ): ReturnType<GithubService['branches']> {
    const connection = connectionOf(connectionId);
    const repository = idOf(id);
    const pageNumber = pageOf(page);
    return this.github.branches(userId, ownedConnectionOf(connection), repository, pageNumber);
  }

  @Get('repositories/:id')
  @Header('Cache-Control', 'no-store')
  public async repository(
    @User('id') userId: UserId,
    @Param('id') id: string,
    @Query('connectionId') connectionId: unknown,
  ): ReturnType<GithubService['repository']> {
    const connection = connectionOf(connectionId);
    const repository = idOf(id);
    return this.github.repository(userId, ownedConnectionOf(connection), repository);
  }

  @Get('repositories/:id/branch')
  @Header('Cache-Control', 'no-store')
  public async branch(
    @User('id') userId: UserId,
    @Param('id') id: string,
    @Query('connectionId') connectionId: unknown,
    @Query('name') name: unknown,
  ): ReturnType<GithubService['branch']> {
    const connection = connectionOf(connectionId);
    const repository = idOf(id);
    // The name is refused (400) before an unknown connection (401), as when the service checked both in that order.
    githubBranchNameOf(name);
    return this.github.branch(userId, ownedConnectionOf(connection), repository, name);
  }

  @Get('repositories/:id/tree')
  @Header('Cache-Control', 'no-store')
  public async tree(
    @User('id') userId: UserId,
    @Param('id') id: string,
    @Query('connectionId') connectionId: unknown,
    @Query('head') head: string,
  ): ReturnType<GithubService['tree']> {
    const connection = connectionOf(connectionId);
    const repository = idOf(id);
    // The head is refused (400) before an unknown connection (401), as when the service checked both in that order.
    githubTreeHeadOf(head);
    return this.github.tree(userId, ownedConnectionOf(connection), repository, head);
  }

  /**
   * Refuses a request another site's page could have caused. Rev0 has no page, so it sends no `Origin`. That is
   * accepted only with a native app's access token, which a browser never attaches by itself.
   */
  private requireOrigin(request: FastifyRequest, client: AuthClientKind): void {
    const { origin } = request.headers;
    if (origin === undefined ? client !== 'desktop' : origin !== this.frontendOrigin && origin !== 'app://tau') {
      throw new BadRequestException({ code: 'ORIGIN_INVALID' });
    }
  }
}
