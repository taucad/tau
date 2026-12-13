// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { KeyboardProvider } from '@taucad/ui/components/keyboard';
import { TooltipProvider } from '@taucad/ui/components/tooltip';

/* The Files and Editor panels name their Close after the panel, as their tooltips do (I6, D4). */

vi.mock('#hooks/use-project-availability.js', () => ({
  useProjectAvailability: () => 'ready',
  useModelAvailability: () => 'ready',
  useLargeObjectPending: () => false,
}));
vi.mock('#routes/w.$workspace.$project/chat-editor-file-tree.js', async () => {
  const { PaneHeader } = await import('#components/ui/floating-panel.js');
  return {
    ChatEditorFileTree: ({ closeShortcut }: { readonly closeShortcut?: string }) => (
      <PaneHeader title='Files' closeShortcut={closeShortcut} />
    ),
  };
});
vi.mock('#routes/w.$workspace.$project/chat-workbench-dockview.js', () => ({
  WorkbenchDockview: () => null,
  getWorkbenchTabIcon: () => undefined,
  workbenchFilePanels: () => [],
}));
/* The Editor reads the project's open files and main file to open it when nothing is; none here. */
vi.mock('#hooks/use-project.js', async () => {
  const { createActor, createMachine } = await import('xstate');
  const editorRef = createActor(createMachine({ context: { openFiles: [] } })).start();
  return { useProject: () => ({ editorRef, mainEntryPath: '' }) };
});

const { ChatFileTree } = await import('#routes/w.$workspace.$project/chat-file-tree.js');
const { ChatEditorLayout } = await import('#routes/w.$workspace.$project/chat-editor-layout.js');

const renderPanel = (panel: React.ReactNode): void => {
  render(
    <KeyboardProvider>
      <TooltipProvider>{panel}</TooltipProvider>
    </KeyboardProvider>,
  );
};

describe('named panel Close', () => {
  it('should name the Files Close after Files', () => {
    renderPanel(<ChatFileTree />);

    expect(screen.getByRole('button', { name: 'Close Files' })).toBeInTheDocument();
  });

  it('should name the Editor Close after Editor', () => {
    renderPanel(<ChatEditorLayout />);

    expect(screen.getByRole('button', { name: 'Close Editor' })).toBeInTheDocument();
  });
});
