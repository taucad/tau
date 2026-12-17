/* oxlint-disable new-cap, @typescript-eslint/consistent-type-imports -- NestJS decorators are factories and DI metadata needs runtime class imports */
import { Body, Controller, Delete, Get, HttpException, HttpStatus, Param, Patch, Post } from '@nestjs/common';
import { UseAuth, User } from '@taucad/api-auth';
import { PublicationRateLimiterService } from '@taucad/api-redis';
import type { CollaboratorInviteEmailDelivery } from '@taucad/types/constants';
import { ProjectAccessService } from '#collaboration/project-access.service.js';
import { ProjectInviteEmailService } from '#collaboration/project-invite-email.service.js';
import type { ProjectCollaboratorEntry } from '#collaboration/project-access.service.js';
import {
  AcceptInvitationDto,
  InviteCollaboratorDto,
  SetCollaboratorRoleDto,
} from '#collaboration/collaboration.dto.js';
import type { ProjectId } from '@taucad/project-core/project-id';
import { projectIdPipe } from '#id-pipes.js';
import type { UserId } from '@taucad/types/user-id';

/** Daily invite cap per owner, matching the publication invite budget it shares a limiter with. */
const collaboratorInvitesPerOwnerPerDay = 200;

/**
 * Who else may work on a project (D27).
 *
 * The owner alone manages this surface, so every route here needs `owner`, and
 * a caller without it gets `ProjectAccessService`'s answer: `404` for anybody
 * with no relation to the project, `403` for a collaborator reaching above
 * their role.
 */
@Controller({ path: 'projects/:projectId/collaborators', version: '1' })
@UseAuth()
export class CollaboratorsController {
  public constructor(
    private readonly access: ProjectAccessService,
    private readonly rateLimiter: PublicationRateLimiterService,
    private readonly inviteEmail: ProjectInviteEmailService,
  ) {}

  /**
   * Every address this project has invited, and the state it is in.
   *
   * @param projectId - The project being listed.
   * @param userId - The signed-in caller, who must own it.
   * @returns The invited addresses, never their tokens.
   */
  @Get()
  public async list(
    @Param('projectId', projectIdPipe) projectId: ProjectId,
    @User('id') userId: UserId,
  ): Promise<readonly ProjectCollaboratorEntry[]> {
    await this.access.authorize(projectId, userId, 'owner');
    return this.access.list(projectId);
  }

  /**
   * Invites an address, or re-issues the invitation it already has.
   *
   * Idempotent by (project, email): a second invite to the same address updates
   * one row rather than adding another, and an address that was revoked is
   * un-revoked in place.
   *
   * The daily budget is consumed **before** the write and **fails closed**: an
   * unreachable limiter refuses the invite. An invitation is a durable grant of
   * access to somebody else's storage, so the failure that matters is the one
   * where an outage turns the cap off, not the one where an owner has to retry.
   *
   * Tau emails the invitation once it is written (stable cloud link blueprint
   * D6). That budget is the email's bound too. A skipped email never fails the
   * invite: `emailDelivery` says why nothing went out, and the token is still
   * returned for the owner to send on themselves.
   *
   * @param projectId - The project being shared.
   * @param body - The address and the role it is invited at.
   * @param userId - The signed-in caller, who must own the project.
   * @returns The invitation, its one-time token, and what happened to its email.
   * @throws HttpException When the owner is over, or the limiter is unavailable.
   */
  @Post()
  public async invite(
    @Param('projectId', projectIdPipe) projectId: ProjectId,
    @Body() body: InviteCollaboratorDto,
    @User('id') userId: UserId,
  ): Promise<{
    email: string;
    role: 'read' | 'write';
    token: string;
    expiresAt: string;
    emailDelivery: CollaboratorInviteEmailDelivery;
  }> {
    const access = await this.access.authorize(projectId, userId, 'owner');

    const budget = await this.rateLimiter
      .consumeDailyBudget({ key: `project:invite:${userId}`, limit: collaboratorInvitesPerOwnerPerDay })
      .catch(() => ({ allowed: false, count: 0 }));
    if (!budget.allowed) {
      throw new HttpException(
        { code: 'PROJECT_INVITE_RATE_LIMITED', message: 'Too many collaborator invitations today' },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const invitation = await this.access.invite({
      projectId,
      ownerId: access.ownerId,
      email: body.email,
      role: body.role,
    });
    const emailDelivery = await this.inviteEmail.send({ projectId, ownerId: access.ownerId, ...invitation });
    return { ...invitation, emailDelivery };
  }

  /**
   * Changes the role an address holds.
   *
   * Separate from a re-invite because it must not mint a token: the invitee may
   * be holding the link they were already sent, and a role change is no reason
   * to break it. Works whether or not the address has accepted yet.
   *
   * @param target - The project and the invited address, both from the path; the project id is parsed here.
   * @param body - The role it should now hold.
   * @param userId - The signed-in caller, who must own the project.
   * @returns The address and its new role.
   */
  @Patch(':email')
  public async setRole(
    @Param() target: { projectId: string; email: string },
    @Body() body: SetCollaboratorRoleDto,
    @User('id') userId: UserId,
  ): Promise<{ email: string; role: 'read' | 'write' }> {
    const projectId = projectIdPipe.transform(target.projectId);
    await this.access.authorize(projectId, userId, 'owner');
    return this.access.setRole({ projectId, email: target.email, role: body.role });
  }

  /**
   * Revokes an address, and the membership it granted if it was accepted.
   *
   * The address is the key because it is the only one an owner has: the account
   * behind an invitation may not have existed when it was sent.
   *
   * @param projectId - The project being revoked from.
   * @param email - The invited address.
   * @param userId - The signed-in caller, who must own the project.
   */
  @Delete(':email')
  public async revoke(
    @Param('projectId', projectIdPipe) projectId: ProjectId,
    @Param('email') email: string,
    @User('id') userId: UserId,
  ): Promise<void> {
    await this.access.authorize(projectId, userId, 'owner');
    await this.access.revoke({ projectId, email });
  }
}

/**
 * The invitee's half of the invitation: one route, on the token alone.
 *
 * It is authenticated, because accepting binds the invitation to an account and
 * there is no account to bind before signing in. The client's job is to carry
 * the token through sign-in and post it afterwards, in the body: a token in the
 * path would be written to every access log the request line passes (#2290).
 */
@Controller({ path: 'invitations', version: '1' })
@UseAuth()
export class InvitationsController {
  public constructor(private readonly access: ProjectAccessService) {}

  /**
   * Accepts an invitation as the signed-in account.
   *
   * @param body - The raw token from the invitation link.
   * @param userId - The signed-in caller, whose verified email must be the invited one.
   * @returns The project now reachable, and the role held on it.
   */
  @Post('accept')
  public async accept(
    @Body() body: AcceptInvitationDto,
    @User('id') userId: UserId,
  ): Promise<{ projectId: ProjectId; role: 'read' | 'write' }> {
    return this.access.accept(body.token, userId);
  }
}
