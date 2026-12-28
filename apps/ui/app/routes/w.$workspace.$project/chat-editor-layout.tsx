import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { ClassValue } from 'clsx';
import type { DockviewApi, IDockviewPanel } from 'dockview-react';
import { Box, Copy, Eye, FileCode, FilePlus, FolderOpen, FolderTree, Search, XCircle } from 'lucide-react';
import { useSelector } from '@xstate/react';
import { FloatingPanel, FloatingPanelContent, PaneHeader } from '#components/ui/floating-panel.js';
import { useKeybinding } from '@taucad/ui/components/keyboard';
import { Button } from '@taucad/ui/components/button';
import { CloseIcon } from '@taucad/ui/components/close-icon';
import type { ComboBoxGroup } from '@taucad/ui/components/combobox-responsive';
import { DropdownMenuItem, DropdownMenuSeparator } from '@taucad/ui/components/dropdown-menu';
import { PanelEmptyState } from '@taucad/ui/components/panel-empty-state';
import { useIsMobile } from '@taucad/ui/hooks/use-mobile';
import { cn } from '@taucad/ui/utils/cn';
import { FileSelector } from '@taucad/files-ui/components/files/file-selector';
import { canOpenEditorFind, openEditorFind } from '@taucad/editor-ui/lib/editor-navigation-service';
import { PaneHeaderSlots } from '@taucad/workbench-panes/paneview/pane-header-slots';
import { DockviewTabIcon } from '#components/panes/dockview-tab.js';
import { DockviewOpenFilesComboBox } from '#components/panes/dockview-tab-overflow-picker.js';
import { ReadOnlyGlyph } from '#components/panes/read-only-glyph.js';
import { closeAllFilePanels, panelFilePath } from '#components/panes/tab-context-menu-actions.js';
import { useFileTabActions } from '#components/panes/use-file-tab-actions.js';
import { useProject } from '#hooks/use-project.js';
import { NativeFileManagerIcon } from '#hooks/use-native-file-manager.js';
import {
  getWorkbenchTabIcon,
  WorkbenchDockview,
  workbenchFilePanels,
} from '#routes/w.$workspace.$project/chat-workbench-dockview.js';
import type { WorkbenchProfile } from '#routes/w.$workspace.$project/chat-workbench-dockview.js';
import {
  projectWorkspaceKeyCombinations,
  useProjectWorkspace,
  useWorkspaceLayoutReady,
} from '#routes/w.$workspace.$project/project-workspace-context.js';
import { TitleCapsule } from '#routes/w.$workspace.$project/title-capsule.js';
import { useEditorFileLabels } from '#routes/w.$workspace.$project/editor-file-label.js';
import { useFilePaneAlternateView } from '#routes/w.$workspace.$project/file-pane-alternate-view.js';
import { requestWorkbenchNewFile } from '#routes/w.$workspace.$project/workbench-reveal.js';
import type { WorkingCopyId } from '@taucad/project-core/project-id';
import { editorPaneIdSchema } from '@taucad/ui-core/types/editor-pane-id';
import type { EditorPaneId } from '@taucad/ui-core/types/editor-pane-id';

export const keyCombinationEditor = projectWorkspaceKeyCombinations.editor;

const openFileAction = 'action:open-file';
const newFileAction = 'action:new-file';
const closeAllAction = 'action:close-all';

/** The Open files page's action cards: open or start a file, then close them all. */
const openFilesActions: readonly ComboBoxGroup[] = [
  {
    key: 'file-actions',
    rows: [
      { value: openFileAction, title: 'Open file', leading: { icon: <FolderOpen aria-hidden /> } },
      { value: newFileAction, title: 'New file', leading: { icon: <FilePlus aria-hidden /> } },
    ],
  },
  {
    key: 'close-files',
    rows: [{ value: closeAllAction, title: 'Close all files', leading: { icon: <XCircle aria-hidden /> } }],
  },
];

/** A shared page's files are read-only: it opens and closes files, and starts none. */
const sharedOpenFilesActions: readonly ComboBoxGroup[] = [
  {
    key: 'file-actions',
    rows: [{ value: openFileAction, title: 'Open file', leading: { icon: <FolderOpen aria-hidden /> } }],
  },
  openFilesActions[1]!,
];

const isOpenFileActionKeptOpen = (value: string): boolean => value === openFileAction;

/** A file's folder, `''` for the project root. */
const folderOf = (path: string | undefined): string => {
  const slash = path?.lastIndexOf('/') ?? -1;
  return path === undefined || slash <= 0 ? '' : path.slice(0, slash);
};

/** Whether the panel was opened read-only (a file a chat or a tool opened for reading). */
const isPanelReadOnly = (panel: IDockviewPanel): boolean =>
  (panel.params as Readonly<Record<string, unknown>> | undefined)?.['readOnly'] === true;

/** The pane a panel's source view registered under, for Find in file. */
const panelPaneId = (panel: IDockviewPanel): EditorPaneId | undefined => {
  const paneId = (panel.params as Readonly<Record<string, unknown>> | undefined)?.['paneId'];
  return editorPaneIdSchema.safeParse(paneId).data;
};

/**
 * The ⋯ page's Find in file: it opens the shown code view's own find panel, as its shortcut does, once the page has
 * closed, in place of handing focus back to ⋯. It is read as the page opens, so a file with no code view (an image, a
 * model) offers none.
 */
function FindInFileItem({
  projectId,
  panel,
  onFind,
}: Readonly<{
  projectId: WorkingCopyId;
  panel: IDockviewPanel;
  /** Takes the find request; it runs as the page closes, so the find field keeps the focus. */
  onFind: (target: Parameters<typeof openEditorFind>[0]) => void;
}>): React.ReactNode {
  const filePath = panelFilePath(panel);
  if (filePath === undefined) {
    return null;
  }
  const paneId = panelPaneId(panel);
  const target = { projectId, path: filePath, ...(paneId === undefined ? {} : { paneId }) };
  if (!canOpenEditorFind(target)) {
    return null;
  }
  return (
    <DropdownMenuItem
      onSelect={() => {
        onFind(target);
      }}
    >
      <Search aria-hidden />
      Find in file
    </DropdownMenuItem>
  );
}

type EditorHeaderProperties = Readonly<{
  titleControl?: React.ReactNode;
  closeShortcut?: string;
}>;

/**
 * The phone Editor's header with the shown file's actions behind its ⋯ (Mobile UI Policy, Rule 6a): Find in file and
 * the file's other view (a Markdown file's source or preview) first, then the desktop tab menu's actions from the same
 * hook, without split or close to the left or right. The items are the menu's own
 * children, so its separators part them into cards.
 */
function EditorFileHeader({
  panel,
  containerApi,
  hasOtherFiles,
  titleControl,
  closeShortcut,
}: EditorHeaderProperties &
  Readonly<{
    panel: IDockviewPanel;
    containerApi: DockviewApi;
    /** Read from the dock's panel store by the caller: the dock's identity does not change as files open. */
    hasOtherFiles: boolean;
  }>): React.JSX.Element {
  const filePath = panelFilePath(panel);
  const { routeKey } = useProject();
  const findRequest = useRef<Parameters<typeof openEditorFind>[0]>(undefined);
  const alternateView = useFilePaneAlternateView(panel.id);
  const actions = useFileTabActions({ api: panel.api, containerApi, filePath, revealTarget: 'files-pane' });
  const { revealInFileManager } = actions;
  return (
    <PaneHeader
      title='Editor'
      titleControl={titleControl}
      closeShortcut={closeShortcut}
      className='md:hidden'
      onMenuCloseAutoFocus={(event) => {
        const target = findRequest.current;
        findRequest.current = undefined;
        if (target) {
          /* The find panel focuses its own field as it mounts, a frame after the page has gone and the pane under it
             takes focus again; ⋯ does not take the focus back. */
          event.preventDefault();
          requestAnimationFrame(() => {
            openEditorFind(target);
          });
        }
      }}
      menu={
        <>
          <FindInFileItem
            projectId={routeKey}
            panel={panel}
            onFind={(target) => {
              findRequest.current = target;
            }}
          />
          <DropdownMenuItem onSelect={actions.openInViewer}>
            <Box aria-hidden />
            Open in viewer
          </DropdownMenuItem>
          {alternateView ? (
            <DropdownMenuItem onSelect={alternateView.select}>
              <Eye aria-hidden />
              {alternateView.label}
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={actions.revealInFiles}>
            <FolderTree aria-hidden />
            Reveal in Files
          </DropdownMenuItem>
          {revealInFileManager && filePath ? (
            <DropdownMenuItem
              onSelect={() => {
                void revealInFileManager.reveal(filePath);
              }}
            >
              <NativeFileManagerIcon icon={revealInFileManager.icon} />
              {revealInFileManager.label}
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem onSelect={actions.copyPath}>
            <Copy aria-hidden />
            Copy path
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={actions.close}>
            <CloseIcon aria-hidden />
            Close file
          </DropdownMenuItem>
          <DropdownMenuItem disabled={!hasOtherFiles} onSelect={actions.closeOtherFiles}>
            <XCircle aria-hidden />
            Close other files
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={actions.closeAllFiles}>
            <XCircle aria-hidden />
            Close all files
          </DropdownMenuItem>
        </>
      }
    />
  );
}

/**
 * The dock's open files and the shown one, read through one primitive snapshot: the dock and its panel list keep their
 * identities as files open, switch and close, so nothing memoized on them may stand for what they hold.
 */
function useDockviewFiles(api: DockviewApi | undefined): {
  filePanels: readonly IDockviewPanel[];
  shownPanel: IDockviewPanel | undefined;
  shownTitle: string | undefined;
} {
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!api) {
        return () => undefined;
      }
      const disposables = [
        api.onDidAddPanel(onChange),
        api.onDidRemovePanel(onChange),
        api.onDidActivePanelChange(onChange),
        api.onDidLayoutFromJSON(onChange),
        // A rename retitles a panel in place, which Dockview reports only as a layout change.
        api.onDidLayoutChange(onChange),
      ];
      return () => {
        for (const disposable of disposables) {
          disposable.dispose();
        }
      };
    },
    [api],
  );
  const read = useCallback(
    () =>
      api
        ? JSON.stringify([
            api.activePanel?.id,
            workbenchFilePanels(api).map((panel) => [panel.id, panel.api.title, panelFilePath(panel)]),
          ])
        : '',
    [api],
  );
  const snapshot = useSyncExternalStore(subscribe, read, read);
  return useMemo(() => {
    if (!api || snapshot === '') {
      return { filePanels: [], shownPanel: undefined, shownTitle: undefined };
    }
    const [activeId, entries] = JSON.parse(snapshot) as [string | undefined, Array<[string, string, string]>];
    const filePanels = entries.flatMap(([id]) => api.getPanel(id) ?? []);
    return {
      filePanels,
      shownPanel: filePanels.find((panel) => panel.id === activeId),
      shownTitle: entries.find(([id]) => id === activeId)?.[1],
    };
  }, [api, snapshot]);
}

/** The phone Editor's file state: the open files, the shown one, and the main file opened when nothing is. */
function usePhoneEditor(api: DockviewApi | undefined, isEnabled: boolean, isReadOnly: boolean) {
  const { editorRef, mainEntryPath } = useProject();
  const workspace = useProjectWorkspace({ enableNoContext: true });
  const isLayoutReady = useWorkspaceLayoutReady();
  const { filePanels, shownPanel, shownTitle } = useDockviewFiles(isEnabled ? api : undefined);
  const hasOpenFiles = useSelector(editorRef, (state) => state.context.openFiles.length > 0);

  /* Nothing open as the Editor opens: the project's main file, once the saved layout has had its turn to open its
   * files. An Editor a person empties (Close all files) shows the empty state instead of opening it again. */
  const isOpening = useSelector(editorRef, (state) => state.matches({ ready: { operation: 'materializingOpenFile' } }));
  const hadFiles = useRef(false);
  useEffect(() => {
    if (hasOpenFiles) {
      hadFiles.current = true;
    }
  }, [hasOpenFiles]);
  useEffect(() => {
    if (!isEnabled || !api || !isLayoutReady || hasOpenFiles || hadFiles.current || !mainEntryPath) {
      return;
    }
    hadFiles.current = true;
    editorRef.send({ type: 'openFile', path: mainEntryPath, source: 'user', readOnly: isReadOnly || undefined });
  }, [api, editorRef, hasOpenFiles, isEnabled, isLayoutReady, isReadOnly, mainEntryPath]);

  const openFile = useCallback(
    (path: string) => {
      editorRef.send({ type: 'openFile', path, source: 'user', readOnly: isReadOnly || undefined });
    },
    [editorRef, isReadOnly],
  );
  const openPanel = workspace?.openPanel;
  const startNewFile = useCallback(() => {
    requestWorkbenchNewFile(editorRef, { parentPath: folderOf(shownPanel ? panelFilePath(shownPanel) : undefined) });
    openPanel?.('files');
  }, [editorRef, openPanel, shownPanel]);

  const isEmpty = api !== undefined && isLayoutReady && filePanels.length === 0 && !hasOpenFiles && !isOpening;
  return { filePanels, shownPanel, shownTitle, openFile, startNewFile, isEmpty };
}

/**
 * The phone Editor: one file at a time under the pane's header (Mobile UI Policy, Rule 6a). The title pill names the
 * shown file and pushes the Open files page; ⋯ pushes the file's actions. The workbench dock stays mounted under it,
 * projected to the shown file, with no tab strip, split, utility tab or launcher (`WorkbenchDockview`). With no file
 * open it opens the project's main file, as the desktop Editor shortcut does.
 */
export function ChatEditorLayout({
  className,
  isExpanded = true,
  setIsExpanded,
  profile = 'editor',
}: {
  readonly className?: ClassValue;
  /** The workbench's profile: a shared page's Editor shows its files read-only and starts none. */
  readonly profile?: WorkbenchProfile;
  readonly isExpanded?: boolean;
  readonly setIsExpanded?: (value: boolean | ((current: boolean) => boolean)) => void;
}): React.JSX.Element {
  const toggleEditor = (): void => {
    setIsExpanded?.((current) => !current);
  };

  const { formattedKeyCombination: formattedEditorKeyCombination } = useKeybinding(keyCombinationEditor, toggleEditor);
  const isMobile = useIsMobile();
  const [api, setApi] = useState<DockviewApi>();
  const { filePanels, shownPanel, shownTitle, openFile, startNewFile, isEmpty } = usePhoneEditor(
    api,
    isMobile,
    profile === 'shared',
  );
  const [isOpenFilesShown, setIsOpenFilesShown] = useState(false);
  const [isFilePickerShown, setIsFilePickerShown] = useState(false);
  const shownPath = shownPanel ? panelFilePath(shownPanel) : undefined;
  /* A read-only file leads with the lock, in the pill and in its Open files row, and says why in the row. */
  const labels = useEditorFileLabels(filePanels.map((panel) => panelFilePath(panel) ?? ''));
  const getReadOnlyLabel = useCallback(
    (panel: IDockviewPanel): string | undefined => {
      const label = labels[filePanels.indexOf(panel)];
      if (label?.readOnly === true) {
        return label.description;
      }
      return isPanelReadOnly(panel) ? 'Read-only' : undefined;
    },
    [filePanels, labels],
  );
  const shownReadOnlyLabel = shownPanel ? getReadOnlyLabel(shownPanel) : undefined;

  const handleOpenFilesAction = useCallback(
    (value: string) => {
      if (value === openFileAction) {
        setIsFilePickerShown(true);
      } else if (value === newFileAction) {
        startNewFile();
      } else if (value === closeAllAction && api) {
        closeAllFilePanels(api);
      }
    },
    [api, startNewFile],
  );

  const titleControl =
    isMobile && shownPanel && api ? (
      <DockviewOpenFilesComboBox
        panels={filePanels}
        shownPanel={shownPanel}
        getIcon={getWorkbenchTabIcon}
        actions={profile === 'shared' ? sharedOpenFilesActions : openFilesActions}
        isActionKeptOpen={isOpenFileActionKeptOpen}
        getReadOnlyLabel={getReadOnlyLabel}
        isOpen={isOpenFilesShown}
        onOpenChange={setIsOpenFilesShown}
        onAction={handleOpenFilesAction}
      >
        <TitleCapsule
          title={shownTitle ?? shownPanel.id}
          aria-description={shownReadOnlyLabel === undefined ? 'Switch file' : `${shownReadOnlyLabel}. Switch file`}
          leading={
            shownReadOnlyLabel === undefined ? (
              <DockviewTabIcon title={shownTitle ?? shownPanel.id} icon={getWorkbenchTabIcon(shownPanel)} />
            ) : (
              <ReadOnlyGlyph className='size-4 text-muted-foreground' />
            )
          }
        />
      </DockviewOpenFilesComboBox>
    ) : undefined;

  return (
    <FloatingPanel isOpen={isExpanded} side='right' onOpenChange={setIsExpanded}>
      <FloatingPanelContent>
        <PaneHeaderSlots>
          {isMobile && shownPanel && api ? (
            <EditorFileHeader
              panel={shownPanel}
              containerApi={api}
              hasOtherFiles={filePanels.length > 1}
              titleControl={titleControl}
              closeShortcut={formattedEditorKeyCombination}
            />
          ) : (
            <PaneHeader title='Editor' closeShortcut={formattedEditorKeyCombination} className='md:hidden' />
          )}
          <div className={cn('relative h-full min-h-0', className)}>
            <WorkbenchDockview profile={profile} onApiChange={setApi} />
            {isMobile && isEmpty ? (
              <PanelEmptyState icon={FileCode} title='No file open' className='absolute inset-0 bg-background'>
                <Button
                  type='button'
                  variant='outline'
                  onClick={() => {
                    setIsFilePickerShown(true);
                  }}
                >
                  <FolderOpen aria-hidden />
                  Open file
                </Button>
              </PanelEmptyState>
            ) : null}
          </div>
          {isMobile ? (
            <FileSelector
              isOpen={isFilePickerShown}
              selectedFile={shownPath}
              title='Open file'
              description='Choose a file to open in the Editor.'
              onOpenChange={setIsFilePickerShown}
              onSelect={(path) => {
                openFile(path);
                setIsOpenFilesShown(false);
              }}
            />
          ) : null}
        </PaneHeaderSlots>
      </FloatingPanelContent>
    </FloatingPanel>
  );
}
