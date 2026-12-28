/*
 * The machines that hold a quit: what the services host reports to main when it is asked which machines a streamed run
 * is feeding. Main reads it from an untyped frame, so it checks the whole report and never takes a malformed one for
 * "no machine".
 */
import { hostInstanceIdSchema, machineIdSchema } from '@taucad/runtime/machine';
import { z } from 'zod';

const streamingMachinesSchema = z.array(
  z.object({ hostId: hostInstanceIdSchema, machineId: machineIdSchema, name: z.string() }).readonly(),
);

/** Public identity and display name only; never connection addresses or credentials. */
export type StreamingMachine = z.infer<typeof streamingMachinesSchema>[number];

/** Validate the utility boundary without turning malformed evidence into an empty set. */
export const isStreamingMachines = (value: unknown): value is readonly StreamingMachine[] =>
  streamingMachinesSchema.safeParse(value).success;
