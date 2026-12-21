import { createActor, createAsyncLogic } from 'xstate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mechanism } from '@taucad/kinematics';
import { graphicsMachine, selectRestedPoseRevision } from '#machines/graphics.machine.js';
import { poseQuiet } from '#machines/pose-observer.js';

const unitId = 'unit:a';
const axis = [0, 0, 1] as const;
const mechanism: Mechanism = {
  schemaVersion: 1,
  units: { length: 'mm', angle: 'deg' },
  root: 'base',
  links: { base: { components: ['component:base'] }, arm: { components: ['component:arm'] } },
  joints: { hinge: { type: 'revolute', parent: 'base', child: 'arm', origin: [0, 0, 0], axis } },
  animations: [
    {
      id: 'turn',
      duration: 10,
      keyframes: [
        { time: 0, coordinates: { hinge: 0 } },
        { time: 10, coordinates: { hinge: 360 } },
      ],
    },
  ],
};

const startGraphics = () => {
  const actor = createActor(
    graphicsMachine.provide({ actors: { probeWebGpu: createAsyncLogic({ run: async () => false }) } }),
    { input: {} },
  ).start();
  const kinematics = actor.getSnapshot().context.kinematicsRef;
  kinematics.send({ type: 'loadMechanism', unitId, mechanism });
  vi.advanceTimersByTime(poseQuiet);
  let notifications = 0;
  const subscription = actor.subscribe(() => {
    notifications++;
  });
  return { actor, kinematics, notifications: () => notifications, subscription };
};

describe('pose observer', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('should tell graphics nothing per playback frame, only when the episode begins and when it rests', () => {
    const { actor, kinematics, notifications, subscription } = startGraphics();
    try {
      const rested = actor.getSnapshot().context.restedPoseRevision;
      kinematics.send({ type: 'play', unitId });
      for (let frame = 0; frame < 300; frame++) {
        kinematics.send({ type: 'tick', unitId, elapsed: 1 / 60 });
      }

      expect(notifications()).toBe(1);
      expect(selectRestedPoseRevision(actor.getSnapshot())).toBeUndefined();
      // Playing never rests, however long a frame takes.
      vi.advanceTimersByTime(poseQuiet * 10);
      expect(actor.getSnapshot().context.restedPoseRevision).toBe(rested);

      kinematics.send({ type: 'pause', unitId });
      vi.advanceTimersByTime(poseQuiet);

      expect(notifications()).toBe(2);
      expect(selectRestedPoseRevision(actor.getSnapshot())).toBe(kinematics.getSnapshot().context.revision);
    } finally {
      subscription.unsubscribe();
      actor.stop();
    }
  });

  it('should rest a scrub once, after its last step has held for the quiet window', () => {
    const { actor, kinematics, notifications, subscription } = startGraphics();
    try {
      for (let step = 1; step <= 180; step++) {
        kinematics.send({ type: 'seek', unitId, time: step / 18 });
        vi.advanceTimersByTime(poseQuiet / 10);
      }
      expect(notifications()).toBe(1);

      vi.advanceTimersByTime(poseQuiet);

      expect(notifications()).toBe(2);
      expect(selectRestedPoseRevision(actor.getSnapshot())).toBe(kinematics.getSnapshot().context.revision);
    } finally {
      subscription.unsubscribe();
      actor.stop();
    }
  });

  it('should report the pose it starts with as rested', () => {
    const { actor, kinematics, subscription } = startGraphics();
    try {
      expect(selectRestedPoseRevision(actor.getSnapshot())).toBe(kinematics.getSnapshot().context.revision);
    } finally {
      subscription.unsubscribe();
      actor.stop();
    }
  });
});
