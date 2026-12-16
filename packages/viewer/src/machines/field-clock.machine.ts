/**
 * The field clock actor: one per view, spawned by the graphics actor beside its kinematics actor (blueprint section
 * 4.11, WP-19). It holds the host clock of the field on screen: whether it plays, and how many seconds it has played.
 *
 * ```text
 * fieldClock: stopped ⇄ playing ⇄ paused ; reset → stopped
 * context: declared?, played, speed
 * ```
 *
 * - **stopped**: the clock rests at `time.default`, the value of every still. Nothing plays until asked (Q16): only
 *   `play` leaves this state, and a newly declared clock starts here.
 * - **playing**: the view's frame loop sends `tick` with each presented frame's elapsed seconds while the five
 *   conditions of section 4.11 hold; the actor itself requests nothing.
 * - **paused**: the clock holds its value. `seek` (offered when the module declares `loop`) pauses at the chosen value.
 *
 * The value on screen is `default` plus the seconds played, returning to 0 at `loop` (3,600 s when absent). The clock
 * is not a parameter: it is in no hash, record or cache key, and is never persisted.
 *
 * @module
 */
import { setup, types } from 'xstate';
import type { ActorRefFrom, SnapshotFrom } from 'xstate';
import { eventSchemas } from '#machines/machine-schemas.js';

/**
 * A clock with no `loop` returns to 0 after an hour, which keeps `f32` steps under a millisecond.
 *
 * @public
 */
export const fieldClockDefaultPeriod = 3600;

/**
 * What the field on screen declares about its clock: contract v0's `time`, without the slot name.
 *
 * @public
 */
export type FieldClockDeclaration = Readonly<{ default: number; loop?: number }>;

/**
 * The field clock's context.
 *
 * @public
 */
export type FieldClockContext = Readonly<{
  /** The clock of the field on screen; `undefined` when it has none. */
  declared: FieldClockDeclaration | undefined;
  /** Seconds played since `default`, before wrapping. */
  played: number;
  /** Seconds of clock per second of wall time. */
  speed: number;
}>;

/**
 * The field clock's events.
 *
 * @public
 */
export type FieldClockEvent =
  /** The field on screen changed: its clock, or `undefined` for none. A clock that stays declared keeps playing. */
  | Readonly<{ type: 'declare'; time: FieldClockDeclaration | undefined }>
  | Readonly<{ type: 'play' }>
  | Readonly<{ type: 'pause' }>
  /** Back to rest: stopped at `default`. */
  | Readonly<{ type: 'reset' }>
  /** Show the clock at this value in seconds, paused there. */
  | Readonly<{ type: 'seek'; value: number }>
  | Readonly<{ type: 'setSpeed'; speed: number }>
  /** Wall-clock seconds since the last presented frame, sent by the view's frame loop while playing. */
  | Readonly<{ type: 'tick'; elapsed: number }>;

/**
 * The value of a clock in seconds: `default` plus the seconds played, wrapped to the period.
 *
 * @param declared - The field's clock.
 * @param played - Seconds played.
 * @returns The value in seconds, in `[0, loop)`.
 * @public
 */
export function getFieldClockValue(declared: FieldClockDeclaration, played: number): number {
  const loopPeriod = declared.loop ?? fieldClockDefaultPeriod;
  const value = (declared.default + played) % loopPeriod;
  return value < 0 ? value + loopPeriod : value;
}

const isNonNegative = (value: number): boolean => Number.isFinite(value) && value >= 0;

/**
 * The field clock machine.
 *
 * @public
 */
export const fieldClockMachine = setup({
  schemas: {
    context: types<FieldClockContext>(),
    events: eventSchemas<FieldClockEvent>(),
    tags: types<'playing'>(),
  },
}).createMachine({
  id: 'fieldClock',
  context: { declared: undefined, played: 0, speed: 1 },
  initial: 'stopped',
  on: {
    declare: ({ context, event }) =>
      event.time === undefined
        ? { target: '.stopped', context: { declared: undefined, played: 0 } }
        : // A new module that keeps a clock keeps its state; only its default and loop change.
          { context: { declared: event.time, played: context.declared === undefined ? 0 : context.played } },
    reset: () => ({ target: '.stopped', context: { played: 0 } }),
    setSpeed: ({ event }) => (isNonNegative(event.speed) ? { context: { speed: event.speed } } : {}),
    seek: ({ context, event }) =>
      context.declared === undefined || !isNonNegative(event.value)
        ? {}
        : { target: '.paused', context: { played: event.value - context.declared.default } },
  },
  states: {
    stopped: {
      on: {
        play: ({ context }) => (context.declared === undefined ? {} : { target: 'playing' }),
      },
    },
    playing: {
      tags: ['playing'],
      on: {
        pause: () => ({ target: 'paused' }),
        tick: ({ context, event }) =>
          isNonNegative(event.elapsed) && event.elapsed > 0
            ? {
                context: {
                  // Wrapped as it goes, so a long session keeps its precision.
                  played:
                    (context.played + event.elapsed * context.speed) %
                    (context.declared?.loop ?? fieldClockDefaultPeriod),
                },
              }
            : {},
      },
    },
    paused: {
      on: {
        play: ({ context }) => (context.declared === undefined ? {} : { target: 'playing' }),
      },
    },
  },
});

/** The field clock actor a graphics actor owns. @public */
export type FieldClockRef = ActorRefFrom<typeof fieldClockMachine>;

type FieldClockSnapshot = SnapshotFrom<typeof fieldClockMachine>;

/** The clock's state on screen. @public */
export type FieldClockStatus = 'stopped' | 'playing' | 'paused';

/**
 * Whether the clock is stopped, playing or paused.
 *
 * @param snapshot - The clock's snapshot.
 * @returns The status.
 * @public
 */
export const selectFieldClockStatus = (snapshot: FieldClockSnapshot): FieldClockStatus =>
  snapshot.value as FieldClockStatus;

/**
 * The value on screen in seconds, or `undefined` when the field on screen has no clock. A stopped clock is at
 * `default`.
 *
 * @param snapshot - The clock's snapshot.
 * @returns The value in seconds.
 * @public
 */
export const selectFieldClockValue = (snapshot: FieldClockSnapshot): number | undefined => {
  const { declared, played } = snapshot.context;
  if (declared === undefined) {
    return undefined;
  }
  return snapshot.value === 'stopped' ? declared.default : getFieldClockValue(declared, played);
};
