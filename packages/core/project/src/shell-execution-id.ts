/*
 * The shell execution id kind (TypeScript policy § 14; branded ids ID9). A contained shell provider mints one when it
 * prepares an execution, before any process exists, and names the execution's durable custody record by it. The host
 * hands it to the revisions engine, which records it in the run's turn lease so a checkout is never retired before the
 * execution's cleanup is confirmed (I7). Declared here because the host and the revisions engine both name it, and the
 * revisions engine depends on neither the host nor the shell libraries. The sandbox and the shell service import no
 * kind (shell split graph), so the host parses the id where the shell service hands it over.
 *
 * Every provider has minted a v4 UUID since custody began (2026-10-30), and the custody records already refuse any
 * other shape. A turn lease read its execution ids as any non-empty text, so a lease keeps reading one that is not a
 * UUID as a {@link LegacyShellExecutionId}; no build is known to have written one.
 */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/**
 * One prepared shell execution: an agent's command or a Terminal session, from its custody record to its release.
 *
 * @public
 */
export type ShellExecutionId = Id<'ShellExecutionId'>;

/**
 * A shell execution id: a UUID, exactly the set `z.uuid()` admits, which every custody record has been read with
 * (versions 1 to 8 in either case, the nil UUID, and the max UUID in lower case only).
 *
 * @public
 */
export const shellExecutionIdSchema: IdSchema<ShellExecutionId> = idSchema(
  opaqueIdFormat({ noun: 'shell execution id', maxLength: 36, alphabet: 'any' }).regex(
    /^(?:[\dA-Fa-f]{8}-[\dA-Fa-f]{4}-[1-8][\dA-Fa-f]{3}-[89ABab][\dA-Fa-f]{3}-[\dA-Fa-f]{12}|0{8}-0{4}-0{4}-0{4}-0{12}|f{8}-f{4}-f{4}-f{4}-f{12})$/u,
    'Expected a shell execution id: a UUID.',
  ),
);

/**
 * An execution a turn lease holds under a name that is not a UUID: the lease's earlier rule, any non-empty text. Read
 * so that such a lease still reads and its hold can still be released; no provider prepares one.
 *
 * @public
 */
export type LegacyShellExecutionId = Id<'LegacyShellExecutionId'>;

/**
 * A legacy shell execution id: any characters, 1 to 8192 of them. The bound is beyond any id a provider mints and any
 * lease record a host has written.
 *
 * @public
 */
export const legacyShellExecutionIdSchema: IdSchema<LegacyShellExecutionId> = idSchema(
  opaqueIdFormat({ noun: 'legacy shell execution id', maxLength: 8192, alphabet: 'any' }),
);

/**
 * The execution a turn lease holds: a shell execution id, or a {@link LegacyShellExecutionId}.
 *
 * @public
 */
export type LeasedShellExecutionName = ShellExecutionId | LegacyShellExecutionId;

/**
 * Read an execution a turn lease holds: as a shell execution id when it is one, otherwise as a legacy one.
 *
 * @param value - The stored value.
 * @returns The execution's name, or `undefined` when the value is not text, is empty or is longer than 8192 characters.
 * @public
 */
export const parseLeasedShellExecutionName = (value: unknown): LeasedShellExecutionName | undefined => {
  const execution = shellExecutionIdSchema.safeParse(value);
  if (execution.success) {
    return execution.data;
  }
  const legacy = legacyShellExecutionIdSchema.safeParse(value);
  return legacy.success ? legacy.data : undefined;
};
