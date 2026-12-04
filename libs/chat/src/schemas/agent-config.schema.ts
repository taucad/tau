// oxlint-disable-next-line eslint-plugin-import/no-named-as-default -- standard zod default import
import z from 'zod';
import { kernelPreferences } from '@taucad/types/constants';
import { chatModes } from '#constants/chat-mode.constants.js';
import { personGoals, personLanguages } from '#constants/person.constants.js';
import { proseStyles } from '#constants/prose-style.constants.js';
import { reasoningLevels } from '#constants/model.constants.js';
import { toolModes, toolNames } from '#constants/tool.constants.js';
import { contextPayloadSchema } from '#schemas/context-payload.schema.js';
import { snapshotSchema } from '#schemas/metadata.schema.js';

/**
 * Per-request tool-choice for an agent profile.
 * Mirrors the metadata-side encoding (single mode literal *or* explicit tool whitelist).
 * @public
 */
export const toolChoiceSchema = z.union([z.enum(toolModes), z.array(z.enum(toolNames))]);

/**
 * Which host runs a Tau turn.
 *
 * Two literals are reserved: `origin` is the daemon that *served this page*
 * (rung 1, discovered same-origin at `/.well-known/tau-host`), and `desktop`
 * is the Electron services utility's in-process launcher. A host id prefixed
 * `loopback:` is a daemon on this computer handed to one tab (rung 5).
 * Anything else is a paired device id from `GET /v1/agents` (rung 2).
 *
 * Absent, `origin`, `desktop` and `loopback:` ids are **device-relative**: each
 * names a host only on the device that chose it. A turn's execution carries
 * whichever one the sending device placed it on. A persisted chat record
 * (`chat.json`), which syncs to every device, is different: it keeps only a
 * paired device id, and absent there means "local placement on whichever
 * device reads it" — the in-process launcher on Tau Desktop, the page's own
 * worker on the web. A device keeps its own non-default placement for a chat
 * outside the chat record. Records written before this rule may still carry
 * a device-relative id; they parse unchanged and read as absent.
 *
 * @public
 */
export type TauAgentHostId = 'origin' | 'desktop' | (string & {});

/**
 * Tau-owned LangGraph/model execution for one CAD turn.
 *
 * The same shape is a chat's persisted `activeExecution`, where it records the
 * chat's intent (model, effort and any paired-device placement) and never a
 * device-relative host; see {@link TauAgentHostId}.
 *
 * @public
 */
export const tauAgentExecutionSchema = z
  .object({
    kind: z.literal('tau'),
    model: z.string().min(1),
    /**
     * See {@link TauAgentHostId}. On a turn, absent is the sending page's own
     * worker; in a persisted chat record, absent is local placement on the
     * reading device, and only a paired device id is kept.
     */
    hostId: z.string().min(1).optional(),
    /**
     * The chat's chosen reasoning level. Absent means the model's catalog
     * default. It survives a model change and is clamped to the model's
     * offered levels where it is read, so a turn never admits one its
     * provider refuses and a detour through a smaller model does not lose it.
     */
    effort: z.enum(reasoningLevels).optional(),
  })
  .strict()
  .meta({ id: 'TauAgentExecution' });

/**
 * An external ACP agent (Claude Code, Codex) running on a Tau Host.
 *
 * `hostId` is **required**, unlike Tau's own execution: there is no browser
 * placement for an external agent — the adapter is a local process spawned by a
 * daemon, so a turn that names no host has nowhere to run.
 *
 * SP-4 proved ACP session modes are advisory against a CLI whose own config
 * disables approvals, so confinement is the host's filesystem placement — but
 * *which* placement is a user choice like any other turn's: the revision mode
 * rides `ChatExecutionTarget`, not the execution (V18).
 *
 * @public
 */
export const acpAgentExecutionSchema = z
  .object({
    kind: z.literal('acp'),
    /**
     * See {@link TauAgentHostId}; `origin`, `desktop`, or a paired device id.
     * Kept as written in a persisted chat record, device-relative or not: the
     * adapter is a process on that machine, so a device that cannot reach it
     * refuses the turn rather than moving the chat.
     */
    hostId: z.string().min(1),
    /** Registry agent id the daemon advertised, e.g. `claude` or `codex`. */
    agentId: z.string().min(1).max(64),
    /** Adapter-specific model id; absent takes the adapter's own default. */
    model: z.string().min(1).max(128).optional(),
    /** Exact ACP session configuration ids and values selected in the composer. */
    config: z.record(z.string().min(1), z.union([z.string(), z.boolean()])).optional(),
  })
  .strict()
  .meta({ id: 'AcpAgentExecution' });

/** Execution substrate for a CAD turn. This is deliberately separate from Tau's model-provider catalog. @public */
export const cadAgentExecutionSchema = z
  .discriminatedUnion('kind', [tauAgentExecutionSchema, acpAgentExecutionSchema])
  .meta({ id: 'CadAgentExecution' });

/**
 * What the person told setup about themselves, as Tau's own agent is told it: the goals they make and the languages
 * they read. The prompt renders it as background after the kernel guidance;
 * it never asks for a kernel. Only the app's own agent receives it: an external agent's context, the CLI and the MCP
 * plugin carry none.
 *
 * @public
 */
export const agentPersonSchema = z
  .strictObject({
    makes: z.array(z.enum(personGoals)).max(personGoals.length),
    reads: z.array(z.enum(personLanguages)).max(personLanguages.length),
  })
  .meta({ id: 'AgentPerson' });

/**
 * Per-request configuration for the CAD agent profile.
 *
 * This is the single source of truth for "what does the CAD agent need to know
 * about this turn" — execution substrate, kernel target, mode, tool whitelist, the
 * testing-tools flag, and the editor snapshot / client-assembled context payload.
 *
 * `snapshot` and `contextPayload` are truly optional: callers that omit them
 * get `undefined` server-side, and downstream consumers branch on presence with
 * a single `if (snapshot)` check. Encoding them as `.default({})` would force
 * the controller to recognise the "empty default" sentinel and collapse it back
 * to `undefined` — an ugly indirection that buys nothing the schema doesn't
 * already express.
 *
 * @public
 */
export const cadAgentConfigSchema = z
  .object({
    profile: z.literal('cad'),
    execution: cadAgentExecutionSchema,
    /**
     * The chat's kernel preference: `auto`, which lets the working agent choose under the routing rubric, or one
     * kernel (automatic kernel selection blueprint D2). The owner and the host profile ride the snapshot's `kernel`
     * object, so preference and facts are frozen with the turn.
     */
    kernel: z.enum(kernelPreferences),
    mode: z.enum(chatModes),
    toolChoice: toolChoiceSchema,
    testingEnabled: z.boolean(),
    snapshot: snapshotSchema.optional(),
    contextPayload: contextPayloadSchema.optional(),
    /** Absent when the person has said nothing the agent can use, has turned the switch off, or the surface is off. */
    person: agentPersonSchema.optional(),
    /**
     * How the agent writes the text the person reads. Absent is `standard`, today's prompt; `human` while the
     * `human-prose` feature flag is on for the person. Tau's own agent reads it in its system prompt, an external
     * agent in the reply-style block the host sends once per vendor session.
     */
    proseStyle: z.enum(proseStyles).optional(),
  })
  .strict()
  .meta({ id: 'CadAgentConfig' });

/**
 * Per-request configuration for the project-name generator profile.
 * The handler is fully parameter-free — it takes a single user message and
 * emits a generated project name. No knobs at the caller level.
 * @public
 */
export const projectNameAgentConfigSchema = z
  .object({
    profile: z.literal('project_name'),
  })
  .meta({ id: 'ProjectNameAgentConfig' });

/**
 * Per-request configuration for the commit-name generator profile.
 * Same shape as `project_name` — fully parameter-free.
 * @public
 */
export const commitNameAgentConfigSchema = z
  .object({
    profile: z.literal('commit_name'),
  })
  .meta({ id: 'CommitNameAgentConfig' });

/**
 * Discriminated union of every supported agent profile.
 * The `profile` field disambiguates which variant the handler should run.
 *
 * Adding a new profile is a strict three-step contract change:
 * 1. Add a new `xxxAgentConfigSchema` here.
 * 2. Add it as a branch of this union.
 * 3. Add a handler case in the API controller's `switch(body.agent.profile)`.
 *
 * @public
 */
export const agentConfigSchema = z
  .discriminatedUnion('profile', [cadAgentConfigSchema, projectNameAgentConfigSchema, commitNameAgentConfigSchema])
  .meta({ id: 'AgentConfig' });

/** Parsed (server-side) shape of the CAD agent config. @public */
export type CadAgentConfig = z.infer<typeof cadAgentConfigSchema>;

/**
 * Wire (input) shape of the CAD agent config. Identical to the parsed shape
 * because no field carries a `.default(...)` — `snapshot` / `contextPayload`
 * are optional both on the wire and after parsing.
 * @public
 */
export type CadAgentConfigInput = z.input<typeof cadAgentConfigSchema>;

/** What the agent is told about the person. @public */
export type AgentPerson = z.infer<typeof agentPersonSchema>;

/** Parsed execution-substrate selection for a CAD turn. @public */
export type CadAgentExecution = z.infer<typeof cadAgentExecutionSchema>;

/** Tau-owned execution selection. @public */
export type TauAgentExecution = z.infer<typeof tauAgentExecutionSchema>;

/** External ACP agent execution selection. @public */
export type AcpAgentExecution = z.infer<typeof acpAgentExecutionSchema>;

/** Parsed shape of the project-name agent config. @public */
export type ProjectNameAgentConfig = z.infer<typeof projectNameAgentConfigSchema>;

/** Wire shape of the project-name agent config. @public */
export type ProjectNameAgentConfigInput = z.input<typeof projectNameAgentConfigSchema>;

/** Parsed shape of the commit-name agent config. @public */
export type CommitNameAgentConfig = z.infer<typeof commitNameAgentConfigSchema>;

/** Wire shape of the commit-name agent config. @public */
export type CommitNameAgentConfigInput = z.input<typeof commitNameAgentConfigSchema>;

/** Parsed (server-side) shape of the discriminated agent config union. @public */
export type AgentConfig = z.infer<typeof agentConfigSchema>;

/** Wire (input) shape of the discriminated agent config union. @public */
export type AgentConfigInput = z.input<typeof agentConfigSchema>;
