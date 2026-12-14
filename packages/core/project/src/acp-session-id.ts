/*
 * The ACP session id kind (TypeScript policy § 14; branded ids ID2). An external agent (Claude Code, Codex, Grok) mints
 * a session id when Tau opens a session with it over the Agent Client Protocol; Tau records it in the chat's history
 * and in the session's presentation row, and resumes the session by it on a later turn. Declared here, beside the agent
 * host id kind, because the page's chat libraries name it in a message's data parts and cannot depend on the host.
 *
 * The id is opaque: the agent chooses its shape. An ACP frame keeps the protocol's own `sessionId: string`; the id is
 * parsed where Tau maps it into its own shapes.
 */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/**
 * One session an external agent opened over ACP: the id its `session/new` answer gave.
 *
 * @public
 */
export type AcpSessionId = Id<'AcpSessionId'>;

/**
 * An ACP session id: any characters, 1 to 1024 of them. Agents mint UUIDs or short opaque tokens; the bound refuses
 * only garbage.
 *
 * @public
 */
export const acpSessionIdSchema: IdSchema<AcpSessionId> = idSchema(
  opaqueIdFormat({ noun: 'vendor ACP session id', maxLength: 1024, alphabet: 'any' }),
);
