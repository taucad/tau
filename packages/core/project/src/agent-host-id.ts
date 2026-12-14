/*
 * The agent host id kind (TypeScript policy § 14; branded ids ID2). An agent host is the place a chat's turn runs: the
 * daemon that served the page, the desktop app's in-process launcher, a daemon on this computer handed to one tab, or a
 * paired device. A chat's execution, a turn's admission, a run's history and an external agent's session name it, so
 * it is declared here, in the shared core the page's chat libraries and the agent host both depend on.
 * `@taucad/agent-host/wire` re-exports it.
 *
 * An agent host id is opaque: two are reserved (`origin`, `desktop`), a daemon on this computer is named by its loopback
 * origin (`loopback:http://127.0.0.1:4100`), and a paired device by the id `GET /v1/agents` lists, so the format bounds
 * the id rather than requiring a prefix.
 */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/**
 * One place a chat's turn runs: `origin`, `desktop`, a `loopback:` daemon or a paired device.
 *
 * @public
 */
export type AgentHostId = Id<'AgentHostId'>;

/**
 * An agent host id: any characters, 1 to 256 of them, the bound the agent host's admission has always held.
 *
 * @public
 */
export const agentHostIdSchema: IdSchema<AgentHostId> = idSchema(
  opaqueIdFormat({ noun: 'placement host id', maxLength: 256, alphabet: 'any' }),
);

/**
 * The daemon that served this page (rung 1, discovered same-origin at `/.well-known/tau-host`). It names a host only on
 * the device that chose it.
 *
 * @public
 */
export const originAgentHostId: AgentHostId = agentHostIdSchema.parse('origin');

/**
 * The desktop app's in-process launcher. It names a host only on the device that chose it.
 *
 * @public
 */
export const desktopAgentHostId: AgentHostId = agentHostIdSchema.parse('desktop');
