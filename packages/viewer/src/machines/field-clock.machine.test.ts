import { afterEach, describe, expect, it } from 'vitest';
import { createActor } from 'xstate';
import type { Actor } from 'xstate';
import {
  fieldClockMachine,
  getFieldClockValue,
  selectFieldClockStatus,
  selectFieldClockValue,
} from '#machines/field-clock.machine.js';

type ClockActor = Actor<typeof fieldClockMachine>;

const actors: ClockActor[] = [];

afterEach(() => {
  for (const actor of actors.splice(0)) {
    actor.stop();
  }
});

const start = (): ClockActor => {
  const actor = createActor(fieldClockMachine).start();
  actors.push(actor);
  return actor;
};

const read = (actor: ClockActor): { status: string; value: number | undefined } => ({
  status: selectFieldClockStatus(actor.getSnapshot()),
  value: selectFieldClockValue(actor.getSnapshot()),
});

describe('field clock', () => {
  it('should open stopped at the default, and play only when asked', () => {
    const actor = start();
    actor.send({ type: 'play' });
    // No clock declared: nothing to play.
    expect(read(actor)).toEqual({ status: 'stopped', value: undefined });

    actor.send({ type: 'declare', time: { default: 1.5, loop: 8 } });
    expect(read(actor)).toEqual({ status: 'stopped', value: 1.5 });
    // A frame tick while stopped moves nothing.
    actor.send({ type: 'tick', elapsed: 0.5 });
    expect(read(actor).value).toBe(1.5);

    actor.send({ type: 'play' });
    actor.send({ type: 'tick', elapsed: 0.5 });
    expect(read(actor)).toEqual({ status: 'playing', value: 2 });
  });

  it('should return to 0 at loop, and after an hour without one', () => {
    expect(getFieldClockValue({ default: 6, loop: 8 }, 3)).toBe(1);
    expect(getFieldClockValue({ default: 0 }, 3601)).toBe(1);
    const actor = start();
    actor.send({ type: 'declare', time: { default: 6, loop: 8 } });
    actor.send({ type: 'play' });
    actor.send({ type: 'setSpeed', speed: 2 });
    actor.send({ type: 'tick', elapsed: 1.5 });
    expect(read(actor).value).toBe(1);
  });

  it('should pause, seek and pause there, and reset to rest', () => {
    const actor = start();
    actor.send({ type: 'declare', time: { default: 1, loop: 8 } });
    actor.send({ type: 'play' });
    actor.send({ type: 'tick', elapsed: 1 });
    actor.send({ type: 'pause' });
    actor.send({ type: 'tick', elapsed: 1 });
    expect(read(actor)).toEqual({ status: 'paused', value: 2 });

    actor.send({ type: 'play' });
    actor.send({ type: 'seek', value: 0.5 });
    expect(read(actor)).toEqual({ status: 'paused', value: 0.5 });

    actor.send({ type: 'reset' });
    expect(read(actor)).toEqual({ status: 'stopped', value: 1 });
  });

  it('should keep playing across a new module that keeps a clock, and stop when the field has none', () => {
    const actor = start();
    actor.send({ type: 'declare', time: { default: 0, loop: 8 } });
    actor.send({ type: 'play' });
    actor.send({ type: 'tick', elapsed: 2 });
    actor.send({ type: 'declare', time: { default: 1, loop: 8 } });
    expect(read(actor)).toEqual({ status: 'playing', value: 3 });

    actor.send({ type: 'declare', time: undefined });
    expect(read(actor)).toEqual({ status: 'stopped', value: undefined });
    actor.send({ type: 'declare', time: { default: 0.25 } });
    expect(read(actor)).toEqual({ status: 'stopped', value: 0.25 });
  });
});
