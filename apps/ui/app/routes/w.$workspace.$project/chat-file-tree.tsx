import { useProjectAvailability } from '#hooks/use-project-availability.js';
import { ProjectWaitSkeleton } from '#routes/w.$workspace.$project/project-wait-skeleton.js';
import { memo, useCallback } from 'react';
import { FloatingPanel } from '#components/ui/floating-panel.js';
import { useKeybinding } from '@taucad/ui/components/keyboard';
import { ChatEditorFileTree } from '#routes/w.$workspace.$project/chat-editor-file-tree.js';
import { projectWorkspaceKeyCombinations } from '#routes/w.$workspace.$project/project-workspace-context.js';
import { PaneSurface } from '@taucad/workbench-panes/components/pane-surface';

const toggleFileTreeKeyCombination = projectWorkspaceKeyCombinations.files;

export const FileTreePanelBody = memo(function ({
  actionsContainer,
  className,
  isOpen = true,
  onOpenChange,
  closeShortcut,
  showTitle = false,
  onRequestOpen,
  borderless = false,
  onOpenFile,
  shouldHandleReveal,
  readOnly = false,
}: {
  readonly actionsContainer?: Element | DocumentFragment;
  readonly className?: string;
  readonly isOpen?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly closeShortcut?: string;
  readonly showTitle?: boolean;
  readonly onRequestOpen?: () => void;
  readonly borderless?: boolean;
  readonly onOpenFile?: (path: string, readOnly?: boolean) => void;
  readonly shouldHandleReveal?: () => boolean;
  readonly readOnly?: boolean;
}): React.JSX.Element {
  /* A first view (STO-25): open once the entry closure lands, every entry still to land listed as arriving (I7). */
  const availability = useProjectAvailability('tree');
  if (availability !== 'ready') {
    return <ProjectWaitSkeleton state={availability} shape='tree' label='Files' />;
  }
  return (
    <FloatingPanel isOpen={isOpen} side='right' className={className} onOpenChange={onOpenChange}>
      <PaneSurface>
        <ChatEditorFileTree
          actionsContainer={actionsContainer ?? undefined}
          closeShortcut={closeShortcut}
          showTitle={showTitle}
          borderless={borderless}
          onRequestOpen={onRequestOpen}
          onOpenFile={onOpenFile}
          shouldHandleReveal={shouldHandleReveal}
          readOnly={readOnly}
        />
      </PaneSurface>
    </FloatingPanel>
  );
});

export const ChatFileTree = memo(function (props: {
  readonly className?: string;
  readonly isExpanded?: boolean;
  readonly setIsExpanded?: (value: boolean | ((current: boolean) => boolean)) => void;
  /** A shared page browses its files without changing them; a file opens read-only in the Editor. */
  readonly isReadOnly?: boolean;
}) {
  const { className, isExpanded = true, setIsExpanded, isReadOnly = false } = props;

  const toggleFileTree = useCallback(() => {
    setIsExpanded?.((current) => !current);
  }, [setIsExpanded]);

  const { formattedKeyCombination } = useKeybinding(toggleFileTreeKeyCombination, toggleFileTree);

  return (
    <FileTreePanelBody
      className={className}
      isOpen={isExpanded}
      onOpenChange={setIsExpanded}
      showTitle
      onRequestOpen={() => {
        setIsExpanded?.(true);
      }}
      closeShortcut={formattedKeyCombination}
      readOnly={isReadOnly}
    />
  );
});
