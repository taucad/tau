/**
 * Parts that turn or slide against each other, with USD's own physics joints. `body0` carries `body1`, so a chain of
 * joints moves everything beyond the one that is changed. Where the parts are written is position 0. Another position is
 * written on the stage as the place of the moved part, so that all that reads the stage sees the same pose.
 *
 * Two things go beyond USD: `tau:joint:position`, and `tau:joint:follows` with `tau:joint:ratio` for a joint that goes
 * with another one, as the second of two gears does.
 */

import { jointPositions, jointsBelow } from '#joint-rules.js';
import type { JointLink } from '#joint-rules.js';
import type { Stage } from '#stage.js';
import {
  applyToDirection,
  applyToPoint,
  identityMatrix,
  invert,
  multiply,
  numbersOf,
  rotationAround,
  rotationOf,
  translation,
} from '#transform.js';
import type { Matrix, Vector } from '#transform.js';
import { ancestorsOf, parentPath } from '#usd-path.js';

/** Degrees for a joint that turns, the assembly's unit of length for one that slides. */
export const positionAttribute = 'tau:joint:position';

const kinds: Readonly<Record<string, 'turns' | 'slides' | 'holds'>> = {
  // eslint-disable-next-line @typescript-eslint/naming-convention -- a USD schema
  PhysicsRevoluteJoint: 'turns',
  // eslint-disable-next-line @typescript-eslint/naming-convention -- a USD schema
  PhysicsPrismaticJoint: 'slides',
  // eslint-disable-next-line @typescript-eslint/naming-convention -- a USD schema
  PhysicsFixedJoint: 'holds',
};
const axes: Readonly<Record<string, Vector>> = { X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1] };
/** How far apart the two sides of a joint can be before it is worth a word, in metres. */
const slack = 5e-5;

/** One joint that has a position. */
export type Joint = Readonly<{
  path: string;
  kind: 'turns' | 'slides' | 'holds';
  carrier: string | undefined;
  body: string;
  /** A point on its axis and the way that points, in the stage, where the parts are written. */
  pivot: Vector;
  axis: Vector;
  limits: readonly [number, number] | undefined;
  leader: string | undefined;
  ratio: number;
}>;

const numberAt = (stage: Stage, path: string, name: string): number | undefined => {
  const value = stage.value(path, name);
  // USD writes “no limit” as infinity.
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
};

/** The position that is written on a joint. */
export const writtenPosition = (stage: Stage, path: string): number => numberAt(stage, path, positionAttribute) ?? 0;

/**
 * What a slider for the position of a joint runs over.
 *
 * @param joint - The joint.
 * @returns The ends, or `undefined` when it is not a person's to set.
 */
export const jointRange = ({ kind, limits, leader }: Joint): readonly [number, number] | undefined => {
  if (leader !== undefined || kind === 'holds') {
    return undefined;
  }
  return limits ?? (kind === 'turns' ? [-180, 180] : undefined);
};

type Side = Readonly<{ point: Vector; frame: Matrix; isGiven: boolean }>;

// oxlint-disable-next-line max-params -- A stage, a joint and one of its two sides.
const sideOf = (stage: Stage, joint: string, index: 0 | 1, part: string | undefined): Side => {
  const world = part === undefined ? identityMatrix : stage.worldTransform(part);
  const [x, y, z] = numbersOf(stage.value(joint, `physics:localPos${index}`));
  const turn = numbersOf(stage.value(joint, `physics:localRot${index}`));
  const isGiven = x !== undefined && y !== undefined && z !== undefined;
  return {
    point: applyToPoint(world, isGiven ? [x, y, z] : [0, 0, 0]),
    frame: turn.length === 4 ? multiply(rotationOf(turn), world) : world,
    isGiven,
  };
};

const unitVector = (vector: Vector): Vector => {
  const size = Math.hypot(...vector) || 1;
  return [vector[0] / size, vector[1] / size, vector[2] / size];
};

/**
 * Find the joints of a stage.
 *
 * @param stage - The stage.
 * @returns The joints that have a position, and what is wrong with the others.
 */
export const listJoints = (stage: Stage): Readonly<{ joints: readonly Joint[]; problems: readonly string[] }> => {
  const joints: Joint[] = [];
  const problems: string[] = [];
  const parts = new Set(stage.prims());
  for (const path of parts) {
    const type = stage.typeName(path);
    const kind = Object.hasOwn(kinds, type) ? kinds[type] : undefined;
    if (type === 'PhysicsJoint') {
      problems.push(`${path}: only joints of a kind move parts here, such as revolute ones`);
    }
    // The joint that closes a loop follows from the others, which only a solver works out.
    if (!kind || stage.value(path, 'physics:excludeFromArticulation') === true) {
      continue;
    }
    const wrong = (problem: string): void => {
      problems.push(`${path}: ${problem}`);
    };
    const [carrier] = stage.targets(path, 'physics:body0');
    const [body] = stage.targets(path, 'physics:body1');
    if (body === undefined) {
      wrong('physics:body1 has to name the part that moves');
      continue;
    }
    if (joints.some((joint) => joint.body === body)) {
      wrong(`${body} is moved by another joint already`);
      continue;
    }
    if (!parts.has(body) || (carrier !== undefined && !parts.has(carrier))) {
      wrong('it names a part that is not there');
      continue;
    }
    const first = sideOf(stage, path, 0, carrier);
    const second = sideOf(stage, path, 1, body);
    if (first.isGiven && second.isGiven) {
      const apart = Math.hypot(...first.point.map((at, axis) => at - second.point[axis]!)) * stage.metersPerUnit;
      if (apart > slack) {
        wrong(
          `its two sides are ${(apart * 1000).toFixed(2)} mm apart; leave out physics:localPos0, or make both the same place`,
        );
      }
    }
    // The part's own side unless only the carrier's is given.
    const { point, frame } = first.isGiven && !second.isGiven ? first : second;
    const lower = numberAt(stage, path, 'physics:lowerLimit');
    const upper = numberAt(stage, path, 'physics:upperLimit');
    const limits = lower === undefined || upper === undefined ? undefined : ([lower, upper] as const);
    const [leader] = stage.targets(path, 'tau:joint:follows');
    if (!limits && kind === 'slides' && leader === undefined) {
      wrong('a joint that slides needs physics:lowerLimit and physics:upperLimit');
    }
    const axisName = stage.value(path, 'physics:axis');
    const axis = axes[typeof axisName === 'string' ? axisName : 'X'] ?? axes['X']!;
    joints.push({
      path,
      kind,
      carrier,
      body,
      pivot: point,
      axis: unitVector(applyToDirection(frame, axis)),
      limits: limits && limits[0] < limits[1] ? limits : undefined,
      leader,
      ratio: numberAt(stage, path, 'tau:joint:ratio') ?? 1,
    });
  }
  return { joints, problems };
};

/** The move that a joint makes at a position. */
const moveOf = ({ kind, pivot, axis }: Joint, position: number): Matrix => {
  if (kind === 'turns') {
    const back = translation([-pivot[0], -pivot[1], -pivot[2]]);
    return multiply(multiply(back, rotationAround(axis, position)), translation(pivot));
  }
  return kind === 'slides' ? translation([axis[0] * position, axis[1] * position, axis[2] * position]) : identityMatrix;
};

const isSame = (left: Matrix, right: Matrix): boolean =>
  left.every((value, index) => Math.abs(value - right[index]!) < 1e-12);

/**
 * Put every part where its joint is set to.
 *
 * @param stage - The stage; the places of the parts that move are set on it.
 * @returns What is wrong with the joints.
 */
export const poseJoints = (stage: Stage): string[] => {
  const { joints, problems: found } = listJoints(stage);
  const problems = [...found];
  const jointOf = (path: string): number | undefined => {
    for (const at of ancestorsOf(path)) {
      const index = joints.findIndex(({ body }) => body === at);
      if (index !== -1) {
        return index;
      }
    }
    return undefined;
  };
  const links = joints.map(({ path, carrier, body, leader, ratio }): JointLink => {
    const leaderIndex = joints.findIndex((joint) => joint.path === leader);
    const below = jointOf(carrier ?? parentPath(body));
    return {
      own: writtenPosition(stage, path),
      ...(leaderIndex === -1 ? {} : { follows: { leader: leaderIndex, ratio } }),
      ...(below === undefined ? {} : { below }),
    };
  });
  const { positions, goesRound } = jointPositions(links);
  let hasCircle = goesRound;
  for (const [index, { path, limits }] of joints.entries()) {
    const position = positions[index]!;
    if (limits && (position < limits[0] - 1e-6 || position > limits[1] + 1e-6)) {
      problems.push(`${path}: it is at ${position}, outside its limits of ${limits[0]} to ${limits[1]}`);
    }
  }
  if (positions.every((position) => position === 0)) {
    return problems;
  }
  /** The move that takes a prim from where it is written to where the joints put it. */
  const movedBy = (start: number | undefined): Matrix => {
    const chain = jointsBelow(links, start);
    hasCircle ||= chain === undefined;
    let move = identityMatrix;
    for (const index of chain ?? []) {
      move = multiply(move, moveOf(joints[index]!, positions[index]!));
    }
    return move;
  };
  // Worked out before any is written, because each place is from where the parts are written.
  const places = joints.flatMap(({ body }, index) => {
    const parent = parentPath(body);
    const own = movedBy(index);
    const around = movedBy(jointOf(parent));
    const back = invert(multiply(stage.worldTransform(parent), around));
    return back && !isSame(own, around)
      ? [{ body, place: multiply(multiply(stage.worldTransform(body), own), back) }]
      : [];
  });
  for (const { body, place } of places) {
    stage.set(body, 'xformOp:transform:joint', 'matrix4d', place);
    stage.set(body, 'xformOpOrder', 'token[]', ['xformOp:transform:joint']);
  }
  if (hasCircle) {
    problems.push('The joints go round in a circle, which nothing here can solve; leave one of them out');
  }
  return problems;
};
