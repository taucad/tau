/*
 * The ids the page and its resident agent-host worker name each other by. The page mints all three, both ends are one
 * build, and none is stored.
 */
import { generatePrefixedId, idPrefix, idSchema, opaqueIdFormat, prefixedIdFormat, randomUuid } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/**
 * One connection of the page to the agent-host worker: the page mints a fresh one each time it boots the worker, and
 * the worker's control channel is keyed by it.
 */
export type AgentHostSessionId = Id<'AgentHostSessionId'>;

/** An agent-host session id: `ahs_` and 21 letters or digits. */
export const agentHostSessionIdSchema: IdSchema<AgentHostSessionId> = idSchema(
  prefixedIdFormat({ prefix: idPrefix.agentHostSession, noun: 'agent-host session id' }),
);

/**
 * Mint an agent-host session id.
 *
 * @returns A fresh `ahs_` id.
 */
export const generateAgentHostSessionId = (): AgentHostSessionId =>
  agentHostSessionIdSchema.parse(generatePrefixedId(idPrefix.agentHostSession));

/** What the page's agent-host ids look like when they are not prefixed: 1 to 128 characters. */
const agentHostWireIdFormat = opaqueIdFormat({ noun: 'agent-host id', maxLength: 128 });

/**
 * One incarnation of a project's host in the worker: a later `provide` for the project replaces it, and a `release` or
 * `rebridge` that names an older one changes nothing. It names no computer, unlike an `AgentHostId`.
 */
export type ProjectHostId = Id<'ProjectHostId'>;

/** Parses a {@link ProjectHostId}. */
export const projectHostIdSchema: IdSchema<ProjectHostId> = idSchema(agentHostWireIdFormat);

/**
 * Mint the id of a new project host.
 *
 * @returns A fresh UUID.
 */
export const generateProjectHostId = (): ProjectHostId => projectHostIdSchema.parse(randomUuid());

/** One loaded page, as its worker tells it from the origin's other tabs. An `AgentWorkerId` is made from it. */
export type AgentPageId = Id<'AgentPageId'>;

/** Parses an {@link AgentPageId}. */
export const agentPageIdSchema: IdSchema<AgentPageId> = idSchema(agentHostWireIdFormat);

/**
 * Mint this page's id.
 *
 * @returns A fresh UUID.
 */
export const generateAgentPageId = (): AgentPageId => agentPageIdSchema.parse(randomUuid());
