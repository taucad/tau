import type { ElectricalBoardId, ElectricalLayerId, ElectricalMarkerId, ElectricalObjectId } from '#electrical-ids.js';

/** Id prefixes whose objects are numbered per evaluation: the same id names another object after a new one. */
const evaluationScopedPrefixes = ['trace:', 'via:', 'pour:', 'marker:', 'net:~'] as const;

/**
 * Whether an electrical id outlives the evaluation that minted it. Components, pads, layers, boards and authored nets
 * (`net:GND`) are durable; traces, vias, pours, markers and unnamed nets (`net:~7`) are numbered per evaluation, so a
 * selection or highlight holding one must not survive a new evaluation, and none may be persisted or sent to chat.
 *
 * @param id - Any electrical id.
 * @returns `true` when the id may be kept across evaluations.
 * @public
 *
 * @example <caption>Keep only the ids that survive a new evaluation</caption>
 * ```typescript
 * import { isDurableElectricalId } from '@taucad/electrical';
 *
 * console.log(['component:u1', 'trace:12', 'net:GND', 'net:~7'].filter(isDurableElectricalId));
 * // ['component:u1', 'net:GND']
 * ```
 */
export const isDurableElectricalId = (
  id: ElectricalObjectId | ElectricalLayerId | ElectricalBoardId | ElectricalMarkerId,
): boolean => !evaluationScopedPrefixes.some((prefix) => id.startsWith(prefix));
