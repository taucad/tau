// oxlint-disable max-lines -- TODO: refactor this component to be more manageable
import {
  heldRevealLifetimeMilliseconds,
  runWhenRendered,
  subscribeWorkbenchFileReveal,
  subscribeWorkbenchNewFile,
} from '#routes/w.$workspace.$project/workbench-reveal.js';
import { useLargeObjectPending, useProjectAvailability } from '#hooks/use-project-availability.js';
import { ProjectWaitSkeleton } from '#routes/w.$workspace.$project/project-wait-skeleton.js';
import { useCallback, useId, useState, useRef, useMemo, useEffect, memo } from 'react';
import { createPortal, flushSync } from 'react-dom';
import type { ItemInstance, TreeInstance } from '@headless-tree/core';
import {
  FilePlus,
  FolderPlus,
  Box,
  Folder,
  FolderOpen,
  CopyMinus,
  Edit,
  Upload,
  Copy,
  Trash2,
  Download,
  Eye,
  Code,
  Clipboard,
  Lock,
} from 'lucide-react';
import { Loader } from '@taucad/ui/components/loader';
import { useSelector } from '@xstate/react';
import {
  AssistiveDndState,
  syncDataLoaderFeature,
  selectionFeature,
  hotkeysCoreFeature,
  dragAndDropFeature,
  keyboardDragAndDropFeature,
  renamingFeature,
  searchFeature,
  expandAllFeature,
  propMemoizationFeature,
} from '@headless-tree/core';
import { useTree, AssistiveTreeDescription } from '@headless-tree/react';
import { tauFileDragMime } from '@taucad/types/constants';
import { availableKernelConfigurations } from '#constants/available-kernel-configurations.js';
import type { KernelConfiguration } from '@taucad/types/constants';
import type { FileItem } from '@taucad/ui-core/types/editor.types';
import type { FileEntry, FileProvenance } from '@taucad/types';
import { cn } from '@taucad/ui/utils/cn';
import { Button, buttonVariants } from '@taucad/ui/components/button';
import { Badge } from '@taucad/ui/components/badge';
import { Input } from '@taucad/ui/components/input';
import { SearchInput } from '@taucad/ui/components/search-input';
import { PaneSearchRegion } from '@taucad/ui/components/pane-search';
import { toast } from '@taucad/ui/components/sonner';
import {
  FloatingPanelContent,
  FloatingPanelContentBody,
  FloatingPanelMenuButton,
  FloatingPanelButtonGroup,
  PaneHeader,
} from '#components/ui/floating-panel.js';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@taucad/ui/components/alert-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
  DropdownMenuLabel,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from '@taucad/ui/components/dropdown-menu';
import { useProject } from '#hooks/use-project.js';
import { mountFileOperationParticipants } from '@taucad/files-ui/filesystem/file-operation-participants';
import { useWorkbenchViewCommands } from '#workbench-records/view-actions.js';
import { useProjectWorkspace } from '#routes/w.$workspace.$project/project-workspace-context.js';
import type { ViewerNode } from '@taucad/workbench';
import { PanelEmptyState } from '@taucad/ui/components/panel-empty-state';
import { HighlightText } from '@taucad/ui/components/highlight-text';
import {
  SidebarRowActions,
  SidebarRowContextMenu,
  SidebarRowMenuButton,
  sidebarRowClass,
} from '#components/nav/sidebar-row.js';
import type { SidebarRowMenuItems } from '#components/nav/sidebar-row.js';
import { FileExtensionIcon, getIconIdForFilename } from '@taucad/ui-kit/icons/file-extension-icon';
import { getFileExtension, encodeTextFile } from '@taucad/ui-core/utils/filesystem.utils';
import { downloadBlob, asBuffer } from '@taucad/utils/file';
import { zipDownloadCeiling } from '@taucad/ui-core/utils/zip-download.utils';
import { useFileManager } from '#hooks/use-file-manager.js';
import { useFileTreeSelector } from '@taucad/files-ui/hooks/use-file-tree';
import { useDirectoryListing } from '@taucad/fs-client/react/use-directory-listing';
import { useKeybinding } from '@taucad/ui/components/keyboard';
import type { KeyCombination } from '@taucad/ui/utils/keys';
import { KeyShortcut } from '@taucad/ui/components/key-shortcut';
import { parentDirectory } from '@taucad/utils/path';
import { useRowWindow } from '@taucad/project-workspace/hooks/use-row-window';

import type { TreeItemData } from '@taucad/files-ui/utils/file-tree.utils';
import {
  buildFileTreeIndex,
  indexedItemData,
  isEditorSystemArtifactPath,
} from '@taucad/files-ui/utils/file-tree.utils';
import { fileProvenanceLabel } from '@taucad/ui-core/lib/file-provenance-labels';
import type { FileProvenanceLabel } from '@taucad/ui-core/lib/file-provenance-labels';
import { isWorkspaceMutationErrorLike, workspaceMutationErrorCopy } from '@taucad/ui-core/filesystem/workspace-errors';
import type { WorkspaceMutationErrorLike } from '@taucad/ui-core/filesystem/workspace-errors';
import { OverwriteConfirmDialog } from '@taucad/files-ui/components/filesystem/overwrite-confirm-dialog';
import type { OverwriteConfirmResult } from '@taucad/files-ui/components/filesystem/overwrite-confirm-dialog';
import {
  createFileTreeMoveEdits,
  fileTreeRootId,
  joinFileTreePath,
  resolveFileTreeTargetDirectory,
} from '@taucad/project-workspace/utils/file-tree-targets';
import {
  canReadForeignFileTreeDrop,
  collectDropDirectoryPaths,
  ingestFileTreeDataTransfer,
} from '@taucad/project-workspace/utils/file-tree-drop-ingestion';
import type {
  DroppedDirectory,
  DroppedFile,
  DropIngestionResult,
} from '@taucad/project-workspace/utils/file-tree-drop-ingestion';
import {
  copyTextToClipboard,
  summarizeFileTreeImport,
} from '@taucad/project-workspace/utils/file-tree-operation-results';
import {
  createFileTreeDownloadError,
  getFileTreeDownloadErrorMessage,
  getFileTreeDownloadPolicy,
} from '@taucad/files-ui/utils/file-tree-download-policy';
import { desktopBridge } from '@taucad/files-ui/filesystem/desktop-bridge';
import { previewProjectFileInQuickLook } from '@taucad/files-ui/filesystem/desktop-quick-look';
import type { QuickLookServices } from '@taucad/files-ui/filesystem/desktop-quick-look';
import { desktopKernelOptions } from '#constants/desktop-kernel-options.js';
import { NativeFileManagerIcon, useRevealInFileManager } from '#hooks/use-native-file-manager.js';
import type { RevealInFileManager } from '#hooks/use-native-file-manager.js';
import { loadCode } from '@taucad/ui-core/lib/code-loading';
import { ReadOnlyGlyph } from '#components/panes/read-only-glyph.js';
import { workbenchViewIdSchema } from '@taucad/workbench';

/**
 * What one row shows about where its bytes come from.
 *
 * `isSubtreeRoot` and `subtreeRootLevel` are derived from the rows themselves —
 * the shallowest ancestor the view serves from the same non-project source — so
 * the badge, the lock and the dashed rail land on the mount root and nothing
 * below it, without any path knowing what a bundle is.
 */
type RowPresentation = FileProvenanceLabel & {
  readonly provenance: FileProvenance | undefined;
  readonly isSubtreeRoot: boolean;
  readonly subtreeRootLevel?: number;
  /**
   * A file a tree write has yet to land, or a folder only such files make (STO-25, I7): shown arriving, never missing,
   * and read-only until it lands.
   */
  readonly isArriving?: boolean;
  /**
   * Whether a file opens read-only, where it differs from `readOnly`: an arriving file is read-only in the tree only
   * until it lands, so it opens as its source says, and its pane waits for its bytes.
   */
  readonly opensReadOnly?: boolean;
};

/** The shared read-only refusal copy, read once so the call site is not a pseudo-constructor. */
/** Quick Look converts through the project's desktop kernel, its attempts reported as `quicklook`. */
const quickLookServices: QuickLookServices = {
  resolveKernelOptions: async (projectId, computeMode) => desktopKernelOptions(projectId, undefined, computeMode)(),
  async loadRuntimeObserver() {
    const { observeRuntimeClient } = await loadCode(async () => {
      const { observeRuntimeClient } = await import('#telemetry/runtime-telemetry.js');
      return { observeRuntimeClient };
    });
    return (client) => observeRuntimeClient(client, 'quicklook');
  },
};

const readOnlyPathMessage = (path: string): string => {
  const copy = workspaceMutationErrorCopy.READ_ONLY_MOUNT;
  return typeof copy === 'function' ? copy({ path }) : copy;
};

const parentOfTreePath = (path: string): string => {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? '' : path.slice(0, slash);
};

/** A row nothing stamped and nothing above it owns: the project's own, unremarkable. */
const plainPresentation: RowPresentation = Object.freeze({
  ...fileProvenanceLabel(undefined, ''),
  provenance: undefined,
  isSubtreeRoot: true,
});

const selectTree = (tree: Map<string, FileEntry>): Map<string, FileEntry> => tree;

/** Same provenance facts, whether or not the listing minted a new object for them. */
const sameProvenance = (previous?: FileProvenance, next?: FileProvenance): boolean =>
  previous === next ||
  (previous?.source === next?.source &&
    previous?.versioned === next?.versioned &&
    previous?.agentAccess === next?.agentAccess &&
    previous?.identity === next?.identity &&
    previous?.overrides === next?.overrides);

/* A row a tree write has yet to land, or a folder only such rows make (STO-25, I7). */
const isArrivingEntry = (entry: FileEntry): boolean => entry.pending === true;

/**
 * Whether two tree snapshots draw the same rows.
 *
 * A row shows its path, name, kind and provenance, never size or mtime, so a
 * content write (a parameter commit, an agent edit) leaves the tree as it was.
 */
function sameTreeRows(previous: ReadonlyMap<string, FileEntry>, next: ReadonlyMap<string, FileEntry>): boolean {
  if (previous.size !== next.size) {
    return false;
  }
  for (const [path, entry] of next) {
    const before = previous.get(path);
    if (
      before !== entry &&
      (before?.name !== entry.name ||
        before.type !== entry.type ||
        isArrivingEntry(before) !== isArrivingEntry(entry) ||
        !sameProvenance(before.provenance, entry.provenance))
    ) {
      return false;
    }
  }
  return true;
}

/** One pass over the tree snapshot: label every row, then find each non-project subtree's root. */
function buildRowPresentation(fileTreeMap: ReadonlyMap<string, FileEntry>): Map<string, RowPresentation> {
  const labels = new Map<string, FileProvenanceLabel & { provenance: FileProvenance | undefined }>();
  for (const [path, entry] of fileTreeMap) {
    labels.set(path, { ...fileProvenanceLabel(entry.provenance, path), provenance: entry.provenance });
  }

  const presentation = new Map<string, RowPresentation>();
  for (const [path, label] of labels) {
    /* Not on disk yet: nothing may rename, move, delete or make anything inside it until it lands. */
    const arriving = isArrivingEntry(fileTreeMap.get(path)!)
      ? { isArriving: true, readOnly: true, opensReadOnly: label.readOnly }
      : {};
    if (!label.readOnly) {
      presentation.set(path, { ...label, isSubtreeRoot: true, ...arriving });
      continue;
    }

    let subtreeRoot = path;
    for (
      let parent = parentOfTreePath(path);
      parent !== '' && (labels.get(parent)?.readOnly ?? false);
      parent = parentOfTreePath(parent)
    ) {
      subtreeRoot = parent;
    }

    presentation.set(path, {
      ...label,
      isSubtreeRoot: subtreeRoot === path,
      subtreeRootLevel: subtreeRoot.split('/').length - 1,
      ...arriving,
    });
  }

  return presentation;
}

const rootId = fileTreeRootId;
const keyboardDragStartHotkey = 'Control+ShiftLeft+KeyD';
const keyboardDragStartRightShiftHotkey = 'Control+ShiftRight+KeyD';
const keyboardDragStartLabel = 'Control+Shift+D';
type FileTreeAssistiveDndLabel = NonNullable<
  React.ComponentProps<typeof AssistiveTreeDescription<TreeItemData>>['getLabel']
>;

const confirmDeleteKeyCombination = {
  key: 'Enter',
} satisfies KeyCombination;

type PendingFolder = {
  parentPath: string; // '' for root
  error: string | undefined;
};

type PendingFile = {
  parentPath: string; // '' for root
  extension: string;
  defaultName: string;
  content: string;
  error: string | undefined;
};

type ForeignDropTarget = {
  readonly path: string;
  readonly isFolder: boolean;
  readonly dataTransfer: DataTransfer;
};

function startFileTreeKeyboardDrag(treeInstance: TreeInstance<TreeItemData>): void {
  const selectedItems = treeInstance.getSelectedItems();
  const focusedItem = treeInstance.getFocusedItem();
  treeInstance.startKeyboardDrag(selectedItems.includes(focusedItem) ? selectedItems : [...selectedItems, focusedItem]);
}

const getFileTreeAssistiveDndLabel: FileTreeAssistiveDndLabel = (dnd, assistiveState, hotkeys): string => {
  const itemNames = dnd?.draggedItems?.map((item) => item.getItemName()).join(', ') ?? '';
  const dragTarget = dnd?.dragTarget;
  const position =
    dragTarget === undefined
      ? 'None'
      : 'childIndex' in dragTarget
        ? `${dragTarget.childIndex} of ${dragTarget.item.getChildren().length} in ${dragTarget.item.getItemName()}`
        : `in ${dragTarget.item.getItemName()}`;
  const navGuide =
    `Press ${hotkeys.dragUp.hotkey} and ${hotkeys.dragDown.hotkey} to move up or down, ` +
    `${hotkeys.completeDrag.hotkey} to drop, ${hotkeys.cancelDrag.hotkey} to abort.`;

  switch (assistiveState) {
    case AssistiveDndState.Started: {
      return itemNames
        ? `Dragging ${itemNames}. Current position: ${position}. ${navGuide}`
        : `Current position: ${position}. ${navGuide}`;
    }
    case AssistiveDndState.Dragging: {
      return itemNames ? `${itemNames}, ${position}` : position;
    }
    case AssistiveDndState.Completed: {
      return `Drag completed. Press ${keyboardDragStartLabel} to move selected items`;
    }
    case AssistiveDndState.Aborted: {
      return `Drag cancelled. Press ${keyboardDragStartLabel} to move selected items`;
    }
    case AssistiveDndState.None: {
      return `Press ${keyboardDragStartLabel} to move selected items`;
    }
  }
};

function getForeignDropTargetFromEvent(event: DragEvent): Omit<ForeignDropTarget, 'dataTransfer'> {
  const targetElement = event.target instanceof Element ? event.target : undefined;
  const itemElement = targetElement?.closest<HTMLElement>('[data-file-tree-path]');
  if (!itemElement) {
    return { path: rootId, isFolder: true };
  }

  return {
    path: itemElement.dataset['fileTreePath'] ?? rootId,
    isFolder: itemElement.dataset['fileTreeKind'] !== 'file',
  };
}

function surfaceDropIngestionResult(result: Exclude<DropIngestionResult, { type: 'entries' }>): void {
  switch (result.type) {
    case 'empty': {
      toast.error(
        result.reason === 'no-items'
          ? 'Drop did not include any files or folders.'
          : 'No readable files or folders were found in the drop.',
      );
      return;
    }
    case 'unsupported': {
      toast.error(
        result.reason === 'recursive-folder-drop-unavailable'
          ? 'Dropped folders cannot be read here.'
          : 'Dropped items could not be read.',
      );
      return;
    }
    case 'error': {
      toast.error('Drop failed.', { description: result.message });
    }
  }
}

function addDeletedDescendantPaths(options: {
  readonly deletedPaths: Set<string>;
  readonly fileTreeMap: ReadonlyMap<string, unknown>;
  readonly path: string;
}): void {
  const descendantPrefix = `${options.path}/`;
  for (const [key] of options.fileTreeMap) {
    if (!key.startsWith(descendantPrefix)) {
      continue;
    }

    options.deletedPaths.add(key);
  }
}

type ChatEditorFileTreeProps = {
  readonly actionsContainer?: Element | DocumentFragment;
  /** The formatted key combination that toggles the pane, for the header's Close. */
  readonly closeShortcut?: string;
  readonly showTitle?: boolean;
  readonly borderless?: boolean;
  readonly onRequestOpen?: () => void;
  readonly onOpenFile?: (path: string, readOnly?: boolean) => void;
  readonly shouldHandleReveal?: () => boolean;
  readonly readOnly?: boolean;
};

export const ChatEditorFileTree = memo(function ({
  actionsContainer,
  closeShortcut,
  showTitle = true,
  borderless = false,
  onRequestOpen,
  onOpenFile,
  shouldHandleReveal,
  readOnly = false,
}: ChatEditorFileTreeProps): React.JSX.Element {
  // It's necessary to opt out of React Compiler auto-memoization for this component due to:
  // https://headless-tree.lukasbach.com/guides/react-compiler/
  'use no memo'; // Opt out of React Compiler memoization
  const { projectRef, editorRef, parameterService, viewRecords, changeEntryPaths } = useProject();
  const viewCommands = useWorkbenchViewCommands();
  // oxlint-disable-next-line typescript/no-unnecessary-condition -- Shared/read-only trees can render outside a project workspace.
  const layoutController = useProjectWorkspace({ enableNoContext: true })?.layoutController;
  const viewRecordsRef = useRef(viewRecords);
  const observedViewRecordsRef = useRef(viewRecords);
  if (observedViewRecordsRef.current !== viewRecords) {
    observedViewRecordsRef.current = viewRecords;
    viewRecordsRef.current = viewRecords;
  }
  const onWorkbenchPathChange = useCallback(
    async (
      change: Readonly<{ type: 'rename'; oldPath: string; newPath: string } | { type: 'delete'; path: string }>,
    ): Promise<void> => {
      const source = change.type === 'rename' ? change.oldPath : change.path;
      // oxlint-disable-next-line typescript/no-restricted-types -- The record schema explicitly permits a cleared entry binding.
      const matches = (path: string | null): boolean =>
        path !== null && (path === source || path.startsWith(`${source}/`));
      const affected = [...viewRecordsRef.current].flatMap(([id, record]) => {
        const viewId = workbenchViewIdSchema.safeParse(id).data;
        return viewId !== undefined && matches(record.entryPath) ? ([[viewId, record]] as const) : [];
      });
      try {
        for (const [viewId, record] of affected) {
          let nextRecord: typeof record | undefined;
          const saved =
            change.type === 'rename'
              ? // oxlint-disable-next-line eslint/no-await-in-loop -- Checked record edits must preserve file-event order.
                await viewCommands.edit(viewId, (current) => {
                  const latest = current ?? record;
                  nextRecord = matches(latest.entryPath)
                    ? { ...latest, entryPath: `${change.newPath}${latest.entryPath!.slice(source.length)}` }
                    : latest;
                  return nextRecord;
                })
              : // oxlint-disable-next-line eslint/no-await-in-loop -- Checked record deletes must preserve file-event order.
                await viewCommands.remove(viewId);
          if (!saved) {
            throw new Error(`View ${viewId} could not follow the file change.`);
          }
          const nextRecords = new Map(viewRecordsRef.current);
          if (nextRecord) {
            nextRecords.set(viewId, nextRecord);
          } else {
            nextRecords.delete(viewId);
          }
          viewRecordsRef.current = nextRecords;
        }
        if (!(await changeEntryPaths(change))) {
          throw new Error('Entry settings could not follow the file change.');
        }
        if (change.type === 'delete' && affected.length > 0) {
          const current = layoutController?.snapshot()?.layout.viewer;
          if (current) {
            const removed = new Set(affected.map(([id]) => id));
            const omit = (node: ViewerNode): ViewerNode =>
              node.kind === 'group'
                ? { ...node, tabs: node.tabs.filter((tab) => !removed.has(tab.view)), active: undefined }
                : { ...node, children: node.children.map(omit) };
            layoutController.personViewerChanged(omit(current));
          }
        }
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'Workbench records could not follow the file change.');
      }
    },
    [changeEntryPaths, layoutController, viewCommands],
  );
  const fileManager = useFileManager();
  const {
    overrideUnit,
    contentService,
    whenServicesReady,
    writeFile,
    renameFile,
    duplicateFile,
    deleteFile,
    getZippedDirectory,
    createDirectory,
    deleteDirectory,
    bulkMove,
    canMove,
    canRename,
    canCreate,
    canDelete,
    runtimeFileSystem,
  } = fileManager;
  const projectId = useSelector(projectRef, (state) => state.context.project?.id);
  const openFiles = useSelector(editorRef, (state) => state.context.openFiles);
  const activeFilePath = useSelector(editorRef, (state) => {
    const id = state.context.activePaneId;
    return id === undefined ? undefined : state.context.openFiles.find((file) => file.paneId === id)?.path;
  });

  useEffect(() => {
    // Editor → FileManager coordination (reading file content for the editor)
    // Note: Editor file navigation no longer drives the viewport.
    // The viewport has its own independent FileSelector (Step 7).
    const fileOpenedSub = editorRef.on('fileOpened', (event) => {
      // Warm the editor's typed content outcome. `resolve` publishes a missing,
      // binary or unreadable file as its outcome instead of rejecting, so a file
      // opened before it is written (or after it is removed) is not reported as
      // an unhandled rejection.
      void contentService?.resolve(event.path);
    });

    // Mount file-operation participants. This is the single funnel
    // that propagates rename/delete events into editor + project
    // machine intents. UI components must NOT dispatch
    // renameFile/closeFile in response to filesystem mutations — the
    // participant does it once, centrally.
    const participantDispose =
      contentService && !readOnly
        ? mountFileOperationParticipants({
            contentService,
            editorRef,
            projectRef,
            parameterFiles: parameterService,
            onWorkbenchPathChange,
          })
        : undefined;

    return () => {
      fileOpenedSub.unsubscribe();
      participantDispose?.();
    };
  }, [projectRef, editorRef, contentService, readOnly, parameterService, onWorkbenchPathChange]);

  const requestOpenFile = useCallback(
    (path: string, fileReadOnly?: boolean) => {
      const shouldReadOnly = readOnly || fileReadOnly;
      if (onOpenFile) {
        onOpenFile(path, shouldReadOnly ? true : undefined);
        return;
      }
      editorRef.send({ type: 'openFile', path, source: 'user', readOnly: shouldReadOnly ? true : undefined });
    },
    [editorRef, onOpenFile, readOnly],
  );

  const { treeService } = fileManager;
  const [rootListingRetry, setRootListingRetry] = useState(0);
  const rootListing = useDirectoryListing(treeService, '', { reloadToken: rootListingRetry });

  /* Every row re-renders with this component, so it holds the snapshot it last drew until a row
   * would change: sizes and mtimes in it may be stale, and nothing below reads them. */
  const fileTreeMap = useFileTreeSelector(selectTree, sameTreeRows);

  /**
   * One provenance answer per row, and the only input to every label and every
   * mutation gate below. A path spelling decides nothing (mount-provenance V2).
   */
  const rowPresentation = useMemo(() => buildRowPresentation(fileTreeMap), [fileTreeMap]);
  /** A path the tree has not listed — a create target, a drop target — is whatever its nearest listed ancestor is. */
  const presentationFor = useCallback(
    (path: string): RowPresentation => {
      for (let candidate = path; candidate !== ''; candidate = parentOfTreePath(candidate)) {
        const known = rowPresentation.get(candidate);
        if (known !== undefined) {
          return known;
        }
      }
      return plainPresentation;
    },
    [rowPresentation],
  );
  /** The user's access is `source !== 'project'` (ruling P10), never `agentAccess`. */
  const isReadOnlyPath = useCallback((path: string): boolean => presentationFor(path).readOnly, [presentationFor]);
  /** Whether a file opens read-only: an arriving one opens as its source says, writable once it lands. */
  const opensReadOnlyPath = useCallback(
    (path: string): boolean => {
      const presentation = presentationFor(path);
      return presentation.opensReadOnly ?? presentation.readOnly;
    },
    [presentationFor],
  );

  const fileTree = useMemo((): FileItem[] => {
    if (fileTreeMap.size === 0) {
      return [];
    }

    return [...fileTreeMap.values()]
      .filter((entry) => !isEditorSystemArtifactPath(entry.path))
      .map((entry) => ({
        id: entry.path,
        name: entry.name,
        path: entry.path,
        content: new Uint8Array(),
        language: getIconIdForFilename(entry.path),
        isDirectory: entry.type === 'dir',
      }));
  }, [fileTreeMap]);

  // Tree state management
  const [expandedItems, setExpandedItems] = useState<string[]>(() => [rootId]);
  const previousExpandedRef = useRef<Set<string>>(new Set([rootId]));

  /**
   * Warm the listing of every newly expanded directory.
   *
   * A listing is a side effect, so it runs once the expansion has committed.
   * Fired from inside the `expandedItems` updater it ran during render instead,
   * where the listing it publishes re-enters React mid-update and reaches
   * `setConfig` + `rebuildTree` against a tree state React has not applied yet
   * (close-out W4). Every expansion source — click, keyboard, reveal, drop —
   * warms through this one effect.
   */
  useEffect(() => {
    const previousSet = previousExpandedRef.current;
    previousExpandedRef.current = new Set(expandedItems);
    if (!treeService) {
      return;
    }

    for (const path of expandedItems) {
      if (path === rootId || previousSet.has(path) || treeService.hasChildrenLoaded(path)) {
        continue;
      }

      // async-iife: bootstrap — warm directory listing for a newly expanded row; failures logged only
      void (async (): Promise<void> => {
        try {
          await treeService.listDirectory(path);
        } catch (error) {
          console.error('[ChatEditorFileTree] listDirectory failed:', error);
        }
      })();
    }
  }, [expandedItems, treeService]);

  const [selectedItems, setSelectedItems] = useState<string[]>([]);
  const [focusedItem, setFocusedItem] = useState<string | undefined>(undefined);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const treeContainerRef = useRef<HTMLDivElement>(null);
  const [treeContainer, setTreeContainer] = useState<HTMLDivElement | undefined>(undefined);
  /* Set after each render to the visible row list's scroll; headless-tree calls it to bring a focused row into the window. */
  const scrollToRowRef = useRef<(itemId: string) => void>(() => undefined);
  const [uploadTargetPath, setUploadTargetPath] = useState<string | undefined>(undefined);
  const [pendingFolder, setPendingFolder] = useState<PendingFolder | undefined>(undefined);
  const [pendingFile, setPendingFile] = useState<PendingFile | undefined>(undefined);
  const pendingFileInputRef = useRef<HTMLInputElement>(null);
  const pendingFolderInputRef = useRef<HTMLInputElement>(null);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [itemsToDelete, setItemsToDelete] = useState<string[]>([]);
  const focusedItemRef = useRef<string | undefined>(undefined);
  const lastSyncedActiveFilePathRef = useRef<string | undefined>(undefined);

  /**
   * Overwrite-confirm dialog state for create and upload flows. Moves and
   * renames reject collisions because their storage operation has no truthful
   * replacement contract.
   *
   * `sessionRememberRef.current` is the "Do not ask again for this
   * session" affordance — once the user opts in for a multi-drag we
   * skip the dialog for the rest of the component lifetime. The ref
   * intentionally does NOT persist across reloads.
   */
  const [overwritePrompt, setOverwritePrompt] = useState<
    | {
        targetPaths: readonly string[];
        resolve: (result: OverwriteConfirmResult) => void;
      }
    | undefined
  >(undefined);
  const sessionRememberRef = useRef(false);

  const requestOverwriteConfirm = useCallback(
    async (targetPaths: readonly string[]): Promise<OverwriteConfirmResult> => {
      if (sessionRememberRef.current) {
        return { choice: 'overwrite', rememberChoice: true };
      }
      return new Promise<OverwriteConfirmResult>((resolve) => {
        setOverwritePrompt({
          targetPaths,
          resolve: (result) => {
            if (result.choice === 'overwrite' && result.rememberChoice) {
              sessionRememberRef.current = true;
            }
            setOverwritePrompt(undefined);
            resolve(result);
          },
        });
      });
    },
    [],
  );

  const mutationErrorMessage = useCallback((error: WorkspaceMutationErrorLike): string => {
    const copy = workspaceMutationErrorCopy[error.code];
    if (typeof copy === 'function') {
      return copy({ path: error.path, target: error.target });
    }
    return `'${error.path}' failed: ${error.code}`;
  }, []);

  const surfacePreflightError = useCallback(
    (error: WorkspaceMutationErrorLike): void => {
      toast.error(mutationErrorMessage(error));
    },
    [mutationErrorMessage],
  );

  const preflightCreate = useCallback(
    async (path: string, kind: 'file' | 'directory'): Promise<true | WorkspaceMutationErrorLike> => {
      const result = await canCreate(path, kind);
      return result === true ? true : (result as WorkspaceMutationErrorLike);
    },
    [canCreate],
  );

  const submitCreateFolder = useCallback(
    async (parentPath: string, name: string): Promise<void> => {
      const folderPath = joinFileTreePath(parentPath, name);
      try {
        const preflight = await preflightCreate(folderPath, 'directory');
        if (preflight !== true) {
          const message = mutationErrorMessage(preflight);
          setPendingFolder((previous) =>
            previous?.parentPath === parentPath ? { ...previous, error: message } : previous,
          );
          toast.error(message);
          return;
        }
        await createDirectory(folderPath, { recursive: true });
        setPendingFolder(undefined);
        setExpandedItems((previous) => (previous.includes(folderPath) ? previous : [...previous, folderPath]));
        setFocusedItem(folderPath);
        setSelectedItems([folderPath]);
      } catch (error) {
        const message = `Failed to create folder: ${error instanceof Error ? error.message : String(error)}`;
        setPendingFolder((previous) =>
          previous?.parentPath === parentPath ? { ...previous, error: message } : previous,
        );
        toast.error(message);
      }
    },
    [createDirectory, mutationErrorMessage, preflightCreate],
  );

  const submitCreateFile = useCallback(
    async (parentPath: string, filename: string, content: string): Promise<void> => {
      const filePath = joinFileTreePath(parentPath, filename);
      try {
        const preflight = await preflightCreate(filePath, 'file');
        if (preflight !== true) {
          if (isWorkspaceMutationErrorLike(preflight) && preflight.code === 'NAME_EXISTS') {
            const decision = await requestOverwriteConfirm([filePath]);
            if (decision.choice !== 'overwrite') {
              return;
            }
          } else {
            const message = mutationErrorMessage(preflight);
            setPendingFile((previous) =>
              previous?.parentPath === parentPath ? { ...previous, error: message } : previous,
            );
            toast.error(message);
            return;
          }
        }
        await writeFile(filePath, encodeTextFile(content), { source: 'user' });
        requestOpenFile(filePath);
        setPendingFile(undefined);
        setFocusedItem(filePath);
        setSelectedItems([filePath]);
      } catch (error) {
        const message = `Failed to create file: ${error instanceof Error ? error.message : String(error)}`;
        setPendingFile((previous) =>
          previous?.parentPath === parentPath ? { ...previous, error: message } : previous,
        );
        toast.error(message);
      }
    },
    [mutationErrorMessage, preflightCreate, requestOpenFile, requestOverwriteConfirm, writeFile],
  );

  // Reveal active file by expanding all parent directories (VSCode-style)
  // Also triggers listDirectory for unloaded ancestor directories.
  useEffect(() => {
    if (!activeFilePath) {
      return;
    }

    // Build array of parent paths: "foo/bar/baz.ts" → ["foo", "foo/bar"]
    const parts = activeFilePath.split('/');
    parts.pop(); // Remove filename
    const parentPaths: string[] = [];
    let current = '';
    for (const part of parts) {
      if (!part) {
        continue;
      }

      current = current ? `${current}/${part}` : part;
      parentPaths.push(current);
    }

    if (parentPaths.length > 0) {
      // Load unloaded ancestor directories before expanding
      if (treeService) {
        for (const path of parentPaths) {
          if (!treeService.hasChildrenLoaded(path)) {
            // async-iife: bootstrap — warm ancestor directories for reveal-active-file; failures logged only
            void (async (): Promise<void> => {
              try {
                await treeService.listDirectory(path);
              } catch (error) {
                console.error('[ChatEditorFileTree] listDirectory failed:', error);
              }
            })();
          }
        }
      }

      setExpandedItems((previous) => {
        const newExpanded = new Set(previous);
        for (const path of parentPaths) {
          newExpanded.add(path);
        }

        return [...newExpanded];
      });
    }
  }, [activeFilePath, treeService, setExpandedItems]);

  /* One index per snapshot: the loader answers a row in O(1) and a folder's
   * children in O(children), not a scan of every path per row (D18). */
  const treeIndex = useMemo(() => buildFileTreeIndex(fileTree, rootId), [fileTree]);
  const { allPaths } = treeIndex;

  // Data loader for headless-tree
  const dataLoader = useMemo(
    () => ({
      getItem(itemId: string): TreeItemData {
        return indexedItemData(treeIndex, rootId, itemId);
      },

      getChildren(itemId: string): string[] {
        return [...treeIndex.childrenOf(itemId)];
      },
    }),
    [treeIndex],
  );

  const handleRename = useCallback(
    async (item: ItemInstance<TreeItemData>, newName: string): Promise<void> => {
      if (readOnly) {
        return;
      }
      const oldPath = item.getId();
      if (oldPath === rootId || isReadOnlyPath(oldPath)) {
        return;
      }

      const parts = oldPath.split('/');
      parts[parts.length - 1] = newName;
      const newPath = parts.join('/');
      const wasExpanded = item.isFolder() && item.isExpanded();

      // Validate the basename and destination against the worker's authoritative
      // view. Every collision remains non-destructive and aborts the rename.
      const preflight = await canRename(oldPath, newName);
      if (preflight !== true) {
        surfacePreflightError(preflight as WorkspaceMutationErrorLike);
        return;
      }

      try {
        await renameFile(oldPath, newPath);
        if (wasExpanded) {
          setExpandedItems((previous) => {
            const withoutOld = previous.filter((p) => p !== oldPath);
            return [...withoutOld, newPath];
          });
        }
      } catch (error) {
        toast.error(`Rename failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    },
    [canRename, isReadOnlyPath, readOnly, renameFile, surfacePreflightError],
  );

  // Initialize headless-tree
  const tree = useTree<TreeItemData>({
    rootItemId: rootId,
    getItemName: (item) => item.getItemData().name,
    isItemFolder: (item) => item.getItemData().isFolder,
    dataLoader,
    state: { expandedItems, selectedItems, focusedItem: focusedItem ?? null },
    setExpandedItems,
    setSelectedItems,
    setFocusedItem(value) {
      if (typeof value === 'function') {
        setFocusedItem((old) => {
          const result = value(old ?? null);
          return result ?? undefined;
        });
      } else {
        setFocusedItem(value ?? undefined);
      }
    },
    canReorder: !readOnly,
    indent: 16,
    async onDrop(draggedItems, target) {
      if (readOnly) {
        return;
      }
      // Handle drag-and-drop by moving items into the target folder.
      // Preflight and then execute truthful sequential moves:
      //   1. Compute the (source → target) edit set, skipping bundled-types and no-ops.
      //   2. Abort on any typed preflight error, including collisions.
      //   3. Issue `bulkMove`; completed and failed edits are reported exactly.
      //      The resulting `directoryRenamed` / `fileRenamed` ContentChangeEvents flow
      //      through `file-operation-participants.ts` and update every consumer machine.
      const targetPath = target.item.getId();
      const targetDirectory = resolveFileTreeTargetDirectory({
        targetPath,
        getTargetData: (path) => (path === targetPath ? { isFolder: target.item.isFolder() } : undefined),
      });
      if (isReadOnlyPath(targetPath) || isReadOnlyPath(targetDirectory)) {
        return;
      }

      const edits = createFileTreeMoveEdits({
        sourcePaths: draggedItems.map((item) => item.getId()),
        targetDirectory,
        isReadOnlyPath,
      });

      if (edits.length === 0) {
        return;
      }

      const preflightResults = await Promise.all(edits.map(async (edit) => canMove(edit.source, edit.target)));
      for (const result of preflightResults) {
        if (result === true) {
          continue;
        }
        surfacePreflightError(result as WorkspaceMutationErrorLike);
        return;
      }

      try {
        const result = await bulkMove(edits);
        if (result.failed.length > 0) {
          const first = result.failed[0];
          if (first !== undefined && isWorkspaceMutationErrorLike(first.error)) {
            surfacePreflightError(first.error);
          } else {
            toast.error('One or more items could not be moved.');
          }
        }
      } catch (error) {
        toast.error(`Move failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    },
    onRename(item, newName) {
      if (!readOnly) {
        void handleRename(item, newName);
      }
    },
    onPrimaryAction(item) {
      if (!item.isFolder()) {
        const path = item.getId();
        requestOpenFile(path, readOnly || opensReadOnlyPath(path));
      }
    },
    hotkeys: {
      startDrag: {
        hotkey: keyboardDragStartHotkey,
        preventDefault: true,
        isEnabled: (treeInstance) => !readOnly && !treeInstance.getState().dnd,
      },
      customStartDragRightShift: {
        hotkey: keyboardDragStartRightShiftHotkey,
        preventDefault: true,
        isEnabled: (treeInstance) => !readOnly && !treeInstance.getState().dnd,
        handler(_event, treeInstance) {
          startFileTreeKeyboardDrag(treeInstance);
        },
      },
      customDelete: {
        hotkey: 'Delete',
        handler(_event, treeInstance) {
          if (readOnly) {
            return;
          }
          const selected = treeInstance.getSelectedItems();
          if (selected.length > 0) {
            handleDelete(selected);
          }
        },
      },
      // Override submitSearch to prevent closing search on Enter
      submitSearch: {
        hotkey: 'Enter',
        handler(_event, treeInstance) {
          const matches = treeInstance.getSearchMatchingItems();
          if (matches.length > 0) {
            matches[0]?.setFocused();
            treeInstance.updateDomFocus();
          }
          // Don't close search - user must press Escape or click X
        },
      },
      // Keep the always-visible filter open and let Escape clear it.
      closeSearch: {
        hotkey: 'Escape',
        handler(_event, treeInstance) {
          treeInstance.setSearch('');
        },
      },
    },
    // Allow no-op writable drops to target the intended folder. `onDrop` turns
    // those into zero edits; returning false here lets the tree choose a nearby
    // ancestor target and can accidentally move files out of their folder.
    canDrop(draggedItems, target) {
      if (readOnly) {
        return false;
      }
      const targetPath = target.item.getId();
      const targetDirectory = resolveFileTreeTargetDirectory({
        targetPath,
        getTargetData: (path) => (path === targetPath ? { isFolder: target.item.isFolder() } : undefined),
      });

      if (isReadOnlyPath(targetPath) || isReadOnlyPath(targetDirectory)) {
        return false;
      }

      if (draggedItems.some((item) => isReadOnlyPath(item.getId()))) {
        return false;
      }

      return true;
    },
    // Set custom data on the drag event so Dockview panels can receive file drops
    createForeignDragObject(items) {
      const paths = items.map((item) => item.getId()).filter((id) => id !== rootId && !isReadOnlyPath(id));
      return {
        format: tauFileDragMime,
        data: JSON.stringify(paths),
      };
    },
    // Allow file drops from computer on writable folders, root, or file-parent targets.
    canDropForeignDragObject(dataTransfer, target) {
      if (readOnly) {
        return false;
      }
      const targetId = target.item.getId();
      const targetDirectory = resolveFileTreeTargetDirectory({
        targetPath: targetId,
        getTargetData: (path) => (path === targetId ? { isFolder: target.item.isFolder() } : undefined),
      });
      if (isReadOnlyPath(targetId) || isReadOnlyPath(targetDirectory) || !canReadForeignFileTreeDrop(dataTransfer)) {
        return false;
      }

      return true;
    },
    // Handle file drops from computer (supports folders with directory structure)
    async onDropForeignDragObject(dataTransfer, target) {
      if (readOnly) {
        return;
      }
      const targetPath = target.item.getId();
      const targetDirectory = resolveFileTreeTargetDirectory({
        targetPath,
        getTargetData: (path) => (path === targetPath ? { isFolder: target.item.isFolder() } : undefined),
      });
      if (isReadOnlyPath(targetPath) || isReadOnlyPath(targetDirectory)) {
        toast.error('This path is read-only.');
        return;
      }

      const ingestion = await ingestFileTreeDataTransfer({
        items: dataTransfer.items,
        files: dataTransfer.files,
      });
      if (ingestion.type !== 'entries') {
        surfaceDropIngestionResult(ingestion);
        return;
      }

      if (ingestion.warnings.length > 0) {
        toast.warning('Some dropped items could not be read.', {
          description: ingestion.warnings.slice(0, 3).join('\n'),
        });
      }

      await processDroppedEntries(ingestion, targetDirectory);
    },
    scrollToItem(item) {
      scrollToRowRef.current(item.getId());
    },
    features: [
      syncDataLoaderFeature,
      selectionFeature,
      hotkeysCoreFeature,
      dragAndDropFeature,
      keyboardDragAndDropFeature,
      renamingFeature,
      searchFeature,
      expandAllFeature,
      propMemoizationFeature,
    ],
  });

  // Rebuild tree when file data changes
  useEffect(() => {
    tree.setConfig((current) => ({ ...current, dataLoader }));
    tree.rebuildTree();
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- tree object is not stable, only rebuild when fileTree changes
  }, [dataLoader]);

  useEffect(() => {
    focusedItemRef.current = focusedItem;
  }, [focusedItem]);

  // Search is a permanent part of the Files toolbar.
  useEffect(() => {
    if (!tree.isSearchOpen()) {
      tree.setSearch('');
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- tree object is not stable; search opens once on mount
  }, []);

  // Sync active file with tree focus when the active editor file changes.
  // Do not re-run this on tree focus changes; users need to focus folders before
  // invoking toolbar actions such as "Create new file" or "Create new folder".
  useEffect(() => {
    if (!activeFilePath) {
      lastSyncedActiveFilePathRef.current = undefined;
      return;
    }

    if (activeFilePath === lastSyncedActiveFilePathRef.current) {
      return;
    }

    lastSyncedActiveFilePathRef.current = activeFilePath;
    if (focusedItemRef.current !== undefined) {
      return;
    }

    setFocusedItem(activeFilePath);
  }, [activeFilePath]);

  // Reveal a file in the tree when requested from the tab context menu.
  // Expands all parent directories, focuses the item, and scrolls it into view.
  const cancelRevealScroll = useRef<(() => void) | undefined>(undefined);
  /* The row a delivered reveal still has to scroll to, until it is scrolled or its reveal lapses. */
  const pendingRevealScroll = useRef<{ readonly path: string; readonly until: number } | undefined>(undefined);
  useEffect(() => {
    /* A cold Files pane renders the item only once its parents have loaded, which on a phone can take seconds (the lazy
     * pane, then each directory listing), well past `scrollTo`'s own one-second wait. Scroll once the row is rendered,
     * for as long as a held reveal lives; a newer reveal replaces the wait. */
    const scrollToRevealed = (): void => {
      cancelRevealScroll.current?.();
      cancelRevealScroll.current = runWhenRendered(() => {
        const pending = pendingRevealScroll.current;
        if (!pending || performance.now() > pending.until) {
          pendingRevealScroll.current = undefined;
          return () => undefined;
        }
        let item: ReturnType<typeof tree.getItemInstance> | undefined;
        try {
          item = tree.getItemInstance(pending.path);
        } catch {
          // Not in the tree yet: its parents are still loading.
        }
        const row = item;
        return row?.getElement()
          ? () => {
              pendingRevealScroll.current = undefined;
              void row.scrollTo({ block: 'center' });
            }
          : undefined;
      });
    };
    const unsubscribe = subscribeWorkbenchFileReveal(
      editorRef,
      (event) => {
        const targetPath = event.path;

        // Ensure the file-explorer panel is open before revealing the item
        onRequestOpen?.();

        // Expand all parent directories
        const parts = targetPath.split('/');
        parts.pop(); // Remove the filename
        const parentPaths: string[] = [];
        let current = '';
        for (const part of parts) {
          if (!part) {
            continue;
          }

          current = current ? `${current}/${part}` : part;
          parentPaths.push(current);
        }

        const pathsToExpand = event.expandTarget && targetPath ? [...parentPaths, targetPath] : parentPaths;

        if (pathsToExpand.length > 0) {
          setExpandedItems((previous) => {
            const newExpanded = new Set(previous);
            for (const path of pathsToExpand) {
              newExpanded.add(path);
            }

            return [...newExpanded];
          });
        }

        // Focus the item and scroll into view after the tree re-renders
        setFocusedItem(targetPath);
        setSelectedItems([targetPath]);

        pendingRevealScroll.current = { path: targetPath, until: performance.now() + heldRevealLifetimeMilliseconds };
        scrollToRevealed();
      },
      shouldHandleReveal,
    );
    /* The same pane subscribing again (a changed dependency, or React's development remount) resumes the scroll its
     * delivered reveal is still waiting to make: the reveal itself is not delivered twice. */
    if (pendingRevealScroll.current) {
      scrollToRevealed();
    }

    return () => {
      unsubscribe();
      // An unmounted pane never scrolls for a reveal it no longer handles; one subscribing again resumes it above.
      cancelRevealScroll.current?.();
      cancelRevealScroll.current = undefined;
    };
  }, [editorRef, onRequestOpen, shouldHandleReveal, tree, setExpandedItems, setFocusedItem, setSelectedItems]);

  const handleCreateFile = useCallback(
    (template: KernelConfiguration | undefined) => {
      const content = template?.emptyCode ?? '';
      const extension = template ? getFileExtension(template.mainFile) : 'txt';

      // Determine parent path from the visible single selection first, then focused item.
      let parentPath = '';
      const selectedPath = selectedItems.length === 1 ? selectedItems[0] : undefined;
      const targetPath = selectedPath !== undefined && allPaths.has(selectedPath) ? selectedPath : focusedItem;
      if (targetPath !== undefined) {
        const targetItem = tree.getItemInstance(targetPath);
        if (targetItem.isFolder()) {
          // Target is a folder - create inside it
          parentPath = targetPath;
          // Expand the folder so user can see the pending input
          setExpandedItems((previous) => (previous.includes(targetPath) ? previous : [...previous, targetPath]));
        } else {
          // Target is a file - create in its parent folder
          const lastSlashIndex = targetPath.lastIndexOf('/');
          parentPath = lastSlashIndex > 0 ? targetPath.slice(0, lastSlashIndex) : '';
        }
      }

      setPendingFile({
        parentPath,
        extension,
        defaultName: template?.mainFile.split('.').slice(0, -1).join('.') ?? '',
        content,
        error: undefined,
      });
    },
    [allPaths, focusedItem, selectedItems, tree],
  );

  /* A new file another pane handed over (the phone Editor's New file): this pane's own naming field, in that folder. */
  useEffect(() => {
    if (readOnly) {
      return undefined;
    }
    let cancelFocus: (() => void) | undefined;
    const unsubscribe = subscribeWorkbenchNewFile(editorRef, ({ parentPath }) => {
      const parts = parentPath.split('/').filter(Boolean);
      const folders = parts.map((_, index) => parts.slice(0, index + 1).join('/'));
      if (folders.length > 0) {
        setExpandedItems((previous) => [...new Set([...previous, ...folders])]);
      }
      setPendingFile({ parentPath, extension: 'txt', defaultName: '', content: '', error: undefined });
      /* The field renders once its folder's listing has, in a drawer that may still be opening (inert until it has):
       * it takes focus as soon as it can hold it, as it does from the pane's own ⋯. */
      cancelFocus?.();
      cancelFocus = runWhenRendered(() => {
        const input = pendingFileInputRef.current;
        input?.focus({ preventScroll: true });
        return input !== null && document.activeElement === input ? () => undefined : undefined;
      });
    });
    /* The focus wait outlives a re-subscription (a development remount takes the held request in the first run), and
     * lapses by itself: an unmounted pane's field never renders. */
    return unsubscribe;
  }, [editorRef, readOnly, setExpandedItems]);

  const handleCreateFolder = useCallback(() => {
    // Determine parent path from the visible single selection first, then focused item.
    let parentPath = '';
    const selectedPath = selectedItems.length === 1 ? selectedItems[0] : undefined;
    const targetPath = selectedPath !== undefined && allPaths.has(selectedPath) ? selectedPath : focusedItem;
    if (targetPath !== undefined) {
      const targetItem = tree.getItemInstance(targetPath);
      if (targetItem.isFolder()) {
        // Target is a folder - create inside it
        parentPath = targetPath;
        // Expand the folder so user can see the pending input
        setExpandedItems((previous) => (previous.includes(targetPath) ? previous : [...previous, targetPath]));
      } else {
        // Target is a file - create in its parent folder
        const lastSlashIndex = targetPath.lastIndexOf('/');
        parentPath = lastSlashIndex > 0 ? targetPath.slice(0, lastSlashIndex) : '';
      }
    }

    setPendingFolder({ parentPath, error: undefined });
  }, [allPaths, focusedItem, selectedItems, tree]);

  const handleDelete = useCallback(
    (items: Array<ItemInstance<TreeItemData>>) => {
      if (readOnly) {
        return;
      }
      const candidatePaths = items.map((item) => item.getId()).filter((path) => path !== rootId);
      const paths = candidatePaths.filter((path) => !isReadOnlyPath(path));
      if (paths.length === 0) {
        if (candidatePaths.length > 0) {
          toast.error('This path is read-only.');
        }
        return;
      }

      setItemsToDelete(paths);
      setDeleteDialogOpen(true);
    },
    [isReadOnlyPath, readOnly],
  );

  const runConfirmDelete = useCallback(async (): Promise<void> => {
    const deletedPaths = new Set<string>();

    for (const path of itemsToDelete) {
      if (path === rootId || isReadOnlyPath(path)) {
        continue;
      }

      const entry = fileTreeMap.get(path);
      const isFolder = entry?.type === 'dir';

      try {
        // oxlint-disable-next-line no-await-in-loop -- Multi-select can include parent/child paths; ordered preflight keeps outcomes deterministic.
        const preflight = await canDelete(path);
        if (preflight !== true) {
          surfacePreflightError(preflight as WorkspaceMutationErrorLike);
          continue;
        }
        const deletion = isFolder ? deleteDirectory(path, { recursive: true }) : deleteFile(path, { source: 'user' });
        // oxlint-disable-next-line no-await-in-loop -- Continue through the ordered batch after per-item failures instead of collapsing into Promise.all.
        await deletion;
        deletedPaths.add(path);
        if (isFolder) {
          addDeletedDescendantPaths({ deletedPaths, fileTreeMap, path });
        }
      } catch (error) {
        toast.error(`Delete failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    setDeleteDialogOpen(false);
    setItemsToDelete([]);

    setSelectedItems((previous) => previous.filter((p) => !deletedPaths.has(p)));

    const firstRemainingItem = tree.getItems().find((i) => i.getId() !== rootId && !deletedPaths.has(i.getId()));
    setFocusedItem(firstRemainingItem?.getId());
  }, [canDelete, deleteDirectory, deleteFile, fileTreeMap, isReadOnlyPath, itemsToDelete, surfacePreflightError, tree]);

  const confirmDelete = useCallback(() => {
    void runConfirmDelete();
  }, [runConfirmDelete]);

  const { formattedKeyCombination: confirmDeleteKeyLabel } = useKeybinding(confirmDeleteKeyCombination, confirmDelete, {
    enabled: deleteDialogOpen,
    scope: 'global',
  });

  const handleDuplicate = useCallback(
    (items: Array<ItemInstance<TreeItemData>>) => {
      for (const item of items) {
        const originalPath = item.getId();
        if (originalPath === rootId || item.isFolder() || isReadOnlyPath(originalPath)) {
          continue;
        }

        const fileName = originalPath.split('/').pop() ?? originalPath;
        const directory = originalPath.includes('/') ? parentDirectory(originalPath) : '';

        // Generate "name copy.ext", "name copy 2.ext", etc.
        const lastDotIndex = fileName.lastIndexOf('.');
        const baseName = lastDotIndex > 0 ? fileName.slice(0, lastDotIndex) : fileName;
        const extension = lastDotIndex > 0 ? fileName.slice(lastDotIndex) : '';

        let duplicateName = `${baseName} copy${extension}`;
        let duplicatePath = directory ? `${directory}/${duplicateName}` : duplicateName;
        let counter = 2;

        while (allPaths.has(duplicatePath)) {
          duplicateName = `${baseName} copy ${counter}${extension}`;
          duplicatePath = directory ? `${directory}/${duplicateName}` : duplicateName;
          counter++;
        }

        const finalPath = duplicatePath;
        toast.promise(
          async () => {
            await duplicateFile(originalPath, finalPath);
            requestOpenFile(finalPath);
          },
          {
            loading: `Duplicating ${fileName}...`,
            success: `Created ${duplicateName}`,
            error: `Failed to duplicate ${fileName}`,
          },
        );
      }
    },
    [allPaths, duplicateFile, isReadOnlyPath, requestOpenFile],
  );

  const handleOpenInEditor = useCallback(
    (path: string) => {
      requestOpenFile(path, opensReadOnlyPath(path));
    },
    [opensReadOnlyPath, requestOpenFile],
  );

  const handleOpenInViewer = useCallback(
    (path: string) => {
      projectRef.send({ type: 'openInViewer', entryPath: path });
    },
    [projectRef],
  );

  const revealInFileManager = useRevealInFileManager(projectId);

  const handleQuickLook = useCallback(
    (path: string) => {
      if (!projectId) {
        return;
      }
      const name = path.split('/').pop() ?? path;
      toast.promise(previewProjectFileInQuickLook({ path, projectId, runtimeFileSystem }, quickLookServices), {
        loading: `Preparing ${name} for Quick Look…`,
        success: `Opened ${name} in Quick Look`,
        error: (error: unknown) => (error instanceof Error ? error.message : 'Quick Look failed'),
      });
    },
    [projectId, runtimeFileSystem],
  );

  const handleDownload = useCallback(
    (path: string, isFolder: boolean) => {
      const policy = getFileTreeDownloadPolicy(presentationFor(path).provenance);
      if (!policy.allowed) {
        toast.error(policy.message);
        return;
      }

      const name = path.split('/').pop() ?? path;

      if (isFolder) {
        const ceiling = zipDownloadCeiling();
        toast.promise(
          async () => {
            let zipBlob: Blob;
            try {
              zipBlob = await getZippedDirectory(path, ceiling);
            } catch (error) {
              throw createFileTreeDownloadError({
                code: 'zip-generation-failed',
                path,
                cause: error,
              });
            }
            try {
              downloadBlob(zipBlob, `${name}.zip`);
            } catch (error) {
              throw createFileTreeDownloadError({
                code: 'browser-download-failed',
                path,
                cause: error,
              });
            }
          },
          {
            loading: `Downloading ${name}...`,
            success: `Downloaded ${name}.zip`,
            error: (error: unknown) => getFileTreeDownloadErrorMessage(error, ceiling),
          },
        );
      } else {
        toast.promise(
          async () => {
            const { contentService } = await whenServicesReady();
            const content = await contentService.readRawBytes(path, { sizeLimit: Number.MAX_SAFE_INTEGER });
            const blob = new Blob([asBuffer(content.buffer)], {
              type: 'application/octet-stream',
            });
            try {
              downloadBlob(blob, name);
            } catch (error) {
              throw createFileTreeDownloadError({
                code: 'browser-download-failed',
                path,
                cause: error,
              });
            }
          },
          {
            loading: `Downloading ${name}...`,
            success: `Downloaded ${name}`,
            error: getFileTreeDownloadErrorMessage,
          },
        );
      }
    },
    [whenServicesReady, getZippedDirectory, presentationFor],
  );

  const handleCopyPath = useCallback(async (path: string): Promise<void> => {
    try {
      const result = await copyTextToClipboard(path);
      if (result.type === 'success') {
        toast.success(result.message);
        return;
      }

      toast.error(result.message, result.description ? { description: result.description } : undefined);
    } catch (error) {
      toast.error('Failed to copy path', {
        description: error instanceof Error ? error.message : String(error),
      });
    }
  }, []);

  /**
   * Place a whole system skill bundle into the project so the project owns it
   * (V8, ruling P11): the one write allowed under a read-only overlay, and the
   * client — not this menu — keeps it whole.
   */
  const handleCopyToProject = useCallback(
    (path: string) => {
      const copyToProject = async (): Promise<void> => {
        await overrideUnit(path);
        treeService?.scheduleRefresh(path);
      };
      toast.promise(copyToProject(), {
        loading: 'Copying to project…',
        success: 'Copied to project. Your version replaces the system skill.',
        error: (error: unknown) => `Copy failed: ${error instanceof Error ? error.message : String(error)}`,
      });
    },
    [overrideUnit, treeService],
  );

  const handleUploadClick = useCallback(
    (targetPath: string) => {
      if (isReadOnlyPath(targetPath)) {
        toast.error('This path is read-only.');
        return;
      }
      setUploadTargetPath(targetPath);
      fileInputRef.current?.click();
    },
    [isReadOnlyPath],
  );

  // Shared import processing logic for both drag-drop and upload button.
  const processDroppedEntries = useCallback(
    async (
      entries: {
        readonly files: readonly DroppedFile[];
        readonly directories: readonly DroppedDirectory[];
      },
      targetDirectory: string,
    ) => {
      const directoryPaths = collectDropDirectoryPaths({
        targetDirectory,
        files: entries.files,
        directories: entries.directories,
      });
      const failures: string[] = [];
      let createdDirectoryCount = 0;

      for (const directoryPath of directoryPaths) {
        if (treeIndex.isFolder(directoryPath)) {
          continue;
        }

        try {
          // oxlint-disable-next-line no-await-in-loop -- Directory creation is ordered by depth so parents exist before children.
          const preflight = await canCreate(directoryPath, 'directory');
          if (preflight !== true) {
            failures.push(mutationErrorMessage(preflight as WorkspaceMutationErrorLike));
            continue;
          }

          // oxlint-disable-next-line no-await-in-loop -- Ordered directory creation preserves deterministic import state.
          await createDirectory(directoryPath, { recursive: true });
          createdDirectoryCount++;
        } catch (error) {
          failures.push(`${directoryPath}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }

      const candidates = entries.files.map(({ file, relativePath }) => ({
        file,
        relativePath,
        filePath: joinFileTreePath(targetDirectory, relativePath),
      }));
      const collisions: string[] = [];
      const approved = new Set<string>();

      for (const candidate of candidates) {
        // oxlint-disable-next-line no-await-in-loop -- Preflights are sequential so one overwrite dialog covers deterministic path order.
        const preflight = await canCreate(candidate.filePath, 'file');
        if (preflight === true) {
          approved.add(candidate.filePath);
          continue;
        }
        if (isWorkspaceMutationErrorLike(preflight) && preflight.code === 'NAME_EXISTS') {
          collisions.push(candidate.filePath);
          continue;
        }
        failures.push(mutationErrorMessage(preflight as WorkspaceMutationErrorLike));
      }

      if (collisions.length > 0) {
        const decision = await requestOverwriteConfirm(collisions);
        if (decision.choice === 'overwrite') {
          for (const path of collisions) {
            approved.add(path);
          }
        }
      }

      let uploadedCount = 0;
      for (const candidate of candidates) {
        if (!approved.has(candidate.filePath)) {
          continue;
        }
        try {
          // oxlint-disable-next-line no-await-in-loop -- Files need to be read sequentially
          const arrayBuffer = await candidate.file.arrayBuffer();
          const uint8Array = new Uint8Array(arrayBuffer);

          // oxlint-disable-next-line no-await-in-loop -- Files need to be written sequentially
          await writeFile(candidate.filePath, uint8Array, { source: 'user' });

          requestOpenFile(candidate.filePath);
          uploadedCount++;
        } catch (error) {
          failures.push(`${candidate.relativePath}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }

      const summary = summarizeFileTreeImport({
        uploadedFiles: uploadedCount,
        createdDirectories: createdDirectoryCount,
        failures,
      });
      if (summary.success) {
        toast.success(summary.success.message);
      }
      if (summary.failure) {
        toast.error(summary.failure.message, {
          description: summary.failure.description,
        });
      }
    },
    [canCreate, createDirectory, mutationErrorMessage, requestOpenFile, requestOverwriteConfirm, treeIndex, writeFile],
  );

  const handleFileUpload = useCallback(
    async (event: React.ChangeEvent<HTMLInputElement>) => {
      const { files } = event.target;
      if (!files || files.length === 0) {
        return;
      }

      const directory = resolveFileTreeTargetDirectory({
        targetPath: uploadTargetPath,
        getTargetData(path) {
          try {
            const item = tree.getItemInstance(path);
            return { isFolder: item.isFolder() };
          } catch {
            return undefined;
          }
        },
      });

      // Convert FileList to the new format (flat files have relativePath = filename)
      const filesWithPaths: DroppedFile[] = [...files].map((file) => ({
        kind: 'file',
        file,
        relativePath: file.webkitRelativePath || file.name,
      }));
      await processDroppedEntries({ files: filesWithPaths, directories: [] }, directory);

      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }

      setUploadTargetPath(undefined);
    },
    [uploadTargetPath, tree, processDroppedEntries],
  );

  const handleForeignDrop = useCallback(
    async ({ path, isFolder, dataTransfer }: ForeignDropTarget): Promise<void> => {
      if (readOnly) {
        return;
      }
      const targetDirectory = resolveFileTreeTargetDirectory({
        targetPath: path,
        getTargetData: (targetPath) => (targetPath === path ? { isFolder } : undefined),
      });
      if (isReadOnlyPath(path) || isReadOnlyPath(targetDirectory)) {
        toast.error('This path is read-only.');
        return;
      }

      const ingestion = await ingestFileTreeDataTransfer({
        items: dataTransfer.items,
        files: dataTransfer.files,
      });
      if (ingestion.type !== 'entries') {
        surfaceDropIngestionResult(ingestion);
        return;
      }

      if (ingestion.warnings.length > 0) {
        toast.warning('Some dropped items could not be read.', {
          description: ingestion.warnings.slice(0, 3).join('\n'),
        });
      }

      await processDroppedEntries(ingestion, targetDirectory);
    },
    [isReadOnlyPath, processDroppedEntries, readOnly],
  );

  /* A long expanded listing renders a viewport of rows, not one per entry (D18). */
  const rowItems = tree.getItems().filter((item) => item.getId() !== rootId);
  /* Rows that render outside the window: the focused row (focus and the arrow keys must survive a scroll), the row
   * being renamed, and a folder holding an inline new-file or new-folder input (a11y, D18). */
  const { renamingItem } = tree.getState();
  const pinnedRowIds = new Set<string>(
    [focusedItem, renamingItem, pendingFolder?.parentPath, pendingFile?.parentPath].filter(
      (id): id is string => typeof id === 'string',
    ),
  );
  const pinnedRows = rowItems.flatMap((item, index) => (pinnedRowIds.has(item.getId()) ? [index] : []));
  const rowWindow = useRowWindow(treeContainer, rowItems.length, pinnedRows);
  const openFilePaths = useMemo(() => new Set(openFiles.map((file) => file.path)), [openFiles]);
  useEffect(() => {
    scrollToRowRef.current = (itemId) => {
      rowWindow.scrollToIndex(rowItems.findIndex((item) => item.getId() === itemId));
    };
  });

  const setTreeContainerElement: React.RefCallback<HTMLDivElement> = useCallback(
    (element) => {
      treeContainerRef.current = element;
      setTreeContainer(element ?? undefined);
      tree.registerElement(element);
    },
    [tree],
  );

  useEffect(() => {
    const container = treeContainerRef.current;
    if (!container) {
      return;
    }

    const getTargetDirectory = (target: Omit<ForeignDropTarget, 'dataTransfer'>): string =>
      resolveFileTreeTargetDirectory({
        targetPath: target.path,
        getTargetData: (path) => (path === target.path ? { isFolder: target.isFolder } : undefined),
      });

    const handleDragEnterOrOver = (event: DragEvent): void => {
      const { dataTransfer } = event;
      if (!dataTransfer || !canReadForeignFileTreeDrop(dataTransfer)) {
        return;
      }

      const target = getForeignDropTargetFromEvent(event);
      const targetDirectory = getTargetDirectory(target);
      event.preventDefault();
      event.stopPropagation();
      dataTransfer.dropEffect =
        readOnly || isReadOnlyPath(target.path) || isReadOnlyPath(targetDirectory) ? 'none' : 'copy';
    };

    const handleDrop = (event: DragEvent): void => {
      const { dataTransfer } = event;
      if (!dataTransfer || !canReadForeignFileTreeDrop(dataTransfer)) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      if (!readOnly) {
        void handleForeignDrop({
          ...getForeignDropTargetFromEvent(event),
          dataTransfer,
        });
      }
    };

    container.addEventListener('dragenter', handleDragEnterOrOver, true);
    container.addEventListener('dragover', handleDragEnterOrOver, true);
    container.addEventListener('drop', handleDrop, true);
    return () => {
      container.removeEventListener('dragenter', handleDragEnterOrOver, true);
      container.removeEventListener('dragover', handleDragEnterOrOver, true);
      container.removeEventListener('drop', handleDrop, true);
    };
  }, [handleForeignDrop, isReadOnlyPath, readOnly]);

  // Get display name for delete dialog
  const deleteItemName = useMemo(() => {
    if (itemsToDelete.length === 0) {
      return '';
    }

    if (itemsToDelete.length === 1) {
      // Derive name from path (last segment)
      const path = itemsToDelete[0] ?? '';
      return path.split('/').pop() ?? path;
    }

    return `${itemsToDelete.length} items`;
  }, [itemsToDelete]);

  const fileActions = (
    <FloatingPanelButtonGroup className='shrink-0'>
      {readOnly || rootListing.kind !== 'ready' ? null : (
        <DropdownMenu modal={false}>
          <FloatingPanelMenuButton asChild tooltip='Create new file' aria-label='Create new file'>
            <DropdownMenuTrigger>
              <FilePlus className='size-4' />
            </DropdownMenuTrigger>
          </FloatingPanelMenuButton>
          <DropdownMenuContent
            align='end'
            onCloseAutoFocus={(event) => {
              // Prevent Radix from restoring focus to trigger
              event.preventDefault();
              // Focus the pending file input (exists because we used flushSync)
              pendingFileInputRef.current?.focus();
            }}
          >
            <DropdownMenuLabel>New File</DropdownMenuLabel>
            <DropdownMenuItem
              onSelect={() => {
                // Use flushSync to ensure component renders synchronously
                // so it exists when onCloseAutoFocus fires
                flushSync(() => {
                  handleCreateFile(undefined);
                });
              }}
            >
              Blank
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            {availableKernelConfigurations().map((kernel) => (
              <DropdownMenuItem
                key={kernel.id}
                onSelect={() => {
                  // Use flushSync to ensure component renders synchronously
                  flushSync(() => {
                    handleCreateFile(kernel);
                  });
                }}
              >
                {kernel.name}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {readOnly || rootListing.kind !== 'ready' ? null : (
        <FloatingPanelMenuButton
          aria-label='Create new folder'
          tooltip='Create new folder'
          onClick={handleCreateFolder}
        >
          <FolderPlus className='mt-0.5 size-4' />
        </FloatingPanelMenuButton>
      )}
      <FloatingPanelMenuButton
        aria-label='Collapse all folders'
        tooltip='Collapse all folders'
        onClick={() => {
          tree.collapseAll();
        }}
      >
        <CopyMinus className='size-4' />
      </FloatingPanelMenuButton>
    </FloatingPanelButtonGroup>
  );

  /* The same actions as menu items, for the phone drawer bar's ⋯ (Rule 6a): there the title keeps the centre line. */
  const fileMenu = (
    <FileActionMenuItems
      isReadOnly={readOnly}
      isListingReady={rootListing.kind === 'ready'}
      onCreateFile={handleCreateFile}
      onCreateFolder={handleCreateFolder}
      onCollapseAll={() => {
        tree.collapseAll();
      }}
    />
  );

  /** As the ⋯ menu closes: a new file's or folder's name field takes focus, not ⋯ (its blur would cancel it). */
  const focusCreatedName = (event: Event): void => {
    const input = pendingFileInputRef.current ?? pendingFolderInputRef.current;
    if (input) {
      event.preventDefault();
      input.focus();
    }
  };

  return (
    <>
      {actionsContainer ? createPortal(fileActions, actionsContainer) : null}
      <input
        ref={fileInputRef}
        multiple
        type='file'
        className='hidden'
        aria-label='Upload files'
        onChange={handleFileUpload}
      />

      <AlertDialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <AlertDialogContent
          className='sm:max-w-md'
          onCloseAutoFocus={(event) => {
            // Prevent default focus restoration (trigger element is gone)
            // and manually focus the tree container
            event.preventDefault();
            const container = document.querySelector('[data-tree-container]');
            if (container instanceof HTMLElement) {
              container.focus();
            }
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>Are you sure you want to delete &apos;{deleteItemName}&apos;?</AlertDialogTitle>
            <AlertDialogDescription>This action cannot be undone.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className='gap-2'>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({
                variant: 'destructive',
                className: 'pr-3',
              })}
              onClick={confirmDelete}
            >
              Delete
              <KeyShortcut variant='tooltip'>{confirmDeleteKeyLabel}</KeyShortcut>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <OverwriteConfirmDialog
        open={overwritePrompt !== undefined}
        targetPaths={overwritePrompt?.targetPaths ?? []}
        showRememberChoice={(overwritePrompt?.targetPaths.length ?? 0) > 1}
        onResolve={(result) => {
          overwritePrompt?.resolve(result);
        }}
      />

      <FloatingPanelContent className={cn(borderless && 'bg-background')}>
        {showTitle ? (
          <PaneHeader
            title='Files'
            closeShortcut={closeShortcut}
            actions={actionsContainer ? undefined : fileActions}
            menu={actionsContainer ? undefined : fileMenu}
            onMenuCloseAutoFocus={focusCreatedName}
            className={cn(borderless && 'border-0 bg-transparent px-2')}
          />
        ) : null}
        <FloatingPanelContentBody className='group/filetree flex min-h-0 flex-col'>
          <PaneSearchRegion
            className={cn(
              'flex w-full shrink-0 items-center gap-1 border-b bg-sidebar p-2',
              borderless && 'border-0 bg-transparent',
            )}
          >
            <SearchInput
              {...tree.getSearchInputElementProps()}
              placeholder='Filter files…'
              fieldSize='dense'
              className='min-w-0 flex-1'
              onBlur={undefined}
              onClear={() => {
                tree.setSearch('');
              }}
            />
          </PaneSearchRegion>

          <AssistiveTreeDescription tree={tree} getLabel={getFileTreeAssistiveDndLabel} />
          {rootListing.kind === 'error' ? (
            <div role='alert' aria-label='Files unavailable' className='p-3 text-sm'>
              <p>{rootListing.cause.message}</p>
              <Button
                variant='outline'
                size='sm'
                onClick={() => {
                  setRootListingRetry((value) => value + 1);
                }}
              >
                Try again
              </Button>
            </div>
          ) : rootListing.kind === 'loading' || rootListing.kind === 'unready' ? (
            <div
              role='status'
              aria-label='Loading files'
              aria-busy='true'
              className='p-3 text-sm text-muted-foreground'
            >
              Loading files…
            </div>
          ) : tree.getItems().length > 0 || pendingFolder !== undefined || pendingFile !== undefined ? (
            <div
              data-tree-container
              {...tree.getContainerProps()}
              aria-label='Project files'
              ref={setTreeContainerElement}
              className={cn(
                'flex min-h-full flex-1 flex-col gap-0 outline-none',
                borderless && 'gap-0.5 px-1.5 pb-1.5',
              )}
            >
              {/* Pending folder at root level */}
              {pendingFolder?.parentPath === '' ? (
                <PendingFolderInput
                  inputRef={pendingFolderInputRef}
                  parentPath=''
                  isReadOnlyPath={isReadOnlyPath}
                  error={pendingFolder.error}
                  allPaths={allPaths}
                  level={0}
                  onSubmit={(name) => {
                    void submitCreateFolder('', name);
                  }}
                  onCancel={() => {
                    setPendingFolder(undefined);
                  }}
                  onError={(error) => {
                    setPendingFolder((previous) => (previous ? { ...previous, error } : undefined));
                  }}
                />
              ) : null}
              {/* Pending file at root level */}
              {pendingFile?.parentPath === '' ? (
                <PendingFileInput
                  inputRef={pendingFileInputRef}
                  parentPath=''
                  isReadOnlyPath={isReadOnlyPath}
                  extension={pendingFile.extension}
                  defaultName={pendingFile.defaultName}
                  error={pendingFile.error}
                  allPaths={allPaths}
                  level={0}
                  onSubmit={(filename) => {
                    void submitCreateFile('', filename, pendingFile.content);
                  }}
                  onCancel={() => {
                    setPendingFile(undefined);
                  }}
                  onError={(error) => {
                    setPendingFile((previous) => (previous ? { ...previous, error } : undefined));
                  }}
                />
              ) : null}
              {(() => {
                const items = tree.getItems();
                const rootItem = tree.getRootItem();
                const activeFileLevel = activeFilePath ? activeFilePath.split('/').length - 1 : 0;
                const dragTargetItem = items.find((i) => i.isDragTarget());

                // Determine highlighting strategy
                // Root item or root-level file = highlight all items
                const isRootDragTarget = rootItem.isDragTarget();
                const highlightAllItems =
                  isRootDragTarget ||
                  (dragTargetItem !== undefined && !dragTargetItem.isFolder() && !dragTargetItem.getId().includes('/'));
                let dragTargetFolderPath: string | undefined;

                if (dragTargetItem) {
                  const targetPath = dragTargetItem.getId();
                  if (dragTargetItem.isFolder()) {
                    // Folder - highlight folder and children
                    dragTargetFolderPath = targetPath;
                  } else if (targetPath.includes('/')) {
                    // Nested file - use parent folder
                    const parts = targetPath.split('/');
                    parts.pop();
                    dragTargetFolderPath = parts.join('/');
                  }
                  // Root-level file case is handled by highlightAllItems above
                }

                /* Row height is measured from the first plain row: one with an inline input beneath it is taller. */
                let measuring = true;
                return (
                  <>
                    {rowWindow.slots.map((slot) => {
                      if (slot.kind === 'space') {
                        return (
                          <div
                            key={`space-${String(slot.from)}`}
                            aria-hidden='true'
                            data-row-window-space
                            style={{ height: slot.height }}
                          />
                        );
                      }
                      const item = rowItems[slot.index]!;
                      const itemId = item.getId();
                      const itemLevel = item.getItemMeta().level;

                      // Item is highlighted if:
                      // 1. highlightAllItems is true (dropping at root - ALL items highlighted), OR
                      // 2. It IS the drag target folder, OR
                      // 3. It's inside the drag target folder
                      const isInsideDragTarget =
                        highlightAllItems ||
                        (dragTargetFolderPath !== undefined &&
                          (itemId === dragTargetFolderPath || itemId.startsWith(`${dragTargetFolderPath}/`)));

                      const plain =
                        pendingFolder?.parentPath !== itemId &&
                        pendingFile?.parentPath !== itemId &&
                        !item.isRenaming();
                      const measures = measuring && plain;
                      if (measures) {
                        measuring = false;
                      }

                      return (
                        <div key={itemId} ref={measures ? rowWindow.measureRow : undefined}>
                          <TreeItem
                            item={item}
                            presentation={presentationFor(itemId)}
                            isReadOnly={readOnly}
                            isActive={activeFilePath === itemId}
                            isOpen={openFilePaths.has(itemId)}
                            searchQuery={tree.getState().search ?? ''}
                            isInsideDragTarget={isInsideDragTarget}
                            activeFileLevel={activeFileLevel}
                            onDelete={handleDelete}
                            onDuplicate={handleDuplicate}
                            onUpload={handleUploadClick}
                            onOpenInEditor={handleOpenInEditor}
                            onOpenInViewer={handleOpenInViewer}
                            onQuickLook={desktopBridge()?.quickLook ? handleQuickLook : undefined}
                            revealInFileManager={revealInFileManager}
                            onDownload={handleDownload}
                            onCopyPath={handleCopyPath}
                            onCopyToProject={handleCopyToProject}
                            onForeignDrop={handleForeignDrop}
                          />
                          {/* Pending folder inside this folder */}
                          {pendingFolder?.parentPath === itemId && item.isFolder() ? (
                            <PendingFolderInput
                              inputRef={pendingFolderInputRef}
                              parentPath={pendingFolder.parentPath}
                              isReadOnlyPath={isReadOnlyPath}
                              error={pendingFolder.error}
                              allPaths={allPaths}
                              level={itemLevel + 1}
                              onSubmit={(name) => {
                                void submitCreateFolder(pendingFolder.parentPath, name);
                              }}
                              onCancel={() => {
                                setPendingFolder(undefined);
                              }}
                              onError={(error) => {
                                setPendingFolder((previous) => (previous ? { ...previous, error } : undefined));
                              }}
                            />
                          ) : null}
                          {/* Pending file inside this folder */}
                          {pendingFile?.parentPath === itemId && item.isFolder() ? (
                            <PendingFileInput
                              inputRef={pendingFileInputRef}
                              parentPath={pendingFile.parentPath}
                              isReadOnlyPath={isReadOnlyPath}
                              extension={pendingFile.extension}
                              defaultName={pendingFile.defaultName}
                              error={pendingFile.error}
                              allPaths={allPaths}
                              level={itemLevel + 1}
                              onSubmit={(filename) => {
                                void submitCreateFile(pendingFile.parentPath, filename, pendingFile.content);
                              }}
                              onCancel={() => {
                                setPendingFile(undefined);
                              }}
                              onError={(error) => {
                                setPendingFile((previous) => (previous ? { ...previous, error } : undefined));
                              }}
                            />
                          ) : null}
                        </div>
                      );
                    })}

                    {/* Root item as spacer to capture empty space drops */}
                    <div
                      {...rootItem.getProps()}
                      aria-hidden='true'
                      tabIndex={-1}
                      className={cn('min-h-4 flex-1', highlightAllItems && 'bg-primary/20')}
                    />
                  </>
                );
              })()}
            </div>
          ) : (
            <div className='min-h-0 flex-1 p-2'>
              <FileTreeEmptyState
                onUpload={
                  readOnly
                    ? undefined
                    : () => {
                        handleUploadClick('');
                      }
                }
              />
            </div>
          )}
        </FloatingPanelContentBody>
      </FloatingPanelContent>
    </>
  );
});

/**
 * The open pull's first window (D28, S41, W13 P34).
 *
 * A second device opens a project whose files are still on the remote, and
 * "No files available" would be wrong rather than merely early. The
 * scheduler's facet is the one signal: while it reads `checking` the pull is
 * inside its 3 s window, and the moment it answers — or that window elapses —
 * this says what the device actually has. No second copy of the exits lives
 * here. The revision status is read here rather than by the tree, whose rows
 * would otherwise all re-render on every revision the project mints.
 */
/** An empty project offers one clear action, a touch path that does not depend on dropping files (PN-FIL-3, I2). */
function FileTreeEmptyState({ onUpload }: { readonly onUpload: (() => void) | undefined }): React.JSX.Element {
  /* "No files" speaks for every authored file: while an open's apply still writes them, it waits (I7). */
  const availability = useProjectAvailability('absence');
  if (availability !== 'ready') {
    return <ProjectWaitSkeleton state={availability} shape='tree' label='Files' />;
  }
  return (
    <PanelEmptyState icon={FolderOpen} title='No files available' className='rounded-xl border bg-card'>
      {onUpload ? (
        <Button variant='outline' onClick={onUpload}>
          <Upload aria-hidden />
          Upload files
        </Button>
      ) : null}
    </PanelEmptyState>
  );
}

type TreeItemProps = {
  readonly item: ItemInstance<TreeItemData>;
  readonly presentation: RowPresentation;
  readonly isReadOnly?: boolean;
  readonly isActive: boolean;
  readonly isOpen: boolean;
  readonly searchQuery: string;
  readonly isInsideDragTarget: boolean;
  readonly activeFileLevel: number;
  readonly onDelete: (items: Array<ItemInstance<TreeItemData>>) => void;
  readonly onDuplicate: (items: Array<ItemInstance<TreeItemData>>) => void;
  readonly onUpload: (path: string) => void;
  readonly onOpenInEditor: (path: string) => void;
  readonly onOpenInViewer: (path: string) => void;
  readonly onQuickLook?: (path: string) => void;
  /** Absent where the host has no native file manager. */
  readonly revealInFileManager?: RevealInFileManager;
  readonly onDownload: (path: string, isFolder: boolean) => void;
  readonly onCopyPath: (path: string) => Promise<void>;
  readonly onCopyToProject: (path: string) => void;
  readonly onForeignDrop: (target: ForeignDropTarget) => Promise<void>;
};

// oxlint-disable-next-line complexity -- UI rendering with many conditional states
function TreeItem({
  item,
  presentation,
  isReadOnly: parentReadOnly = false,
  isActive,
  isOpen,
  searchQuery,
  isInsideDragTarget,
  activeFileLevel,
  onDelete,
  onDuplicate,
  onUpload,
  onOpenInEditor,
  onOpenInViewer,
  onQuickLook,
  revealInFileManager,
  onDownload,
  onCopyPath,
  onCopyToProject,
  onForeignDrop,
}: TreeItemProps): React.JSX.Element {
  // `item` is a stable handle onto the tree's mutable state, so memoizing on its identity freezes
  // `aria-expanded`, selection and the chevron at their first value — in compiled builds only, which
  // is why no jsdom suite sees it: https://headless-tree.lukasbach.com/guides/react-compiler/
  'use no memo';
  const itemLevel = item.getItemMeta().level;
  const paddingLeft = itemLevel * 16 + 8;
  const isSelected = item.isSelected();
  const isRenaming = item.isRenaming();
  const isFolder = item.isFolder();
  const readOnly = parentReadOnly || presentation.readOnly;
  /* An overlay unit is what a project entry replaces wholesale (V8), so the
   * override gesture belongs on its root row and nowhere else. */
  const overridableUnit = presentation.isSubtreeRoot && presentation.provenance?.source === 'system-skills';
  const downloadPolicy = getFileTreeDownloadPolicy(presentation.provenance);
  const isAwaitingLargeObject = useLargeObjectPending(isFolder ? undefined : item.getId());
  const descriptionId = useId();
  const { description } = presentation;

  // Rename input - NOT wrapped by ContextMenu to avoid focus interference
  if (isRenaming) {
    const renameInputProps = item.getRenameInputProps() as React.InputHTMLAttributes<HTMLInputElement>;
    return (
      <div className={cn(sidebarRowClass(true), 'py-1 pl-2')} style={{ paddingLeft: `${paddingLeft}px` }}>
        {/* Indent guide lines (VS Code-style) */}
        {Array.from({ length: itemLevel }, (_, index) => {
          const guideDepth = index + 1;
          const isActiveGuide = activeFileLevel > 0 ? guideDepth === activeFileLevel : guideDepth === itemLevel;
          return (
            <span
              key={guideDepth}
              aria-hidden
              className={cn(
                'pointer-events-none absolute -top-0.5 -bottom-0.5 w-px',
                isActiveGuide ? 'bg-border' : 'bg-border opacity-0 transition-opacity group-hover/filetree:opacity-100',
              )}
              style={{ left: `${guideDepth * 16}px` }}
            />
          );
        })}
        <div className='flex min-w-0 flex-1 items-center gap-2'>
          {isFolder ? (
            item.isExpanded() ? (
              <FolderOpen className='size-3.5 shrink-0 text-muted-foreground' />
            ) : (
              <Folder className='size-3.5 shrink-0 text-muted-foreground' />
            )
          ) : (
            <FileExtensionIcon filename={item.getItemName()} className='size-3.5 shrink-0 text-muted-foreground' />
          )}
          <Input
            variant='inline'
            className='flex-1 focus-visible:outline-none'
            autoCorrect='off'
            {...renameInputProps}
            onFocus={(event) => {
              // Call the library's onFocus handler first if it exists
              renameInputProps.onFocus?.(event);

              // Then select text: for folders select all, for files select name without extension
              const input = event.currentTarget;
              if (isFolder) {
                input.setSelectionRange(0, input.value.length);
              } else {
                const lastDotIndex = input.value.lastIndexOf('.');
                const endIndex = lastDotIndex > 0 ? lastDotIndex : input.value.length;
                input.setSelectionRange(0, endIndex);
              }
            }}
          />
        </div>
      </div>
    );
  }

  // Normal view - wrapped by ContextMenu
  const treeItemProps = item.getProps();
  const treeDragOver = (treeItemProps as { readonly onDragOver?: (event: DragEvent) => void }).onDragOver;
  const treeDrop = (treeItemProps as { readonly onDrop?: (event: DragEvent) => void }).onDrop;
  /* The library's own row handler: selection, focus, primary action and the
   * expand/collapse toggle. It reads React's event, never a second dispatch of
   * the native one, so its propagation controls apply where the click arrived. */
  const treeClick = (treeItemProps as { readonly onClick?: (event: React.MouseEvent) => void }).onClick;

  /* One list for the row's context menu and its actions button alike. */
  const menuItems: SidebarRowMenuItems = ({ Item, Separator }) => (
    <>
      {isFolder ? null : (
        <>
          <Item
            onSelect={() => {
              onOpenInEditor(item.getId());
            }}
          >
            <Code aria-hidden />
            Open in Editor
          </Item>
          <Item
            onSelect={() => {
              onOpenInViewer(item.getId());
            }}
          >
            <Box aria-hidden />
            Open in Viewer
          </Item>
          {onQuickLook ? (
            <Item
              onSelect={() => {
                onQuickLook(item.getId());
              }}
            >
              <Eye aria-hidden />
              Quick Look
            </Item>
          ) : null}
          <Separator />
        </>
      )}
      {readOnly ? (
        <>
          <Item disabled>
            <Lock aria-hidden />
            {presentation.isArriving === true ? 'Arriving' : 'Read-only'}
          </Item>
          {overridableUnit ? (
            <Item
              onSelect={() => {
                onCopyToProject(item.getId());
              }}
            >
              <Copy aria-hidden />
              Copy to project
            </Item>
          ) : null}
          <Separator />
        </>
      ) : (
        <>
          <Item
            onSelect={() => {
              item.startRenaming();
            }}
          >
            <Edit aria-hidden />
            Rename
          </Item>
          <Item
            onSelect={() => {
              onUpload(item.getId());
            }}
          >
            <Upload aria-hidden />
            Upload Files
          </Item>
          {isFolder ? null : (
            <Item
              onSelect={() => {
                onDuplicate([item]);
              }}
            >
              <Copy aria-hidden />
              Duplicate
            </Item>
          )}
          <Separator />
        </>
      )}
      {/* Overlay entries are composed views with no file of their own on disk. */}
      {revealInFileManager &&
      (presentation.provenance === undefined || presentation.provenance.source === 'project') ? (
        <Item
          onSelect={() => {
            void revealInFileManager.reveal(item.getId());
          }}
        >
          <NativeFileManagerIcon icon={revealInFileManager.icon} />
          {revealInFileManager.label}
        </Item>
      ) : null}
      <Item
        onSelect={() => {
          void onCopyPath(item.getId());
        }}
      >
        <Clipboard aria-hidden />
        Copy Path
      </Item>
      {downloadPolicy.allowed ? (
        <Item
          onSelect={() => {
            onDownload(item.getId(), isFolder);
          }}
        >
          <Download aria-hidden />
          {isFolder ? 'Download as ZIP' : 'Download'}
        </Item>
      ) : null}
      {readOnly ? null : (
        <>
          <Separator />
          <Item
            variant='destructive'
            onSelect={() => {
              onDelete([item]);
            }}
          >
            <Trash2 aria-hidden />
            Delete
          </Item>
        </>
      )}
    </>
  );

  return (
    <SidebarRowContextMenu items={menuItems} isDisabled={false} className='w-48'>
      <div
        {...treeItemProps}
        data-testid='file-tree-item'
        data-file-tree-path={item.getId()}
        data-file-tree-kind={isFolder ? 'directory' : 'file'}
        {...(description ? { 'aria-describedby': descriptionId, title: description } : {})}
        className={cn(
          // The sidebar's row: dissolving name, actions over its tail, one lit background on hover,
          // focus and open menus. Own compositing layer so the native drag image keeps transparent
          // rounded corners.
          sidebarRowClass(false),
          'transform-gpu py-1 pl-2 hover:text-sidebar-accent-foreground',
          isActive && !isSelected && 'bg-sidebar-accent',
          isSelected && 'bg-sidebar-accent/70 text-sidebar-accent-foreground',
          item.isMatchingSearch() && 'bg-primary/20',
          (item.isDragTarget() || isInsideDragTarget) && 'bg-primary/20',
        )}
        style={{ paddingLeft: `${paddingLeft}px` }}
        /* Double-clicking the name renames it, as in the sidebar. */
        onDoubleClick={
          readOnly
            ? undefined
            : () => {
                item.startRenaming();
              }
        }
        onClick={(event) => {
          if (event.shiftKey || event.ctrlKey || event.metaKey) {
            // Multi-select click: handle selection + focus only, skip primaryAction (file open)
            if (event.shiftKey) {
              item.selectUpTo(event.ctrlKey || event.metaKey);
            } else {
              item.toggleSelect();
            }

            item.setFocused();
            return;
          }

          treeClick?.(event);
        }}
        onDragOver={(event) => {
          if (canReadForeignFileTreeDrop(event.dataTransfer)) {
            event.preventDefault();
            event.stopPropagation();
            event.dataTransfer.dropEffect = readOnly ? 'none' : 'copy';
            return;
          }

          treeDragOver?.(event.nativeEvent);
        }}
        onDrop={(event) => {
          if (canReadForeignFileTreeDrop(event.dataTransfer)) {
            event.preventDefault();
            event.stopPropagation();
            void onForeignDrop({
              path: item.getId(),
              isFolder,
              dataTransfer: event.dataTransfer,
            });
            return;
          }

          treeDrop?.(event.nativeEvent);
        }}
      >
        {/* Indent guide lines (VS Code-style); the guide at a mounted subtree's own depth is dashed. */}
        {Array.from({ length: itemLevel }, (_, index) => {
          const guideDepth = index + 1;
          const isActiveGuide = activeFileLevel > 0 ? guideDepth === activeFileLevel : guideDepth === itemLevel;
          const isSubtreeGuide =
            presentation.subtreeRootLevel !== undefined && guideDepth === presentation.subtreeRootLevel + 1;
          return (
            <span
              key={guideDepth}
              aria-hidden
              className={cn(
                'pointer-events-none absolute -top-0.5 -bottom-0.5',
                isSubtreeGuide
                  ? 'w-0 border-l border-dashed border-border'
                  : cn(
                      'w-px',
                      isActiveGuide
                        ? 'bg-border'
                        : 'bg-border opacity-0 transition-opacity group-hover/filetree:opacity-100',
                    ),
              )}
              style={{ left: `${guideDepth * 16}px` }}
            />
          );
        })}
        <div className='flex min-w-0 flex-1 grow items-center gap-2'>
          {isFolder ? (
            item.isExpanded() ? (
              <FolderOpen className='size-3.5 shrink-0 text-muted-foreground' />
            ) : (
              <Folder className='size-3.5 shrink-0 text-muted-foreground' />
            )
          ) : (
            <FileExtensionIcon filename={item.getItemName()} className='size-3.5 shrink-0 text-muted-foreground' />
          )}
          <span
            className={cn(
              'fade-label flex-1',
              isOpen && 'font-medium',
              presentation.dimmed && 'text-muted-foreground',
              isActive && 'text-sidebar-accent-foreground',
            )}
          >
            <HighlightText text={item.getItemName()} searchTerm={searchQuery} />
          </span>
          {presentation.isSubtreeRoot && presentation.badge ? (
            <Badge variant='secondary' className='ml-auto shrink-0 px-1.5 py-0 font-normal'>
              {presentation.badge}
            </Badge>
          ) : null}
          {isAwaitingLargeObject || presentation.isArriving === true ? (
            <span
              data-large-object-pending={isAwaitingLargeObject ? '' : undefined}
              data-arriving={presentation.isArriving === true ? '' : undefined}
              className='flex shrink-0 items-center'
            >
              <Loader className='size-3 text-muted-foreground motion-reduce:animate-none' />
              <span className='sr-only'>{isAwaitingLargeObject ? 'Downloading' : 'Arriving'}</span>
            </span>
          ) : null}
          {presentation.isSubtreeRoot && presentation.glyph === 'lock' ? (
            <ReadOnlyGlyph className='size-3 text-muted-foreground' />
          ) : null}
          {description ? (
            <span id={descriptionId} className='sr-only'>
              {description}
            </span>
          ) : null}
        </div>
        <SidebarRowActions>
          <SidebarRowMenuButton name={item.getItemName()} items={menuItems} className='w-48' />
        </SidebarRowActions>
      </div>
    </SidebarRowContextMenu>
  );
}

/**
 * The file tree's actions as menu items, for the pane's ⋯ in a phone drawer bar (Rule 6a): create a file (blank or from
 * a kernel's template) or a folder, and collapse every folder. A create renders its name field at once, so the menu's
 * close can focus it.
 *
 * @param props - Whether the tree is read-only and listed, and the actions.
 * @returns The menu items.
 */
function FileActionMenuItems({
  isReadOnly,
  isListingReady,
  onCreateFile,
  onCreateFolder,
  onCollapseAll,
}: {
  readonly isReadOnly: boolean;
  readonly isListingReady: boolean;
  readonly onCreateFile: (template: KernelConfiguration | undefined) => void;
  readonly onCreateFolder: () => void;
  readonly onCollapseAll: () => void;
}): React.JSX.Element {
  return (
    <>
      {isReadOnly || !isListingReady ? null : (
        <>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <FilePlus />
              <span>Create new file</span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuItem
                onSelect={() => {
                  flushSync(() => {
                    onCreateFile(undefined);
                  });
                }}
              >
                Blank
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              {availableKernelConfigurations().map((kernel) => (
                <DropdownMenuItem
                  key={kernel.id}
                  onSelect={() => {
                    flushSync(() => {
                      onCreateFile(kernel);
                    });
                  }}
                >
                  {kernel.name}
                </DropdownMenuItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuItem
            onSelect={() => {
              flushSync(onCreateFolder);
            }}
          >
            <FolderPlus />
            <span>Create new folder</span>
          </DropdownMenuItem>
        </>
      )}
      <DropdownMenuItem onSelect={onCollapseAll}>
        <CopyMinus />
        <span>Collapse all folders</span>
      </DropdownMenuItem>
    </>
  );
}

type PendingFolderInputProps = {
  // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- React ref object
  readonly inputRef?: React.RefObject<HTMLInputElement | null>;
  readonly parentPath: string;
  readonly isReadOnlyPath: (path: string) => boolean;
  readonly error: string | undefined;
  readonly allPaths: Set<string>;
  readonly level: number;
  readonly onSubmit: (name: string) => void;
  readonly onCancel: () => void;
  readonly onError: (error: string | undefined) => void;
};

function PendingFolderInput({
  inputRef,
  parentPath,
  isReadOnlyPath,
  error,
  allPaths,
  level,
  onSubmit,
  onCancel,
  onError,
}: PendingFolderInputProps): React.JSX.Element {
  const [value, setValue] = useState('');
  const paddingLeft = level * 16 + 8;

  const validate = useCallback(
    (name: string): string | undefined => {
      const trimmedName = name.trim();
      if (!trimmedName) {
        return 'A file or folder name must be provided.';
      }
      // R6: reject characters that would yield INVALID_NAME at the worker
      // before the async submit round-trips.
      if (trimmedName.includes('/') || trimmedName.includes('\\') || trimmedName === '.' || trimmedName === '..') {
        return `'${trimmedName}' is not a valid name. Avoid '/', '\\', and reserved segments like '.' or '..'.`;
      }

      const fullPath = parentPath ? `${parentPath}/${trimmedName}` : trimmedName;
      if (isReadOnlyPath(fullPath)) {
        return readOnlyPathMessage(fullPath);
      }
      if (allPaths.has(fullPath)) {
        return `A file or folder ${trimmedName} already exists at this location. Please choose a different name.`;
      }

      return undefined;
    },
    [parentPath, allPaths, isReadOnlyPath],
  );

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        const validationError = validate(value);
        if (validationError) {
          onError(validationError);
        } else {
          onSubmit(value.trim());
        }
      } else if (event.key === 'Escape') {
        event.preventDefault();
        onCancel();
      }
    },
    [value, validate, onSubmit, onCancel, onError],
  );

  const handleBlur = useCallback(() => {
    // Cancel on blur (user clicked elsewhere)
    onCancel();
  }, [onCancel]);

  return (
    <div className='flex w-full flex-col gap-0.5'>
      <div
        className='flex h-7 w-full items-center border border-input py-1 pr-1 focus-within:focus-outline'
        style={{ paddingLeft: `${paddingLeft}px` }}
      >
        <div className='flex min-w-0 flex-1 items-center gap-2'>
          <Folder className='size-3.5 shrink-0 text-muted-foreground' />
          <Input
            ref={inputRef}
            autoFocus
            variant='inline'
            value={value}
            className='flex-1 focus-visible:outline-none'
            placeholder='Folder name'
            onChange={(event) => {
              setValue(event.target.value);
              // Clear error when user types
              if (error) {
                onError(undefined);
              }
            }}
            onKeyDown={handleKeyDown}
            onBlur={handleBlur}
          />
        </div>
      </div>
      {error ? (
        <div
          className='rounded-md bg-feature/10 px-2 py-1 text-xs text-feature'
          style={{ marginLeft: `${paddingLeft}px` }}
        >
          {error}
        </div>
      ) : null}
    </div>
  );
}

type PendingFileInputProps = {
  // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- React ref object
  readonly inputRef: React.RefObject<HTMLInputElement | null>;
  readonly parentPath: string;
  readonly isReadOnlyPath: (path: string) => boolean;
  readonly extension: string;
  readonly defaultName: string;
  readonly error: string | undefined;
  readonly allPaths: Set<string>;
  readonly level: number;
  readonly onSubmit: (name: string) => void;
  readonly onCancel: () => void;
  readonly onError: (error: string | undefined) => void;
};

function PendingFileInput({
  inputRef,
  parentPath,
  isReadOnlyPath,
  extension,
  defaultName,
  error,
  allPaths,
  level,
  onSubmit,
  onCancel,
  onError,
}: PendingFileInputProps): React.JSX.Element {
  const fullDefaultName = defaultName ? `${defaultName}.${extension}` : '';
  const [value, setValue] = useState(fullDefaultName);
  const paddingLeft = level * 16 + 8;

  // Handle focus to select filename without extension
  const handleFocus = useCallback((event: React.FocusEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    // Select only the name part, not the extension
    const lastDotIndex = input.value.lastIndexOf('.');
    const endIndex = lastDotIndex > 0 ? lastDotIndex : input.value.length;
    input.setSelectionRange(0, endIndex);
  }, []);

  const validate = useCallback(
    (filename: string): string | undefined => {
      const trimmedName = filename.trim();
      if (!trimmedName) {
        return 'A file name must be provided.';
      }
      // R6: reject characters that would yield INVALID_NAME at the worker
      // before the async submit round-trips.
      if (trimmedName.includes('/') || trimmedName.includes('\\') || trimmedName === '.' || trimmedName === '..') {
        return `'${trimmedName}' is not a valid name. Avoid '/', '\\', and reserved segments like '.' or '..'.`;
      }

      const fullPath = parentPath ? `${parentPath}/${trimmedName}` : trimmedName;
      if (isReadOnlyPath(fullPath)) {
        return readOnlyPathMessage(fullPath);
      }
      if (allPaths.has(fullPath)) {
        return `A file ${trimmedName} already exists at this location. Please choose a different name.`;
      }

      return undefined;
    },
    [parentPath, allPaths, isReadOnlyPath],
  );

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        const validationError = validate(value);
        if (validationError) {
          onError(validationError);
        } else {
          onSubmit(value.trim());
        }
      } else if (event.key === 'Escape') {
        event.preventDefault();
        onCancel();
      }
    },
    [value, validate, onSubmit, onCancel, onError],
  );

  const handleBlur = useCallback(() => {
    onCancel();
  }, [onCancel]);

  // Get the current extension from the value for the icon
  const currentExtension = value.includes('.') ? (value.split('.').pop() ?? extension) : extension;

  return (
    <div className='flex w-full flex-col gap-0.5'>
      <div
        className='flex h-7 w-full items-center border border-input py-1 pr-1 focus-within:focus-outline'
        style={{ paddingLeft: `${paddingLeft}px` }}
      >
        <div className='flex min-w-0 flex-1 items-center gap-2'>
          <FileExtensionIcon
            filename={`file.${currentExtension}`}
            className='size-3.5 shrink-0 text-muted-foreground'
          />
          <Input
            ref={inputRef}
            variant='inline'
            value={value}
            className='flex-1 focus-visible:outline-none'
            placeholder='New File'
            onChange={(event) => {
              setValue(event.target.value);
              // Clear error when user types
              if (error) {
                onError(undefined);
              }
            }}
            onFocus={handleFocus}
            onKeyDown={handleKeyDown}
            onBlur={handleBlur}
          />
        </div>
      </div>
      {error ? (
        <div
          className='rounded-md bg-feature/10 px-2 py-1 text-xs text-feature'
          style={{ marginLeft: `${paddingLeft}px` }}
        >
          {error}
        </div>
      ) : null}
    </div>
  );
}
