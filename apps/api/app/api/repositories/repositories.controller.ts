/* oxlint-disable new-cap, @typescript-eslint/consistent-type-imports -- NestJS decorators are factories and metadata requires runtime class imports */
import { Controller, Get, Ip, Query, Req, Res } from '@nestjs/common';
import { Readable } from 'node:stream';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { PublicAuth } from '@taucad/api-auth';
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
    await this.relay(async (signal) => this.repositoriesService.getArchive(query, ip, signal), request, reply);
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
    await this.relay(async (signal) => this.repositoriesService.getVersion(query, ip, signal), request, reply);
  }

  @Get('branches')
  @PublicAuth()
  public async listBranches(@Query() query: BranchesQueryDto, @Ip() ip: string): Promise<GithubBranchesResponse> {
    return this.repositoriesService.listBranches(query, ip);
  }

  /** Send what the service answers, and end its work when the person goes away. */
  private async relay(
    answer: (signal: AbortSignal) => Promise<Response>,
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<void> {
    const requestAbort = new AbortController();
    const abort = (): void => {
      requestAbort.abort();
    };
    if (request.raw.destroyed) {
      abort();
    } else {
      request.raw.once('aborted', abort);
    }

    /* An import body is still streaming after `send` returns, so the abort link lives until the reply closes. */
    reply.raw.once('close', () => {
      request.raw.off('aborted', abort);
    });

    const response = await answer(requestAbort.signal);
    void reply.status(response.status);
    for (const [name, value] of response.headers) {
      void reply.header(name, value);
    }
    void reply.send(response.body === null ? undefined : Readable.fromWeb(response.body as WebReadableStream));
  }
}
