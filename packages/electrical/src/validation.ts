import { inspectElectrical, issueOf } from '#admission.js';
import type { ElectricalIssue, TauElectricalCarrier, TauElectricalPayload } from '#types.js';

const bindingIssues = (payload: TauElectricalPayload, carrier: TauElectricalCarrier): ElectricalIssue[] => {
  const { boards, nodeCount } = carrier;
  const issue = (path: string, message: string): ElectricalIssue => issueOf({ code: 'INVALID_BINDING', path, message });
  const boardIds = new Set<string>(payload.boards.map(({ id }) => id));
  const issues = payload.boards
    .filter(({ id }) => boards[id] === undefined)
    .map(({ id }) => issue(`carrier.boards["${id}"]`, `${id} has no board binding.`));
  for (const [board, binding] of Object.entries(boards)) {
    const path = `carrier.boards["${board}"]`;
    if (binding === undefined) {
      continue;
    }
    if (!boardIds.has(board)) {
      issues.push(issue(path, `${board} is bound but is not a board of this document.`));
    }
    const { node, matrix } = binding;
    if (!Number.isInteger(node) || node < 0 || node >= nodeCount) {
      issues.push(issue(`${path}.node`, `${board} is bound to node ${String(node)} of ${String(nodeCount)}.`));
    }
    if (matrix.length !== 16 || !matrix.every((value) => Number.isFinite(value))) {
      issues.push(issue(`${path}.matrix`, `${board}'s binding matrix is not 16 finite numbers.`));
    }
  }
  return issues;
};

/**
 * Check a typed document on the producer side, against the carrier it will ride in: everything admission checks (with
 * its warnings counted as issues, since a producer can fix them), every component present in the carrier's
 * `TAU_cad_topology` component ids (I2), and one valid binding per board. Run it on the final document, after every
 * glTF-Transform pass, so node indices are the written ones. The carrier is required whole: a producer that has no
 * topology payload or no board node has nothing valid to write.
 *
 * @param payload - The document the producer built.
 * @param carrier - The topology component ids, node count and board bindings to check against.
 * @returns The issues; empty when the document may be written.
 *
 * @public
 *
 * @example <caption>Check a document before writing it</caption>
 * ```typescript
 * import { validateTauElectrical } from '@taucad/electrical';
 * import type { TauElectricalPayload } from '@taucad/electrical';
 *
 * declare const payload: TauElectricalPayload;
 * declare const topologyComponentIds: readonly string[];
 * const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
 * const issues = validateTauElectrical(payload, {
 *   componentIds: topologyComponentIds,
 *   nodeCount: 12,
 *   boards: Object.fromEntries(payload.boards.map(({ id }) => [id, { node: 11, matrix: identity }])),
 * });
 * console.log(issues.length === 0 ? 'ok' : issues[0]?.message);
 * ```
 */
export const validateTauElectrical = (
  payload: TauElectricalPayload,
  carrier: TauElectricalCarrier,
): readonly ElectricalIssue[] => {
  const inspection = inspectElectrical(payload, Number.POSITIVE_INFINITY);
  const topology = new Set<string>(carrier.componentIds);
  const missing = payload.components.flatMap((component, index): ElectricalIssue[] =>
    topology.has(component.id)
      ? []
      : [
          issueOf({
            code: 'MISSING_COMPONENT',
            path: `$.components[${String(index)}].id`,
            message: `${component.id} has no TAU_cad_topology component.`,
          }),
        ],
  );
  return [...inspection.issues, ...inspection.warnings, ...missing, ...bindingIssues(payload, carrier)];
};
