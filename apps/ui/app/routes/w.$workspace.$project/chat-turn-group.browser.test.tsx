import '#styles/global.css';
import { ResponsiveSurfaceProvider } from '@taucad/ui/hooks/use-mobile';
import { MemoryRouter } from 'react-router';
import { cleanup, render, screen } from '@testing-library/react';
import { cdp, page } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MyMessagePart, MyUIMessage } from '@taucad/chat';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { Button } from '@taucad/ui/components/button';
import { findLatestTaskList } from '@taucad/chat-ui/utils/task-list-source';
import { ThumbsDown, ThumbsUp } from 'lucide-react';
import { initialChatProjection, reduceChatProjection } from '#machines/chat-projection.logic.js';
import { lifecycleRow, logRow } from '#machines/chat-projection.fixture.js';
import { buildTurnGroups } from '#routes/w.$workspace.$project/chat-turn-groups.js';
import { measureTurnRhythm } from '#routes/w.$workspace.$project/chat-turn-rhythm.probe.js';
import type * as revisionMarker from '#routes/w.$workspace.$project/chat-revision-marker.js';

/**
 * The transcript's turn rhythm in a real browser: the production `ChatTurnGroup` and `ChatMessage` with the shipped
 * styles, only the chat store and the cards that read project state stubbed. Every two neighbouring messages stand the
 * scale's distance apart, measured between what each one paints (a negative margin that tucks a row under the next
 * message fails here), on a phone under a coarse pointer and on desktop.
 */

type ChatStatus = 'ready' | 'streaming';

const chat = vi.hoisted(() => ({
  messages: [] as MyUIMessage[],
  status: 'ready' as ChatStatus,
  projection: undefined as unknown,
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
  projection: chat.projection,
});

vi.mock('#hooks/use-chat.js', () => ({
  useChatContext: () => ({ activeChatId: 'chat-turns' }),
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
  useChatSidebarStatus: () => ({
    state: chat.status === 'streaming' ? 'working' : 'done',
    unread: false,
    toolName: undefined,
    pendingApprovalCount: 0,
    failureReason: undefined,
    branch: undefined,
    dirty: false,
  }),
}));
vi.mock('#chat-clients/use-cad-chat-client.js', () => ({
  useCadChatClient: () => ({ submit: () => undefined, edit: () => undefined, stop: () => undefined }),
}));
vi.mock('#hooks/use-skills-catalog.js', () => ({ useSkillsCatalog: () => [] }));
vi.mock('#hooks/use-project.js', () => ({
  useProject: () => ({
    routeKey: 'project-turns',
    appliedWorkbenchRevisions: new Map(),
    appliedEntryRevisions: new Map(),
    viewRecords: new Map(),
    editorRef: { send: () => undefined },
    mainEntryPath: 'main.ts',
    geometryUnits: new Map(),
    projectRef: { send: () => undefined, getSnapshot: () => ({ context: { geometryUnits: new Map() } }) },
  }),
}));
vi.mock('#hooks/use-file-manager.js', () => {
  const manager = {
    readRawBytes: async () => new Uint8Array([1, 2, 3]),
    stat: async () => ({ type: 'file', size: 1, mtimeMs: 0 }),
    recordFiles: { readFile: async () => new Uint8Array(), exists: async () => false },
  };
  return { useFileManager: () => manager, useOptionalFileManager: () => manager };
});
vi.mock('#routes/w.$workspace.$project/project-workspace-context.js', () => ({
  useProjectWorkspace: () => ({ openPanel: () => undefined }),
  useWorkbenchLayoutController: () => ({
    snapshot: () => undefined,
    subscribe: () => () => undefined,
    restorePreviousArrangement: async () => false,
  }),
}));
/* The rating reads the run's telemetry; its two buttons stand in at the size it draws them. */
vi.mock('#routes/w.$workspace.$project/chat-message-rating.js', () => ({
  ChatMessageRating: () => (
    <>
      <Button variant='ghost' size='icon-xs' className='touch-reach-1' aria-label='Good response'>
        <ThumbsUp />
      </Button>
      <Button variant='ghost' size='icon-xs' className='touch-reach-1' aria-label='Bad response'>
        <ThumbsDown />
      </Button>
    </>
  ),
}));
vi.mock('#routes/w.$workspace.$project/chat-message-data-usage.js', () => ({ ChatMessageDataUsage: () => null }));
/* The turn's revision card reads the project's revision log; it stands in with its own shape, as a saved turn draws it. */
vi.mock('#routes/w.$workspace.$project/chat-revision-marker.js', async (importOriginal) => {
  const original = await importOriginal<typeof revisionMarker>();
  return {
    ...original,
    ChatRevisionMarker: ({ userMessageId }: { readonly userMessageId: string }) =>
      saved.has(userMessageId) ? (
        <div
          role='group'
          aria-label='Changes from this request'
          className={`${original.chatRevisionCardClassName} flex items-center gap-2 pr-3 pl-2 text-xs text-muted-foreground`}
        >
          <span className='flex min-w-0 flex-1 items-center gap-2 py-1.5'>Saved · 2 files</span>
          <span className='font-medium text-foreground'>View</span>
        </div>
      ) : undefined,
  };
});
vi.mock('#routes/w.$workspace.$project/chat-error.js', () => ({
  ChatError: () => null,
  selectVisibleChatError: () => undefined,
}));

const saved = new Set<string>();

const { ChatTurnGroup } = await import('#routes/w.$workspace.$project/chat-turn-group.js');
const { ChatImageCarouselProvider } = await import('#routes/w.$workspace.$project/chat-image-carousel.js');

const evidence = '../../../../../out/research/chat-turn-rhythm/screenshots';

const text = (value: string, state: 'done' | 'streaming' = 'done'): MyMessagePart => ({
  type: 'text',
  text: value,
  state,
});
const readFile = (id: string, file: string): MyMessagePart => ({
  type: 'tool-read_file',
  toolCallId: id,
  state: 'output-available',
  input: { targetFile: file },
  output: { content: 'cube([20, 20, 4]);', size: 18, contentKind: 'text', totalLines: 1 },
});
const command = (id: string, title: string): MyMessagePart => ({
  type: 'dynamic-tool',
  toolName: 'exec',
  toolCallId: id,
  state: 'output-available',
  input: { command: title },
  // eslint-disable-next-line @typescript-eslint/naming-convention -- the exec tool's wire output keys.
  output: { formatted_output: 'ok', exit_code: 0 },
  toolMetadata: { tau: { kind: 'execute', title } },
});
const taskList = (id: string): MyMessagePart =>
  ({
    type: 'tool-update_todos',
    toolCallId: id,
    state: 'output-available',
    input: {
      chatId: 'chat-turns',
      items: [
        { id: 'body', title: 'Model the house body', status: 'done' },
        { id: 'roof', title: 'Add the snap-fit roof', status: 'in_progress' },
        { id: 'check', title: 'Check the clearance', status: 'pending' },
      ],
    },
    output: { status: 'saved' },
  }) as unknown as MyMessagePart;

const minute = 60_000;
const request = (id: string, words: string, ago: number): MyUIMessage => ({
  id,
  role: 'user',
  parts: [{ type: 'text', text: words, state: 'done' }],
  metadata: { createdAt: Date.now() - ago },
});
/** An answer begun `ago` ms back; a settled one ended 64 s later. */
const answer = (id: string, parts: MyMessagePart[], { ago, isLive = false }: { ago: number; isLive?: boolean }) =>
  ({
    id,
    role: 'assistant',
    parts,
    metadata: { createdAt: Date.now() - ago, ...(isLive ? {} : { endedAt: Date.now() - ago + 64_000 }) },
  }) as unknown as MyUIMessage;

/**
 * Every neighbour the transcript draws: a request with and without its saved card, an answer with a folded tool run,
 * a task card and prose, an answer that follows an answer, an answer that draws nothing (on a phone a task list that
 * the Tasks sheet holds), and the latest answer still streaming, with no action row.
 */
const transcript = (): MyUIMessage[] => [
  request('u1', 'Make a small dollhouse with a removable roof.', 9 * minute),
  answer(
    'a1',
    [
      readFile('r1', 'main.ts'),
      command('c1', 'Render the house'),
      text('The house is 120 mm wide with a separate roof. Both parts print without supports.'),
    ],
    { ago: 9 * minute },
  ),
  request('u2', 'Make it snap fit', 6 * minute),
  answer('a2', [taskList('t1')], { ago: 6 * minute }),
  answer(
    'a3',
    [command('c2', 'Render the roof'), text('The roof now snaps onto the house with a flexible plate at each gable.')],
    { ago: 5 * minute },
  ),
  request('u3', 'Make the clips a little stiffer.', 2 * minute),
  answer('a4', [text('I will thicken both plates.')], { ago: 2 * minute }),
  answer('a5', [text('Thickening the plates to 2.8 mm', 'streaming')], { ago: 2 * minute, isLive: true }),
];

/** Draws `messages` as the transcript does, turn by turn, in a lane `width` CSS px wide. */
const mount = (
  messages: MyUIMessage[],
  { status, width, isMobile }: { status: ChatStatus; width: number; isMobile: boolean },
): HTMLElement => {
  chat.messages = messages;
  chat.status = status;
  const groups = buildTurnGroups(messages);
  render(
    <MemoryRouter>
      <TooltipProvider>
        <ResponsiveSurfaceProvider isMobile={isMobile} container={undefined}>
          <ChatImageCarouselProvider>
            <div data-testid='frame' className='bg-background py-3 text-foreground' style={{ width }}>
              {groups.map((group, index) => (
                <ChatTurnGroup
                  key={group.messageIds[0]}
                  messageIds={group.messageIds}
                  isLast={index === groups.length - 1}
                />
              ))}
            </div>
          </ChatImageCarouselProvider>
        </ResponsiveSurfaceProvider>
      </TooltipProvider>
    </MemoryRouter>,
  );
  return screen.getByTestId('frame');
};

const emulateTouch = async (isEnabled: boolean): Promise<void> => {
  const session = cdp();
  await session.send('Emulation.setTouchEmulationEnabled', { enabled: isEnabled, maxTouchPoints: isEnabled ? 5 : 1 });
  await session.send('Emulation.setEmitTouchEventsForMouse', { enabled: isEnabled, configuration: 'mobile' });
};

const settle = async (): Promise<void> => {
  await document.fonts.ready;
  await new Promise((resolve) => {
    setTimeout(resolve, 400);
  });
};

afterEach(async () => {
  cleanup();
  saved.clear();
  chat.projection = undefined;
  await emulateTouch(false);
});

/** The scale `chatTurnClassName` sets, in CSS px. */
const inTurnGap = 4;
const betweenTurnsGap = 8;

const layouts = [
  { name: 'phone-390', width: 390, height: 844, isMobile: true, isTouch: true },
  { name: 'phone-320', width: 320, height: 568, isMobile: true, isTouch: true },
  { name: 'desktop-1440', width: 1440, height: 900, isMobile: false, isTouch: false },
  { name: 'desktop-1024', width: 1024, height: 768, isMobile: false, isTouch: false },
] as const;

describe('Chat turn rhythm', () => {
  for (const layout of layouts) {
    it(`spaces every two neighbouring messages by the scale (${layout.name})`, async () => {
      await page.viewport(layout.width, layout.height);
      await emulateTouch(layout.isTouch);
      expect(globalThis.matchMedia('(pointer: coarse)').matches).toBe(layout.isTouch);
      saved.add('u1');
      saved.add('u2');
      /* The chat lane: the phone's drawer spans the screen; desktop's lane is a 440 px column. */
      const frame = mount(transcript(), {
        status: 'streaming',
        width: layout.isMobile ? layout.width : 440,
        isMobile: layout.isMobile,
      });
      await settle();
      await page.screenshot({ element: frame, path: `${evidence}/${layout.name}.png` });
      const gaps = measureTurnRhythm(frame);
      /* Every neighbour the scale names is drawn: a request's answer, an answer's next request, an answer after an answer. */
      expect(new Set(gaps.map(({ pair, span }) => `${pair} ${span}`))).toEqual(
        new Set(['user->assistant in-turn', 'assistant->user between-turns', 'assistant->assistant in-turn']),
      );
      for (const { pair, span, gap } of gaps) {
        expect.soft(gap, `${pair} ${span}`).toBeCloseTo(span === 'in-turn' ? inTurnGap : betweenTurnsGap, 0);
      }
      /* On a phone the Tasks sheet holds the latest task list, so the answer that is only that list draws nothing. */
      expect(frame.querySelectorAll('[data-slot="chat-message"]')).toHaveLength(layout.isMobile ? 7 : 8);
    });
  }
});

/** The chat's log for turn `u1`: admitted, running, then ended `terminal`. */
const endTurn = (terminal: 'completed' | 'cancelled' | 'failed'): void => {
  const rows = [
    lifecycleRow(0, 'admitted'),
    logRow(1, { type: 'message.appended', message: { id: 'u1', role: 'user', content: 'Blend the rib' } }),
    lifecycleRow(2, 'running'),
    lifecycleRow(3, terminal),
  ];
  chat.projection = reduceChatProjection(initialChatProjection, {
    type: 'batch',
    answer: { status: 'batch', cursor: 0, nextCursor: rows.length, endCursor: rows.length, events: rows },
  }).state;
};

describe('A turn that did not complete', () => {
  const stoppedTurn = (): MyUIMessage[] => [
    request('u1', 'Blend the rib into the head.', 3 * minute),
    answer(
      'a1',
      [
        text('I’ll replace the ball joint with one smooth curve into the cone.'),
        readFile('r1', 'main.ts'),
        command('c1', 'pnpm build'),
      ],
      { ago: 3 * minute },
    ),
  ];

  it('folds a completed turn under its "Worked for" line', async () => {
    endTurn('completed');
    mount(stoppedTurn(), { status: 'ready', width: 440, isMobile: false });
    await settle();
    expect(screen.getByText(/^Worked for/u)).toBeVisible();
  });

  it.each(['cancelled', 'failed'] as const)(
    'never folds a %s turn: its words and steps stay in view, with no "Worked for" line',
    async (terminal) => {
      endTurn(terminal);
      mount(stoppedTurn(), { status: 'ready', width: 440, isMobile: false });
      await settle();
      expect(screen.queryByText(/^Worked for/u)).toBeNull();
      expect(screen.getByText('I’ll replace the ball joint with one smooth curve into the cone.')).toBeVisible();
      expect(screen.queryByText(/stopped before it finished/u)).toBeNull();
    },
  );
});

/** A small solid image, as a capture returns one. */
const pixel = (hue: number): string => {
  const canvas = document.createElement('canvas');
  canvas.width = 32;
  canvas.height = 32;
  const context = canvas.getContext('2d')!;
  context.fillStyle = `hsl(${String(hue)} 60% 40%)`;
  context.fillRect(0, 0, 32, 32);
  return canvas.toDataURL('image/png');
};
const capture = (id: string, count: number): MyMessagePart =>
  ({
    type: 'tool-screenshot',
    toolCallId: id,
    state: 'output-available',
    input: { angles: ['front'], targetFile: 'main.ts' },
    output: {
      images: Array.from({ length: count }, (_, index) => ({
        view: '3d',
        angle: 'front',
        dataUrl: pixel(index * 50),
      })),
    },
  }) as unknown as MyMessagePart;

describe('The "Worked for" line at any width', () => {
  for (const width of [440, 320, 260, 220, 180]) {
    it(`never lets its words run under its previews (${String(width)}px)`, async () => {
      await page.viewport(1024, 768);
      endTurn('completed');
      const frame = mount(
        [
          request('u1', 'What kind of electric drill do you want?', 3 * minute),
          answer(
            'a1',
            [
              text('Sketching the drill.'),
              readFile('r1', 'main.ts'),
              command('c1', 'pnpm geospec run'),
              capture('s1', 6),
              text('Here are two takes on the drill.'),
            ],
            { ago: 3 * minute },
          ),
        ],
        { status: 'ready', width, isMobile: false },
      );
      await settle();
      const line = frame.querySelector<HTMLElement>('[data-slot="worked-fold"] button')!;
      expect(line).toHaveAccessibleName(/^Worked for 1m 4s · /u);
      const box = line.getBoundingClientRect();
      const label = line.querySelector<HTMLElement>('[data-slot="activity-line-label"]')!.getBoundingClientRect();
      const trailing = line.querySelector<HTMLElement>('[data-slot="activity-line-trailing"]');
      /* Every part of the line paints inside it, and the words end before the previews begin. */
      for (const child of line.children) {
        const rect = child.getBoundingClientRect();
        const name = child instanceof HTMLElement ? (child.dataset['slot'] ?? child.tagName) : child.tagName;
        if (rect.width > 0) {
          expect.soft(rect.right, name).toBeLessThanOrEqual(box.right + 1);
        }
      }
      if (trailing !== null && trailing.getBoundingClientRect().width > 0) {
        expect(label.right).toBeLessThanOrEqual(trailing.getBoundingClientRect().left);
      }
      /* The words are never squeezed out: the previews give way first. */
      expect(label.width).toBeGreaterThan(40);
      await page.screenshot({ element: line, path: `${evidence}/worked-for-${String(width)}.png` });
    });
  }
});
