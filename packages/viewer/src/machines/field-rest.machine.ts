/**
 * The field's frame at rest (blueprint section 4.4, the frame governor; T-23): one actor per presented field, beside
 * its governor. Since 2026-12-16 the governor never lowers the step cap (owner ruling), so every frame reports itself
 * complete and this actor stays `complete`. It is kept for the owner's ruled "sharpen once at rest" (one full-quality
 * frame after a softened drag), which takes effect when the governor's lever is chosen after hardware measurements.
 *
 * ```text
 * fieldRest: complete ──frameDrawn(lowered)──▶ waiting ──after(rest)──▶ complete, requestRestFrame
 *            waiting ──frameDrawn(lowered)──▶ waiting (the delay starts again)
 *            waiting ──frameDrawn(complete)──▶ complete
 * ```
 *
 * - **complete**: the last frame marched with the full cap, or nothing has been drawn.
 * - **waiting**: the last frame marched below the full cap. When no frame follows for {@link fieldRestMilliseconds}, the
 *   host draws one frame at the full cap (`requestRestFrame`); that frame reports itself complete.
 *
 * @module
 */
import { setup, types } from 'xstate';
import type { ActorRefFrom, SnapshotFrom } from 'xstate';
import { eventSchemas } from '#machines/machine-schemas.js';
import { describeFault } from '#machines/machine-fault.js';

/**
 * Milliseconds with no new frame after which a field drawn below the full step cap draws one more frame at the full
 * cap. The only delay of the machine; it waits on the view's own frames, not on a peer.
 *
 * @public
 */
export const fieldRestMilliseconds = 250;

/**
 * The field rest machine's context.
 *
 * @public
 */
export type FieldRestContext = Readonly<{
  /** The first defect this actor caught at its root (MC-R12); it keeps its state and answers every event. */
  fault?: string;
}>;

/**
 * The field rest machine's events.
 *
 * @public
 */
export type FieldRestEvent =
  /** The view drew a frame of the field: `isComplete` when it marched with the full step cap. */
  Readonly<{ type: 'frameDrawn'; isComplete: boolean }>;

const notProvided = (name: string): never => {
  throw new Error(`The field rest machine's ${name} effect is provided by the view that draws the field.`);
};

const fieldRestMachineDefinition = setup({
  delays: { rest: fieldRestMilliseconds },
  schemas: {
    context: types<FieldRestContext>(),
    events: eventSchemas<FieldRestEvent>(),
  },
  actions: {
    // Draw one frame at the full step cap.
    requestRestFrame: (): void => notProvided('requestRestFrame'),
  },
}).createMachine({
  id: 'fieldRest',
  version: '1',
  onError: ({ context, event }) => ({ context: { fault: context.fault ?? describeFault(event.error) } }),
  context: {},
  initial: 'complete',
  states: {
    complete: {
      on: {
        frameDrawn: ({ event }) => (event.isComplete ? {} : { target: 'waiting' }),
      },
    },
    waiting: {
      after: {
        rest: ({ actions }, enq) => {
          enq(actions.requestRestFrame);
          return { target: 'complete' };
        },
      },
      on: {
        frameDrawn: ({ event }) => (event.isComplete ? { target: 'complete' } : { target: 'waiting', reenter: true }),
      },
    },
  },
});

/**
 * The `[state, eventType]` pairs {@link fieldRestMachine} leaves unanswered (MC-R17): none.
 *
 * @public
 */
export const fieldRestIgnoredEvents: ReadonlyArray<readonly [state: string, eventType: string]> = [];

type FieldRestMachineDefinition = typeof fieldRestMachineDefinition;

/**
 * The type of {@link fieldRestMachine}, named so declarations reference it rather than inline it.
 *
 * @public
 */
// oxlint-disable-next-line typescript/no-empty-interface, typescript/no-empty-object-type, typescript/consistent-type-definitions -- an interface, not a type alias: declarations reference an interface by name and would expand an alias (K-17)
export interface FieldRestMachine extends FieldRestMachineDefinition {}

/**
 * The field's frame at rest.
 *
 * @public
 */
export const fieldRestMachine: FieldRestMachine = fieldRestMachineDefinition;

/**
 * A running field rest actor.
 *
 * @public
 */
export type FieldRestRef = ActorRefFrom<FieldRestMachine>;

/**
 * A field rest actor's snapshot.
 *
 * @public
 */
export type FieldRestSnapshot = SnapshotFrom<FieldRestMachine>;
