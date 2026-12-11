import type { IDockviewPanelHeaderProps } from 'dockview-react';
import { Box, Columns2, Copy, FolderTree, Rows2, XCircle } from 'lucide-react';
import { CloseIcon } from '@taucad/ui/components/close-icon';
import { ContextMenuItem, ContextMenuSeparator } from '@taucad/ui/components/context-menu';
import { NativeFileManagerIcon } from '#hooks/use-native-file-manager.js';
import { panelFilePath } from '#components/panes/tab-context-menu-actions.js';
import { useFileTabActions } from '#components/panes/use-file-tab-actions.js';
import { withTabContextMenu } from '#components/panes/with-tab-context-menu.js';

/**
 * Shared context menu content for workbench tabs.
 *
 * Every tab gets close, path, and split operations. File tabs also get
 * file-specific navigation actions. The actions are the phone Editor's ⋯ actions too (`useFileTabActions`).
 */
export function WorkbenchTabContextMenu(properties: IDockviewPanelHeaderProps): React.JSX.Element {
  const { api, containerApi } = properties;
  const filePath = panelFilePath(properties);
  const {
    hasOthers,
    hasRight,
    hasLeft,
    close: handleClose,
    closeOthers: handleCloseOthers,
    closeRight: handleCloseRight,
    closeLeft: handleCloseLeft,
    closeAll: handleCloseAll,
    copyPath: handleCopyPath,
    splitRight: handleSplitRight,
    splitDown: handleSplitDown,
    openInViewer: handleOpenInViewer,
    revealInFiles: handleRevealInFileTree,
    revealInFileManager,
  } = useFileTabActions({ api, containerApi, filePath });

  return (
    <>
      {/* ── Close group ── */}
      <ContextMenuItem onSelect={handleClose}>
        <CloseIcon />
        Close
      </ContextMenuItem>
      <ContextMenuItem disabled={!hasOthers} onSelect={handleCloseOthers}>
        <XCircle />
        Close Others
      </ContextMenuItem>
      <ContextMenuItem disabled={!hasRight} onSelect={handleCloseRight}>
        Close to the Right
      </ContextMenuItem>
      <ContextMenuItem disabled={!hasLeft} onSelect={handleCloseLeft}>
        Close to the Left
      </ContextMenuItem>
      <ContextMenuItem onSelect={handleCloseAll}>Close All</ContextMenuItem>

      <ContextMenuSeparator />

      {/* ── Copy path ── */}
      <ContextMenuItem disabled={!filePath} onSelect={handleCopyPath}>
        <Copy />
        Copy Path
      </ContextMenuItem>

      <ContextMenuSeparator />

      {/* ── Split group ── */}
      <ContextMenuItem onSelect={handleSplitRight}>
        <Columns2 />
        Split Right
      </ContextMenuItem>
      <ContextMenuItem onSelect={handleSplitDown}>
        <Rows2 />
        Split Down
      </ContextMenuItem>

      {filePath ? (
        <>
          <ContextMenuSeparator />

          {/* ── File navigation group ── */}
          <ContextMenuItem onSelect={handleOpenInViewer}>
            <Box />
            Open in Viewer
          </ContextMenuItem>
          <ContextMenuItem onSelect={handleRevealInFileTree}>
            <FolderTree />
            Reveal in File Tree
          </ContextMenuItem>
          {revealInFileManager ? (
            <ContextMenuItem
              onSelect={() => {
                void revealInFileManager.reveal(filePath);
              }}
            >
              <NativeFileManagerIcon icon={revealInFileManager.icon} />
              {revealInFileManager.label}
            </ContextMenuItem>
          ) : null}
        </>
      ) : null}
    </>
  );
}

/**
 * Editor tab component with a right-click context menu.
 * Use as `defaultTabComponent` in the editor Dockview.
 */
export const EditorDockviewTab = withTabContextMenu(WorkbenchTabContextMenu);
