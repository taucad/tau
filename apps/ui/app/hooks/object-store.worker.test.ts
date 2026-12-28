import type { CreatedChat } from '@taucad/project-library/types/chat-storage.types';
import { testChatId } from '#services/agent-ids.fixture.js';
import { describe, expect, it } from 'vitest';
import type { Chat } from '@taucad/chat';
import { defaultPanelState } from '@taucad/ui-core/constants/editor.constants';
import { createInitialEditorState, pickDuplicatedFocusedChatId } from '#hooks/object-store.worker.js';
import { migratedWorkingCopyId, projectIdSchema } from '@taucad/project-core/project-id';
import { editorPaneIdSchema } from '@taucad/ui-core/types/editor-pane-id';
import { mergePanelState } from '@taucad/ui-core/utils/panel-state.utils';
import { chatNameSchema } from '@taucad/project-core/stored-chat-id';
import { storedProjectIdSchema } from '@taucad/project-core/stored-project-id';

function makeChat(overrides: Partial<Chat> & { id: string; updatedAt: number }): CreatedChat {
  return {
    resourceId: storedProjectIdSchema.parse('resource_test'),
    name: 'chat',
    messages: [],
    createdAt: overrides.updatedAt,
    ...overrides,
    id: testChatId(overrides.id),
  };
}

describe('pickDuplicatedFocusedChatId', () => {
  it('returns undefined when no chats were cloned (caller skips the editor-state write)', () => {
    expect(
      pickDuplicatedFocusedChatId({
        sourceFocusedChatId: testChatId('chatSource'),
        chatIdMapping: { chatSource: testChatId('chat_clone') },
        clonedChats: [],
      }),
    ).toBeUndefined();
  });

  it('returns the mapped clone of the source focused chat when present', () => {
    const clonedChats = [
      makeChat({ id: chatNameSchema.parse('chat_a_clone'), updatedAt: 10 }),
      makeChat({ id: chatNameSchema.parse('chat_b_clone'), updatedAt: 100 }),
    ];
    expect(
      pickDuplicatedFocusedChatId({
        sourceFocusedChatId: testChatId('sourceChatOne'),
        chatIdMapping: { sourceChatOne: testChatId('chat_a_clone'), sourceChatTwo: testChatId('chat_b_clone') },
        clonedChats,
      }),
    ).toBe('chat_a_clone');
  });

  it('falls back to the most-recently-active cloned chat when source has no focused chat', () => {
    const clonedChats = [
      makeChat({ id: chatNameSchema.parse('chat_old'), updatedAt: 999, recencyAt: 1 }),
      makeChat({ id: chatNameSchema.parse('chat_recent'), updatedAt: 1, recencyAt: 999 }),
      makeChat({ id: chatNameSchema.parse('chat_mid'), updatedAt: 500, recencyAt: 500 }),
    ];
    expect(
      pickDuplicatedFocusedChatId({
        sourceFocusedChatId: undefined,
        chatIdMapping: {},
        clonedChats,
      }),
    ).toBe('chat_recent');
  });

  it('falls back to the most-recent clone when the source focused id is stale (not present in mapping)', () => {
    // Regression: under the old `duplicateProject` an unmapped focused id
    // produced `focusedChatId: undefined` on disk, which the editor-route
    // gate would then have to heal at load time — historically the
    // project-chat crash-loop's upstream producer.
    const clonedChats = [
      makeChat({ id: chatNameSchema.parse('chat_first_clone'), updatedAt: 1 }),
      makeChat({ id: chatNameSchema.parse('chat_last_clone'), updatedAt: 200 }),
    ];
    expect(
      pickDuplicatedFocusedChatId({
        sourceFocusedChatId: testChatId('chat_already_deleted'),
        chatIdMapping: { chatOther: testChatId('chat_first_clone') },
        clonedChats,
      }),
    ).toBe('chat_last_clone');
  });
});

describe('mergePanelState', () => {
  it('adds Paneview defaults to older state while preserving supplied entries', () => {
    expect(
      mergePanelState(defaultPanelState, {
        kernelPaneview: { main: { isExpanded: false, size: 120 } },
        modelPaneview: { helper: { isExpanded: true, size: 200 } },
        consolePaneview: { main: { isExpanded: true, size: 160 } },
      }),
    ).toMatchObject({
      kernelPaneview: { main: { isExpanded: false, size: 120 } },
      modelPaneview: { helper: { isExpanded: true, size: 200 } },
      parametersPaneview: {},
      consolePaneview: { main: { isExpanded: true, size: 160 } },
    });

    expect(mergePanelState(defaultPanelState, { kernelPaneview: {} })).toMatchObject({ modelPaneview: {} });
  });
});

describe('createInitialEditorState', () => {
  const workingCopyId = migratedWorkingCopyId(projectIdSchema.parse('proj_seededtabs00000000000'));

  it('gives a seeded tab that names no pane id a fresh one and keeps a named one', () => {
    const named = editorPaneIdSchema.parse('pane-named');
    const state = createInitialEditorState({
      workingCopyId,
      chatId: undefined,
      overrides: {
        openFiles: [
          { path: 'main.ts', name: 'main.ts', lastAccessedAt: 1 },
          { paneId: named, path: 'lib.ts', name: 'lib.ts', lastAccessedAt: 2 },
        ],
        activePaneId: named,
      },
      timestamp: 3,
    });

    expect(state.openFiles.map((file) => file.path)).toEqual(['main.ts', 'lib.ts']);
    expect(state.openFiles[0]?.paneId).toMatch(/^pane_[\dA-Za-z]{21}$/u);
    expect(state.openFiles[1]?.paneId).toBe('pane-named');
    expect(state.activePaneId).toBe('pane-named');
  });

  it('opens no file when the creation seeds none', () => {
    expect(createInitialEditorState({ workingCopyId, chatId: undefined, timestamp: 1 }).openFiles).toEqual([]);
  });
});
