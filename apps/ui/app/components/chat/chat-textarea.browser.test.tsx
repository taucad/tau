import { chatComposerModelPillProps } from '@taucad/chat-ui/components/chat-input-styles';
import '#styles/global.css';
import { createRef, useRef, useState } from 'react';
import type { ComponentProps } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commands, page } from 'vitest/browser';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { Button } from '@taucad/ui/components/button';
import type { Ask } from '@taucad/chat';
import type { ChatTextareaDragKind } from '#components/chat/chat-textarea-types.js';
import type { ChatDragEvent } from '#components/chat/chat-drop-zone.js';
import { kernelConfigurations } from '@taucad/types/constants';
import { storedRef } from '@taucad/chat-ui/utils/attachment.test-utils';
import { testToolCallId } from '#services/agent-ids.fixture.js';
import { askIdSchema } from '@taucad/chat';

let dictationAvailable = false;
let transcription: ReturnType<typeof Promise.withResolvers<string>> | undefined;
let recordLevel: ((level: number) => void) | undefined;
let microphonePermission: ReturnType<typeof Promise.withResolvers<void>> | undefined;
vi.doMock('#components/dictation/dictation-client.js', () => ({
  fetchDictationStatus: async () => ({ available: dictationAvailable }),
  transcribeDictation: async () => transcription?.promise ?? 'Make the corners round.',
}));
vi.doMock('#components/dictation/dictation-capture.js', () => ({
  captureDictation: async ({ onLevel }: { onLevel: (level: number) => void }) => {
    await microphonePermission?.promise;
    recordLevel = onLevel;
    return { finish: async () => new Blob([], { type: 'audio/wav' }), cancel: () => undefined };
  },
}));

vi.doMock('#hooks/active-chat-provider.js', () => ({
  useActiveChatSession: () => undefined,
  useChatComposer: () => ({
    kernel: { kernel: kernelConfigurations.find((kernel) => kernel.id === 'manifold'), preference: 'manifold' },
    execution: { execution: { kind: 'tau', model: 'm' } },
    contextUsage: undefined,
  }),
}));
vi.doMock('@taucad/ui/components/keyboard', () => ({
  useKeybinding: () => ({ formattedKeyCombination: '⌘.' }),
}));
vi.doMock('#hooks/use-skills-catalog.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useSkillsCatalog: () => [],
  useSkillsCatalogState: () => ({ commands: [], prompt: [], status: 'ready', retry: () => undefined }),
}));
vi.doMock('#hooks/use-cad-agent-config.js', () => ({
  useAgentHostPlacements: () => ({ targets: [], loading: false }),
}));
vi.doMock('#hooks/use-file-manager.js', () => ({
  useFileManager: () => undefined,
  useOptionalFileManager: () => undefined,
}));
vi.doMock('#components/chat/chat-agent-sheet.js', () => ({
  ChatAgentSheet: () => (
    <Button {...chatComposerModelPillProps}>
      <span data-slot='trigger-model' className='truncate'>
        Haiku 5.5
      </span>
    </Button>
  ),
}));
/* The + menu's location actions navigate; the composer renders here without a router. */
vi.doMock('react-router', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useNavigate: () => () => undefined,
}));
vi.doMock('#components/chat/chat-kernel-selector.js', () => ({
  useKernelChoices: () => ({ groups: [], top: [], more: [], rows: [], choose: () => false }),
  KernelRow: (): React.ReactNode => null,
}));
vi.doMock('@taucad/ui-kit/icons/svg-icon', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  SvgIcon: () => <span className='size-4' />,
}));
vi.doMock('@taucad/files-ui/components/files/file-link', () => ({
  FileLink: ({ children }: { readonly children: React.ReactNode }) => <span>{children}</span>,
}));

declare module 'vitest/internal/browser' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Augments the installed browser command registry.
  interface BrowserCommands {
    composerPointer(coarse: boolean): Promise<void>;
    composerReducedMotion(reduce: boolean): Promise<void>;
  }
}

const { ChatTextareaDesktop } = await import('#components/chat/chat-textarea-desktop.js');
const { ProjectComposerHandOff } = await import('#components/chat/project-composer-hand-off.js');
const { captureHandOff } = await import('#components/hand-off/hand-off.js');
const { resetHandOffStoreForTest } = await import('#components/hand-off/hand-off-store.js');
const { chatDragKindOf } = await import('#components/chat/chat-drop-zone.js');
const { QuestionCard } = await import('#components/chat/question-card.js');
const { ChatTextareaSkeleton } = await import('@taucad/chat-ui/components/chat-textarea-skeleton');
type ComposerProps = ComponentProps<typeof ChatTextareaDesktop>;
const noop = (): void => undefined;
const asyncNoop = async (): Promise<void> => undefined;
/** Lets the microphone's expansion into the stop pill finish, so geometry reads its resting place. */
const settleDictationEntrance = async (): Promise<void> => {
  await Promise.all(
    document
      .getAnimations()
      .filter((animation) => animation.effect?.getComputedTiming().endTime !== Number.POSITIVE_INFINITY)
      .map(async (animation) => animation.finished),
  );
};
const image = storedRef({ hash: '1'.repeat(64), mediaType: 'image/png' });
const pdf = storedRef({ hash: '2'.repeat(64), mediaType: 'application/pdf', filename: 'spec.pdf' });
const scenarios = [
  { name: 'empty', props: {} },
  { name: 'single line', props: { inputText: 'Build a bracket' } },
  { name: 'multiline', props: { inputText: 'Build a bracket\nWith two holes\nAnd rounded corners' } },
  { name: 'scrolling text', props: { inputText: 'Another line\n'.repeat(30) } },
  {
    name: 'context chip',
    props: {
      inputText: 'Use $imagegen',
      acpAgentId: 'codex',
      acpSessionData: {
        type: 'acp-session',
        id: 'session',
        agentId: 'codex',
        configOptions: [],
        commands: [{ name: '$imagegen', description: 'Generate images' }],
      },
    },
  },
  { name: 'image', props: { attachments: [image] } },
  { name: 'document', props: { attachments: [pdf] } },
  { name: 'mixed attachments', props: { attachments: [image, pdf], inputText: 'Use these references' } },
  { name: 'overflowing attachments', props: { attachments: Array.from({ length: 8 }, () => image) } },
  { name: 'blocked attachment', props: { attachments: [pdf], sendBlockReason: 'This model cannot read PDFs' } },
  { name: 'attaching', props: { isAttaching: true } },
  { name: 'unavailable', props: { isSubmitDisabled: true, attachmentInputSupported: false } },
  { name: 'submitting', props: { isSubmitting: true, status: 'submitted', inputText: 'Build a bracket' } },
  { name: 'streaming', props: { status: 'streaming' } },
  { name: 'resume', props: { canResume: true } },
  { name: 'image drag', props: { dragKind: 'image' } },
  { name: 'viewer drag', props: { dragKind: 'viewer' } },
  { name: 'reference drag', props: { dragKind: 'reference' } },
  { name: 'new project', props: { enableContextActions: false, enableKernelSelector: false } },
] satisfies Array<{ name: string; props: Partial<ComposerProps> }>;

/** The props every composer here starts from; a test overrides what it is about. */
// oxlint-disable-next-line @typescript-eslint/no-restricted-types -- React ref object
const composerDefaults = (containerReference: React.RefObject<HTMLDivElement | null>): ComposerProps => ({
  enableAutoFocus: false,
  dragKind: undefined,
  isSubmitting: false,
  isAttaching: false,
  inputText: '',
  attachments: [],
  attachmentDirectory: undefined,
  sendBlockReason: undefined,
  attachmentAccept: 'image/png,application/pdf',
  attachmentInputSupported: true,
  status: 'ready',
  formattedCancelKeyCombination: '⌘.',
  treeService: undefined,
  chats: [],
  setDraftText: noop,
  fileInputReference: createRef<HTMLInputElement>(),
  containerReference,
  focusEditorRef: { current: undefined },
  addContextChipsRef: { current: undefined },
  addContextReferencesRef: { current: undefined },
  handleSubmit: asyncNoop,
  handleCancelClick: noop,
  handleDragOver: noop,
  handleDragLeave: noop,
  handleDrop: asyncNoop,
  handlePaste: () => false,
  handleFileSelect: noop,
  handleFileChange: noop,
  handleAddImage: noop,
  onScreenshotAction: noop,
  handleTextareaBlur: noop,
  removeAttachment: noop,
});

const renderComposer = (props: Partial<ComposerProps>) => {
  const containerReference = createRef<HTMLDivElement>();
  const view = render(
    <TooltipProvider>
      <section aria-label='Composer' className='p-4'>
        <ChatTextareaDesktop {...composerDefaults(containerReference)} {...props} />
      </section>
    </TooltipProvider>,
  );
  return { ...view, containerReference };
};

afterEach(() => {
  cleanup();
  dictationAvailable = false;
  transcription = undefined;
  recordLevel = undefined;
  microphonePermission = undefined;
  globalThis.document.documentElement.classList.remove('light', 'dark', 'black', 'high-contrast');
});

for (const width of [320, 600]) {
  for (const mode of ['main', 'edit'] as const) {
    describe(`${width}px ${mode} composer`, () => {
      it.each(scenarios)('should preserve top padding and bottom inset with $name', async ({ name, props }) => {
        await page.viewport(width, 720);
        globalThis.document.documentElement.classList.toggle('dark', width === 600);
        const { containerReference } = renderComposer({ ...props, mode });
        const editor = await screen.findByRole('textbox');
        const container = containerReference.current!;
        const bounds = container.getBoundingClientRect();
        const style = getComputedStyle(container);
        const firstContent = screen.queryByLabelText('Attachments') ?? editor;
        const action = screen.getByRole('button', { name: /^(Send|Stop|Resume)$/u });
        const top = firstContent.getBoundingClientRect().top - bounds.top - Number.parseFloat(style.borderTopWidth);
        const bottom =
          bounds.bottom - action.getBoundingClientRect().bottom - Number.parseFloat(style.borderBottomWidth);

        expect(top).toBeCloseTo(12, 1);
        expect(bottom).toBeCloseTo(8, 1);
        if (mode === 'main' && action.getAttribute('aria-label') !== 'Resume') {
          const right = bounds.right - action.getBoundingClientRect().right - Number.parseFloat(style.borderRightWidth);
          expect(right).toBeCloseTo(8, 1);
          expect(bottom).toBeCloseTo(right, 1);
        }
        const addBounds = screen.getByRole('button', { name: 'Add context' }).getBoundingClientRect();
        const actionBounds = action.getBoundingClientRect();
        expect((addBounds.top + addBounds.bottom) / 2).toBeCloseTo((actionBounds.top + actionBounds.bottom) / 2);
        expect(container.scrollWidth).toBe(container.clientWidth);
        if (mode === 'main' && ['empty', 'mixed attachments', 'blocked attachment', 'context chip'].includes(name)) {
          await page.screenshot({
            element: screen.getByRole('region', { name: 'Composer' }),
            path: `../../../../../out/test-results/composer/${width}-${name.replaceAll(' ', '-')}.png`,
          });
        }
      });

      it('should match the empty skeleton height and retain padding on focus', async () => {
        await page.viewport(width, 720);
        const { containerReference } = renderComposer({ mode });
        const editor = page.getByRole('textbox');
        await editor.click();
        const { height } = containerReference.current!.getBoundingClientRect();
        cleanup();
        const { container } = render(<ChatTextareaSkeleton />);
        expect(container.firstElementChild!.getBoundingClientRect().height).toBe(height);
      });
    });
  }
}

describe('composer bar resize geometry', () => {
  it('refits after an actual loading font completes', async () => {
    await page.viewport(800, 720);
    await document.fonts.ready;
    const font = new FontFace('ComposerLoadingFixture', 'url(/fonts/GeistMono-Variable.woff2?composer-loading)');
    document.fonts.add(font);
    const style = document.createElement('style');
    style.textContent = '[data-slot=trigger-model] { font-family: ComposerLoadingFixture, monospace; }';
    document.head.append(style);
    const scrollWidth = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollWidth')?.get;
    if (!scrollWidth) {
      throw new Error('The browser native scrollWidth getter is unavailable.');
    }
    const fontReads: number[] = [];
    const measurement = vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockImplementation(function (this: Element) {
      const width = Number(scrollWidth.call(this));
      if (
        this instanceof HTMLElement &&
        this.dataset['slot'] === 'trigger-model' &&
        new Error('Composer geometry read').stack?.includes('refitWhenFontsLoad')
      ) {
        fontReads.push(width);
      }
      return width;
    });
    try {
      const loaded = font.load();
      expect(document.fonts.status).toBe('loading');
      const { container } = renderComposer({ enableKernelSelector: true });
      await loaded;
      await document.fonts.ready;
      await Promise.resolve();
      expect(font.status).toBe('loaded');
      expect(fontReads.length).toBeGreaterThan(0);
      const model = container.querySelector<HTMLElement>('[data-slot=trigger-model]')!;
      expect(model.scrollWidth).toBeLessThanOrEqual(model.clientWidth);
    } finally {
      measurement.mockRestore();
      style.remove();
      document.fonts.delete(font);
    }
  });

  it('does not refit unchanged geometry for fonts already loaded before mounting', async () => {
    await page.viewport(800, 720);
    const warm = renderComposer({ enableKernelSelector: true });
    await document.fonts.ready;
    warm.unmount();
    await document.fonts.ready;
    expect(document.fonts.status).toBe('loaded');
    const scrollWidth = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollWidth')?.get;
    if (!scrollWidth) {
      throw new Error('The browser native scrollWidth getter is unavailable.');
    }
    const reads: Array<{ stack: string; width: number; barWidth: number; text: string }> = [];
    const measurement = vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockImplementation(function (this: Element) {
      const width = Number(scrollWidth.call(this));
      if (this instanceof HTMLElement && this.dataset['slot'] === 'trigger-model') {
        reads.push({
          stack: new Error('Composer geometry read').stack ?? '',
          width,
          barWidth: this.closest('[data-slot=composer-bar]')!.getBoundingClientRect().width,
          text: this.textContent,
        });
      }
      return width;
    });
    try {
      const { container } = renderComposer({ enableKernelSelector: true });
      const model = container.querySelector<HTMLElement>('[data-slot=trigger-model]')!;
      const bar = container.querySelector<HTMLElement>('[data-slot=composer-bar]')!;
      const initial = { text: model.textContent, width: bar.getBoundingClientRect().width };
      expect(reads.length).toBeGreaterThan(0);
      await document.fonts.ready;
      await Promise.resolve();
      expect(document.fonts.status).toBe('loaded');
      expect({ text: model.textContent, width: bar.getBoundingClientRect().width }).toEqual(initial);
      const fontReads = reads.filter((read) => read.stack.includes('refitWhenFontsLoad'));
      for (const read of fontReads) {
        expect({ text: read.text, width: read.barWidth }).toEqual(initial);
        expect(read.width).toBe(reads[0]!.width);
      }
      expect(fontReads).toHaveLength(0);
    } finally {
      measurement.mockRestore();
    }
  });

  it('restores the labels when widened and refits changed model text at the same width', async () => {
    await page.viewport(320, 720);
    const { container } = renderComposer({ enableKernelSelector: true });
    const bar = container.querySelector<HTMLElement>('[data-slot=composer-bar]');
    const model = container.querySelector<HTMLElement>('[data-slot=trigger-model]');
    if (!bar || !model) {
      throw new Error('The rendered composer bar is missing.');
    }
    // This suite substitutes the model control; these are real CSS/layout assertions,
    // not acceptance of a product model/level selection gesture.
    model.textContent = 'A sufficiently long current model name';
    await expect.poll(() => Object.hasOwn(bar.dataset, 'hideLevel')).toBe(true);
    await page.viewport(800, 720);
    await expect.poll(() => Object.hasOwn(bar.dataset, 'hideLevel')).toBe(false);
    expect(model.scrollWidth).toBeLessThanOrEqual(model.clientWidth);
    await page.viewport(320, 720);
    await expect.poll(() => Object.hasOwn(bar.dataset, 'hideLevel')).toBe(true);
    model.textContent = 'Short';
    await expect.poll(() => Object.hasOwn(bar.dataset, 'hideLevel')).toBe(false);
    expect(model.scrollWidth).toBeLessThanOrEqual(model.clientWidth);
  });
});

describe('dictation recording and transcription', () => {
  it.each([
    { width: 800, theme: 'light', status: 'streaming' },
    { width: 800, theme: 'dark', status: 'streaming' },
    { width: 320, theme: 'light', status: 'streaming' },
    { width: 800, theme: 'light', status: 'ready' },
  ] as const)(
    'should record and transcribe at $width in $theme mode while $status',
    async ({ width, theme, status }) => {
      await page.viewport(width, 480);
      document.documentElement.classList.toggle('dark', theme === 'dark');
      dictationAvailable = true;
      transcription = Promise.withResolvers<string>();
      const cancelChat = vi.fn();
      const submit = vi.fn().mockResolvedValue(undefined);
      const { containerReference } = renderComposer({
        status,
        inputText: 'Keep working on the bracket.',
        handleCancelClick: cancelChat,
        handleSubmit: submit,
      });
      await page.getByRole('button', { name: 'Dictate', exact: true }).click();
      await expect.element(page.getByRole('button', { name: 'Stop dictation', exact: true })).toBeVisible();
      await settleDictationEntrance();
      act(() => {
        // Deterministic microphone samples; the real composer and dictation hook render them.
        for (let index = 0; index < 100; index++) {
          const peak = Math.max(0, Math.sin(index * 0.31) + Math.sin(index * 0.79) * 0.6 - 0.6);
          recordLevel?.(index > 45 ? Math.max(peak * 0.12, Math.abs(Math.sin(index * 0.9)) * 0.08) : 0);
        }
      });
      const waveform = screen.getByRole('img', { name: 'Microphone waveform' });
      const cancelRecording = screen.getByRole('button', { name: 'Cancel dictation' });
      const stopRecording = screen.getByRole('button', { name: 'Stop dictation' });
      // The microphone expands in place into the stop pill holding the waveform; cancel sits on its left, and
      // the bar's other controls stay where they were.
      expect(stopRecording).toContainElement(waveform);
      expect(cancelRecording.getBoundingClientRect().right).toBeLessThanOrEqual(
        stopRecording.getBoundingClientRect().left,
      );
      // Dictating offers Send even while a turn streams, so the pill's stop square is the only stop.
      expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
      expect(stopRecording.getBoundingClientRect().right).toBeLessThanOrEqual(
        screen.getByRole('button', { name: 'Send' }).getBoundingClientRect().left,
      );
      expect(screen.getByRole('button', { name: 'Add context' })).toBeVisible();
      expect(containerReference.current!.scrollWidth).toBe(containerReference.current!.clientWidth);
      await page.getByRole('textbox').click();
      await page.screenshot({
        element: screen.getByRole('region', { name: 'Composer' }),
        path: `../../../../../out/test-results/composer/dictation-${width}-${theme}-${status}.png`,
      });
      await page.getByRole('button', { name: 'Stop dictation', exact: true }).click();
      await expect.element(page.getByRole('status', { name: 'Transcribing', exact: true })).toBeVisible();
      expect(screen.queryByRole('img', { name: 'Microphone waveform' })).toBeNull();
      await expect.element(page.getByRole('button', { name: 'Cancel dictation' })).toBeEnabled();
      await expect
        .element(page.getByRole('button', { name: 'Transcribing', exact: true }))
        .toHaveAttribute('aria-busy', 'true');
      await page.getByRole('textbox').click();
      await page.screenshot({
        element: screen.getByRole('region', { name: 'Composer' }),
        path: `../../../../../out/test-results/composer/transcribing-${width}-${theme}-${status}.png`,
      });
      await act(async () => {
        transcription?.resolve('Make the corners round.');
      });
      await expect
        .element(page.getByRole('textbox'))
        .toHaveTextContent('Keep working on the bracket. Make the corners round.');
      expect(submit).not.toHaveBeenCalled();
      expect(cancelChat).not.toHaveBeenCalled();
      if (status === 'streaming') {
        await page.getByRole('button', { name: 'Stop', exact: true }).click();
        expect(cancelChat).toHaveBeenCalledOnce();
      }
    },
  );
});

describe('dictation idle waveform', () => {
  /** Pauses the row's batch glide at `time` milliseconds and waits for that frame to paint. */
  const seekGlide = async (row: HTMLElement, time: number): Promise<CSSAnimation> => {
    const [glide] = row.getAnimations() as CSSAnimation[];
    expect(glide, 'the bar row should glide between batches').toBeDefined();
    glide!.pause();
    glide!.currentTime = time;
    await new Promise((resolve) => {
      requestAnimationFrame(resolve);
    });
    return glide!;
  };

  it.each(['light', 'dark'] as const)(
    'should scroll a flat dotted line while the microphone is silent in %s mode',
    async (theme) => {
      await page.viewport(800, 480);
      document.documentElement.classList.toggle('dark', theme === 'dark');
      dictationAvailable = true;
      transcription = Promise.withResolvers<string>();
      renderComposer({ status: 'ready', inputText: '' });
      await page.getByRole('button', { name: 'Dictate', exact: true }).click();
      await expect.element(page.getByRole('button', { name: 'Stop dictation', exact: true })).toBeVisible();
      await settleDictationEntrance();
      act(() => {
        // A silent microphone still delivers a zero-level batch every 100ms.
        for (let index = 0; index < 40; index++) {
          recordLevel?.(0);
        }
      });
      const waveform = screen.getByRole('img', { name: 'Microphone waveform' });
      // The waveform's one row of bars.
      const bars = [...waveform.firstElementChild!.children] as HTMLElement[];
      const row = bars[0]!.parentElement!;
      // Silence stays a flat line of equal dots: no invented amplitude.
      expect(new Set(bars.map((bar) => bar.getBoundingClientRect().height)).size).toBe(1);

      // Four moments within one batch: the line itself travels left, so every captured frame differs.
      const frames: string[] = [];
      const offsets: number[] = [];
      for (const [frame, time] of [0, 25, 50, 75].entries()) {
        // oxlint-disable-next-line no-await-in-loop -- Frames are captured one glide moment at a time.
        await seekGlide(row, time);
        offsets.push(bars.at(-1)!.getBoundingClientRect().left);
        // oxlint-disable-next-line no-await-in-loop -- Frames are captured one glide moment at a time.
        const { base64 } = await page.screenshot({
          element: waveform,
          base64: true,
          path: `../../../../../out/test-results/composer/dictation-idle-${theme}-frame-${frame}.png`,
        });
        frames.push(base64);
      }
      expect(offsets).toEqual(offsets.toSorted((left, right) => right - left));
      expect(new Set(offsets).size).toBe(offsets.length);
      expect(new Set(frames).size).toBe(frames.length);

      // The next batch shifts the levels one slot and restarts the glide, so the row continues seamlessly.
      const finished = await seekGlide(row, 100);
      const before = bars.at(-1)!.getBoundingClientRect().left;
      act(() => {
        recordLevel?.(0);
      });
      const restarted = await seekGlide(row, 0);
      expect(restarted.animationName).not.toBe(finished.animationName);
      expect(bars.at(-2)!.getBoundingClientRect().left).toBeCloseTo(before, 1);
    },
  );
});

describe('question dictation', () => {
  it.each(
    ['light', 'dark', 'black', 'high-contrast'].flatMap((theme) =>
      [320, 800].flatMap((width) =>
        ['text', 'options', 'tray', 'multiline'].map((variant) => ({
          theme,
          width,
          variant,
          sendWhileRecording: variant !== 'options',
        })),
      ),
    ),
  )(
    'should finish dictation at $width in $theme mode with $variant (send: $sendWhileRecording)',
    async ({ width, theme, variant, sendWhileRecording }) => {
      await page.viewport(width, 600);
      document.documentElement.classList.remove('light', 'dark', 'black', 'high-contrast');
      document.documentElement.classList.add(theme);
      document.documentElement.classList.toggle('dark', theme !== 'light');
      dictationAvailable = true;
      transcription = Promise.withResolvers<string>();
      microphonePermission = Promise.withResolvers<void>();
      const onAnswer = vi.fn();
      const onHold = vi.fn();
      const ask: Ask = {
        id: askIdSchema.parse('ask_material'),
        callId: testToolCallId('call_material'),
        source: 'tau',
        askedAt: '2026-10-13T20:00:00.000Z',
        deadline: variant === 'options' ? '2026-10-13T20:02:00.000Z' : null,
        questions: [
          {
            id: 'material',
            question: 'What material and finish should the bracket use?',
            allowsText: true,
            options: variant === 'options' ? [{ label: 'Aluminium' }, { label: 'Stainless steel' }] : [],
            ...(variant === 'options' ? { recommended: 0 } : {}),
          },
        ],
      };
      render(
        <TooltipProvider>
          <section aria-label='Question reply' className='p-4'>
            <QuestionCard
              isFlat={variant === 'tray'}
              ask={ask}
              answers={undefined}
              now={Date.parse(ask.askedAt)}
              onAnswer={onAnswer}
              onHold={onHold}
              onDecline={noop}
            />
          </section>
        </TooltipProvider>,
      );
      if (variant === 'options') {
        await page.getByRole('radio', { name: 'Other: answer in your own words' }).click();
      }
      const box = page.getByRole('textbox', { name: 'Your answer' });
      const region = screen.getByRole('region', { name: 'Question reply' });
      await expect.element(page.getByRole('button', { name: 'Dictate', exact: true })).toBeVisible();
      const draft =
        variant === 'multiline' ? 'Aluminium.\nRound the corners.\nLeave the mounting holes clear.' : 'Aluminium.';
      await box.fill(draft);
      const reply = screen.getByRole('group', { name: 'Answer input' });
      const idleHeight = reply.getBoundingClientRect().height;
      /** At phone width the expanded control may wrap below the draft; elsewhere the reply holds its height. */
      const expectActiveHeight = (): void => {
        const { height } = reply.getBoundingClientRect();
        if (width === 320) {
          expect(height).toBeGreaterThanOrEqual(idleHeight);
        } else {
          expect(height).toBe(idleHeight);
        }
      };
      const expectAlignedActions = (label: string): void => {
        const action = screen.getByRole('button', { name: label }).getBoundingClientRect();
        const send = screen.getByRole('button', { name: 'Send answer' }).getBoundingClientRect();
        expect(action.top).toBe(send.top);
        expect(action.bottom).toBe(send.bottom);
        expect(action.right).toBeLessThanOrEqual(send.left);
      };
      const idleSend = screen.getByRole('button', { name: 'Send answer' }).getBoundingClientRect();
      expectAlignedActions('Dictate');
      if (variant !== 'multiline') {
        const bounds = reply.getBoundingClientRect();
        expect(idleSend.top + idleSend.height / 2).toBe(bounds.top + bounds.height / 2);
      }
      await page.screenshot({
        element: region,
        path: `../../../../../out/test-results/composer/question-idle-${width}-${theme}-${variant}.png`,
      });
      await page.getByRole('button', { name: 'Dictate', exact: true }).click();
      expect(onHold).toHaveBeenCalled();
      await expect.element(page.getByRole('status', { name: 'Requesting microphone…' })).toBeVisible();
      await settleDictationEntrance();
      await expect.element(page.getByRole('button', { name: 'Send answer' })).toHaveAttribute('aria-disabled', 'true');
      expectAlignedActions('Requesting microphone…');
      expectActiveHeight();
      await page.screenshot({
        element: region,
        path: `../../../../../out/test-results/composer/question-requesting-${width}-${theme}-${variant}.png`,
      });
      await act(async () => {
        microphonePermission?.resolve();
      });
      await expect.element(page.getByRole('button', { name: 'Stop dictation' })).toBeVisible();
      act(() => {
        for (let index = 0; index < 100; index++) {
          recordLevel?.(Math.abs(Math.sin(index * 0.9)) * 0.1);
        }
      });
      await expect.element(page.getByRole('button', { name: 'Send answer' })).toHaveAttribute('aria-disabled', 'false');
      expectActiveHeight();
      const cancel = screen.getByRole('button', { name: 'Cancel dictation' }).getBoundingClientRect();
      const stop = screen.getByRole('button', { name: 'Stop dictation' }).getBoundingClientRect();
      const waveform = screen.getByRole('img', { name: 'Microphone waveform' }).getBoundingClientRect();
      const send = screen.getByRole('button', { name: 'Send answer' }).getBoundingClientRect();
      expect(cancel.top).toBe(stop.top);
      expect(send.top).toBe(stop.top);
      expect(send.left).toBeGreaterThanOrEqual(stop.right);
      // The microphone expanded into the stop pill around the waveform, with cancel on its left.
      expect(cancel.right).toBeLessThanOrEqual(stop.left);
      expect(waveform.left).toBeGreaterThanOrEqual(stop.left);
      expect(waveform.right).toBeLessThanOrEqual(stop.right);
      await expect.element(box).toHaveValue(draft);
      await page.screenshot({
        element: region,
        path: `../../../../../out/test-results/composer/question-recording-${width}-${theme}-${variant}.png`,
      });
      await page.getByRole('button', { name: sendWhileRecording ? 'Send answer' : 'Stop dictation' }).click();
      await expect.element(page.getByRole('status', { name: 'Transcribing', exact: true })).toBeVisible();
      expectActiveHeight();
      await page.screenshot({
        element: region,
        path: `../../../../../out/test-results/composer/question-transcribing-${width}-${theme}-${variant}.png`,
      });
      expect(region.scrollWidth).toBe(region.clientWidth);
      await expect.element(page.getByRole('button', { name: 'Send answer' })).toHaveAttribute('aria-disabled', 'true');
      expect(onAnswer).not.toHaveBeenCalled();
      expectAlignedActions('Transcribing');
      await act(async () => {
        transcription?.resolve('Use a brushed finish.');
      });
      if (sendWhileRecording) {
        expect(onAnswer).toHaveBeenCalledExactlyOnceWith('material', { text: `${draft} Use a brushed finish.` });
        return;
      }
      await expect.element(box).toHaveValue(`${draft} Use a brushed finish.`);
      expect(onAnswer).not.toHaveBeenCalled();
      expectAlignedActions('Dictate');
      await box.fill('Aluminium. Use a brushed finish on both sides.');
      await page.getByRole('button', { name: 'Send answer' }).click();
      expect(onAnswer).toHaveBeenCalledExactlyOnceWith('material', {
        text: 'Aluminium. Use a brushed finish on both sides.',
      });
    },
  );
});

/** A phone's composer: focus, a streaming turn and Stop are real state, as `ChatTextarea` keeps them. */
function PhoneComposer(
  props: Partial<ComposerProps> & { readonly initialStatus?: string; readonly onStop?: () => void },
): React.JSX.Element {
  const { initialStatus = 'ready', onStop, ...rest } = props;
  const [isFocused, setIsFocused] = useState(false);
  const [status, setStatus] = useState(initialStatus);
  const containerReference = useRef<HTMLDivElement>(null);
  return (
    <TooltipProvider>
      {/* The phone's chat lane publishes the compact composer tier (`chat-history.tsx`); the harness stands in for it. */}
      <section aria-label='Composer' className='p-2' data-composer-width='compact'>
        <ChatTextareaDesktop
          enableAutoFocus={false}
          enableMobileCollapse
          isFocused={isFocused}
          dragKind={undefined}
          isSubmitting={false}
          isAttaching={false}
          inputText=''
          attachments={[]}
          attachmentDirectory={undefined}
          sendBlockReason={undefined}
          attachmentAccept='image/png,application/pdf'
          attachmentInputSupported
          status={status}
          formattedCancelKeyCombination='⌘.'
          treeService={undefined}
          chats={[]}
          setDraftText={noop}
          fileInputReference={createRef<HTMLInputElement>()}
          containerReference={containerReference}
          focusEditorRef={{ current: undefined }}
          addContextChipsRef={{ current: undefined }}
          addContextReferencesRef={{ current: undefined }}
          handleSubmit={asyncNoop}
          handleCancelClick={() => {
            onStop?.();
            setStatus('ready');
          }}
          handleDragOver={noop}
          handleDragLeave={noop}
          handleDrop={asyncNoop}
          handlePaste={() => false}
          handleFileSelect={noop}
          handleFileChange={noop}
          handleAddImage={noop}
          onScreenshotAction={noop}
          handleTextareaFocus={() => {
            setIsFocused(true);
          }}
          handleTextareaBlur={() => {
            requestAnimationFrame(() => {
              setIsFocused(containerReference.current?.contains(document.activeElement) === true);
            });
          }}
          removeAttachment={noop}
          {...rest}
        />
      </section>
    </TooltipProvider>
  );
}

/** The bar's controls a person can see and reach right now, by name, left to right. */
const reachableControls = (): string[] =>
  [...document.querySelectorAll<HTMLButtonElement>('[data-slot=composer-bar] button')]
    .filter((button) => button.checkVisibility({ visibilityProperty: true, opacityProperty: true }))
    .map((button) => button.getAttribute('aria-label') ?? button.textContent.trim());

/**
 * Every reachable control's hit area reaches 4px beyond each edge, half the bar's 8px gap — a filled 36px control is
 * a 44px target — and a tap just inside that ring belongs to it alone (I3, D15).
 */
const expectTouchTargets = (): void => {
  const buttons = [...document.querySelectorAll<HTMLButtonElement>('[data-slot=composer-bar] button')].filter(
    (button) => button.checkVisibility({ visibilityProperty: true, opacityProperty: true }),
  );
  expect(buttons.length).toBeGreaterThan(1);
  for (const button of buttons) {
    const box = button.getBoundingClientRect();
    /* The ring grows each axis toward 44px by at most the 4px reach: a wide pill needs none along the bar. */
    const ring = getComputedStyle(button, '::after');
    const block = Math.abs(Number.parseFloat(ring.top));
    const inline = Math.abs(Number.parseFloat(ring.left));
    expect(block).toBe(Math.min(4, Math.max(0, (44 - box.height) / 2)));
    expect(inline).toBe(Math.min(4, Math.max(0, (44 - box.width) / 2)));
    expect(box.height + 2 * block).toBeGreaterThanOrEqual(44);
    expect(box.width + 2 * inline).toBeGreaterThanOrEqual(Math.min(44, box.width + 8));
    const middle = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    for (const [x, y] of [
      // Hit testing rounds to whole pixels, so probe 1px inside the ring's edge, or the box's where it has none.
      [box.left - (inline > 0 ? 1 : -1), middle.y],
      [box.right + (inline > 0 ? 1 : -1), middle.y],
      [middle.x, box.top - (block > 0 ? 1 : -1)],
      [middle.x, box.bottom + (block > 0 ? 1 : -1)],
    ] as const) {
      expect(document.elementFromPoint(x, y)?.closest('button'), `${button.ariaLabel} at ${x},${y}`).toBe(button);
    }
  }
  const rows = Map.groupBy(buttons, (button) => Math.round(button.getBoundingClientRect().top / 8));
  for (const row of rows.values()) {
    const boxes = row.map((button) => button.getBoundingClientRect()).toSorted((a, b) => a.left - b.left);
    for (const [index, box] of boxes.slice(1).entries()) {
      expect(box.left - boxes[index]!.right).toBeGreaterThanOrEqual(8 - 0.5);
    }
  }
};

describe('phone composer (D14, D18)', () => {
  beforeEach(async () => {
    dictationAvailable = true;
    await page.viewport(390, 844);
    await commands.composerPointer(true);
    expect(matchMedia('(pointer: coarse)').matches).toBe(true);
  });
  afterEach(async () => {
    await commands.composerPointer(false);
  });

  it('rests as one row of Add context, Dictate and Send, each a 44px target', async () => {
    render(<PhoneComposer />);
    await screen.findByRole('button', { name: 'Dictate' });

    await expect.poll(reachableControls).toEqual(['Add context', 'Dictate', 'Send']);
    const composer = document.querySelector<HTMLElement>('[data-collapsed]')!;
    // 36px controls with 8px around them and the border: a 54px pill.
    expect(composer.getBoundingClientRect().height).toBeLessThanOrEqual(54);
    expectTouchTargets();
    await page.screenshot({
      element: screen.getByRole('region', { name: 'Composer' }),
      path: '../../../../../out/test-results/composer/phone-idle.png',
    });
  });

  it('unfolds on focus to the model selector, then Dictate, then Send', async () => {
    render(<PhoneComposer />);
    await screen.findByRole('button', { name: 'Dictate' });

    await page.getByRole('textbox').click();
    await expect.poll(reachableControls).toEqual(['Add context', 'Haiku 5.5', 'Dictate', 'Send']);
    expect(document.querySelector('[data-collapsed]')).toBeNull();
    const [model, dictate, send] = ['Haiku 5.5', 'Dictate', 'Send'].map((name) =>
      screen.getByRole('button', { name }).getBoundingClientRect(),
    );
    /* The model pill follows + at the bar's 8px gap (OP24). */
    const add = screen.getByRole('button', { name: 'Add context' }).getBoundingClientRect();
    expect(model!.left - add.right).toBeCloseTo(8, 0);
    expect(model!.right).toBeLessThanOrEqual(dictate!.left);
    expect(dictate!.right).toBeLessThanOrEqual(send!.left);
    expectTouchTargets();
    await page.screenshot({
      element: screen.getByRole('region', { name: 'Composer' }),
      path: '../../../../../out/test-results/composer/phone-expanded.png',
    });
  });

  it('leaves a tap just inside the resting editor’s edges to the editor, clear of the touch rings', async () => {
    render(<PhoneComposer />);
    await screen.findByRole('button', { name: 'Dictate' });
    await expect.poll(reachableControls).toEqual(['Add context', 'Dictate', 'Send']);
    // The row's padding eases in once dictation is offered; measure where it settles.
    await Promise.all(document.getAnimations().map(async (animation) => animation.finished));
    const editor = screen.getByRole('textbox');
    const box = editor.getBoundingClientRect();
    const y = box.top + box.height / 2;

    for (const x of [box.left + 2, box.right - 2]) {
      const hit = document.elementFromPoint(x, y);
      expect(hit?.closest('button'), `tap at ${x},${y}`).toBeNull();
      expect(hit?.closest('[data-slot=composer-bar]'), `tap at ${x},${y}`).toBeNull();
    }
    await page.getByRole('textbox').click({ position: { x: 2, y: box.height / 2 } });
    await expect.element(page.getByRole('textbox')).toHaveFocus();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Requesting microphone…' })).toBeNull();
  });

  it('opens attachments from + with a tap, no hover', async () => {
    render(<PhoneComposer />);
    await page.getByRole('button', { name: 'Add context' }).click();

    await expect.element(page.getByRole('option', { name: 'Attach image or PDF' })).toBeVisible();
  });

  it('swaps Send for Stop while a turn streams, and Stop ends the turn', async () => {
    const onStop = vi.fn();
    render(<PhoneComposer initialStatus='streaming' onStop={onStop} />);
    await screen.findByRole('button', { name: 'Dictate' });

    await expect.poll(reachableControls).toEqual(['Add context', 'Dictate', 'Stop']);
    expectTouchTargets();
    await page.getByRole('button', { name: 'Stop' }).click();
    expect(onStop).toHaveBeenCalledOnce();
    await expect.element(page.getByRole('button', { name: 'Send' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
  });

  /* Operator decision 2026-12-02 (Brain `research/cloud-open-loading-states.md`, item 4): while the project opens, a
   * tap on the placeholder composer's Send queues the message, and the live composer sends it once it takes over. */
  it("sends a message queued by a tap on the placeholder's Send once, after the live composer takes over", async () => {
    resetHandOffStoreForTest();
    const placeholder = render(
      <section aria-label='Placeholder composer' className='flex h-40 flex-col p-2'>
        <ProjectComposerHandOff target={{ surface: 'project-composer', scope: 'phone/one' }} />
      </section>,
    );
    await page.getByRole('textbox', { name: 'Chat message' }).fill('Make a bracket.');
    /* Return is a line break on a touch screen: only Send sends. */
    await page.getByRole('button', { name: 'Send' }).click();
    await expect.poll(() => document.querySelector('[data-queued-send]')).not.toBeNull();
    const snapshot = captureHandOff(screen.getByRole('textbox', { name: 'Chat message' }));
    expect(snapshot).toMatchObject({ text: 'Make a bracket.', submitQueued: true });
    placeholder.unmount();

    const handleSubmit = vi.fn(async (_text?: string) => undefined);
    render(<PhoneComposer earlyInput={snapshot} inputText={snapshot.text} handleSubmit={handleSubmit} />);

    await expect.poll(() => handleSubmit.mock.calls.length).toBe(1);
    expect(handleSubmit.mock.calls[0]?.[0]).toBe('Make a bracket.');
    await new Promise((resolve) => {
      setTimeout(resolve, 500);
    });
    expect(handleSubmit).toHaveBeenCalledOnce();
  });

  it('hides keyboard hints from a touch screen, keeping the words its name uses (I6, I7)', async () => {
    render(<PhoneComposer inputText='A draft' />);
    const send = await screen.findByRole('button', { name: 'Send' });
    act(() => {
      send.focus();
    });
    const tooltip = await vi.waitFor(() => document.querySelector<HTMLElement>('[data-slot=tooltip-content]')!);
    const hint = [...tooltip.querySelectorAll('span')].find((span) => span.className.includes('tracking-'))!;
    expect(getComputedStyle(hint).display).toBe('none');
    // What remains to read is the control's name.
    expect(tooltip.textContent.replace(hint.textContent, '').trim()).toBe('Send');
  });
});

describe('a press anywhere in the box that is not on a control', () => {
  beforeEach(async () => {
    dictationAvailable = true;
    await commands.composerPointer(false);
    await page.viewport(600, 720);
  });

  /** Points across the whole box, 1px inside its border included, that hit no control. */
  const freePoints = (box: HTMLElement): Array<{ x: number; y: number }> => {
    const { width, height } = box.getBoundingClientRect();
    const steps = (length: number, count: number): number[] =>
      Array.from({ length: count }, (_, index) => 2 + ((length - 4) * index) / (count - 1));
    const { left, top } = box.getBoundingClientRect();
    return steps(height, 7)
      .flatMap((y) => steps(width, 9).map((x) => ({ x, y })))
      .filter(({ x, y }) => {
        const hit = document.elementFromPoint(left + x, top + y);
        /* The rounded corners' outsides are not the box. */
        return hit !== null && box.contains(hit) && hit.closest('button') === null;
      });
  };

  it.each([
    { name: 'empty', props: {} },
    { name: 'draft', props: { inputText: 'Build a bracket\nWith two holes' } },
    { name: 'attachments', props: { attachments: [image, pdf] } },
    { name: 'edit', props: { mode: 'edit', inputText: 'Build a bracket' } },
  ] satisfies Array<{ name: string; props: Partial<ComposerProps> }>)(
    'should focus the text with $name',
    async ({ props }) => {
      const { containerReference } = renderComposer(props);
      const editor = await screen.findByRole('textbox');
      await screen.findByRole('button', { name: 'Dictate' });
      const box = containerReference.current!;
      const points = freePoints(box);
      const { height } = box.getBoundingClientRect();
      /* The top padding, the bottom padding and the bar's gap are all among them. */
      expect(points.some(({ y }) => y < 12)).toBe(true);
      expect(points.some(({ y }) => y > height - 8)).toBe(true);

      /* A click's position counts from inside the border; the points count from the border's edge. */
      for (const position of points) {
        editor.blur();
        expect(editor).not.toHaveFocus();
        // oxlint-disable-next-line no-await-in-loop -- One pointer: each press follows the last.
        await page
          .elementLocator(box)
          .click({ position: { x: position.x - box.clientLeft, y: position.y - box.clientTop } });
        // oxlint-disable-next-line no-await-in-loop -- As above.
        await expect
          .poll(() => document.activeElement, { message: `press at ${position.x},${position.y}` })
          .toBe(editor);
      }
    },
  );

  it('should keep focus and the caret in text already being typed', async () => {
    const { containerReference } = renderComposer({ inputText: 'Build a bracket' });
    const editor = await screen.findByRole('textbox');
    await expect.poll(() => editor.textContent).toBe('Build a bracket');
    await page.elementLocator(editor).click({ position: { x: 1, y: 8 } });
    await expect.element(page.elementLocator(editor)).toHaveFocus();
    const { anchorOffset } = getSelection()!;
    const onBlur = vi.fn();
    editor.addEventListener('blur', onBlur);

    await page.elementLocator(containerReference.current!).click({ position: { x: 300, y: 4 } });

    expect(anchorOffset).toBe(0);
    expect(getSelection()!.anchorOffset).toBe(0);
    expect(onBlur).not.toHaveBeenCalled();
  });

  it('should leave a press on a control to the control', async () => {
    renderComposer({});
    const editor = await screen.findByRole('textbox');

    await page.getByRole('button', { name: 'Haiku 5.5' }).click();

    expect(editor).not.toHaveFocus();
  });

  it('should leave the box its focus while the text is locked, so Escape still reaches it', async () => {
    const { containerReference } = renderComposer({ isSubmitting: true, inputText: 'Build a bracket' });
    await screen.findByRole('textbox');

    await page.elementLocator(containerReference.current!).click({ position: { x: 300, y: 4 } });

    expect(containerReference.current).toHaveFocus();
  });
});

describe('desktop composer stays as it was', () => {
  it('keeps the full bar, 28px targets with no touch ring, and its keyboard hints', async () => {
    await commands.composerPointer(false);
    await page.viewport(1024, 720);
    const { containerReference } = renderComposer({ inputText: 'A draft', enableKernelSelector: true });
    const send = await screen.findByRole('button', { name: 'Send' });

    expect(containerReference.current).not.toHaveAttribute('data-collapsed');
    expect(send.getBoundingClientRect().height).toBe(28);
    expect(getComputedStyle(send, '::after').content).toBe('none');
    /* 8px between controls at every width (OP23, D15). */
    expect(getComputedStyle(document.querySelector('[data-slot=composer-right]')!).columnGap).toBe('8px');
    act(() => {
      send.focus();
    });
    const tooltip = await vi.waitFor(() => document.querySelector<HTMLElement>('[data-slot=tooltip-content]')!);
    const hint = [...tooltip.querySelectorAll('span')].find((span) => span.className.includes('tracking-'))!;
    expect(getComputedStyle(hint).display).not.toBe('none');
    expect(tooltip.textContent).toContain('Send');
  });
});

/** An element's box, as plain numbers to compare. */
const boxOf = (element: Element): Record<'x' | 'y' | 'width' | 'height', number> => {
  const { x, y, width, height } = element.getBoundingClientRect();
  return { x, y, width, height };
};

/** WCAG contrast of two computed colours, read back through a canvas so any CSS colour space works. */
const contrastRatio = (foreground: string, background: string): number => {
  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  const context = canvas.getContext('2d')!;
  const luminance = (color: string): number => {
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = color;
    context.fillRect(0, 0, 1, 1);
    const channels = context.getImageData(0, 0, 1, 1).data;
    const linear = [channels[0], channels[1], channels[2]].map((channel) => {
      const value = channel! / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return linear[0]! * 0.2126 + linear[1]! * 0.7152 + linear[2]! * 0.0722;
  };
  const first = luminance(foreground);
  const second = luminance(background);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
};

/** The composer as the chat pane holds it: drag state lives in the composer's handlers, as `useChatTextareaLogic`'s. */
function PaneComposer({
  onDropFiles,
  ...props
}: Partial<ComposerProps> & { readonly onDropFiles: (files: readonly File[]) => void }): React.JSX.Element {
  const containerReference = useRef<HTMLDivElement>(null);
  const [dragKind, setDragKind] = useState<ChatTextareaDragKind | undefined>(undefined);
  return (
    <ChatTextareaDesktop
      {...composerDefaults(containerReference)}
      dragKind={dragKind}
      handleDragOver={(event: ChatDragEvent) => {
        event.preventDefault();
        setDragKind(chatDragKindOf(event.dataTransfer.types));
      }}
      handleDragLeave={() => {
        setDragKind(undefined);
      }}
      handleDrop={async (event: ChatDragEvent) => {
        event.preventDefault();
        setDragKind(undefined);
        onDropFiles([...event.dataTransfer.files]);
      }}
      {...props}
    />
  );
}

const renderPane = (onDropFiles: (files: readonly File[]) => void = noop) =>
  render(
    <TooltipProvider>
      <section
        aria-label='Chat pane'
        data-chat-drop-zone=''
        className='relative flex h-[600px] w-[480px] flex-col justify-end gap-4 bg-background p-2'
      >
        <p className='px-3'>The bracket now has two 6 mm holes, 40 mm apart.</p>
        <PaneComposer onDropFiles={onDropFiles} />
      </section>
    </TooltipProvider>,
  );

const fileDrag = (type: 'dragenter' | 'dragover' | 'dragleave' | 'drop', file?: File, relatedTarget?: Element) => {
  const dataTransfer = new DataTransfer();
  if (file) {
    dataTransfer.items.add(file);
  }
  return new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer, relatedTarget: relatedTarget ?? null });
};

describe('the whole chat pane is the drop target', () => {
  it.each(['light', 'dark'] as const)(
    'should outline the whole pane with inward-fading edges and centre the copy, in %s mode',
    async (theme) => {
      await page.viewport(800, 720);
      document.documentElement.classList.toggle('dark', theme === 'dark');
      renderPane();
      const pane = screen.getByRole('region', { name: 'Chat pane' });
      const transcript = screen.getByText(/two 6 mm holes/u);
      const editor = await screen.findByRole('textbox');
      const before = boxOf(editor);
      const photo = new File([new Uint8Array(8)], 'bracket.heic', { type: 'image/heic' });

      act(() => {
        transcript.dispatchEvent(fileDrag('dragenter', photo));
        transcript.dispatchEvent(fileDrag('dragover', photo));
      });

      const labels = screen.getAllByText('Add files');
      expect(labels).toHaveLength(1);
      const label = labels[0]!;
      const overlay = label.parentElement!;
      const paneBounds = pane.getBoundingClientRect();
      expect(boxOf(overlay)).toEqual(boxOf(pane));
      const labelBounds = label.getBoundingClientRect();
      expect((labelBounds.left + labelBounds.right) / 2).toBeCloseTo((paneBounds.left + paneBounds.right) / 2, 0);
      expect((labelBounds.top + labelBounds.bottom) / 2).toBeCloseTo((paneBounds.top + paneBounds.bottom) / 2, 0);

      const style = getComputedStyle(overlay);
      expect(style.borderTopWidth).toBe('2px');
      expect(style.boxShadow).toContain('inset');
      /* No fill: a fully transparent background. */
      expect(style.backgroundColor.replaceAll(' ', '')).toMatch(/,0\)$/u);
      expect(style.backdropFilter).toBe('none');
      expect(style.pointerEvents).toBe('none');
      /* Non-text contrast (1.4.11) of the outline, and text contrast (1.4.3) of the label. */
      const paneBackground = getComputedStyle(pane).backgroundColor;
      expect(contrastRatio(style.borderTopColor, paneBackground)).toBeGreaterThanOrEqual(3);
      const labelStyle = getComputedStyle(label);
      expect(contrastRatio(labelStyle.color, labelStyle.backgroundColor)).toBeGreaterThanOrEqual(4.5);
      /* Nothing under the drag moves. */
      expect(boxOf(editor)).toEqual(before);

      await page.screenshot({
        element: pane,
        path: `../../../../../out/test-results/composer/pane-drag-${theme}.png`,
      });
    },
  );

  it('should attach a file dropped on the transcript once, as a drop on the composer would', async () => {
    await page.viewport(800, 720);
    const onDropFiles = vi.fn();
    renderPane(onDropFiles);
    const transcript = screen.getByText(/two 6 mm holes/u);
    const photo = new File([new Uint8Array(8)], 'bracket.heic', { type: 'image/heic' });

    act(() => {
      transcript.dispatchEvent(fileDrag('dragover', photo));
    });
    const drop = fileDrag('drop', photo);
    await act(async () => {
      transcript.dispatchEvent(drop);
    });

    expect(drop.defaultPrevented).toBe(true);
    expect(onDropFiles).toHaveBeenCalledExactlyOnceWith([photo]);
    expect(screen.queryByText('Add files')).toBeNull();
  });

  it('should attach a file dropped on the composer once, not once for the box and once for the pane', async () => {
    await page.viewport(800, 720);
    const onDropFiles = vi.fn();
    renderPane(onDropFiles);
    const editor = await screen.findByRole('textbox');
    const photo = new File([new Uint8Array(8)], 'bracket.png', { type: 'image/png' });

    act(() => {
      editor.dispatchEvent(fileDrag('dragover', photo));
    });
    await act(async () => {
      editor.dispatchEvent(fileDrag('drop', photo));
    });

    expect(onDropFiles).toHaveBeenCalledExactlyOnceWith([photo]);
  });

  it('should keep the target while the drag crosses into the composer, and release it on leaving the pane', () => {
    renderPane();
    const transcript = screen.getByText(/two 6 mm holes/u);
    const editor = screen.getByRole('textbox');
    const photo = new File([new Uint8Array(8)], 'bracket.png', { type: 'image/png' });

    act(() => {
      transcript.dispatchEvent(fileDrag('dragover', photo));
      transcript.dispatchEvent(fileDrag('dragleave', photo, editor));
    });
    expect(screen.getByText('Add files')).toBeVisible();

    act(() => {
      transcript.dispatchEvent(fileDrag('dragleave', photo, document.body));
    });
    expect(screen.queryByText('Add files')).toBeNull();
  });

  it('should leave a text selection dragged across the transcript alone', () => {
    renderPane();
    const transcript = screen.getByText(/two 6 mm holes/u);
    const dataTransfer = new DataTransfer();
    dataTransfer.setData('text/plain', 'two 6 mm holes');
    const drag = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer });

    act(() => {
      transcript.dispatchEvent(drag);
    });

    expect(drag.defaultPrevented).toBe(false);
    expect(screen.queryByText('Add files')).toBeNull();
  });
});

describe('a converting image holds its thumbnail slot', () => {
  afterEach(async () => {
    await commands.composerReducedMotion(false);
  });

  it.each(['light', 'dark'] as const)(
    'should draw the placeholder as the thumbnail it becomes, with nothing moving when it lands, in %s mode',
    async (theme) => {
      await page.viewport(600, 720);
      document.documentElement.classList.toggle('dark', theme === 'dark');
      const { containerReference, rerender } = renderComposer({
        attachments: [image],
        pendingImages: [{ isConverting: true }],
      });
      const placeholder = screen.getByRole('status');
      expect(placeholder).toHaveAttribute('aria-busy', 'true');
      expect(placeholder).toHaveTextContent('Converting image…');
      const thumbnail = screen.getByRole('button', { name: 'Open uploaded image 1' });
      const slot = placeholder.getBoundingClientRect();
      const stored = thumbnail.getBoundingClientRect();
      expect([slot.width, slot.height, slot.top]).toEqual([stored.width, stored.height, stored.top]);
      expect(getComputedStyle(placeholder).borderRadius).toBe(getComputedStyle(thumbnail).borderRadius);
      const skeleton = placeholder.querySelector<HTMLElement>('[data-slot=skeleton]')!;
      expect(getComputedStyle(skeleton).animationName).not.toBe('none');
      const composerHeight = containerReference.current!.getBoundingClientRect().height;

      await page.screenshot({
        element: screen.getByRole('region', { name: 'Composer' }),
        path: `../../../../../out/test-results/composer/converting-${theme}.png`,
      });

      rerender(
        <TooltipProvider>
          <section aria-label='Composer' className='p-4'>
            <ChatTextareaDesktop {...composerDefaults(containerReference)} attachments={[image, image]} />
          </section>
        </TooltipProvider>,
      );
      expect(screen.queryByRole('status')).toBeNull();
      const landed = screen.getByRole('button', { name: 'Open uploaded image 2' }).getBoundingClientRect();
      expect([landed.width, landed.height, landed.left, landed.top]).toEqual([
        slot.width,
        slot.height,
        slot.left,
        slot.top,
      ]);
      expect(containerReference.current!.getBoundingClientRect().height).toBe(composerHeight);
    },
  );

  it('should keep the composer height when the only pending image lands', async () => {
    await page.viewport(600, 720);
    const { containerReference, rerender } = renderComposer({ pendingImages: [{ isConverting: true }] });
    const slot = screen.getByRole('status').getBoundingClientRect();
    const composerHeight = containerReference.current!.getBoundingClientRect().height;

    rerender(
      <TooltipProvider>
        <section aria-label='Composer' className='p-4'>
          <ChatTextareaDesktop {...composerDefaults(containerReference)} attachments={[image]} />
        </section>
      </TooltipProvider>,
    );

    const thumbnail = screen.getByRole('button', { name: 'Open uploaded image 1' });
    // An inline-level thumbnail sits on its wrapper's text line, and the line's descender space adds height under it
    // that the skeleton tile does not have; with an <img> inside, that grew the composer when the image landed.
    expect(getComputedStyle(thumbnail).display).toBe('block');
    const item = thumbnail.parentElement!.getBoundingClientRect();
    expect([item.height, item.top]).toEqual([slot.height, slot.top]);
    expect(containerReference.current!.getBoundingClientRect().height).toBe(composerHeight);
  });

  it('should hold the skeleton still under reduced motion', async () => {
    await commands.composerReducedMotion(true);
    renderComposer({ pendingImages: [{ isConverting: true }] });
    const skeleton = screen.getByRole('status').querySelector<HTMLElement>('[data-slot=skeleton]')!;

    expect(globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches).toBe(true);
    expect(getComputedStyle(skeleton).animationName).toBe('none');
  });
});
