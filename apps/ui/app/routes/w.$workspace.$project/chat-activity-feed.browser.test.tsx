import '#styles/global.css';
import { MemoryRouter } from 'react-router';
import { cleanup, render, screen, within } from '@testing-library/react';
import { page } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MyMessagePart, MyUIMessage } from '@taucad/chat';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { findLatestTaskList } from '@taucad/chat-ui/utils/task-list-source';
import type { ChatSidebarState } from '@taucad/chat-ui/types/chat-sidebar.types';

/**
 * Review screenshots of the activity feed (chat activity feed blueprint): every line state the transcript draws, with
 * the production `ChatMessage`, renderer map, cards and styles, and only the chat store and run state stubbed.
 *
 * Each scene asserts the contract it shows before it is captured: one live line at most, present tense only on it,
 * a summary line for a single row, the latest three thumbnails and the count of earlier ones.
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
vi.mock('#hooks/use-project.js', () => ({
  useProject: () => ({
    projectId: 'project-feed',
    appliedWorkbenchRevisions: new Map(),
    appliedEntryRevisions: new Map(),
    editorRef: { send: () => undefined },
  }),
}));
// The answer's action row (rating, usage) is not part of the feed under review.
vi.mock('#routes/w.$workspace.$project/chat-message-rating.js', () => ({ ChatMessageRating: () => null }));
vi.mock('#routes/w.$workspace.$project/chat-message-data-usage.js', () => ({ ChatMessageDataUsage: () => null }));
vi.mock('#routes/w.$workspace.$project/project-workspace-context.js', () => ({
  useWorkbenchLayoutController: () => ({
    snapshot: () => undefined,
    subscribe: () => () => undefined,
    restorePreviousArrangement: async () => false,
  }),
}));

const { ChatMessage } = await import('#routes/w.$workspace.$project/chat-message.js');
const { ChatMessagePlanning } = await import('#routes/w.$workspace.$project/chat-message-planning.js');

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
        input: { mode: 'multi_angle', targetFile: 'main.scad' },
      }
    : {
        type: 'tool-screenshot',
        toolCallId: id,
        state: 'output-available',
        input: { mode: 'multi_angle', targetFile: 'main.scad' },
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

const request = (
  startedAgo: number,
  words = 'Add mounting holes to the bracket and check the wall thickness.',
): MyUIMessage => ({
  id: 'request',
  role: 'user',
  parts: [{ type: 'text', text: words, state: 'done' }],
  metadata: { createdAt: Date.now() - startedAgo },
});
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
}>;

const mount = (scene: Scene, theme: 'light' | 'dark' = 'light'): HTMLElement => {
  chat.messages = scene.messages;
  chat.status = scene.status;
  chat.run = scene.run;
  document.documentElement.classList.toggle('dark', theme === 'dark');
  render(
    <MemoryRouter>
      <TooltipProvider>
        <div data-testid='frame' className='w-[440px] bg-background py-3 text-foreground'>
          <div className='mx-auto flex w-[calc(100%_-_1rem)] flex-col gap-1'>
            {scene.messages
              .filter((message) => message.role === 'assistant')
              .map((message) => (
                <ChatMessage key={message.id} messageId={message.id} />
              ))}
            {scene.tail ? <ChatMessagePlanning className='mx-4' /> : null}
          </div>
        </div>
      </TooltipProvider>
    </MemoryRouter>,
  );
  return screen.getByTestId('frame');
};

const shoot = async (name: string): Promise<void> => {
  // Let lazy chunks (the liquid-metal spinner) and images settle before the capture.
  await new Promise((resolve) => {
    setTimeout(resolve, 600);
  });
  await page.screenshot({ element: screen.getByTestId('frame'), path: `${evidence}/${name}.png` });
};

const open = async (name: RegExp | string): Promise<void> => {
  await page.getByRole('button', { name }).first().click();
};

const liveLines = (): Element[] => [...document.querySelectorAll('[data-slot="activity-status"]')];

const images = Array.from({ length: 6 }, (_, index) => renderImage(200 + index * 22, `view ${String(index + 1)}`));

afterEach(() => {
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

  it('02: a settled group previews its latest three images with a count of the earlier ones', async () => {
    mount({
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
    });
    const thumbnails = document.querySelector('[data-slot="activity-group"] [data-slot="media-thumbnails"]')!;
    expect(thumbnails.querySelectorAll('img')).toHaveLength(3);
    expect(within(thumbnails as HTMLElement).getByText('+2')).toBeVisible();
    await shoot('02-images-collapsed');
    await open(/^Read files, captured images, ran commands/u);
    await shoot('02-images-expanded');
  });

  it('03: the live line is the trailing group: spinner, present tense, steps, time, chevron, latest images', async () => {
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
    const line = document.querySelector<HTMLElement>('[data-slot="activity-group"][data-live] > button')!;
    expect(line).toHaveAccessibleName('Reading files in 3 steps');
    expect(line.querySelector('[data-slot="activity-elapsed"]')?.textContent).toMatch(/^1m 1\ds$/u);
    expect(line).toHaveAttribute('aria-busy', 'true');
    await shoot('03-live-tool-running');
    await open('Reading files in 3 steps');
    await shoot('03-live-tool-running-expanded');
  });

  it('04: between steps the same line says what the turn is doing, without a step count', async () => {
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

  it('06: while the answer streams, its words lead and the live line stands alone beneath them', async () => {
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
    expect(liveLines()).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Read files, captured images' })).not.toHaveAttribute('aria-busy');
    await shoot('06-live-writing-response');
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

  it('09: a finished turn folds its working narrative; opened, every group reads in the past tense', async () => {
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
});
