/**
 * The page's side of the admission fold (STO-25 E2c), behind the `admissionOrder` flag: a pane reads whether its unit
 * may mount, and reports its commit from where it commits, through a ref callback React calls in that commit. Nothing
 * here sends from an effect, and nothing here adds a component, so with the flag off the page renders as before.
 *
 * The fold and every function that reads it arrive in the fold's own chunk (`AdmissionKit`), which only the flag
 * loads: this module holds no part of it, so the page's critical chunks hold none of the fold. Without a fold (the flag
 * off, a shared workbench, or a fold chunk that could not load) every gate is open and nothing is reported; while its
 * chunk loads, every gate waits and nothing is reported.
 *
 * @module
 */
import { createContext, useCallback, useContext, useSyncExternalStore } from 'react';
import { useSelector } from '@xstate/react';
import type { AdmissionContext, AdmissionUnit } from '#machines/admission.logic.js';
import type { AdmissionKit } from '#runtime/project-runtime.admission.js';
import type { OutboxView } from '#runtime/project-runtime.outbox.js';

/** Whether a unit's pane mounts: `open` (admitted, or no fold), `waiting`, or `chunkFailed` (the viewer's failure). @public */
export type AdmissionGate = 'open' | 'waiting' | 'chunkFailed';

/** The open project's fold as the page reads it: its kit, `pending` while its chunk loads, `undefined` without one. @public */
export type PageAdmission = AdmissionKit | 'pending' | undefined;

/**
 * The open project's admission fold, `undefined` while the `admissionOrder` flag is off. The project's provider gives
 * it: `pending`, then the kit, never replaced, so a pane reading it re-renders once when the fold starts.
 *
 * @public
 */
export const admissionRefContext = createContext<PageAdmission>(undefined);

/**
 * @returns The open project's fold kit, once it runs.
 * @public
 */
export const useAdmissionKit = (): AdmissionKit | undefined => {
  const admission = useContext(admissionRefContext);
  return admission === 'pending' ? undefined : admission;
};

/* No fold, no context: the snapshot is not read at all then. */
const selectContext = (
  kit: AdmissionKit | undefined,
  snapshot: ReturnType<AdmissionKit['ref']['getSnapshot']> | undefined,
): AdmissionContext | undefined => (kit === undefined ? undefined : snapshot?.context);

/**
 * Whether a unit's pane may mount now.
 *
 * @param unit - The unit.
 * @returns Its gate; `open` without a fold, `waiting` while its chunk loads.
 * @public
 */
export const useAdmissionGate = (unit: AdmissionUnit): AdmissionGate => {
  const admission = useContext(admissionRefContext);
  const kit = admission === 'pending' ? undefined : admission;
  const gate = useSelector(kit?.ref, (snapshot): AdmissionGate => {
    const state = selectContext(kit, snapshot)?.units[unit];
    return state === 'waiting' || state === 'chunkFailed' ? state : 'open';
  });
  return admission === 'pending' ? 'waiting' : gate;
};

/**
 * A ref callback that reports to the fold from the commit it is attached in: the urgent lanes' outputs when `urgent`,
 * and each of `units` that is running. On a hidden element beside a pane inside its Suspense boundary, it commits with
 * the pane; on one a layout renders for a unit it has no pane for, it ends that unit with the layout's own commit, so
 * the run goes on (rule 4).
 *
 * It changes with what it reports, and React calls a new ref callback in the commit that renders it, so each report
 * rides the commit that put it on screen. Without a running fold it is `undefined`, and the caller renders no element.
 *
 * @param units - The units it reports a commit for.
 * @param source - What commits, for the unit's end mark (`tau.admission.<unit>.end`).
 * @param urgent - Whether it reports the urgent lanes' outputs.
 * @returns The ref callback, or `undefined` without a running fold.
 * @public
 */
export const useAdmissionCommitRef = (
  units: readonly AdmissionUnit[],
  source: string,
  urgent = false,
  // oxlint-disable-next-line no-restricted-types -- React passes null to a ref callback on detach.
): ((element: HTMLElement | null) => void) | undefined => {
  const kit = useAdmissionKit();
  const report = useSelector(kit?.ref, (snapshot) => {
    const context = selectContext(kit, snapshot);
    if (kit === undefined || context === undefined) {
      return undefined;
    }
    const outputs = urgent ? kit.urgentKey(context) : '';
    return `${outputs}|${units.filter((unit) => context.units[unit] === 'running').join(',')}`;
  });
  const commitRef = useCallback(
    // oxlint-disable-next-line no-restricted-types -- React passes null to a ref callback on detach.
    (element: HTMLElement | null) => {
      if (element === null || kit === undefined || report === undefined) {
        return;
      }
      const [outputs = '', running = ''] = report.split('|');
      if (urgent) {
        kit.commitUrgent(outputs);
      }
      const runningUnits = running.split(',');
      for (const unit of units) {
        if (runningUnits.includes(unit)) {
          kit.endUnit({ unit, outcome: 'committed', source });
        }
      }
    },
    [kit, report, source, units, urgent],
  );
  return report === undefined ? undefined : commitRef;
};

/**
 * A ref callback that hands the input lane (E2d) the page's served composer input: the element it is attached to
 * marks the page that shows this project, so the lane listens to that page's input and no other project's lane does.
 * Without a running fold with an input lane it is `undefined`, and the caller renders no element.
 *
 * @returns The ref callback, or `undefined`.
 * @public
 */
// oxlint-disable-next-line no-restricted-types -- React passes null to a ref callback on detach.
export const useAdmissionOutboxRef = (): ((element: HTMLElement | null) => void) | undefined => {
  const outbox = useAdmissionKit()?.outbox;
  const outboxRef = useCallback(
    // oxlint-disable-next-line no-restricted-types -- React passes null to a ref callback on detach.
    (element: HTMLElement | null) => {
      outbox?.attach(element !== null);
    },
    [outbox],
  );
  return outbox === undefined ? undefined : outboxRef;
};

/**
 * Whether the open project's fold runs the input lane (E2d, the `admissionOrder` flag): its served input's text is
 * unbound, and keeps a different stored draft of the chat it binds to.
 *
 * @returns True with an input lane.
 * @public
 */
export const useAdmissionInputLane = (): boolean => useAdmissionKit()?.outbox !== undefined;

const noOutbox = (): (() => void) => () => undefined;
const noView = (): undefined => undefined;

/**
 * What the input lane (E2d) shows before the chat binds: the outbox's unsent messages.
 *
 * @returns The view, or `undefined` without a running fold with an input lane.
 * @public
 */
export const useAdmissionOutboxView = (): OutboxView | undefined => {
  const outbox = useAdmissionKit()?.outbox;
  return useSyncExternalStore(outbox?.subscribe ?? noOutbox, outbox?.getSnapshot ?? noView, noView);
};

/** Why the input lane's queued messages wait: the chats, the chat, the binding deadline, or nothing yet. @public */
export type AdmissionQueuedWait = 'chats' | 'chat' | 'stalled' | 'none';

/**
 * Why queued messages still wait (E2d, P37): the chats failed to load, the focused chat failed to open, or the
 * composer-binding deadline ran out; `none` while they simply wait, or without a fold.
 *
 * @returns The typed reason.
 * @public
 */
export const useAdmissionQueuedWait = (): AdmissionQueuedWait => {
  const kit = useAdmissionKit();
  return useSelector(kit?.ref, (snapshot): AdmissionQueuedWait => {
    const context = selectContext(kit, snapshot);
    if (context === undefined) {
      return 'none';
    }
    if (context.chats === 'failed' && !context.chatsOnce) {
      return 'chats';
    }
    if (context.focused === 'error') {
      return 'chat';
    }
    return context.bindingStalled && context.chatsOnce ? 'stalled' : 'none';
  });
};
