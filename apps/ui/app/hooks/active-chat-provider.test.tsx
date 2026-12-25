// @vitest-environment jsdom
/* eslint-disable @typescript-eslint/naming-convention -- mocks keep the environment's `ENV`/`TAU_API_URL` and the AI SDK's own export names verbatim. */
import type { ChatId } from '@taucad/project-core/chat-id';
import { agentHostIdSchema } from '@taucad/project-core/agent-host-id';
import { testChatId, testRunId } from '#services/agent-ids.fixture.js';
import type { WorkingCopyId } from '@taucad/project-core/project-id';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startEnvironmentHost } from '#runtime/environment.fixture.js';
import type { EnvironmentHostFixture } from '#runtime/environment.fixture.js';
import { act, render, renderHook, waitFor } from '@testing-library/react';
import { StrictMode, useEffect } from 'react';
import { useSelector } from '@xstate/react';
import type { ReactNode } from 'react';
import type * as AiSdk from 'ai';
import type { Chat, MyUIMessage } from '@taucad/chat';
import { resolveKernel } from '@taucad/types/constants';
import { fromSafeAsync } from '@taucad/ui-core/lib/xstate.lib';
import type { DraftAttachmentModel } from '@taucad/chat-ui/hooks/draft.machine';
import {
  lifecycleRow,
  logRow,
  publishLogPage,
  publishLogRows,
  runningRows,
} from '#machines/chat-projection.fixture.js';
import { publishChatTurnAdmission } from '#chat-clients/_internal/chat-host-binding.js';
import { resetAutoResumes } from '@taucad/chat-ui/utils/run-auto-resume';
import { chatNameSchema } from '@taucad/project-core/stored-chat-id';
import { storedProjectIdSchema } from '@taucad/project-core/stored-project-id';
import { exampleId } from '@taucad/ids/testing';
import { modelRouteIdSchema } from '@taucad/project-core/model-route-id';
import { routeKeyFixture } from '#machines/route-key.fixture.js';

const projPersist = routeKeyFixture('proj_persist');
const projLoad = routeKeyFixture('proj_load');
const projToast = routeKeyFixture('proj_toast');

const routeNewModel = exampleId(modelRouteIdSchema, 'new-model');
const copyHome = routeKeyFixture('home');

/** A run a Stop can name: one the log recorded under a well-formed run id. */
const stoppableRunId = testRunId('run_1');

// ---------------------------------------------------------------------------
// Hoisted harness — mocks the project-manager surface (chat row persistence),
// the cookie hooks
// (`useModels` / `useKernel`) for stable strategy-helper input, and the
// resize actor for the image-resize toast subscriber assertions.
// ---------------------------------------------------------------------------

const harness = vi.hoisted(() => ({
  patchChat: vi.fn(),
  touchChatRecency: vi.fn(),
  getChat: vi.fn(),
  consumeChatStartupRequest: vi.fn(),
  commitCancelledDraftRestore: vi.fn(),
  toastError: vi.fn(),
  resize: vi.fn<(image: string) => Promise<string>>(),
  setSelectedModelId: vi.fn(),
  selectedModelId: 'cookie-model',
  selectedModelName: 'Cookie Model',
  setKernel: vi.fn(),
  cookieKernel: 'openscad' as 'openscad' | 'manifold' | 'replicad',
  owner: undefined as { kernel: 'openscad' | 'manifold' | 'replicad'; entryPath: string } | undefined,
  homeFiles: new Map<string, Uint8Array<ArrayBuffer>>(),
  homeReadFile: vi.fn<(path: string) => Promise<Uint8Array<ArrayBuffer>>>(),
  homeWriteFile: vi.fn<(path: string, bytes: Uint8Array<ArrayBuffer>) => Promise<void>>(),
}));

vi.mock('ai', async (importOriginal) => ({
  ...(await importOriginal<typeof AiSdk>()),
  // oxlint-disable-next-line typescript-eslint/no-extraneous-class -- mock requires a `new`able value
  DefaultChatTransport: class {},
  lastAssistantMessageIsCompleteWithApprovalResponses: vi.fn(),
  isStaticToolUIPart: () => false,
  safeValidateUIMessages: async ({ messages }: { messages: MyUIMessage[] }) => ({ success: true, data: messages }),
}));

vi.mock('#environment.config.js', () => ({
  ENV: { TAU_API_URL: 'http://test.local' },
}));

vi.mock('#machines/inspector.js', () => ({
  inspect: undefined,
}));

vi.mock('#hooks/use-project-manager.js', () => ({
  useProjectManager: () => ({
    patchChat: harness.patchChat,
    touchChatRecency: harness.touchChatRecency,
    getChat: harness.getChat,
    consumeChatStartupRequest: harness.consumeChatStartupRequest,
    commitCancelledDraftRestore: harness.commitCancelledDraftRestore,
  }),
}));

vi.mock('@taucad/ui/components/sonner', () => ({
  toast: {
    error: harness.toastError,
    success: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

vi.mock('#hooks/attachment-image.actor.js', () => ({
  resizeImageActor: fromSafeAsync<
    { type: 'imageResized'; resized: string },
    { image: string; preserveOriginal: boolean }
  >(async ({ input }) => {
    const resized = await harness.resize(input.image);
    return { type: 'imageResized', resized };
  }),
}));

// Mirror the real `useModels` shape with referentially-stable returns so
// strategy-helper `useMemo` dependencies behave the same in tests as in
// production. Without this, the strategy hooks would synthesise a fresh
// `model` object on every render and the stability tests would fail.
const resolvedModelCache = new Map<string, unknown>();
function stableResolvedModel(id: string, name: string): unknown {
  const key = `${id}|${name}`;
  let cached = resolvedModelCache.get(key);
  if (!cached) {
    cached = {
      id,
      name,
      family: 'unknown',
      provider: { id: 'unknown', name: 'Unknown' },
      isResolved: true,
      isNamePending: false,
    };
    resolvedModelCache.set(key, cached);
  }
  return cached;
}
const stableResolveModel = (id: string): unknown =>
  stableResolvedModel(id, id === harness.selectedModelId ? harness.selectedModelName : id);
// The real hook's Tau branch, kept so the dual-write assertions stay on the cookie setter.
const rememberExecution = (execution: { readonly kind: string; readonly model?: string }): void => {
  if (execution.kind === 'tau') {
    harness.setSelectedModelId(execution.model);
  }
};
const useModelsReturnCache = new Map<string, unknown>();
function getStableUseModelsReturn(): unknown {
  const key = `${harness.selectedModelId}|${harness.selectedModelName}`;
  let cached = useModelsReturnCache.get(key);
  if (!cached) {
    cached = {
      selectedModelId: harness.selectedModelId,
      setSelectedModelId: harness.setSelectedModelId,
      defaultExecution: { kind: 'tau', model: harness.selectedModelId },
      rememberExecution,
      selectedModel: stableResolvedModel(harness.selectedModelId, harness.selectedModelName),
      resolveModel: stableResolveModel,
      data: [],
      isLoading: false,
    };
    useModelsReturnCache.set(key, cached);
  }
  return cached;
}
vi.mock('#hooks/use-models.js', () => ({
  useModels: () => getStableUseModelsReturn(),
}));

vi.mock('#hooks/use-kernel.js', () => ({
  useKernel: () => ({
    kernel: harness.cookieKernel,
    preference: harness.cookieKernel,
    setKernel: harness.setKernel,
    setPreference: harness.setKernel,
    selectedKernel: resolveKernel(harness.cookieKernel),
    newProjectKernel: harness.cookieKernel,
  }),
}));

vi.mock('#hooks/use-project-kernel-owner.js', () => ({
  useProjectKernelOwner: () => harness.owner,
}));

vi.mock('#hooks/use-file-manager.js', () => {
  /*
   * An in-memory Home workspace: the composer record and its attachment
   * directory. `homeReadFile` / `homeWriteFile` wrap it so a row can stall or
   * fail one call without replacing the store.
   */
  const notFound = (path: string): Error => Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
  const client = {
    readFile: async (path: string, encoding?: 'utf8') => {
      const bytes = await harness.homeReadFile(path);
      return encoding === 'utf8' ? new TextDecoder().decode(bytes) : bytes;
    },
    writeFile: async (path: string, data: string | Uint8Array<ArrayBuffer>) =>
      harness.homeWriteFile(path, typeof data === 'string' ? new TextEncoder().encode(data) : data),
    exists: async (path: string) => harness.homeFiles.has(path),
    readdir: async (path: string) => {
      const names = [...harness.homeFiles.keys()]
        .filter((entry) => entry.startsWith(`${path}/`))
        .map((entry) => entry.slice(path.length + 1));
      if (names.length === 0) {
        throw notFound(path);
      }
      return names;
    },
    unlink: async (path: string) => {
      harness.homeFiles.delete(path);
    },
    rmdir: async (path: string) => {
      for (const entry of [...harness.homeFiles.keys()].filter((key) => key.startsWith(`${path}/`))) {
        harness.homeFiles.delete(entry);
      }
    },
  };
  return { useFileManager: () => ({ recordFiles: client }) };
});

const {
  ActiveChatProvider,
  ChatComposerProvider,
  HomeNewProjectComposerProvider,
  useActiveChatSession,
  useChatAutoResume,
  useChatComposer,
  useChatSessionInScope,
  useOptionalChatComposer,
} = await import('#hooks/active-chat-provider.js');
const { useChatSessionStore } = await import('#hooks/chat-session-store-provider.js');
const { useChatSelector } = await import('#hooks/use-chat.js');
/* The pre-A2 mirror over the mocked project and file managers; production's store is the runtime's. */
const { MirroredChatSessionStoreProvider: ChatSessionStoreProvider, fixtureWorkingCopyOf } =
  await import('#hooks/chat-session-store.fixture.js');
/* The working copy the mirrored store names for the `'home'` project the sessions here are acquired under. */
const home = fixtureWorkingCopyOf(copyHome);
const { UnloadProvider, useFlushOnClose } = await import('#hooks/use-flush-on-close.js');

const testModel: DraftAttachmentModel = {
  name: 'Test Model',
  support: { modalities: { input: ['text', 'image', 'pdf'], output: ['text'] } },
};

function makeChat(overrides: Partial<Chat> = {}): Chat {
  return {
    id: chatNameSchema.parse('chat_default'),
    resourceId: storedProjectIdSchema.parse(copyHome),
    name: '',
    messages: [],
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

function createSessionWrapper(chatId: ChatId, projectId = copyHome) {
  return function Wrapper({ children }: { readonly children: ReactNode }) {
    return (
      <ChatSessionStoreProvider>
        <ActiveChatProvider chatId={chatId} projectId={projectId}>
          {children}
        </ActiveChatProvider>
      </ChatSessionStoreProvider>
    );
  };
}

function createComposerWrapper() {
  return function Wrapper({ children }: { readonly children: ReactNode }) {
    return (
      <ChatSessionStoreProvider>
        <ChatComposerProvider surface='library'>{children}</ChatComposerProvider>
      </ChatSessionStoreProvider>
    );
  };
}

function createHomeWrapper() {
  return function Wrapper({ children }: { readonly children: ReactNode }) {
    return (
      <StrictMode>
        <UnloadProvider sequencer={unloadEnvironment?.sequencer}>
          <HomeNewProjectComposerProvider>{children}</HomeNewProjectComposerProvider>
        </UnloadProvider>
      </StrictMode>
    );
  };
}

beforeEach(() => {
  harness.patchChat.mockReset().mockResolvedValue(undefined);
  harness.touchChatRecency.mockReset().mockResolvedValue(undefined);
  harness.getChat.mockReset().mockResolvedValue(undefined);
  harness.consumeChatStartupRequest.mockReset().mockResolvedValue(undefined);
  harness.commitCancelledDraftRestore.mockReset().mockResolvedValue(undefined);
  harness.toastError.mockReset();
  harness.resize.mockReset().mockImplementation(async (image: string) => image);
  harness.setSelectedModelId.mockReset();
  harness.selectedModelId = 'cookie-model';
  harness.selectedModelName = 'Cookie Model';
  harness.setKernel.mockReset();
  harness.cookieKernel = 'openscad';
  harness.owner = undefined;
  harness.homeFiles.clear();
  harness.homeReadFile.mockReset().mockImplementation(async (path: string) => {
    const bytes = harness.homeFiles.get(path);
    if (bytes === undefined) {
      throw Object.assign(new Error('missing'), { code: 'ENOENT' });
    }
    return bytes;
  });
  harness.homeWriteFile.mockReset().mockImplementation(async (path: string, bytes: Uint8Array<ArrayBuffer>) => {
    harness.homeFiles.set(path, bytes);
  });
  vi.useRealTimers();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

// ===========================================================================
// ChatComposerProvider — composer-only contract
// ===========================================================================

/* D26: `environment` is the page's one unload listener; it drives the registrations these rows mount. */
let unloadEnvironment: EnvironmentHostFixture | undefined;
beforeEach(() => {
  unloadEnvironment = startEnvironmentHost();
});
afterEach(() => {
  unloadEnvironment?.stop();
  unloadEnvironment = undefined;
});

describe('ChatComposerProvider', () => {
  it('should expose a draftActorRef via useChatComposer', () => {
    const { result } = renderHook(() => useChatComposer(), {
      wrapper: createComposerWrapper(),
    });

    expect(result.current.draftActorRef).toBeDefined();
  });

  it('should populate status as constant `ready` (no session to stream)', () => {
    const { result } = renderHook(() => useChatComposer(), {
      wrapper: createComposerWrapper(),
    });

    expect(result.current.status).toBe('ready');
  });

  it('should expose a no-op `stop` callback that does not throw', () => {
    const { result } = renderHook(() => useChatComposer(), {
      wrapper: createComposerWrapper(),
    });

    expect(typeof result.current.stop).toBe('function');
    expect(() => {
      result.current.stop('stop-button');
    }).not.toThrow();
  });

  it('should keep the `stop` callback referentially stable across rerenders', () => {
    const { result, rerender } = renderHook(() => useChatComposer(), {
      wrapper: createComposerWrapper(),
    });

    const first = result.current.stop;
    rerender();
    expect(result.current.stop).toBe(first);
  });

  it('should report contextUsage as undefined (no message history)', () => {
    const { result } = renderHook(() => useChatComposer(), {
      wrapper: createComposerWrapper(),
    });

    expect(result.current.contextUsage).toBeUndefined();
  });

  it('should report session as undefined', () => {
    const { result } = renderHook(() => useChatComposer(), {
      wrapper: createComposerWrapper(),
    });

    expect(result.current.session).toBeUndefined();
  });

  it('should expose the cookie-resolved model', () => {
    const { result } = renderHook(() => useChatComposer(), {
      wrapper: createComposerWrapper(),
    });

    expect(result.current.model.modelId).toBe('cookie-model');
    expect(result.current.model.model.id).toBe('cookie-model');
  });

  /*
   * `<NewProjectChatComposer>` seeds a created chat with this execution
   * verbatim, so what it tracks is what a project started from the marketing
   * hero, the final CTA or the empty library runs on. There is no agent chip on
   * those surfaces (both textareas gate it on `session`), so the browser host at
   * the cookie model is the whole contract.
   */
  it('should expose an execution tracking the cookie model on this browser’s own host', () => {
    const { result, rerender } = renderHook(() => useChatComposer(), {
      wrapper: createComposerWrapper(),
    });

    expect(result.current.execution.execution).toEqual({ kind: 'tau', model: 'cookie-model' });

    harness.selectedModelId = 'new-model';
    rerender();

    expect(result.current.execution.execution).toEqual({ kind: 'tau', model: 'new-model' });
  });

  it('should expose the cookie-resolved kernel', () => {
    const { result } = renderHook(() => useChatComposer(), {
      wrapper: createComposerWrapper(),
    });

    expect(result.current.kernel.kernelId).toBe('openscad');
    expect(result.current.kernel.kernel.id).toBe('openscad');
  });

  it('should write only the cookie when setActiveModel is called (no chat row to patch)', () => {
    const { result } = renderHook(() => useChatComposer(), {
      wrapper: createComposerWrapper(),
    });

    act(() => {
      result.current.model.setActiveModel(routeNewModel);
    });

    expect(harness.setSelectedModelId).toHaveBeenCalledWith('new-model');
    expect(harness.patchChat).not.toHaveBeenCalled();
  });

  it('should write only the cookie when setActiveKernel is called', () => {
    const { result } = renderHook(() => useChatComposer(), {
      wrapper: createComposerWrapper(),
    });

    act(() => {
      result.current.kernel.setActiveKernel('manifold');
    });

    expect(harness.setKernel).toHaveBeenCalledWith('manifold');
    expect(harness.patchChat).not.toHaveBeenCalled();
  });

  it('should NOT invoke getChat (no session acquisition)', async () => {
    renderHook(() => useChatComposer(), {
      wrapper: createComposerWrapper(),
    });

    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });

    expect(harness.getChat).not.toHaveBeenCalled();
  });

  it('should NOT persist the draft when no chat session is bound (ephemeral mode)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });

    const { result } = renderHook(() => useChatComposer(), {
      wrapper: createComposerWrapper(),
    });

    act(() => {
      result.current.draftActorRef.send({ type: 'setDraftText', text: 'hello ephemeral' });
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });

    expect(harness.patchChat).not.toHaveBeenCalled();
  });

  it('should throw with a descriptive message when useChatComposer is used outside both providers', () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect(() => renderHook(() => useChatComposer())).toThrow(/composer/i);
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it('should throw when useActiveChatSession is used under ChatComposerProvider', () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect(() => renderHook(() => useActiveChatSession(), { wrapper: createComposerWrapper() })).toThrow(
        /activechatprovider/i,
      );
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  describe('imageResizeFailed toast subscriber', () => {
    it('should emit toast.error when the draft actor emits imageResizeFailed', async () => {
      harness.resize.mockRejectedValueOnce(new Error('boom'));

      const { result } = renderHook(() => useChatComposer(), {
        wrapper: createComposerWrapper(),
      });

      act(() => {
        result.current.draftActorRef.send({
          type: 'addDraftAttachment',
          dataUrl: 'data:image/png;base64,raw',
          model: testModel,
        });
      });

      await waitFor(() => {
        expect(harness.toastError).toHaveBeenCalledOnce();
      });
      expect(harness.toastError).toHaveBeenCalledWith("Couldn't attach this image", expect.any(Object));
    });

    it('should unsubscribe the toast listener on unmount', async () => {
      let rejectResize!: (error: Error) => void;
      harness.resize.mockImplementationOnce(
        async () =>
          new Promise<string>((_resolve, reject) => {
            rejectResize = reject;
          }),
      );

      const { result, unmount } = renderHook(() => useChatComposer(), {
        wrapper: createComposerWrapper(),
      });

      act(() => {
        result.current.draftActorRef.send({
          type: 'addDraftAttachment',
          dataUrl: 'data:image/png;base64,raw',
          model: testModel,
        });
      });

      unmount();

      rejectResize(new Error('post-unmount failure'));

      await new Promise<void>((resolve) => {
        setTimeout(resolve, 50);
      });

      expect(harness.toastError).not.toHaveBeenCalled();
    });
  });
});

const recordPath = '/.tau/composers/new-project.json';
const homeAttachments = '/.tau/composers/new-project/attachments';
const pngDataUrl = 'data:image/png;base64,iVBORw0KGgo=';

const chatRecordPath = (projectId: string, chatId: string): string =>
  `/.tau/composers/chats/${projectId}/${chatId}.json`;
const writeRecord = (record: unknown, path = recordPath): void => {
  harness.homeFiles.set(path, new TextEncoder().encode(JSON.stringify(record)));
};
const readRecord = (path = recordPath): Record<string, unknown> | undefined => {
  const bytes = harness.homeFiles.get(path);
  return bytes === undefined ? undefined : (JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>);
};
const textDraft = (text: string): MyUIMessage => ({
  id: 'draft',
  role: 'user',
  metadata: { createdAt: 1, status: 'pending' },
  parts: [{ type: 'text', text }],
});
const homeAttachmentNames = (): string[] =>
  [...harness.homeFiles.keys()].filter((path) => path.startsWith(`${homeAttachments}/`));

/** A read the row settles by hand, so it can act while the record is still loading. */
const deferRecordRead = (): (() => void) => {
  const settled = Promise.withResolvers<void>();
  const read = harness.homeReadFile.getMockImplementation()!;
  harness.homeReadFile.mockImplementation(async (path) => {
    if (path === recordPath) {
      await settled.promise;
    }
    return read(path);
  });
  return () => {
    settled.resolve();
  };
};

function HomeProbe({ onRender }: { readonly onRender: (draftText: string) => void }) {
  const { draftActorRef } = useChatComposer();
  const draftText = useSelector(draftActorRef, (snapshot) => snapshot.context.draftText);
  onRender(draftText);
  return <p data-testid='home-composer'>ready</p>;
}

describe('HomeNewProjectComposerProvider', () => {
  it('mounts an empty selectable composer without acquiring a chat when the file is absent', async () => {
    const { result } = renderHook(() => useChatComposer(), { wrapper: createHomeWrapper() });
    await waitFor(() => {
      expect(harness.homeReadFile).toHaveBeenCalledWith(recordPath);
    });
    expect(result.current.draftActorRef.getSnapshot().context.draftText).toBe('');
    expect(result.current.canSelectExecution).toBe(true);
    expect(result.current.session).toBeUndefined();
    expect(harness.getChat).not.toHaveBeenCalled();
    expect(harness.homeWriteFile).not.toHaveBeenCalled();
  });

  // New (W6): the composer is interactive before, during and after the read — there is no loader to render.
  it('renders the composer on every render of the lifecycle, before the record resolves', async () => {
    const release = deferRecordRead();
    writeRecord({ version: 1, draft: textDraft('stored') });
    const texts: string[] = [];
    const view = render(
      <StrictMode>
        <UnloadProvider sequencer={unloadEnvironment?.sequencer}>
          <HomeNewProjectComposerProvider>
            <HomeProbe onRender={(text) => texts.push(text)} />
          </HomeNewProjectComposerProvider>
        </UnloadProvider>
      </StrictMode>,
    );

    expect(view.getByTestId('home-composer')).toBeTruthy();
    expect(view.container.textContent).toBe('ready');
    await act(async () => {
      release();
    });
    await waitFor(() => {
      expect(texts.at(-1) ?? '').toBe('stored');
    });
    // The first render already held the composer; nothing but it was ever in the tree.
    expect(texts[0]).toBe('');
    expect(view.container.textContent).toBe('ready');
  });

  it('hydrates the draft and ACP execution from the exact Home record', async () => {
    writeRecord({
      version: 1,
      draft: textDraft('restored from Home'),
      execution: { kind: 'acp', hostId: 'origin', agentId: 'codex' },
    });
    const { result } = renderHook(() => useChatComposer(), { wrapper: createHomeWrapper() });
    await waitFor(() => {
      expect(result.current.draftActorRef.getSnapshot().context.draftText).toBe('restored from Home');
    });
    expect(result.current.execution.execution).toEqual({ kind: 'acp', hostId: 'origin', agentId: 'codex' });
    expect(harness.homeReadFile).toHaveBeenCalledWith(recordPath);
  });

  it('should keep a keystroke typed just before the Home composer unmounts (R9)', async () => {
    const { result, unmount } = renderHook(() => useChatComposer(), { wrapper: createHomeWrapper() });
    await waitFor(() => {
      expect(harness.homeReadFile).toHaveBeenCalledWith(recordPath);
    });

    act(() => {
      result.current.draftActorRef.send({ type: 'setDraftText', text: 'typed then navigated' });
    });
    unmount();

    await waitFor(() => {
      expect(readRecord()).toMatchObject({ draft: { parts: [{ type: 'text', text: 'typed then navigated' }] } });
    });
  });

  it('should write the Home draft before session close preparation runs (R9)', async () => {
    const seenBySession: unknown[] = [];
    const { result } = renderHook(
      () => {
        useFlushOnClose(
          () => {
            seenBySession.push(readRecord());
          },
          { stage: 'session' },
        );
        return useChatComposer();
      },
      { wrapper: createHomeWrapper() },
    );
    await waitFor(() => {
      expect(harness.homeReadFile).toHaveBeenCalledWith(recordPath);
    });
    act(() => {
      result.current.draftActorRef.send({ type: 'setDraftText', text: 'typed then hidden' });
    });

    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));

    await waitFor(() => {
      expect(seenBySession).toHaveLength(1);
    });
    expect(seenBySession[0]).toMatchObject({ draft: { parts: [{ type: 'text', text: 'typed then hidden' }] } });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  });

  it('should hydrate the Home mode and tool choice from its record (R2)', async () => {
    writeRecord({ version: 1, toolChoice: 'none', mode: 'plan' });
    const { result } = renderHook(() => useChatComposer(), { wrapper: createHomeWrapper() });
    await waitFor(() => {
      expect(result.current.draftActorRef.getSnapshot().context).toMatchObject({
        draftMode: 'plan',
        draftToolChoice: 'none',
      });
    });
  });

  // New (W6, D7): a late read applies only to what the user has not touched; what was typed reaches the record on its own.
  it('never overwrites typing or an execution chosen before the record resolves', async () => {
    const release = deferRecordRead();
    writeRecord({
      version: 1,
      draft: textDraft('stale draft'),
      execution: { kind: 'acp', hostId: 'origin', agentId: 'codex' },
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { result } = renderHook(() => useChatComposer(), { wrapper: createHomeWrapper() });

    act(() => {
      result.current.draftActorRef.send({ type: 'setDraftText', text: 'typed first' });
      result.current.execution.setActiveExecution({ kind: 'tau', model: 'picked-model' });
    });
    await act(async () => {
      release();
      await vi.advanceTimersByTimeAsync(250);
    });

    await waitFor(() => {
      expect(readRecord()).toMatchObject({
        draft: { parts: [{ type: 'text', text: 'typed first' }] },
        execution: { kind: 'tau', model: 'picked-model' },
      });
    });
    expect(result.current.draftActorRef.getSnapshot().context.draftText).toBe('typed first');
    expect(result.current.execution.execution).toEqual({ kind: 'tau', model: 'picked-model' });
  });

  // Rewritten (W6): the shared record toast replaces the provider's own console.error + toast; still exactly one.
  it.each([
    ['invalid bytes', async () => new TextEncoder().encode('{')],
    [
      'read failure',
      async () => {
        throw Object.assign(new Error('offline'), { code: 'EIO' });
      },
    ],
  ])('mounts a usable composer and toasts once after %s', async (_name, read) => {
    harness.homeReadFile.mockImplementation(read);
    const { result } = renderHook(() => useChatComposer(), { wrapper: createHomeWrapper() });
    await waitFor(() => {
      expect(harness.toastError).toHaveBeenCalled();
    });
    expect(result.current.draftActorRef.getSnapshot().context.draftText).toBe('');
    expect(result.current.status).toBe('ready');
    expect(harness.toastError).toHaveBeenCalledOnce();
    expect(harness.toastError).toHaveBeenCalledWith('Could not restore your draft', expect.any(Object));
  });

  it('should run a new Home chat locally when the record names a loopback daemon this tab was never handed', async () => {
    writeRecord({
      version: 1,
      execution: { kind: 'tau', model: 'record-model', hostId: 'loopback:http://127.0.0.1:4100' },
    });
    const { result } = renderHook(() => useChatComposer(), { wrapper: createHomeWrapper() });
    await waitFor(() => {
      expect(result.current.execution.execution).toEqual({ kind: 'tau', model: 'record-model' });
    });
  });

  it('persists edits and awaits a draft-only clear while retaining execution', async () => {
    writeRecord({ version: 1, execution: { kind: 'tau', model: 'cookie-model', hostId: 'desktop' } });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { result } = renderHook(() => useChatComposer(), { wrapper: createHomeWrapper() });
    await waitFor(() => {
      expect(result.current.execution.execution).toMatchObject({ hostId: 'desktop' });
    });
    act(() => {
      result.current.draftActorRef.send({ type: 'setDraftText', text: 'persist me' });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    await waitFor(() => {
      expect(readRecord()).toMatchObject({ draft: { parts: [{ type: 'text', text: 'persist me' }] } });
    });
    await act(async () => result.current.consumeDraft());
    // Rewritten (W4 semantics): a clear resets tool choice as a touched field, so its default is written too.
    expect(readRecord()).toEqual({
      version: 1,
      toolChoice: 'auto',
      execution: { kind: 'tau', model: 'cookie-model', hostId: 'desktop' },
    });
  });

  // Rewritten (W6): the failure is now reported by the shared record toast, not a provider catch.
  it('clears local draft state and resolves when the durable clear fails', async () => {
    writeRecord({ version: 1, draft: textDraft('already created') });
    const { result } = renderHook(() => useChatComposer(), { wrapper: createHomeWrapper() });
    await waitFor(() => {
      expect(result.current.draftActorRef.getSnapshot().context.draftText).toBe('already created');
    });
    harness.homeWriteFile.mockRejectedValueOnce(new Error('disk full'));
    await act(async () => result.current.consumeDraft());
    expect(result.current.draftActorRef.getSnapshot().context.draftText).toBe('');
    expect(harness.toastError).toHaveBeenCalledOnce();
    expect(harness.toastError).toHaveBeenCalledWith('Could not save your draft', expect.any(Object));
  });

  // New (W6, P27): a pasted image is stored in the record's own directory and survives a remount.
  it('persists a pasted image across remount', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const first = renderHook(() => useChatComposer(), { wrapper: createHomeWrapper() });
    act(() => {
      first.result.current.draftActorRef.send({ type: 'addDraftAttachment', dataUrl: pngDataUrl, model: testModel });
    });
    await waitFor(() => {
      expect(first.result.current.draftActorRef.getSnapshot().context.draftAttachments).toHaveLength(1);
    });
    const [stored] = first.result.current.draftActorRef.getSnapshot().context.draftAttachments;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    await waitFor(() => {
      expect(readRecord()).toMatchObject({
        draft: { parts: [{ type: 'file', url: `attachments/${stored!.hash}.png`, mediaType: 'image/png' }] },
      });
    });
    first.unmount();

    const second = renderHook(() => useChatComposer(), { wrapper: createHomeWrapper() });
    await waitFor(() => {
      expect(second.result.current.draftActorRef.getSnapshot().context.draftAttachments).toEqual([
        expect.objectContaining({ hash: stored!.hash, mediaType: 'image/png' }),
      ]);
    });
    expect(homeAttachmentNames()).toEqual([`${homeAttachments}/${stored!.hash}.png`]);
  });

  // New (W6, P27 / D14): a legacy `data:` part in the record is converted to a stored attachment on the next write.
  it('converts a legacy data URL in the record on the next write', async () => {
    writeRecord({
      version: 1,
      draft: { ...textDraft('legacy'), parts: [{ type: 'file', mediaType: 'image/png', url: pngDataUrl }] },
    });
    const { result } = renderHook(() => useChatComposer(), { wrapper: createHomeWrapper() });

    await waitFor(() => {
      expect(result.current.draftActorRef.getSnapshot().context.draftAttachments).toHaveLength(1);
    });
    const [stored] = result.current.draftActorRef.getSnapshot().context.draftAttachments;
    await waitFor(() => {
      expect(JSON.stringify(readRecord())).toContain(`attachments/${stored!.hash}.png`);
    });
    expect(JSON.stringify(readRecord())).not.toContain('data:');
    expect(homeAttachmentNames()).toEqual([`${homeAttachments}/${stored!.hash}.png`]);
  });

  // New (W6, P39): each pre-project surface releases only its own directory.
  it("leaves every other surface's attachment bytes in place when one surface consumes its draft", async () => {
    const library = renderHook(() => useChatComposer(), { wrapper: createComposerWrapper() });
    const home = renderHook(() => useChatComposer(), { wrapper: createHomeWrapper() });
    const otherBytes = '/.tau/composers/retired/attachments/' + 'c'.repeat(64) + '.png';
    harness.homeFiles.set(otherBytes, new Uint8Array([1]));
    act(() => {
      library.result.current.draftActorRef.send({
        type: 'addDraftAttachment',
        dataUrl: pngDataUrl,
        model: testModel,
      });
      home.result.current.draftActorRef.send({ type: 'addDraftAttachment', dataUrl: pngDataUrl, model: testModel });
    });
    await waitFor(() => {
      expect(homeAttachmentNames()).toHaveLength(1);
      expect(library.result.current.draftActorRef.getSnapshot().context.draftAttachments).toHaveLength(1);
    });
    const libraryBytes = [...harness.homeFiles.keys()].find((path) =>
      path.startsWith('/.tau/composers/library/attachments/'),
    );
    expect(library.result.current.attachmentSource).toBe('/.tau/composers/library/attachments');
    expect(home.result.current.attachmentSource).toBeUndefined();

    await act(async () => library.result.current.consumeDraft());

    expect(libraryBytes).toBeDefined();
    expect(harness.homeFiles.has(libraryBytes!)).toBe(false);
    expect(homeAttachmentNames()).toHaveLength(1);
    expect(harness.homeFiles.has(otherBytes)).toBe(true);
  });

  // New (W6): once a project has been created from the draft, consuming it releases the draft-stage copies.
  it('releases the draft-stage attachment copies when the draft is consumed', async () => {
    const { result } = renderHook(() => useChatComposer(), { wrapper: createHomeWrapper() });
    act(() => {
      result.current.draftActorRef.send({ type: 'addDraftAttachment', dataUrl: pngDataUrl, model: testModel });
    });
    await waitFor(() => {
      expect(homeAttachmentNames()).toHaveLength(1);
    });

    await act(async () => result.current.consumeDraft());

    expect(homeAttachmentNames()).toEqual([]);
    expect(readRecord()).toEqual({ version: 1, toolChoice: 'auto' });
  });
});

// ===========================================================================
// ActiveChatProvider — session-backed contract
// ===========================================================================
describe('ActiveChatProvider', () => {
  /* The provider stays at one place in the tree and takes a chat id that may be absent (STO-25 E2b): its children
   * mount once, before the chat is known, and keep that mount when the chat id arrives and its session is acquired. */
  it('should keep its children mounted from no chat to an acquired session', () => {
    let mounts = 0;
    let composer: ReturnType<typeof useOptionalChatComposer>;
    function Pane(): ReactNode {
      composer = useOptionalChatComposer();
      useEffect(() => {
        mounts += 1;
      }, []);
      return null;
    }
    const tree = (chatId: ChatId | undefined): React.JSX.Element => (
      <ChatSessionStoreProvider>
        <ActiveChatProvider chatId={chatId} projectId={copyHome}>
          <Pane />
        </ActiveChatProvider>
      </ChatSessionStoreProvider>
    );

    const { rerender } = render(tree(undefined));
    expect(mounts).toBe(1);
    expect(composer).toBeUndefined();
    expect(harness.getChat).not.toHaveBeenCalled();

    rerender(tree(testChatId('chat_first')));
    expect(composer?.session?.activeChatId).toBe('chat_first');
    expect(mounts).toBe(1);
  });

  /* A placeholder is not the children's render: children first shown with a chat id still wait for its session, so
   * a warm open renders its panes once, with the session in scope. */
  it('should render children first given with a chat id only once its session is in scope, after a placeholder', () => {
    const seen: Array<string | undefined> = [];
    function Pane(): ReactNode {
      seen.push(useOptionalChatComposer()?.session?.activeChatId);
      return null;
    }
    const tree = (chatId: ChatId | undefined, isPlaceholder: boolean): React.JSX.Element => (
      <ChatSessionStoreProvider>
        <ActiveChatProvider chatId={chatId} projectId={copyHome} placeholder={isPlaceholder ? <span /> : undefined}>
          <Pane />
        </ActiveChatProvider>
      </ChatSessionStoreProvider>
    );

    const { rerender } = render(tree(undefined, true));
    expect(seen).toEqual([]);
    rerender(tree(testChatId('chat_first'), false));
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((chatId) => chatId === 'chat_first')).toBe(true);
  });

  /* For one pass after the chat id arrives the children render with it and no session in scope: a session consumer
   * gated on the chat id throws there, so it gates on the session in scope (STO-25 E2b). */
  it('should let a session consumer under a chat id wait for the session in scope, through the acquisition pass', () => {
    const passes: Array<{ chatId: string | undefined; isInScope: boolean }> = [];
    function Consumer(): ReactNode {
      return useChatComposer().session?.activeChatId;
    }
    function Pane({ chatId }: { readonly chatId: string | undefined }): ReactNode {
      const isInScope = useChatSessionInScope();
      passes.push({ chatId, isInScope });
      return chatId !== undefined && isInScope ? <Consumer /> : null;
    }
    const tree = (chatId: ChatId | undefined): React.JSX.Element => (
      <ChatSessionStoreProvider>
        <ActiveChatProvider chatId={chatId} projectId={copyHome}>
          <Pane chatId={chatId} />
        </ActiveChatProvider>
      </ChatSessionStoreProvider>
    );

    const { container, rerender } = render(tree(undefined));
    rerender(tree(testChatId('chat')));

    expect(passes).toContainEqual({ chatId: 'chat', isInScope: false });
    expect(container).toHaveTextContent('chat');
  });

  it('should expose a draftActorRef + session triple via useChatComposer', () => {
    const { result } = renderHook(() => useChatComposer(), {
      wrapper: createSessionWrapper(testChatId('chat_active')),
    });

    expect(result.current.draftActorRef).toBeDefined();
    expect(result.current.session).toBeDefined();
    expect(result.current.session!.activeChatId).toBe('chat_active');
    expect(result.current.session!.persistenceActorRef).toBeDefined();
  });

  it('should expose the strict session triple via useActiveChatSession', () => {
    const { result } = renderHook(() => useActiveChatSession(), {
      wrapper: createSessionWrapper(testChatId('chat_active')),
    });

    expect(result.current.activeChatId).toBe('chat_active');
    expect(result.current.persistenceActorRef).toBeDefined();
    expect(result.current.draftActorRef).toBeDefined();
  });

  it('should show an admitted run as submitted via useChatComposer().status', () => {
    const { result } = renderHook(() => ({ composer: useChatComposer(), store: useChatSessionStore() }), {
      wrapper: createSessionWrapper(testChatId('chat_status')),
    });

    expect(result.current.composer.status).toBe('ready');
    expect(result.current.composer.agentActivity).toBe('ready');

    act(() => {
      publishLogRows(result.current.store, testChatId('chat_status'), [lifecycleRow(0, 'admitted')]);
    });

    expect(result.current.composer.status).toBe('submitted');
  });

  it('names the agent working from its log’s run, not the SDK request (PV-S7, D12)', () => {
    const { result } = renderHook(() => ({ composer: useChatComposer(), store: useChatSessionStore() }), {
      wrapper: createSessionWrapper(testChatId('chat_working')),
    });

    act(() => {
      publishLogRows(result.current.store, testChatId('chat_working'), runningRows());
    });
    expect(result.current.composer.status).toBe('streaming');
    expect(result.current.composer.agentActivity).toBe('working');

    act(() => {
      publishLogRows(result.current.store, testChatId('chat_working'), [lifecycleRow(2, 'completed')], 2);
    });
    expect(result.current.composer.agentActivity).toBe('ready');
    expect(result.current.composer.status).toBe('ready');
  });

  it('keeps the composer’s last caught-up activity while the log is read in pages (turn reduction TD1)', () => {
    const { result } = renderHook(() => ({ composer: useChatComposer(), store: useChatSessionStore() }), {
      wrapper: createSessionWrapper(testChatId('chat_paged')),
    });

    act(() => {
      publishLogRows(result.current.store, testChatId('chat_paged'), runningRows());
    });
    expect(result.current.composer.agentActivity).toBe('working');

    /* A page that folds the run's end while the log runs on past it: the log as last read still says running. */
    act(() => {
      publishLogPage(result.current.store, testChatId('chat_paged'), [lifecycleRow(2, 'completed')], {
        cursor: 2,
        endCursor: 6,
      });
    });
    expect(result.current.composer.agentActivity).toBe('working');

    act(() => {
      publishLogPage(
        result.current.store,
        testChatId('chat_paged'),
        [
          lifecycleRow(3, 'admitted', 'run_2'),
          lifecycleRow(4, 'running', 'run_2'),
          lifecycleRow(5, 'completed', 'run_2'),
        ],
        { cursor: 3, endCursor: 6 },
      );
    });
    expect(result.current.composer.agentActivity).toBe('ready');
  });

  it('reads the chat’s automatic-resume wait from its session machine, and drops it once the run moves on (audit R5)', () => {
    resetAutoResumes();
    const unpublish = publishChatTurnAdmission(
      { routeKey: copyHome, chatId: testChatId('chat_auto_resume') },
      async () => {
        throw new Error('Refused by the row.');
      },
    );
    const { result } = renderHook(() => ({ waiting: useChatAutoResume(), store: useChatSessionStore() }), {
      wrapper: createSessionWrapper(testChatId('chat_auto_resume')),
    });
    expect(result.current.waiting).toBeUndefined();

    act(() => {
      publishLogRows(result.current.store, testChatId('chat_auto_resume'), [
        lifecycleRow(0, 'admitted'),
        lifecycleRow(1, 'running'),
        logRow(2, {
          type: 'run.lifecycle',
          state: 'failed',
          attempt: 1,
          detail: { code: 'RATE_LIMITED', message: 'Wait.', status: 429, details: { retryAfterSeconds: 30 } },
        }),
      ]);
    });
    expect(result.current.waiting).toMatchObject({ kind: 'rateLimit', attempt: 1, delayMilliseconds: 30_000 });

    act(() => {
      publishLogRows(result.current.store, testChatId('chat_auto_resume'), [lifecycleRow(3, 'running')], 3);
    });
    expect(result.current.waiting).toBeUndefined();
    unpublish();
  });

  it('should surface approval and cancellation activity independently from the execution provider', () => {
    const { result } = renderHook(() => ({ composer: useChatComposer(), store: useChatSessionStore() }), {
      wrapper: createSessionWrapper(testChatId('chat_activity')),
    });

    act(() => {
      publishLogRows(result.current.store, testChatId('chat_activity'), [
        ...runningRows(stoppableRunId),
        logRow(2, {
          runId: stoppableRunId,
          type: 'interrupt.recorded',
          interruptId: 'i1',
          phase: 'requested',
          reason: 'approval',
        }),
      ]);
    });
    expect(result.current.composer.agentActivity).toBe('approval-required');

    act(() => {
      publishLogRows(
        result.current.store,
        testChatId('chat_activity'),
        [
          logRow(3, {
            runId: stoppableRunId,
            type: 'interrupt.recorded',
            interruptId: 'i1',
            phase: 'resolved',
            reason: 'approval',
          }),
        ],
        3,
      );
      result.current.composer.stop('stop-button');
    });
    expect(result.current.composer.agentActivity).toBe('stopping');
  });

  it('repaints the composer’s activity on a log read, through its added `subscribeProjection` (TD4’s wake table)', () => {
    const { result } = renderHook(() => ({ composer: useChatComposer(), store: useChatSessionStore() }), {
      wrapper: createSessionWrapper(testChatId('chat_activity_wake')),
    });
    act(() => {
      publishLogRows(result.current.store, testChatId('chat_activity_wake'), runningRows());
    });
    expect(result.current.composer.agentActivity).toBe('working');

    act(() => {
      publishLogRows(
        result.current.store,
        testChatId('chat_activity_wake'),
        [logRow(2, { type: 'interrupt.recorded', interruptId: 'i1', phase: 'requested', reason: 'approval' })],
        2,
      );
    });
    expect(result.current.composer.agentActivity).toBe('approval-required');
  });

  it('marks a projected run stopping locally when stop() is called', () => {
    const { result } = renderHook(() => ({ composer: useChatComposer(), store: useChatSessionStore() }), {
      wrapper: createSessionWrapper(testChatId('chat_stop')),
    });
    act(() => {
      publishLogRows(result.current.store, testChatId('chat_stop'), runningRows(stoppableRunId));
      result.current.composer.stop('stop-button');
    });
    expect(result.current.store.isStopping(testChatId('chat_stop'))).toBe(true);
    expect(result.current.composer.agentActivity).toBe('stopping');
  });

  // ── Session-backed model resolver (chat row preferred, cookie fallback,
  // dual-write on set) ──
  describe('model resolver', () => {
    it('should prefer a Tau Chat.activeExecution when present', async () => {
      harness.getChat.mockResolvedValue(
        makeChat({
          id: chatNameSchema.parse('chat_with_model'),
          activeExecution: { kind: 'tau', model: 'chat-local-model' },
        }),
      );

      const { result } = renderHook(() => useChatComposer(), {
        wrapper: createSessionWrapper(testChatId('chat_with_model')),
      });

      await waitFor(() => {
        expect(result.current.model.modelId).toBe('chat-local-model');
      });
      expect(result.current.model.model.id).toBe('chat-local-model');
    });

    it('should fall back to the cookie when Chat.activeExecution is undefined', async () => {
      harness.getChat.mockResolvedValue(makeChat({ id: chatNameSchema.parse('chat_no_model') }));

      const { result } = renderHook(() => useChatComposer(), {
        wrapper: createSessionWrapper(testChatId('chat_no_model')),
      });

      await waitFor(() => {
        expect(harness.getChat).toHaveBeenCalledWith(home, 'chat_no_model');
      });
      expect(result.current.model.modelId).toBe('cookie-model');
    });

    it('should dual-write (chat row + cookie) when setActiveModel is called', async () => {
      harness.getChat.mockResolvedValue(makeChat({ id: chatNameSchema.parse('chat_dual_write') }));

      const { result } = renderHook(() => useChatComposer(), {
        wrapper: createSessionWrapper(testChatId('chat_dual_write')),
      });

      await waitFor(() => {
        expect(result.current.model.modelId).toBe('cookie-model');
      });

      act(() => {
        result.current.model.setActiveModel(routeNewModel);
      });

      await waitFor(() => {
        expect(harness.patchChat).toHaveBeenCalledWith(home, 'chat_dual_write', 'activeExecution', {
          kind: 'tau',
          model: 'new-model',
        });
      });
      expect(harness.setSelectedModelId).toHaveBeenCalledWith('new-model');
    });

    it('should persist the chosen reasoning level on the chat execution, keeping its model', async () => {
      harness.getChat.mockResolvedValue(
        makeChat({
          id: chatNameSchema.parse('chat_effort'),
          activeExecution: { kind: 'tau', model: 'old-model', hostId: agentHostIdSchema.parse('dev_studio') },
        }),
      );

      const { result } = renderHook(() => useChatComposer(), {
        wrapper: createSessionWrapper(testChatId('chat_effort')),
      });

      await waitFor(() => {
        expect(result.current.model.modelId).toBe('old-model');
      });

      act(() => {
        result.current.model.setActiveEffort('low');
      });

      await waitFor(() => {
        expect(harness.patchChat).toHaveBeenCalledWith(home, 'chat_effort', 'activeExecution', {
          kind: 'tau',
          model: 'old-model',
          hostId: 'dev_studio',
          effort: 'low',
        });
      });
    });

    it('drops a persisted browser-host placement when the active model changes', async () => {
      const legacyExecution = { kind: 'tau', model: 'old-model', placement: 'browser-host' } as const;
      harness.getChat.mockResolvedValue(
        makeChat({
          id: chatNameSchema.parse('chat_browser_model'),
          activeExecution: legacyExecution,
        }),
      );

      const { result } = renderHook(() => useChatComposer(), {
        wrapper: createSessionWrapper(testChatId('chat_browser_model')),
      });

      await waitFor(() => {
        expect(result.current.model.modelId).toBe('old-model');
      });
      act(() => {
        result.current.model.setActiveModel(routeNewModel);
      });

      await waitFor(() => {
        // The browser host is the only Tau placement now: the pre-cutover
        // property still parses, and is dropped rather than propagated.
        expect(harness.patchChat).toHaveBeenCalledWith(home, 'chat_browser_model', 'activeExecution', {
          kind: 'tau',
          model: 'new-model',
        });
      });
    });
  });

  // ── Session-backed kernel resolver ──
  describe('kernel resolver', () => {
    it('should run a stored manual preference', async () => {
      harness.getChat.mockResolvedValue(
        makeChat({
          id: chatNameSchema.parse('chat_with_kernel'),
          activeKernel: 'manifold',
          kernelPreference: 'manifold',
        }),
      );

      const { result } = renderHook(() => useChatComposer(), {
        wrapper: createSessionWrapper(testChatId('chat_with_kernel')),
      });

      await waitFor(() => {
        expect(result.current.kernel.kernelId).toBe('manifold');
      });
      expect(result.current.kernel.kernel.id).toBe('manifold');
      expect(result.current.kernel.unavailableKernel).toBeUndefined();
    });

    it('should read a row with no kernel as Auto, running the cookie kernel until a model has an owner', async () => {
      harness.getChat.mockResolvedValue(makeChat({ id: chatNameSchema.parse('chat_no_kernel') }));

      const { result } = renderHook(() => useChatComposer(), {
        wrapper: createSessionWrapper(testChatId('chat_no_kernel')),
      });

      await waitFor(() => {
        expect(harness.getChat).toHaveBeenCalledWith(home, 'chat_no_kernel');
      });
      expect(result.current.kernel.kernelId).toBe('openscad');
      expect(result.current.kernel.preference).toBe('auto');
    });

    it('should heal a retired openscad chat value through the cookie fallback', async () => {
      harness.getChat.mockResolvedValue(
        makeChat({ id: chatNameSchema.parse('chat_retired_kernel'), activeKernel: 'openscad' }),
      );

      const { result } = renderHook(() => useChatComposer(), {
        wrapper: createSessionWrapper(testChatId('chat_retired_kernel')),
      });

      await waitFor(() => {
        expect(result.current.kernel.kernelId).toBe('openscad');
      });
      expect(result.current.kernel.kernel.id).toBe('openscad');
    });

    it('should run the cookie kernel beside a desktop-only chat kernel, keeping the chat’s preference', async () => {
      // Build123d needs a native runtime only Tau Desktop advertises; this runtime has none.
      harness.getChat.mockResolvedValue(
        makeChat({
          id: chatNameSchema.parse('chat_desktop_kernel'),
          activeKernel: 'build123d',
          kernelPreference: 'build123d',
        }),
      );

      const { result } = renderHook(() => useChatComposer(), {
        wrapper: createSessionWrapper(testChatId('chat_desktop_kernel')),
      });

      await waitFor(() => {
        expect(result.current.kernel.unavailableKernel?.id).toBe('build123d');
      });
      expect(result.current.kernel.kernel.id).toBe('openscad');
      expect(harness.patchChat).not.toHaveBeenCalledWith(
        home,
        'chat_desktop_kernel',
        'activeKernel',
        expect.anything(),
      );
      expect(harness.setKernel).not.toHaveBeenCalled();
    });

    it('should write the chat row’s kernel and preference, not the remembered Home selection, on setActiveKernel', async () => {
      harness.getChat.mockResolvedValue(makeChat({ id: chatNameSchema.parse('chat_kernel_dual_write') }));

      const { result } = renderHook(() => useChatComposer(), {
        wrapper: createSessionWrapper(testChatId('chat_kernel_dual_write')),
      });

      await waitFor(() => {
        expect(result.current.kernel.kernelId).toBe('openscad');
      });

      act(() => {
        result.current.kernel.setActiveKernel('manifold');
      });

      await waitFor(() => {
        expect(harness.patchChat).toHaveBeenCalledWith(home, 'chat_kernel_dual_write', 'activeKernel', 'manifold');
      });
      await waitFor(() => {
        expect(harness.patchChat).toHaveBeenCalledWith(home, 'chat_kernel_dual_write', 'kernelPreference', 'manifold');
      });
      expect(harness.setKernel).not.toHaveBeenCalled();
    });

    it('should read a legacy row that matches its owner as Auto, running the owner kernel', async () => {
      harness.owner = { kernel: 'replicad', entryPath: 'main.ts' };
      harness.getChat.mockResolvedValue(
        makeChat({ id: chatNameSchema.parse('chat_legacy_auto'), activeKernel: 'replicad' }),
      );

      const { result } = renderHook(() => useChatComposer(), {
        wrapper: createSessionWrapper(testChatId('chat_legacy_auto')),
      });

      await waitFor(() => {
        expect(result.current.kernel.kernelId).toBe('replicad');
      });
      expect(result.current.kernel.preference).toBe('auto');
    });

    it('should keep a legacy row that differs from its owner as that manual pick', async () => {
      harness.owner = { kernel: 'replicad', entryPath: 'main.ts' };
      harness.getChat.mockResolvedValue(
        makeChat({ id: chatNameSchema.parse('chat_legacy_manual'), activeKernel: 'manifold' }),
      );

      const { result } = renderHook(() => useChatComposer(), {
        wrapper: createSessionWrapper(testChatId('chat_legacy_manual')),
      });

      await waitFor(() => {
        expect(result.current.kernel.preference).toBe('manifold');
      });
      expect(result.current.kernel.kernelId).toBe('manifold');
    });

    it('should change only the chat on an in-chat pick, leaving the remembered Home selection', async () => {
      harness.getChat.mockResolvedValue(makeChat({ id: chatNameSchema.parse('chat_pick') }));

      const { result } = renderHook(() => useChatComposer(), {
        wrapper: createSessionWrapper(testChatId('chat_pick')),
      });

      await waitFor(() => {
        expect(result.current.kernel.preference).toBe('auto');
      });

      act(() => {
        result.current.kernel.setActivePreference('manifold');
      });

      await waitFor(() => {
        expect(harness.patchChat).toHaveBeenCalledWith(home, 'chat_pick', 'kernelPreference', 'manifold');
      });
      expect(result.current.kernel.preference).toBe('manifold');
      expect(harness.setKernel).not.toHaveBeenCalled();

      act(() => {
        result.current.kernel.setActivePreference('auto');
      });

      await waitFor(() => {
        expect(harness.patchChat).toHaveBeenCalledWith(home, 'chat_pick', 'kernelPreference', 'auto');
      });
      expect(harness.setKernel).not.toHaveBeenCalled();
    });
  });

  it('should throw with a descriptive message when useActiveChatSession is used outside any provider', () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect(() => renderHook(() => useActiveChatSession())).toThrow(/activechatprovider/i);
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  // Rewritten (P40): a project chat's draft lives in its composer record, not on the chat row (D2).
  it('should persist the draft to the chat’s composer record when chatId is defined', async () => {
    harness.getChat.mockResolvedValue(
      makeChat({ id: chatNameSchema.parse('chat_persist'), resourceId: storedProjectIdSchema.parse(projPersist) }),
    );
    vi.useFakeTimers({ shouldAdvanceTime: true });

    const { result } = renderHook(() => useActiveChatSession(), {
      wrapper: createSessionWrapper(testChatId('chat_persist'), projPersist),
    });

    act(() => {
      result.current.draftActorRef.send({ type: 'setDraftText', text: 'hello world' });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });

    await waitFor(() => {
      expect(readRecord(chatRecordPath(projPersist, 'chat_persist'))).toMatchObject({
        draft: { parts: [{ type: 'text', text: 'hello world' }] },
      });
    });
    expect(harness.patchChat).not.toHaveBeenCalledWith(
      fixtureWorkingCopyOf(projPersist),
      'chat_persist',
      'draft',
      expect.anything(),
    );
  });

  it.each([false, true])(
    'should preserve the viewer mount when switching to an evicted chat (retained target: %s)',
    async (isTargetRetained) => {
      const mounted = vi.fn();
      const disposed = vi.fn();
      const identities: string[][] = [];
      const stores: Array<ReturnType<typeof useChatSessionStore>> = [];

      function RetainedTarget(): ReactNode {
        const store = useChatSessionStore();
        stores.push(store);
        useEffect(() => {
          if (!isTargetRetained) {
            return;
          }
          store.acquire(testChatId('chat_new'), copyHome);
          return () => {
            store.release(testChatId('chat_new'));
          };
        }, [store]);
        return null;
      }

      function Viewer(): ReactNode {
        const session = useActiveChatSession();
        const store = useChatSessionStore();
        /* The session the view is handed is the store's session for the chat it names. */
        identities.push([
          session.activeChatId,
          store.get(session.activeChatId)?.persistenceActorRef === session.persistenceActorRef
            ? session.activeChatId
            : 'another session',
        ]);
        useEffect(() => {
          mounted();
          return disposed;
        }, []);
        return (
          <div role='img' aria-label='Project viewer'>
            {session.activeChatId}
          </div>
        );
      }

      function Surface({ chatId }: { readonly chatId: ChatId }): ReactNode {
        return (
          <ChatSessionStoreProvider>
            <RetainedTarget />
            <ActiveChatProvider chatId={chatId} projectId={copyHome}>
              <Viewer />
            </ActiveChatProvider>
          </ChatSessionStoreProvider>
        );
      }

      const { getByRole, rerender, unmount } = render(<Surface chatId={testChatId('chat_initial')} />);
      const viewer = getByRole('img', { name: 'Project viewer' });
      rerender(<Surface chatId={testChatId('chat_new')} />);
      await waitFor(() => {
        expect(getByRole('img', { name: 'Project viewer' })).toHaveTextContent('chat_new');
      });
      expect(getByRole('img', { name: 'Project viewer' })).toBe(viewer);
      expect(stores[0]?.get(testChatId('chat_initial'))).toBeUndefined();
      rerender(<Surface chatId={testChatId('chat_initial')} />);
      await waitFor(() => {
        expect(getByRole('img', { name: 'Project viewer' })).toHaveTextContent('chat_initial');
      });
      expect(getByRole('img', { name: 'Project viewer' })).toBe(viewer);
      expect(mounted).toHaveBeenCalledOnce();
      expect(disposed).not.toHaveBeenCalled();
      expect(identities.every(([activeId, instanceId]) => activeId === instanceId)).toBe(true);
      unmount();
      expect(disposed).toHaveBeenCalledOnce();
      expect(stores[0]?.get(testChatId('chat_initial'))).toBeUndefined();
      expect(stores[0]?.get(testChatId('chat_new'))).toBeUndefined();
    },
  );

  it('should keep the previous presentation until the destination transcript is hydrated', async () => {
    const metadata = Promise.withResolvers<Chat | undefined>();
    harness.getChat.mockImplementation(async (_workingCopyId: WorkingCopyId, id: string) =>
      id === 'chat_history' ? metadata.promise : undefined,
    );
    const seen: string[] = [];
    const stores: Array<ReturnType<typeof useChatSessionStore>> = [];
    function History(): ReactNode {
      const store = useChatSessionStore();
      stores.push(store);
      const session = useActiveChatSession();
      const messages = useChatSelector((state) => state.messages);
      const text = `${session.activeChatId}:${messages.map((message) => message.id).join(',')}`;
      seen.push(text);
      return <button type='button'>{text}</button>;
    }
    function Surface({ chatId }: { readonly chatId: ChatId }): ReactNode {
      return (
        <ChatSessionStoreProvider>
          <ActiveChatProvider chatId={chatId} projectId={copyHome}>
            <History />
          </ActiveChatProvider>
        </ChatSessionStoreProvider>
      );
    }
    const view = render(<Surface chatId={testChatId('chat_current')} />);
    await act(async () => {
      /* Read for the route's own copy of the chat, before the chat is opened there (audit row 22). */
      publishLogRows(stores[0]!, { routeKey: copyHome, chatId: testChatId('chat_history') }, [
        lifecycleRow(0, 'admitted'),
        logRow(1, {
          type: 'message.appended',
          message: { id: 'saved-message', role: 'user', content: 'Saved design' },
        }),
        lifecycleRow(2, 'completed'),
      ]);
    });
    view.rerender(<Surface chatId={testChatId('chat_history')} />);
    expect(view.getByRole('button')).toHaveTextContent('chat_current:');
    expect(view.getByRole('button').closest('[inert]')).not.toBeNull();
    await act(async () => {
      metadata.resolve(makeChat({ id: chatNameSchema.parse('chat_history') }));
    });
    await waitFor(() => {
      expect(view.getByRole('button')).toHaveTextContent('chat_history:saved-message');
    });
    expect(seen).not.toContain('chat_history:');
    expect(view.getByRole('button').closest('[inert]')).toBeNull();
    expect(stores[0]?.get(testChatId('chat_current'))).toBeUndefined();
    view.unmount();
    expect(stores[0]?.get(testChatId('chat_history'))).toBeUndefined();
  });

  it.each(['empty', 'error'] as const)(
    'should release superseded handoffs and publish a valid %s destination',
    async (outcome) => {
      const delayed = Promise.withResolvers<Chat | undefined>();
      harness.getChat.mockImplementation(async (_workingCopyId: WorkingCopyId, id: string) => {
        if (id === 'chat_slow') {
          return delayed.promise;
        }
        if (id === 'chat_final' && outcome === 'error') {
          throw new Error('Cannot read metadata');
        }
        return undefined;
      });
      const stores: Array<ReturnType<typeof useChatSessionStore>> = [];
      function Probe(): ReactNode {
        stores.push(useChatSessionStore());
        return <p>{useActiveChatSession().activeChatId}</p>;
      }
      function Surface({ chatId }: { readonly chatId: ChatId }): ReactNode {
        return (
          <ChatSessionStoreProvider>
            <ActiveChatProvider chatId={chatId} projectId={copyHome}>
              <Probe />
            </ActiveChatProvider>
          </ChatSessionStoreProvider>
        );
      }
      const view = render(<Surface chatId={testChatId('chat_current')} />);
      view.rerender(<Surface chatId={testChatId('chat_slow')} />);
      view.rerender(<Surface chatId={testChatId('chat_final')} />);
      await waitFor(() => {
        expect(view.getByText('chat_final')).toBeTruthy();
      });
      expect(stores[0]?.get(testChatId('chat_slow'))).toBeUndefined();
      expect(stores[0]?.get(testChatId('chat_current'))).toBeUndefined();
      await act(async () => {
        delayed.resolve(undefined);
      });
      expect(view.getByText('chat_final')).toBeTruthy();
      view.unmount();
      expect(stores[0]?.get(testChatId('chat_final'))).toBeUndefined();
    },
  );

  it('should switch draft state cleanly when chatId prop changes', async () => {
    function Probe(): ReactNode {
      return null;
    }

    const { rerender } = render(
      <ChatSessionStoreProvider>
        <ActiveChatProvider chatId={testChatId('chat_first')} projectId={copyHome}>
          <Probe />
        </ActiveChatProvider>
      </ChatSessionStoreProvider>,
    );

    expect(harness.getChat).toHaveBeenCalledWith(home, 'chat_first');

    rerender(
      <ChatSessionStoreProvider>
        <ActiveChatProvider chatId={testChatId('chat_second')} projectId={copyHome}>
          <Probe />
        </ActiveChatProvider>
      </ChatSessionStoreProvider>,
    );

    await waitFor(() => {
      expect(harness.getChat).toHaveBeenCalledWith(home, 'chat_second');
    });
  });

  // Rewritten (P40): the draft hydrates from the chat's composer record once the chat names its project (D7).
  it('should hydrate the draft from the chat’s composer record when one exists', async () => {
    writeRecord(
      { version: 1, draft: textDraft('preserved homepage draft') },
      chatRecordPath(projLoad, 'chat_with_draft'),
    );
    harness.getChat.mockResolvedValue(
      makeChat({ id: chatNameSchema.parse('chat_with_draft'), resourceId: storedProjectIdSchema.parse(projLoad) }),
    );

    const { result } = renderHook(() => useActiveChatSession(), {
      wrapper: createSessionWrapper(testChatId('chat_with_draft'), projLoad),
    });

    await waitFor(() => {
      expect(result.current.draftActorRef.getSnapshot().context.draftText).toBe('preserved homepage draft');
    });
  });

  describe('imageResizeFailed toast subscriber', () => {
    it('should emit toast.error when the draft actor emits imageResizeFailed', async () => {
      harness.resize.mockRejectedValueOnce(new Error('boom'));

      const { result } = renderHook(() => useActiveChatSession(), {
        wrapper: createSessionWrapper(testChatId('chat_toast')),
      });

      act(() => {
        result.current.draftActorRef.send({
          type: 'addDraftAttachment',
          dataUrl: 'data:image/png;base64,raw',
          model: testModel,
        });
      });

      await waitFor(() => {
        expect(harness.toastError).toHaveBeenCalledOnce();
      });
      expect(harness.toastError).toHaveBeenCalledWith("Couldn't attach this image", expect.any(Object));
    });

    // Rewritten (P40): the resized image is stored through the session's real store actor, into the chat's record directory.
    it('should not toast on successful resize', async () => {
      harness.resize.mockResolvedValueOnce('data:image/jpeg;base64,resized');
      harness.getChat.mockResolvedValue(
        makeChat({ id: chatNameSchema.parse('chat_no_toast'), resourceId: storedProjectIdSchema.parse(projToast) }),
      );

      const { result } = renderHook(() => useActiveChatSession(), {
        wrapper: createSessionWrapper(testChatId('chat_no_toast'), projToast),
      });

      act(() => {
        result.current.draftActorRef.send({
          type: 'addDraftAttachment',
          dataUrl: 'data:image/png;base64,raw',
          model: testModel,
        });
      });

      // Rewritten (W4 rename): a resized image is now stored and referenced, not kept as its data URL.
      await waitFor(() => {
        expect(result.current.draftActorRef.getSnapshot().context.draftAttachments).toEqual([
          expect.objectContaining({ mediaType: 'image/jpeg' }),
        ]);
      });
      const [stored] = result.current.draftActorRef.getSnapshot().context.draftAttachments;
      expect(
        harness.homeFiles.has(`/.tau/composers/chats/${projToast}/chat_no_toast/attachments/${stored!.hash}.jpg`),
      ).toBe(true);

      expect(harness.toastError).not.toHaveBeenCalled();
    });
  });
});
