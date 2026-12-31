/* oxlint-disable new-cap, @typescript-eslint/consistent-type-imports -- NestJS decorators are factories and DI metadata needs runtime class imports */
import { createHash, randomBytes } from 'node:crypto';
import { ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { DatabaseService } from '@taucad/api-database';
import type { DatabaseType } from '@taucad/api-database';
import { assertActiveProjectLocked, assertProjectActive } from '@taucad/api-database/project-lifecycle';
import { project, projectCollaborator, projectDeletion, projectInvitation, user } from '@taucad/api-database/schema';
import { projectIdSchema } from '@taucad/project-core/project-id';
import type { ProjectId } from '@taucad/project-core/project-id';
import { readStoredOwnerId } from '@taucad/api-git-core/store/locator';
import type { UserId } from '@taucad/types/user-id';

/** What an account may do with a project. The owner is implicit and manages the rest (D27). */
export type ProjectRole = 'owner' | 'write' | 'read';

/** What a caller needs to do. `owner` is the collaborator-management surface. */
export type ProjectNeed = ProjectRole;

/** The answer `authorize` gives, carrying the owner whose plan and storage the bytes land on. */
export type ProjectAccess = {
  readonly projectId: ProjectId;
  readonly ownerId: UserId;
  readonly role: ProjectRole;
};

/** One listed address and the state it is actually in. Never its token. */
export type ProjectCollaboratorEntry = {
  readonly email: string;
  readonly role: 'read' | 'write';
  readonly status: 'pending' | 'accepted' | 'revoked';
  readonly acceptedAt: string | undefined;
  readonly expiresAt: string;
};

/**
 * One person in a project's member directory (Q2): an account id and the name
 * to show for it. Never an address: a name that looks like one is left out.
 */
export type ProjectMemberName = {
  readonly accountId: UserId;
  /** Absent when the account has no name to show. */
  readonly name?: string;
  /** The role held now; absent for an account named on request that is no longer a member. */
  readonly role?: ProjectRole;
};

/** A display name that is an email address is not shown: the address is the identifying half. */
const shownName = (name: string): { name?: string } => {
  const trimmed = name.trim();
  return trimmed === '' || trimmed.includes('@') ? {} : { name: trimmed };
};

/** One account row as a member's name; an account id Tau never mints is logged and named to nobody. */
const memberName = (
  row: Readonly<Record<'accountId' | 'name', string>>,
  role?: ProjectRole,
): readonly ProjectMemberName[] => {
  const accountId = readStoredOwnerId(row.accountId, 'member directory');
  return accountId === undefined
    ? []
    : [{ accountId, ...shownName(row.name), ...(role === undefined ? {} : { role }) }];
};

/** How long an invitation link stays usable. Milliseconds. */
const invitationLifetime = 14 * 24 * 60 * 60 * 1000;

/**
 * D22: long enough that one git request's repeated questions cost one query,
 * short enough that a revoke takes effect on its own without anybody noticing.
 * Every membership write also invalidates the project explicitly. Milliseconds.
 */
const authorizationCacheTtl = 5000;

/** Past this many entries the cache is dropped whole rather than swept (see below). */
const authorizationCacheCapacity = 5000;

const rank: Record<ProjectRole, number> = { read: 0, write: 1, owner: 2 };

const normalizeEmail = (email: string): string => email.trim().toLowerCase();

/**
 * What a project's row and the caller's membership in it allow.
 *
 * `project.owner_id` references `user.id`, and every user id any build minted is a `UserId` (`authUserIdOf`). A row whose
 * owner still does not parse grants no access, with a warning, and fails nothing else (OQ-B6).
 */
const accessOf = (
  projectId: ProjectId,
  userId: UserId,
  row: { readonly ownerId: string; readonly role: string | undefined },
): ProjectAccess | undefined => {
  const ownerId = readStoredOwnerId(row.ownerId, 'project access');
  return ownerId === undefined
    ? undefined
    : row.ownerId === userId
      ? { projectId, ownerId, role: 'owner' }
      : row.role === 'write' || row.role === 'read'
        ? { projectId, ownerId, role: row.role }
        : undefined;
};

const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');

/**
 * The single authority on who may do what with a project (D27).
 *
 * Before this existed, every surface compared `project.owner_id` to the caller
 * itself — `git.service.ts`, the projects routes and publications each held
 * their own copy of the same `===`. Collaboration turns that equality into a
 * relation, and a relation with several readers needs exactly one implementation
 * or the roles diverge between the surfaces that enforce them.
 *
 * Two rules the answer preserves. A caller with **no** relation to a project is
 * told the project does not exist, which is `git.service.ts`'s rule (a client
 * must not learn which project ids exist) extended to every surface. A caller
 * who *is* a member but holds too low a role is refused with `403`: they already
 * know the project exists, so hiding it would only be confusing.
 */
@Injectable()
export class ProjectAccessService {
  /**
   * Resolved access by `<projectId>\u0000<userId>`, with the moment it was read.
   * Hits only — a miss is never cached (see `#resolve`). The separator is a NUL
   * because no id can contain one.
   */
  readonly #cache = new Map<string, { readonly at: number; readonly access: ProjectAccess }>();

  readonly #logger = new Logger(ProjectAccessService.name);

  public constructor(private readonly databaseService: DatabaseService) {}

  /**
   * Whether this account may act on this project at this level.
   *
   * @param projectId - The project being acted on.
   * @param userId - The authenticated caller.
   * @param need - The level the caller's action requires.
   * @returns The project's owner and the caller's role.
   * @throws NotFoundException When the project does not exist or the caller is not a member.
   * @throws ForbiddenException When the caller is a member whose role is below `need`.
   */
  public async authorize(projectId: ProjectId, userId: UserId, need: ProjectNeed): Promise<ProjectAccess> {
    // A deletion intent fences every replica immediately, including positive cache hits.
    await assertProjectActive(this.databaseService.database, projectId, userId);
    return this.decide(await this.#resolve(projectId, userId), need);
  }

  /**
   * The rule {@link authorize} applies to what it read, for a caller that read {@link readAccess} itself. That caller
   * also answers for the deletion fence.
   *
   * @param access - The caller's relation to the project, if there is one.
   * @param need - The level the caller's action requires.
   * @returns The project's owner and the caller's role.
   * @throws NotFoundException When the project does not exist or the caller is not a member.
   * @throws ForbiddenException When the caller is a member whose role is below `need`.
   */
  public decide(access: ProjectAccess | undefined, need: ProjectNeed): ProjectAccess {
    if (access === undefined) {
      throw new NotFoundException({ code: 'PROJECT_NOT_FOUND', message: 'Project not found' });
    }
    if (rank[access.role] < rank[need]) {
      throw new ForbiddenException({
        code: 'PROJECT_ROLE_INSUFFICIENT',
        message: `This project needs ${need} access.`,
      });
    }
    return access;
  }

  /**
   * The caller's relation to a project as the database holds it now, in one statement and past the cache.
   *
   * @param database - The handle to read on, which may be one `DatabaseService.together` gave.
   * @param projectId - The project being asked about.
   * @param userId - The caller.
   * @returns The access, or `undefined` when the caller has no relation to it.
   */
  public async readAccess(
    database: Pick<DatabaseType, 'select'>,
    projectId: ProjectId,
    userId: UserId,
  ): Promise<ProjectAccess | undefined> {
    const [row] = await database
      .select({ ownerId: project.ownerId, role: projectCollaborator.role })
      .from(project)
      .leftJoin(
        projectCollaborator,
        and(eq(projectCollaborator.projectId, project.id), eq(projectCollaborator.userId, userId)),
      )
      .where(eq(project.id, projectId))
      .limit(1);

    return row === undefined
      ? undefined
      : accessOf(projectId, userId, { ownerId: row.ownerId, role: row.role ?? undefined });
  }

  /**
   * Every project the caller may read now, with its name, the last changed first. One that is being deleted is left out,
   * as {@link authorize} refuses it.
   *
   * @param userId - The caller.
   * @returns The caller's relation to each.
   */
  public async readAll(userId: UserId): Promise<ReadonlyArray<ProjectAccess & { readonly name: string }>> {
    const rows = await this.databaseService.database
      .select({ id: project.id, name: project.name, ownerId: project.ownerId, role: projectCollaborator.role })
      .from(project)
      .leftJoin(
        projectCollaborator,
        and(eq(projectCollaborator.projectId, project.id), eq(projectCollaborator.userId, userId)),
      )
      .leftJoin(projectDeletion, eq(projectDeletion.projectId, project.id))
      .where(
        and(or(eq(project.ownerId, userId), eq(projectCollaborator.userId, userId)), isNull(projectDeletion.projectId)),
      )
      .orderBy(desc(project.updatedAt), project.id);
    return rows.flatMap(({ id, name, ownerId, role }) => {
      const projectId = projectIdSchema.safeParse(id);
      const access = projectId.success
        ? accessOf(projectId.data, userId, { ownerId, role: role ?? undefined })
        : undefined;
      return access === undefined ? [] : [{ ...access, name }];
    });
  }

  /**
   * Drops every cached answer for one project.
   *
   * Called by each membership write, so a revoke is effective immediately rather
   * than at the end of the TTL.
   *
   * @param projectId - The project whose answers are now stale.
   */
  public invalidate(projectId: ProjectId): void {
    for (const key of this.#cache.keys()) {
      if (key.startsWith(`${projectId}\u0000`)) {
        this.#cache.delete(key);
      }
    }
  }

  /**
   * Invites an address to collaborate, or re-issues the invitation it already has.
   *
   * One row per (project, email), so inviting twice is idempotent and inviting a
   * revoked address again un-revokes it in place. The raw token is returned once
   * and never stored; only its hash is.
   *
   * @param args - The project, the owner inviting, the address and the role.
   * @returns The invitation, including the one-time token for its link.
   */
  public async invite(args: {
    projectId: ProjectId;
    ownerId: UserId;
    email: string;
    role: 'read' | 'write';
  }): Promise<{ email: string; role: 'read' | 'write'; token: string; expiresAt: string }> {
    const email = normalizeEmail(args.email);
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + invitationLifetime);
    const values = {
      projectId: args.projectId,
      email,
      role: args.role,
      tokenHash: hashToken(token),
      invitedBy: args.ownerId,
      expiresAt,
    };
    const { database } = this.databaseService;
    const accountId = await this.#accountFor(email);
    await database.transaction(async (transaction) => {
      await assertActiveProjectLocked(transaction, args.projectId, args.ownerId);
      await transaction
        .insert(projectInvitation)
        .values(values)
        .onConflictDoUpdate({
          target: [projectInvitation.projectId, projectInvitation.email],
          /* A re-invite is a fresh invitation: a new token, a new expiry, and the
             revocation and any previous acceptance cleared. */
          set: {
            role: args.role,
            tokenHash: values.tokenHash,
            invitedBy: args.ownerId,
            expiresAt,
            acceptedAt: null,
            acceptedBy: null,
            revokedAt: null,
          },
        });

      /* Re-inviting changes an existing membership's role atomically with the
         invitation, under the same project lock as acceptance and deletion. */
      if (accountId !== undefined) {
        await transaction
          .update(projectCollaborator)
          .set({ role: args.role })
          .where(and(eq(projectCollaborator.projectId, args.projectId), eq(projectCollaborator.userId, accountId)));
      }
    });

    this.invalidate(args.projectId);
    return { email, role: args.role, token, expiresAt: expiresAt.toISOString() };
  }

  /**
   * Binds an invitation to the authenticated account and grants its role.
   *
   * The account's email must be verified and must be the invited address: the
   * invitation is issued to an address, and only a proven holder of that address
   * may spend it. This is the rule `project_share_access` already applies to
   * private cloud links.
   *
   * @param token - The raw token from the invitation link.
   * @param userId - The authenticated account accepting.
   * @returns The project and the role now held.
   * @throws NotFoundException When the token is unknown, revoked or expired.
   * @throws ForbiddenException `INVITATION_EMAIL_UNVERIFIED` when the account holds no verified address, `INVITATION_EMAIL_MISMATCH` when its verified address is not the invited one.
   */
  public async accept(token: string, userId: UserId): Promise<{ projectId: ProjectId; role: 'read' | 'write' }> {
    const { database } = this.databaseService;
    const tokenHash = hashToken(token);
    // Resolve only the lock key here. Invitation validity and caller identity
    // must be read again after any competing revoke, re-invite or deletion.
    const [target] = await database
      .select({ projectId: projectInvitation.projectId })
      .from(projectInvitation)
      .where(eq(projectInvitation.tokenHash, tokenHash))
      .limit(1);
    if (target === undefined) {
      throw new NotFoundException({ code: 'INVITATION_NOT_FOUND', message: 'This invitation is no longer valid' });
    }

    const accepted = await database.transaction(async (transaction) => {
      await assertActiveProjectLocked(transaction, target.projectId, userId);
      const [invitation] = await transaction
        .select({
          projectId: projectInvitation.projectId,
          email: projectInvitation.email,
          role: projectInvitation.role,
          expiresAt: projectInvitation.expiresAt,
          revokedAt: projectInvitation.revokedAt,
        })
        .from(projectInvitation)
        .where(and(eq(projectInvitation.projectId, target.projectId), eq(projectInvitation.tokenHash, tokenHash)))
        .limit(1);
      if (invitation === undefined || invitation.revokedAt !== null || invitation.expiresAt.getTime() <= Date.now()) {
        throw new NotFoundException({ code: 'INVITATION_NOT_FOUND', message: 'This invitation is no longer valid' });
      }
      /* Re-validated on read (storage policy) before anything is written: an invitation stored under a project id in
         a format ID1 no longer accepts is answered as an unknown one, never a 500. */
      const projectId = projectIdSchema.safeParse(invitation.projectId);
      if (!projectId.success) {
        this.#logger.warn(
          { projectId: invitation.projectId },
          'An invitation’s stored project id does not parse; it is answered as unknown',
        );
        throw new NotFoundException({ code: 'INVITATION_NOT_FOUND', message: 'This invitation is no longer valid' });
      }

      const [viewer] = await transaction
        .select({ email: user.email, emailVerified: user.emailVerified })
        .from(user)
        .where(eq(user.id, userId))
        .limit(1);
      if (viewer === undefined || !viewer.emailVerified) {
        throw new ForbiddenException({
          code: 'INVITATION_EMAIL_UNVERIFIED',
          message: 'Verify your email address before accepting this invitation.',
        });
      }
      if (normalizeEmail(viewer.email) !== invitation.email) {
        throw new ForbiddenException({
          code: 'INVITATION_EMAIL_MISMATCH',
          message: 'This invitation was sent to a different email address.',
        });
      }

      const role = invitation.role === 'write' ? 'write' : 'read';
      await transaction
        .insert(projectCollaborator)
        .values({ projectId: invitation.projectId, userId, role })
        .onConflictDoUpdate({
          target: [projectCollaborator.projectId, projectCollaborator.userId],
          set: { role },
        });
      await transaction
        .update(projectInvitation)
        .set({ acceptedAt: new Date(), acceptedBy: userId })
        .where(and(eq(projectInvitation.projectId, invitation.projectId), eq(projectInvitation.tokenHash, tokenHash)));
      return { projectId: projectId.data, role } as const;
    });
    this.invalidate(accepted.projectId);
    return accepted;
  }

  /**
   * Changes the role an address holds, without touching its invitation token.
   *
   * A re-invite also updates a role, but it mints a new token and a new expiry,
   * which invalidates a link the invitee may still be holding. Changing a role
   * is not re-inviting, so it gets its own write: the invitation keeps its
   * token and only its `role` moves, and the membership — if the address has
   * accepted — moves with it. Either one alone is enough: a pending address
   * accepts at the new role, and an accepted one has it immediately.
   *
   * @param args - The project, the address and the role it should now hold.
   * @returns The address and its new role.
   * @throws NotFoundException When the address was never invited to this project.
   */
  public async setRole(args: {
    projectId: ProjectId;
    email: string;
    role: 'read' | 'write';
  }): Promise<{ email: string; role: 'read' | 'write' }> {
    const email = normalizeEmail(args.email);
    const { database } = this.databaseService;
    const accountId = await this.#accountFor(email);

    await database.transaction(async (transaction) => {
      await assertActiveProjectLocked(transaction, args.projectId);
      const [invitation] = await transaction
        .select({ email: projectInvitation.email })
        .from(projectInvitation)
        .where(and(eq(projectInvitation.projectId, args.projectId), eq(projectInvitation.email, email)))
        .limit(1);
      if (invitation === undefined) {
        throw new NotFoundException({ code: 'INVITATION_NOT_FOUND', message: 'This address has no invitation' });
      }
      await transaction
        .update(projectInvitation)
        .set({ role: args.role })
        .where(and(eq(projectInvitation.projectId, args.projectId), eq(projectInvitation.email, email)));
      if (accountId !== undefined) {
        await transaction
          .update(projectCollaborator)
          .set({ role: args.role })
          .where(and(eq(projectCollaborator.projectId, args.projectId), eq(projectCollaborator.userId, accountId)));
      }
    });
    this.invalidate(args.projectId);
    return { email, role: args.role };
  }

  /**
   * Revokes an address, whether it has accepted yet or not.
   *
   * The invitation is soft-revoked so that re-inviting the address un-revokes
   * the same row, and the membership it granted is deleted outright — a revoked
   * collaborator is a non-member, and a non-member is answered `404`.
   *
   * The membership is found by **address**, not by the invitation's
   * `accepted_by`: a re-invite clears that column, so keying on it left an
   * accepted-then-re-invited collaborator with access nothing could take away.
   * The address is the only key an owner has, and it is the key the invitation
   * is issued against.
   *
   * @param args - The project and the address to revoke.
   * @throws NotFoundException When the address was never invited to this project.
   */
  public async revoke(args: { projectId: ProjectId; email: string }): Promise<void> {
    const email = normalizeEmail(args.email);
    const { database } = this.databaseService;
    const accountId = await this.#accountFor(email);

    await database.transaction(async (transaction) => {
      await assertActiveProjectLocked(transaction, args.projectId);
      const [invitation] = await transaction
        .select({ email: projectInvitation.email })
        .from(projectInvitation)
        .where(and(eq(projectInvitation.projectId, args.projectId), eq(projectInvitation.email, email)))
        .limit(1);
      if (invitation === undefined) {
        throw new NotFoundException({ code: 'INVITATION_NOT_FOUND', message: 'This address has no invitation' });
      }
      await transaction
        .update(projectInvitation)
        .set({ revokedAt: new Date() })
        .where(and(eq(projectInvitation.projectId, args.projectId), eq(projectInvitation.email, email)));
      if (accountId !== undefined) {
        await transaction
          .delete(projectCollaborator)
          .where(and(eq(projectCollaborator.projectId, args.projectId), eq(projectCollaborator.userId, accountId)));
      }
    });
    this.invalidate(args.projectId);
  }

  /**
   * Every address this project has invited, with the state it is in.
   *
   * @param projectId - The project to list.
   * @returns The addresses, newest first, without their tokens.
   */
  public async list(projectId: ProjectId): Promise<readonly ProjectCollaboratorEntry[]> {
    const rows = await this.databaseService.database
      .select({
        email: projectInvitation.email,
        role: projectInvitation.role,
        acceptedAt: projectInvitation.acceptedAt,
        revokedAt: projectInvitation.revokedAt,
        expiresAt: projectInvitation.expiresAt,
      })
      .from(projectInvitation)
      .where(eq(projectInvitation.projectId, projectId))
      .orderBy(desc(projectInvitation.createdAt));
    return rows.map((row) => ({
      email: row.email,
      role: row.role === 'write' ? 'write' : 'read',
      status: row.revokedAt === null ? (row.acceptedAt === null ? 'pending' : 'accepted') : 'revoked',
      acceptedAt: row.acceptedAt?.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
    }));
  }

  /**
   * The project's member directory (Q2): the owner and every collaborator,
   * each with the name to show, plus the names of any other accounts the
   * caller names — a former member who pushed, for instance.
   *
   * Readable by any member: it carries account ids, names and roles, never
   * an email address, so it is safe beside a push record.
   *
   * @param projectId - The project.
   * @param alsoNamed - Further account ids to name, when they are not members.
   * @returns The owner first, then collaborators, then the further names.
   */
  public async directory(
    projectId: ProjectId,
    alsoNamed: readonly string[] = [],
  ): Promise<readonly ProjectMemberName[]> {
    const { database } = this.databaseService;
    const [owners, collaborators] = await Promise.all([
      database
        .select({ accountId: user.id, name: user.name })
        .from(project)
        .innerJoin(user, eq(user.id, project.ownerId))
        .where(eq(project.id, projectId))
        .limit(1),
      database
        .select({ accountId: projectCollaborator.userId, name: user.name, role: projectCollaborator.role })
        .from(projectCollaborator)
        .innerJoin(user, eq(user.id, projectCollaborator.userId))
        .where(eq(projectCollaborator.projectId, projectId))
        .orderBy(projectCollaborator.createdAt),
    ]);
    const members: ProjectMemberName[] = [
      ...owners.flatMap((row) => memberName(row, 'owner')),
      ...collaborators.flatMap((row) => (row.role === 'write' || row.role === 'read' ? memberName(row, row.role) : [])),
    ];
    const known = new Set<string>(members.map((member) => member.accountId));
    const missing = [...new Set(alsoNamed)].filter((accountId) => !known.has(accountId));
    if (missing.length === 0) {
      return members;
    }
    const others = await database
      .select({ accountId: user.id, name: user.name })
      .from(user)
      .where(inArray(user.id, missing));
    return [...members, ...others.flatMap((row) => memberName(row))];
  }

  /**
   * The account that holds a verified-or-not address, if any account does.
   *
   * An invitation is issued to an address, and the membership it grants belongs
   * to whichever account holds that address — so every write that has to reach
   * the membership from the address goes through here. `user.email` is unique
   * but not guaranteed lowercase, and the invitation's is lowercase by check
   * constraint, so the comparison is folded on the column.
   *
   * @param email - The already-normalized address.
   * @returns The account id, or `undefined` when no account holds the address.
   */
  async #accountFor(email: string): Promise<string | undefined> {
    const [row] = await this.databaseService.database
      .select({ id: user.id })
      .from(user)
      .where(sql`lower(${user.email}) = ${email}`)
      .limit(1);
    return row?.id;
  }

  /**
   * The caller's role on a project, from the cache when it is fresh enough.
   *
   * The cache holds the resolved role rather than one entry per (project, user,
   * need): the answer to every `need` is a comparison against that role, so one
   * entry answers all three and a revoke has one entry to drop, not three.
   *
   * **A miss is never cached.** Registration probes for a project id, inserts,
   * and authorizes immediately afterwards; caching "no such project" would
   * answer `404` for the row that call had just written and leave it without a
   * repository. A miss is also the cheap branch — one query that reads nothing —
   * so there is little to save and a correctness trap to avoid.
   *
   * The cache is **per process**. Each API replica keeps its own, so a
   * membership change can be up to the TTL stale on a replica that did not serve
   * the write. That is the bound D22 accepts; nothing here is a lock.
   *
   * @param projectId - The project being asked about.
   * @param userId - The caller.
   * @returns The access, or `undefined` when the caller has no relation to it.
   */
  async #resolve(projectId: ProjectId, userId: UserId): Promise<ProjectAccess | undefined> {
    const key = `${projectId}\u0000${userId}`;
    const cached = this.#cache.get(key);
    if (cached !== undefined && Date.now() - cached.at < authorizationCacheTtl) {
      return cached.access;
    }

    const access = await this.readAccess(this.databaseService.database, projectId, userId);

    /* Cleared whole rather than evicted one by one: entries live five seconds,
       so the map is already bounded by request rate and this only stops a burst
       growing it without limit. ponytail: a real eviction policy is warranted
       when measurement shows the clear costing anything. */
    if (access !== undefined) {
      if (this.#cache.size >= authorizationCacheCapacity) {
        this.#cache.clear();
      }
      this.#cache.set(key, { at: Date.now(), access });
    }
    return access;
  }
}
