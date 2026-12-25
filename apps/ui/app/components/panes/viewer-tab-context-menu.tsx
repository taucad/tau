import { useCallback } from 'react';
import type { DockviewApi, IDockviewPanelHeaderProps } from 'dockview-react';
import { Columns2, Copy, FileCode, FolderTree, Plus, Printer, Rows2, XCircle } from 'lucide-react';
import { CloseIcon } from '@taucad/ui/components/close-icon';
import { ContextMenuItem, ContextMenuSeparator } from '@taucad/ui/components/context-menu';
import { DropdownMenuItem, DropdownMenuSeparator } from '@taucad/ui/components/dropdown-menu';
import { isPrinterFileName } from '#components/printer/printer-file-kind.js';
import {
  closeOtherPanels,
  closePanelsToTheRight,
  closePanelsToTheLeft,
  closeAllPanelsInGroup,
  copyPathToClipboard,
} from '#components/panes/tab-context-menu-actions.js';
import { useSelector } from '@xstate/react';
import { useProject } from '#hooks/use-project.js';
import { NativeFileManagerIcon, useRevealInFileManager } from '#hooks/use-native-file-manager.js';
import { withTabContextMenu } from '#components/panes/with-tab-context-menu.js';
import type { DockviewTabIconRenderer } from '#components/panes/dockview-tab.js';
import { useProjectWorkspace } from '#routes/w.$workspace.$project/project-workspace-context.js';
import type { WorkbenchViewId } from '@taucad/workbench';

type ViewerPanelParameters = {
  viewId: WorkbenchViewId;
  entryPath: string | undefined;
};

/** One view's actions, shared by the desktop tab context menu and the phone's view actions page. */
export type ViewerTabActions = Readonly<{
  entryPath: string | undefined;
  hasOthers: boolean;
  hasRight: boolean;
  hasLeft: boolean;
  close: () => void;
  /** Desktop: the other tabs of this group. */
  closeOthers: () => void;
  closeRight: () => void;
  closeLeft: () => void;
  /** Desktop: every tab of this group. */
  closeAll: () => void;
  /** A phone: whether the dock holds another view, in any group. */
  hasOtherViews: boolean;
  /** A phone: every other view of the dock, in every group; launchers stay. */
  closeOtherViews: () => void;
  copyPath: () => void;
  splitRight: () => void;
  splitDown: () => void;
  openInEditor: () => void;
  revealInFiles: () => void;
  revealInFileManager: ReturnType<typeof useRevealInFileManager>;
}>;

/** A dock panel that shows a view, not a launcher. */
export const isViewPanel = (panel: Readonly<{ params?: unknown }>): boolean =>
  typeof (panel.params as Partial<ViewerPanelParameters> | undefined)?.viewId === 'string';

/**
 * The actions of one viewer tab. The desktop context menu and the phone's view actions page draw them from here, so a
 * view's actions behave the same wherever they are offered; a phone omits split and the strip-order closes.
 *
 * @param options - The tab's panel API and params, the dock it is in, and where navigation goes.
 * @returns The view's actions.
 */
export function useViewerTabActions({
  api,
  params,
  containerApi,
  onNavigate,
}: Pick<IDockviewPanelHeaderProps, 'api' | 'params'> & {
  readonly containerApi?: Pick<DockviewApi, 'panels'>;
  readonly onNavigate?: (surface: 'editor' | 'files') => void;
}): ViewerTabActions {
  const { editorRef, projectRef } = useProject();
  const projectId = useSelector(projectRef, (state) => state.context.project?.id);
  const revealInFileManager = useRevealInFileManager(projectId);
  const workspace = useProjectWorkspace({ enableNoContext: true });

  const entryPath = (params as ViewerPanelParameters | undefined)?.entryPath;

  const { panels } = api.group;
  const currentIndex = panels.findIndex((panel) => panel.id === api.id);
  const hasOthers = panels.length > 1;
  const hasRight = currentIndex < panels.length - 1;
  const hasLeft = currentIndex > 0;
  const hasOtherViews = (containerApi?.panels ?? panels).some((panel) => panel.id !== api.id && isViewPanel(panel));

  const close = useCallback(() => {
    api.close();
  }, [api]);
  const closeOthers = useCallback(() => {
    closeOtherPanels(api);
  }, [api]);
  const closeRight = useCallback(() => {
    closePanelsToTheRight(api);
  }, [api]);
  const closeLeft = useCallback(() => {
    closePanelsToTheLeft(api);
  }, [api]);
  const closeAll = useCallback(() => {
    closeAllPanelsInGroup(api);
  }, [api]);
  const closeOtherViews = useCallback(() => {
    for (const panel of (containerApi?.panels ?? api.group.panels).toReversed()) {
      if (panel.id !== api.id && isViewPanel(panel)) {
        panel.api.close();
      }
    }
  }, [api, containerApi]);
  const copyPath = useCallback(() => {
    if (entryPath) {
      void copyPathToClipboard(entryPath);
    }
  }, [entryPath]);
  const splitRight = useCallback(() => {
    api.moveTo({ group: api.group, position: 'right' });
  }, [api]);
  const splitDown = useCallback(() => {
    api.moveTo({ group: api.group, position: 'bottom' });
  }, [api]);
  const openInEditor = useCallback(() => {
    if (entryPath) {
      editorRef.send({ type: 'openFile', path: entryPath, source: 'user' });
      onNavigate?.('editor');
    }
  }, [editorRef, entryPath, onNavigate]);
  const revealInFiles = useCallback(() => {
    if (entryPath) {
      if (onNavigate) {
        onNavigate('files');
      } else {
        workspace?.openPanel('files');
      }
      requestAnimationFrame(() => {
        editorRef.send({ type: 'revealFileInTree', path: entryPath });
      });
    }
  }, [editorRef, entryPath, onNavigate, workspace]);

  return {
    entryPath,
    hasOthers,
    hasRight,
    hasLeft,
    close,
    closeOthers,
    closeRight,
    closeLeft,
    closeAll,
    hasOtherViews,
    closeOtherViews,
    copyPath,
    splitRight,
    splitDown,
    openInEditor,
    revealInFiles,
    revealInFileManager,
  };
}

/**
 * A phone's view actions page (Mobile UI Policy, Rule 14): the desktop tab menu's actions, from the same hook, without
 * split or the strip-order closes. Returned as the menu's own children, not a component, so its separators part them
 * into two cards: what the view's file offers, then closing.
 *
 * @param actions - The view's actions.
 * @returns The page's items.
 */
export function viewerViewActionItems(actions: ViewerTabActions): React.JSX.Element {
  const { entryPath, revealInFileManager } = actions;
  return (
    <>
      <DropdownMenuItem disabled={!entryPath} onSelect={actions.openInEditor}>
        <FileCode aria-hidden />
        Open in Editor
      </DropdownMenuItem>
      <DropdownMenuItem disabled={!entryPath} onSelect={actions.revealInFiles}>
        <FolderTree aria-hidden />
        Reveal in Files
      </DropdownMenuItem>
      {revealInFileManager && entryPath ? (
        <DropdownMenuItem
          onSelect={() => {
            void revealInFileManager.reveal(entryPath);
          }}
        >
          <NativeFileManagerIcon icon={revealInFileManager.icon} />
          {revealInFileManager.label}
        </DropdownMenuItem>
      ) : null}
      <DropdownMenuItem disabled={!entryPath} onSelect={actions.copyPath}>
        <Copy aria-hidden />
        Copy path
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={actions.close}>
        <CloseIcon aria-hidden />
        Close view
      </DropdownMenuItem>
      <DropdownMenuItem disabled={!actions.hasOtherViews} onSelect={actions.closeOtherViews}>
        <XCircle aria-hidden />
        Close other views
      </DropdownMenuItem>
    </>
  );
}

/**
 * Context menu content for viewer tabs: the desktop strip's menu.
 *
 * Provides close operations, path copying, split controls,
 * and cross-dock navigation (open in editor, reveal in file tree).
 */
export function ViewerTabContextMenu(properties: Pick<IDockviewPanelHeaderProps, 'api' | 'params'>): React.JSX.Element {
  const actions = useViewerTabActions({ api: properties.api, params: properties.params });
  const { entryPath, hasOthers, hasRight, hasLeft, revealInFileManager } = actions;

  return (
    <>
      {/* ── Close group ── */}
      <ContextMenuItem onSelect={actions.close}>
        <CloseIcon />
        Close
      </ContextMenuItem>
      <ContextMenuItem disabled={!hasOthers} onSelect={actions.closeOthers}>
        <XCircle />
        Close Others
      </ContextMenuItem>
      <ContextMenuItem disabled={!hasRight} onSelect={actions.closeRight}>
        Close to the Right
      </ContextMenuItem>
      <ContextMenuItem disabled={!hasLeft} onSelect={actions.closeLeft}>
        Close to the Left
      </ContextMenuItem>
      <ContextMenuItem onSelect={actions.closeAll}>Close All</ContextMenuItem>

      <ContextMenuSeparator />

      {/* ── Copy path ── */}
      <ContextMenuItem disabled={!entryPath} onSelect={actions.copyPath}>
        <Copy />
        Copy Path
      </ContextMenuItem>

      <ContextMenuSeparator />

      {/* ── Split group ── */}
      <ContextMenuItem onSelect={actions.splitRight}>
        <Columns2 />
        Split Right
      </ContextMenuItem>
      <ContextMenuItem onSelect={actions.splitDown}>
        <Rows2 />
        Split Down
      </ContextMenuItem>

      <ContextMenuSeparator />

      {/* ── Navigation group ── */}
      <ContextMenuItem disabled={!entryPath} onSelect={actions.openInEditor}>
        <FileCode />
        Open in Editor
      </ContextMenuItem>
      <ContextMenuItem disabled={!entryPath} onSelect={actions.revealInFiles}>
        <FolderTree />
        Reveal in File Tree
      </ContextMenuItem>
      {revealInFileManager ? (
        <ContextMenuItem
          disabled={!entryPath}
          onSelect={() => {
            if (entryPath) {
              void revealInFileManager.reveal(entryPath);
            }
          }}
        >
          <NativeFileManagerIcon icon={revealInFileManager.icon} />
          {revealInFileManager.label}
        </ContextMenuItem>
      ) : null}
    </>
  );
}

/**
 * Viewer tab component with a right-click context menu.
 * Use as `defaultTabComponent` in the viewer Dockview.
 */
export const getViewerTabIcon: DockviewTabIconRenderer = (properties) => {
  const params = properties.params as { mode?: unknown; entryPath?: unknown } | undefined;
  if (params?.mode === 'launcher') {
    return <Plus aria-hidden className='size-3 shrink-0' />;
  }
  return typeof params?.entryPath === 'string' && isPrinterFileName(params.entryPath) ? (
    <Printer aria-hidden className='size-3 shrink-0' />
  ) : undefined;
};

export const ViewerDockviewTab = withTabContextMenu(ViewerTabContextMenu, {
  leadingIcon: 'viewer',
  getIcon: getViewerTabIcon,
});
