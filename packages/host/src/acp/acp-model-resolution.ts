/**
 * Which model a turn runs on, decided against the session's own list (R8, R9 of
 * `docs/research/claude-agent-permissions-and-model-resolution.md`; `AcpTurnConfig.tla`).
 *
 * Three rules, each an invariant of the formal model:
 *
 * - **Exact ids only** (`NoLaneSwap`). A chat that asked for `fable[1m]` runs on
 *   `fable[1m]` or does not run: never on `fable`, which is the same family in a
 *   different context lane. The adapter's own fuzzy resolution is never relied on,
 *   because a value Tau sends is always one the session lists.
 * - **A short list is not proof of withdrawal** (`NoFalseRefusal`). Claude Code can
 *   list only its unversioned aliases on a boot under load. When the wanted id is
 *   missing from this session's list but Tau has seen it listed before (discovery,
 *   an earlier child of the chat, or the model the chat last ran on), the session is
 *   reopened a bounded number of times ({@link maxModelReopens}) before the turn is
 *   refused with the existing `EXTERNAL_AGENT_MODEL_UNAVAILABLE`.
 * - **Read back, never assumed** (`PromptUnderDecision`). Once the model has been
 *   set this turn, the session's reported model must equal the wanted id, or the
 *   turn is refused before it prompts.
 *
 * Pure and total: the machine (`acp-session.machine.ts`) owns the effects.
 */

import type { SessionConfigOption } from '@agentclientprotocol/sdk';

import type { JsonObject } from '@taucad/agent-host';

import { modelChoice } from '#acp/session.js';

/** The most times one turn reopens its session because the model it wants is missing from a short list. */
export const maxModelReopens = 2;

/** The record field that keeps every model id the chat's sessions have listed (R8's known set). */
export const knownModelsField = 'knownModels';

/** The code a refused model carries, as the chat's error card reads it. */
export const modelUnavailableCode = 'EXTERNAL_AGENT_MODEL_UNAVAILABLE';

/** A refusal, JSON-safe. */
export type ModelRefusal = { readonly code: string; readonly message: string };

/** What the turn does next about its model. */
export type ModelStep =
  /** The session already runs the wanted model: go on to the mode. */
  | { readonly kind: 'ready' }
  /** Set the model option to the wanted id (offered, exact). */
  | { readonly kind: 'set'; readonly configId: string; readonly value: string }
  /** The id is missing but known: close and resume the session for a fresh list. */
  | { readonly kind: 'reopen' }
  /** The turn does not run. */
  | { readonly kind: 'refuse'; readonly failure: ModelRefusal };

/**
 * The model ids a session's options list, in the agent's order.
 *
 * @param options - The session's configuration options.
 * @returns Its model ids; empty when it has no model option.
 */
export const listedModelsOf = (options: readonly SessionConfigOption[] | undefined): readonly string[] =>
  modelChoice(options)?.values ?? [];

/**
 * Every model id Tau has evidence the agent offers this chat: the host's discovery,
 * the chat's record (its known set and the model it last ran on), and this child's list.
 *
 * @param sources - Where ids come from; each may be absent.
 * @param sources.discovered - Ids the host's discovery listed for this agent.
 * @param sources.record - The chat's ACP session record.
 * @param sources.listed - Ids this child's sessions have listed.
 * @returns The union, in first-seen order, without duplicates.
 */
export const knownModelsOf = ({
  discovered,
  record,
  listed,
}: {
  readonly discovered?: readonly string[] | undefined;
  readonly record?: JsonObject | undefined;
  readonly listed?: readonly string[] | undefined;
}): readonly string[] => {
  const recorded = record?.[knownModelsField];
  const ran = record?.['model'];
  return [
    ...new Set([
      ...(discovered ?? []),
      ...(Array.isArray(recorded) ? recorded.filter((id): id is string => typeof id === 'string') : []),
      ...(typeof ran === 'string' ? [ran] : []),
      ...(listed ?? []),
    ]),
  ];
};

/**
 * The next model step of a turn.
 *
 * @param input - What the turn wants and what the session says.
 * @param input.agentId - The agent, named in a refusal.
 * @param input.wanted - The model id the chat asked for.
 * @param input.options - The session's configuration options now.
 * @param input.attempted - Whether the model option was already set this turn (so a mismatch is a refusal, not a retry).
 * @param input.known - Ids Tau has seen the agent list ({@link knownModelsOf}).
 * @param input.reopens - Reopens this turn has already made.
 * @param input.canReopen - Whether the agent can close and resume a session.
 * @returns The step: ready, set, reopen or refuse.
 */
export const modelStepOf = ({
  agentId,
  wanted,
  options,
  attempted,
  known,
  reopens,
  canReopen,
}: {
  readonly agentId: string;
  readonly wanted: string;
  readonly options: readonly SessionConfigOption[] | undefined;
  readonly attempted: boolean;
  readonly known: readonly string[];
  readonly reopens: number;
  readonly canReopen: boolean;
}): ModelStep => {
  const choice = modelChoice(options);
  const listed = choice?.values ?? [];
  if (!listed.includes(wanted)) {
    if (known.includes(wanted) && canReopen && reopens < maxModelReopens) {
      return { kind: 'reopen' };
    }
    const offers = listed.join(', ') || 'none';
    const retried =
      reopens > 0
        ? ` Tau reopened the session ${String(reopens)} time${reopens === 1 ? '' : 's'} for a full list.`
        : '';
    return {
      kind: 'refuse',
      failure: {
        code: modelUnavailableCode,
        message: `${agentId} does not offer the model "${wanted}". It offers: ${offers}.${retried}`,
      },
    };
  }
  if (choice?.currentValue === wanted) {
    return { kind: 'ready' };
  }
  if (attempted) {
    /* R9: the set was answered but the session runs something else; prompting would bill another model. */
    return {
      kind: 'refuse',
      failure: {
        code: modelUnavailableCode,
        message: `${agentId} was asked to run the model "${wanted}" but reports "${String(choice?.currentValue ?? 'none')}", so this turn was not sent.`,
      },
    };
  }
  return { kind: 'set', configId: choice?.configId ?? 'model', value: wanted };
};
