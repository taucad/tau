import { useCallback, useMemo } from 'react';
import type { DockviewApi, DockviewPanelApi } from 'dockview-react';
import { useSelector } from '@xstate/react';
import { useProject } from '#hooks/use-project.js';
import { useRevealInFileManager } from '#hooks/use-native-file-manager.js';
import { useProjectWorkspace } from '#routes/w.$workspace.$project/project-workspace-context.js';
import {
  closeAllFilePanels,
  closeAllPanelsInGroup,
  closeOtherFilePanels,
  closeOtherPanels,
  closePanelsToTheLeft,
  closePanelsToTheRight,
  copyPathToClipboard,
} from '#components/panes/tab-context-menu-actions.js';

/** Where Reveal in Files shows the file: the file pane's own Files sidecar (desktop), or the Files pane (a phone). */
export type FileRevealTarget = 'sidecar' | 'files-pane';

/** One workbench tab's actions, shared by the desktop tab context menu and the phone Editor's ⋯ page. */
export type FileTabActions = Readonly<{
  filePath: string | undefined;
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
  /** A phone: every other file of the dock, in every group; tabs that show no file stay. */
  closeOtherFiles: () => void;
  /** A phone: every file of the dock, in every group; tabs that show no file stay. */
  closeAllFiles: () => void;
  copyPath: () => void;
  splitRight: () => void;
  splitDown: () => void;
  openInViewer: () => void;
  revealInFiles: () => void;
  revealInFileManager: ReturnType<typeof useRevealInFileManager>;
}>;

/**
 * The actions of one workbench tab. The desktop context menu and the phone Editor's ⋯ draw them from here, so a file's
 * actions behave the same wherever they are offered; a phone omits split and close to the left or right.
 *
 * @param options - The tab's panel API, the dock it is in, the file it shows and where Reveal in Files shows it.
 * @returns The tab's actions.
 */
export function useFileTabActions({
  api,
  containerApi,
  filePath,
  revealTarget = 'sidecar',
}: {
  readonly api: DockviewPanelApi;
  readonly containerApi: Pick<DockviewApi, 'panels'>;
  readonly filePath: string | undefined;
  readonly revealTarget?: FileRevealTarget;
}): FileTabActions {
  const { editorRef, projectRef } = useProject();
  const workspace = useProjectWorkspace({ enableNoContext: true });
  const projectId = useSelector(projectRef, (state) => state.context.project?.id);
  const revealInFileManager = useRevealInFileManager(projectId);

  const { hasOthers, hasRight, hasLeft } = useMemo(() => {
    const { panels } = api.group;
    const currentIndex = panels.findIndex((panel) => panel.id === api.id);
    return {
      hasOthers: panels.length > 1,
      hasRight: currentIndex < panels.length - 1,
      hasLeft: currentIndex > 0,
    };
  }, [api]);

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
  const closeOtherFiles = useCallback(() => {
    closeOtherFilePanels(api, containerApi);
  }, [api, containerApi]);
  const closeAllFiles = useCallback(() => {
    closeAllFilePanels(containerApi);
  }, [containerApi]);
  const copyPath = useCallback(() => {
    if (filePath) {
      void copyPathToClipboard(filePath);
    }
  }, [filePath]);
  const splitRight = useCallback(() => {
    api.moveTo({ group: api.group, position: 'right' });
  }, [api]);
  const splitDown = useCallback(() => {
    api.moveTo({ group: api.group, position: 'bottom' });
  }, [api]);
  const openInViewer = useCallback(() => {
    if (filePath) {
      projectRef.send({ type: 'openInViewer', entryPath: filePath });
    }
  }, [projectRef, filePath]);
  const openPanel = workspace?.openPanel;
  const revealInFiles = useCallback(() => {
    if (!filePath) {
      return;
    }
    if (revealTarget === 'files-pane') {
      // The Files pane takes a reveal no pane heard as it mounts (`workbench-reveal.ts`).
      editorRef.send({ type: 'revealFileInTree', path: filePath });
      openPanel?.('files');
      return;
    }
    api.updateParameters({ filesOpen: true });
    api.setActive();
    requestAnimationFrame(() => {
      editorRef.send({ type: 'revealFileInTree', path: filePath });
    });
  }, [api, editorRef, filePath, openPanel, revealTarget]);

  return {
    filePath,
    hasOthers,
    hasRight,
    hasLeft,
    close,
    closeOthers,
    closeRight,
    closeLeft,
    closeAll,
    closeOtherFiles,
    closeAllFiles,
    copyPath,
    splitRight,
    splitDown,
    openInViewer,
    revealInFiles,
    revealInFileManager,
  };
}
