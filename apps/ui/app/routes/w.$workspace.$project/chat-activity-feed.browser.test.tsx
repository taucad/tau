import '#styles/global.css';
import { ResponsiveSurfaceProvider } from '@taucad/ui/hooks/use-mobile';
import { MemoryRouter } from 'react-router';
import { cleanup, render, screen } from '@testing-library/react';
import { cdp, page, userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MyMessagePart, MyUIMessage } from '@taucad/chat';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { findLatestTaskList } from '@taucad/chat-ui/utils/task-list-source';
import type { ChatSidebarState } from '@taucad/chat-ui/types/chat-sidebar.types';
import { chatBlockStackClassName, chatRowClassName } from '@taucad/chat-ui/components/chat-block-stack';
import { assertChatRowRhythm, probeChatRowRhythm } from '#routes/w.$workspace.$project/chat-row-rhythm.probe.js';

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
vi.mock('#hooks/use-project.js', () => ({
  useProject: () => ({
    projectId: 'project-feed',
    appliedWorkbenchRevisions: new Map(),
    appliedEntryRevisions: new Map(),
    viewRecords: workbench.views,
    editorRef: { send: () => undefined },
    /* What an export row reads to download its files and export again. */
    geometryUnits: new Map(),
    projectRef: { send: () => undefined, getSnapshot: () => ({ context: { geometryUnits: new Map() } }) },
  }),
}));
vi.mock('#hooks/use-file-manager.js', () => ({
  useFileManager: () => ({ readRawBytes: async () => new Uint8Array() }),
}));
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
  /** Draw the turn tail, as the transcript's latest turn does. */
  tail?: boolean;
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

const mount = (scene: Scene, theme: 'light' | 'dark' = 'light'): HTMLElement => {
  chat.messages = scene.messages;
  chat.status = scene.status;
  chat.run = scene.run;
  document.documentElement.classList.toggle('dark', theme === 'dark');
  const tree = (): React.JSX.Element => (
    <MemoryRouter>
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
                        <ChatMessage messageId={message.id} />
                      </div>
                    ))}
                  {scene.tail ? <ChatMessagePlanning className='mx-4' /> : null}
                </div>
              </FirstUnseenMessageContext>
            </div>
          </ChatImageCarouselProvider>
        </ResponsiveSurfaceProvider>
      </TooltipProvider>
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
  // Every frame holds the row rhythm (X10): captured first, so a frame that breaks it can be looked at.
  assertChatRowRhythm(name, { root: frame });
};

const open = async (name: RegExp | string): Promise<void> => {
  await page.getByRole('button', { name }).first().click();
};

const liveLines = (): Element[] => [...document.querySelectorAll('[data-slot="activity-status"]')];

const images = Array.from({ length: 8 }, (_, index) => renderImage(200 + index * 22, `view ${String(index + 1)}`));

afterEach(() => {
  workbench.snapshot = undefined;
  cleanup();
  document.documentElement.classList.remove('dark');
});

describe('Activity feed screenshots', () => {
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
    mount({ messages: [request(2 * second)], status: 'submitted', run: 'queued', tail: true });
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
    // The families name the work; the count of what failed is its own segment, never cut.
    expect(fold).toHaveAccessibleName(/read files, ran commands, captured images · 1 failed$/u);
    expect(fold.querySelector('[data-slot="activity-line-failures"]')).toBeVisible();
    expect(document.body.textContent).not.toMatch(/denied/u);
    await shoot('14-failed-call-folded');
    await open(/^Worked for/u);
    await open(/^Read files, ran commands, captured images · 1 failed$/u);
    expect(
      screen.getByRole('region', { name: 'Read files, ran commands, captured images · 1 failed details' }),
    ).toBeVisible();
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
      tail: true,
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
    // A capture that lands while it is open joins the end: one step past the newest.
    rerenderScene([...messages.slice(0, 3), turn([capture('s3', images.slice(6, 7))])]);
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

/**
 * The staging turn, in order: a thought line, a paragraph, an export row, an activity line, the task card, an activity
 * line, an export row, an activity line with images, an export row; live, the live line ends it.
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

/** Every export row's "Download" stands at least the stack's gap below the block before it. */
const expectDownloadsClear = (): void => {
  const downloads = page.getByRole('button', { name: 'Download netlist.txt' }).elements();
  expect(downloads.length).toBeGreaterThan(0);
  for (const download of downloads) {
    const row = download.closest('[data-slot="tool-card-actions"]')!.closest('[data-slot="chat-row"]')!;
    const block = row.closest('[data-variant="minimal"]')!;
    const before = block.previousElementSibling ?? block.parentElement!.previousElementSibling;
    expect(before).not.toBeNull();
    const space = download.getBoundingClientRect().top - before!.getBoundingClientRect().bottom;
    expect(space, `Download under ${before!.textContent.slice(0, 40)}`).toBeGreaterThanOrEqual(8 - 0.5);
    expect(download.getBoundingClientRect().top).toBeGreaterThanOrEqual(row.getBoundingClientRect().top - 0.5);
    expect(download.getBoundingClientRect().bottom).toBeLessThanOrEqual(row.getBoundingClientRect().bottom + 0.5);
  }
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

  it('collision: every Download stands 8 px clear of the block above it, light, dark and narrow', async () => {
    mount(collisionScene(440, true));
    expect(page.getByRole('button', { name: 'Download netlist.txt' }).elements()).toHaveLength(3);
    expectDownloadsClear();
    await shoot('rhythm/collision-light');

    cleanup();
    mount(collisionScene(440, true), 'dark');
    expectDownloadsClear();
    await shoot('rhythm/collision-dark');

    cleanup();
    mount(collisionScene(280, true));
    expectDownloadsClear();
    await shoot('rhythm/collision-narrow');
  });

  it('collision: with touch, every row is 32 px and Download still stands clear', async () => {
    await page.viewport(1024, 768);
    await emulateTouch(true);
    try {
      expect(globalThis.matchMedia('(pointer: coarse)').matches).toBe(true);
      mount(collisionScene(440, true));
      for (const row of document.querySelectorAll('[data-slot="chat-row"]')) {
        expect(row.getBoundingClientRect().height).toBe(32);
      }
      expectDownloadsClear();
      await shoot('rhythm/collision-touch');
    } finally {
      await emulateTouch(false);
      await page.viewport(900, 900);
    }
  });

  it('collision: the ended turn folds, and opened, its narrative keeps the same 8 px rhythm', async () => {
    mount(collisionScene(440, false));
    await shoot('rhythm/collision-folded');
    await open(/^Worked for/u);
    expect(screen.getByRole('region', { name: 'Working narrative' })).toHaveAttribute('data-slot', 'chat-block-stack');
    await shoot('rhythm/collision-fold-open');
    /* With a line opened inside the fold, the blocks around it still stand 8 px apart. */
    await open(/^Read files/u);
    await shoot('rhythm/collision-fold-open-line');
  });
});
