import type { AcpAgentExecution, CadAgentExecution, TauAgentExecution } from '@taucad/chat';
import { cadAgentExecutionSchema } from '@taucad/chat/schemas';
import type { AgentHostId } from '@taucad/project-core/agent-host-id';
import type { ModelRouteId } from '@taucad/project-core/model-route-id';

/**
 * Which execution a new chat starts on, and whether a Tau model can start at all.
 *
 * The Lean model `apps/libs/chat-ui/specs/lean/NewChatExecution.lean` specifies both functions and proves the continuity
 * properties; `new-chat-execution.differential.test.ts` checks this file against its goldens.
 */

/** The model catalog as the API last answered it: still asking, failed or empty, or a list of rows. */
export type ModelCatalog =
  | Readonly<{ status: 'loading' }>
  | Readonly<{ status: 'unavailable' }>
  | Readonly<{
      status: 'loaded';
      models: ReadonlyArray<Readonly<{ id: string; recommended?: boolean; default?: boolean }>>;
    }>;

/** Why a Tau model can or cannot start: the reason the picker shows and admission refuses with. */
export type TauModelReadiness = 'ready' | 'checking' | 'catalog-unavailable' | 'not-offered';

/**
 * Whether the catalog backs a Tau model. A Tau turn needs its catalog row (the provider wire), so a model the
 * catalog cannot name cannot run; an empty answer is as unusable as a failed one.
 *
 * @param modelId - The Tau model, or `undefined` when none is chosen.
 * @param catalog - The catalog state.
 * @returns The readiness.
 */
export const tauModelReadiness = (modelId: ModelRouteId | undefined, catalog: ModelCatalog): TauModelReadiness => {
  if (catalog.status === 'loading') {
    return 'checking';
  }
  if (catalog.status === 'unavailable' || catalog.models.length === 0) {
    return 'catalog-unavailable';
  }
  return catalog.models.some((model) => model.id === modelId) ? 'ready' : 'not-offered';
};

/**
 * Why a Tau model cannot start, in words the person can act on: the picker shows it before send, and admission
 * refuses with it.
 *
 * @param modelId - The Tau model, or `undefined` when none is chosen.
 * @param readiness - What the catalog says about it.
 * @returns The reason, or `undefined` while it can start or the catalog is still answering.
 */
export const tauModelRefusal = (modelId: ModelRouteId | undefined, readiness: TauModelReadiness): string | undefined =>
  readiness === 'not-offered' && modelId === undefined
    ? 'No Tau model is chosen yet. Pick a model.'
    : readiness === 'not-offered'
      ? `${modelId} is no longer offered. Pick a different model.`
      : readiness === 'catalog-unavailable'
        ? "Tau can't reach its model list, so it can't start a Tau model. Check your connection, or pick another agent."
        : undefined;

/**
 * The model ids an external agent lists now, by host and agent: `undefined` (or empty) when nothing authoritative is
 * known, such as before discovery answers or after its model probe failed.
 */
export type AgentModelLists = (hostId: AgentHostId, agentId: string) => readonly string[] | undefined;

/**
 * An external agent's execution with no model of its own: the agent's default. Everything else the person chose
 * (host, agent, configuration) is kept.
 *
 * @param execution - The external agent's execution.
 * @returns The execution without `model`.
 */
export const withAgentDefaultModel = (execution: AcpAgentExecution): AcpAgentExecution => {
  const { model: _model, ...rest } = execution;
  return rest;
};

/**
 * An inherited external-agent model the agent no longer lists moves to the agent's default (R10): a stale id would
 * fail every turn of every chat that inherited it. Only a non-empty list is evidence; an unknown or empty one keeps
 * the id, because the host judges availability and a failed probe proves nothing.
 *
 * @param execution - The external agent's execution.
 * @param agentModels - What each agent lists now.
 * @returns The execution, healed to the default model when its model is not listed.
 */
export const healAcpModel = (
  execution: AcpAgentExecution,
  agentModels: AgentModelLists | undefined,
): AcpAgentExecution => {
  if (execution.model === undefined) {
    return execution;
  }
  const listed = agentModels?.(execution.hostId, execution.agentId);
  return listed === undefined || listed.length === 0 || listed.includes(execution.model)
    ? execution
    : withAgentDefaultModel(execution);
};

/**
 * The execution a new chat starts on: the last one used, of any kind.
 *
 * An external agent keeps the person's choices, except a model that agent no longer lists, which moves to the
 * agent's default ({@link healAcpModel}). A Tau model the loaded catalog no longer offers moves to the recommended
 * model, keeping host and level; without a usable catalog nothing is rewritten and {@link tauModelReadiness} says why
 * it cannot start.
 *
 * @param input - The last execution used, the last Tau choice (when nothing else was remembered), the catalog and
 *   what each external agent lists now.
 * @returns The new chat's execution.
 */
export const resolveNewChatExecution = (input: {
  readonly last: CadAgentExecution | undefined;
  readonly lastTau: TauAgentExecution;
  readonly catalog: ModelCatalog;
  readonly agentModels?: AgentModelLists | undefined;
}): CadAgentExecution => {
  const base = input.last ?? input.lastTau;
  if (base.kind === 'acp') {
    return healAcpModel(base, input.agentModels);
  }
  if (input.catalog.status !== 'loaded') {
    return base;
  }
  const { models } = input.catalog;
  const fallback = models.find((model) => model.recommended === true) ?? models[0];
  return fallback === undefined || models.some((model) => model.id === base.model)
    ? base
    : { ...base, model: fallback.id };
};

/**
 * The version of the device's remembered execution. Version 2 holds only what the person picked (R5); a bare
 * execution, written before it, may carry a permission mode the composer copied from a session, whose provenance is
 * unknowable.
 */
export const storedExecutionVersion = 2;

/** The device's remembered execution as the cookie holds it. */
export type StoredExecution = Readonly<{ version: typeof storedExecutionVersion; execution: CadAgentExecution }>;

/**
 * The cookie value that remembers an execution.
 *
 * @param execution - The execution the person chose or ran on, holding only their picks.
 * @returns The versioned value.
 */
export const storedExecutionOf = (execution: CadAgentExecution): StoredExecution => ({
  version: storedExecutionVersion,
  execution,
});

/** The ACP configuration id of the permission mode, as the contract with the host names it. */
const modeConfigId = 'mode';

/**
 * An external agent's execution without its permission mode: a stored execution from before R5 may hold a mode the
 * person never chose, so it is dropped once and the chat returns to Tau's default mode.
 *
 * @param execution - The stored execution.
 * @returns The execution without `config.mode`, and without `config` when nothing else remains.
 */
export const withoutUnprovenMode = (execution: CadAgentExecution): CadAgentExecution => {
  if (execution.kind !== 'acp' || execution.config === undefined || !Object.hasOwn(execution.config, modeConfigId)) {
    return execution;
  }
  const { [modeConfigId]: _mode, ...config } = execution.config;
  const { config: _config, ...rest } = execution;
  return Object.keys(config).length === 0 ? rest : { ...rest, config };
};

/**
 * The device's remembered execution, from the cookie. It is untrusted: one that fails the wire schema would fail the
 * turn. A bare execution is the pre-R5 format and loses its mode once (the next write stores version 2).
 *
 * @param value - The cookie's parsed value.
 * @returns The execution, or `undefined` when nothing usable is stored.
 */
export const readStoredExecution = (value: unknown): CadAgentExecution | undefined => {
  const isVersioned =
    typeof value === 'object' &&
    value !== null &&
    'version' in value &&
    value.version === storedExecutionVersion &&
    'execution' in value;
  const parsed = cadAgentExecutionSchema.safeParse(isVersioned ? value.execution : value);
  if (!parsed.success) {
    return undefined;
  }
  return isVersioned ? parsed.data : withoutUnprovenMode(parsed.data);
};
