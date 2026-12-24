import { useModelAvailability } from '#hooks/use-project-availability.js';
import { PaneWaitSkeleton, ProjectWaitSkeleton } from '#routes/w.$workspace.$project/project-wait-skeleton.js';
import { useCallback, memo, useState, useMemo, useRef, useEffect } from 'react';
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
import type { ParameterCommit, ParameterLevel } from '@taucad/viewer/parameters/rjsf-context';
import type { cadMachine } from '#machines/cad.machine.js';
import {
  isKernelFreeSample,
  isUncommittedPreview,
  selectCadHasKernelFreeLane,
  selectCadHasTable,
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

/**
 * What to send a unit for a sample, or `undefined` for one granted only without a kernel that would run it.
 * The record and the grant matter to a table alone.
 */
const selectSampleToSend = (
  unit: GeometryUnit,
  { parameters, isKernelFree }: Readonly<{ parameters: Record<string, unknown>; isKernelFree: boolean }>,
  readRecord: () => TableSample['record'],
): TableSample | undefined => {
  const snapshot = unit.getSnapshot();
  const sample = selectCadHasTable(snapshot) ? { parameters, record: readRecord(), isKernelFree } : { parameters };
  return isKernelFree && !isKernelFreeSample(snapshot, sample) ? undefined : sample;
};

const selectIsTablePreviewed = (unit: GeometryUnit): boolean => selectCadTablePreview(unit.getSnapshot()) !== undefined;

const selectIsPreviewUncommitted = (unit: GeometryUnit): boolean =>
  isUncommittedPreview(selectCadTablePreview(unit.getSnapshot()));

/**
 * Drag-time dispatch for one geometry unit (D2).
 *
 * The pump holds the newest sample and hands it to the unit on an animation frame, but only while
 * no render is in flight: a sample per frame regardless of render cost starves the lane, because
 * every dispatch supersedes the render before it can settle (S2). Samples in between are dropped,
 * which is what latest-wins means. Nothing here is persisted; the released value is committed
 * through the ordinary checked write.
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
 * one before it. The held value is then sent again, so the picture does not wait for the pointer.
 */
function useScrubDispatch(
  cadRef: ActorRefFrom<typeof cadMachine> | undefined,
  readRecord: () => Readonly<Record<string, JSONValue>> | undefined,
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

  const pending = useRef<
    Readonly<{ generation: number; parameters: Record<string, unknown>; isKernelFree: boolean }> | undefined
  >(undefined);
  /** The held gesture's last sample while a table draws it, and what stops watching that preview. */
  const drawn = useRef<Readonly<{ sample: NonNullable<typeof pending.current>; unwatch: () => void }> | undefined>(
    undefined,
  );
  const frame = useRef<number | undefined>(undefined);
  const activeGeneration = useRef<Readonly<{ generation: number; sent: boolean }> | undefined>(undefined);

  const lane = useMemo(() => {
    const unit = cadRef;
    /* The model's own count of drags, shared by every lane it has had: a lane that went with its release still
       pending must see a later lane's drag as newer, or its late restore would clear that drag's preview. */
    const latestGeneration = unit === undefined ? { current: 0 } : scrubGenerationOf(unit);
    const clearPending = (): void => {
      pending.current = undefined;
      if (frame.current !== undefined) {
        cancelAnimationFrame(frame.current);
        frame.current = undefined;
      }
    };
    const stopWatching = (): void => {
      drawn.current?.unwatch();
      drawn.current = undefined;
    };
    /** Keep a sample nothing can draw yet as the held value: the next table's program may be on its way. */
    const holdSample = (sample: NonNullable<typeof pending.current>): void => {
      if (drawn.current !== undefined) {
        drawn.current = { ...drawn.current, sample };
      }
    };
    const watchPreview = (sample: NonNullable<typeof pending.current>): void => {
      if (unit === undefined || !selectIsTablePreviewed(unit)) {
        stopWatching();
        return;
      }
      if (drawn.current !== undefined) {
        holdSample(sample);
        return;
      }
      const subscription = unit.subscribe((snapshot) => {
        if (selectCadTablePreview(snapshot) === undefined && drawn.current !== undefined) {
          pending.current ??= drawn.current.sample;
          frame.current ??= requestAnimationFrame(pump);
        }
      });
      drawn.current = {
        sample,
        unwatch: () => {
          subscription.unsubscribe();
        },
      };
    };
    function pump(): void {
      frame.current = undefined;
      if (pending.current === undefined || unit === undefined) {
        return;
      }
      const snapshot = unit.getSnapshot();
      if (snapshot.hasTag('cad-loading')) {
        frame.current = requestAnimationFrame(pump);
        return;
      }
      const next = pending.current;
      pending.current = undefined;
      const sample = selectSampleToSend(unit, next, readRecord);
      // A sample granted only without a kernel is checked again against what it reaches: a rebuild while it waited may
      // have changed the slots or the program, and a sample they no longer hold would run the kernel.
      if (sample === undefined) {
        holdSample(next);
        return;
      }
      unit.send({ type: 'scrubParameters', ...sample });
      watchPreview(next);
      if (activeGeneration.current?.generation === next.generation) {
        activeGeneration.current = { ...activeGeneration.current, sent: true };
      }
    }
    return {
      scrub(
        field: Readonly<{ pointer: string; value: JSONValue }>,
        options: Readonly<{ isKernelFree?: boolean }> = {},
      ): void {
        const parameters = withPointerValue({}, field.pointer, field.value);
        const isKernelFree = options.isKernelFree === true;
        // Dropped here, a sample no slot and no program holds leaves the one queued before it, and starts no gesture.
        if (unit !== undefined && selectSampleToSend(unit, { parameters, isKernelFree }, readRecord) === undefined) {
          holdSample({ generation: latestGeneration.current, parameters, isKernelFree });
          return;
        }
        activeGeneration.current ??= { generation: ++latestGeneration.current, sent: false };
        pending.current = {
          generation: activeGeneration.current.generation,
          parameters,
          isKernelFree,
        };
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
        if (completed?.sent !== true) {
          return;
        }
        if (final === undefined) {
          unit?.send({ type: 'restoreParameters' });
          return;
        }
        const committed = await final;
        if (latestGeneration.current !== completed.generation) {
          return;
        }
        // A final that found its value already in the record writes nothing, so no build ends the preview.
        if (!committed || (unit !== undefined && selectIsPreviewUncommitted(unit))) {
          unit?.send({ type: 'restoreParameters' });
        }
      },
      dispose(): void {
        /* A lane that goes while its drag is live (the pane turned to another model) gets no release: the samples it
           sent would stay on the model, so it takes them back itself. */
        const interrupted = activeGeneration.current;
        activeGeneration.current = undefined;
        clearPending();
        stopWatching();
        if (interrupted?.sent === true) {
          unit?.send({ type: 'restoreParameters' });
        }
      },
    };
  }, [cadRef, readRecord]);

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

const selectParameterLevel = (unit: GeometryUnit, pointer: string): ParameterLevel | undefined =>
  selectCadParameterLevels(unit.getSnapshot())[pointer];

/** The unit's levels, which it has only while a pane shows its table; `undefined` without a unit to ask. */
function useParameterLevels(cadRef: GeometryUnit | undefined): ParameterCommit['levels'] {
  return useMemo(
    () =>
      cadRef === undefined
        ? undefined
        : {
            level: (pointer) => selectParameterLevel(cadRef, pointer),
            subscribe(listener) {
              const subscription = cadRef.subscribe(listener);
              return () => {
                subscription.unsubscribe();
              };
            },
          },
    [cadRef],
  );
}

function useProjectParameterScrub(
  entryPath: string,
): Pick<ParameterCommit, 'scrub' | 'endScrub' | 'followsScrub' | 'levels'> {
  const { geometryUnits, parameterService } = useProject();
  // The whole record: a commit whose table is not on screen yet has already changed it.
  const readRecord = useCallback(() => {
    const current = parameterService.snapshot(entryPath);
    return current === undefined ? undefined : parameterRecordInputValues(current.entry);
  }, [entryPath, parameterService]);
  const cadRef = geometryUnits.get(entryPath);
  const scrub = useScrubDispatch(cadRef, readRecord);
  // Off, no row observes the unit.
  const levels = useParameterLevels(useFeature('parameterLane') ? cadRef : undefined);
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
  const sources = useMemo(() => ({ parameters }), [parameters]);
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
