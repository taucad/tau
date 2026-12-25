/*
 * The id kinds of the machine family (TypeScript policy § 14). A machine host, its clients and its providers exchange
 * these over the machines channel, and the host keeps them in its store: `machine.json`, the operation journal, jobs
 * and preparations.
 *
 * Every machine id is opaque: a person's name gives a machine its slug, a client or an agent's tool call chooses a job
 * or operation id, and a provider reports its machine's own ids. So the kinds share one format, the one the channel and
 * the store have always held: 1 to 256 well-formed characters. The brand keeps them apart.
 */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';
import { randomUuid } from '@taucad/utils/id';

const machineIdFormat = opaqueIdFormat({ noun: 'machine id', maxLength: 256, alphabet: 'any' }).refine((value) =>
  value.isWellFormed(),
);

/** One bound machine in this computer's store: the slug of its name, and its directory there. @public */
export type MachineId = Id<'MachineId'>;
/** Parses a {@link MachineId}. @public */
export const machineIdSchema: IdSchema<MachineId> = idSchema(machineIdFormat);

/**
 * The physical machine a provider reached, as the machine identifies itself (a serial number). It survives a rename and
 * a new binding; with the provider's id it tells two machines apart.
 * @public
 */
export type MachinePhysicalId = Id<'MachinePhysicalId'>;
/** Parses a {@link MachinePhysicalId}. @public */
export const machinePhysicalIdSchema: IdSchema<MachinePhysicalId> = idSchema(machineIdFormat);

/** One machine a provider's discovery reported, while it is a candidate for binding. @public */
export type MachineCandidateId = Id<'MachineCandidateId'>;
/** Parses a {@link MachineCandidateId}. @public */
export const machineCandidateIdSchema: IdSchema<MachineCandidateId> = idSchema(machineIdFormat);

/** One binding that waits for a person at the host to finish it. @public */
export type MachineCeremonyId = Id<'MachineCeremonyId'>;
/** Parses a {@link MachineCeremonyId}. @public */
export const machineCeremonyIdSchema: IdSchema<MachineCeremonyId> = idSchema(machineIdFormat);

/**
 * One physical effect: an action, a stop, a hold, a transfer or a start. The caller keeps it across reconnects, and the
 * host applies it at most once. A hold is named by the operation that began it.
 * @public
 */
export type MachineOperationId = Id<'MachineOperationId'>;
/** Parses a {@link MachineOperationId}: a caller may name an operation after its own request. @public */
export const machineOperationIdSchema: IdSchema<MachineOperationId> = idSchema(machineIdFormat);
/**
 * Mints a machine operation id.
 * @returns A fresh id.
 * @public
 */
export const generateMachineOperationId = (): MachineOperationId => machineOperationIdSchema.parse(randomUuid());

/** One job in a machine's ledger: a request to run a program. It is not a durable compute job. @public */
export type MachineJobId = Id<'MachineJobId'>;
/** Parses a {@link MachineJobId}: a caller may name a job after its own request. @public */
export const machineJobIdSchema: IdSchema<MachineJobId> = idSchema(machineIdFormat);
/**
 * Mints a machine job id.
 * @returns A fresh id.
 * @public
 */
export const generateMachineJobId = (): MachineJobId => machineJobIdSchema.parse(randomUuid());

/** One preparation the host keeps until it expires. @public */
export type MachinePreparationId = Id<'MachinePreparationId'>;
/** Parses a {@link MachinePreparationId}. @public */
export const machinePreparationIdSchema: IdSchema<MachinePreparationId> = idSchema(machineIdFormat);

/** One run of a program, as the machine or its provider names it. It is not an agent's run. @public */
export type MachineRunId = Id<'MachineRunId'>;
/** Parses a {@link MachineRunId}. @public */
export const machineRunIdSchema: IdSchema<MachineRunId> = idSchema(machineIdFormat);

/** One transfer of a program to a machine that stores it, as its provider names it. @public */
export type MachineTransferId = Id<'MachineTransferId'>;
/** Parses a {@link MachineTransferId}. @public */
export const machineTransferIdSchema: IdSchema<MachineTransferId> = idSchema(machineIdFormat);

/** One activity of a machine that is not its run (homing, a filament change), as its provider names it. @public */
export type MachineActivityId = Id<'MachineActivityId'>;
/** Parses a {@link MachineActivityId}. @public */
export const machineActivityIdSchema: IdSchema<MachineActivityId> = idSchema(machineIdFormat);
/** Parses the activity a standard action answers or saves: at most 64 characters, as its form declares. @internal */
export const machineActionActivityIdSchema: IdSchema<MachineActivityId> = idSchema(
  opaqueIdFormat({ noun: 'machine activity id', maxLength: 64, alphabet: 'any' }),
);
