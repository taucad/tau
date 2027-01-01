/**
 * Which joint is moved with which, and by how much. These are only decisions about a graph, so they are apart from the
 * stage. `specs/lean/UsdJoints.lean` has the same rules, and what is proved of them.
 */

/** A joint as the rules see it: joints are known by their place in the list. */
export type JointLink = Readonly<{
  /** The position that is written on it. */
  own: number;
  /** The joint it follows, and how far it goes for each step of that. */
  follows?: Readonly<{ leader: number; ratio: number }>;
  /** The joint that moves what this one is mounted on. */
  below?: number;
}>;

/** The position of every joint, and whether some go round in a circle. */
export type JointPositions = Readonly<{ positions: readonly number[]; goesRound: boolean }>;

/**
 * Work out where every joint is. A joint that follows another adds its ratio of that one's position to its own. One that
 * follows itself, through whatever number of others, stays where it is written.
 *
 * @param links - The joints.
 * @returns Their positions.
 */
export const jointPositions = (links: readonly JointLink[]): JointPositions => {
  let goesRound = false;
  const positionOf = (index: number, steps: number): number | undefined => {
    const { own, follows } = links[index]!;
    if (!follows) {
      return own;
    }
    if (steps === 0) {
      return undefined;
    }
    const leader = positionOf(follows.leader, steps - 1);
    return leader === undefined ? undefined : own + follows.ratio * leader;
  };
  const positions = links.map(({ own }, index) => {
    const found = positionOf(index, links.length);
    goesRound ||= found === undefined;
    return found ?? own;
  });
  return { positions, goesRound };
};

/**
 * The joints that move what one joint moves: itself, then the one below it, down to the ground.
 *
 * @param links - The joints.
 * @param start - Where to begin.
 * @returns Their places, or `undefined` when they go round in a circle.
 */
export const jointsBelow = (links: readonly JointLink[], start: number | undefined): readonly number[] | undefined => {
  const chain: number[] = [];
  for (let at = start; at !== undefined; at = links[at]!.below) {
    if (chain.length === links.length) {
      return undefined;
    }
    chain.push(at);
  }
  return chain;
};
