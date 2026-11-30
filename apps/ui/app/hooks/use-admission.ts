/**
 * The page's side of the admission fold (STO-25 E2c), behind the `admissionOrder` flag: a pane reads whether its unit
 * may mount, and reports its commit from where it commits, through a ref callback React calls in that commit. Nothing
 * here sends from an effect, and nothing here adds a component, so with the flag off the page renders as before.
 *
 * Without a fold (the flag off, or a shared workbench) every gate is open and nothing is reported.
 *
 * @module
 */
import { useCallback } from 'react';
import { useSelector } from '@xstate/react';
import { admissionUnits, selectAdmissionOutputs, urgentKey } from '#machines/admission.logic.js';
import type { AdmissionContext, AdmissionUnit } from '#machines/admission.logic.js';
import type { AdmissionRef } from '#runtime/project-runtime.admission.js';
import type { ProjectRuntime } from '#runtime/project-runtime.js';
import { useProject } from '#hooks/use-project.js';

/** Whether a unit's pane mounts: `open` (admitted, or no fold), `waiting`, or `chunkFailed` (the viewer's failure). @public */
export type AdmissionGate = 'open' | 'waiting' | 'chunkFailed';

/* The fold is spawned with the runtime and never replaced, so one read is enough. */
const selectAdmission = (runtime: ProjectRuntime | undefined): AdmissionRef | undefined =>
  runtime?.actor.getSnapshot().context.admissionRef;

/* No fold, no context: the snapshot is not read at all then. */
const selectContext = (
  admission: AdmissionRef | undefined,
  snapshot: ReturnType<AdmissionRef['getSnapshot']> | undefined,
): AdmissionContext | undefined => (admission === undefined ? undefined : snapshot?.context);

/** @returns The open project's admission fold, if the `admissionOrder` flag spawned one. */
const useAdmissionRef = (): AdmissionRef | undefined => {
  // oxlint-disable-next-line typescript/no-unnecessary-condition -- The optional project is absent outside a project route.
  const runtime = useProject({ enableNoContext: true })?.projectRuntime;
  return selectAdmission(runtime);
};

/**
 * Whether a unit's pane may mount now.
 *
 * @param unit - The unit.
 * @returns Its gate; `open` without a fold.
 * @public
 */
export const useAdmissionGate = (unit: AdmissionUnit): AdmissionGate => {
  const admission = useAdmissionRef();
  return useSelector(admission, (snapshot) => {
    const state = selectContext(admission, snapshot)?.units[unit];
    return state === 'waiting' || state === 'chunkFailed' ? state : 'open';
  });
};

/**
 * A ref callback that reports to the fold from the commit it is attached in: the urgent lanes' outputs when `urgent`,
 * and each of `units` that is running. On a hidden element beside a pane inside its Suspense boundary, it commits with
 * the pane; on one a layout renders for a unit it has no pane for, it ends that unit with the layout's own commit, so
 * the run goes on (rule 4).
 *
 * It changes with what it reports, and React calls a new ref callback in the commit that renders it, so each report
 * rides the commit that put it on screen. Without a fold it is `undefined`, and the caller renders no element.
 *
 * @param units - The units it reports a commit for.
 * @param urgent - Whether it reports the urgent lanes' outputs.
 * @returns The ref callback, or `undefined` without a fold.
 * @public
 */
export const useAdmissionCommitRef = (
  units: readonly AdmissionUnit[],
  urgent = false,
  // oxlint-disable-next-line no-restricted-types -- React passes null to a ref callback on detach.
): ((element: HTMLElement | null) => void) | undefined => {
  const admission = useAdmissionRef();
  const report = useSelector(admission, (snapshot) => {
    const context = selectContext(admission, snapshot);
    if (context === undefined) {
      return undefined;
    }
    const outputs = urgent ? urgentKey(selectAdmissionOutputs(context)) : '';
    return `${outputs}|${units.filter((unit) => context.units[unit] === 'running').join(',')}`;
  });
  const commitRef = useCallback(
    // oxlint-disable-next-line no-restricted-types -- React passes null to a ref callback on detach.
    (element: HTMLElement | null) => {
      if (element === null || admission === undefined || report === undefined) {
        return;
      }
      const [outputs = '', running = ''] = report.split('|');
      if (urgent) {
        admission.send({ type: 'admission.urgentCommitted', outputs });
      }
      const runningUnits = running.split(',');
      for (const unit of admissionUnits) {
        if (runningUnits.includes(unit)) {
          admission.send({ type: 'admission.unitCommitted', unit });
        }
      }
    },
    [admission, report, urgent],
  );
  return report === undefined ? undefined : commitRef;
};
