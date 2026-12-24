import { useModelAvailability } from '#hooks/use-project-availability.js';
import { ProjectWaitSkeleton } from '#routes/w.$workspace.$project/project-wait-skeleton.js';
import { recordMemoryBreadcrumb } from '#lib/memory-kill-signal.js';
import { z } from 'zod';
import { fileExtensions } from '@taucad/types/constants';
import { runtimeContentSchema } from '@taucad/runtime';
import { fileContentBytes } from '@taucad/fs-client/file-content-service';
import { ObservationService } from '@taucad/fs-client/observation-service';
import { useObservation } from '@taucad/fs-client/react/use-observation';
import { useCallback, memo, useState, useMemo, useEffect, useRef } from 'react';
import type { ReactElement } from 'react';
import { useSelector } from '@xstate/react';
import type { ExportFile } from '@taucad/types';
import type { ExportOffer, RuntimeContentInput } from '@taucad/runtime';
import { getActiveGroupValues } from '@taucad/types';
import { randomUuid } from '@taucad/utils/id';
import { compileExportConfigurationManifest } from '#components/machines/configuration-manifest.js';
import type { ParameterManifest } from '@taucad/parameters';
import {
  FloatingPanel,
  FloatingPanelContent,
  FloatingPanelContentBody,
  PaneHeader,
} from '#components/ui/floating-panel.js';
import { useKeybinding } from '@taucad/ui/components/keyboard';
import { useProject } from '#hooks/use-project.js';
import { toast } from '@taucad/ui/components/sonner';
import { useFileManager } from '#hooks/use-file-manager.js';
import { FileExtensionIcon } from '@taucad/ui-kit/icons/file-extension-icon';
import { awaitFreshRender } from '#machines/await-fresh-render.js';
import { selectCadFailureIssues } from '#machines/cad.machine.js';
import {
  bestRouteForActiveKernel,
  deriveAvailableFormats,
  exportDocumentByIdWithValidatedInput,
  exportDocumentWithValidatedInput,
  routeForEvaluation,
} from '@taucad/files-ui/utils/export-formats.utils';
import type { AppRuntimeExportRoute } from '@taucad/files-ui/utils/export-formats.utils';
import { ExportPane, ExportSchemaForm as SharedExportSchemaForm } from '@taucad/workbench-panes/export/export-pane';
import type { ExportSchemaFormProps } from '@taucad/workbench-panes/export/export-pane';
import {
  defaultExportPreferences,
  exportTargetOf,
  runtimeContentFromRecord,
  sanitizeFormDelta,
} from '@taucad/workbench-panes/export/export-source';
import type {
  ExportEntryState,
  ExportFormatEntry,
  ExportOptionStore,
  ExportOutcome,
  ExportPreferences,
  ExportPreferencesState,
  ExportRequest,
  ExportSchema,
  ExportSource,
  ExportTarget,
} from '@taucad/workbench-panes/export/export-source';
import type { ParameterCommit } from '@taucad/viewer/parameters/rjsf-context';
import type { AppRuntimeClient } from '#types/runtime-client.alias.js';
import { createExportArtifactZip, downloadExportArtifactSet } from '@taucad/ui-core/utils/export-artifact-set.utils';
import { downloadBlob } from '@taucad/utils/file';
import { reportFirstExport } from '#telemetry/onboarding-telemetry.js';
import { projectWorkspaceKeyCombinations } from '#routes/w.$workspace.$project/project-workspace-context.js';
import type { ParameterSetService } from '@taucad/ui-core/services/parameter-set-service';
import { ProjectWorkbenchPanesHost } from '#routes/w.$workspace.$project/workbench-panes-host.js';
import { usePaneSetting } from '#preferences/use-pane-setting.js';
import { reportTourActionOnMount } from '#components/tour/tour-actions.js';

const toggleConverterKeyCombination = projectWorkspaceKeyCombinations.export;

const preferencesPath = '.tau/export/preferences.json';

const defaultPreferences: ExportPreferences = defaultExportPreferences;

// =============================================================================
// Provider configuration records
// =============================================================================

type ConfigurationParameterOwner = Readonly<{
  parameterService: ParameterSetService;
}>;

async function resolveExportConfigurationValues(
  input: Readonly<{
    parameterService: ParameterSetService;
    provider: string;
    configuration: string;
    resolved: ExportSchema;
    legacyValues: Record<string, unknown>;
    signal?: AbortSignal;
  }>,
): Promise<
  Readonly<{
    entryPath: string;
    manifest: ParameterManifest;
    target: ReturnType<ParameterSetService['target']>;
    values: Record<string, unknown>;
  }>
> {
  const { parameterService, provider, configuration, resolved, legacyValues, signal } = input;
  signal?.throwIfAborted();
  const compiled = await compileExportConfigurationManifest(provider, configuration, resolved);
  const admittedLegacyValues = sanitizeFormDelta(resolved.schema, legacyValues);
  signal?.throwIfAborted();
  const target = parameterService.target(compiled.entryPath, 'provider-configuration');
  const existing = await parameterService.readSettled(compiled.entryPath);
  signal?.throwIfAborted();
  let snapshot = await parameterService.resolveTarget(target, compiled.manifest);
  signal?.throwIfAborted();
  if (existing === undefined && Object.keys(admittedLegacyValues).length > 0) {
    try {
      await parameterService.replaceTargetValues(target, compiled.manifest, {
        values: admittedLegacyValues,
        expected: snapshot.identity,
      });
      snapshot =
        parameterService.snapshot(compiled.entryPath) ??
        (await parameterService.resolveTarget(target, compiled.manifest));
    } catch (error) {
      if (typeof error !== 'object' || error === null || Reflect.get(error, 'code') !== 'STALE_MANIFEST') {
        throw error;
      }
      snapshot = await parameterService.resolveTarget(target, compiled.manifest);
    }
  }
  const entry = parameterService.snapshot(compiled.entryPath)?.entry ?? snapshot.entry;
  return {
    ...compiled,
    target,
    values: { ...getActiveGroupValues(entry) },
  };
}

/**
 * The export option records the project's parameter service keeps under `provider-configuration/`.
 *
 * @param parameterService - The project's parameter service.
 * @returns The option store the shared Export pane binds its forms to.
 */
export function createParameterOptionStore(parameterService: ParameterSetService): ExportOptionStore {
  return {
    async open({ provider, configuration, resolved, legacyValues, signal }) {
      const compiled = await resolveExportConfigurationValues({
        parameterService,
        provider,
        configuration,
        resolved,
        legacyValues,
        signal,
      });
      const { entryPath, manifest, target } = compiled;
      const group = (): string => parameterService.snapshot(entryPath)?.entry.activeGroup ?? 'default';
      const commit: ParameterCommit = {
        target,
        group: group(),
        draft: (pointer) => parameterService.draft({ target, group: group(), pointer }),
        setDraft: (pointer, draft) => {
          parameterService.setDraft({ target, group: group(), pointer }, draft);
        },
        subscribeDrafts: parameterService.subscribeDrafts,
        commit: async (field) =>
          parameterService.commitValue(target, manifest, {
            group: group(),
            ...field,
          }),
        setValue: async (field) =>
          parameterService.submitValue(target, manifest, {
            group: group(),
            ...field,
          }),
      };
      return {
        manifest,
        commit,
        subscribe: (listener) => {
          const subscription = parameterService.actor(entryPath)?.subscribe(listener);
          return () => {
            subscription?.unsubscribe();
          };
        },
        getEntry: () =>
          parameterService.snapshot(entryPath) === undefined
            ? undefined
            : parameterService.actor(entryPath)?.getSnapshot().context.current?.entry,
        replaceValues: async (values) => {
          await parameterService.replaceTargetValues(target, manifest, {
            values,
          });
        },
      };
    },
  };
}

const reportError = (message: string): void => {
  toast.error(message);
};

/**
 * The shared export option form bound to the project's provider configuration records.
 *
 * @param props - The shared form's props, with the parameter owner its values are kept by.
 * @returns The form.
 */
export function ExportSchemaForm({
  parameterOwner,
  ...props
}: Omit<ExportSchemaFormProps, 'optionStore' | 'onError'> & {
  readonly parameterOwner: ConfigurationParameterOwner;
}): ReactElement {
  const { parameterService } = parameterOwner;
  const optionStore = useMemo(() => createParameterOptionStore(parameterService), [parameterService]);
  return <SharedExportSchemaForm {...props} optionStore={optionStore} onError={reportError} />;
}

// =============================================================================
// Formats and export
// =============================================================================

function routeProvider(route: AppRuntimeExportRoute): string {
  return route.transcoderId === undefined
    ? String(route.kernelId)
    : `${String(route.kernelId)}+${String(route.transcoderId)}`;
}

function routeSchema(capability: { schema: ExportSchema['schema']; defaults: unknown }): ExportSchema {
  return {
    schema: capability.schema,
    defaults:
      typeof capability.defaults === 'object' && capability.defaults !== null && !Array.isArray(capability.defaults)
        ? (capability.defaults as Record<string, unknown>)
        : {},
  };
}

/**
 * The active kernel's export formats with their option schemas.
 *
 * @param client - The entry's runtime client.
 * @param activeKernelId - The kernel the entry runs on.
 * @param exports - The current evaluation's exports, absent before an evaluation succeeds: a format none of them
 *   writes is left out, and an extension several of them write is listed once per export.
 * @returns One entry per format, each reduced to its best route, or per export of a shared extension.
 */
export function deriveExportFormatEntries(
  client: AppRuntimeClient,
  activeKernelId: string,
  exports?: readonly ExportOffer[],
): ExportFormatEntry[] {
  return deriveAvailableFormats(client, activeKernelId, exports).flatMap((available): ExportFormatEntry[] => {
    const { format, fidelity, direct, exportId, title, options } = available;
    // The route this evaluation can serve, the one `deriveAvailableFormats` listed, so its options and provider match.
    const route = routeForEvaluation(client, bestRouteForActiveKernel(client, format, activeKernelId), exports);
    if (!route || route.kernelId !== activeKernelId) {
      return [];
    }
    if (exportId !== undefined) {
      // The export's own declaration, not the extension's route: it is exported by ID from the kernel itself.
      return [
        {
          format,
          exportId,
          title,
          fidelity,
          direct,
          provider: String(activeKernelId),
          ...(options && Object.keys(options.schema).length > 0
            ? { exportOptions: routeSchema({ schema: options.schema, defaults: options.defaults }) }
            : {}),
        },
      ];
    }
    return [
      {
        format,
        fidelity,
        direct,
        provider: routeProvider(route),
        ...(route.content ? { content: routeSchema(route.content) } : {}),
        ...(Object.keys(route.exportOptions.schema).length > 0
          ? { exportOptions: routeSchema(route.exportOptions) }
          : {}),
      },
    ];
  });
}

function useProjectExportEntry(entryPath: string): ExportEntryState {
  const { geometryUnits } = useProject();
  const selectedActor = geometryUnits.get(entryPath);
  const rendering = useSelector(selectedActor, (state) => state?.context.rendering);
  const evaluation = useSelector(selectedActor, (state) => state?.context.evaluation);
  const latestRenderingOutcome = useSelector(selectedActor, (state) => state?.context.latestRenderingOutcome);
  const hasGeometry =
    rendering?.success === true ||
    (latestRenderingOutcome === 'success' && evaluation?.success === true && evaluation.views.length === 0);
  const capabilities = useSelector(selectedActor, (state) => state?.context.capabilities);
  const activeKernelId = useSelector(selectedActor, (state) => state?.context.activeKernelId);
  const kernelClient = useSelector(selectedActor, (state) => state?.context.kernelClient);
  const offeredExports = evaluation?.success ? evaluation.exports : undefined;
  const formats = useMemo(
    () =>
      kernelClient && activeKernelId && capabilities !== undefined
        ? deriveExportFormatEntries(kernelClient, activeKernelId, offeredExports)
        : undefined,
    // Capabilities is included so format list refreshes whenever the manifest mutates
    [kernelClient, activeKernelId, capabilities, offeredExports],
  );
  return useMemo(() => ({ hasGeometry, formats }), [formats, hasGeometry]);
}

/** `target` keys the download (an extension, or an export ID); `extension` names its file. */
type DownloadEntry = { target: ExportTarget; extension: string; files: ExportFile[] };

async function downloadExports(
  queue: DownloadEntry[],
  { zipMultiple, projectName }: { zipMultiple: boolean; projectName: string },
): Promise<void> {
  if (queue.length === 0) {
    return;
  }
  recordMemoryBreadcrumb('export');

  if (zipMultiple && queue.length > 1) {
    const zipBlob = await createExportArtifactZip(queue.map(({ target, files }) => ({ directory: target, files })));
    downloadBlob(zipBlob, `${projectName}-export.zip`);
    return;
  }

  for (const { target, extension, files } of queue) {
    // oxlint-disable-next-line no-await-in-loop -- Multiple browser downloads are intentionally serialized.
    await downloadExportArtifactSet(files, {
      singleFileName: `${projectName}.${extension}`,
      archiveName: `${projectName}-${target}.zip`,
    });
  }
}

// =============================================================================
// Preference persistence
// =============================================================================

/**
 * `.tau/export/preferences.json` stays readable by a client from before export IDs, which validates `selectedFormats`,
 * `formatContent` and `formatOptions` as catalogue extensions and rejects the whole file on any other key: those fields
 * hold extensions only, and the choices keyed by an export ID (one of several exports of an extension, such as a
 * board's `bom` and `pnp` CSVs) go in `selectedExports`, `exportContent` and `exportOptions`, which such a client
 * strips. In memory both are one map keyed by {@link ExportTarget}.
 */
const exportPreferencesSchema = z.object({
  formatContent: z.record(z.string(), runtimeContentSchema).optional(),
  formatOptions: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
  selectedFormats: z.array(z.string()).optional(),
  exportContent: z.record(z.string(), runtimeContentSchema).optional(),
  exportOptions: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
  selectedExports: z.array(z.string()).optional(),
  shouldDownload: z.boolean().optional(),
  shouldSaveToProject: z.boolean().optional(),
  zipMultiple: z.boolean().optional(),
});

type StoredExportPreferences = z.output<typeof exportPreferencesSchema>;

const isCatalogTarget = (target: ExportTarget): boolean => fileExtensions.some((format) => format === target);

/** A target-keyed record split into its catalogue-extension keys and its export-ID keys. */
const splitByTarget = <Value,>(
  record: Readonly<Partial<Record<ExportTarget, Value>>>,
): readonly [formats: Record<string, Value>, exports: Record<string, Value>] => {
  const formats: Record<string, Value> = {};
  const exports: Record<string, Value> = {};
  for (const [target, value] of Object.entries(record)) {
    if (value !== undefined) {
      (isCatalogTarget(target) ? formats : exports)[target] = value;
    }
  }
  return [formats, exports];
};

/**
 * The preferences as the file stores them: extensions in the fields an older client reads, export IDs beside them.
 *
 * @param preferences - The pane's preferences.
 * @returns The stored record.
 */
export const storedExportPreferences = (preferences: ExportPreferences): StoredExportPreferences => {
  const { formatContent, formatOptions, selectedFormats, ...flags } = preferences;
  const [extensionContent, exportContent] = splitByTarget(formatContent);
  const [extensionOptions, exportOptions] = splitByTarget(formatOptions);
  const selectedExports = selectedFormats.filter((target) => !isCatalogTarget(target));
  return {
    ...flags,
    formatContent: extensionContent,
    formatOptions: extensionOptions,
    selectedFormats: selectedFormats.filter((target) => isCatalogTarget(target)),
    ...(Object.keys(exportContent).length === 0 ? {} : { exportContent }),
    ...(Object.keys(exportOptions).length === 0 ? {} : { exportOptions }),
    ...(selectedExports.length === 0 ? {} : { selectedExports }),
  };
};

/**
 * The pane's preferences from the stored record, written by this client or an older one.
 *
 * @param stored - The file's JSON.
 * @returns The preferences, with defaults for what the file does not hold.
 */
export const readStoredExportPreferences = (stored: unknown): ExportPreferences => {
  const { formatContent, formatOptions, selectedFormats, exportContent, exportOptions, selectedExports, ...flags } =
    exportPreferencesSchema.parse(stored);
  return {
    ...defaultPreferences,
    ...flags,
    formatContent: { ...formatContent, ...exportContent },
    formatOptions: { ...formatOptions, ...exportOptions },
    selectedFormats: [...(selectedFormats ?? []), ...(selectedExports ?? [])],
  };
};

export function useExportPreferences(fileManager: ReturnType<typeof useFileManager>): ExportPreferencesState {
  const { contentService, writeFiles } = fileManager;
  const service = useMemo(
    () =>
      contentService
        ? new ObservationService<ExportPreferences>({
            resource: preferencesPath,
            read: async (read) => {
              const result = await read.observe(contentService.observeContent(preferencesPath));
              return result.kind === 'orphaned'
                ? defaultPreferences
                : readStoredExportPreferences(
                    JSON.parse(new TextDecoder().decode(fileContentBytes({ path: preferencesPath, result }))),
                  );
            },
            equal: (previous, next) => JSON.stringify(previous) === JSON.stringify(next),
          })
        : undefined,
    [contentService],
  );
  const snapshot = useObservation(service);
  const activeSource = useRef(service);
  useEffect(() => {
    activeSource.current = service;
    return () => {
      if (activeSource.current === service) {
        activeSource.current = undefined;
      }
    };
  }, [service]);
  const [local, setLocal] = useState<{
    service: ObservationService<ExportPreferences>;
    patch: Partial<ExportPreferences>;
  }>();
  const patch = local?.service === service ? local?.patch : undefined;
  const preferences = useMemo(() => ({ ...(snapshot.value ?? defaultPreferences), ...patch }), [snapshot.value, patch]);

  const [write, setWrite] = useState<{
    local: NonNullable<typeof local>;
    phase: 'pending' | 'saved' | 'failed';
    error?: string;
  }>();
  const retry = useCallback(() => {
    if (!service || activeSource.current !== service) {
      return;
    }
    service.refresh();
    setWrite((current) => (current?.local.service === service && current.phase === 'failed' ? undefined : current));
  }, [service]);
  useEffect(() => {
    if (!service || !local || local.service !== service || snapshot.status !== 'ready') {
      return undefined;
    }
    if (write?.local.service === service) {
      if (write.phase === 'pending') {
        return undefined;
      }
      if (write.local === local) {
        if (
          write.phase === 'saved' &&
          snapshot.value &&
          Object.entries(local.patch).every(
            ([key, value]) =>
              JSON.stringify(snapshot.value?.[key as keyof ExportPreferences]) === JSON.stringify(value),
          )
        ) {
          queueMicrotask(() => {
            setLocal((current) => (current === local ? undefined : current));
          });
        }
        return undefined;
      }
    }
    const captured = local;
    const timer = setTimeout(() => {
      setWrite({ local: captured, phase: 'pending' });
      const persist = async (): Promise<void> => {
        try {
          await writeFiles({
            [preferencesPath]: {
              content: new TextEncoder().encode(JSON.stringify(storedExportPreferences(preferences), null, 2)),
            },
          });
          if (activeSource.current !== service) {
            return;
          }
          setWrite((current) => (current?.local === captured ? { local: captured, phase: 'saved' } : current));
          service.refresh();
        } catch (error) {
          if (activeSource.current !== service) {
            return;
          }
          setWrite((current) =>
            current?.local === captured
              ? {
                  local: captured,
                  phase: 'failed',
                  error: error instanceof Error ? error.message : 'Export preferences could not be saved.',
                }
              : current,
          );
        }
      };
      void persist();
    }, 100);
    return () => {
      clearTimeout(timer);
    };
  }, [local, preferences, service, snapshot.status, snapshot.value, write, writeFiles]);

  const persistPreferences = useCallback(
    (next: ExportPreferences) => {
      if (!service) {
        return;
      }
      const patch: Partial<ExportPreferences> = {};
      for (const key of [
        'formatContent',
        'formatOptions',
        'selectedFormats',
        'shouldDownload',
        'shouldSaveToProject',
        'zipMultiple',
      ] as const) {
        if (JSON.stringify(next[key]) !== JSON.stringify(preferences[key])) {
          Object.assign(patch, { [key]: next[key] });
        }
      }
      setLocal((current) => ({
        service,
        patch: {
          ...(current?.service === service ? current.patch : {}),
          ...patch,
        },
      }));
    },
    [preferences, service],
  );
  const error =
    snapshot.error ?? (write?.phase === 'failed' && write.local.service === service ? write.error : undefined);
  useEffect(() => {
    if (error) {
      toast.error(error, {
        action: {
          label: 'Retry',
          onClick: retry,
        },
      });
    }
  }, [error, retry]);
  return [
    preferences,
    persistPreferences,
    {
      error: error
        ? snapshot.error
          ? 'Export settings could not be loaded.'
          : 'Export settings could not be saved.'
        : undefined,
      /* Until the project's kept choices first arrive, the defaults stand in for them. A refresh after a save keeps
         its value, so it does not count. */
      isLoading:
        service !== undefined &&
        snapshot.value === undefined &&
        (snapshot.status === 'registering' || snapshot.status === 'pending'),
      retry,
    },
  ] as const;
}

// =============================================================================
// Main component
// =============================================================================

const exportNotices = {
  success: (message: string) => {
    toast.success(message);
  },
  error: reportError,
};

/**
 * Export an extension through its best route, with the option and content values kept for it.
 *
 * @param input - The document, the route and its kept values.
 * @returns The exported files, or `undefined` when the export failed.
 */
async function exportByRoute(
  input: Readonly<{
    document: Parameters<typeof exportDocumentWithValidatedInput>[0];
    route: AppRuntimeExportRoute;
    target: ExportTarget;
    parameterService: ParameterSetService;
    legacyOptions: Record<string, unknown>;
    legacyContent: RuntimeContentInput;
  }>,
): Promise<ExportFile[] | undefined> {
  const { document, route, target, parameterService, legacyOptions, legacyContent } = input;
  const provider = routeProvider(route);
  const optionsResolved =
    Object.keys(route.exportOptions.schema).length === 0
      ? undefined
      : await resolveExportConfigurationValues({
          parameterService,
          provider,
          configuration: `export/${target}/options`,
          resolved: routeSchema(route.exportOptions),
          legacyValues: sanitizeFormDelta(route.exportOptions.schema, legacyOptions),
        });
  const contentResolved = route.content
    ? await resolveExportConfigurationValues({
        parameterService,
        provider,
        configuration: `export/${target}/content`,
        resolved: routeSchema(route.content),
        legacyValues: sanitizeFormDelta(route.content.schema, { ...legacyContent }),
      })
    : undefined;
  const options = sanitizeFormDelta(route.exportOptions.schema, optionsResolved?.values ?? legacyOptions);
  const content = contentResolved
    ? runtimeContentFromRecord(sanitizeFormDelta(route.content!.schema, contentResolved.values))
    : undefined;
  const result = await exportDocumentWithValidatedInput(document, route, {
    ...(content && Object.keys(content).length > 0 ? { content } : {}),
    options,
  });
  return result.success ? [...result.files] : undefined;
}

/**
 * Export one of several exports of an extension by its ID, with the option values kept for that export.
 *
 * @param input - The document, the entry and its kept option values.
 * @returns The exported files, or `undefined` when the export failed.
 */
async function exportById(
  input: Readonly<{
    document: Parameters<typeof exportDocumentByIdWithValidatedInput>[0];
    entry: ExportFormatEntry;
    exportId: string;
    parameterService: ParameterSetService;
    legacyValues: Record<string, unknown>;
  }>,
): Promise<ExportFile[] | undefined> {
  const { document, entry, exportId, parameterService, legacyValues } = input;
  const { exportOptions } = entry;
  const resolved =
    exportOptions === undefined
      ? undefined
      : await resolveExportConfigurationValues({
          parameterService,
          provider: entry.provider,
          configuration: `export/${exportId}/options`,
          resolved: exportOptions,
          legacyValues: sanitizeFormDelta(exportOptions.schema, legacyValues),
        });
  const options =
    exportOptions === undefined ? {} : sanitizeFormDelta(exportOptions.schema, resolved?.values ?? legacyValues);
  const result = await exportDocumentByIdWithValidatedInput(document, exportId, { options });
  return result.success ? [...result.files] : undefined;
}

function useProjectExportPreferences(): ReturnType<typeof useExportPreferences> {
  return useExportPreferences(useFileManager());
}

/**
 * The Export pane's source over the project: formats from each entry's active kernel, exports run in the browser
 * against a fresh render, files downloaded or written to the project's `exports/`.
 *
 * @param input - Whether this profile may only download.
 * @returns The source.
 */
function useProjectExportSource({ downloadOnly }: { readonly downloadOnly: boolean }): ExportSource {
  const { geometryUnits, parameterService, projectRef, entriesRecord } = useProject();
  const fileManager = useFileManager();
  const projectName = useSelector(projectRef, (state) => state.context.project?.name) ?? 'model';
  const optionStore = useMemo(() => createParameterOptionStore(parameterService), [parameterService]);

  const exportEntry = useCallback(
    async (request: ExportRequest): Promise<ExportOutcome> => {
      const { entryPath, formats, formatOptions, formatContent, download, saveToProject, zipMultiple } = request;
      const selectedActor = geometryUnits.get(entryPath);
      if (!selectedActor?.getSnapshot().context.kernelClient) {
        return { succeeded: [], failed: [] };
      }

      const claimId = randomUuid();
      projectRef.send({
        type: 'claimGeometryUnit',
        claimId,
        entryPath,
        operationTimeout: entriesRecord?.entries[entryPath]?.renderTimeout,
      });

      const succeeded: ExportTarget[] = [];
      const failed: ExportTarget[] = [];
      const downloadQueue: DownloadEntry[] = [];

      try {
        const settled = await awaitFreshRender(selectedActor);
        const failedIssues = selectCadFailureIssues(settled);
        if (failedIssues) {
          throw new Error(failedIssues.map((issue) => issue.message).join('; ') || 'The selected CAD render failed');
        }
        if (settled.context.latestRenderingOutcome !== 'success') {
          throw new Error(`No current successful geometry is available for ${entryPath}`);
        }
        const freshKernelClient = settled.context.kernelClient;
        const freshDocument = settled.context.document;
        const freshKernelId = settled.context.activeKernelId;
        if (!freshKernelClient || !freshDocument) {
          throw new Error('The selected CAD runtime is unavailable');
        }
        const freshEvaluation = settled.context.evaluation;
        const freshExports = freshEvaluation?.success ? freshEvaluation.exports : undefined;
        const freshEntries =
          freshKernelId === undefined ? [] : deriveExportFormatEntries(freshKernelClient, freshKernelId, freshExports);
        /* oxlint-disable no-await-in-loop -- Sequential: each export depends on shared kernel state */
        for (const format of formats) {
          try {
            const entry = freshEntries.find((candidate) => exportTargetOf(candidate) === format);
            const route =
              entry &&
              routeForEvaluation(
                freshKernelClient,
                bestRouteForActiveKernel(freshKernelClient, entry.format, freshKernelId),
                freshExports,
              );
            if (!entry || !route || route.kernelId !== freshKernelId) {
              failed.push(format);
              continue;
            }
            const files =
              entry.exportId === undefined
                ? await exportByRoute({
                    document: freshDocument,
                    route,
                    target: format,
                    parameterService,
                    legacyOptions: formatOptions[format] ?? {},
                    legacyContent: formatContent[format] ?? {},
                  })
                : await exportById({
                    document: freshDocument,
                    entry,
                    exportId: entry.exportId,
                    parameterService,
                    legacyValues: formatOptions[format] ?? {},
                  });
            if (files === undefined) {
              failed.push(format);
              continue;
            }

            if (download) {
              downloadQueue.push({ target: format, extension: entry.format, files });
            }

            if (saveToProject) {
              const prefix = formats.length === 1 ? 'exports' : `exports/${format}`;
              await fileManager.writeFiles(
                Object.fromEntries(files.map((file) => [`${prefix}/${file.name}`, { content: file.bytes }])),
              );
            }

            succeeded.push(format);
          } catch {
            failed.push(format);
          }
        }
        /* oxlint-enable no-await-in-loop */

        if (download) {
          await downloadExports(downloadQueue, { zipMultiple, projectName });
        }
        if (succeeded.length > 0) {
          reportFirstExport({ kernel: freshKernelId });
        }
        return { succeeded, failed };
      } finally {
        projectRef.send({ type: 'releaseGeometryUnit', claimId });
      }
    },
    [entriesRecord, fileManager, geometryUnits, parameterService, projectName, projectRef],
  );

  return useMemo(
    (): ExportSource => ({
      useEntry: useProjectExportEntry,
      export: exportEntry,
      destinations: downloadOnly ? ['download'] : ['download', 'project'],
      canZip: true,
      usePreferences: useProjectExportPreferences,
      optionStore,
      notices: exportNotices,
      FileIcon: FileExtensionIcon,
    }),
    [downloadOnly, exportEntry, optionStore],
  );
}

const reportExportOpened = reportTourActionOnMount('build');

/** Exporters mount only after the first project checkout is reconciled. */
export function ConverterPanelBody(
  props: { readonly downloadOnly?: boolean; readonly isShown?: boolean } = {},
): ReactElement {
  const availability = useModelAvailability('export');
  return availability === 'ready' ? (
    <ConverterPanelBodyContent {...props} />
  ) : (
    <ProjectWaitSkeleton state={availability} shape='fields' label='Converter' />
  );
}

function ConverterPanelBodyContent({
  downloadOnly = false,
  isShown = true,
}: {
  readonly downloadOnly?: boolean;
  readonly isShown?: boolean;
} = {}): ReactElement {
  const source = useProjectExportSource({ downloadOnly });
  /* The person's pane settings (preferred and last used format) are wired here, the one mount that passes them: the
     person record stays off the project route's critical path until the Export pane opens. */
  const sources = useMemo(() => ({ export: source, usePaneSetting }), [source]);
  return (
    <ProjectWorkbenchPanesHost sources={sources}>
      {/* Mounted while the pane is shown, so its ref reports the pane opening to the product tour. */}
      {isShown ? <span hidden ref={reportExportOpened} /> : null}
      <ExportPane isShown={isShown} />
    </ProjectWorkbenchPanesHost>
  );
}

export const ChatConverter = memo(function (properties: {
  readonly className?: string;
  /** A shared page downloads the model only, as its desktop Workbench does. */
  readonly downloadOnly?: boolean;
  readonly isExpanded?: boolean;
  readonly setIsExpanded?: (value: boolean | ((current: boolean) => boolean)) => void;
}) {
  const { className, isExpanded = true, setIsExpanded, downloadOnly = false } = properties;
  const toggleConverterOpen = useCallback(() => {
    setIsExpanded?.((current) => !current);
  }, [setIsExpanded]);
  const { formattedKeyCombination: formattedConverterKeyCombination } = useKeybinding(
    toggleConverterKeyCombination,
    toggleConverterOpen,
  );
  return (
    <FloatingPanel isOpen={isExpanded} side='right' className={className} onOpenChange={setIsExpanded}>
      <FloatingPanelContent>
        <PaneHeader title='Export' closeShortcut={formattedConverterKeyCombination} />
        <FloatingPanelContentBody className='p-0'>
          <ConverterPanelBody downloadOnly={downloadOnly} isShown={isExpanded} />
        </FloatingPanelContentBody>
      </FloatingPanelContent>
    </FloatingPanel>
  );
});
