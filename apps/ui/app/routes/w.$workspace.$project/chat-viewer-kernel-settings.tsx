import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSelector } from '@xstate/react';
import type { ActorRefFrom, SnapshotFrom } from 'xstate';
import { workbenchRecords } from '@taucad/workbench';
import { findBoardSideOption, KernelSettings, kernelSettingsGroups } from '@taucad/viewer/cad/kernel-settings';
import { useProject } from '#hooks/use-project.js';
import { selectCadEvaluateOptions, selectCadEvaluation } from '#machines/cad.machine.js';
import type { cadMachine } from '#machines/cad.machine.js';
import {
  discardLiveViewOptions,
  setLiveViewOptions,
  useLiveViewOptions,
} from '#workbench-records/live-view-options.js';
import type { LiveViewOptions } from '#workbench-records/live-view-options.js';
import { newViewRecord } from '@taucad/workbench-panes/records/view-record';
import { useWorkbenchViewCommands } from '#workbench-records/view-actions.js';
import { defaultWorkbenchView } from '#lib/workbench-view.js';
import { useFieldViewDrawable } from '#lib/field-view-support.js';
import type { WorkbenchViewId } from '@taucad/workbench';

const noOptions: Record<string, unknown> = {};

const selectOptionalCadEvaluation = (
  snapshot: SnapshotFrom<typeof cadMachine> | undefined,
): ReturnType<typeof selectCadEvaluation> | undefined => (snapshot ? selectCadEvaluation(snapshot) : undefined);

/** How long setting edits rest before the view record is written; closing the menu writes at once. */
export const viewOptionsSaveDelay = 300;

/** The viewer pane a kernel view's options belong to: its view record's id and the entry it renders. */
type ViewerPaneView = Readonly<{
  viewId: WorkbenchViewId;
  entryPath: string;
}>;

/**
 * Kernel settings for the view this pane shows, inside the viewer settings menu: nothing when the view declares no
 * options. Each edit re-renders the view at once through the pane's live draft; the record is written once edits rest,
 * so a drag re-renders every frame without a file write per frame.
 */
export function ViewerKernelSettings({
  viewId,
  entryPath,
  cadActor,
}: ViewerPaneView & {
  readonly cadActor: ActorRefFrom<typeof cadMachine>;
}): React.JSX.Element | undefined {
  const evaluation = useSelector(cadActor, selectCadEvaluation);
  const fieldDrawable = useFieldViewDrawable();
  const { viewRecords } = useProject();
  const viewCommands = useWorkbenchViewCommands();
  const liveOptions = useLiveViewOptions(viewId);
  const record = viewRecords.get(viewId);
  const views = evaluation?.success ? evaluation.views : [];
  const offered = record?.selectedKernelView
    ? views.find((view) => view.id === record.selectedKernelView)
    : defaultWorkbenchView(views, fieldDrawable);
  const options = offered?.options;
  const state = offered ? record?.kernelViews?.find((view) => view.id === offered.id) : undefined;
  const offeredId = offered?.id;
  const values =
    offeredId !== undefined && liveOptions?.viewId === offeredId ? liveOptions.options : (state?.options ?? noOptions);
  // A deprecated option stays listed while the view still sets it, so it can be reset.
  const groups = useMemo(
    () => (options ? kernelSettingsGroups(options.schema, options.defaults, values) : []),
    [options, values],
  );
  // Evaluate options are the document's: a change re-evaluates it, so edits rest before they are sent.
  /* A failed evaluation offers nothing, yet an option may be what failed it: the last offer stays so the setting and its
   * Reset remain reachable. The CAD unit clears its options when its file or kernel changes. */
  const [evaluateOffer, setEvaluateOffer] =
    useState<Extract<NonNullable<typeof evaluation>, { success: true }>['evaluateOptions']>();
  if (evaluation?.success && evaluation.evaluateOptions !== evaluateOffer) {
    setEvaluateOffer(evaluation.evaluateOptions);
  }
  const evaluateDefaults = evaluateOffer?.defaults ?? {};
  const evaluateGroups = useMemo(
    () => (evaluateOffer ? kernelSettingsGroups(evaluateOffer.schema, evaluateOffer.defaults) : []),
    [evaluateOffer],
  );
  const evaluateOptions = useSelector(cadActor, selectCadEvaluateOptions);
  const [evaluateDraft, setEvaluateDraft] = useState<Record<string, unknown>>();
  const pendingEvaluate = useRef<{
    readonly next: Record<string, unknown>;
    readonly timer: ReturnType<typeof setTimeout>;
  }>(undefined);
  const flushEvaluate = useCallback((): void => {
    const pending = pendingEvaluate.current;
    if (!pending) {
      return;
    }
    clearTimeout(pending.timer);
    pendingEvaluate.current = undefined;
    cadActor.send({
      type: 'setEvaluateOptions',
      evaluateOptions: pending.next,
    });
    setEvaluateDraft(undefined);
  }, [cadActor]);
  const sendEvaluate = (next: Record<string, unknown>, restDelay: number): void => {
    setEvaluateDraft(next);
    clearTimeout(pendingEvaluate.current?.timer);
    pendingEvaluate.current = {
      next,
      timer: setTimeout(flushEvaluate, restDelay),
    };
  };
  // Closing the menu sends an edit still resting, as it writes a resting view option.
  useEffect(() => flushEvaluate, [flushEvaluate]);

  // The save travels with its edit, so `flush` stays stable and the unmount cleanup runs only when the menu closes.
  const pendingSave = useRef<{
    readonly draft: LiveViewOptions;
    readonly save: (draft: LiveViewOptions) => Promise<void>;
    readonly timer: ReturnType<typeof setTimeout>;
  }>(undefined);
  /* The record is the durable copy; the live draft keeps the viewer on what the menu shows until the pane sees the
   * record hold it (`settleLiveViewOptions` in the viewer), and a newer draft stays in place. */
  const save = async (draft: LiveViewOptions): Promise<void> =>
    saveViewOptions({ viewCommands, viewId, entryPath }, draft);
  const flush = useCallback((): void => {
    const pending = pendingSave.current;
    if (!pending) {
      return;
    }
    clearTimeout(pending.timer);
    pendingSave.current = undefined;
    void pending.save(pending.draft);
  }, []);
  // The menu unmounts its rows when it closes, which writes any edit still resting.
  useEffect(() => flush, [flush]);

  const evaluateSettings =
    evaluateGroups.length > 0 ? (
      <KernelSettings
        groups={evaluateGroups}
        values={evaluateDraft ?? evaluateOptions}
        defaults={evaluateDefaults}
        onChange={(next) => {
          sendEvaluate(next, viewOptionsSaveDelay);
        }}
        onReset={() => {
          // Unset options take the kernel's own defaults, which may depend on others (a picovoxel lane).
          sendEvaluate({}, 0);
        }}
      />
    ) : undefined;
  if (!offered || !options || groups.length === 0) {
    return evaluateSettings;
  }
  const change = (next: Record<string, unknown>): void => {
    const draft = { viewId: offered.id, options: next };
    setLiveViewOptions(viewId, draft);
    clearTimeout(pendingSave.current?.timer);
    pendingSave.current = {
      draft,
      save,
      timer: setTimeout(flush, viewOptionsSaveDelay),
    };
  };
  return (
    <>
      <KernelSettings
        groups={groups}
        values={values}
        defaults={options.defaults}
        onChange={change}
        onReset={() => {
          change(options.defaults);
          flush();
        }}
      />
      {evaluateSettings}
    </>
  );
}

type ViewOptionsTarget = {
  readonly viewCommands: ReturnType<typeof useWorkbenchViewCommands>;
  readonly viewId: WorkbenchViewId;
  readonly entryPath: string;
};

/** Writes a kernel view's options into the view record, dropping the live draft when the write fails. */
async function saveViewOptions(target: ViewOptionsTarget, draft: LiveViewOptions): Promise<void> {
  const { viewCommands, viewId, entryPath } = target;
  const saved = await viewCommands.edit(viewId, (current) => {
    const nextRecord = current ?? newViewRecord(entryPath);
    const states = nextRecord.kernelViews ?? [];
    const prior = states.find((view) => view.id === draft.viewId) ?? {
      id: draft.viewId,
    };
    return workbenchRecords.view.schema.parse({
      ...nextRecord,
      kernelViews: [...states.filter((view) => view.id !== draft.viewId), { ...prior, options: draft.options }],
    });
  });
  if (!saved) {
    discardLiveViewOptions(viewId, draft);
  }
}

/**
 * The bar's Flip for a pane whose view declares a board-side option (`x-tau-role: 'board-side'`): it sets the other
 * side on the view's options, which re-renders the picture from the kernel and writes the record at once. Undefined
 * when the view offers no such option.
 */
export function useBoardFlip({
  viewId,
  entryPath,
  cadActor,
}: ViewerPaneView & {
  readonly cadActor: ActorRefFrom<typeof cadMachine> | undefined;
}): (() => void) | undefined {
  const evaluation = useSelector(cadActor, selectOptionalCadEvaluation);
  const fieldDrawable = useFieldViewDrawable();
  const { viewRecords } = useProject();
  const viewCommands = useWorkbenchViewCommands();
  const liveOptions = useLiveViewOptions(viewId);
  const record = viewRecords.get(viewId);
  const views = evaluation?.success ? evaluation.views : [];
  const offered = record?.selectedKernelView
    ? views.find((view) => view.id === record.selectedKernelView)
    : defaultWorkbenchView(views, fieldDrawable);
  const options = offered?.options;
  const side = useMemo(() => (options ? findBoardSideOption(options.schema, options.defaults) : undefined), [options]);
  if (!offered || !side) {
    return undefined;
  }
  const values =
    liveOptions?.viewId === offered.id
      ? liveOptions.options
      : (record?.kernelViews?.find((view) => view.id === offered.id)?.options ?? noOptions);
  return () => {
    const current = values[side.key] ?? side.defaultValue;
    const [top, bottom] = side.values;
    const draft = { viewId: offered.id, options: { ...values, [side.key]: current === bottom ? top : bottom } };
    setLiveViewOptions(viewId, draft);
    void saveViewOptions({ viewCommands, viewId, entryPath }, draft);
  };
}
