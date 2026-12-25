import type { EditorDocument, DocumentChange, DocumentTransaction } from '@taucad/editor-ui/lib/editor-document';
import type { EditorPaneId } from '@taucad/ui-core/types/editor-pane-id';

export type ChatEditorViewerProps = {
  /** Stable pane identity; split panes own distinct selections and scroll. */
  readonly paneId: EditorPaneId;
  readonly filePath: string;
  readonly content: string;
  readonly language: string;
  readonly onApply: (document: EditorDocument, transaction: DocumentTransaction) => DocumentChange | undefined;
  readonly onHistory: (document: EditorDocument, kind: 'undo' | 'redo') => DocumentChange | undefined;
  readonly readOnly?: boolean;
};
