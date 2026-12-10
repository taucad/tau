import type { ClassValue } from 'clsx';
import { FloatingPanel, FloatingPanelContent, PaneHeader } from '#components/ui/floating-panel.js';
import { useKeybinding } from '@taucad/ui/components/keyboard';
import { WorkbenchDockview } from '#routes/w.$workspace.$project/chat-workbench-dockview.js';
import { cn } from '@taucad/ui/utils/cn';
import { projectWorkspaceKeyCombinations } from '#routes/w.$workspace.$project/project-workspace-context.js';

export const keyCombinationEditor = projectWorkspaceKeyCombinations.editor;

export function ChatEditorLayout({
  className,
  isExpanded = true,
  setIsExpanded,
}: {
  readonly className?: ClassValue;
  readonly isExpanded?: boolean;
  readonly setIsExpanded?: (value: boolean | ((current: boolean) => boolean)) => void;
}): React.JSX.Element {
  const toggleEditor = (): void => {
    setIsExpanded?.((current) => !current);
  };

  const { formattedKeyCombination: formattedEditorKeyCombination } = useKeybinding(keyCombinationEditor, toggleEditor);

  return (
    <FloatingPanel isOpen={isExpanded} side='right' onOpenChange={setIsExpanded}>
      <FloatingPanelContent>
        <PaneHeader title='Editor' closeShortcut={formattedEditorKeyCombination} className='md:hidden' />
        <div className={cn('h-full', className)}>
          <WorkbenchDockview />
        </div>
      </FloatingPanelContent>
    </FloatingPanel>
  );
}
