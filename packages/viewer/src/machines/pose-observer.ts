import { createCallbackLogic } from 'xstate';
import type { ActorRefFrom, CallbackActorLogic, EventObject } from 'xstate';
import { selectKinematicsPoseMoving } from '#machines/kinematics.machine.js';
import type { kinematicsMachine } from '#machines/kinematics.machine.js';

/**
 * How long a pose must hold, with nothing driving it, before it counts as rested. Milliseconds. A Motion-pane slider
 * or a timeline scrub settles the pose on every step, so work that a pose invalidates wholesale (the ground shadow's
 * bake, the geometry bounds) follows the pose once it rests rather than on each step.
 *
 * @public
 */
export const poseQuiet = 150;

/**
 * What the pose observer tells its parent: a pose episode began at `revision` (the first change after a rest), or the
 * pose rested at `revision`.
 *
 * @public
 */
export type PoseObserverEvent =
  | Readonly<{ type: 'poseRevisionObserved'; revision: number }>
  | Readonly<{ type: 'poseRested'; revision: number }>;

/** @public */
export type PoseObserverInput = Readonly<{ kinematics: ActorRefFrom<typeof kinematicsMachine> }>;

/** @public */
export type PoseObserverLogic = CallbackActorLogic<EventObject, PoseObserverInput>;

/**
 * Follows the kinematics actor's pose and tells its parent only when a pose episode begins and when it rests. A
 * playback or a drag changes the pose every frame; graphics, the measurements stamped with a pose, the ground shadow
 * and the bounds need only those two moments, so none of them hears a frame. It reports the current pose as rested
 * when it starts.
 *
 * @public
 */
export const poseObserverLogic: PoseObserverLogic = createCallbackLogic<EventObject, PoseObserverInput>(
  ({ input: { kinematics }, sendBack }) => {
    const first = kinematics.getSnapshot().context;
    let revision = first.revision;
    let moving = selectKinematicsPoseMoving(first);
    /** The revision last reported rested; a new one opens an episode. */
    let rested = revision;
    let isEpisodeOpen = false;
    let quiet: ReturnType<typeof setTimeout> | undefined;
    const rest = (): void => {
      quiet = undefined;
      const { context } = kinematics.getSnapshot();
      if (selectKinematicsPoseMoving(context) || (!isEpisodeOpen && context.revision === rested)) {
        return;
      }
      isEpisodeOpen = false;
      rested = context.revision;
      sendBack({ type: 'poseRested', revision: rested });
    };
    sendBack({ type: 'poseRested', revision: rested });
    const subscription = kinematics.subscribe(({ context }) => {
      const nextMoving = selectKinematicsPoseMoving(context);
      if (context.revision === revision && nextMoving === moving) {
        return;
      }
      ({ revision } = context);
      moving = nextMoving;
      if (!isEpisodeOpen && revision !== rested) {
        isEpisodeOpen = true;
        sendBack({ type: 'poseRevisionObserved', revision });
      }
      clearTimeout(quiet);
      quiet = moving ? undefined : setTimeout(rest, poseQuiet);
    });
    return () => {
      subscription.unsubscribe();
      clearTimeout(quiet);
    };
  },
);
