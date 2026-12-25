/*
 * The id kinds of the Electron runtime bridge (TypeScript policy § 14). They cross Electron's IPC and the page's
 * messages, so each side parses what it receives.
 */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/** One lease of a runtime utility process, held by the page that asked for it. @public */
export type ElectronRuntimeHostId = Id<'ElectronRuntimeHostId'>;
/** Parses an {@link ElectronRuntimeHostId}. @public */
export const electronRuntimeHostIdSchema: IdSchema<ElectronRuntimeHostId> = idSchema(
  opaqueIdFormat({ noun: 'runtime host id', maxLength: 128, alphabet: 'any' }),
);

/** One request of a page for a runtime port; the relayed port or refusal names it. @public */
export type ElectronRuntimeRequestId = Id<'ElectronRuntimeRequestId'>;
/** Parses an {@link ElectronRuntimeRequestId}. @public */
export const electronRuntimeRequestIdSchema: IdSchema<ElectronRuntimeRequestId> = idSchema(
  opaqueIdFormat({ noun: 'runtime port request id', maxLength: 128, alphabet: 'any' }),
);
