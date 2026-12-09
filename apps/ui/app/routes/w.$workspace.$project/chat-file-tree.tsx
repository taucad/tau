import { useProjectAvailability } from '#hooks/use-project-availability.js';
import { ProjectWaitSkeleton } from '#routes/w.$workspace.$project/project-wait-skeleton.js';
import { memo, useCallback } from 'react';
import { FloatingPanel, FloatingPanelClose } from '#components/ui/floating-panel.js';
import { useKeybinding } from '@taucad/ui/components/keyboard';
import { KeyShortcut } from '@taucad/ui/components/key-shortcut';
import { ChatEditorFileTree } from '#routes/w.$workspace.$project/chat-editor-file-tree.js';
import { projectWorkspaceKeyCombinations } from '#routes/w.$workspace.$project/project-workspace-context.js';
import { PaneSurface } from '@taucad/workbench-panes/components/pane-surface';
import { CloseIcon } from '@taucad/ui/components/close-icon';

const toggleFileTreeKeyCombination = projectWorkspaceKeyCombinations.files;

export const FileTreePanelBody = memo(function ({
  actionsContainer,
  className,
  isOpen = true,
  onOpenChange,
  closeButton,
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
  readonly closeButton?: React.ReactNode;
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
          closeButton={closeButton}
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
}) {
  const { className, isExpanded = true, setIsExpanded } = props;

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
      closeButton={
        <FloatingPanelClose
          label='Close Files'
          icon={CloseIcon}
          tooltipContent={(isOpen) => (
            <div className='flex items-center gap-2'>
              {isOpen ? 'Close' : 'Open'} Files
              <KeyShortcut variant='tooltip'>{formattedKeyCombination}</KeyShortcut>
            </div>
          )}
        />
      }
    />
  );
});
