/*
 * The id kinds of a host's own services (TypeScript policy § 14): its admission authority, its manifest, and the jobs
 * and machines facets that authority admits. A trusted host executable chooses each value, so the kinds share one
 * bounded opaque format, the one host admission has always held: 1 to 256 well-formed characters.
 */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

const hostIdFormat = opaqueIdFormat({ noun: 'host id', maxLength: 256, alphabet: 'any' }).refine((value) =>
  value.isWellFormed(),
);

/** The host instance that serves the jobs and machines routes. It is not the place a chat's turn runs. @public */
export type HostInstanceId = Id<'HostInstanceId'>;
/** Parses a {@link HostInstanceId}. @public */
export const hostInstanceIdSchema: IdSchema<HostInstanceId> = idSchema(hostIdFormat);

/** The store or repository authority a host admits a session to. @public */
export type HostAuthorityId = Id<'HostAuthorityId'>;
/** Parses a {@link HostAuthorityId}. @public */
export const hostAuthorityIdSchema: IdSchema<HostAuthorityId> = idSchema(hostIdFormat);

/** The scope within an authority a session is admitted to. It is not a person's connected folder. @public */
export type HostWorkspaceId = Id<'HostWorkspaceId'>;
/** Parses a {@link HostWorkspaceId}. @public */
export const hostWorkspaceIdSchema: IdSchema<HostWorkspaceId> = idSchema(hostIdFormat);

/** Who a host session acts for: a person's account or an agent, as the trusted host names them. @public */
export type HostActorId = Id<'HostActorId'>;
/** Parses a {@link HostActorId}. @public */
export const hostActorIdSchema: IdSchema<HostActorId> = idSchema(hostIdFormat);

/** One job on a host's jobs route, qualified by its host. @public */
export type HostJobId = Id<'HostJobId'>;
/** Parses a {@link HostJobId}. @public */
export const hostJobIdSchema: IdSchema<HostJobId> = idSchema(hostIdFormat);

/** One fenced attempt at a host job. @public */
export type HostJobAttemptId = Id<'HostJobAttemptId'>;
/** Parses a {@link HostJobAttemptId}. @public */
export const hostJobAttemptIdSchema: IdSchema<HostJobAttemptId> = idSchema(hostIdFormat);

/** One command sent to a host job, applied under its provider's replay policy. @public */
export type HostJobCommandId = Id<'HostJobCommandId'>;
/** Parses a {@link HostJobCommandId}. @public */
export const hostJobCommandIdSchema: IdSchema<HostJobCommandId> = idSchema(hostIdFormat);
