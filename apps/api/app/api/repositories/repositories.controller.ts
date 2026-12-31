/* oxlint-disable new-cap, @typescript-eslint/consistent-type-imports -- NestJS decorators are factories and metadata requires runtime class imports */
import { Controller, Get, Ip, Query, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { PublicAuth } from '@taucad/api-auth';
import { relayResponse } from '#api/repositories/relay.js';
import { ArchiveQueryDto, BranchesQueryDto, VersionQueryDto } from '#api/repositories/repositories.dto.js';
import type { GithubBranchesResponse } from '#api/repositories/repositories.dto.js';
import { RepositoriesService } from '#api/repositories/repositories.service.js';

@Controller({ path: 'repositories', version: '1' })
export class RepositoriesController {
  public constructor(private readonly repositoriesService: RepositoriesService) {}

  // eslint-disable-next-line max-params-no-constructor/max-params-no-constructor -- NestJS parameter decorators bind four independent request facets.
  @Get('archive')
  @PublicAuth()
  // oxlint-disable-next-line max-params -- NestJS parameter decorators bind four independent request facets.
  public async getArchive(
    @Query() query: ArchiveQueryDto,
    @Ip() ip: string,
    @Req() request: FastifyRequest,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    await relayResponse(async (signal) => this.repositoriesService.getArchive(query, ip, signal), request, reply);
  }

  /** The Git objects of the one version a `git~` link names. */
  // eslint-disable-next-line max-params-no-constructor/max-params-no-constructor -- NestJS parameter decorators bind four independent request facets.
  @Get('version')
  @PublicAuth()
  // oxlint-disable-next-line max-params -- NestJS parameter decorators bind four independent request facets.
  public async getVersion(
    @Query() query: VersionQueryDto,
    @Ip() ip: string,
    @Req() request: FastifyRequest,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    await relayResponse(
      async (signal) => this.repositoriesService.getVersion(query, { ip, requestSignal: signal }),
      request,
      reply,
    );
  }

  @Get('branches')
  @PublicAuth()
  public async listBranches(@Query() query: BranchesQueryDto, @Ip() ip: string): Promise<GithubBranchesResponse> {
    return this.repositoriesService.listBranches(query, ip);
  }
}
