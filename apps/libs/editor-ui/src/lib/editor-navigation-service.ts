import { assertRootedPath } from '@taucad/utils/path';
import type { WorkingCopyId } from '@taucad/project-core/project-id';
import type { EditorPaneId } from '@taucad/ui-core/types/editor-pane-id';

type Navigation = Readonly<{
  projectId: WorkingCopyId;
  path: string;
  paneId?: EditorPaneId;
  line: number;
  column: number;
}>;
type ViewPort = Readonly<{
  paneId: EditorPaneId;
  reveal: (line: number, column: number) => void;
  /** Opens the view's Find in file panel, focused. */
  find?: () => void;
}>;
type ViewTarget = Pick<Navigation, 'projectId' | 'path' | 'paneId'>;

const mounted = new Map<string, Set<ViewPort>>();
const pending = new Map<string, Navigation>();
const keyOf = (projectId: WorkingCopyId, path: string): string => `${projectId}\u0000${assertRootedPath(path)}`;

/** Queue a rooted jump until the requested source view has mounted. */
export function requestEditorNavigation(navigation: Navigation): void {
  const key = keyOf(navigation.projectId, navigation.path);
  const views = mounted.get(key);
  const target = [...(views ?? [])].find((view) => view.paneId === navigation.paneId) ?? [...(views ?? [])][0];
  pending.set(key, navigation);
  if (target) {
    deliver(key, navigation, target);
  }
}

/**
 * Reveal in a view, keeping the jump queued until that view survives a frame. A view torn down sooner, such as
 * by an effect replay, never laid out the scroll, so its replacement for the same pane reveals it again.
 */
function deliver(key: string, navigation: Navigation, view: ViewPort): void {
  view.reveal(navigation.line, navigation.column);
  requestAnimationFrame(() => {
    if (pending.get(key) === navigation && mounted.get(key)?.has(view)) {
      pending.delete(key);
    }
  });
}

/** Register a visible source view; its teardown removes the navigation handle. */
export function registerEditorView(input: {
  projectId: WorkingCopyId;
  path: string;
  paneId: EditorPaneId;
  reveal: ViewPort['reveal'];
  find?: ViewPort['find'];
}): () => void {
  const key = keyOf(input.projectId, input.path);
  const views = mounted.get(key) ?? new Set<ViewPort>();
  const view: ViewPort = { paneId: input.paneId, reveal: input.reveal, ...(input.find ? { find: input.find } : {}) };
  views.add(view);
  mounted.set(key, views);
  const queued = pending.get(key);
  if (queued && (!queued.paneId || queued.paneId === input.paneId)) {
    deliver(key, queued, view);
  }
  return () => {
    views.delete(view);
    if (views.size === 0) {
      mounted.delete(key);
    }
  };
}

/** The mounted view of a file that can find in it: the named pane's, else the file's first. */
const findTarget = (target: ViewTarget): ViewPort | undefined => {
  let key: string;
  try {
    key = keyOf(target.projectId, target.path);
  } catch {
    // A path no source view could have registered under (a virtual declaration, an absolute path) has none.
    return undefined;
  }
  const views = [...(mounted.get(key) ?? [])].filter((view) => view.find);
  return views.find((view) => view.paneId === target.paneId) ?? views[0];
};

/**
 * Whether a mounted source view of the file can find in it (a code view can; an image or a model viewer cannot).
 *
 * @param target - The project, the file's rooted path and, optionally, the pane showing it.
 * @returns `true` when {@link openEditorFind} would open a Find in file panel.
 */
export function canOpenEditorFind(target: ViewTarget): boolean {
  return findTarget(target) !== undefined;
}

/**
 * Open Find in file in a mounted source view of the file, the same panel its keyboard shortcut opens.
 *
 * @param target - The project, the file's rooted path and, optionally, the pane showing it.
 */
export function openEditorFind(target: ViewTarget): void {
  findTarget(target)?.find?.();
}

/** Discard pending jumps when a project provider exits. */
export function clearEditorNavigation(projectId: WorkingCopyId): void {
  for (const key of pending.keys()) {
    if (key.startsWith(`${projectId}\u0000`)) {
      pending.delete(key);
    }
  }
}
