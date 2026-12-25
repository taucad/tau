/*
 * The id kinds a Tau host mints for its own wires (TypeScript policy § 14; branded ids GI3): the requests it passes to
 * its native-worker daemon, to an external agent's process and between a desktop's processes. Each is a correlation
 * token: the side that mints one finds its answer by it, and nothing stores one. They share one format, so only the kind
 * keeps them apart.
 */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

const hostTokenFormat = opaqueIdFormat({ noun: 'host request id', maxLength: 1024, alphabet: 'any' });

/**
 * One release or shutdown a composition asks a project host for; its `released` answer names it. A desktop's main process
 * mints a release's and hears the answer from the process that runs the host.
 *
 * @public
 */
export type HostReleaseId = Id<'HostReleaseId'>;

/**
 * A host release id: any characters, 1 to 1024 of them.
 *
 * @public
 */
export const hostReleaseIdSchema: IdSchema<HostReleaseId> = idSchema(hostTokenFormat);

/**
 * One request of the host's external-agent sessions: a turn lent to an agent's session, a chat's close or a model probe.
 * A lent turn's id travels to Grok as its prompt id, and Grok names it on that prompt's notifications.
 *
 * @internal
 */
export type AcpRequestId = Id<'AcpRequestId'>;

/**
 * An ACP request id: any characters, 1 to 1024 of them.
 *
 * @internal
 */
export const acpRequestIdSchema: IdSchema<AcpRequestId> = idSchema(hostTokenFormat);

/**
 * One request a runtime child sends its daemon over process messages: a launch, whose worker the later frames name by it,
 * a closure's inspection or a runtime's check.
 *
 * @internal
 */
export type RuntimeChildRequestId = Id<'RuntimeChildRequestId'>;

/**
 * A runtime child request id: any characters, 1 to 1024 of them.
 *
 * @internal
 */
export const runtimeChildRequestIdSchema: IdSchema<RuntimeChildRequestId> = idSchema(hostTokenFormat);
