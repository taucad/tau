/*
 * The field's frame at rest, on a `StepClock`. Path table:
 *
 * | Path                                         | State after | Rest frames asked |
 * | -------------------------------------------- | ----------- | ----------------- |
 * | (start)                                      | complete    | 0                 |
 * | frameDrawn(complete)                         | complete    | 0                 |
 * | frameDrawn(lowered)                          | waiting     | 0                 |
 * | frameDrawn(lowered), after(rest)             | complete    | 1                 |
 * | frameDrawn(lowered), frameDrawn(complete)    | complete    | 0                 |
 */
import { StepClock } from '@taucad/xstate-testing/clock';
import { guardActors } from '@taucad/xstate-testing/inspect';
import { pathTable, unansweredEvents, unreachedStates } from '@taucad/xstate-testing/paths';
import { afterEach, describe, expect, it } from 'vitest';
import { createActor } from 'xstate';
import type { Actor, AnyMachineSnapshot } from 'xstate';
import { fieldRestIgnoredEvents, fieldRestMachine, fieldRestMilliseconds } from '#machines/field-rest.machine.js';
import type { FieldRestEvent } from '#machines/field-rest.machine.js';

const lowered: FieldRestEvent = { type: 'frameDrawn', isComplete: false };
const complete: FieldRestEvent = { type: 'frameDrawn', isComplete: true };

const pathOptions = {
  input: {},
  events: [lowered, complete],
  limit: 50,
  serializeState: (snapshot: AnyMachineSnapshot): string => JSON.stringify(snapshot.value),
};

const actors: Array<Actor<typeof fieldRestMachine>> = [];

afterEach(() => {
  for (const actor of actors.splice(0)) {
    actor.stop();
  }
});

const start = () => {
  const guard = guardActors({ ignore: { fieldRest: fieldRestIgnoredEvents } });
  const clock = new StepClock();
  const requests: number[] = [];
  const actor = createActor(
    fieldRestMachine.provide({ actions: { requestRestFrame: () => requests.push(clock.now()) } }),
    { clock, inspect: guard.inspect },
  ).start();
  actors.push(actor);
  return { actor, clock, guard, requests };
};

describe('field rest totality', () => {
  it('should reach every state along the documented path table, and answer every event in each', () => {
    const rows = pathTable(fieldRestMachine, pathOptions);

    expect(rows.some((row) => row.state === 'waiting')).toBe(true);
    expect(unreachedStates(fieldRestMachine, pathOptions)).toEqual([]);
    expect(unansweredEvents(fieldRestMachine, { ...pathOptions, ignore: fieldRestIgnoredEvents })).toEqual([]);
  });
});

describe('field rest', () => {
  it('should ask for one frame at the full cap once lowered frames stop, and none while they come', () => {
    const { actor, clock, guard, requests } = start();

    for (let frame = 0; frame < 10; frame++) {
      actor.send(lowered);
      clock.advance(fieldRestMilliseconds - 1);
    }
    expect(requests).toEqual([]);
    clock.advance(1);
    expect(requests).toHaveLength(1);
    expect(actor.getSnapshot().value).toBe('complete');
    // The frame at rest reports itself complete, and asks for nothing more.
    actor.send(complete);
    clock.advance(10 * fieldRestMilliseconds);
    expect(requests).toHaveLength(1);
    expect(guard.take()).toEqual([]);
  });

  it('should ask for nothing when the frames march with the full cap', () => {
    const { actor, clock, guard, requests } = start();

    actor.send(complete);
    actor.send(lowered);
    actor.send(complete);
    clock.advance(10 * fieldRestMilliseconds);
    expect(requests).toEqual([]);
    expect(structuredClone(actor.getSnapshot().context)).toEqual({});
    expect(guard.take()).toEqual([]);
  });

  it('should keep no timer after it stops', () => {
    const { actor, clock, requests } = start();

    actor.send(lowered);
    actor.stop();
    clock.advance(10 * fieldRestMilliseconds);
    expect(requests).toEqual([]);
  });
});
