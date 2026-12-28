import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useSelector } from '@xstate/react';
import type { ChatSnapshot, SnapshotKernel } from '@taucad/chat';
import { buildSnapshotKernel } from '@taucad/chat/prompts';
import type { KernelOwner, KernelRoutingProfile } from '@taucad/chat/prompts';
import type { KernelPreference } from '@taucad/types/constants';
import { workbenchViewIdSchema } from '@taucad/workbench';
import type { WorkbenchEntries, WorkbenchNode, WorkbenchTab, WorkbenchView } from '@taucad/workbench';
import type { FileEntry } from '@taucad/types';
import { cadReferenceFromGeometryComponent, maxCadReferences } from '@taucad/chat/references';
import { maxSnapshotFileTreeEntries, maxSnapshotManifestBytes } from '@taucad/chat';
import type { CadReference } from '@taucad/chat/references';
import { buildGeometryComponentReference } from '@taucad/viewer/graphics/metadata/geometry-component-reference';
import type {
  ModelInteractionContext,
  ModelInteractionUnitState,
} from '@taucad/viewer/machines/model-interaction.machine';
import { useProject } from '#hooks/use-project.js';
import { useFileManager } from '#hooks/use-file-manager.js';
import { useCookie } from '#hooks/use-cookie.js';
import { cookieName } from '@taucad/ui-core/constants/cookie.constants';
import { useProjectWorkspace } from '#routes/w.$workspace.$project/project-workspace-context.js';
import type { WorkbenchLayoutSnapshot } from '#routes/w.$workspace.$project/workbench-layout-controller.js';
import { viewName } from '#workbench-records/view-titles.js';
import { useFeature } from '#flags/use-feature.js';
import { useRoutingKernelProfile } from '#hooks/use-routing-kernel-profile.js';
import { useProjectKernelOwner } from '#hooks/use-project-kernel-owner.js';

const emptyLayoutSnapshot = (): undefined => undefined;
const emptyLayoutSubscribe = (): (() => void) => () => undefined;

const activeTabs = (node: WorkbenchNode): WorkbenchTab[] =>
  node.kind === 'group'
    ? node.tabs.length === 0
      ? []
      : [node.tabs[node.active ?? node.tabs.length - 1]!]
    : node.children.flatMap(activeTabs);

/** Portable, bounded facts from the page's applied record state. */
export const projectWorkbenchSnapshot = ({
  current,
  viewRecords,
  entriesRecord,
  isTauDebugEnabled,
}: Readonly<{
  current: WorkbenchLayoutSnapshot | undefined;
  viewRecords: ReadonlyMap<string, WorkbenchView> | undefined;
  entriesRecord: WorkbenchEntries | undefined;
  isTauDebugEnabled: boolean;
}>): ChatSnapshot['workbench'] => {
  if (!current) {
    return undefined;
  }
  const { layout, refused, layoutDigest } = current;
  // A file whose name is no view id has no tab and no way to be named in a call, so the snapshot leaves it out.
  const views = [...(viewRecords ?? new Map<string, WorkbenchView>())]
    .flatMap(([key, view]) => {
      const id = workbenchViewIdSchema.safeParse(key).data;
      return id === undefined
        ? []
        : [
            {
              id,
              name: viewName(view),
              entryPath: view.entryPath,
              camera: view.camera.kind === 'preset' ? view.camera.preset : view.camera.kind,
            },
          ];
    })
    .slice(0, 16);
  const entries = Object.entries(entriesRecord?.entries ?? {})
    .slice(0, 16)
    .map(([path, settings]) => ({
      path,
      ...(settings.renderTimeout === undefined ? {} : { renderTimeout: settings.renderTimeout }),
      hidden: settings.components?.hidden.length ?? 0,
    }));
  const visible = [...activeTabs(layout.viewer), ...(layout.lanes.workbench ? activeTabs(layout.workbench) : [])].slice(
    0,
    32,
  );
  const boundedRefused = refused.slice(0, 16);
  const unavailable: NonNullable<ChatSnapshot['workbench']>['unavailable'] = isTauDebugEnabled
    ? []
    : ['kernel', 'console'];
  return { layoutDigest, lanes: layout.lanes, visible, views, entries, unavailable, refused: boundedRefused };
};

const sourceUnitPrefix = 'file:';

const selectedReferences = (unit: ModelInteractionUnitState): CadReference[] => {
  const { manifest } = unit;
  if (!manifest) {
    return [];
  }
  return unit.selectedComponentIds.slice(0, maxCadReferences).flatMap((componentId) => {
    const node = manifest.nodesById[componentId];
    const reference = node ? buildGeometryComponentReference(manifest, node) : undefined;
    return reference ? [cadReferenceFromGeometryComponent(reference)] : [];
  });
};

/**
 * The viewer's selection as structured references (blueprint D6): the selected components of one source file's
 * model, preferring the entry the editor shows when several files have a selection. Geometry without a source file
 * (`geometry:<hash>` units) cannot be referenced and is skipped.
 */
export const projectViewerSelection = (
  context: Pick<ModelInteractionContext, 'unitsById' | 'unitOrder'>,
  preferredPath: string | undefined,
): ChatSnapshot['viewerSelection'] => {
  const candidates = context.unitOrder.flatMap((unitId) => {
    const unit = context.unitsById[unitId];
    if (!unitId.startsWith(sourceUnitPrefix) || !unit || unit.selectedComponentIds.length === 0) {
      return [];
    }
    const selected = selectedReferences(unit);
    return selected.length === 0 ? [] : [{ entryPath: unitId.slice(sourceUnitPrefix.length), selected }];
  });
  return candidates.find((candidate) => candidate.entryPath === preferredPath) ?? candidates[0];
};

/**
 * The snapshot's `kernel` object (AKS-7): the facts an external agent reads to keep or choose a kernel, rendered from
 * the same state the Tau agent's kernel text is, so it asks for no kernel announcement (agent user-facing prose
 * blueprint, C6).
 */
export const projectSnapshotKernel = (
  input: Readonly<{
    preference: KernelPreference;
    owner: KernelOwner | undefined;
    profile: KernelRoutingProfile;
  }>,
): SnapshotKernel =>
  buildSnapshotKernel({
    preference: input.preference,
    ...(input.owner === undefined ? {} : { owner: input.owner }),
    profile: input.profile,
  });

/**
 * Hook to get the current chat snapshot for message context.
 * This provides the LLM with awareness of what the user is currently working on.
 *
 * The snapshot includes:
 * - fileTree: The project's files as the page's tree holds them, marked complete when every directory was read
 * - manifest: `tau.json` as text when it is small (travels with the file tree's toggle)
 * - activeFile: The file currently being rendered by the CAD engine
 * - openFiles: The files currently open in editor tabs
 * - viewerSelection: The components selected in the viewer, as structured references
 *
 * - kernel: The kernel preference, owner, availability and rendered kernel text (always sent)
 *
 * Each other component can be toggled via user preferences (cookies).
 *
 * @returns ChatSnapshot object
 */
/**
 * The project's files as the snapshot tells them to the model.
 *
 * Only the project's own rows: the pane composes read-only overlays into the
 * same tree (W2), and advertising several hundred system skill bundle files as
 * project context is exactly the noise the Exclusion Matrix keeps out. A text
 * file's kind travels with its line count, which the wire requires beside it;
 * a text row a head listing has not counted yet goes without either.
 *
 * @param entries - The file tree's rows.
 * @returns The snapshot's `fileTree`.
 */
export const projectFileTree = (entries: Iterable<FileEntry>): NonNullable<ChatSnapshot['fileTree']> =>
  [...entries]
    .filter(
      (entry): entry is Extract<FileEntry, { type: 'file' }> =>
        entry.type === 'file' && (entry.provenance === undefined || entry.provenance.source === 'project'),
    )
    .map((item): NonNullable<ChatSnapshot['fileTree']>[number] => {
      const name = item.path.split('/').pop() ?? item.path;
      if (item.contentKind === 'binary') {
        return { path: item.path, name, type: 'file', size: item.size, contentKind: 'binary' };
      }
      return item.lineCount === undefined
        ? { path: item.path, name, type: 'file', size: item.size }
        : { path: item.path, name, type: 'file', size: item.size, contentKind: 'text', lineCount: item.lineCount };
    })
    .sort(byDepthThenPath);

const depthOf = (path: string): number => path.split('/').length;
/* Shallowest first, then by path in code-unit order: the same tree always yields the same snapshot. */
function byDepthThenPath(left: { path: string }, right: { path: string }): number {
  const depth = depthOf(left.path) - depthOf(right.path);
  if (depth !== 0) {
    return depth;
  }
  return left.path < right.path ? -1 : left.path > right.path ? 1 : 0;
}

/**
 * The snapshot's bounded file tree (D18): {@link projectFileTree}'s rows cut
 * at {@link maxSnapshotFileTreeEntries}, with how many the cut left out.
 *
 * @param entries - The file tree's rows.
 * @returns The listed rows, and the count omitted when the bound cut any.
 */
export const boundedProjectFileTree = (
  entries: Iterable<FileEntry>,
): Pick<ChatSnapshot, 'fileTree' | 'fileTreeOmitted' | 'fileTreeComplete'> & {
  fileTree: NonNullable<ChatSnapshot['fileTree']>;
} => {
  const all = [...entries];
  const rows = projectFileTree(all);
  if (rows.length > maxSnapshotFileTreeEntries) {
    return {
      fileTree: rows.slice(0, maxSnapshotFileTreeEntries),
      fileTreeOmitted: rows.length - maxSnapshotFileTreeEntries,
    };
  }
  return projectDirectoriesRead(all) ? { fileTree: rows, fileTreeComplete: true } : { fileTree: rows };
};

/**
 * Whether the tree holds every project file (SN-1). The page reads a directory when something opens it, so the tree
 * is the whole project only once the root and every project directory under it have been read. Overlay directories
 * (dependencies, system skills) are not project rows and do not count.
 *
 * @param entries - The file tree's rows.
 * @returns `true` when no project directory is still unread.
 */
const projectDirectoriesRead = (entries: readonly FileEntry[]): boolean => {
  let isRootRead = false;
  for (const entry of entries) {
    if (entry.type !== 'dir' || (entry.provenance !== undefined && entry.provenance.source !== 'project')) {
      continue;
    }
    if (entry.isDirectoryResolved !== true) {
      return false;
    }
    isRootRead ||= entry.path === '';
  }
  return isRootRead;
};

/** The project manifest's path, at the project root. */
const manifestPath = 'tau.json';

/**
 * The snapshot's `manifest` (SN-1): the manifest's text when it is at most {@link maxSnapshotManifestBytes} and valid
 * UTF-8. A larger or undecodable one is left for the agent to read.
 *
 * @param bytes - The bytes of `tau.json`.
 * @returns The text, or `undefined`.
 */
export const snapshotManifestOf = (bytes: Uint8Array<ArrayBuffer>): string | undefined => {
  if (bytes.byteLength > maxSnapshotManifestBytes) {
    return undefined;
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
};

export function useChatSnapshot(preference: KernelPreference): ChatSnapshot | undefined {
  const projectContext = useProject({ enableNoContext: true });
  // oxlint-disable-next-line typescript/no-unnecessary-condition -- chat can mount without the project workspace provider.
  const layoutController = useProjectWorkspace({ enableNoContext: true })?.layoutController;
  const layoutSnapshot = useSyncExternalStore(
    layoutController?.subscribe ?? emptyLayoutSubscribe,
    layoutController?.snapshot ?? emptyLayoutSnapshot,
    emptyLayoutSnapshot,
  );
  const isTauDebugEnabled = useFeature('tauDebug');
  const editorRef = projectContext?.editorRef;
  const { treeService, readFile } = useFileManager();

  const [bounded, setBounded] = useState<ReturnType<typeof boundedProjectFileTree> | undefined>();
  const fileTree = bounded?.fileTree;
  /* The manifest row's size and time: the manifest is read again when either changes, and not at all over the bound. */
  const [manifestVersion, setManifestVersion] = useState<string | undefined>();
  const [manifestRead, setManifestRead] = useState<Readonly<{ version: string; text: string | undefined }>>();
  /* A read belongs to the version it was made for: a changed or removed manifest carries nothing until it is read. */
  const manifest =
    manifestRead !== undefined && manifestRead.version === manifestVersion ? manifestRead.text : undefined;

  useEffect(() => {
    if (!treeService) {
      return;
    }

    /* One rebuild per frame however many change sets land in it. */
    let frame: number | undefined;
    const sync = (): void => {
      frame = undefined;
      const tree = treeService.getTreeSnapshot();
      setBounded(boundedProjectFileTree(tree.values()));
      const manifestRow = tree.get(manifestPath);
      setManifestVersion(
        manifestRow?.type === 'file' && manifestRow.size <= maxSnapshotManifestBytes
          ? `${String(manifestRow.size)}:${String(manifestRow.mtimeMs)}`
          : undefined,
      );
    };
    const schedule = (): void => {
      frame ??= requestAnimationFrame(sync);
    };

    sync();
    const unsubscribe = treeService.subscribeTree(schedule);

    return () => {
      unsubscribe();
      if (frame !== undefined) {
        cancelAnimationFrame(frame);
      }
    };
  }, [treeService]);

  useEffect(() => {
    if (manifestVersion === undefined) {
      return;
    }
    let isCurrent = true;
    const read = async (): Promise<void> => {
      let text: string | undefined;
      try {
        text = snapshotManifestOf(await readFile(manifestPath));
      } catch {
        /* An unreadable manifest is left out; the agent can still read it. */
      }
      if (isCurrent) {
        setManifestRead({ version: manifestVersion, text });
      }
    };
    void read();
    return () => {
      isCurrent = false;
    };
  }, [manifestVersion, readFile]);

  const routingProfile = useRoutingKernelProfile();
  const owner = useProjectKernelOwner();

  const editorState = useSelector(
    editorRef,
    (state) => {
      if (!state) {
        return { activeFilePath: undefined, openFiles: [] };
      }

      const active = state.context.openFiles.find((f) => f.paneId === state.context.activePaneId);
      return {
        activeFilePath: active?.path,
        openFiles: state.context.openFiles,
      };
    },
    (previous, next) =>
      previous.activeFilePath === next.activeFilePath &&
      previous.openFiles.length === next.openFiles.length &&
      previous.openFiles.every((file, index) => file.path === next.openFiles[index]?.path),
  );

  const viewerSelection = useSelector(
    projectContext?.modelInteractionRef,
    (state) => (state ? projectViewerSelection(state.context, editorState.activeFilePath) : undefined),
    (previous, next) => JSON.stringify(previous) === JSON.stringify(next),
  );

  const [includeFileSystem] = useCookie(cookieName.chatCtxFs, true);
  const [includeActiveFile] = useCookie(cookieName.chatCtxActive, true);
  const [includeOpenFiles] = useCookie(cookieName.chatCtxOpen, true);

  return useMemo((): ChatSnapshot | undefined => {
    const snapshot: ChatSnapshot = {};
    const fileByPath = new Map(
      (fileTree ?? []).map((entry): [string, NonNullable<ChatSnapshot['fileTree']>[number]] => [entry.path, entry]),
    );
    const enrichFileReference = (path: string, fallbackName: string): NonNullable<ChatSnapshot['activeFile']> => {
      const entry = fileByPath.get(path);
      if (entry?.type !== 'file') {
        return { path, name: fallbackName };
      }
      if (!('contentKind' in entry)) {
        return { path, name: fallbackName };
      }
      return entry.contentKind === 'text'
        ? {
            path,
            name: fallbackName,
            size: entry.size,
            contentKind: 'text',
            lineCount: entry.lineCount,
          }
        : {
            path,
            name: fallbackName,
            size: entry.size,
            contentKind: 'binary',
          };
    };

    if (includeFileSystem && bounded) {
      snapshot.fileTree = bounded.fileTree;
      if (bounded.fileTreeOmitted !== undefined) {
        snapshot.fileTreeOmitted = bounded.fileTreeOmitted;
      }
      if (bounded.fileTreeComplete === true) {
        snapshot.fileTreeComplete = true;
      }
      if (manifest !== undefined) {
        snapshot.manifest = manifest;
      }
    }

    if (includeActiveFile && editorState.activeFilePath) {
      snapshot.activeFile = enrichFileReference(
        editorState.activeFilePath,
        editorState.activeFilePath.split('/').pop() ?? editorState.activeFilePath,
      );
    }

    if (includeOpenFiles && editorState.openFiles.length > 0) {
      snapshot.openFiles = editorState.openFiles.map((file) => enrichFileReference(file.path, file.name));
    }

    const workbench = projectWorkbenchSnapshot({
      current: layoutSnapshot,
      viewRecords: projectContext?.viewRecords,
      entriesRecord: projectContext?.entriesRecord,
      isTauDebugEnabled,
    });
    if (workbench) {
      snapshot.workbench = workbench;
    }

    if (viewerSelection) {
      snapshot.viewerSelection = viewerSelection;
    }

    /* Not a context toggle: the kernel facts decide what an external agent may write, so they always travel. */
    snapshot.kernel = projectSnapshotKernel({
      preference,
      owner,
      profile: routingProfile,
    });

    return snapshot;
  }, [
    includeFileSystem,
    bounded,
    fileTree,
    manifest,
    includeActiveFile,
    editorState.activeFilePath,
    includeOpenFiles,
    editorState.openFiles,
    layoutSnapshot,
    projectContext?.viewRecords,
    projectContext?.entriesRecord,
    isTauDebugEnabled,
    viewerSelection,
    preference,
    owner,
    routingProfile,
  ]);
}
