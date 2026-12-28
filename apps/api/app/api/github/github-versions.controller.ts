/* oxlint-disable new-cap, @typescript-eslint/consistent-type-imports -- NestJS decorators require runtime metadata. */
import { Controller, Get, Ip, Query, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { UseAuth, User } from '@taucad/api-auth';
import type { UserId } from '@taucad/types/user-id';
import { GithubService } from '#api/github/github.service.js';
import { relayResponse } from '#api/repositories/relay.js';
import { VersionQueryDto } from '#api/repositories/repositories.dto.js';
import { RepositoriesService } from '#api/repositories/repositories.service.js';

/** The version a `git~` link names, from a repository that only some may read. */
@Controller({ path: 'github', version: '1' })
@UseAuth()
export class GithubVersionsController {
  public constructor(
    private readonly github: GithubService,
    private readonly repositories: RepositoriesService,
  ) {}

  /** GitHub decides, for each account the person has connected, so the link alone opens nothing. */
  // eslint-disable-next-line max-params-no-constructor/max-params-no-constructor -- NestJS parameter decorators bind independent request facets.
  @Get('version')
  // oxlint-disable-next-line max-params -- NestJS parameter decorators bind independent request facets.
  public async getVersion(
    @User('id') userId: UserId,
    @Query() query: VersionQueryDto,
    @Ip() ip: string,
    @Req() request: FastifyRequest,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const readLease = async (repositoryId: number): Promise<string | undefined> =>
      this.github.readLease(userId, repositoryId);
    await relayResponse(
      async (signal) => this.repositories.getVersion(query, { ip, requestSignal: signal, readLease }),
      request,
      reply,
    );
  }
}
