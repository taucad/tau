/*
 * The id kinds of Tau Desktop's own IPC (TypeScript policy § 14): what its main process, its services host and the page
 * name to each other. Each is minted for one process's lifetime and none is stored. They share the bound the terminal
 * wire has always held.
 */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

const desktopIdFormat = opaqueIdFormat({ noun: 'desktop id', maxLength: 128, alphabet: 'any' });

/** One question main asks the permission store in the services host. @public */
export type PermissionRequestId = Id<'PermissionRequestId'>;

/** Parses a {@link PermissionRequestId}: 1 to 128 characters. @public */
export const permissionRequestIdSchema: IdSchema<PermissionRequestId> = idSchema(desktopIdFormat);

/** One attempt to quit the app: the services host holds machine and terminal starts for it. @public */
export type QuitAttemptId = Id<'QuitAttemptId'>;

/** Parses a {@link QuitAttemptId}: 1 to 128 characters. @public */
export const quitAttemptIdSchema: IdSchema<QuitAttemptId> = idSchema(desktopIdFormat);

/** One terminal session, minted by the services host. @public */
export type TerminalSessionId = Id<'TerminalSessionId'>;

/** Parses a {@link TerminalSessionId}: 1 to 128 characters. @public */
export const terminalSessionIdSchema: IdSchema<TerminalSessionId> = idSchema(desktopIdFormat);

/** One request for more access that a terminal session made; the person's decision names it. @public */
export type TerminalAccessRequestId = Id<'TerminalAccessRequestId'>;

/** Parses a {@link TerminalAccessRequestId}: 1 to 128 characters. @public */
export const terminalAccessRequestIdSchema: IdSchema<TerminalAccessRequestId> = idSchema(desktopIdFormat);

/** One request the page makes of main for a services port; main's answer names it. @public */
export type ServicesPortRequestId = Id<'ServicesPortRequestId'>;

/** Parses a {@link ServicesPortRequestId}: 1 to 128 characters. @public */
export const servicesPortRequestIdSchema: IdSchema<ServicesPortRequestId> = idSchema(desktopIdFormat);

/** One question main asks the services host about its machines or terminals; the host's answer names it. @public */
export type ServicesQuestionId = Id<'ServicesQuestionId'>;

/** Parses a {@link ServicesQuestionId}: 1 to 128 characters. @public */
export const servicesQuestionIdSchema: IdSchema<ServicesQuestionId> = idSchema(desktopIdFormat);

/** One page session's hold on a project's agent host, which keeps the host running until it is released. @public */
export type AgentHostHoldId = Id<'AgentHostHoldId'>;

/** Parses an {@link AgentHostHoldId}: 1 to 256 characters, the bound main has always held. @public */
export const agentHostHoldIdSchema: IdSchema<AgentHostHoldId> = idSchema(
  opaqueIdFormat({ noun: 'desktop id', maxLength: 256, alphabet: 'any' }),
);
