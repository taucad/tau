import { useModelAvailability } from '#hooks/use-project-availability.js';
import { PaneWaitSkeleton, ProjectWaitSkeleton } from '#routes/w.$workspace.$project/project-wait-skeleton.js';
import { useCallback, memo, useState, useMemo, useRef, useEffect } from 'react';
import type { RefObject } from 'react';
import { useSelector } from '@xstate/react';
import type { ActorRefFrom, SnapshotFrom } from 'xstate';
import { toast } from '@taucad/ui/components/sonner';
import {
  FloatingPanel,
  FloatingPanelContent,
  FloatingPanelContentBody,
  PaneHeader,
} from '#components/ui/floating-panel.js';
import { useKeybinding } from '@taucad/ui/components/keyboard';
import { ParametersPane } from '@taucad/workbench-panes/parameters/parameters-pane';
import { PaneHeaderSlots } from '@taucad/workbench-panes/paneview/pane-header-slots';
import { renderPaneTitleCapsule } from '#routes/w.$workspace.$project/title-capsule.js';
import type { ParametersEntryState, ParametersSource } from '@taucad/workbench-panes/parameters/parameters-source';
import { useProject, useParameterSetActor } from '#hooks/use-project.js';
import type { timeProgramStep } from '#telemetry/release-check-watch.js';
import { loadCode } from '@taucad/ui-core/lib/code-loading';
import { nextTableWait, tableWaitAfterLoad } from '#utils/table-wait.js';
import type { TableWait } from '#utils/table-wait.js';
import type { ParameterCommit, ParameterLevel } from '@taucad/viewer/parameters/rjsf-context';
import type { cadMachine } from '#machines/cad.machine.js';
import {
  isKernelFreeSample,
  isSampleAwaitingProgram,
  isUncommittedPreview,
  selectCadHasKernelFreeLane,
  selectCadHasAnchors,
  selectCadHasTable,
  selectIsTableOwed,
  selectCadParameterLevels,
  selectCadTablePreview,
} from '#machines/cad.machine.js';
import type { TableSample } from '#machines/parameter-lane.js';
import { useFeature } from '#flags/use-feature.js';
import { parameterRecordInputValues } from '@taucad/parameters';
import type { ParameterManifest } from '@taucad/parameters';
import type { FileParameterEntry, JSONValue } from '@taucad/types';
import type { ParameterSetService } from '@taucad/ui-core/services/parameter-set-service';
import { withPointerValue } from '@taucad/ui-core/services/parameter-set-service';
import { parameterActivityOf } from '#routes/w.$workspace.$project/parameter-activity.js';
import { projectWorkspaceKeyCombinations } from '#routes/w.$workspace.$project/project-workspace-context.js';
import { ProjectWorkbenchPanesHost } from '#routes/w.$workspace.$project/workbench-panes-host.js';
import type { parameterSetMachine } from '@taucad/parameters/set-machine';
import { useTourAnchor } from '#components/tour/tour-anchors.js';
import { reportTourAction } from '#components/tour/tour-actions.js';

const toggleParametersKeyCombination = projectWorkspaceKeyCombinations.parameters;

type ParameterSetActor = NonNullable<ReturnType<ParameterSetService['actor']>>;
type ParameterSetState = SnapshotFrom<typeof parameterSetMachine>;

const currentEntryOf = (state: ParameterSetState | undefined): FileParameterEntry | undefined =>
  state?.context.current?.entry;

const sameManifestRevision = (left: ParameterManifest | undefined, right: ParameterManifest | undefined): boolean =>
  left === right || (left?.revision !== undefined && left.revision === right?.revision);

/**
 * Ensure the entry's authority actor exists and follow it. `resolve` is idempotent; a retired actor
 * (rename rollback, delete and recreate, retried close) leaves the store and is resolved again.
 */
const useResolvedParameterActor = (
  entryPath: string,
  manifest: ParameterManifest | undefined,
): ParameterSetActor | undefined => {
  const { resolveParameterEntry } = useProject();
  const actor = useParameterSetActor(entryPath);
  // Resolve once per actor and manifest revision: a failed load stays on screen with its own retry,
  // so re-rendering with an equal manifest must not reload it again.
  const resolved = useRef<Readonly<{ actor: ParameterSetActor | undefined; revision: string }>>(undefined);
  useEffect(() => {
    if (manifest === undefined) {
      return;
    }
    const previous = resolved.current;
    if (actor !== undefined && previous?.actor === actor && previous.revision === manifest.revision) {
      return;
    }
    if (actor?.getSnapshot().context.current?.manifest.revision !== manifest.revision) {
      resolveParameterEntry(entryPath, manifest);
    }
    resolved.current = { actor, revision: manifest.revision };
  }, [actor, entryPath, manifest, resolveParameterEntry]);
  return actor;
};

const authorityFailureOf = (
  state: ParameterSetState | undefined,
): Readonly<{ code: string; message: string }> | undefined =>
  state?.matches({ open: 'disconnected' }) === true || state?.matches({ open: 'uncertain' }) === true
    ? state.context.diagnostic
    : undefined;

/** Longest last render that keeps a drag live on a kernel that cannot cancel a render. Milliseconds. */
const liveDragRenderBudget = 250;

/**
 * Whether this unit's last settled render took at most {@link liveDragRenderBudget}.
 *
 * Timed from the default subscription entering `rendering` to reaching `ready`.
 * Repeated rendering status for the same CAD attempt is ignored; a replaced attempt starts fresh.
 * A failed projection or one already running at mount is never counted.
 */
function useLastRenderWithinBudget(cadRef: ActorRefFrom<typeof cadMachine> | undefined): boolean {
  const [isWithinBudget, setIsWithinBudget] = useState(false);

  useEffect(() => {
    if (cadRef === undefined) {
      return undefined;
    }
    let selectedView = cadRef.getSnapshot().context.defaultView;
    let startedAt: number | undefined;
    let previousStatus: 'rendering' | 'ready' | 'error' | 'closed' | undefined;
    let startedAttempt: number | undefined;
    let startedEvaluationId: string | undefined;
    const listen = (view: typeof selectedView): (() => void) | undefined =>
      view?.on('status', (status) => {
        const { openAttempt, evaluation } = cadRef.getSnapshot().context;
        if (status === 'rendering') {
          if (
            previousStatus !== 'rendering' ||
            startedAttempt !== openAttempt ||
            startedEvaluationId !== evaluation?.id
          ) {
            startedAt = previousStatus === undefined ? undefined : performance.now();
            startedAttempt = openAttempt;
            startedEvaluationId = evaluation?.id;
          }
        } else {
          if (
            status === 'ready' &&
            startedAt !== undefined &&
            startedAttempt === openAttempt &&
            startedEvaluationId === evaluation?.id
          ) {
            setIsWithinBudget(performance.now() - startedAt <= liveDragRenderBudget);
          }
          startedAt = undefined;
        }
        previousStatus = status;
      });
    let unlisten = listen(selectedView);
    const subscription = cadRef.subscribe((snapshot: SnapshotFrom<typeof cadMachine>) => {
      if (snapshot.context.defaultView === selectedView) {
        return;
      }
      unlisten?.();
      selectedView = snapshot.context.defaultView;
      startedAt = undefined;
      previousStatus = undefined;
      startedAttempt = undefined;
      startedEvaluationId = undefined;
      unlisten = listen(selectedView);
    });
    return () => {
      subscription.unsubscribe();
      unlisten?.();
    };
  }, [cadRef]);

  return isWithinBudget;
}

/** Each model's count of parameter drags, which outlives the lanes that scrub it. */
const scrubGenerations = new WeakMap<WeakKey, { current: number }>();

/**
 * A model's count of parameter drags.
 *
 * @param unit - The model's CAD unit.
 * @returns The counter every scrub lane of that model shares.
 */
const scrubGenerationOf = (unit: WeakKey): { current: number } => {
  let generation = scrubGenerations.get(unit);
  if (generation === undefined) {
    generation = { current: 0 };
    scrubGenerations.set(unit, generation);
  }
  return generation;
};

type GeometryUnit = ActorRefFrom<typeof cadMachine>;

/** One sample of a drag; `isKernelFree` when it may not run the kernel. */
type HeldSample = Readonly<{ parameters: Record<string, unknown>; isKernelFree: boolean }>;

/**
 * What to send a unit for a sample, or `undefined` for one granted only without a kernel that would run it.
 * The record and the grant matter to a table alone.
 */
const selectSampleToSend = (
  unit: GeometryUnit,
  { parameters, isKernelFree }: HeldSample,
  readRecord: () => TableSample['record'],
): TableSample | undefined => {
  const snapshot = unit.getSnapshot();
  const sample = selectCadHasTable(snapshot) ? { parameters, record: readRecord(), isKernelFree } : { parameters };
  return isKernelFree && !isKernelFreeSample(snapshot, sample) ? undefined : sample;
};

const selectHasTable = (unit: GeometryUnit): boolean => selectCadHasTable(unit.getSnapshot());

const selectIsTablePreviewed = (unit: GeometryUnit): boolean => selectCadTablePreview(unit.getSnapshot()) !== undefined;

const selectIsPreviewUncommitted = (unit: GeometryUnit): boolean =>
  isUncommittedPreview(selectCadTablePreview(unit.getSnapshot()));

/** Whether a unit has kernel answers to estimate from. */
const selectHasAnchors = (unit: GeometryUnit): boolean => selectCadHasAnchors(unit.getSnapshot());

/** What times the steps of a drag for the count of release checks: nothing while the program lane is off or loading. */
function useStepTimer(isProgramLane: boolean): Readonly<RefObject<typeof timeProgramStep | undefined>> {
  const timer = useRef<typeof timeProgramStep | undefined>(undefined);
  useEffect(() => {
    if (!isProgramLane) {
      return undefined;
    }
    let isOn = true;
    const load = async (): Promise<void> => {
      try {
        const module = await loadCode(async () => import('#telemetry/release-check-watch.js'), { optional: true });
        timer.current = isOn ? module.timeProgramStep : undefined;
      } catch {
        // The drag goes on untimed.
      }
    };
    // async-iife: bootstrap — React effects cannot await the import; `isOn` owns its lifecycle.
    void load();
    return () => {
      isOn = false;
      timer.current = undefined;
    };
  }, [isProgramLane]);
  return timer;
}

/**
 * Drag-time dispatch for one geometry unit (D2).
 *
 * The pump holds the newest sample and hands it to the unit on an animation frame, but only while
 * no render is in flight: a sample per frame regardless of render cost starves the lane, because
 * every dispatch supersedes the render before it can settle (S2). Samples in between are dropped,
 * which is what latest-wins means. Nothing here is persisted; the released value is committed
 * through the ordinary checked write.
 *
 * A pane on a BRep view draws after the unit's own view has, so a sample that runs the kernel also waits until each such
 * pane shows the table of the one before, for at most 2 s ({@link nextTableWait}). Once one such wait has run out,
 * the rest of the gesture has none. The released value waits for nothing.
 *
 * Cancellation only matters at release, when the commit supersedes the last sample, so a kernel
 * that cannot cancel stays live while its last render fits the budget. A field on screen stays live
 * whatever its budget for the samples its uniform slots hold, because those run no kernel (WP-05), and
 * so does a BRep table for the samples its program answers; a sample they cannot hold (no slot, unit
 * text, a failed guard) would run the kernel, so past the budget it is dropped and the row previews it
 * alone. Otherwise `scrub` is absent and the row previews the value on its own. `endScrub` stays, so a
 * drag that loses the lane mid-gesture still ends the samples it sent.
 *
 * A table that comes on screen under a held drag, as an earlier release's does, ends the preview of the
 * one before it. The held value is then sent again, so the picture does not wait for the pointer; nor does it
 * when the drag began before the table had its program.
 *
 * A drag that began while the table is being checked against the last program, or before its own program is there, waits
 * for at most {@link liveDragRenderBudget}. The kernel then answers one sample, and the next waits as long for the program
 * of that sample's build, which takes the drag over. The unit ends these waits after a few that bring no program.
 *
 * While the kernel is at work on a sample, a unit with answers to draw from is also told where the pointer has got to:
 * it may show an estimate there. That is no request, and the kernel is sent the same samples as without it.
 */
function useScrubDispatch(
  cadRef: ActorRefFrom<typeof cadMachine> | undefined,
  readRecord: () => Readonly<Record<string, JSONValue>> | undefined,
  isProgramLane: boolean,
): Pick<ParameterCommit, 'scrub' | 'endScrub' | 'followsScrub'> {
  const isCooperative = useSelector(cadRef, (state) => {
    const kernelId = state?.context.activeKernelId;
    return (
      kernelId !== undefined &&
      state?.context.capabilities?.renderCapabilities[kernelId]?.cancellation === 'cooperative'
    );
  });
  const isLastRenderWithinBudget = useLastRenderWithinBudget(cadRef);
  // With a table on screen and no program yet, a held drag's samples still say what to draw once it comes.
  const hasKernelFreeLane = useSelector(
    cadRef,
    (state) => state !== undefined && (selectCadHasKernelFreeLane(state) || selectCadHasTable(state)),
  );
  const isKernelLive = isCooperative || isLastRenderWithinBudget;

  const pending = useRef<HeldSample | undefined>(undefined);
  /** The held gesture's last sample while a table draws it or has yet to, and what stops watching for that. */
  const held = useRef<Readonly<{ sample: HeldSample; unwatch: () => void }> | undefined>(undefined);
  const frame = useRef<number | undefined>(undefined);
  /** The frame time at which the sample in hand began to wait for a table's program or check. Milliseconds. */
  const programAwaitedSince = useRef<number | undefined>(undefined);
  /** Where the gesture is with its waits for the panes to show the last sample's table. */
  const tableWait = useRef<TableWait>(undefined);
  /** The sample last shown ahead of the kernel. */
  const estimated = useRef<HeldSample | undefined>(undefined);
  /** The held gesture's number, which it has from the first sample it sent on. */
  const activeGeneration = useRef<number | undefined>(undefined);

  const stepTimer = useStepTimer(isProgramLane);

  const lane = useMemo(() => {
    const unit = cadRef;
    /* The model's own count of drags, shared by every lane it has had: a lane that went with its release still
       pending must see a later lane's drag as newer, or its late restore would clear that drag's preview. */
    const latestGeneration = unit === undefined ? { current: 0 } : scrubGenerationOf(unit);
    const clearPending = (): void => {
      pending.current = undefined;
      programAwaitedSince.current = undefined;
      tableWait.current = undefined;
      if (frame.current !== undefined) {
        cancelAnimationFrame(frame.current);
        frame.current = undefined;
      }
    };
    const stopWatching = (): void => {
      held.current?.unwatch();
      held.current = undefined;
    };
    /**
     * Keep the gesture's last sample while a pane has a table, and send it whenever none is previewed: the next table,
     * or the first program, may be on its way.
     */
    const holdSample = (sample: HeldSample): void => {
      if (unit === undefined || !selectHasTable(unit)) {
        return;
      }
      if (held.current !== undefined) {
        held.current = { ...held.current, sample };
        return;
      }
      const subscription = unit.subscribe((snapshot) => {
        if (selectCadTablePreview(snapshot) === undefined && held.current !== undefined) {
          pending.current ??= held.current.sample;
          frame.current ??= requestAnimationFrame(pump);
        }
      });
      held.current = {
        sample,
        unwatch: () => {
          subscription.unsubscribe();
        },
      };
    };
    /** The sample stays for the kernel, and the picture need not wait for that where the unit has answers to draw from. */
    const showAhead = (shownUnit: GeometryUnit, next: HeldSample): void => {
      if (estimated.current === next || activeGeneration.current === undefined) {
        return;
      }
      estimated.current = next;
      const sample = selectHasAnchors(shownUnit) ? selectSampleToSend(shownUnit, next, readRecord) : undefined;
      if (sample !== undefined) {
        shownUnit.send({ type: 'estimateParameters', sample });
      }
    };
    function pump(now: DOMHighResTimeStamp): void {
      frame.current = undefined;
      if (pending.current === undefined || unit === undefined) {
        return;
      }
      const snapshot = unit.getSnapshot();
      if (snapshot.hasTag('cad-loading')) {
        // A load is no part of the wait: the table it ends with has a program and a check of its own.
        programAwaitedSince.current = undefined;
        tableWait.current = tableWaitAfterLoad(tableWait.current);
        showAhead(unit, pending.current);
        frame.current = requestAnimationFrame(pump);
        return;
      }
      const next = pending.current;
      const sample = selectSampleToSend(unit, next, readRecord);
      const { wait, isHeld } = nextTableWait(tableWait.current, {
        now,
        isOwed: sample !== undefined && selectIsTableOwed(snapshot) && !isKernelFreeSample(snapshot, sample),
      });
      tableWait.current = wait;
      if (isHeld) {
        showAhead(unit, next);
        frame.current = requestAnimationFrame(pump);
        return;
      }
      if (sample !== undefined && isSampleAwaitingProgram(snapshot, sample)) {
        programAwaitedSince.current ??= now;
        if (now - programAwaitedSince.current < liveDragRenderBudget) {
          frame.current = requestAnimationFrame(pump);
          return;
        }
      }
      programAwaitedSince.current = undefined;
      pending.current = undefined;
      // A sample granted only without a kernel is checked again against what it reaches: a rebuild while it waited may
      // have changed the slots or the program, and a sample they no longer hold would run the kernel.
      if (sample === undefined) {
        holdSample(next);
        return;
      }
      // A step the panes refuse ends its preview within the send, which is no new table to send it for.
      stopWatching();
      activeGeneration.current ??= ++latestGeneration.current;
      const send = (): void => {
        unit.send({ type: 'scrubParameters', ...sample });
      };
      if (stepTimer.current === undefined) {
        send();
      } else {
        stepTimer.current(unit, send);
      }
      if (selectIsTablePreviewed(unit)) {
        holdSample(next);
      }
    }
    return {
      scrub(
        field: Readonly<{ pointer: string; value: JSONValue }>,
        options: Readonly<{ isKernelFree?: boolean }> = {},
      ): void {
        const sample = {
          parameters: withPointerValue({}, field.pointer, field.value),
          isKernelFree: options.isKernelFree === true,
        };
        // Dropped here, a sample no slot and no program holds leaves the one queued before it.
        if (unit !== undefined && selectSampleToSend(unit, sample, readRecord) === undefined) {
          holdSample(sample);
          return;
        }
        pending.current = sample;
        frame.current ??= requestAnimationFrame(pump);
      },
      /** Whether a sample would be drawn with no kernel run, so the model follows the drag past the budget. */
      follows: (field: Readonly<{ pointer: string; value: JSONValue }>): boolean =>
        unit !== undefined &&
        selectSampleToSend(
          unit,
          { parameters: withPointerValue({}, field.pointer, field.value), isKernelFree: true },
          readRecord,
        ) !== undefined,
      async stop(final?: Promise<boolean>): Promise<void> {
        const completed = activeGeneration.current;
        activeGeneration.current = undefined;
        clearPending();
        stopWatching();
        if (completed === undefined) {
          return;
        }
        if (final === undefined) {
          unit?.send({ type: 'restoreParameters' });
          return;
        }
        const committed = await final;
        if (latestGeneration.current !== completed) {
          return;
        }
        // A final that found its value already in the record writes nothing, so no build ends the preview.
        if (!committed || (unit !== undefined && selectIsPreviewUncommitted(unit))) {
          unit?.send({ type: 'restoreParameters' });
        } else if (unit !== undefined && selectHasAnchors(unit)) {
          // Nor does one end an estimate then. A commit has ended the drag already, and this says nothing to it.
          unit.send({ type: 'estimateParameters', sample: undefined });
        }
      },
      dispose(): void {
        /* A lane that goes while its drag is live (the pane turned to another model) gets no release: the samples it
           sent would stay on the model, so it takes them back itself. */
        const interrupted = activeGeneration.current;
        activeGeneration.current = undefined;
        clearPending();
        stopWatching();
        if (interrupted !== undefined) {
          unit?.send({ type: 'restoreParameters' });
        }
      },
    };
  }, [cadRef, readRecord, stepTimer]);

  useEffect(() => {
    return () => {
      lane.dispose();
    };
  }, [lane]);

  return useMemo(() => {
    if (cadRef === undefined) {
      return {};
    }
    if (isKernelLive) {
      return { scrub: lane.scrub, endScrub: lane.stop };
    }
    if (!hasKernelFreeLane) {
      return { endScrub: lane.stop };
    }
    return {
      scrub(field: Readonly<{ pointer: string; value: JSONValue }>): void {
        lane.scrub(field, { isKernelFree: true });
      },
      followsScrub: lane.follows,
      endScrub: lane.stop,
    };
  }, [cadRef, hasKernelFreeLane, isKernelLive, lane]);
}

// ---------------------------------------------------------------------------
// The Parameters pane source over the project
// ---------------------------------------------------------------------------

/** Every admitted geometry unit has a section; a view of an entry with no unit has none. */
function useProjectParameterEntryPaths(): readonly string[] {
  const { geometryUnits } = useProject();
  return useMemo(() => [...geometryUnits.keys()], [geometryUnits]);
}

/** The unit's manifest (by revision, so an equal republish re-renders nothing), and its authority actor's record. */
function useProjectParameterEntry(entryPath: string): ParametersEntryState {
  const { geometryUnits } = useProject();
  // The kernel republishes an equal manifest after every render; comparing revisions keeps the
  // section (and every row under it) from re-rendering on that notification.
  const manifest = useSelector(
    geometryUnits.get(entryPath),
    (state) => state?.context.parameterManifest,
    sameManifestRevision,
  );
  const actor = useResolvedParameterActor(entryPath, manifest);
  const entry = useSelector(actor, currentEntryOf);
  const authorityFailure = useSelector(actor, authorityFailureOf);
  const failure = manifest !== undefined && actor !== undefined ? authorityFailure : undefined;
  return useMemo(() => ({ manifest, entry, failure }), [entry, failure, manifest]);
}

const selectParameterLevel = (
  unit: GeometryUnit,
  record: TableSample['record'],
  pointer: string,
): ParameterLevel | undefined => selectCadParameterLevels(unit.getSnapshot(), record)[pointer];

/**
 * The unit's levels, which it has only while a pane shows its table; `undefined` without a unit to ask. They depend on
 * the record too, which can change before the unit hears of it.
 */
function useParameterLevels(
  cadRef: GeometryUnit | undefined,
  recordRef: ParameterSetActor | undefined,
  readRecord: () => TableSample['record'],
): ParameterCommit['levels'] {
  return useMemo(
    () =>
      cadRef === undefined
        ? undefined
        : {
            level: (pointer) => selectParameterLevel(cadRef, readRecord(), pointer),
            subscribe(listener) {
              const subscriptions = [cadRef.subscribe(listener), recordRef?.subscribe(listener)];
              return () => {
                for (const subscription of subscriptions) {
                  subscription?.unsubscribe();
                }
              };
            },
          },
    [cadRef, readRecord, recordRef],
  );
}

/** One copy of an entry's values for as long as it is the record: every row reads them on every snapshot. */
const recordValues = new WeakMap<FileParameterEntry, Readonly<Record<string, JSONValue>>>();
const recordValuesOf = (entry: FileParameterEntry): Readonly<Record<string, JSONValue>> => {
  const values = recordValues.get(entry) ?? parameterRecordInputValues(entry);
  recordValues.set(entry, values);
  return values;
};

function useProjectParameterScrub(
  entryPath: string,
): Pick<ParameterCommit, 'scrub' | 'endScrub' | 'followsScrub' | 'levels'> {
  const { geometryUnits, parameterService } = useProject();
  // The whole record: a commit whose table is not on screen yet has already changed it.
  const readRecord = useCallback(() => {
    const current = parameterService.snapshot(entryPath);
    return current === undefined ? undefined : recordValuesOf(current.entry);
  }, [entryPath, parameterService]);
  const cadRef = geometryUnits.get(entryPath);
  const isProgramLane = useFeature('parameterLane');
  const scrub = useScrubDispatch(cadRef, readRecord, isProgramLane);
  const recordRef = useParameterSetActor(entryPath);
  // Off, no row observes the unit.
  const levels = useParameterLevels(isProgramLane ? cadRef : undefined, recordRef, readRecord);
  return useMemo(() => ({ ...scrub, levels }), [levels, scrub]);
}

/**
 * The Parameters pane source over the project: its geometry units, their parameter-set actors and the project's
 * parameter, viewer and editor actions.
 *
 * @returns The source, stable while the project's services are.
 */
function useProjectParametersSource(): ParametersSource {
  const {
    parameterService,
    projectRef,
    editorRef,
    geometryUnits,
    setGeometryUnitParameters,
    editGeometryUnitParameters,
    switchParameterGroup,
    createParameterGroup,
    deleteParameterGroup,
    renameParameterGroup,
  } = useProject();
  return useMemo(
    (): ParametersSource => ({
      useEntryPaths: useProjectParameterEntryPaths,
      useEntry: useProjectParameterEntry,
      target: (entryPath) => parameterService.target(entryPath),
      commitValue: async (entryPath, manifest, field) => {
        /* A committed value is what the product tour's Parameters tip is about. */
        reportTourAction('adjust');
        return parameterService.commitValue(parameterService.target(entryPath), manifest, field);
      },
      editValues: (entryPath, manifest, { values, base }) => {
        reportTourAction('adjust');
        editGeometryUnitParameters(entryPath, manifest, { values: { ...values }, base: { ...base } });
      },
      replaceValues: (entryPath, manifest, values) => {
        setGeometryUnitParameters(entryPath, manifest, { ...values });
      },
      retry: (entryPath, manifest) => {
        if (manifest !== undefined) {
          parameterService.actor(entryPath)?.send({ type: 'resolve', resolution: manifest.identity.resolution });
        }
      },
      resetRecord: async (entryPath) => parameterService.resetRecord(entryPath),
      reportError: (message) => {
        toast.error(message);
      },
      drafts: {
        draft: ({ entryPath, group, pointer }) =>
          parameterService.draft({ target: parameterService.target(entryPath), group, pointer }),
        setDraft: ({ entryPath, group, pointer }, draft) => {
          parameterService.setDraft({ target: parameterService.target(entryPath), group, pointer }, draft);
        },
        subscribe: parameterService.subscribeDrafts,
      },
      useScrub: useProjectParameterScrub,
      groups: {
        select: switchParameterGroup,
        create: (entryPath, manifest, { group, values }) => {
          createParameterGroup(entryPath, manifest, {
            groupName: group,
            ...(values === undefined ? {} : { values: { ...values } }),
          });
        },
        rename: (entryPath, manifest, { group, nextGroup }) => {
          renameParameterGroup(entryPath, manifest, { oldName: group, newName: nextGroup });
        },
        delete: deleteParameterGroup,
      },
      openInViewer: (entryPath) => {
        projectRef.send({ type: 'openInViewer', entryPath });
      },
      openInEditor: (entryPath) => {
        editorRef.send({ type: 'openFile', path: entryPath, source: 'user' });
      },
      closeEntry: (entryPath) => {
        projectRef.send({ type: 'destroyGeometryUnit', entryPath });
      },
      reportActivity: (entryPath, activity) => {
        const unit = geometryUnits.get(entryPath);
        if (unit !== undefined) {
          parameterActivityOf(unit).set(activity);
        }
      },
      ManifestWait: ParametersManifestWait,
    }),
    [
      geometryUnits,
      createParameterGroup,
      deleteParameterGroup,
      editorRef,
      parameterService,
      projectRef,
      renameParameterGroup,
      editGeometryUnitParameters,
      setGeometryUnitParameters,
      switchParameterGroup,
    ],
  );
}

/** An entry's rows while its parameter manifest arrives: the parameter form's shape, no words (rule 15). */
function ParametersManifestWait(): React.JSX.Element {
  return <PaneWaitSkeleton shape='fields' label='Parameters' />;
}

function ProjectParametersPane(): React.JSX.Element {
  const parameters = useProjectParametersSource();
  // The parameters pane declares no person-level setting.
  const sources = useMemo(() => ({ parameters, usePaneSetting: undefined }), [parameters]);
  return (
    <ProjectWorkbenchPanesHost sources={sources}>
      <ParametersPane />
    </ProjectWorkbenchPanesHost>
  );
}

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------

export const ChatParameters = memo(function (props: {
  readonly className?: string;
  readonly isExpanded?: boolean;
  readonly setIsExpanded?: (value: boolean | ((current: boolean) => boolean)) => void;
}) {
  const { className, isExpanded = true, setIsExpanded } = props;

  const toggleParametersOpen = useCallback(() => {
    setIsExpanded?.((current) => !current);
  }, [setIsExpanded]);

  const { formattedKeyCombination: formattedParametersKeyCombination } = useKeybinding(
    toggleParametersKeyCombination,
    toggleParametersOpen,
  );

  /* Rule 6, one header: docked in a phone drawer the pane hands its title and actions to the header's slots
     (`PaneHeader` renders them); on desktop no slot is rendered and the pane keeps its own section headers. */
  return (
    <FloatingPanel isOpen={isExpanded} side='right' className={className} onOpenChange={setIsExpanded}>
      <PaneHeaderSlots renderTitle={renderPaneTitleCapsule}>
        <FloatingPanelContent>
          <PaneHeader title='Parameters' closeShortcut={formattedParametersKeyCombination} />

          <FloatingPanelContentBody className='overflow-y-hidden'>
            <ParametersPanelBody />
          </FloatingPanelContentBody>
        </FloatingPanelContent>
      </PaneHeaderSlots>
    </FloatingPanel>
  );
});

export function ParametersPanelBody(): React.JSX.Element {
  const availability = useModelAvailability();
  /* The product tour's Parameters tip is placed beside this pane. */
  const parametersAnchor = useTourAnchor('parameters');
  return (
    <div ref={parametersAnchor} className='flex size-full min-h-0 flex-col'>
      {availability === 'ready' ? (
        <ProjectParametersPane />
      ) : (
        <ProjectWaitSkeleton state={availability} shape='fields' label='Parameters' />
      )}
    </div>
  );
}
