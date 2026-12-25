/* oxlint-disable new-cap -- NestJS decorators are factories */
import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpException,
  HttpStatus,
  Ip,
  Param,
  Patch,
  Post,
  Res,
  ServiceUnavailableException,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';

import { AuthGuard, OptionalAuth, OptionalUser, PublicAuth, UseAuth, User } from '@taucad/api-auth';
import {
  ApproveHostPairingDto,
  CreateCloudHostDto,
  CreateHostPairingDto,
  CreateHostSessionDto,
  ExchangeHostPairingDto,
  UpdateHostDeviceDto,
} from '#hosts.dto.js';
import { pairedDevicePipe } from '#paired-device.pipe.js';
import { HostsService } from '#hosts.service.js';
import { PublicationRateLimiterService } from '@taucad/api-redis';
import type { UserId } from '@taucad/types/user-id';
import type { PairedDeviceId } from '@taucad/project-core/paired-device-id';

/**
 * Pairings one address may start per window. `POST /v1/agents/pairings` is
 * anonymous and each call writes two Redis keys for the pairing lifetime, so
 * the window matches that lifetime: one address holds at most this many
 * pending pairings at once. A person pairing a few machines stays well inside it.
 */
export const pairingsPerIpPerWindow = 20;
const pairingWindowSeconds = 600;

@Controller({ path: 'agents', version: '1' })
@UseGuards(AuthGuard)
export class HostsController {
  public constructor(
    private readonly hostsService: HostsService,
    private readonly rateLimiter: PublicationRateLimiterService,
  ) {}

  @Post('pairings')
  @PublicAuth()
  @HttpCode(HttpStatus.CREATED)
  public async createPairing(
    @Body() body: CreateHostPairingDto,
    @Ip() ip: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<Awaited<ReturnType<HostsService['createPairing']>>> {
    const budget = await this.rateLimiter.consumeWindowBudget({
      key: `hosts:pairings:${ip}`,
      limit: pairingsPerIpPerWindow,
      windowSeconds: pairingWindowSeconds,
    });
    if (!budget.allowed) {
      void reply.header('retry-after', String(budget.retryAfterSeconds));
      throw new HttpException(
        { code: 'PAIRING_RATE_LIMITED', message: 'Too many pairing requests; retry later.' },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return this.hostsService.createPairing(body.deviceLabel);
  }

  @Post('pairings/approve')
  @UseAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  public async approvePairing(@Body() body: ApproveHostPairingDto, @User('id') userId: UserId): Promise<void> {
    await this.hostsService.approvePairing(body.userCode, userId);
  }

  @Post('pairings/token')
  @PublicAuth()
  public async exchangePairing(
    @Body() body: ExchangeHostPairingDto,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<{ readonly status: 'pending' } | { readonly deviceId: PairedDeviceId; readonly credential: string }> {
    const token = await this.hostsService.exchangePairing(body.deviceCode);
    if (!token) {
      void reply.status(HttpStatus.ACCEPTED);
      return { status: 'pending' };
    }
    return token;
  }

  /**
   * The caller's paired computers. A signed-out caller has none, which the agent picker shows as an empty list
   * rather than a directory outage.
   */
  @Get()
  @OptionalAuth()
  public async listDevices(
    @OptionalUser('id') userId: UserId | undefined,
  ): Promise<Awaited<ReturnType<HostsService['listDevices']>>> {
    return userId === undefined ? [] : this.hostsService.listDevices(userId);
  }

  /**
   * Provision — or recover — this project's cloud host (launcher 3).
   *
   * The response never carries the credential: it goes to the provisioner and
   * nowhere else, so a browser that can call this endpoint still cannot
   * impersonate the host it created.
   *
   * @param body - The project whose host this is.
   * @param userId - The owner.
   * @returns The device the caller can now place turns on.
   */
  @Post('cloud')
  @UseAuth()
  @HttpCode(HttpStatus.CREATED)
  public async provisionCloudHost(
    @Body() body: CreateCloudHostDto,
    @User('id') userId: UserId,
  ): Promise<Awaited<ReturnType<HostsService['provisionCloudHost']>>> {
    return this.hostsService.provisionCloudHost({ userId, projectId: body.projectId });
  }

  @Get('worker-affinity')
  @PublicAuth()
  public async getWorkerAffinity(@Headers('authorization') authorization?: string): Promise<never> {
    const device = await this.hostsService.authenticateDevice(authorization);
    if (!device) {
      throw new UnauthorizedException({ code: 'AGENT_CREDENTIAL_REJECTED' });
    }
    throw new ServiceUnavailableException({
      code: 'JOB_SCHEDULER_UNAVAILABLE',
      message: 'Scheduler worker affinity is no longer available.',
    });
  }

  @Patch(':id')
  @UseAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  public async renameDevice(
    @Param('id', pairedDevicePipe) deviceId: PairedDeviceId,
    @Body() body: UpdateHostDeviceDto,
    @User('id') userId: UserId,
  ): Promise<void> {
    await this.hostsService.renameDevice(deviceId, userId, body.label);
  }

  @Delete(':id')
  @UseAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  public async revokeDevice(
    @Param('id', pairedDevicePipe) deviceId: PairedDeviceId,
    @User('id') userId: UserId,
  ): Promise<void> {
    await this.hostsService.revokeDevice(deviceId, userId);
  }

  /**
   * The run directory rows one host owns — how a client discovers a detached run.
   *
   * @param deviceId - The host to list.
   * @param userId - The owner.
   * @returns Identity and state per run; never any run content (PH19).
   */
  @Get(':id/runs')
  @UseAuth()
  public async listRuns(
    @Param('id', pairedDevicePipe) deviceId: PairedDeviceId,
    @User('id') userId: UserId,
  ): Promise<Awaited<ReturnType<HostsService['listRuns']>>> {
    return this.hostsService.listRuns(deviceId, userId);
  }

  @Post(':id/sessions')
  @UseAuth()
  @HttpCode(HttpStatus.CREATED)
  public async createSession(
    @Param('id', pairedDevicePipe) deviceId: PairedDeviceId,
    @Body() body: CreateHostSessionDto,
    @User('id') userId: UserId,
  ): Promise<Awaited<ReturnType<HostsService['createSession']>>> {
    return this.hostsService.createSession({ deviceId, userId, runtimeVersion: body.runtimeVersion });
  }
}
