import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  canOpenEditorFind,
  clearEditorNavigation,
  openEditorFind,
  registerEditorView,
  requestEditorNavigation,
} from '#lib/editor-navigation-service.js';
import { exampleId } from '@taucad/ids/testing';
import { editorPaneIdSchema } from '@taucad/ui-core/types/editor-pane-id';
import { workingCopyIdSchema } from '@taucad/project-core/project-id';

const projectId = exampleId(workingCopyIdSchema, 'navigation-test');
const jump = {
  projectId,
  path: 'std/sketch.kcl',
  paneId: exampleId(editorPaneIdSchema, 'pane-a'),
  line: 153,
  column: 11,
} as const;

describe('editor navigation', () => {
  let frames: Array<() => void> = [];
  const nextFrame = (): void => {
    const pending = frames;
    frames = [];
    for (const frame of pending) {
      frame();
    }
  };

  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', (callback: () => void) => frames.push(callback));
  });

  afterEach(() => {
    clearEditorNavigation(projectId);
    vi.unstubAllGlobals();
    frames = [];
  });

  it('should reveal in a view that mounts after the request', () => {
    requestEditorNavigation(jump);
    const reveal = vi.fn();
    const dispose = registerEditorView({
      projectId,
      path: jump.path,
      paneId: exampleId(editorPaneIdSchema, 'pane-a'),
      reveal,
    });
    expect(reveal).toHaveBeenCalledWith(153, 11);
    nextFrame();
    dispose();
  });

  it('should reveal again in the replacement when the first view is torn down before a frame', () => {
    requestEditorNavigation(jump);
    const discarded = vi.fn();
    registerEditorView({
      projectId,
      path: jump.path,
      paneId: exampleId(editorPaneIdSchema, 'pane-a'),
      reveal: discarded,
    })();
    const replacement = vi.fn();
    const dispose = registerEditorView({
      projectId,
      path: jump.path,
      paneId: exampleId(editorPaneIdSchema, 'pane-a'),
      reveal: replacement,
    });
    expect(discarded).toHaveBeenCalledOnce();
    expect(replacement).toHaveBeenCalledWith(153, 11);
    nextFrame();
    dispose();
  });

  it('should not reveal again once the view survived a frame', () => {
    const first = vi.fn();
    const disposeFirst = registerEditorView({
      projectId,
      path: jump.path,
      paneId: exampleId(editorPaneIdSchema, 'pane-a'),
      reveal: first,
    });
    requestEditorNavigation(jump);
    expect(first).toHaveBeenCalledOnce();
    nextFrame();
    disposeFirst();
    const later = vi.fn();
    const dispose = registerEditorView({
      projectId,
      path: jump.path,
      paneId: exampleId(editorPaneIdSchema, 'pane-a'),
      reveal: later,
    });
    expect(later).not.toHaveBeenCalled();
    dispose();
  });

  it('should open Find in file in the pane showing the file, and only where a view can find', () => {
    const target = { projectId, path: jump.path, paneId: exampleId(editorPaneIdSchema, 'pane-b') };
    expect(canOpenEditorFind(target)).toBe(false);

    const findInA = vi.fn();
    const findInB = vi.fn();
    const disposeA = registerEditorView({
      projectId,
      path: jump.path,
      paneId: exampleId(editorPaneIdSchema, 'pane-a'),
      reveal: vi.fn(),
      find: findInA,
    });
    const disposeB = registerEditorView({
      projectId,
      path: jump.path,
      paneId: exampleId(editorPaneIdSchema, 'pane-b'),
      reveal: vi.fn(),
      find: findInB,
    });

    expect(canOpenEditorFind(target)).toBe(true);
    openEditorFind(target);
    expect(findInB).toHaveBeenCalledOnce();
    expect(findInA).not.toHaveBeenCalled();

    disposeB();
    disposeA();
    expect(canOpenEditorFind(target)).toBe(false);
  });

  it('should offer no Find in file for a view without one or a path no view registers under', () => {
    const dispose = registerEditorView({
      projectId,
      path: jump.path,
      paneId: exampleId(editorPaneIdSchema, 'pane-a'),
      reveal: vi.fn(),
    });

    expect(canOpenEditorFind({ projectId, path: jump.path })).toBe(false);
    expect(canOpenEditorFind({ projectId, path: '/node_modules/three/index.d.ts' })).toBe(false);
    dispose();
  });
});
