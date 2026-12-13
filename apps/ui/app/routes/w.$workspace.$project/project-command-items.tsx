import { usePublishCloudProjectPreview } from '#hooks/use-publish-cloud-project-preview.js';
import {
  Activity,
  Clipboard,
  Cloud,
  CloudOff,
  Download,
  FileBox,
  Files,
  GalleryThumbnails,
  GitBranch,
  GitBranchPlus,
  History,
  ImageDown,
  Info,
  RefreshCw,
  Rotate3d,
  Unplug,
  Save,
  Share2,
  SlidersHorizontal,
  SquareTerminal,
  Tag,
  Terminal,
  Undo2,
} from 'lucide-react';
import { useCallback } from 'react';
import { useSelector } from '@xstate/react';
import { useProject, useMainGraphics } from '#hooks/use-project.js';
import { toast } from '@taucad/ui/components/sonner';
import { downloadBlob } from '@taucad/utils/file';
import { zipDownloadCeiling } from '@taucad/ui-core/utils/zip-download.utils';
import { randomUuid } from '@taucad/utils/id';
import { useCommandPaletteItems } from '#components/layout/command-palette.js';
import type { CommandPaletteItem } from '#components/layout/command-palette.js';
import { useFileManager } from '#hooks/use-file-manager.js';
import { useFileTreeMap } from '@taucad/files-ui/hooks/use-file-tree';
import { useProjectAvailability } from '#hooks/use-project-availability.js';
import { useThumbnailGenerator } from '#hooks/use-thumbnail-generator.js';
import {
  useProjectRole,
  useRevisionClient,
  useRevisionCommands,
  useRevisionStatus,
} from '#hooks/use-revision-status.js';
import { isSyncReadOnly } from '#hooks/use-cloud-projects.js';
import { useSaveRevisionRequest } from '#routes/w.$workspace.$project/revision-save-shortcut.js';
import { selectStripVerbs, useRevisionFacts } from '#routes/w.$workspace.$project/revision-vocabulary.js';
import { useProjectWorkspace } from '#routes/w.$workspace.$project/project-workspace-context.js';
import { requestBranchControl } from '@taucad/revisions-ui/lib/revision-pane-requests';
import { listedBranchesOf } from '@taucad/revisions-ui/lib/history-lanes';
import { requestRevisionReveal } from '@taucad/project-workspace/utils/revision-reveal';
import { isTerminalSurfaceOffered } from '#components/terminal/terminal-availability.js';
import { isDesktopTarget } from '#lib/build-target.js';
import { getFileTreeDownloadErrorMessage } from '@taucad/files-ui/utils/file-tree-download-policy';
import { useFeature } from '#flags/use-feature.js';
import { useHeadlessImageService } from '#providers/headless-image-provider.js';
import { loadCode } from '@taucad/ui-core/lib/code-loading';
import type { RevisionClient } from '@taucad/revisions-ui/types/revision-client.types';

/**
 * The person's **Reconnect** (project identity W9, OQ6), reported as what it came to: never success for a Reconnect that
 * took nothing back (W9 review).
 *
 * @param client - The project's revision client.
 */
const reconnectAndReport = async (client: Pick<RevisionClient, 'reconnectCheckouts'>): Promise<void> => {
  let outcome: Awaited<ReturnType<RevisionClient['reconnectCheckouts']>>;
  try {
    outcome = await client.reconnectCheckouts();
  } catch {
    toast.error('Could not reconnect branches');
    return;
  }
  const { reconnected, remaining } = outcome;
  if (reconnected === 0) {
    /* Nothing left to take back is no success either: the records went before the click (W10 review). */
    toast.warning(
      'No branches reconnected',
      remaining === 0 ? undefined : { description: 'Another copy of this project still uses them.' },
    );
  } else if (remaining === 0) {
    toast.success('Branches reconnected');
  } else {
    toast.warning(`${String(reconnected)} of ${String(reconnected + remaining)} branches reconnected`, {
      description: 'Another copy of this project still uses the rest.',
    });
  }
};

/**
 * The focused project's palette items. Rendered inside the focused project's view (A11), they register into the
 * palette's registry above the shell under `paletteId`.
 *
 * @param props - The registration id.
 * @returns Nothing until the project's providers are mounted.
 */
export function ProjectCommandPaletteItems({
  paletteId,
}: {
  readonly paletteId: string;
}): React.JSX.Element | undefined {
  const project = useProject({ enableNoContext: true });
  return project === undefined ? undefined : <ProjectCommandPaletteItemsReady paletteId={paletteId} />;
}

function ProjectCommandPaletteItemsReady({ paletteId }: { readonly paletteId: string }): undefined {
  const { projectId, projectRef, geometryUnits, mainEntryPath } = useProject();
  const { openPanel } = useProjectWorkspace();
  const isTauDebugEnabled = useFeature('tauDebug');
  const mainGraphicsRef = useMainGraphics();
  const fileManager = useFileManager();
  const imageService = useHeadlessImageService();
  const fileTree = useFileTreeMap();
  const project = useSelector(projectRef, (state) => state.context.project);
  const projectName = useSelector(projectRef, (state) => state.context.project?.name) ?? 'file';

  const mainCadRef = geometryUnits.get(mainEntryPath);
  const artifactMimeType = useSelector(mainCadRef, (state) =>
    state?.context.rendering?.success ? state.context.rendering.artifact.mimeType : undefined,
  );
  /* The camera is presented once a canvas has attached its controls; before that its pose is the unframed seed. */
  const cameraReady = useSelector(mainGraphicsRef, (state) => state?.context.cameraPresented) === true;
  const canCapturePng = Boolean(
    artifactMimeType === 'image/svg+xml' || (artifactMimeType === 'model/gltf-binary' && cameraReady),
  );
  const fileCount = fileTree.size;
  const isProjectReady = useProjectAvailability() === 'ready';

  /* The Sync region is the surface; the palette is the keyboard path to it
   * (DESIGN: a feature that only exists behind a pointer gesture is
   * unfinished). Where Tau Cloud is comes from `useRevisionCommands`, the one
   * page-side place that knows (S34). */
  const revisionStatus = useRevisionStatus();
  const projectRole = useProjectRole();
  const canPublishCapture =
    revisionStatus?.remote.kind === 'tau' &&
    revisionStatus.remote.phase === 'connected' &&
    !revisionStatus.remote.fetchOnly &&
    revisionStatus.sync.hasAppliedRemote === true &&
    (projectRole === 'owner' || projectRole === 'write');
  const publishCapture = usePublishCloudProjectPreview({
    routeKey: projectId,
    captureEnabled: canPublishCapture,
    backfill: false,
    enabled: canPublishCapture && revisionStatus.sync.state === 'backedUp',
  });
  const { regenerate: regenerateThumbnail } = useThumbnailGenerator({ onStored: publishCapture });
  /* F1: the palette offers exactly what the Sync region offers. `fetchOnly`
     alone left an enabled *Sync now* for a read collaborator, whose push the
     API refuses — one shared predicate rather than two conditions. */
  const syncReadOnly = isSyncReadOnly(revisionStatus?.remote, projectRole);
  const { syncNow, undo, undoOperation } = useRevisionCommands();
  /* D2, M1: *Undo restore* where the strip offers it and nowhere else — the restore row this
     device's restore machine minted, still the head — in the strip's own words. Never after a
     reload or another device's restore, which the machine would answer UNDO_UNAVAILABLE. */
  const { where, status } = useRevisionFacts();
  /* D15: *Undo* on the same condition as the strip, which *Undo restore* takes over when both apply. */
  const { secondary: undoVerbs } = selectStripVerbs({
    status,
    where,
    undoable: status?.restore.undoable === true,
    canUndo: status?.restore.canUndo === true,
    canWrite: projectRole !== 'read' && projectRole !== 'revoked',
  });
  const canUndoRestore = undoVerbs.includes('Undo restore');
  const canUndo = undoVerbs.includes('Undo');
  const saveRevision = useSaveRevisionRequest();
  const isRemoteConnected = revisionStatus?.remote.kind !== undefined && revisionStatus.remote.kind !== 'none';
  /* HQ7: backup verbs wait until the projection has located the line; before it, they could only fail. */
  const isLineKnown = revisionStatus !== undefined && revisionStatus.line.kind !== 'unknown';
  const handleOpenSync = useCallback(() => {
    openPanel('revisions');
  }, [openPanel]);
  /* C2: the palette's branch and version verbs open the control History owns, in its own words. */
  const canWriteHistory = isLineKnown && projectRole !== 'read' && projectRole !== 'revoked';
  const headRevisionId = revisionStatus?.headRevisionId;
  /* Project identity W9 (OQ6): a linked checkout whose owner copy is gone stays unlisted until the person reconnects it. */
  const revisionClient = useRevisionClient();
  const handleReconnectCheckouts = useCallback(() => {
    if (revisionClient === undefined) {
      return;
    }
    void reconnectAndReport(revisionClient);
  }, [revisionClient]);
  const handleCreateVersion = useCallback(() => {
    if (headRevisionId !== undefined) {
      /* The entry the files are at opens in History, where Create version… is its first action. */
      requestRevisionReveal(projectId, headRevisionId);
    }
    openPanel('revisions');
  }, [headRevisionId, openPanel, projectId]);
  /* D3: a conflict line is a decision, never a branch to switch to. */
  const branchCount = listedBranchesOf(revisionStatus).length;
  const handleSwitchBranch = useCallback(() => {
    requestBranchControl(projectId, 'switch-branch');
    openPanel('revisions');
  }, [openPanel, projectId]);
  const handleNewBranch = useCallback(() => {
    requestBranchControl(projectId, 'new-branch');
    openPanel('revisions');
  }, [openPanel, projectId]);

  const handleOpenExporter = useCallback(() => {
    openPanel('export');
  }, [openPanel]);

  const handleDownloadZip = useCallback(async () => {
    if (!project) {
      return;
    }

    const ceiling = zipDownloadCeiling();
    toast.promise(
      /* `''` is the file manager's own root, which follows the selected
       * checkout: an absolute `/projects/<id>` is a foreign key to this
       * workspace-relative facade, not an alias of its root. */
      async () => fileManager.getZippedDirectory('', { versionedOnly: true, ...ceiling }),
      {
        loading: 'Creating ZIP archive…',
        success(blob) {
          downloadBlob(blob, `${projectName}.zip`);
          return 'ZIP downloaded successfully';
        },
        error(error: unknown) {
          return `Failed to create ZIP archive: ${getFileTreeDownloadErrorMessage(error, ceiling)}`;
        },
      },
    );
  }, [project, projectName, fileManager]);

  const capturePng = useCallback(async (): Promise<Blob> => {
    const claimId = randomUuid();
    projectRef.send({ type: 'claimGeometryUnit', claimId, entryPath: mainEntryPath });
    try {
      const claimedActor = projectRef.getSnapshot().context.geometryUnits.get(mainEntryPath) ?? mainCadRef;
      if (!claimedActor) {
        throw new Error('No settled CAD unit is available');
      }
      // The capture recipe and the camera rig bring three.js; they load with the first capture (progressive loading PL5).
      const [{ captureCadImages, omittedSectionCutsNotice }, { getGraphicsCameraState }] = await Promise.all([
        loadCode(async () => import('#services/headless-capture.js')),
        loadCode(async () => import('@taucad/viewer/graphics/graphics-camera')),
      ]);
      const { files, omittedSectionCutIds } = await captureCadImages({
        cadRef: claimedActor,
        graphicsRef: mainGraphicsRef,
        cameraState: getGraphicsCameraState(mainGraphicsRef),
        imageService,
        recipe: { purpose: 'utility', mode: 'current' },
      });
      if (omittedSectionCutIds.length > 0) {
        toast.warning(omittedSectionCutsNotice);
      }
      const file = files[0]!;
      return new Blob([file.bytes], { type: file.mimeType });
    } finally {
      projectRef.send({ type: 'releaseGeometryUnit', claimId });
    }
  }, [imageService, mainCadRef, mainEntryPath, mainGraphicsRef, projectRef]);

  const handleDownloadPng = useCallback(
    async (filename: string) => {
      toast.promise(capturePng(), {
        loading: `Downloading ${filename}...`,
        success(blob) {
          downloadBlob(blob, filename);
          return `Downloaded ${filename}`;
        },
        error(error) {
          let message = `Couldn’t download ${filename}`;
          if (error instanceof Error) {
            message = `${message}: ${error.message}`;
          }

          return message;
        },
      });
    },
    [capturePng],
  );

  const handleUpdateThumbnail = useCallback(() => {
    // Force a regeneration through the thumbnail machine (off the main thread
    // via the runtime image transcoder); the render writes `thumbnail.webp` and
    // repoints the project record when it settles. The toast reflects the
    // machine's terminal result instead of assuming success.
    toast.promise(
      async () => {
        const result = await regenerateThumbnail();
        if (result.status === 'skipped') {
          throw new Error(`Thumbnail skipped: ${result.reason}`);
        }
        if (result.status === 'failed') {
          throw result.error;
        }
      },
      {
        loading: 'Regenerating thumbnail…',
        success: 'Thumbnail updated',
        error: (error: unknown) => (error instanceof Error ? error.message : 'Thumbnail regeneration failed'),
      },
    );
  }, [regenerateThumbnail]);

  const handleCopyPngToClipboard = useCallback(async () => {
    toast.promise(
      async () => {
        const blob = await capturePng();
        await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })]);
      },
      {
        loading: `Copying ${projectName}.png to clipboard…`,
        success: `Copied ${projectName}.png to clipboard`,
        error: `Failed to copy ${projectName}.png to clipboard`,
      },
    );
  }, [capturePng, projectName]);

  useCommandPaletteItems(
    paletteId,
    (): CommandPaletteItem[] => [
      ...(isRemoteConnected
        ? [
            {
              id: 'change-backup',
              label: 'Change backup',
              group: 'History',
              icon: <Cloud />,
              action: handleOpenSync,
              visible: isLineKnown,
            },
            /* R29 names two verbs, not one wearing the other's id: *Change* and
               *Disconnect* are different intents and both open the pane, which
               is where the confirmation lives (C47). */
            {
              id: 'disconnect-remote',
              label: 'Disconnect backup',
              group: 'History',
              icon: <CloudOff />,
              action: handleOpenSync,
              visible: isLineKnown,
            },
          ]
        : [
            {
              id: 'connect-tau-cloud',
              label: 'Back up to the cloud',
              group: 'History',
              icon: <Cloud />,
              action: handleOpenSync,
            },
          ]),
      {
        id: 'sync-now',
        label: 'Sync now',
        group: 'History',
        icon: <RefreshCw />,
        action: syncNow,
        visible: isRemoteConnected,
        disabled: revisionStatus?.remote.phase !== 'connected' || syncReadOnly,
      },
      {
        id: 'save-revision',
        label: 'Save',
        group: 'History',
        icon: <Save />,
        action: saveRevision,
      },
      {
        id: 'create-version',
        label: 'Create version…',
        group: 'History',
        icon: <Tag />,
        action: handleCreateVersion,
        visible: canWriteHistory && headRevisionId !== undefined,
      },
      {
        id: 'switch-branch',
        label: 'Switch branch',
        group: 'History',
        icon: <GitBranch />,
        action: handleSwitchBranch,
        visible: isLineKnown && branchCount > 1,
      },
      {
        id: 'new-branch',
        label: 'New branch…',
        group: 'History',
        icon: <GitBranchPlus />,
        action: handleNewBranch,
        visible: canWriteHistory && headRevisionId !== undefined,
      },
      {
        id: 'reconnect-checkouts',
        label: 'Reconnect linked checkouts',
        group: 'History',
        icon: <Unplug />,
        action: handleReconnectCheckouts,
        /* Only while a listing keeps linked-checkout records unavailable, and never on a held copy: its inherited
         * records are dropped at its first open, and a held copy reconnects nothing until the person chooses (W9). */
        visible: canWriteHistory && (revisionStatus.unavailableCheckouts ?? 0) > 0 && revisionStatus.held !== true,
      },
      {
        id: 'undo-restore',
        label: 'Undo restore',
        group: 'History',
        icon: <Undo2 />,
        action: undo,
        visible: canUndoRestore,
      },
      {
        id: 'undo-operation',
        label: 'Undo',
        group: 'History',
        icon: <Undo2 />,
        action: undoOperation,
        visible: canUndo,
      },
      {
        id: 'share-project',
        label: 'Share project',
        group: 'Project',
        icon: <Share2 />,
        action: () => {
          openPanel('share');
        },
      },
      {
        id: 'open-parameters',
        label: 'Open parameters',
        group: 'Workbench',
        icon: <SlidersHorizontal />,
        action: () => {
          openPanel('parameters');
        },
      },
      {
        id: 'open-kinematics',
        label: 'Open kinematics',
        group: 'Workbench',
        icon: <Rotate3d />,
        action: () => {
          openPanel('kinematics');
        },
      },
      {
        id: 'open-files',
        label: 'Open files',
        group: 'Workbench',
        icon: <Files />,
        action: () => {
          openPanel('files');
        },
      },
      {
        id: 'open-model',
        label: 'Open model tree',
        group: 'Workbench',
        icon: <FileBox />,
        action: () => {
          openPanel('model');
        },
      },
      {
        id: 'open-details',
        label: 'Open project details',
        group: 'Workbench',
        icon: <Info />,
        action: () => {
          openPanel('details');
        },
      },
      {
        id: 'open-kernel',
        label: 'Open telemetry',
        group: 'Workbench',
        icon: <Activity />,
        action: () => {
          openPanel('kernel');
        },
        visible: isTauDebugEnabled,
      },
      {
        id: 'open-console',
        label: 'Open console',
        group: 'Workbench',
        icon: <Terminal />,
        action: () => {
          openPanel('console');
        },
        visible: isTauDebugEnabled,
      },
      {
        id: 'open-terminal',
        label: 'Open terminal',
        group: 'Workbench',
        icon: <SquareTerminal />,
        action: () => {
          openPanel('terminal');
        },
        visible: isTerminalSurfaceOffered({ desktop: isDesktopTarget(), profile: 'editor' }),
      },
      {
        id: 'revision-history',
        label: 'Open history',
        group: 'History',
        icon: <History />,
        action: () => {
          openPanel('revisions');
        },
      },
      {
        id: 'export',
        label: 'Export',
        group: 'Export',
        icon: <Download />,
        action: handleOpenExporter,
      },
      {
        id: 'download-zip',
        label: 'Download ZIP',
        group: 'Code',
        icon: <Download />,
        action: handleDownloadZip,
        disabled: !isProjectReady || fileCount === 0,
      },
      {
        id: 'update-thumbnail',
        label: 'Update thumbnail',
        group: 'Preview',
        icon: <GalleryThumbnails />,
        action: handleUpdateThumbnail,
        disabled: !isProjectReady || !mainCadRef,
      },
      {
        id: 'copy-png',
        label: 'Copy PNG to clipboard',
        group: 'Preview',
        icon: <Clipboard />,
        action: handleCopyPngToClipboard,
        disabled: !isProjectReady || !canCapturePng,
        visible: import.meta.env.DEV,
      },
      {
        id: 'download-png',
        label: 'Download PNG',
        group: 'Preview',
        icon: <ImageDown />,
        action: async () => handleDownloadPng(`${projectName}.png`),
        disabled: !isProjectReady || !canCapturePng,
      },
    ],
    [
      handleUpdateThumbnail,
      openPanel,
      isTauDebugEnabled,
      mainCadRef,
      canCapturePng,
      handleCopyPngToClipboard,
      handleDownloadPng,
      projectName,
      handleOpenExporter,
      handleDownloadZip,
      fileCount,
      isProjectReady,
      isRemoteConnected,
      isLineKnown,
      handleOpenSync,
      syncReadOnly,
      revisionStatus?.remote.phase,
      saveRevision,
      syncNow,
      undo,
      canUndoRestore,
      undoOperation,
      canUndo,
      canWriteHistory,
      headRevisionId,
      handleCreateVersion,
      handleSwitchBranch,
      handleNewBranch,
      handleReconnectCheckouts,
      branchCount,
    ],
  );

  return undefined;
}
