import { Inject, Injectable, Logger, UnauthorizedException, createParamDecorator } from '@nestjs/common';
import type { CanActivate, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyRequest } from 'fastify';
import { AuthGuard, SessionResolver } from '@taucad/api-auth';
import { HostsService } from '#hosts.service.js';
import type { ProjectId } from '@taucad/project-core/project-id';
import { projectIdSchema } from '@taucad/project-core/project-id';
import { userIdSchema } from '@taucad/types/user-id';
import type { PairedDeviceId } from '@taucad/project-core/paired-device-id';
import { pairedDeviceIdSchema } from '@taucad/project-core/paired-device-id';

/** A provisioned cloud host reporting for its owner on its own project (T11). */
export type CloudHostReporter = {
  readonly deviceId: PairedDeviceId;
  readonly projectId: ProjectId;
};

const reporterKey = Symbol('cloudHostReporter');
// oxlint-disable-next-line typescript/no-restricted-types -- AuthGuard assigns `session?.user ?? null`; typing it `undefined` would describe a value this request never carries.
type ReporterRequest = FastifyRequest & { [reporterKey]?: CloudHostReporter; user?: { id?: string } | null };

/**
 * A session, or a cloud host's device credential on the two agent-evidence
 * routes it reports through: reading its owner's purposes and posting
 * evidence. Nothing else admits a device credential this way.
 *
 * A paired laptop's credential is refused: a local directory has no cloud
 * project to report for. The host acts for its owner, so the owner's own grant
 * for the host's project still decides what is admitted; being a cloud host is
 * not consent. Callers bind the request to {@link CloudHostReporter}.
 */
@Injectable()
export class CloudHostEvidenceGuard extends AuthGuard implements CanActivate {
  readonly #logger = new Logger(CloudHostEvidenceGuard.name);

  public constructor(
    @Inject(Reflector) reflector: Reflector,
    @Inject(SessionResolver) sessions: SessionResolver,
    @Inject(HostsService) private readonly hosts: HostsService,
  ) {
    super(reflector, sessions);
  }

  public override async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<ReporterRequest>();
    const device = await this.hosts.authenticateDevice(request.headers.authorization);
    if (device === undefined) {
      return super.canActivate(context);
    }
    if (!device.cloudProjectId) {
      throw new UnauthorizedException({ code: 'UNAUTHORIZED' });
    }
    /* The device row's binding, re-validated on read (storage policy). One in a format ID1 no longer accepts is
       refused as a host with no cloud project, never a 500. */
    const projectId = projectIdSchema.safeParse(device.cloudProjectId);
    if (!projectId.success) {
      this.#logger.warn(
        { deviceId: device.id, projectId: device.cloudProjectId },
        'A cloud host’s stored project id does not parse; its credential is refused',
      );
      throw new UnauthorizedException({ code: 'UNAUTHORIZED' });
    }
    /* The owner column references `user.id`, so every stored owner is a user id; one that does not parse is refused alike. */
    const ownerId = userIdSchema.safeParse(device.ownerId);
    if (!ownerId.success) {
      this.#logger.warn(
        { deviceId: device.id },
        'A cloud host’s stored owner id does not parse; its credential is refused',
      );
      throw new UnauthorizedException({ code: 'UNAUTHORIZED' });
    }
    request.user = { id: ownerId.data };
    request[reporterKey] = { deviceId: pairedDeviceIdSchema.parse(device.id), projectId: projectId.data };
    return true;
  }
}

/**
 * The cloud host a request was admitted as by {@link CloudHostEvidenceGuard},
 * or `undefined` for a session.
 */
// eslint-disable-next-line @typescript-eslint/naming-convention -- parameter decorators follow NestJS class-like naming.
export const CloudHost = createParamDecorator(
  (_data: unknown, context: ExecutionContext): CloudHostReporter | undefined =>
    context.switchToHttp().getRequest<ReporterRequest>()[reporterKey],
);
