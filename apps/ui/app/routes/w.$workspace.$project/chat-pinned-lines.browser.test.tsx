import '#styles/global.css';
import { forwardRef, useCallback, useState } from 'react';
import type { ReasoningUIPart } from 'ai';
import { Virtuoso } from 'react-virtuoso';
import type { ScrollerProps } from 'react-virtuoso';
import { act, cleanup, render } from '@testing-library/react';
import { page } from 'vitest/browser';
import { afterEach, describe, expect, it } from 'vitest';
import { ChatActivityGroup, ChatActivityRow } from '@taucad/chat-ui/components/chat-activity-group';
import { ChatWorkedFold } from '@taucad/chat-ui/components/chat-worked-fold';
import { ChatMessageReasoning } from '#routes/w.$workspace.$project/chat-message-reasoning.js';
import { ChatPinnedLines } from '#routes/w.$workspace.$project/chat-pinned-lines.js';

/**
 * The pinned disclosure lines in a real browser, with the shipped styles: real thought, activity-group and worked-fold
 * lines in a Virtuoso list, and the overlay mounted beside the list as the chat history mounts it. Review screenshots
 * land in `out/research/chat-pinned-lines/`.
 */

const sentence =
  'I am checking the fan frame clearance next, since the flange sits just forward of the spindles and I need to confirm the bolt heads do not reach the lever arms. ';
const longThought = (title: string, sentences: number): ReasoningUIPart[] => [
  {
    type: 'reasoning',
    text: `**${title}**\n\n${Array.from({ length: sentences }, () => sentence).join('\n\n')}`,
    state: 'done',
  },
];

function Turn({ index }: { readonly index: number }): React.JSX.Element {
  return (
    <div data-slot='chat-message' className='mx-auto flex w-[calc(100%-1rem)] max-w-xl flex-col gap-2 px-3 py-3'>
      <p className='ml-auto rounded-lg bg-neutral/10 px-3 py-2 text-sm'>Turn {index}: refine the casing flanges</p>
      <ChatMessageReasoning parts={longThought(`Planning turn ${String(index)}`, 2)} isMessageActive={false} />
      <ChatActivityGroup summary={`Read files, ran commands (turn ${String(index)})`} isSettled>
        <ChatActivityRow>
          <ChatMessageReasoning parts={longThought('Checking the casing profile', 3)} isMessageActive={false} />
        </ChatActivityRow>
        <ChatActivityRow>
          <ChatMessageReasoning parts={longThought('Placing the fuel manifold', 14)} isMessageActive={false} />
        </ChatActivityRow>
        <ChatActivityRow>
          <ChatMessageReasoning parts={longThought('Sizing the bolts', 3)} isMessageActive={false} />
        </ChatActivityRow>
      </ChatActivityGroup>
      <ChatMessageReasoning parts={longThought('Choosing flange stations', 2)} isMessageActive={false} />
      <ChatMessageReasoning parts={longThought('Reviewing the fan frame clearance', 16)} isMessageActive={false} />
      <ChatWorkedFold summary='Edited files' elapsed='2m 4s'>
        <p className='text-sm'>{sentence.repeat(6)}</p>
      </ChatWorkedFold>
      <p className='text-sm'>{sentence.repeat(10)}</p>
    </div>
  );
}

const Scroller = forwardRef<HTMLDivElement, ScrollerProps>(function Scroller(props, ref) {
  return <div {...props} ref={ref} data-testid='scroller' className='[scrollbar-gutter:stable]' />;
});
const components = { Scroller };
const turns = [1, 2, 3];

function Harness({ height }: { readonly height: number }): React.JSX.Element {
  const [scroller, setScroller] = useState<HTMLElement | undefined>();
  const scrollerRef = useCallback((element: unknown) => {
    setScroller(element instanceof HTMLElement ? element : undefined);
  }, []);
  return (
    <div className='bg-background p-4'>
      <div className='flex w-[340px] flex-col overflow-hidden rounded-lg border bg-sidebar/50' style={{ height }}>
        <div className='h-10 shrink-0 border-b bg-sidebar px-3 py-2 text-sm font-medium'>Initial chat</div>
        <div className='relative mt-1 flex min-h-0 min-w-0 flex-1 flex-col'>
          <Virtuoso
            data={turns}
            itemContent={(_, turn) => <Turn index={turn} />}
            components={components}
            scrollerRef={scrollerRef}
            className='min-h-0 min-w-0 flex-1'
          />
          <ChatPinnedLines scroller={scroller} />
        </div>
      </div>
    </div>
  );
}

const frame = async (): Promise<void> =>
  act(
    async () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            resolve();
          });
        });
      }),
  );

const scroller = (): HTMLElement => document.querySelector<HTMLElement>('[data-testid=scroller]')!;
const pinned = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[data-slot=chat-pinned-line]')];
const pinnedLabels = (): string[] =>
  pinned().map((line) => line.querySelector('[data-slot=activity-line-label]')?.textContent ?? '');
const triggerNamed = (name: string): HTMLElement => {
  const label = [...document.querySelectorAll('[data-slot=chat-row] [data-slot=activity-line-label]')].find((node) =>
    node.textContent.includes(name),
  );
  return label!.closest<HTMLElement>('[data-state]')!;
};
const open = async (name: string): Promise<void> => {
  await act(async () => {
    triggerNamed(name).click();
  });
  await frame();
};
/** Scrolls so the named line's row sits `by` pixels above the scroller's top edge. */
const scrollPast = async (name: string, by: number): Promise<void> => {
  const row = triggerNamed(name).parentElement!;
  scroller().scrollTop += row.getBoundingClientRect().top - scroller().getBoundingClientRect().top + by;
  await frame();
  await frame();
};
const shot = async (name: string): Promise<void> => {
  await page.screenshot({ path: `../../../../../out/research/chat-pinned-lines/${name}.png` });
};

afterEach(() => {
  cleanup();
  document.documentElement.classList.remove('dark');
});

describe('ChatPinnedLines', () => {
  it('pins nothing while every line is closed', async () => {
    render(<Harness height={640} />);
    await frame();
    scroller().scrollTop = 900;
    await frame();

    expect(pinned()).toHaveLength(0);
  });

  it('pins an opened thought whose body crosses the top, with the lines just above it', async () => {
    render(<Harness height={640} />);
    await frame();
    await open('Reviewing the fan frame clearance');
    await scrollPast('Reviewing the fan frame clearance', 200);

    expect(pinnedLabels()).toEqual([
      'Read files, ran commands (turn 1)',
      'Choosing flange stations',
      'Reviewing the fan frame clearance',
    ]);
    const current = pinned().at(-1)!;
    expect(current).toHaveAttribute('data-state', 'open');
    expect(current).toHaveAttribute('data-current');
    expect(pinned()[0]).toHaveAttribute('data-state', 'closed');
    /* Each stand-in stands at its real line's edge and width. */
    const real = triggerNamed('Reviewing the fan frame clearance').getBoundingClientRect();
    const stand = current.getBoundingClientRect();
    expect(Math.abs(stand.left - real.left)).toBeLessThan(1);
    expect(Math.abs(stand.width - real.width)).toBeLessThan(1);
    /* The stack is out of the accessibility tree and the tab order. */
    expect(document.querySelector('[data-slot=chat-pinned-lines]')).toHaveAttribute('aria-hidden', 'true');
    expect(current.tabIndex).toBe(-1);
    await shot('desktop-three-lines');
  });

  it('paints the stack on the pane surface in the dark theme', async () => {
    document.documentElement.classList.add('dark');
    render(<Harness height={640} />);
    await frame();
    await open('Reviewing the fan frame clearance');
    await scrollPast('Reviewing the fan frame clearance', 200);

    const band = document.querySelector('[data-slot=chat-pinned-band]')!;
    expect(band.getBoundingClientRect().height).toBe(72);
    expect(pinned()).toHaveLength(3);
    await shot('dark-three-lines');
  });

  it('closes the real line from its stand-in and keeps it where the stand-in was', async () => {
    render(<Harness height={640} />);
    await frame();
    await open('Reviewing the fan frame clearance');
    await scrollPast('Reviewing the fan frame clearance', 200);
    const current = pinned().at(-1)!;
    const slotTop = current.getBoundingClientRect().top;

    await act(async () => {
      current.click();
    });
    await frame();
    await frame();

    const real = triggerNamed('Reviewing the fan frame clearance');
    expect(real).toHaveAttribute('data-state', 'closed');
    expect(Math.abs(real.parentElement!.getBoundingClientRect().top - slotTop)).toBeLessThan(1.5);
    expect(pinned()).toHaveLength(0);
    await shot('desktop-after-close');
  });

  it('reopens a line above from its stand-in and lands on it', async () => {
    render(<Harness height={640} />);
    await frame();
    await open('Reviewing the fan frame clearance');
    await scrollPast('Reviewing the fan frame clearance', 200);
    const above = pinned().find((line) => line.textContent.includes('Choosing flange stations'))!;
    const slotTop = above.getBoundingClientRect().top;

    await act(async () => {
      above.click();
    });
    await frame();
    await frame();

    const real = triggerNamed('Choosing flange stations');
    expect(real).toHaveAttribute('data-state', 'open');
    expect(Math.abs(real.parentElement!.getBoundingClientRect().top - slotTop)).toBeLessThan(1.5);
    /* What it opened is read from its real line, never from under the stack. */
    const stackBottom = document.querySelector('[data-slot=chat-pinned-lines] > div')!.getBoundingClientRect().bottom;
    expect(real.parentElement!.getBoundingClientRect().top).toBeGreaterThanOrEqual(stackBottom - 0.5);
    await shot('desktop-after-reopen');
  });

  it('keeps the open group above a thought opened inside it', async () => {
    render(<Harness height={640} />);
    await frame();
    await open('Read files, ran commands (turn 1)');
    await open('Placing the fuel manifold');
    await scrollPast('Placing the fuel manifold', 160);

    expect(pinnedLabels()).toEqual([
      'Read files, ran commands (turn 1)',
      'Checking the casing profile',
      'Placing the fuel manifold',
    ]);
    expect(pinned()[0]).toHaveAttribute('data-state', 'open');
    expect(pinned().at(-1)).toHaveAttribute('data-current');
    /* The row inside the group stands indented, as its real line does. */
    expect(pinned()[1]!.getBoundingClientRect().left).toBeGreaterThan(pinned()[0]!.getBoundingClientRect().left);
    await shot('desktop-nested-group');
  });

  it('pushes the stack up as the body it rides ends, then lets it go', async () => {
    render(<Harness height={640} />);
    await frame();
    await open('Reviewing the fan frame clearance');
    const body = document.querySelector(
      `#${CSS.escape(triggerNamed('Reviewing the fan frame clearance').getAttribute('aria-controls')!)}`,
    )!;
    const viewportTop = scroller().getBoundingClientRect().top;
    /* Leave 30 px of the body under the top edge: a 72 px stack must move up 42 px. */
    scroller().scrollTop += body.getBoundingClientRect().bottom - viewportTop - 30;
    await frame();
    await frame();

    const stack = document.querySelector<HTMLElement>('[data-slot=chat-pinned-lines] > div')!;
    expect(pinned()).toHaveLength(3);
    expect(new DOMMatrix(getComputedStyle(stack).transform).m42).toBeCloseTo(-42, 0);
    await shot('desktop-push-out');

    scroller().scrollTop += 40;
    await frame();
    await frame();
    expect(pinned()).toHaveLength(0);
  });

  it('takes no layout in the list, so the scroller never jumps when lines pin', async () => {
    render(<Harness height={640} />);
    await frame();
    await open('Reviewing the fan frame clearance');
    await scrollPast('Reviewing the fan frame clearance', -10);
    const before = { top: scroller().scrollTop, height: scroller().scrollHeight };
    expect(pinned()).toHaveLength(0);

    scroller().scrollTop += 20;
    await frame();
    await frame();

    expect(pinned().length).toBeGreaterThan(0);
    expect(scroller().scrollTop).toBe(before.top + 20);
    expect(scroller().scrollHeight).toBe(before.height);
    expect(scroller().contains(document.querySelector('[data-slot=chat-pinned-lines]'))).toBe(false);
  });

  it('pins fewer lines in a short pane', async () => {
    render(<Harness height={260} />);
    await frame();
    await open('Reviewing the fan frame clearance');
    await scrollPast('Reviewing the fan frame clearance', 200);

    expect(pinnedLabels()).toEqual(['Choosing flange stations', 'Reviewing the fan frame clearance']);
    await shot('short-pane-two-lines');
  });
});
