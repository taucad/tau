import { useCallback, useMemo } from 'react';
import type { FileEntry } from '@taucad/types';
import { useFileTreeEntry, useFileTreeSelector } from '@taucad/files-ui/hooks/use-file-tree';
import { fileProvenanceLabel } from '@taucad/ui-core/lib/file-provenance-labels';
import type { FileProvenanceLabel } from '@taucad/ui-core/lib/file-provenance-labels';
import { virtualDeclarationRoot } from '@taucad/editor-ui/lib/virtual-declarations';

/**
 * How the Editor presents where a file's bytes come from: a virtual declaration is read-only with its library's name,
 * any other file reads its provenance from the file tree. One answer for the breadcrumbs, the phone title pill and its
 * Open files rows, so a read-only file shows its lock everywhere the Editor names it.
 *
 * @param path - The file's path.
 * @param entry - The file tree's entry for it, if any.
 * @returns The file's glyph, description and access.
 */
export const editorFileLabel = (path: string, entry: FileEntry | undefined): FileProvenanceLabel => {
  const declarationRoot = virtualDeclarationRoot(path);
  return declarationRoot
    ? { glyph: 'lock', description: `Read-only ${declarationRoot.label} declaration`, dimmed: false, readOnly: true }
    : fileProvenanceLabel(entry?.provenance, path);
};

const isSameLabel = (previous: FileProvenanceLabel, next: FileProvenanceLabel): boolean =>
  previous.glyph === next.glyph &&
  previous.badge === next.badge &&
  previous.breadcrumbBadge === next.breadcrumbBadge &&
  previous.description === next.description &&
  previous.dimmed === next.dimmed &&
  previous.readOnly === next.readOnly;

const isSameLabels = (previous: readonly FileProvenanceLabel[], next: readonly FileProvenanceLabel[]): boolean =>
  previous.length === next.length && previous.every((label, index) => isSameLabel(label, next[index]!));

/**
 * The Editor's labels of several files, in order, re-rendering only when one of them changes.
 *
 * @param paths - The files' paths.
 * @returns One label per path.
 */
export function useEditorFileLabels(paths: readonly string[]): readonly FileProvenanceLabel[] {
  const key = paths.join('\0');
  const stablePaths = useMemo(() => (key === '' ? [] : key.split('\0')), [key]);
  const select = useCallback(
    (tree: Map<string, FileEntry>) => stablePaths.map((path) => editorFileLabel(path, tree.get(path))),
    [stablePaths],
  );
  return useFileTreeSelector(select, isSameLabels);
}

/**
 * The Editor's label of one file.
 *
 * @param path - The file's path.
 * @returns Its label.
 */
export function useEditorFileLabel(path: string): FileProvenanceLabel {
  return editorFileLabel(path, useFileTreeEntry(path));
}
