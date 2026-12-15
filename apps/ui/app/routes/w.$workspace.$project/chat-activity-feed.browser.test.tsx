import { routeKeyFixture } from '#machines/route-key.fixture.js';
import '#styles/global.css';
import { ResponsiveSurfaceProvider } from '@taucad/ui/hooks/use-mobile';
import { MemoryRouter } from 'react-router';
import { cleanup, render, screen } from '@testing-library/react';
import { cdp, page, userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MyMessagePart, MyUIMessage } from '@taucad/chat';
import { exportVariantOf } from '@taucad/chat/rpc';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { findLatestTaskList } from '@taucad/chat-ui/utils/task-list-source';
import { selectLiveLine } from '@taucad/chat-ui/utils/chat-live-line';
import type { ChatSidebarState } from '@taucad/chat-ui/types/chat-sidebar.types';
import { chatBlockStackClassName, chatRowClassName } from '@taucad/chat-ui/components/chat-block-stack';
import { FileManagerContext } from '@taucad/ui-core/contexts/file-manager-context';
import type { FileManagerContextValue } from '@taucad/ui-core/contexts/file-manager-context';
import { ProjectContext } from '@taucad/ui-core/contexts/project-context';
import type { ProjectContextValue } from '@taucad/ui-core/contexts/project-context';
import { thumbnailAssets } from '@taucad/tau-examples/thumbnails';
import { createActor, createMachine } from 'xstate';
import { base64ToUint8Array } from 'uint8array-extras';
import { ChatAttachmentDirectoriesContext } from '#components/chat/attachment-preview.js';
import {
  assertChatRowRhythm,
  probeChatRowRhythm,
  stackBlocks,
} from '#routes/w.$workspace.$project/chat-row-rhythm.probe.js';

const keyProjectFeed = routeKeyFixture('project-feed');

/**
 * Review screenshots of the activity feed (chat activity feed blueprint): every line state the transcript draws, with
 * the production `ChatMessage`, renderer map, cards and styles, and only the chat store and run state stubbed.
 *
 * Each scene asserts the contract it shows before it is captured: one live line at most, present tense only on it,
 * a summary line for a single row, the latest three thumbnails and the count of earlier ones. Every capture also runs
 * the row-rhythm probe (`chat-row-rhythm.probe.ts`, closeout X10): the answer's blocks stand 8 px apart with no margin
 * of their own, and every row is its fixed box.
 */

type ChatStatus = 'ready' | 'streaming' | 'submitted' | 'error';

const chat = vi.hoisted(() => ({
  messages: [] as MyUIMessage[],
  status: 'ready' as ChatStatus,
  run: 'working' as ChatSidebarState | undefined,
}));

const chatState = () => ({
  messages: chat.messages,
  messagesById: new Map(chat.messages.map((message) => [message.id, message])),
  messageEdits: {},
  messageOrder: chat.messages.map((message) => message.id),
  latestTaskList: findLatestTaskList(chat.messages),
  status: chat.status,
  departingMessageId: undefined,
  hostWait: undefined,
});

vi.mock('#hooks/use-chat.js', () => ({
  useChatContext: () => ({ activeChatId: 'chat-feed' }),
  useChatSelector<T>(selector: (state: ReturnType<typeof chatState>) => T): T {
    return selector(chatState());
  },
  useChatActions: () => ({
    editMessage: () => undefined,
    startEditingMessage: () => undefined,
    exitEditMode: () => undefined,
    stop: () => undefined,
  }),
}));
vi.mock('#hooks/use-sidebar-status.js', () => ({
  useChatSidebarStatus: () =>
    chat.run === undefined
      ? undefined
      : {
          state: chat.run,
          unread: false,
          toolName: undefined,
          pendingApprovalCount: 0,
          failureReason: undefined,
          branch: undefined,
          dirty: false,
        },
}));
vi.mock('#chat-clients/use-cad-chat-client.js', () => ({
  useCadChatClient: () => ({ submit: () => undefined, edit: () => undefined, stop: () => undefined }),
}));
vi.mock('#hooks/use-skills-catalog.js', () => ({ useSkillsCatalog: () => [] }));
/* The page's workbench, as an arrangement card reads it: the layout this page shows, and the views it can name. */
const workbench = vi.hoisted(() => ({
  snapshot: undefined as unknown,
  views: new Map<string, unknown>([
    [
      'v-c474914e',
      { name: 'Strand house', entryPath: 'models/strand-house.ts', camera: { kind: 'preset', preset: 'isometric' } },
    ],
    [
      'floor-plan',
      { name: 'Floor plan', entryPath: 'models/strand-house.ts', camera: { kind: 'preset', preset: 'top' } },
    ],
    [
      'reading-chair',
      { name: 'Reading chair', entryPath: 'models/reading-chair.ts', camera: { kind: 'preset', preset: 'isometric' } },
    ],
    [
      'chair-profile',
      { name: 'Chair profile', entryPath: 'models/reading-chair.ts', camera: { kind: 'preset', preset: 'right' } },
    ],
  ]),
}));
const kernels = vi.hoisted(() => ({ units: new Map<string, unknown>() }));
vi.mock('#hooks/use-project.js', () => ({
  useProject: () => ({
    routeKey: 'project-feed',
    appliedWorkbenchRevisions: new Map(),
    appliedEntryRevisions: new Map(),
    viewRecords: workbench.views,
    editorRef: { send: () => undefined },
    /* The main entry's CAD actor: the kernels it holds say which delivered models open in the viewer. */
    mainEntryPath: 'main.ts',
    geometryUnits: kernels.units,
    projectRef: { send: () => undefined, getSnapshot: () => ({ context: { geometryUnits: new Map() } }) },
  }),
}));
/*
 * The project's files as the delivery card and the carousel read them: bytes by absolute path, and the size a stat finds
 * by project path (a size, gone, or not on this device yet). A path the scene did not set stats as the receipt sent it.
 */
const project = vi.hoisted(() => ({
  bytes: new Map<string, Uint8Array<ArrayBuffer>>(),
  sizes: new Map<string, number | 'missing' | 'pending'>(),
  readRaw: [] as string[],
}));
vi.mock('#hooks/use-file-manager.js', () => {
  const manager = {
    async readRawBytes(path: string) {
      project.readRaw.push(path);
      return new Uint8Array([1, 2, 3]);
    },
    async stat(path: string) {
      const size = project.sizes.get(path);
      if (size === 'missing') {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      }
      return size === 'pending'
        ? { type: 'file', size: 1, mtimeMs: 0, pending: true }
        : { type: 'file', size: size ?? 0, mtimeMs: 0 };
    },
    recordFiles: {
      readFile: async (path: string) => project.bytes.get(path) ?? new Uint8Array(),
      exists: async (path: string) => project.bytes.has(path),
    },
  };
  return { useFileManager: () => manager, useOptionalFileManager: () => manager };
});
// The answer's action row (rating, usage) is not part of the feed under review.
vi.mock('#routes/w.$workspace.$project/chat-message-rating.js', () => ({ ChatMessageRating: () => null }));
vi.mock('#routes/w.$workspace.$project/chat-message-data-usage.js', () => ({ ChatMessageDataUsage: () => null }));
vi.mock('#routes/w.$workspace.$project/project-workspace-context.js', () => ({
  useProjectWorkspace: () => ({ openPanel: () => undefined }),
  useWorkbenchLayoutController: () => ({
    snapshot: () => workbench.snapshot,
    subscribe: () => () => undefined,
    restorePreviousArrangement: async () => false,
  }),
}));

const { ChatMessage } = await import('#routes/w.$workspace.$project/chat-message.js');
const { ChatMessagePlanning } = await import('#routes/w.$workspace.$project/chat-message-planning.js');
const { ChatMessageBoundary } = await import('#routes/w.$workspace.$project/chat-part.js');
const { ChatImageCarouselProvider } = await import('#routes/w.$workspace.$project/chat-image-carousel.js');
const { ChatMessageDividers, FirstUnseenMessageContext } =
  await import('#routes/w.$workspace.$project/chat-transcript-dividers.js');

const evidence = '../../../../../out/research/chat-activity-feed/screenshots';
const second = 1000;

/** A render-like image: a shaded part on a backdrop, so a thumbnail reads like a capture rather than a swatch. */
const renderImage = (hue: number, label: string): string => {
  const canvas = document.createElement('canvas');
  canvas.width = 320;
  canvas.height = 220;
  const context = canvas.getContext('2d')!;
  const backdrop = context.createLinearGradient(0, 0, 0, canvas.height);
  backdrop.addColorStop(0, `hsl(${String(hue)} 25% 92%)`);
  backdrop.addColorStop(1, `hsl(${String(hue)} 20% 78%)`);
  context.fillStyle = backdrop;
  context.fillRect(0, 0, canvas.width, canvas.height);
  const body = context.createLinearGradient(90, 50, 230, 170);
  body.addColorStop(0, `hsl(${String(hue)} 55% 62%)`);
  body.addColorStop(1, `hsl(${String(hue)} 50% 34%)`);
  context.fillStyle = body;
  context.beginPath();
  context.moveTo(160, 40);
  context.lineTo(250, 90);
  context.lineTo(250, 160);
  context.lineTo(160, 190);
  context.lineTo(70, 160);
  context.lineTo(70, 90);
  context.closePath();
  context.fill();
  // oxlint-disable-next-line tau-lint/no-hardcoded-color -- a canvas fixture image, not UI styling
  context.fillStyle = 'rgb(255 255 255 / 0.85)';
  context.font = '600 20px sans-serif';
  context.fillText(label, 14, 30);
  return canvas.toDataURL('image/png');
};

const text = (value: string, state: 'done' | 'streaming' = 'done'): MyMessagePart => ({
  type: 'text',
  text: value,
  state,
});
const thought = (value: string, state: 'done' | 'streaming' = 'done'): MyMessagePart => ({
  type: 'reasoning',
  text: value,
  state,
});
/** A settled thought that took `seconds`, as the agent host stamps its interval. */
const timedThought = (value: string, seconds: number): MyMessagePart => ({
  type: 'reasoning',
  text: value,
  state: 'done',
  providerMetadata: { common: { reasoningStartedAtMs: 0, reasoningEndedAtMs: seconds * 1000 } },
});
const readFile = (id: string, file: string, isRunning = false): MyMessagePart =>
  isRunning
    ? { type: 'tool-read_file', toolCallId: id, state: 'input-available', input: { targetFile: file } }
    : {
        type: 'tool-read_file',
        toolCallId: id,
        state: 'output-available',
        input: { targetFile: file },
        output: { content: 'cube([20, 20, 4]);', size: 18, contentKind: 'text', totalLines: 1 },
      };
const capture = (id: string, images: readonly string[], isRunning = false): MyMessagePart =>
  isRunning
    ? {
        type: 'tool-screenshot',
        toolCallId: id,
        state: 'input-available',
        input: { angles: ['front', 'back', 'right', 'left', 'top', 'bottom'], targetFile: 'main.scad' },
      }
    : {
        type: 'tool-screenshot',
        toolCallId: id,
        state: 'output-available',
        input: { angles: ['front', 'back', 'right', 'left', 'top', 'bottom'], targetFile: 'main.scad' },
        output: { images: images.map((dataUrl, index) => ({ view: '3d', angle: angles[index % 7], dataUrl })) },
      };
const angles = ['isometric', 'front', 'top', 'right', 'left', 'back', 'bottom'] as const;
const command = (id: string, title: string, isRunning = false): MyMessagePart =>
  isRunning
    ? {
        type: 'dynamic-tool',
        toolName: 'exec',
        toolCallId: id,
        state: 'input-available',
        input: { command: title },
        toolMetadata: { tau: { kind: 'execute', title } },
      }
    : {
        type: 'dynamic-tool',
        toolName: 'exec',
        toolCallId: id,
        state: 'output-available',
        input: { command: title },
        // eslint-disable-next-line @typescript-eslint/naming-convention -- the exec tool's wire output keys.
        output: { formatted_output: 'ok', exit_code: 0 },
        toolMetadata: { tau: { kind: 'execute', title } },
      };
const failedCommand = (id: string, title: string): MyMessagePart => ({
  type: 'dynamic-tool',
  toolName: 'exec',
  toolCallId: id,
  state: 'output-error',
  input: { command: title },
  errorText: 'exit 1',
  toolMetadata: { tau: { kind: 'execute', title } },
});

let requestCount = 0;
const request = (
  startedAgo: number,
  words = 'Add mounting holes to the bracket and check the wall thickness.',
): MyUIMessage => {
  requestCount += 1;
  return {
    id: `request-${String(requestCount)}`,
    role: 'user',
    parts: [{ type: 'text', text: words, state: 'done' }],
    metadata: { createdAt: Date.now() - startedAgo },
  };
};
let answerCount = 0;
const answer = (
  parts: MyMessagePart[],
  options: { readonly startedAgo?: number; readonly endedAt?: number } = {},
): MyUIMessage => {
  answerCount += 1;
  return {
    // A fresh id per scene: a turn whose line a reader opened keeps that turn unfolded for the page's life.
    id: `answer-${String(answerCount)}`,
    role: 'assistant',
    parts,
    metadata: {
      createdAt: Date.now() - (options.startedAgo ?? 0),
      ...(options.endedAt === undefined ? {} : { endedAt: options.endedAt }),
    },
  } as unknown as MyUIMessage;
};

type Scene = Readonly<{
  messages: MyUIMessage[];
  status: ChatStatus;
  run: ChatSidebarState | undefined;
  /** Draw every message with its dividers, as the transcript does, instead of only the answers. */
  transcript?: boolean;
  /** The message the `New` divider precedes. */
  firstUnseen?: string;
  /** The pane's width in CSS pixels: 440 is a narrow chat lane, 640 a roomy one. */
  width?: number;
  /** Lay the chat out as a phone does. */
  isMobile?: boolean;
}>;

let rerenderScene: (messages: MyUIMessage[]) => void = () => undefined;

/** The project the feed belongs to, and the chat's attachment directory inside it. */
const projectRoot = '/projects/project-feed';
const attachmentDirectories = { transcript: `${projectRoot}/.tau/chats/chat-feed/attachments`, composer: '/composer' };
/** What the transcript asked of the project: the models it opened in the viewer. */
const opened: string[] = [];
const projectFiles: FileManagerContextValue = {
  whenServicesReady: vi.fn<FileManagerContextValue['whenServicesReady']>(),
  writeFile: async () => undefined,
  readFile: async () => new Uint8Array(),
  exists: async () => true,
  recordFiles: {
    readFile: async (path: string) => {
      const bytes = project.bytes.get(path);
      if (bytes === undefined) {
        throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
      }
      return bytes;
    },
    writeFile: async () => undefined,
    exists: async (path: string) => project.bytes.has(path),
    readdir: async () => [],
    unlink: async () => undefined,
    rmdir: async () => undefined,
  },
};
const projectContext: ProjectContextValue = {
  routeKey: keyProjectFeed,
  cloudProjectId: undefined,
  projectRef: {
    send(event) {
      opened.push(event.entryPath);
    },
  },
  editorRef: { send: () => undefined },
  /* No scene names a component, so nothing reads or drives the model's selection. */
  modelInteractionRef: {
    getSnapshot: () => ({ context: { unitsById: {} } }),
    subscribe: () => ({ unsubscribe: () => undefined }),
    send: () => undefined,
  },
};
/* The runtime's kernels, as the main entry's CAD actor holds them: STEP through OpenCascade, meshes through assimp. */
kernels.units.set(
  'main.ts',
  createActor(
    createMachine({
      context: {
        capabilities: {
          registrations: [
            { kind: 'kernel', extensions: ['step', 'stp'] },
            { kind: 'kernel', extensions: ['stl', '3mf', 'glb'] },
          ],
        },
      },
    }),
  ).start(),
);

const mount = (scene: Scene, theme: 'light' | 'dark' = 'light'): HTMLElement => {
  chat.messages = scene.messages;
  chat.status = scene.status;
  chat.run = scene.run;
  document.documentElement.classList.toggle('dark', theme === 'dark');
  const tree = (): React.JSX.Element => (
    <MemoryRouter>
      <FileManagerContext value={projectFiles}>
        <ProjectContext value={projectContext}>
          <ChatAttachmentDirectoriesContext value={attachmentDirectories}>
            <TooltipProvider>
              <ResponsiveSurfaceProvider isMobile={scene.isMobile ?? false} container={undefined}>
                <ChatImageCarouselProvider>
                  <div
                    data-testid='frame'
                    className='bg-background py-3 text-foreground'
                    style={{ width: scene.width ?? 440 }}
                  >
                    <FirstUnseenMessageContext value={scene.firstUnseen}>
                      <div className='mx-auto flex w-[calc(100%_-_1rem)] flex-col gap-1'>
                        {scene.messages
                          .filter((message) => scene.transcript === true || message.role === 'assistant')
                          .map((message) => (
                            <div key={message.id} className='contents'>
                              {scene.transcript === true ? <ChatMessageDividers messageId={message.id} /> : null}
                              <ChatMessageBoundary messageId={message.id}>
                                <ChatMessage messageId={message.id} />
                              </ChatMessageBoundary>
                            </div>
                          ))}
                        {/* The latest turn's standalone live line, always mounted, as `ChatTurnGroup` draws it. */}
                        <ChatMessagePlanning />
                      </div>
                    </FirstUnseenMessageContext>
                  </div>
                </ChatImageCarouselProvider>
              </ResponsiveSurfaceProvider>
            </TooltipProvider>
          </ChatAttachmentDirectoriesContext>
        </ProjectContext>
      </FileManagerContext>
    </MemoryRouter>
  );
  const view = render(tree());
  /* The store's next state, drawn as the store would: the transcript reads the messages again. */
  rerenderScene = (messages: MyUIMessage[]): void => {
    chat.messages = messages;
    view.rerender(tree());
  };
  return screen.getByTestId('frame');
};

const shoot = async (name: string): Promise<void> => {
  // Let lazy chunks (the liquid-metal spinner) and images settle before the capture.
  await new Promise((resolve) => {
    setTimeout(resolve, 600);
  });
  const frame = screen.getByTestId('frame');
  await page.screenshot({ element: frame, path: `${evidence}/${name}.png` });
  assertOneLiveLine(name);
  // Every frame holds the row rhythm (X10): captured first, so a frame that breaks it can be looked at.
  assertChatRowRhythm(name, { root: frame });
};

const open = async (name: RegExp | string): Promise<void> => {
  await page.getByRole('button', { name }).first().click();
};

const liveLines = (): Element[] => [...document.querySelectorAll('[data-slot="activity-status"]')];

/**
 * The transcript draws exactly the live lines its state has: one while the turn is live, wherever `selectLiveLine`
 * places it, and none once it settles. A renderer that draws nothing (an answer holding only `step-start`, a phone's
 * hidden task card, a failed message) must never take the line with it (#3611).
 */
const assertOneLiveLine = (name: string): void => {
  const last = chat.messages.at(-1);
  const answer = last?.role === 'assistant' ? last : undefined;
  const promotedPart = findLatestTaskList(chat.messages)?.part;
  const { placement } = selectLiveLine({
    runState: chat.run,
    chatStatus: chat.status,
    ...(answer === undefined ? {} : { parts: answer.parts, answer }),
    ...(promotedPart === undefined ? {} : { promotedPart }),
  });
  expect(liveLines(), `${name}: live lines`).toHaveLength(placement.at === 'none' ? 0 : 1);
};

const images = Array.from({ length: 8 }, (_, index) => renderImage(200 + index * 22, `view ${String(index + 1)}`));

afterEach(() => {
  workbench.snapshot = undefined;
  cleanup();
  document.documentElement.classList.remove('dark');
});

describe('Activity feed screenshots', () => {
  it('00: a turn holds exactly one live line from its first chunk to its answer, with nothing in between (#3611)', async () => {
    const started = request(second);
    /* The answer as the host streams it, frame by frame; each frame is the store's next state. */
    const turn = [
      [{ type: 'step-start' }] as MyMessagePart[],
      [{ type: 'step-start' }, thought('', 'streaming')] as MyMessagePart[],
      [{ type: 'step-start' }, thought('**Sizing the blade**', 'streaming')] as MyMessagePart[],
      [{ type: 'step-start' }, thought('**Sizing the blade**'), readFile('r1', 'main.ts', true)] as MyMessagePart[],
      [{ type: 'step-start' }, thought('**Sizing the blade**'), readFile('r1', 'main.ts')] as MyMessagePart[],
      [
        { type: 'step-start' },
        thought('**Sizing the blade**'),
        readFile('r1', 'main.ts'),
        text('The shovel is', 'streaming'),
      ] as MyMessagePart[],
    ];
    const live = answer(turn[0]!);
    mount({ messages: [started], status: 'submitted', run: 'queued' });
    assertOneLiveLine('00 sent');
    expect(screen.getByRole('status', { name: 'Current activity' })).toHaveTextContent('Planning next moves');
    /* Each frame is drawn afresh: the stubbed store does not notify the memoized message, as the real one does. */
    for (const [index, parts] of turn.entries()) {
      cleanup();
      mount({
        messages: [started, { ...live, parts }],
        status: 'streaming',
        run: 'working',
      });
      assertOneLiveLine(`00 frame ${String(index)}`);
    }
    cleanup();
    mount({
      messages: [
        started,
        {
          ...live,
          parts: [...turn.at(-1)!.slice(0, -1), text('The shovel is done.')],
        },
      ],
      status: 'ready',
      run: 'done',
    });
    expect(liveLines()).toHaveLength(0);
    /* The first chunk holds only `step-start`: the line stands at the turn's end, saying the turn is under way. */
    cleanup();
    mount({
      messages: [started, { ...live, parts: turn[0]! }],
      status: 'streaming',
      run: 'working',
    });
    expect(liveLines()).toHaveLength(1);
    expect(screen.getByRole('status', { name: 'Current activity' })).toHaveTextContent('Planning next moves');
    await shoot('00-live-first-chunk');
  });

  it('01: a single settled tool call still gets its own summary line, opening to its row', async () => {
    mount({
      messages: [
        request(40 * second),
        answer([
          text('Reading the model first.'),
          readFile('r1', 'main.scad'),
          text('The bracket is a single cube today.'),
        ]),
      ],
      status: 'ready',
      run: 'done',
    });
    const line = screen.getByRole('button', { name: 'Read files' });
    expect(line.firstElementChild).toHaveAttribute('data-slot', 'activity-line-label');
    await shoot('01-single-tool-collapsed');
    await open('Read files');
    expect(screen.getByRole('region', { name: 'Read files details' })).toBeVisible();
    await shoot('01-single-tool-expanded');
  });

  const fiveImageTurn = (width: number): Scene => ({
    messages: [
      request(90 * second),
      answer([
        text('Capturing the views to check the holes.'),
        readFile('r1', 'main.scad'),
        capture('s1', images.slice(0, 2)),
        command('c1', 'pnpm geospec run'),
        capture('s2', images.slice(2, 5)),
        text('All four holes clear the walls by at least 3 mm.'),
      ]),
    ],
    status: 'ready',
    run: 'done',
    width,
  });
  const visibleThumbnails = (): { images: number; count: string } => {
    const thumbnails = document.querySelector<HTMLElement>(
      '[data-slot="activity-group"] > [data-slot="chat-row"] > button [data-slot="media-thumbnails"]',
    )!;
    const isShown = (element: Element): boolean => element.getClientRects().length > 0;
    return {
      images: [...thumbnails.querySelectorAll('img')].filter((image) => isShown(image)).length,
      count: [...thumbnails.querySelectorAll('[data-slot^="media-thumbnails-more"]')]
        .filter((element) => isShown(element))
        .map((element) => element.textContent)
        .join(''),
    };
  };

  it('02: a settled group previews its latest three images with a count of the earlier ones', async () => {
    mount(fiveImageTurn(640));
    expect(visibleThumbnails()).toEqual({ images: 3, count: '+2' });
    await shoot('02-images-collapsed');
    await open(/^Read files, captured images, ran commands/u);
    await shoot('02-images-expanded');
    // Every preview shares one right edge: 4px inside the box, twice the 2px above and below a row's image.
    const box = document.querySelector('[data-slot="activity-rows"]')!.getBoundingClientRect();
    const previews = [...document.querySelectorAll('[data-slot="media-thumbnails"]')].map((preview) =>
      preview.getBoundingClientRect(),
    );
    expect(new Set(previews.map((preview) => box.right - 1 - preview.right))).toEqual(new Set([4]));
    const rowPreview = document.querySelector('[data-slot="activity-row"] [data-slot="media-thumbnails"]')!;
    const row = rowPreview.closest('[data-slot="activity-row"]')!.getBoundingClientRect();
    expect(row.bottom - rowPreview.getBoundingClientRect().bottom).toBe(2);
  });

  it('02b: a narrow pane previews the latest two, and the count takes the third', async () => {
    mount(fiveImageTurn(440));
    expect(visibleThumbnails()).toEqual({ images: 2, count: '+3' });
    await shoot('02b-images-collapsed-narrow');
  });

  it('03: the live line is the trailing group: spinner, present tense, time, chevron, latest images', async () => {
    mount({
      messages: [
        request(72 * second),
        answer([
          text('Checking the current geometry before editing.'),
          readFile('r1', 'main.scad'),
          capture('s1', images.slice(0, 4)),
          readFile('r2', 'holes.scad', true),
        ]),
      ],
      status: 'streaming',
      run: 'tool',
    });
    expect(liveLines()).toHaveLength(1);
    const line = document.querySelector<HTMLElement>(
      '[data-slot="activity-group"][data-live] > [data-slot="chat-row"] > button',
    )!;
    expect(line).toHaveAccessibleName('Reading files');
    expect(line.querySelector('[data-slot="activity-elapsed"]')?.textContent).toMatch(/^1m 1\ds$/u);
    expect(line).toHaveAttribute('aria-busy', 'true');
    // The composer status's gap-3 between the spinner's slot and the words, and the words stay muted when hovered.
    const glyph = line.querySelector('[data-slot="activity-leading"] > *')!.getBoundingClientRect();
    const words = line.querySelector('[data-slot="activity-line-label"]')!.getBoundingClientRect();
    expect(words.left - glyph.right).toBe(12);
    const resting = getComputedStyle(line).color;
    await page.elementLocator(line).hover();
    expect(getComputedStyle(line).color).toBe(resting);
    await shoot('03-live-tool-running');
    await open('Reading files');
    // What an opened line reveals stands as far below it as the prose above stands from the line: the stack's gap.
    const group = line.closest('[data-slot="activity-group"]')!;
    const row = group.querySelector('[data-slot="chat-row"]')!.getBoundingClientRect();
    const rows = group.querySelector('[data-slot="activity-rows"]')!.getBoundingClientRect();
    const prose = group.previousElementSibling!.getBoundingClientRect();
    expect(rows.top - row.bottom).toBe(8);
    expect(row.top - prose.bottom).toBe(8);
    await shoot('03-live-tool-running-expanded');
  });

  it('04: between tool calls the same line says what the turn is doing', async () => {
    mount({
      messages: [
        request(367 * second),
        answer([
          text('The audit search is still queued. Meanwhile I am looking at the wall thickness.'),
          readFile('r1', 'main.scad'),
          command('c1', 'pnpm geospec run'),
          capture('s1', images.slice(0, 1)),
          thought('Comparing the hole spacing with the wall offsets', 'streaming'),
        ]),
      ],
      status: 'streaming',
      run: 'working',
    });
    expect(liveLines()).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Thinking' })).toBeVisible();
    expect(screen.getByRole('status', { name: 'Current activity' })).toHaveTextContent('Thinking');
    await shoot('04-live-thinking-between-steps');
    // Opened, every row reads at the line's size and height, the live thought among them.
    await open('Thinking');
    const rows = [...document.querySelectorAll('[data-slot="activity-rows"] > [data-slot="activity-row"]')];
    // Each row's line is the element holding its glyph.
    const lines = rows.map((row) => row.querySelector('svg')!.parentElement!);
    expect(new Set(lines.map((element) => getComputedStyle(element).fontSize))).toEqual(new Set(['14px']));
    expect(new Set(lines.map((element) => element.getBoundingClientRect().height))).toEqual(new Set([24]));
    await shoot('04-live-thinking-expanded');
  });

  it('05: a turn that is only thinking shows the live line on its thought', async () => {
    mount({
      messages: [request(8 * second), answer([thought('Working out where the holes should go', 'streaming')])],
      status: 'streaming',
      run: 'working',
    });
    expect(liveLines()).toHaveLength(1);
    await shoot('05-live-thought-only');
  });

  it('06: while the answer streams, its own words are the only sign of work: no line beneath them', async () => {
    mount({
      messages: [
        request(125 * second),
        answer([
          readFile('r1', 'main.scad'),
          capture('s1', images.slice(0, 2)),
          text('I added four M4 clearance holes, 6 mm in from each corner, and', 'streaming'),
        ]),
      ],
      status: 'streaming',
      run: 'working',
    });
    expect(liveLines()).toHaveLength(0);
    expect(document.querySelector('[data-slot="activity-live-line"]')).toBeNull();
    expect(screen.getByRole('button', { name: 'Read files, captured images' })).not.toHaveAttribute('aria-busy');
    // The answer being written has no copy or time row yet: it comes with the turn's end.
    expect(screen.queryByRole('button', { name: 'Copy message' })).toBeNull();
    await shoot('06-answer-streaming');
  });

  it('07: a turn waiting on the person pauses its line', async () => {
    mount({
      messages: [
        request(48 * second),
        answer([
          text('I need to run the formatter on the project.'),
          {
            type: 'dynamic-tool',
            toolName: 'exec',
            toolCallId: 'c1',
            state: 'approval-requested',
            input: { command: 'pnpm format' },
            approval: { id: 'approval-1' },
            toolMetadata: { tau: { kind: 'execute', title: 'pnpm format' } },
          } as unknown as MyMessagePart,
        ]),
      ],
      status: 'streaming',
      run: 'approval',
    });
    expect(liveLines()).toHaveLength(1);
    expect(screen.getByRole('status', { name: 'Current activity' })).toHaveTextContent('Waiting for approval');
    expect(document.querySelector('[data-slot="activity-waiting"]')).not.toBeNull();
    await shoot('07-live-waiting-approval');
  });

  it('08: before the answer streams, the turn tail carries the live line', async () => {
    mount({ messages: [request(2 * second)], status: 'submitted', run: 'queued' });
    expect(liveLines()).toHaveLength(1);
    await shoot('08-live-starting');
  });

  it('09: a finished turn folds its working narrative, previewing its images; opened, every group reads in the past tense', async () => {
    const started = Date.now() - 332 * second;
    mount({
      messages: [
        { ...request(332 * second), metadata: { createdAt: started } },
        answer(
          [
            text('Reading the model first.'),
            readFile('r1', 'main.scad'),
            thought('Planning the hole pattern'),
            command('c1', 'pnpm geospec run'),
            text('Capturing the result.'),
            capture('s1', images.slice(0, 5)),
            text('Done: four M4 holes, walls at least 3 mm everywhere.'),
          ],
          { startedAgo: 332 * second, endedAt: Date.now() },
        ),
      ],
      status: 'ready',
      run: 'done',
    });
    expect(liveLines()).toHaveLength(0);
    // The folded line previews the narrative's latest images, as every activity line does.
    const foldPreview = document.querySelector(
      '[data-slot="worked-fold"] > [data-slot="chat-row"] > button [data-slot="media-thumbnails"]',
    );
    expect(foldPreview?.querySelectorAll('img')).toHaveLength(3);
    await shoot('09-settled-folded');
    await open(/^Worked for 5m 3\ds/u);
    // The opened narrative stands the stack's gap below its line, as an opened group's rows do.
    const foldRow = document
      .querySelector('[data-slot="worked-fold"] > [data-slot="chat-row"]')!
      .getBoundingClientRect();
    const narrative = screen.getByRole('region', { name: 'Working narrative' }).getBoundingClientRect();
    expect(narrative.top - foldRow.bottom).toBe(8);
    await shoot('09-settled-folded-open');
  });

  it('10: Claude-shaped composite, live, in dark', async () => {
    mount(
      {
        messages: [
          request(378 * second),
          answer([
            text('That explains it: the clearance should show up in the section view. Capturing it now.'),
            readFile('r1', 'main.scad'),
            command('c1', 'pnpm geospec run'),
            capture('s1', images.slice(0, 3)),
            command('c2', 'pnpm geospec run --section'),
            capture('s2', images.slice(3, 6)),
            text('Found two holes that break into the fillet. Checking whether moving them inward keeps the spacing.'),
            readFile('r2', 'holes.scad'),
            command('c3', 'pnpm geospec run --only holes', true),
          ]),
        ],
        status: 'streaming',
        run: 'tool',
      },
      'dark',
    );
    expect(liveLines()).toHaveLength(1);
    await shoot('10-composite-live-dark');
  });

  const at = (daysAgo: number, hours: number, minutes: number): number => {
    const date = new Date();
    date.setDate(date.getDate() - daysAgo);
    date.setHours(hours, minutes, 0, 0);
    return date.getTime();
  };
  const dated = (message: MyUIMessage, createdAt: number, endedAt?: number): MyUIMessage => ({
    ...message,
    metadata: { ...message.metadata, createdAt, ...(endedAt === undefined ? {} : { endedAt }) },
  });
  const threadAcrossDays = (): Scene => {
    const answered = dated(
      answer([
        text('Reading the bracket first.'),
        readFile('r1', 'main.scad'),
        text(
          'The holes sit 4 mm from the edge; I moved them to 6 mm and re-ran the checks. Every wall is at least 3 mm.',
        ),
      ]),
      at(3, 10, 26),
      at(3, 10, 31),
    );
    const followUp = dated(
      answer([text('Following up: the section view confirms the clearance. Nothing else to change.')]),
      at(1, 10, 14),
      at(1, 10, 15),
    );
    const whileAway = dated(
      answer([
        text('Your print profile arrived, so I checked the bracket against it.'),
        command('c1', 'pnpm geospec run --profile pla'),
        text('It prints without supports in this orientation.'),
      ]),
      at(0, 6, 51),
      at(0, 6, 53),
    );
    return {
      messages: [
        dated(request(0, 'Move the mounting holes in from the edge and check the walls.'), at(3, 10, 26)),
        answered,
        followUp,
        whileAway,
      ],
      status: 'ready',
      run: 'done',
      transcript: true,
      firstUnseen: whileAway.id,
      width: 560,
    };
  };

  it('11: dividers date the thread and a long pause; where the unseen messages begin, New stands alone', async () => {
    mount(threadAcrossDays());
    const dividers = screen.getAllByRole('separator').map((divider) => divider.getAttribute('aria-label'));
    expect(dividers).toEqual([
      expect.stringMatching(/^\w+day, \w{3} \d{1,2} at 10:26 AM$/u),
      'Yesterday at 10:14 AM',
      'New',
    ]);
    await shoot('11-dividers');
  });

  it('12: dividers, in dark', async () => {
    mount(threadAcrossDays(), 'dark');
    expect(screen.getByRole('separator', { name: 'New' })).toBeVisible();
    await shoot('12-dividers-dark');
  });

  it('13: a thought that names its work names the live line; the row inside keeps the plain thought', async () => {
    mount({
      messages: [
        request(98 * second),
        answer([
          text('I’ll carry the bench’s rounded details through the collection.'),
          readFile('r1', 'main.ts'),
          thought('**Testing the room layout**\n\nChecking the hall width before placing the sofa.', 'streaming'),
        ]),
      ],
      status: 'streaming',
      run: 'working',
    });
    expect(screen.getByRole('status', { name: 'Current activity' })).toHaveTextContent('Testing the room layout');
    await shoot('13-live-thought-title');
    await open('Testing the room layout');
    // The row is the thought itself: "Thinking", with its title inside once opened, as before.
    expect(screen.getByRole('button', { name: 'Thinking' })).toBeVisible();
    await shoot('13-live-thought-title-expanded');
  });

  it('14: a call that failed reads as the work it did, counted on the fold and on its group line', async () => {
    mount({
      messages: [
        request(134 * second),
        answer(
          [
            text('Rebuilding the rear stiles.'),
            readFile('r1', 'main.ts'),
            failedCommand('c1', 'pnpm geospec run'),
            capture('s1', images.slice(0, 2)),
            text('Each stile now follows one continuous curve.'),
          ],
          { startedAgo: 134 * second, endedAt: Date.now() },
        ),
      ],
      status: 'ready',
      run: 'done',
    });
    const fold = screen.getByRole('button', { name: /^Worked for 2m 1\ds/u });
    // The families name the work; what failed is never counted on the line.
    expect(fold).toHaveAccessibleName(/read files, ran commands, captured images$/u);
    expect(fold.textContent).not.toMatch(/failed/u);
    expect(document.body.textContent).not.toMatch(/denied/u);
    await shoot('14-failed-call-folded');
    await open(/^Worked for/u);
    await open(/^Read files, ran commands, captured images$/u);
    expect(screen.getByRole('region', { name: 'Read files, ran commands, captured images details' })).toBeVisible();
    await shoot('14-failed-call-open');
  });

  it('15: after commentary, the live line never repeats it', async () => {
    mount({
      messages: [
        request(12 * second),
        answer([
          text('I’ll arrange the four views in a grid, with the house and floor plan above the two chair views.'),
        ]),
      ],
      status: 'streaming',
      run: 'working',
    });
    expect(screen.getByRole('status', { name: 'Current activity' })).toHaveTextContent('Planning next moves');
    await shoot('15-after-commentary');
  });

  it('16: every preview and image opens one carousel of the chat’s images, oldest first, that grows as captures land', async () => {
    const earlier = answer([text('Rendering the first pass.'), capture('s0', images.slice(0, 1))]);
    const turn = (live: MyMessagePart[] = []) =>
      answer([
        text('Capturing both sides to compare the stiles.'),
        capture('s1', images.slice(1, 3)),
        command('c1', 'pnpm geospec run'),
        capture('s2', images.slice(3, 6)),
        ...live,
      ]);
    const messages = [
      request(400 * second),
      earlier,
      request(60 * second),
      turn([command('c2', 'pnpm geospec run --section', true)]),
    ];
    mount({ messages, status: 'streaming', run: 'tool', width: 640 });
    const count = (): string | undefined =>
      document.querySelector('[data-image-carousel-count]')?.textContent ?? undefined;
    const group = () => [...document.querySelectorAll<HTMLElement>('[data-slot="activity-group"]')].at(-1)!;
    const line = group().querySelector('button')!;
    // Pressing the line's newest preview opens the chat's six images at the sixth, and leaves the line closed.
    const previews = line.querySelectorAll('[data-slot="media-thumbnail"]');
    await page.elementLocator(previews[2]!).click();
    expect(line).toHaveAttribute('aria-expanded', 'false');
    await expect.poll(count).toBe('6 / 6');
    await page.screenshot({ path: `${evidence}/16-carousel-opened-from-line.png` });
    // Back through the line's images, the "+2" ones and the earlier turn's, to the chat's first, which is the front.
    const back = async (expected: string): Promise<void> => {
      await userEvent.keyboard('{ArrowLeft}');
      await expect.poll(count).toBe(expected);
    };
    await back('5 / 6');
    await back('4 / 6');
    await back('3 / 6');
    await back('2 / 6');
    await back('1 / 6');
    expect(screen.getByRole('button', { name: /previous/iu })).toBeDisabled();
    await userEvent.keyboard('{ArrowLeft}');
    await expect.poll(count).toBe('1 / 6');
    await page.screenshot({ path: `${evidence}/16-carousel-front.png` });
    // A capture that lands while it is open joins the end: one step past the newest. It lands in the same turn message.
    rerenderScene([...messages.slice(0, 3), { ...turn([capture('s3', images.slice(6, 7))]), id: messages[3]!.id }]);
    await expect.poll(count).toBe('1 / 7');
    await userEvent.keyboard('{ArrowRight}'.repeat(6));
    await expect.poll(count).toBe('7 / 7');
    await page.screenshot({ path: `${evidence}/16-carousel-live-capture.png` });
    await userEvent.keyboard('{Escape}');
    await expect.poll(count).toBeUndefined();
    // The count opens the line's first image; an image inside an opened row opens the same set.
    await page.elementLocator(group().querySelector('[data-slot="media-thumbnails-more"]')!).click();
    await expect.poll(count).toBe('2 / 7');
    await userEvent.keyboard('{Escape}');
    await page.elementLocator(group().querySelector('button')!).click();
    await open(/^Captured 2 views/u);
    await page
      .getByRole('button', { name: /^Open .* view$/u })
      .nth(1)
      .click();
    await expect.poll(count).toBe('3 / 7');
    await userEvent.keyboard('{Escape}');
  });

  it('17: a settled thought that titled itself reads its title, its time beside it; an untitled one says how long', async () => {
    mount({
      messages: [
        request(120 * second),
        answer(
          [
            text('Laying out the living room.'),
            readFile('r1', 'room.ts'),
            timedThought('**Testing the room layout**\n\nChecking the hall width before placing the sofa.', 37),
            command('c1', 'pnpm geospec run'),
            timedThought('The sofa clears the door by 40 mm, so the layout holds.', 4),
            readFile('r2', 'rug.ts'),
            thought('## Checking the rug\n\nIt sits centred under the table.'),
            text('The sofa sits on the long wall with 40 mm to spare.'),
          ],
          { startedAgo: 120 * second, endedAt: Date.now() },
        ),
      ],
      status: 'ready',
      run: 'done',
    });
    await open(/^Worked for/u);
    await open(/^Read files, ran commands/u);
    const titled = screen.getByRole('button', { name: 'Testing the room layout' });
    expect(titled.querySelector('[data-slot="thought-duration"]')).toHaveTextContent('37s');
    expect(screen.getByRole('button', { name: 'Thought for 4 seconds' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Checking the rug' })).toBeVisible();
    // The time sits where the row's other meta does, right after the words, at the row's height.
    const row = titled.getBoundingClientRect();
    expect(row.height).toBe(24);
    await shoot('17-thought-titles');
    await open('Testing the room layout');
    await shoot('17-thought-titles-open');
  });

  it('18: on a phone the message actions are Copy and rating alone; the desktop row keeps its time', async () => {
    const exchange = (isMobile: boolean): Scene => ({
      messages: [
        request(3 * 60 * second, 'Make the blade 20 mm longer.'),
        answer([text('The blade is now 140 mm long, with the same tip angle.')], {
          startedAgo: 3 * 60 * second,
          endedAt: Date.now() - 2 * 60 * second,
        }),
      ],
      status: 'ready',
      run: 'done',
      transcript: true,
      width: isMobile ? 390 : 440,
      isMobile,
    });
    mount(exchange(false));
    expect(document.querySelectorAll('time')).toHaveLength(2);
    await shoot('18-message-actions-desktop');
    cleanup();
    mount(exchange(true));
    expect(screen.getAllByRole('button', { name: 'Copy message' })).toHaveLength(2);
    expect(document.querySelector('time')).toBeNull();
    await shoot('18-message-actions-mobile');
  });

  it('19: an arrangement reads as a grid of the views it placed, with Restore beside it', async () => {
    const layoutDigest = `sha256:${'2'.repeat(64)}`;
    const group = (view: string) => ({ kind: 'group', size: 50, tabs: [{ kind: 'view', view }] });
    const viewer = {
      kind: 'split',
      direction: 'column',
      children: [
        { kind: 'split', size: 50, direction: 'row', children: [group('v-c474914e'), group('floor-plan')] },
        { kind: 'split', size: 50, direction: 'row', children: [group('reading-chair'), group('chair-profile')] },
      ],
    };
    const arrange = {
      type: 'tool-arrange_workbench',
      toolCallId: 'a1',
      state: 'output-available',
      input: { viewer, basedOn: `sha256:${'9'.repeat(64)}` },
      output: {
        status: 'written',
        revisions: [
          { path: '.tau/workbench/layout.json', digest: layoutDigest, previousDigest: `sha256:${'9'.repeat(64)}` },
        ],
        visible: [
          { kind: 'view', view: 'v-c474914e' },
          { kind: 'view', view: 'floor-plan' },
          { kind: 'view', view: 'reading-chair' },
          { kind: 'view', view: 'chair-profile' },
          { kind: 'pane', pane: 'parameters' },
        ],
      },
    } as unknown as MyMessagePart;
    // This page shows the arrangement, and an earlier layout is saved: Restore can bring it back.
    workbench.snapshot = {
      layout: { version: 1, lanes: { chat: true, workbench: true }, viewer, workbench: { kind: 'group', tabs: [] } },
      layoutDigest,
      appliedDigest: layoutDigest,
      refused: [],
      restoreTarget: 'prior',
    };
    mount({
      messages: [
        request(40 * second, 'Use split view to show me all the screens.'),
        answer(
          [
            text('I’ll arrange the four views in a grid, with the house and floor plan above the two chair views.'),
            arrange,
            text('All four views are visible in a 2×2 split.'),
          ],
          { startedAgo: 40 * second, endedAt: Date.now() },
        ),
      ],
      status: 'ready',
      run: 'done',
    });
    await shoot('19-arrangement-closed');
    // The arrangement is work, so it folds with the turn's other steps under "Worked for …".
    await open(/^Worked for/u);
    await open(/^Arranged the workbench/u);
    await open('Arranged 4 views, Parameters');
    const grids = document.querySelectorAll('[data-slot="layout-grid"]');
    expect(grids).toHaveLength(2);
    expect([...grids[0]!.querySelectorAll('[data-slot="layout-tile"]')].map((tile) => tile.textContent)).toEqual([
      'Strand housestrand-house.ts',
      'Floor planstrand-house.ts',
      'Reading chairreading-chair.ts',
      'Chair profilereading-chair.ts',
    ]);
    await expect
      .element(page.getByRole('button', { name: 'Restore previous layout' }))
      .toHaveAttribute('aria-disabled', 'false');
    expect(screen.queryByText(/Adoption|records were written|"kind"/u)).toBeNull();
    await shoot('19-arrangement-open');
    cleanup();
    workbench.snapshot = undefined;
    mount(
      {
        messages: [
          request(40 * second, 'Open the brief next to the model.'),
          answer(
            [
              text('Opening the brief beside the model.'),
              {
                type: 'tool-arrange_workbench',
                toolCallId: 'a2',
                state: 'output-available',
                input: {
                  open: [
                    { kind: 'view', view: 'v-c474914e' },
                    { kind: 'file', path: 'docs/brief.md' },
                  ],
                },
                output: {
                  status: 'written',
                  revisions: [
                    {
                      path: '.tau/workbench/layout.json',
                      digest: layoutDigest,
                      previousDigest: `sha256:${'9'.repeat(64)}`,
                    },
                  ],
                  visible: [
                    { kind: 'view', view: 'v-c474914e' },
                    { kind: 'file', path: 'docs/brief.md' },
                    { kind: 'pane', pane: 'parameters' },
                  ],
                },
              } as unknown as MyMessagePart,
              text('The brief is open beside the house.'),
            ],
            { startedAgo: 40 * second, endedAt: Date.now() },
          ),
        ],
        status: 'ready',
        run: 'done',
      },
      'dark',
    );
    await open(/^Worked for/u);
    await open(/^Arranged the workbench/u);
    await open('Arranged 1 view, Parameters, 1 file');
    // Opened tabs without placement draw each lane's shown tabs side by side; Restore waits for this page to show it.
    expect(screen.getByText('Viewer')).toBeVisible();
    expect(screen.getByText('Workbench')).toBeVisible();
    await expect
      .element(page.getByRole('button', { name: 'Restore previous layout' }))
      .toHaveAttribute('aria-disabled', 'true');
    await shoot('19-arrangement-open-tabs-dark');
  });
  it('20: parameter reads and changes read as what they read and set, never as a tool id', async () => {
    const targetFile = 'enclosure/main.scad';
    const read = {
      type: 'tool-get_parameters',
      toolCallId: 'gp-1',
      state: 'output-available',
      input: { targetFile },
      output: {
        status: 'resolved',
        detail: 'values',
        parameters: {
          '/width': { value: 80, default: 80, unit: 'mm', constraints: { minimum: 20, maximum: 200 } },
          '/height': { value: 120, default: 100, unit: 'mm' },
          '/wallThickness': { value: 2.4, default: 2, unit: 'mm', unitInferred: true },
          '/cornerRadius': { value: 4, default: 4, unit: 'mm' },
          '/material': { value: 'PETG', default: 'PLA', enum: ['PLA', 'PETG', 'ABS'] },
          '/hasLid': { value: true, default: true },
        },
        current: {
          entry: { activeGroup: 'Default', groups: { Default: { values: { height: 120 } } } },
          identity: { manifestRevision: 'mf-7c1e' },
        },
      },
    };
    const unresolved = {
      type: 'tool-get_parameters',
      toolCallId: 'gp-2',
      state: 'output-available',
      input: { targetFile },
      output: {
        status: 'unresolved',
        diagnostics: [
          {
            code: 'INVALID_SCHEMA',
            message: 'Expected a number, got a string.',
            severity: 'warning',
            resource: targetFile,
            schemaPointer: '/properties/height',
            instancePointer: '/height',
          },
        ],
      },
    };
    const propose = (requestId: string, operation: unknown) => ({
      action: 'propose',
      targetFile,
      requestId,
      expected: { manifestRevision: 'mf-7c1e' },
      pressure: 'final',
      operation,
    });
    const batch = {
      type: 'tool-apply_parameter_operation',
      toolCallId: 'ap-1',
      state: 'output-available',
      input: propose('req-1', {
        kind: 'batch',
        group: 'Default',
        edits: [
          { pointer: '/wallThickness', value: 3, inputUnit: 'mm' },
          { pointer: '/height', value: 140, inputUnit: 'mm' },
          { pointer: '/material', value: 'ABS' },
        ],
      }),
      output: {
        outcome: { status: 'committed', requestId: 'req-1', revision: { manifestRevision: 'mf-8' }, write: 'applied' },
      },
    };
    const single = {
      type: 'tool-apply_parameter_operation',
      toolCallId: 'ap-2',
      state: 'output-available',
      input: propose('req-2', { kind: 'native-value', group: 'Default', pointer: '/cornerRadius', value: 6 }),
      output: {
        outcome: { status: 'committed', requestId: 'req-2', revision: { manifestRevision: 'mf-9' }, write: 'applied' },
      },
    };
    const rejected = {
      type: 'tool-apply_parameter_operation',
      toolCallId: 'ap-3',
      state: 'output-available',
      input: propose('req-3', { kind: 'native-value', group: 'Default', pointer: '/height', value: 900 }),
      output: {
        outcome: {
          status: 'rejected',
          requestId: 'req-3',
          code: 'OUT_OF_RANGE',
          message: 'Height must be at most 300 mm.',
        },
      },
    };
    mount({
      messages: [
        request(20 * second, 'Make the enclosure taller and switch to ABS.'),
        answer(
          [
            ...([read, unresolved, batch, single, rejected] as unknown as MyMessagePart[]),
            text('The enclosure is now 140 mm tall in ABS, with 3 mm walls.'),
          ],
          { startedAgo: 20 * second, endedAt: Date.now() },
        ),
      ],
      status: 'ready',
      run: undefined,
      width: 520,
    });
    await shoot('20-parameters-folded');
    await open(/^Worked for/u);
    await open(/^Read parameters, changed parameters/u);
    await shoot('20-parameters-unfolded');
    await open(/^Read 6 parameters/u);
    await open(/^Set 3 parameters/u);
    await open(/^Couldn.t set Height/u);
    await shoot('20-parameters-open');
  });
  it('21: the printer steps read as what they did to which machine, never as a tool id', async () => {
    const listMachines = {
      type: 'tool-list_machines',
      toolCallId: 'lm1',
      state: 'output-available',
      input: {},
      output:
        '- workshop-x1c: Workshop X1C (Bambu Lab X1C), connected, active, run running 42%\n- garage-mill: Garage LongMill (Sienci LongMill MK2), disconnected, unknown\n- bench-sim: Bench A1 (Bambu Lab A1 mini) (simulated, no machine attached), connected, ready',
    };
    const getMachine = {
      type: 'tool-get_machine',
      toolCallId: 'gm1',
      state: 'output-available',
      input: { machineId: 'workshop-x1c' },
      output: [
        'Workshop X1C (workshop-x1c): Bambu Lab X1C, firmware 01.08.00.00. connected, active. Observed 2026-12-08T10:00:00.000Z.',
        'Run run-1: pyramid.gcode.3mf running, 42%, Layer 50/125, about 1 h 5 min left.',
        'Components:',
        '- chamber-light (light, Chamber light): off',
        '- nozzle (heater, Nozzle): Nozzle 220 °C → 220 °C',
        '- filament (material-system, Filament): ams-a/a1 loaded PLA #FFFFFFFF 80% left',
        'Alerts:',
        '- serious 0300-8000: The nozzle may be clogged.; blocks run; clears with a person: Clean the nozzle.',
        'Actions (machine_action componentId action parameters):',
        '- chamber-light switch.set {on: boolean}: Chamber light. You may use it now.',
        'Stop (stop_machine, always open to you): Leaves motion halts, heaters off, position kept.',
      ].join('\n'),
    };
    const machineAction = {
      type: 'tool-machine_action',
      toolCallId: 'ma1',
      state: 'output-available',
      input: {
        machineId: 'workshop-x1c',
        componentId: 'chamber-light',
        action: 'switch.set',
        parameters: { on: true },
      },
      output: { status: 'done', operationId: 'ma1', message: 'Workshop X1C shows Chamber light done.' },
    };
    const printProfiles = {
      type: 'tool-get_print_profiles',
      toolCallId: 'pp1',
      state: 'output-available',
      input: {},
      output: {
        machineId: 'workshop-x1c',
        engine: 'bambu-studio',
        version: '2.2.0',
        defaults: {
          printer: 'Bambu Lab X1 Carbon 0.4 nozzle',
          process: '0.20mm Standard @BBL X1C',
          filaments: ['Bambu PLA Basic @BBL X1C', 'Bambu PETG HF @BBL X1C'],
        },
        machinePreferences: {
          path: '.tau/machines.json',
          typeId: 'bambu-x1c',
          profileId: 'default',
          profileName: 'Default',
          configurationVersions: {},
        },
        printers: [{ name: 'Bambu Lab X1 Carbon 0.4 nozzle' }],
        processes: [
          { name: '0.20mm Standard @BBL X1C', layerHeight: 0.2 },
          { name: '0.12mm Fine @BBL X1C', layerHeight: 0.12 },
        ],
        filaments: [
          { name: 'Bambu PLA Basic @BBL X1C', filamentType: 'PLA' },
          { name: 'Bambu PETG HF @BBL X1C', filamentType: 'PETG' },
        ],
      },
    };
    const checkReady = {
      type: 'tool-check_job',
      toolCallId: 'cj1',
      state: 'output-available',
      input: { machineId: 'workshop-x1c', targetFile: 'main.scad' },
      output: {
        status: 'ready',
        simulated: true,
        program: { name: 'pyramid.gcode.3mf', estimatedDuration: 3_900_000, facts: { process: 'fff', layers: 125 } },
      },
    };
    const checkBlocked = {
      type: 'tool-check_job',
      toolCallId: 'cj2',
      state: 'output-available',
      input: { machineId: 'workshop-x1c', targetFile: 'main.scad' },
      output: {
        status: 'blocked',
        simulated: false,
        program: { name: 'pyramid.gcode.3mf', facts: { process: 'fff', layers: 125 } },
        checks: [
          {
            id: 'plate-clear',
            label: 'Build plate clear',
            state: 'blocked',
            detail: 'A print is still on the plate',
            remedy: 'a person: Remove the last print.',
          },
        ],
      },
    };
    const stopMachine = {
      type: 'tool-stop_machine',
      toolCallId: 'sm1',
      state: 'output-available',
      input: { machineId: 'workshop-x1c' },
      output: {
        status: 'done',
        operationId: 'sm1',
        message:
          'Workshop X1C took the stop. Leaves motion halts, heaters off, position kept; to recover: Home (machine_action motion motion.home).',
      },
    };
    const unknown = {
      type: 'tool-print_report',
      toolCallId: 'pr1',
      state: 'output-available',
      input: {},
      output: { pages: 2 },
    };
    mount({
      messages: [
        request(30 * second, 'Is the X1C free? Print the pyramid if it is.'),
        answer(
          [
            listMachines,
            getMachine,
            machineAction,
            printProfiles,
            checkReady,
            checkBlocked,
            stopMachine,
            unknown,
            { type: 'data-build-report', data: { pages: 2 } },
          ] as unknown as MyMessagePart[],
          { startedAgo: 30 * second, endedAt: Date.now() },
        ),
      ],
      status: 'ready',
      run: undefined,
      width: 520,
    });
    await shoot('21-machines-rows');
    await open(/^Found 3 machines/u);
    await open(/^Read Workshop X1C/u);
    await open(/^Read print profiles/u);
    await open(/^Ready to simulate/u);
    await shoot('21-machines-open');
    await page.elementLocator(document.body).hover({ position: { x: 1, y: 1 } });
    document.documentElement.classList.add('dark');
    await shoot('21-machines-open-dark');
  });
});

/* ---------------------------------------------------------------------------------------------------------------
 * Row rhythm (closeout X10, R15): the staging turn whose "Download" controls touched the block above them, rebuilt.
 * ------------------------------------------------------------------------------------------------------------- */

const exportWarning = (message: string) => ({ code: 'UNKNOWN', severity: 'warning', message });
/** The staging export: the circuit kernel's netlist of an LED board, one 1.0 KB file, 29 warnings of three kinds. */
const exportRow = (id: string): MyMessagePart =>
  ({
    type: 'tool-export_model',
    toolCallId: id,
    state: 'output-available',
    input: { targetFile: 'main.tsx', to: 'netlist' },
    output: {
      to: 'netlist',
      exportId: 'netlist',
      files: [
        { name: 'netlist.txt', artifactPath: '.tau/artifacts/netlist.txt', mimeType: 'text/plain', byteLength: 1024 },
      ],
      warnings: [
        ...Array.from({ length: 12 }, (_, index) =>
          exportWarning(
            `Port pin${String((index % 2) + 1)} on LED${String(Math.floor(index / 2) + 1)} is missing a trace`,
          ),
        ),
        ...Array.from({ length: 12 }, (_, index) =>
          exportWarning(
            `Port pin${String((index % 2) + 1)} on R${String(Math.floor(index / 2) + 1)} is missing a trace`,
          ),
        ),
        ...Array.from({ length: 5 }, (_, index) =>
          exportWarning(`Port pin${String(index + 1)} on J1 is not connected`),
        ),
      ],
    },
  }) as unknown as MyMessagePart;
const taskList = (id: string): MyMessagePart =>
  ({
    type: 'tool-update_todos',
    toolCallId: id,
    state: 'output-available',
    input: {
      chatId: 'chat-feed',
      items: [
        { id: 'cause', title: 'Find the cause of each render problem', status: 'done' },
        { id: 'schematic', title: 'Show the LEDs properly in the schematic', status: 'in_progress' },
        { id: 'copper', title: 'Clean, fully connected copper wiring with ground fill', status: 'pending' },
        { id: 'labels', title: 'Tidy labels and part markings', status: 'pending' },
        { id: 'check', title: 'Re-check board, schematic and 3D', status: 'pending' },
      ],
    },
    output: { status: 'saved' },
  }) as unknown as MyMessagePart;

/* ---------------------------------------------------------------------------------------------------------------
 * Delivery (chat file delivery blueprint, WP5): the card a hand-over draws, and the export rows it folds away.
 * ------------------------------------------------------------------------------------------------------------- */

const kilobyte = 1024;
const megabyte = 1024 * kilobyte;

/** Real renders of Tau examples, as the image runtime draws a model: the card shows them as each part's picture. */
const renderNames = ['card-holder', 'gridfinity-box', 'simple-tray', 'hex-screwdriver'] as const;
type RenderName = (typeof renderNames)[number];
const renderBytes = new Map<RenderName, Uint8Array<ArrayBuffer>>(
  await Promise.all(
    renderNames.map(async (name) => {
      const response = await fetch(thumbnailAssets[`replicad/${name}`]);
      return [name, new Uint8Array(await response.arrayBuffer())] as const;
    }),
  ),
);
const renderOf = (name: RenderName): Uint8Array<ArrayBuffer> => {
  const bytes = renderBytes.get(name);
  if (bytes === undefined) {
    throw new Error(`No render fetched for ${name}`);
  }
  return bytes;
};

/** A PNG the size of a view, drawn like a capture, as bytes. */
const pngBytes = (hue: number, label: string): Uint8Array<ArrayBuffer> => {
  const url = renderImage(hue, label);
  return base64ToUint8Array(url.slice(url.indexOf(',') + 1));
};

type SentFile = Readonly<{
  path: string;
  name: string;
  mimeType: string;
  byteLength: number;
  render?: { path: string };
}>;

const mimeTypes: Readonly<Record<string, string>> = {
  stl: 'model/stl',
  step: 'model/step',
  '3mf': 'model/3mf',
  txt: 'text/plain',
  pdf: 'application/pdf',
  png: 'image/png',
};

/** A file in the project at `path`, its bytes stored where the card reads them and its stat as sent. */
const projectFile = (path: string, byteLength: number, bytes?: Uint8Array<ArrayBuffer>): SentFile => {
  if (bytes !== undefined) {
    project.bytes.set(`${projectRoot}/${path}`, bytes);
  }
  project.sizes.set(path, byteLength);
  const name = path.slice(path.lastIndexOf('/') + 1);
  return {
    path,
    name,
    mimeType: mimeTypes[name.slice(name.lastIndexOf('.') + 1)] ?? 'application/octet-stream',
    byteLength,
  };
};

/**
 * One `export_model` call of `source` in `format`, with the render the export wrote beside it, and the receipt entry
 * a hand-over of that file carries. The path is the one an export of one file writes: `<call>__<source>-<format>/`.
 */
const exportOf = ({
  id,
  source,
  format,
  byteLength,
  render,
  name,
  parameters,
}: Readonly<{
  id: string;
  source: string;
  format: string;
  byteLength: number;
  render?: RenderName;
  name?: string;
  parameters?: Readonly<Record<string, unknown>>;
}>): Readonly<{ part: MyMessagePart; file: SentFile }> => {
  const stem = name ?? source.slice(source.lastIndexOf('/') + 1, source.lastIndexOf('.'));
  const variant = exportVariantOf(parameters);
  const folder = `${id}__${source.replaceAll('/', '_')}${variant === undefined ? '' : `~${variant}`}-${format}`;
  const path = `.tau/artifacts/${folder}/${stem}.${format}`;
  const file = {
    ...projectFile(path, byteLength),
    ...(render === undefined ? {} : { render: { path: `${path}.render.webp` } }),
  };
  if (render !== undefined) {
    project.bytes.set(`${projectRoot}/${path}.render.webp`, renderOf(render));
  }
  const part = {
    type: 'tool-export_model',
    toolCallId: id,
    state: 'output-available',
    input: {
      targetFile: source,
      to: format,
      ...(name === undefined ? {} : { name }),
      ...(parameters === undefined ? {} : { parameters }),
    },
    output: {
      to: format,
      exportId: format,
      files: [{ name: file.name, artifactPath: path, mimeType: file.mimeType, byteLength }],
      ...(file.render === undefined ? {} : { render: file.render }),
    },
  } as unknown as MyMessagePart;
  return { part, file };
};

/** One settled `send_files` call: its caption, its files with the source each came from, and its labelled views. */
const sendFiles = ({
  id,
  caption,
  files,
  views,
}: Readonly<{
  id: string;
  caption: string;
  files: ReadonlyArray<Readonly<{ file: SentFile; source?: string }>>;
  views?: ReadonlyArray<Readonly<{ path: string; label: string; source?: string }>>;
}>): MyMessagePart =>
  ({
    type: 'tool-send_files',
    toolCallId: id,
    state: 'output-available',
    input: {
      caption,
      files: files.map(({ file, source }) => ({ path: file.path, ...(source === undefined ? {} : { source }) })),
      ...(views === undefined ? {} : { views }),
    },
    output: { files: files.map(({ file }) => file) },
  }) as unknown as MyMessagePart;

/** A drawn element that takes part in layout. */
const isDrawn = (element: Element): boolean => {
  const style = getComputedStyle(element);
  return style.display !== 'none' && style.visibility !== 'hidden' && element.getBoundingClientRect().height > 0;
};

/**
 * The block of a chat stack an element stands in, and the block before it: the stack's blocks are read as the probe
 * reads them, through `display: contents` wrappers.
 */
const stackNeighbours = (element: Element): Readonly<{ block: Element; before: Element | undefined }> | undefined => {
  let node: Element | undefined = element;
  while (node !== undefined) {
    const stack = node.parentElement?.closest('[data-slot="chat-block-stack"]') ?? undefined;
    if (stack === undefined) {
      return undefined;
    }
    const blocks = stackBlocks(stack);
    const index = blocks.indexOf(node);
    if (index !== -1) {
      return { block: node, before: blocks[index - 1] };
    }
    node = node.parentElement ?? undefined;
  }
  return undefined;
};

/**
 * Every control a delivery or an export row draws stands at least the stack's 8 px below the block before its own,
 * and an opened export row's Download stands on its body's first line, under the row's line: nothing above a control
 * touches it.
 *
 * @param expected - How many controls the scene draws.
 */
const expectControlsClear = (expected: number): void => {
  const controls = [
    ...document.querySelectorAll<HTMLElement>('[data-slot="delivery-card"] button, [data-row-action]'),
  ].filter((control) => isDrawn(control));
  expect(controls).toHaveLength(expected);
  for (const control of controls) {
    const name = control.getAttribute('aria-label') ?? control.textContent;
    const { top, bottom } = control.getBoundingClientRect();
    const neighbours = stackNeighbours(control);
    if (neighbours?.before !== undefined) {
      const space = top - neighbours.before.getBoundingClientRect().bottom;
      expect(space, `${name} under ${neighbours.before.textContent.slice(0, 40)}`).toBeGreaterThanOrEqual(8 - 0.5);
    }
    /* An opened row's Download stands on the first line of its body (R6), below the row's line and clear of it. */
    const line = control.closest('[data-variant="minimal"]')?.querySelector('[data-slot="chat-row"]');
    if (line !== null && line !== undefined && !line.contains(control)) {
      expect(top - line.getBoundingClientRect().bottom, `${name} under its row's line`).toBeGreaterThanOrEqual(0);
      const body = control.closest('[data-slot="tool-card-body"]')!;
      expect(top - body.getBoundingClientRect().top, `${name} on its body's first line`).toBeLessThanOrEqual(4);
    }
    /* A control on a row's own line stays inside that line's box. */
    const row = control.closest('[data-slot="chat-row"]');
    if (row !== null) {
      expect(top).toBeGreaterThanOrEqual(row.getBoundingClientRect().top - 0.5);
      expect(bottom).toBeLessThanOrEqual(row.getBoundingClientRect().bottom + 0.5);
    }
  }
};

/** The netlist the staging turn exports three times, handed over once at the end. */
const netlist = projectFile('.tau/artifacts/netlist.txt', 1024);

/**
 * The staging turn, in order: a thought line, a paragraph, an export row, an activity line, the task card, an activity
 * line, an export row, an activity line with images, an export row, and the hand-over of the netlist. Every export row
 * now folds into its activity group (R5); the delivery card stands in the answer.
 */
const collisionParts = (): MyMessagePart[] => [
  timedThought('**Fixing the render issues**\n\nGoing through every problem the renders showed.', 4),
  text(
    'I’ll go through every problem the renders showed: the LEDs missing from the schematic, the stray connection points and the uncoloured LEDs. First I’ll pin down what causes each one.',
  ),
  exportRow('x1'),
  readFile('c1', 'main.tsx'),
  command('c2', 'tsc --noEmit'),
  taskList('todo-1'),
  readFile('c3', 'lib/leds.tsx'),
  exportRow('x2'),
  readFile('c4', 'lib/board.tsx'),
  capture('c5', images.slice(0, 5)),
  exportRow('x3'),
  sendFiles({ id: 'send-1', caption: 'The board’s netlist, with every connection fixed', files: [{ file: netlist }] }),
  text('The netlist is above. The three warnings left are pins the board leaves open on purpose.'),
];

const collisionScene = (width: number, isLive: boolean): Scene => ({
  messages: [
    request(7 * 60 * second, 'Fix all issues identified in the render.'),
    answer(
      collisionParts(),
      isLive ? { startedAgo: 7 * 60 * second } : { startedAgo: 7 * 60 * second, endedAt: Date.now() },
    ),
  ],
  status: isLive ? 'streaming' : 'ready',
  run: isLive ? 'working' : undefined,
  width,
});

/** Turns touch emulation (a coarse pointer, touch events) on or off for the page. */
const emulateTouch = async (isEnabled: boolean): Promise<void> => {
  const session = cdp();
  await session.send('Emulation.setTouchEmulationEnabled', { enabled: isEnabled, maxTouchPoints: isEnabled ? 5 : 1 });
  await session.send('Emulation.setEmitTouchEventsForMouse', { enabled: isEnabled, configuration: 'mobile' });
};

/** Runs `scene` under a coarse pointer, as a phone lays it out. */
const withTouch = async (scene: () => Promise<void>): Promise<void> => {
  await page.viewport(1024, 768);
  await emulateTouch(true);
  try {
    expect(globalThis.matchMedia('(pointer: coarse)').matches).toBe(true);
    await scene();
  } finally {
    await emulateTouch(false);
    await page.viewport(900, 900);
  }
};

/** An export row's Download, which only an opened row draws (R6). */
const exportDownloads = (): HTMLElement[] =>
  page
    .getByRole('button', { name: /^Download netlist\.txt$/u })
    .elements()
    .filter((element) => element instanceof HTMLElement);

const exportRowLines = (): HTMLElement[] =>
  page
    .getByRole('button', { name: /^Exported netlist\.txt/u })
    .elements()
    .filter((element) => element instanceof HTMLElement);

/** Opens every activity group the answer folded its rows into, then every export row inside them. */
const openExportRows = async (): Promise<void> => {
  for (const line of document.querySelectorAll<HTMLElement>(
    '[data-slot="activity-group"] > [data-slot="chat-row"] > button[aria-expanded="false"]',
  )) {
    line.click();
  }
  /* A DOM press: under touch emulation a pointer press waits on events the emulated page never sends. */
  await expect.poll(() => exportRowLines().length).toBe(3);
  for (const row of exportRowLines()) {
    if (row.getAttribute('aria-expanded') === 'false') {
      row.click();
    }
  }
  await expect.poll(() => exportDownloads().length).toBe(3);
};

describe('Row rhythm', () => {
  it('the probe fails a row given a 32 px control and a block given a margin', () => {
    render(
      <div data-testid='probe-fixture' className='w-80'>
        <div data-slot='chat-block-stack' className={chatBlockStackClassName}>
          <div data-slot='chat-row' className={chatRowClassName}>
            <span>Exported netlist.txt</span>
            <button type='button' className='h-8 border'>
              Download
            </button>
          </div>
          <p className='my-1'>A paragraph with its own margin.</p>
          <div data-slot='chat-row' className={chatRowClassName}>
            <span>Read files</span>
          </div>
        </div>
      </div>,
    );

    const checks = probeChatRowRhythm({ root: screen.getByTestId('probe-fixture') }).map(({ check }) => check);

    expect(checks).toContain('row-overflow');
    expect(checks).toContain('margin');
    expect(checks).toContain('gap');
  });

  it('the probe passes the same stack once the control is the row’s size and the block has no margin', () => {
    render(
      <div data-testid='probe-fixture' className='w-80'>
        <div data-slot='chat-block-stack' className={chatBlockStackClassName}>
          <div data-slot='chat-row' className={chatRowClassName}>
            <span>Exported netlist.txt</span>
            <button type='button' className='h-6 border'>
              Download
            </button>
          </div>
          <p>A paragraph.</p>
        </div>
      </div>,
    );

    expect(probeChatRowRhythm({ root: screen.getByTestId('probe-fixture') })).toEqual([]);
  });

  it('collision: every export folds into its group with no control, and the card’s Download stands 8 px clear, light, dark and narrow', async () => {
    for (const [width, theme, name] of [
      [440, 'light', 'collision-light'],
      [440, 'dark', 'collision-dark'],
      [280, 'light', 'collision-narrow'],
    ] as const) {
      mount(collisionScene(width, true), theme);
      expect(exportDownloads()).toHaveLength(0);
      expect(document.querySelectorAll('[data-slot="delivery-card"]')).toHaveLength(1);
      expectControlsClear(1);
      // oxlint-disable-next-line no-await-in-loop -- one scene at a time
      await shoot(`rhythm/${name}`);
      cleanup();
    }
  });

  it('collision: opened, each export row keeps one quiet Download, 8 px under its line, light, dark and narrow', async () => {
    for (const [width, theme, name] of [
      [440, 'light', 'collision-rows-open-light'],
      [440, 'dark', 'collision-rows-open-dark'],
      [280, 'light', 'collision-rows-open-narrow'],
    ] as const) {
      mount(collisionScene(width, true), theme);
      // oxlint-disable-next-line no-await-in-loop -- one scene at a time
      await openExportRows();
      expectControlsClear(4);
      // oxlint-disable-next-line no-await-in-loop -- one scene at a time
      await shoot(`rhythm/${name}`);
      cleanup();
    }
  });

  it('collision: with touch, every row is 32 px and every Download still stands clear', async () => {
    await withTouch(async () => {
      mount(collisionScene(440, true));
      for (const row of document.querySelectorAll('[data-slot="chat-row"]')) {
        expect(row.getBoundingClientRect().height).toBe(32);
      }
      expectControlsClear(1);
      await shoot('rhythm/collision-touch');
      await openExportRows();
      expectControlsClear(4);
      await shoot('rhythm/collision-rows-open-touch');
    });
  });

  it('collision: the ended turn folds, the card stays in the answer, and opened, the narrative keeps the same 8 px rhythm', async () => {
    mount(collisionScene(440, false));
    const fold = screen.getByRole('button', { name: /^Worked for/u });
    const card = document.querySelector('[data-slot="delivery-card"]')!;
    expect(card.compareDocumentPosition(fold)).toBe(Node.DOCUMENT_POSITION_PRECEDING);
    expectControlsClear(1);
    await shoot('rhythm/collision-folded');
    await open(/^Worked for/u);
    expect(screen.getByRole('region', { name: 'Working narrative' })).toHaveAttribute('data-slot', 'chat-block-stack');
    expect(screen.getByRole('region', { name: 'Working narrative' }).contains(card)).toBe(false);
    await shoot('rhythm/collision-fold-open');
    /* With a line opened inside the fold, the blocks around it still stand 8 px apart. */
    await open(/^Read files/u);
    await shoot('rhythm/collision-fold-open-line');
  });
});

/* ---------------------------------------------------------------------------------------------------------------
 * Delivery scenes: one file, one part in two formats, four parts, a part with labelled views, and a file's states.
 * ------------------------------------------------------------------------------------------------------------- */

const holder = 'models/card-holder.ts';
const holderStl = exportOf({
  id: 'x-holder-stl',
  source: holder,
  format: 'stl',
  byteLength: Math.round(3.8 * megabyte),
  render: 'card-holder',
});
const holderStep = exportOf({
  id: 'x-holder-step',
  source: holder,
  format: 'step',
  byteLength: 912 * kilobyte,
  render: 'card-holder',
});

const parts = [
  { source: 'models/card-holder.ts', render: 'card-holder', stl: 3.8 * megabyte, step: 912 * kilobyte },
  { source: 'models/gridfinity-bin.ts', render: 'gridfinity-box', stl: 2.1 * megabyte, step: 640 * kilobyte },
  { source: 'models/organizer-tray.ts', render: 'simple-tray', stl: 1.4 * megabyte, step: 418 * kilobyte },
  { source: 'models/screwdriver-holder.ts', render: 'hex-screwdriver', stl: 860 * kilobyte, step: 297 * kilobyte },
] as const;
const fourParts = parts.flatMap(({ source, render, stl, step }, index) => [
  exportOf({ id: `x-four-${String(index)}-stl`, source, format: 'stl', byteLength: Math.round(stl), render }),
  exportOf({ id: `x-four-${String(index)}-step`, source, format: 'step', byteLength: Math.round(step), render }),
]);

const partsBox = 'models/parts-box.ts';
const partsBoxParts = [
  { name: 'body', part: 'body', render: 'gridfinity-box', bytes: 1.9 * megabyte },
  { name: 'lid', part: 'lid', render: 'simple-tray', bytes: 620 * kilobyte },
] as const;
const namedVariants = partsBoxParts.map(({ name, part, render, bytes }) =>
  exportOf({
    id: `x-box-${name}`,
    source: partsBox,
    format: '3mf',
    byteLength: Math.round(bytes),
    render,
    name,
    parameters: { part },
  }),
);

const viewFiles = [
  { path: 'renders/magnet-pocket.png', label: 'Magnet pocket, underside', hue: 210 },
  { path: 'renders/cable-notch.png', label: 'Cable notch', hue: 30 },
  { path: 'renders/card-slot.png', label: 'Card slot from above', hue: 150 },
].map(({ path, label, hue }) => {
  projectFile(path, 40 * kilobyte, pngBytes(hue, label.split(',')[0]!));
  return { path, label, source: holder };
});

const photo = projectFile('renders/desk-organizer.png', 64 * kilobyte, pngBytes(260, 'desk organizer'));

/** A turn that asked for files and got them: the request, a line of work, the exports folded, the card, a closing line. */
const deliveryTurn = ({
  words,
  work,
  delivery,
  closing,
}: Readonly<{ words: string; work: readonly MyMessagePart[]; delivery: MyMessagePart; closing: string }>): Scene => ({
  messages: [
    request(50 * second, words),
    answer([text('Exporting the model.'), ...work, delivery, text(closing)], {
      startedAgo: 50 * second,
      endedAt: Date.now(),
    }),
  ],
  status: 'ready',
  run: undefined,
});

const holderFiles = [
  { file: holderStl.file, source: holder },
  { file: holderStep.file, source: holder },
];

const deliveryScenes = {
  single: () =>
    deliveryTurn({
      words: 'Export the card holder as STL.',
      work: [holderStl.part],
      delivery: sendFiles({
        id: 'send-single',
        caption: 'Card holder, ready to print',
        files: [{ file: holderStl.file }],
      }),
      closing: 'The STL is above, at 0.2 mm layer height it prints in about two hours.',
    }),
  'one-part': () =>
    deliveryTurn({
      words: 'I need STEP and STL for the machinist.',
      work: [holderStl.part, holderStep.part],
      delivery: sendFiles({ id: 'send-pair', caption: 'Card holder for the machinist', files: holderFiles }),
      closing: 'Both files are above: STEP for machining, STL for a test print.',
    }),
  'four-parts': () =>
    deliveryTurn({
      words: 'Export the whole desk set as STL and STEP.',
      work: fourParts.map(({ part }) => part),
      delivery: sendFiles({
        id: 'send-four',
        caption: 'The desk set: four parts in STL and STEP',
        files: fourParts.map(({ file }, index) => ({ file, source: parts[Math.floor(index / 2)]!.source })),
      }),
      closing: 'All four parts are above, each in both formats.',
    }),
  views: () =>
    deliveryTurn({
      words: 'Send me the card holder and show me where the magnets go.',
      work: [holderStl.part, holderStep.part],
      delivery: sendFiles({
        id: 'send-views',
        caption: 'Card holder, with the features you asked about',
        files: holderFiles,
        views: viewFiles,
      }),
      closing: 'The views point at the magnet pocket, the cable notch and the card slot.',
    }),
  'named-variants': () =>
    deliveryTurn({
      words: 'Send me the parts box body and its lid as 3MF so I can print them.',
      work: namedVariants.map(({ part }) => part),
      delivery: sendFiles({
        id: 'send-variants',
        caption: 'Parts box body and lid, ready to print',
        files: namedVariants.map(({ file }) => ({ file, source: partsBox })),
      }),
      closing: 'Both parts are above. Print the lid upside down so the lip needs no support.',
    }),
  image: () =>
    deliveryTurn({
      words: 'Can I have a picture of the desk set to share?',
      work: [],
      delivery: sendFiles({ id: 'send-image', caption: 'The desk set on the desk', files: [{ file: photo }] }),
      closing: 'Here it is.',
    }),
};

/** The three looks every delivery scene is checked and captured in. */
const looks = [
  { look: 'light', theme: 'light', width: 440 },
  { look: 'dark', theme: 'dark', width: 440 },
  { look: 'narrow', theme: 'light', width: 360 },
] as const;

const card = (): HTMLElement => document.querySelector<HTMLElement>('[data-slot="delivery-card"]')!;
const renders = (): number => card().querySelectorAll('[data-slot="model-render"]').length;
const rows = (): number => card().querySelectorAll('[data-slot="delivery-row"]').length;
const controlNames = (): string[] =>
  [...card().querySelectorAll('button')].map((button) => button.getAttribute('aria-label') ?? button.textContent);

/** Waits for every render the card shows to load. */
const rendersShown = async (count: number): Promise<void> => {
  await expect.poll(renders).toBe(count);
  await expect
    .poll(() => [...card().querySelectorAll<HTMLImageElement>('img')].every((image) => image.complete))
    .toBe(true);
};

describe('Delivery', () => {
  afterEach(() => {
    project.readRaw.length = 0;
    opened.length = 0;
  });

  it('one file: the row is the card, its render leads and its format is the one control', async () => {
    for (const { look, theme, width } of looks) {
      mount({ ...deliveryScenes.single(), width }, theme);
      // oxlint-disable-next-line no-await-in-loop -- one look at a time
      await rendersShown(1);
      expect(card()).toHaveAttribute('data-layout', 'row');
      expect(controlNames()).toEqual(['Open card-holder.stl in the viewer', 'Download card-holder.stl, 3.8 MB']);
      expect(card().textContent).not.toMatch(/\.tau|artifacts|send_files|export_model/u);
      expectControlsClear(2);
      // oxlint-disable-next-line no-await-in-loop -- one look at a time
      await shoot(`delivery/single-${look}`);
      cleanup();
    }
  });

  it('one part in STL and STEP: one row, one render, a control for each format', async () => {
    for (const { look, theme, width } of looks) {
      mount({ ...deliveryScenes['one-part'](), width }, theme);
      // oxlint-disable-next-line no-await-in-loop -- one look at a time
      await rendersShown(1);
      expect(rows()).toBe(1);
      expect(controlNames()).toEqual([
        'Download all 2 files',
        'Open card-holder.stl in the viewer',
        'Download card-holder.stl, 3.8 MB',
        'Download card-holder.step, 912.0 KB',
      ]);
      expectControlsClear(4);
      // oxlint-disable-next-line no-await-in-loop -- one look at a time
      await shoot(`delivery/one-part-${look}`);
      cleanup();
    }
  });

  it('four parts: four rows, four renders, eight formats, and the exports folded above the card', async () => {
    for (const { look, theme, width } of looks) {
      mount({ ...deliveryScenes['four-parts'](), width }, theme);
      // oxlint-disable-next-line no-await-in-loop -- one look at a time
      await rendersShown(4);
      expect(rows()).toBe(4);
      expect(controlNames().filter((name) => /^Download .+, /u.test(name))).toHaveLength(8);
      expect(screen.getByRole('list', { name: 'Files' })).toBeVisible();
      expect(exportDownloads()).toHaveLength(0);
      expectControlsClear(1 + 4 + 8);
      // oxlint-disable-next-line no-await-in-loop -- one look at a time
      await shoot(`delivery/four-parts-${look}`);
      cleanup();
    }
  });

  it('a part with labelled views: the views under their label, in the tab order the canvas measured', async () => {
    for (const { look, theme, width } of looks) {
      mount({ ...deliveryScenes.views(), width }, theme);
      // oxlint-disable-next-line no-await-in-loop -- one look at a time
      await rendersShown(1);
      expect(screen.getByRole('list', { name: 'Views' }).querySelectorAll('button')).toHaveLength(3);
      expect(controlNames()).toEqual([
        'Download all 2 files',
        'Open Magnet pocket, underside',
        'Open Cable notch',
        'Open Card slot from above',
        'Open card-holder.stl in the viewer',
        'Download card-holder.stl, 3.8 MB',
        'Download card-holder.step, 912.0 KB',
      ]);
      expectControlsClear(7);
      // oxlint-disable-next-line no-await-in-loop -- one look at a time
      await shoot(`delivery/views-${look}`);
      cleanup();
    }
  });

  it('two variants of one source: a row each, under the names the export gave them', async () => {
    for (const { look, theme, width } of looks) {
      mount({ ...deliveryScenes['named-variants'](), width }, theme);
      // oxlint-disable-next-line no-await-in-loop -- one look at a time
      await rendersShown(2);
      expect(rows()).toBe(2);
      expect(controlNames().filter((name) => /^Download .+, /u.test(name))).toEqual([
        'Download body.3mf, 1.9 MB',
        'Download lid.3mf, 620.0 KB',
      ]);
      expect(card().textContent).not.toMatch(/parts-box|\.tau|artifacts/u);
      // oxlint-disable-next-line no-await-in-loop -- one look at a time
      await shoot(`delivery/named-variants-${look}`);
      cleanup();
    }
  });

  it('states: a changed file reads its new size, a gone one loses its control, one not here yet says so', async () => {
    for (const { look, theme, width } of looks) {
      const scene = deliveryScenes['four-parts']();
      project.sizes.set(fourParts[0]!.file.path, Math.round(4.1 * megabyte));
      project.sizes.set(fourParts[3]!.file.path, 'missing');
      project.sizes.set(fourParts[4]!.file.path, 'pending');
      project.sizes.set(fourParts[5]!.file.path, 'pending');
      try {
        mount({ ...scene, width }, theme);
        // oxlint-disable-next-line no-await-in-loop -- one look at a time
        await expect.poll(() => card().textContent).toContain('Changed since it was sent');
        expect(card().textContent).toContain('STEP · No longer in the project');
        expect(card().textContent).toContain('Not available on this device yet');
        expect(controlNames().filter((name) => /^Download .+, /u.test(name))).toHaveLength(5);
        expect(controlNames()[0]).toBe('Download all 5 files');
        expect(document.querySelector('[aria-live]')?.closest('[data-slot="delivery-card"]') ?? null).toBeNull();
        // oxlint-disable-next-line no-await-in-loop -- one look at a time
        await shoot(`delivery/states-${look}`);
      } finally {
        for (const index of [0, 3, 4, 5]) {
          project.sizes.set(fourParts[index]!.file.path, fourParts[index]!.file.byteLength);
        }
        cleanup();
      }
    }
  });

  it('with touch, a part’s name is a 32 px target that stops short of its formats, and every control stands clear', async () => {
    await withTouch(async () => {
      for (const scene of ['single', 'one-part', 'views'] as const) {
        mount(deliveryScenes[scene]());
        // oxlint-disable-next-line no-await-in-loop -- one scene at a time
        await rendersShown(1);
        const name = card().querySelector<HTMLElement>('button[aria-label$="in the viewer"]')!.getBoundingClientRect();
        const format = card().querySelector<HTMLElement>('button[aria-label*=", "]')!.getBoundingClientRect();
        expect(name.height).toBeGreaterThanOrEqual(32);
        /* No two hit areas overlap: beside the formats on one line, or above them on two. */
        const overlaps =
          Math.min(name.right, format.right) - Math.max(name.left, format.left) > 0.5 &&
          Math.min(name.bottom, format.bottom) - Math.max(name.top, format.top) > 0.5;
        expect(overlaps, `${scene}: the name's target overlaps a format`).toBe(false);
        expect(card().getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
        expectControlsClear(card().querySelectorAll('button').length);
        // oxlint-disable-next-line no-await-in-loop -- one scene at a time
        await shoot(`delivery/${scene}-touch`);
        cleanup();
      }
    });
  });

  it('a model’s name and its render open the viewer; a format downloads that file', async () => {
    mount(deliveryScenes['one-part']());
    await rendersShown(1);
    await page.getByRole('button', { name: 'Open card-holder.stl in the viewer' }).click();
    await page.elementLocator(card().querySelector('[data-slot="model-render"]')!).click();
    expect(opened).toEqual([holderStl.file.path, holderStl.file.path]);
    await page.getByRole('button', { name: 'Download card-holder.step, 912.0 KB' }).click();
    await expect.poll(() => project.readRaw).toEqual([holderStep.file.path]);
  });

  it('an opened export row, with no hand-over, keeps its one quiet Download (R6)', async () => {
    for (const { look, theme, width } of looks) {
      mount(
        {
          messages: [
            request(40 * second, 'Is the card holder watertight?'),
            answer([text('Checking the mesh.'), holderStl.part, text('It is: every edge is shared by two faces.')], {
              startedAgo: 40 * second,
              endedAt: Date.now(),
            }),
          ],
          status: 'ready',
          run: undefined,
          width,
        },
        theme,
      );
      expect(document.querySelector('[data-slot="delivery-card"]')).toBeNull();
      // oxlint-disable-next-line no-await-in-loop -- one look at a time
      await open(/^Worked for/u);
      // oxlint-disable-next-line no-await-in-loop -- one look at a time
      await open(/^Exported models/u);
      // oxlint-disable-next-line no-await-in-loop -- one look at a time
      await open(/^Exported card-holder\.stl/u);
      expect(page.getByRole('button', { name: 'Download card-holder.stl' }).elements()).toHaveLength(1);
      expectControlsClear(1);
      // oxlint-disable-next-line no-await-in-loop -- one look at a time
      await shoot(`delivery/export-row-open-${look}`);
      cleanup();
    }
  });

  it('a delivered image opens the chat’s carousel, whose Download saves the slide under its name', async () => {
    for (const { look, theme, width } of looks) {
      mount({ ...deliveryScenes.image(), width }, theme);
      // oxlint-disable-next-line no-await-in-loop -- one look at a time
      await expect.poll(() => card().querySelector('img')?.complete ?? false).toBe(true);
      expect(controlNames()).toEqual(['Download desk-organizer.png', 'Open desk-organizer.png']);
      expectControlsClear(2);
      // oxlint-disable-next-line no-await-in-loop -- one look at a time
      await shoot(`delivery/image-${look}`);
      // oxlint-disable-next-line no-await-in-loop -- one look at a time
      await page.getByRole('button', { name: 'Open desk-organizer.png' }).click();
      /* The carousel's controls stand beside its dialog: the card's Download, then the slide's. */
      // oxlint-disable-next-line no-await-in-loop -- one look at a time
      await expect.element(page.getByRole('button', { name: 'Close image preview' })).toBeVisible();
      const downloads = page.getByRole('button', { name: 'Download desk-organizer.png' });
      expect(downloads.elements()).toHaveLength(2);
      // oxlint-disable-next-line no-await-in-loop -- one look at a time
      await expect.element(downloads.nth(1)).toBeVisible();
      // oxlint-disable-next-line no-await-in-loop -- one look at a time
      await new Promise((resolve) => {
        setTimeout(resolve, 600);
      });
      // oxlint-disable-next-line no-await-in-loop -- one look at a time
      await page.screenshot({ path: `${evidence}/delivery/carousel-${look}.png` });
      // oxlint-disable-next-line no-await-in-loop -- one look at a time
      await userEvent.keyboard('{Escape}');
      cleanup();
    }
  });
});

/*
 * The live line moves between owners as a turn runs: the turn's tail draws it until the answer's trailing thought or
 * tool row takes it over. Each handoff draws the line exactly where it stood: its row, spinner and words, and the turn's
 * height, stay put. (A row that settles drops its spinner and its words move left to the column: an accepted shift.)
 */
describe('Live line geometry', () => {
  type Rect = Readonly<{ x: number; y: number; height: number }>;
  const rectOf = (element: Element | undefined, origin: DOMRect): Rect | undefined => {
    if (element === undefined) {
      return undefined;
    }
    const rect = element.getBoundingClientRect();
    return { x: Math.round(rect.x - origin.x), y: Math.round(rect.y - origin.y), height: Math.round(rect.height) };
  };
  type Frame = Readonly<{
    owner: 'tail' | 'row' | 'none';
    row: Rect | undefined;
    spinner: Rect | undefined;
    words: Rect | undefined;
    frame: Rect;
  }>;
  const measureFrame = (): Frame => {
    const frame = screen.getByTestId('frame');
    const origin = frame.getBoundingClientRect();
    const live =
      document.querySelector('[data-slot="activity-live-line"]') ?? document.querySelector('button[aria-busy="true"]');
    const row = live?.closest('[data-slot="chat-row"]');
    return {
      owner: live?.matches('[data-slot="activity-live-line"]') ? 'tail' : live ? 'row' : 'none',
      row: rectOf(row ?? undefined, origin),
      spinner: rectOf(row?.querySelector('[data-slot="activity-leading"]') ?? undefined, origin),
      words: rectOf(row?.querySelector('[data-slot="activity-line-label"]') ?? undefined, origin),
      frame: rectOf(frame, origin)!,
    };
  };
  const steps = [{ type: 'step-start' }] as MyMessagePart[];
  const read = [...steps, thought('**Sizing the blade**'), readFile('r1', 'main.ts')];
  const commentary = [...read, text('Checking the socket next.')];
  const approval = {
    type: 'dynamic-tool',
    toolName: 'exec',
    toolCallId: 'c1',
    state: 'approval-requested',
    input: { command: 'pnpm format' },
    approval: { id: 'approval-1' },
    toolMetadata: { tau: { kind: 'execute', title: 'pnpm format' } },
  } as unknown as MyMessagePart;
  /* One turn, frame by frame: what the transcript holds, the chat's status and the run's state. */
  const frames: ReadonlyArray<readonly [string, MyMessagePart[] | undefined, ChatStatus, ChatSidebarState]> = [
    ['sent', undefined, 'submitted', 'queued'],
    ['step-start', steps, 'streaming', 'working'],
    ['empty thought', [...steps, thought('', 'streaming')], 'streaming', 'working'],
    ['thinking', [...steps, thought('**Sizing the blade**', 'streaming')], 'streaming', 'working'],
    ['reading', [...steps, thought('**Sizing the blade**'), readFile('r1', 'main.ts', true)], 'streaming', 'working'],
    ['read', read, 'streaming', 'working'],
    ['commentary', commentary, 'streaming', 'working'],
    ['approval', [...commentary, approval], 'streaming', 'approval'],
    ['reading again', [...commentary, readFile('r2', 'socket.ts', true)], 'streaming', 'working'],
    [
      'writing',
      [...commentary, readFile('r2', 'socket.ts'), text('The shovel is', 'streaming')],
      'streaming',
      'working',
    ],
  ];
  const replay = async (isMobile: boolean): Promise<Map<string, Frame>> => {
    const started = request(2 * second);
    const live = answer([]);
    const measured = new Map<string, Frame>();
    for (const [name, parts, status, run] of frames) {
      /* A memoized message reads the store, which this harness stubs: each frame mounts afresh. */
      cleanup();
      mount({
        messages: parts === undefined ? [started] : [started, { ...live, parts }],
        status,
        run,
        transcript: true,
        isMobile,
        width: isMobile ? 390 : 440,
      });
      // oxlint-disable-next-line no-await-in-loop -- one frame at a time
      await expect.poll(() => measureFrame().owner !== 'none' || name === 'writing').toBe(true);
      measured.set(name, measureFrame());
    }
    return measured;
  };
  const expectStill = (measured: Map<string, Frame>, names: readonly string[]): void => {
    const [first, ...rest] = names.map((name) => ({ name, frame: measured.get(name)! }));
    for (const { name, frame } of rest) {
      expect({ name, row: frame.row, spinner: frame.spinner, words: frame.words, height: frame.frame.height }).toEqual({
        name,
        row: first!.frame.row,
        spinner: first!.frame.spinner,
        words: first!.frame.words,
        height: first!.frame.frame.height,
      });
    }
  };
  const assertTurn = (measured: Map<string, Frame>): void => {
    /* The tail hands the line to the answer's first row, which stands where the tail stood: nothing moves. */
    expect(
      ['sent', 'step-start', 'empty thought', 'thinking', 'reading', 'read'].map((name) => measured.get(name)!.owner),
    ).toEqual(['tail', 'tail', 'tail', 'row', 'row', 'row']);
    expectStill(measured, ['sent', 'step-start', 'empty thought', 'thinking', 'reading', 'read']);
    /* After the answer has drawn, the tail is the surface's next block, and the row that takes it over stands there. */
    expect(['commentary', 'approval', 'reading again'].map((name) => measured.get(name)!.owner)).toEqual([
      'tail',
      'row',
      'row',
    ]);
    expectStill(measured, ['commentary', 'approval', 'reading again']);
  };
  it('moves nothing as the line changes owner, on a desktop', async () => {
    assertTurn(await replay(false));
  });
  it('moves nothing as the line changes owner, on a phone', async () => {
    await withTouch(async () => {
      assertTurn(await replay(true));
    });
  });
});
