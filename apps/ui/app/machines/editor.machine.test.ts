import type { ChatId } from '@taucad/project-core/chat-id';
import { testChatId } from '#services/agent-ids.fixture.js';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { createActor, createCallbackLogic, waitFor } from 'xstate';
import type {
  WorkbenchAdapterEvent,
  WorkbenchAdapterInput,
  WorkbenchDockReady,
} from '#workbench-records/workbench-adapter.js';
import type { EditorState, EditorStateInput, OpenFile } from '@taucad/ui-core/types/editor.types';
import { defaultPanelState } from '@taucad/ui-core/constants/editor.constants';
import { workingCopyIdSchema } from '@taucad/project-core/project-id';
import { editorMachine } from '#machines/editor.machine.js';
import { fromSafeAsync } from '@taucad/ui-core/lib/xstate.lib';
import type { MachineActors } from '@taucad/ui-core/lib/xstate.lib';
import { editorPaneIdSchema } from '@taucad/ui-core/types/editor-pane-id';
import { exampleId } from '@taucad/ids/testing';
import { workbenchViewIdSchema } from '@taucad/workbench';
import { routeKeyFixture } from '#machines/route-key.fixture.js';
import type { WorkingCopyId } from '@taucad/project-core/project-id';

const testBuild = routeKeyFixture('test-build');
const dockHost = routeKeyFixture('dock-host');

// ---------------------------------------------------------------------------
// Stubs
// ---------------------------------------------------------------------------

const stubPaneIdMain = editorPaneIdSchema.parse('pane-main');
const stubPaneIdUtils = editorPaneIdSchema.parse('pane-utils');

const stubEditorState: EditorState = {
  workingCopyId: workingCopyIdSchema.parse('wc_testbuild000000000000'),
  openFiles: [
    { paneId: stubPaneIdMain, path: 'src/main.ts', name: 'main.ts', lastAccessedAt: 1000 },
    { paneId: stubPaneIdUtils, path: 'src/utils.ts', name: 'utils.ts', lastAccessedAt: 2000 },
  ],
  activePaneId: stubPaneIdMain,
  focusedChatId: testChatId('chat-1'),
  panelState: defaultPanelState,
  fileSidebars: {},
  graphicsBackendPreferences: {},
  updatedAt: Date.now(),
};

function selectActivePath(context: {
  openFiles: ReadonlyArray<{ paneId: string; path: string }>;
  activePaneId: string | undefined;
}): string | undefined {
  if (context.activePaneId === undefined) {
    return undefined;
  }
  return context.openFiles.find((f) => f.paneId === context.activePaneId)?.path;
}

// ---------------------------------------------------------------------------
// Factory helpers
// ---------------------------------------------------------------------------

type EnsureFocusedChatInput = {
  projectId: WorkingCopyId;
  requestedChatId: ChatId | undefined;
  persistedChatId: ChatId | undefined;
};
type EnsureFocusedChatResult =
  | { type: 'focusedChatEnsured'; focusedChatId: ChatId }
  | { type: 'focusedChatDeferred'; focusedChatId?: undefined };

/**
 * Default `ensureFocusedChatActor` behaviour used by the test factory:
 * passes the candidate through when defined, otherwise auto-creates a
 * stable test id. Tests that exercise the ensure path explicitly should
 * override via `ensureResult`.
 */
const defaultEnsureFocusedChat = async (input: EnsureFocusedChatInput): Promise<EnsureFocusedChatResult> => ({
  type: 'focusedChatEnsured',
  focusedChatId: input.requestedChatId ?? input.persistedChatId ?? testChatId('chat-default'),
});

function createTestActor(options?: {
  loadResult?: EditorState | undefined | (() => Promise<EditorState | undefined>);
  saveResult?: () => Promise<void>;
  ensureResult?: (input: EnsureFocusedChatInput) => Promise<EnsureFocusedChatResult>;
  projectId?: WorkingCopyId;
  requestedChatId?: ChatId;
}) {
  const loadResult = options?.loadResult;
  const loadFunction = typeof loadResult === 'function' ? loadResult : async () => loadResult;
  const ensureFunction = options?.ensureResult ?? defaultEnsureFocusedChat;

  const baseActors = {
    loadEditorStateActor: fromSafeAsync(async () => {
      const state = await loadFunction();
      return { type: 'editorStateRetrieved', state };
    }),
    ensureFocusedChatActor: fromSafeAsync(async ({ input }) => ensureFunction(input)),
  } satisfies Partial<MachineActors<typeof editorMachine>>;
  const { saveResult } = options ?? {};
  const savingActors = {
    ...baseActors,
    saveEditorStateActor: fromSafeAsync(async () => {
      await saveResult?.();
    }),
  } satisfies Partial<MachineActors<typeof editorMachine>>;
  const machine = editorMachine.provide({ actors: saveResult === undefined ? baseActors : savingActors });

  return createActor(machine, {
    input: { projectId: options?.projectId ?? testBuild, requestedChatId: options?.requestedChatId },
  });
}

async function startAndLoad(options?: Parameters<typeof createTestActor>[0]) {
  const actor = createTestActor(options);
  actor.start();
  actor.send({ type: 'load' });
  await waitFor(actor, (s) => s.matches({ ready: {} }));
  return actor;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('editorMachine', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('hydrates and edits device widths, backend preferences, and exact Restore payload without portable state', async () => {
    const previousLayout: EditorState['previousLayout'] = {
      layout: {
        version: 1,
        lanes: { chat: true, workbench: true },
        viewer: { kind: 'group', tabs: [] },
        workbench: { kind: 'group', tabs: [] },
      },
      views: {},
    };
    const actor = await startAndLoad({
      loadResult: {
        ...stubEditorState,
        fileSidebars: { 'src/main.ts': 280 },
        graphicsBackendPreferences: { 'v-main': 'webgpu' },
        previousLayout,
      },
    });
    expect(actor.getSnapshot().context.fileSidebars['src/main.ts']).toBe(280);
    expect(actor.getSnapshot().context.graphicsBackendPreferences['v-main']).toBe('webgpu');
    expect(actor.getSnapshot().context.previousLayout).toEqual(previousLayout);
    actor.send({ type: 'setFileSidebarWidth', path: 'src/main.ts', width: 320 });
    actor.send({
      type: 'setGraphicsBackendPreference',
      viewId: exampleId(workbenchViewIdSchema, 'v-main'),
      preference: 'webgl',
    });
    actor.send({ type: 'renameFile', oldPath: 'src/main.ts', newPath: 'src/renamed.ts' });
    expect(actor.getSnapshot().context.fileSidebars).toEqual({ 'src/renamed.ts': 320 });
    expect(actor.getSnapshot().context.graphicsBackendPreferences).toEqual({ 'v-main': 'webgl' });
    expect(actor.getSnapshot().context.previousLayout).toEqual(previousLayout);
    actor.stop();
  });

  // =========================================================================
  // State: idle
  // =========================================================================
  describe('idle', () => {
    it('should start in idle state', () => {
      const actor = createTestActor();
      actor.start();
      expect(actor.getSnapshot().value).toBe('idle');
      actor.stop();
    });

    it('should transition to loading on load event', () => {
      const actor = createTestActor({
        // oxlint-disable-next-line no-empty-function, typescript-eslint/promise-function-async -- mock never-resolving promise
        loadResult: () => new Promise(() => {}),
      });
      actor.start();
      actor.send({ type: 'load' });
      expect(actor.getSnapshot().matches({ loading: 'hydrating' })).toBe(true);
      actor.stop();
    });
  });

  // =========================================================================
  // State: loading
  // =========================================================================
  describe('loading', () => {
    it('should transition to ready after successful load', async () => {
      const actor = await startAndLoad({ loadResult: stubEditorState });
      expect(actor.getSnapshot().matches({ ready: {} })).toBe(true);
      actor.stop();
    });

    it('should set loaded state in context', async () => {
      const actor = await startAndLoad({ loadResult: stubEditorState });
      const { context } = actor.getSnapshot();
      expect(context.openFiles).toEqual(stubEditorState.openFiles);
      expect(selectActivePath(context)).toBe('src/main.ts');
      expect(context.activePaneId).toBe(stubPaneIdMain);
      expect(context.panelState).toEqual(defaultPanelState);
      actor.stop();
    });

    it('should repair and deduplicate legacy slash-prefixed persisted tabs', async () => {
      const actor = await startAndLoad({
        loadResult: {
          ...stubEditorState,
          openFiles: [
            {
              paneId: editorPaneIdSchema.parse('pane-relative'),
              path: 'main.ts',
              name: 'main.ts',
              lastAccessedAt: 1000,
            },
            {
              paneId: editorPaneIdSchema.parse('pane-legacy'),
              path: '/main.ts',
              name: 'main.ts',
              lastAccessedAt: 2000,
            },
          ],
          activePaneId: editorPaneIdSchema.parse('pane-legacy'),
        },
      });

      expect(actor.getSnapshot().context.openFiles).toEqual([
        expect.objectContaining({ paneId: editorPaneIdSchema.parse('pane-legacy'), path: 'main.ts' }),
      ]);
      expect(actor.getSnapshot().context.activePaneId).toBe('pane-legacy');
      actor.stop();
    });

    it('should drop library declaration tabs a previous session persisted', async () => {
      const actor = await startAndLoad({
        loadResult: {
          ...stubEditorState,
          openFiles: [
            { paneId: editorPaneIdSchema.parse('pane-main'), path: 'main.ts', name: 'main.ts', lastAccessedAt: 1000 },
            {
              paneId: editorPaneIdSchema.parse('pane-lib'),
              path: '__kcl_std__/sketch.kcl',
              name: 'sketch.kcl',
              lastAccessedAt: 2000,
            },
          ],
          activePaneId: editorPaneIdSchema.parse('pane-lib'),
        },
      });

      expect(actor.getSnapshot().context.openFiles.map((file) => file.path)).toEqual(['main.ts']);
      expect(actor.getSnapshot().context.activePaneId).toBeUndefined();
      actor.stop();
    });

    it('should open a library declaration read-only without persisting its tab', async () => {
      vi.useFakeTimers();
      try {
        const saved: Array<Omit<EditorStateInput, 'workingCopyId'>> = [];
        const actors = {
          loadEditorStateActor: fromSafeAsync(
            async (): Promise<{ type: 'editorStateRetrieved'; state: EditorState | undefined }> => ({
              type: 'editorStateRetrieved',
              state: undefined,
            }),
          ),
          ensureFocusedChatActor: fromSafeAsync(async ({ input }) => defaultEnsureFocusedChat(input)),
          saveEditorStateActor: fromSafeAsync(async ({ input }) => {
            saved.push(input.editorState);
          }),
        } satisfies Partial<MachineActors<typeof editorMachine>>;
        const actor = createActor(editorMachine.provide({ actors }), {
          input: { projectId: testBuild, requestedChatId: undefined },
        });
        actor.start();
        actor.send({ type: 'load' });
        await waitFor(actor, (state) => state.matches({ ready: {} }));

        actor.send({ type: 'openFile', path: 'main.ts', source: 'user' });
        actor.send({ type: 'openFile', path: '__kcl_std__/sketch.kcl', source: 'user', readOnly: true });
        expect(actor.getSnapshot().context.openFiles.find((file) => file.path === '__kcl_std__/sketch.kcl')).toEqual(
          expect.objectContaining({ readOnly: true }),
        );
        await vi.advanceTimersByTimeAsync(500);
        await waitFor(actor, (state) => state.matches({ ready: { storing: 'idle' } }));

        const last = saved.at(-1);
        expect(last?.openFiles.map((file) => file.path)).toEqual(['main.ts']);
        expect(last?.activePaneId).toBeUndefined();
        actor.stop();
      } finally {
        vi.useRealTimers();
      }
    });

    it('should handle load with undefined state', async () => {
      const actor = await startAndLoad({ loadResult: undefined });
      const { context } = actor.getSnapshot();
      expect(context.openFiles).toEqual([]);
      expect(context.activePaneId).toBeUndefined();
      expect(selectActivePath(context)).toBeUndefined();
      expect(context.panelState).toEqual(defaultPanelState);
      actor.stop();
    });

    it('should transition to ready even on load error (graceful degradation)', async () => {
      const actor = createTestActor({
        loadResult: async () => {
          throw new Error('load failed');
        },
      });
      actor.start();
      actor.send({ type: 'load' });
      await waitFor(actor, (s) => s.matches({ ready: {} }));
      expect(actor.getSnapshot().matches({ ready: {} })).toBe(true);
      actor.stop();
    });
  });

  // =========================================================================
  // State: ready – file operations
  // =========================================================================
  describe('ready – file operations', () => {
    it('should open a new file', async () => {
      const actor = await startAndLoad({ loadResult: undefined });
      actor.send({ type: 'openFile', path: 'src/new.ts', source: 'user' });
      const { context } = actor.getSnapshot();
      expect(context.openFiles).toHaveLength(1);
      expect(context.openFiles[0]).toMatchObject({ path: 'src/new.ts', name: 'new.ts' });
      expect(context.openFiles[0]!.lastAccessedAt).toBeGreaterThan(0);
      actor.stop();
    });

    it('should set active file on open', async () => {
      const actor = await startAndLoad({ loadResult: undefined });
      actor.send({ type: 'openFile', path: 'src/new.ts', source: 'user' });
      expect(selectActivePath(actor.getSnapshot().context)).toBe('src/new.ts');
      actor.stop();
    });

    it('should close a file and update active file', async () => {
      const actor = await startAndLoad({ loadResult: stubEditorState });
      expect(actor.getSnapshot().context.openFiles).toHaveLength(2);

      actor.send({ type: 'closeFile', path: 'src/main.ts' });
      const { context } = actor.getSnapshot();
      expect(context.openFiles).toHaveLength(1);
      expect(selectActivePath(context)).toBe('src/utils.ts');
      actor.stop();
    });

    it('should close all files', async () => {
      const actor = await startAndLoad({ loadResult: stubEditorState });
      actor.send({ type: 'closeAll' });
      const { context } = actor.getSnapshot();
      expect(context.openFiles).toHaveLength(0);
      expect(context.activePaneId).toBeUndefined();
      actor.stop();
    });

    it('should rename a file in openFiles while preserving the tab identity', async () => {
      const actor = await startAndLoad({ loadResult: stubEditorState });
      const paneIdBefore = actor.getSnapshot().context.activePaneId;
      actor.send({ type: 'renameFile', oldPath: 'src/main.ts', newPath: 'src/index.ts' });
      const { context } = actor.getSnapshot();
      const renamed = context.openFiles.find((f) => f.path === 'src/index.ts');
      expect(renamed).toBeDefined();
      expect(renamed!.name).toBe('index.ts');
      expect(renamed!.paneId).toBe(paneIdBefore);
      expect(context.activePaneId).toBe(paneIdBefore);
      expect(selectActivePath(context)).toBe('src/index.ts');
      actor.stop();
    });

    it('should emit fileOpened event', async () => {
      const actor = await startAndLoad({ loadResult: undefined });
      const emitted: unknown[] = [];
      actor.on('fileOpened', (event) => emitted.push(event));

      actor.send({ type: 'openFile', path: 'src/test.ts', source: 'user' });
      expect(emitted).toHaveLength(1);
      expect(emitted[0]).toMatchObject({ type: 'fileOpened', path: 'src/test.ts' });
      actor.stop();
    });

    it('should emit model component reveal requests', async () => {
      const actor = await startAndLoad({ loadResult: undefined });
      const emitted: unknown[] = [];
      actor.on('modelComponentRevealRequested', (event) => emitted.push(event));

      actor.send({
        type: 'revealModelComponentInExplorer',
        entryPath: 'src/main.ts',
        unitId: 'file:src/main.ts',
        componentId: 'component:housing',
      });
      expect(emitted).toEqual([
        {
          type: 'modelComponentRevealRequested',
          entryPath: 'src/main.ts',
          unitId: 'file:src/main.ts',
          componentId: 'component:housing',
        },
      ]);
      actor.stop();
    });

    it('should emit Motion reveal requests', async () => {
      const actor = await startAndLoad({ loadResult: undefined });
      const emitted: unknown[] = [];
      actor.on('motionRevealRequested', (event) => emitted.push(event));

      actor.send({
        type: 'revealModelComponentInMotion',
        entryPath: 'src/main.ts',
        unitId: 'file:src/main.ts',
        componentId: 'component:blocker-door-3',
      });
      expect(emitted).toEqual([
        {
          type: 'motionRevealRequested',
          entryPath: 'src/main.ts',
          unitId: 'file:src/main.ts',
          componentId: 'component:blocker-door-3',
        },
      ]);
      actor.stop();
    });

    it('should rewrite every nested tab in place on a directory rename, preserving tab identities', async () => {
      // Reproduces F22 / R3 — folder rename must move ALL open
      // tabs under that folder without remounting them. Identity is
      // captured via `paneId`; the test asserts both the path
      // migration and the stable paneId set.
      const nestedState: EditorState = {
        ...stubEditorState,
        openFiles: [
          { paneId: editorPaneIdSchema.parse('pane-a'), path: 'src/foo/a.ts', name: 'a.ts', lastAccessedAt: 1000 },
          {
            paneId: editorPaneIdSchema.parse('pane-b'),
            path: 'src/foo/nested/b.ts',
            name: 'b.ts',
            lastAccessedAt: 2000,
          },
          { paneId: editorPaneIdSchema.parse('pane-keep'), path: 'src/keep.ts', name: 'keep.ts', lastAccessedAt: 3000 },
        ],
        activePaneId: editorPaneIdSchema.parse('pane-b'),
      };
      const actor = await startAndLoad({ loadResult: nestedState });
      const paneIdsBefore = new Set(actor.getSnapshot().context.openFiles.map((f) => f.paneId));

      actor.send({ type: 'renameFile', oldPath: 'src/foo', newPath: 'src/bar' });

      const { context } = actor.getSnapshot();
      const byTab = new Map<string, OpenFile>(context.openFiles.map((f) => [f.paneId, f]));
      expect(byTab.get('pane-a')?.path).toBe('src/bar/a.ts');
      expect(byTab.get('pane-a')?.name).toBe('a.ts');
      expect(byTab.get('pane-b')?.path).toBe('src/bar/nested/b.ts');
      expect(byTab.get('pane-b')?.name).toBe('b.ts');
      expect(byTab.get('pane-keep')?.path).toBe('src/keep.ts');
      const paneIdsAfter = new Set(context.openFiles.map((f) => f.paneId));
      expect(paneIdsAfter).toEqual(paneIdsBefore);
      expect(context.activePaneId).toBe('pane-b');
      expect(selectActivePath(context)).toBe('src/bar/nested/b.ts');
      actor.stop();
    });

    it('should close the active tab and pick a new active tab on closeFile', async () => {
      const nestedState: EditorState = {
        ...stubEditorState,
        openFiles: [
          { paneId: editorPaneIdSchema.parse('pane-x'), path: 'a.ts', name: 'a.ts', lastAccessedAt: 1000 },
          { paneId: editorPaneIdSchema.parse('pane-y'), path: 'b.ts', name: 'b.ts', lastAccessedAt: 2000 },
        ],
        activePaneId: editorPaneIdSchema.parse('pane-x'),
      };
      const actor = await startAndLoad({ loadResult: nestedState });
      actor.send({ type: 'closeFile', path: 'a.ts' });
      const { context } = actor.getSnapshot();
      expect(context.openFiles).toHaveLength(1);
      expect(context.activePaneId).toBe('pane-y');
      actor.stop();
    });
  });

  // =========================================================================
  // State: ready – panel state
  // =========================================================================
  describe('ready – panel state', () => {
    it('should update panel state with deep merge', async () => {
      const actor = await startAndLoad({ loadResult: undefined });
      actor.send({
        type: 'setPanelState',
        panelState: {
          desktopLayout: { workbenchOpen: false, workbenchWidth: 512 },
        },
      });
      const { context } = actor.getSnapshot();
      expect(context.panelState.desktopLayout.workbenchOpen).toBe(false);
      expect(context.panelState.desktopLayout.workbenchWidth).toBe(512);
      expect(context.panelState.desktopLayout.chatOpen).toBe(true);
      actor.stop();
    });

    it('should strip obsolete global Files fields while loading persisted panel state', async () => {
      const legacyState = {
        ...stubEditorState,
        panelState: {
          ...defaultPanelState,
          desktopLayout: {
            ...defaultPanelState.desktopLayout,
            workbenchFilesOpen: true,
            workbenchFilesWidth: 312,
          },
        },
      };
      const actor = await startAndLoad({ loadResult: legacyState });

      expect(actor.getSnapshot().context.panelState.desktopLayout).toEqual(defaultPanelState.desktopLayout);
      expect(actor.getSnapshot().context.panelState.desktopLayout).not.toHaveProperty('workbenchFilesOpen');
      expect(actor.getSnapshot().context.panelState.desktopLayout).not.toHaveProperty('workbenchFilesWidth');
      actor.stop();
    });

    it('should shallow-merge kernelPaneview into panel state', async () => {
      const actor = await startAndLoad({ loadResult: undefined });
      actor.send({
        type: 'setPanelState',
        panelState: {
          kernelPaneview: { 'main.ts': { isExpanded: true, size: 200 } },
        },
      });
      expect(actor.getSnapshot().context.panelState.kernelPaneview).toEqual({
        'main.ts': { isExpanded: true, size: 200 },
      });

      actor.send({
        type: 'setPanelState',
        panelState: {
          kernelPaneview: { 'other.ts': { isExpanded: false, size: 80 } },
        },
      });
      expect(actor.getSnapshot().context.panelState.kernelPaneview).toEqual({
        'main.ts': { isExpanded: true, size: 200 },
        'other.ts': { isExpanded: false, size: 80 },
      });
      actor.stop();
    });

    it('should shallow-merge parametersPaneview into panel state', async () => {
      const actor = await startAndLoad({ loadResult: undefined });
      actor.send({
        type: 'setPanelState',
        panelState: {
          parametersPaneview: { 'index.ts': { isExpanded: true, size: 150 } },
        },
      });
      expect(actor.getSnapshot().context.panelState.parametersPaneview).toEqual({
        'index.ts': { isExpanded: true, size: 150 },
      });
      actor.stop();
    });

    it('should shallow-merge modelPaneview into panel state', async () => {
      const actor = await startAndLoad({ loadResult: undefined });
      actor.send({
        type: 'setPanelState',
        panelState: {
          modelPaneview: { 'main.ts': { isExpanded: true, size: 200 } },
        },
      });
      actor.send({
        type: 'setPanelState',
        panelState: {
          modelPaneview: { 'helper.ts': { isExpanded: false, size: 80 } },
        },
      });
      expect(actor.getSnapshot().context.panelState.modelPaneview).toEqual({
        'main.ts': { isExpanded: true, size: 200 },
        'helper.ts': { isExpanded: false, size: 80 },
      });
      expect(actor.getSnapshot().context.panelState.parametersPaneview).toEqual({});
      actor.stop();
    });

    it('should shallow-merge consolePaneview into panel state', async () => {
      const actor = await startAndLoad({ loadResult: undefined });
      actor.send({
        type: 'setPanelState',
        panelState: {
          consolePaneview: { 'main.ts': { isExpanded: true, size: 200 } },
        },
      });
      actor.send({
        type: 'setPanelState',
        panelState: {
          consolePaneview: { 'helper.ts': { isExpanded: false, size: 80 } },
        },
      });
      expect(actor.getSnapshot().context.panelState.consolePaneview).toEqual({
        'main.ts': { isExpanded: true, size: 200 },
        'helper.ts': { isExpanded: false, size: 80 },
      });
      actor.stop();
    });

    it('should preserve other panel state fields when merging paneview state', async () => {
      const actor = await startAndLoad({ loadResult: undefined });
      actor.send({
        type: 'setPanelState',
        panelState: { desktopLayout: { workbenchOpen: false } },
      });
      actor.send({
        type: 'setPanelState',
        panelState: {
          kernelPaneview: { 'main.ts': { isExpanded: true, size: 200 } },
        },
      });

      const { panelState } = actor.getSnapshot().context;
      expect(panelState.desktopLayout.workbenchOpen).toBe(false);
      expect(panelState.desktopLayout.chatOpen).toBe(true);
      expect(panelState.kernelPaneview).toEqual({
        'main.ts': { isExpanded: true, size: 200 },
      });
      expect(panelState.parametersPaneview).toEqual({});
      actor.stop();
    });
  });

  // =========================================================================
  // State: ready – storing (debounce)
  // =========================================================================
  describe('ready – storing', () => {
    it('should enter pending after file operation', async () => {
      const actor = await startAndLoad({ loadResult: undefined });
      actor.send({ type: 'openFile', path: 'src/a.ts', source: 'user' });
      expect(actor.getSnapshot().matches({ ready: { storing: 'pending' } })).toBe(true);
      actor.stop();
    });

    it('should enter pending after closeAll', async () => {
      const actor = await startAndLoad({ loadResult: stubEditorState });
      expect(actor.getSnapshot().context.openFiles).toHaveLength(2);

      actor.send({ type: 'closeAll' });
      expect(actor.getSnapshot().context.openFiles).toHaveLength(0);
      expect(actor.getSnapshot().matches({ ready: { storing: 'pending' } })).toBe(true);
      actor.stop();
    });

    it('should write after debounce elapses', async () => {
      vi.useFakeTimers();
      try {
        let writeCallCount = 0;
        const actor = await startAndLoad({
          loadResult: undefined,
          saveResult: async () => {
            writeCallCount++;
          },
        });

        actor.send({ type: 'openFile', path: 'src/a.ts', source: 'user' });
        expect(actor.getSnapshot().matches({ ready: { storing: 'pending' } })).toBe(true);

        await vi.advanceTimersByTimeAsync(500);

        const snapshot = await waitFor(actor, (s) => s.matches({ ready: { storing: 'idle' } }));
        expect(snapshot.matches({ ready: { storing: 'idle' } })).toBe(true);
        expect(writeCallCount).toBe(1);
        actor.stop();
      } finally {
        vi.useRealTimers();
      }
    });

    it('should flush on flushNow', async () => {
      vi.useFakeTimers();
      try {
        let writeCallCount = 0;
        const actor = await startAndLoad({
          loadResult: undefined,
          saveResult: async () => {
            writeCallCount++;
          },
        });

        actor.send({ type: 'openFile', path: 'src/a.ts', source: 'user' });
        expect(actor.getSnapshot().matches({ ready: { storing: 'pending' } })).toBe(true);

        actor.send({ type: 'flushNow' });
        expect(actor.getSnapshot().matches({ ready: { storing: 'writing' } })).toBe(true);

        await vi.advanceTimersByTimeAsync(0);
        await waitFor(actor, (s) => s.matches({ ready: { storing: 'idle' } }));
        expect(writeCallCount).toBe(1);
        actor.stop();
      } finally {
        vi.useRealTimers();
      }
    });

    it('should acknowledge a failed save and retry it on flushNow', async () => {
      vi.useFakeTimers();
      try {
        let writeCallCount = 0;
        const actor = await startAndLoad({
          loadResult: undefined,
          saveResult: async () => {
            writeCallCount += 1;
            if (writeCallCount === 1) {
              throw new Error('editor save failed');
            }
          },
        });

        actor.send({ type: 'openFile', path: 'src/a.ts', source: 'user' });
        await vi.advanceTimersByTimeAsync(500);
        await waitFor(actor, (state) => state.matches({ ready: { storing: 'idle' } }));
        expect(actor.getSnapshot().context.error?.message).toBe('editor save failed');

        actor.send({ type: 'flushNow' });
        await vi.advanceTimersByTimeAsync(0);
        await waitFor(actor, (state) => state.matches({ ready: { storing: 'idle' } }));
        expect(writeCallCount).toBe(2);
        expect(actor.getSnapshot().context.error).toBeUndefined();
        actor.stop();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  // =========================================================================
  // State: ready – focused chat
  // =========================================================================
  describe('ready – focused chat', () => {
    it('should set focusedChatId when setFocusedChatId is dispatched', async () => {
      const actor = await startAndLoad({ loadResult: undefined });
      actor.send({ type: 'setFocusedChatId', chatId: testChatId('chat-42') });
      expect(actor.getSnapshot().context.focusedChatId).toBe('chat-42');
      actor.stop();
    });

    it('self-heals focusedChatId=undefined at runtime via ensureFocusedChatActor', async () => {
      const actor = await startAndLoad({
        loadResult: stubEditorState,
        ensureResult: async (input) => ({
          type: 'focusedChatEnsured',
          focusedChatId: input.requestedChatId ?? input.persistedChatId ?? testChatId('chat-recovered'),
        }),
      });
      expect(actor.getSnapshot().context.focusedChatId).toBe('chat-1');

      // Simulate the last-chat-deletion path that previously left
      // focusedChatId undefined and crashed the route gate.
      actor.send({ type: 'setFocusedChatId', chatId: undefined });

      // The `always` guard on `ready.operation.idle` re-enters
      // `ensuringFocusedChat`, which immediately resolves with the
      // healing value.
      await waitFor(actor, (s) => s.context.focusedChatId !== undefined);
      expect(actor.getSnapshot().context.focusedChatId).toBe('chat-recovered');
      expect(actor.getSnapshot().matches({ ready: { operation: 'idle' } })).toBe(true);
      actor.stop();
    });

    it('should hydrate focusedChatId from loaded EditorState', async () => {
      const actor = await startAndLoad({ loadResult: stubEditorState });
      expect(actor.getSnapshot().context.focusedChatId).toBe('chat-1');
      actor.stop();
    });

    it('should persist focusedChatId via the storing region', async () => {
      vi.useFakeTimers();
      try {
        let savedFocusedChatId: string | undefined;
        const actor = await startAndLoad({
          loadResult: undefined,
          // oxlint-disable-next-line require-await -- save actor must be async
          saveResult: async () => {
            savedFocusedChatId = actor.getSnapshot().context.focusedChatId;
          },
        });

        actor.send({ type: 'setFocusedChatId', chatId: testChatId('chat-42') });
        expect(actor.getSnapshot().matches({ ready: { storing: 'pending' } })).toBe(true);

        await vi.advanceTimersByTimeAsync(500);
        await waitFor(actor, (s) => s.matches({ ready: { storing: 'idle' } }));

        expect(savedFocusedChatId).toBe('chat-42');
        actor.stop();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  // =========================================================================
  describe('ready – LRU eviction', () => {
    it('should evict least-recently-accessed tab when opening 201st file', async () => {
      const files = Array.from({ length: 200 }, (_, i) => ({
        paneId: editorPaneIdSchema.parse(`pane-${i}`),
        path: `src/file-${i}.ts`,
        name: `file-${i}.ts`,
        lastAccessedAt: i,
      }));
      const fullState: EditorState = {
        ...stubEditorState,
        openFiles: files,
        activePaneId: files.at(-1)!.paneId,
      };
      const actor = await startAndLoad({ loadResult: fullState });

      expect(actor.getSnapshot().context.openFiles).toHaveLength(200);

      actor.send({ type: 'openFile', path: 'src/new-file.ts', source: 'user' });
      const { context } = actor.getSnapshot();

      expect(context.openFiles).toHaveLength(200);
      expect(context.openFiles.find((f) => f.path === 'src/new-file.ts')).toBeDefined();
      // File-0 had lastAccessedAt=0, so it should be evicted
      expect(context.openFiles.find((f) => f.path === 'src/file-0.ts')).toBeUndefined();
      actor.stop();
    });

    it('should update lastAccessedAt when focusing an existing tab', async () => {
      const actor = await startAndLoad({ loadResult: stubEditorState });

      const beforeAccess = actor.getSnapshot().context.openFiles.find((f) => f.path === 'src/utils.ts')!.lastAccessedAt;
      actor.send({ type: 'setActiveFile', path: 'src/utils.ts' });
      const afterAccess = actor.getSnapshot().context.openFiles.find((f) => f.path === 'src/utils.ts')!.lastAccessedAt;

      expect(afterAccess).toBeGreaterThanOrEqual(beforeAccess);
      actor.stop();
    });

    it('should update lastAccessedAt when re-opening an already-open file', async () => {
      const actor = await startAndLoad({ loadResult: stubEditorState });

      const before = actor.getSnapshot().context.openFiles.find((f) => f.path === 'src/main.ts')!.lastAccessedAt;
      actor.send({ type: 'openFile', path: 'src/main.ts', source: 'user' });
      const after = actor.getSnapshot().context.openFiles.find((f) => f.path === 'src/main.ts')!.lastAccessedAt;

      expect(after).toBeGreaterThanOrEqual(before);
      actor.stop();
    });
  });
});

describe('ready – deferred model materialisation', () => {
  it('defers fileOpened until registerMaterialiseModel handler resolves', async () => {
    const actor = await startAndLoad({ loadResult: undefined });
    const opened: unknown[] = [];
    const opening: unknown[] = [];
    actor.on('fileOpened', (event) => opened.push(event));
    actor.on('fileOpening', (event) => opening.push(event));

    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });

    actor.send({
      type: 'registerMaterialiseModel',
      materialiseModel: async () => barrier,
    });

    actor.send({ type: 'openFile', path: 'src/deferred.ts', source: 'user' });

    expect(opening).toHaveLength(1);
    expect(opened).toHaveLength(0);
    expect(actor.getSnapshot().context.openFiles.some((f) => f.path === 'src/deferred.ts')).toBe(false);

    release();
    await waitFor(actor, () => opened.length > 0);
    expect(opened[0]).toMatchObject({ type: 'fileOpened', path: 'src/deferred.ts' });
    expect(actor.getSnapshot().context.openFiles.some((f) => f.path === 'src/deferred.ts')).toBe(true);
    actor.stop();
  });

  it('emits fileOpenFailed when materialise rejects', async () => {
    const actor = await startAndLoad({ loadResult: undefined });
    const failed: unknown[] = [];
    actor.on('fileOpenFailed', (event) => failed.push(event));

    actor.send({
      type: 'registerMaterialiseModel',
      materialiseModel: async () => {
        throw new Error('boom');
      },
    });

    actor.send({ type: 'openFile', path: 'src/broken.ts', source: 'user' });

    await waitFor(actor, () => failed.length > 0);
    expect(failed[0]).toMatchObject({ type: 'fileOpenFailed', path: 'src/broken.ts' });
    expect(actor.getSnapshot().context.openFiles.some((f) => f.path === 'src/broken.ts')).toBe(false);
    actor.stop();
  });

  it('opens new files synchronously when materialiseModel is not registered', async () => {
    const actor = await startAndLoad({ loadResult: undefined });
    const opened: unknown[] = [];
    actor.on('fileOpened', (event) => opened.push(event));

    actor.send({ type: 'openFile', path: 'src/sync.ts', source: 'user' });

    expect(opened).toHaveLength(1);
    expect(actor.getSnapshot().context.openFiles.some((f) => f.path === 'src/sync.ts')).toBe(true);
    actor.stop();
  });
});

// ===========================================================================
// State: loading.ensuringFocusedChat (load-time invariant)
// ===========================================================================
describe('loading.ensuringFocusedChat', () => {
  it('keeps file operations ready while chat discovery is deferred, then focuses a discovered chat', async () => {
    let isDiscovered = false;
    const actor = await startAndLoad({
      ensureResult: async () =>
        isDiscovered
          ? { type: 'focusedChatEnsured', focusedChatId: testChatId('chat_remote') }
          : { type: 'focusedChatDeferred' },
    });
    expect(actor.getSnapshot().matches({ ready: { operation: 'focusedChatDeferred' } })).toBe(true);
    expect(actor.getSnapshot().context.focusedChatId).toBeUndefined();
    actor.send({ type: 'openFile', path: 'gear.ts', source: 'user' });
    expect(actor.getSnapshot().context.openFiles.some((file) => file.path === 'gear.ts')).toBe(true);
    isDiscovered = true;
    actor.send({ type: 'retryEnsureFocusedChat' });
    await waitFor(actor, (snapshot) => snapshot.context.focusedChatId === testChatId('chat_remote'));
    actor.stop();
  });

  it('passes through a valid candidate focusedChatId from loaded state', async () => {
    const ensureCalls: EnsureFocusedChatInput[] = [];
    const actor = createTestActor({
      loadResult: stubEditorState,
      ensureResult: async (input) => {
        ensureCalls.push(input);
        return {
          type: 'focusedChatEnsured',
          focusedChatId: input.requestedChatId ?? input.persistedChatId ?? testChatId('chat-fallback'),
        };
      },
    });
    actor.start();
    actor.send({ type: 'load' });
    await waitFor(actor, (s) => s.matches({ ready: {} }));

    expect(ensureCalls).toHaveLength(1);
    expect(ensureCalls[0]).toEqual({
      projectId: testBuild,
      requestedChatId: undefined,
      persistedChatId: testChatId('chat-1'),
    });
    expect(actor.getSnapshot().context.focusedChatId).toBe('chat-1');
    expect(actor.getSnapshot().context.focusedChatError).toBeUndefined();
    actor.stop();
  });

  it('passes route-requested and persisted chat identities separately', async () => {
    const ensureCalls: EnsureFocusedChatInput[] = [];
    const actor = createTestActor({
      loadResult: stubEditorState,
      requestedChatId: testChatId('chat-requested'),
      ensureResult: async (input) => {
        ensureCalls.push(input);
        return { type: 'focusedChatEnsured', focusedChatId: input.requestedChatId! };
      },
    });
    actor.start();
    actor.send({ type: 'load' });
    await waitFor(actor, (state) => state.matches({ ready: {} }));

    expect(ensureCalls[0]).toEqual({
      projectId: testBuild,
      requestedChatId: testChatId('chat-requested'),
      persistedChatId: testChatId('chat-1'),
    });
    expect(actor.getSnapshot().context.focusedChatId).toBe('chat-requested');
    actor.stop();
  });

  it('revalidates route query changes without remounting the editor actor', async () => {
    const actor = await startAndLoad({ loadResult: stubEditorState });

    actor.send({ type: 'setRequestedChatId', chatId: testChatId('chat-2') });
    await waitFor(actor, (state) => state.context.focusedChatId === testChatId('chat-2'));
    actor.send({ type: 'setRequestedChatId', chatId: testChatId('chat-1') });
    await waitFor(actor, (state) => state.context.focusedChatId === testChatId('chat-1'));

    expect(actor.getSnapshot().context.requestedChatId).toBe('chat-1');
    actor.stop();
  });

  it('reassigns focusedChatId when ensure picks a different chat (stale candidate)', async () => {
    const actor = createTestActor({
      loadResult: stubEditorState,
      ensureResult: async () => ({ type: 'focusedChatEnsured', focusedChatId: testChatId('chat-most-recent') }),
    });
    actor.start();
    actor.send({ type: 'load' });
    await waitFor(actor, (s) => s.matches({ ready: {} }));

    expect(actor.getSnapshot().context.focusedChatId).toBe('chat-most-recent');
    actor.stop();
  });

  it('adopts a freshly-created focusedChatId for zero-chats projects', async () => {
    const actor = createTestActor({
      loadResult: { ...stubEditorState, focusedChatId: undefined },
      ensureResult: async () => ({ type: 'focusedChatEnsured', focusedChatId: testChatId('chat-newly-created') }),
    });
    actor.start();
    actor.send({ type: 'load' });
    await waitFor(actor, (s) => s.matches({ ready: {} }));

    expect(actor.getSnapshot().context.focusedChatId).toBe('chat-newly-created');
    actor.stop();
  });

  it('surfaces ensure failure via focusedChatError + parks in focusedChatUnresolved', async () => {
    const actor = createTestActor({
      loadResult: stubEditorState,
      ensureResult: async () => {
        throw new Error('ensure exploded');
      },
    });
    actor.start();
    actor.send({ type: 'load' });
    await waitFor(actor, (s) => s.matches({ ready: {} }));
    // Ensure failure on the load path lands in `ready` but with the
    // typed error surfaced and `focusedChatId` still undefined; the
    // runtime always-guard then transitions to `ensuringFocusedChat`.
    expect(actor.getSnapshot().context.focusedChatError?.message).toBe('ensure exploded');
    actor.stop();
  });

  it('persists the ensured focusedChatId via the storing region (raised event)', async () => {
    vi.useFakeTimers();
    try {
      const saves: Array<string | undefined> = [];
      const actor = createTestActor({
        loadResult: { ...stubEditorState, focusedChatId: undefined },
        ensureResult: async () => ({ type: 'focusedChatEnsured', focusedChatId: testChatId('chat-ensured') }),
        // oxlint-disable-next-line require-await -- save actor must be async
        saveResult: async () => {
          saves.push(actor.getSnapshot().context.focusedChatId);
        },
      });
      actor.start();
      actor.send({ type: 'load' });
      await waitFor(actor, (s) => s.matches({ ready: {} }));

      await vi.advanceTimersByTimeAsync(500);
      await waitFor(actor, (s) => s.matches({ ready: { storing: 'idle' } }));

      expect(saves.at(-1)).toBe('chat-ensured');
      actor.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

// ===========================================================================
// State: ready.operation.ensuringFocusedChat (runtime invariant)
// ===========================================================================
describe('ready.operation.ensuringFocusedChat', () => {
  it('focuses a newly created chat without revalidating the chat list', async () => {
    let ensureInvocationCount = 0;
    const actor = await startAndLoad({
      loadResult: stubEditorState,
      ensureResult: async (input) => {
        ensureInvocationCount += 1;
        return {
          type: 'focusedChatEnsured',
          focusedChatId: input.requestedChatId ?? input.persistedChatId ?? testChatId('chat-recovered'),
        };
      },
    });
    expect(ensureInvocationCount).toBe(1);

    actor.send({ type: 'focusKnownChat', chatId: testChatId('chat-created') });

    expect(actor.getSnapshot().context.requestedChatId).toBe('chat-created');
    expect(actor.getSnapshot().context.focusedChatId).toBe('chat-created');
    expect(actor.getSnapshot().matches({ ready: { operation: 'idle' } })).toBe(true);
    expect(ensureInvocationCount).toBe(1);
    actor.stop();
  });

  it('keeps the focused chat for a bare project URL instead of revalidating it', async () => {
    let ensureInvocationCount = 0;
    const actor = await startAndLoad({
      loadResult: stubEditorState,
      ensureResult: async (input) => {
        ensureInvocationCount += 1;
        return {
          type: 'focusedChatEnsured',
          focusedChatId: input.requestedChatId ?? input.persistedChatId ?? testChatId('chat-recovered'),
        };
      },
    });
    expect(ensureInvocationCount).toBe(1);
    const { focusedChatId } = actor.getSnapshot().context;

    actor.send({ type: 'setRequestedChatId', chatId: undefined });

    // The route reads `requestedChatId` back to know the bare URL was consumed.
    expect(actor.getSnapshot().context.requestedChatId).toBeUndefined();
    expect(actor.getSnapshot().context.focusedChatId).toBe(focusedChatId);
    expect(actor.getSnapshot().matches({ ready: { operation: 'idle' } })).toBe(true);
    expect(ensureInvocationCount).toBe(1);
    actor.stop();
  });

  it('keeps the focused chat when the route names that same chat instead of revalidating it', async () => {
    let ensureInvocationCount = 0;
    const actor = await startAndLoad({
      loadResult: stubEditorState,
      ensureResult: async (input) => {
        ensureInvocationCount += 1;
        return {
          type: 'focusedChatEnsured',
          focusedChatId: input.requestedChatId ?? input.persistedChatId ?? testChatId('chat-recovered'),
        };
      },
    });
    expect(ensureInvocationCount).toBe(1);
    const { focusedChatId } = actor.getSnapshot().context;

    actor.send({ type: 'setRequestedChatId', chatId: focusedChatId });

    expect(actor.getSnapshot().context.requestedChatId).toBe(focusedChatId);
    expect(actor.getSnapshot().context.focusedChatId).toBe(focusedChatId);
    expect(actor.getSnapshot().matches({ ready: { operation: 'idle' } })).toBe(true);
    expect(ensureInvocationCount).toBe(1);
    actor.stop();
  });

  it('re-enters ensuringFocusedChat from idle when focusedChatId becomes undefined', async () => {
    let ensureInvocationCount = 0;
    const actor = await startAndLoad({
      loadResult: stubEditorState,
      ensureResult: async () => {
        ensureInvocationCount += 1;
        return { type: 'focusedChatEnsured', focusedChatId: testChatId(`chat-healed-${ensureInvocationCount}`) };
      },
    });
    // First invocation came from the load-time ensure.
    expect(ensureInvocationCount).toBe(1);
    expect(actor.getSnapshot().context.focusedChatId).toBe('chat-healed-1');

    // Simulate the last-chat deletion path that clears focusedChatId.
    actor.send({ type: 'setFocusedChatId', chatId: undefined });

    await waitFor(actor, (s) => s.context.focusedChatId === testChatId('chat-healed-2'));
    expect(ensureInvocationCount).toBe(2);
    expect(actor.getSnapshot().matches({ ready: { operation: 'idle' } })).toBe(true);
    actor.stop();
  });

  it('parks in focusedChatUnresolved and recovers via retryEnsureFocusedChat', async () => {
    let shouldFail = true;
    const actor = await startAndLoad({
      loadResult: stubEditorState,
      ensureResult: async () => {
        if (shouldFail) {
          throw new Error('ensure offline');
        }
        return { type: 'focusedChatEnsured', focusedChatId: testChatId('chat-after-retry') };
      },
    });

    actor.send({ type: 'setFocusedChatId', chatId: undefined });

    await waitFor(actor, (s) => s.matches({ ready: { operation: 'focusedChatUnresolved' } }));
    expect(actor.getSnapshot().context.focusedChatError?.message).toBe('ensure offline');

    shouldFail = false;
    actor.send({ type: 'retryEnsureFocusedChat' });

    await waitFor(actor, (s) => s.context.focusedChatId === testChatId('chat-after-retry'));
    expect(actor.getSnapshot().context.focusedChatError).toBeUndefined();
    expect(actor.getSnapshot().matches({ ready: { operation: 'idle' } })).toBe(true);
    actor.stop();
  });
});

describe('dock adapters on a layout-less page (A8c)', () => {
  // Share and preview have no workbench layout: the editor runs their workbench's adapter, which a Dockview hands over
  // and takes back (I1, D4). A late release of a replaced mount stops nothing newer.
  it('should run a Dockview adapter as a child until that Dockview releases it', () => {
    const running = new Set<string>();
    const workbenchAdapter = createCallbackLogic<WorkbenchAdapterEvent, WorkbenchAdapterInput>(({ input }) => {
      running.add(input.api as unknown as string);
      return () => {
        running.delete(input.api as unknown as string);
      };
    });
    const actor = createActor(editorMachine.provide({ actors: { workbenchAdapter } }), {
      input: { projectId: dockHost, requestedChatId: undefined },
    });
    actor.start();
    const ready = (dockId: string, api: string): void => {
      actor.send({
        type: 'dockReady',
        adapter: 'workbench',
        dockId,
        api: api as unknown as WorkbenchDockReady['api'],
        ports: 'ports' as unknown as WorkbenchDockReady['ports'],
      });
    };
    ready('dock-1', 'api-1');
    expect([...running]).toEqual(['api-1']);
    ready('dock-2', 'api-2');
    actor.send({ type: 'dockReleased', adapter: 'workbench', dockId: 'dock-1' });
    expect([...running]).toEqual(['api-2']);
    expect(JSON.stringify(actor.getSnapshot().context)).not.toContain('api-2');
    actor.send({ type: 'dockReleased', adapter: 'workbench', dockId: 'dock-2' });
    expect([...running]).toEqual([]);
    actor.stop();
  });
});
