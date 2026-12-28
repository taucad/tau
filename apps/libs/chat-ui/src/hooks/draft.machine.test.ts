import { messageIdSchema } from '@taucad/project-core/chat-history-id';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { createActor, createAsyncLogic, waitFor } from 'xstate';
import type { EventFromLogic } from 'xstate';
import { guardActors } from '@taucad/xstate-testing/inspect';
import { unansweredEvents } from '@taucad/xstate-testing/paths';
import type { MyUIMessage } from '@taucad/chat';
import type { ChatMode } from '@taucad/chat/constants';
import type { MessageAnnotations } from '@taucad/chat/annotations';
import { sha256Bytes } from '@taucad/utils/hash';
import { base64ToUint8Array, uint8ArrayToBase64 } from 'uint8array-extras';
import { createAttachmentStore } from '#db/attachment-store.js';
import { draftIgnoredEvents, draftMachine, pendingDraftImages } from '#hooks/draft.machine.js';
import type { DraftAttachmentModel, DraftEmittedEvents } from '#hooks/draft.machine.js';
import { attachmentCapBytes, attachmentUrl } from '#utils/attachment.utils.js';
import type { Attachment, StoredAttachment, StoredAttachmentRef } from '#utils/attachment.utils.js';
import { annotationImageIdSchema } from '@taucad/chat/annotations';

type PersistDraftInput = { draft: MyUIMessage };
type PersistEditInput = { messageId: string; draft: MyUIMessage };
type PersistSelectionInput = { toolChoice?: string | string[]; mode?: ChatMode };
type StoreInput = { bytes: Uint8Array<ArrayBuffer>; mediaType: string; filename?: string };

// Three bytes each, so a stored attachment's hash and length are checkable.
const pngA = 'data:image/png;base64,AAEC';
const pngB = 'data:image/png;base64,AwQF';
const pngC = 'data:image/png;base64,BgcI';
const jpegResized = 'data:image/jpeg;base64,CQoL';
const pdf = 'data:application/pdf;base64,JVBERg==';

const imageAndPdfModel: DraftAttachmentModel = {
  name: 'Claude Sonnet',
  support: { modalities: { input: ['text', 'image', 'pdf'], output: ['text'] } },
};
const imageOnlyModel: DraftAttachmentModel = {
  name: 'Gemini Flash',
  support: { modalities: { input: ['text', 'image'], output: ['text'] } },
};
const textOnlyModel: DraftAttachmentModel = {
  name: 'Text Model',
  support: { modalities: { input: ['text'], output: ['text'] } },
};

const hashA = 'a'.repeat(64);
const hashB = 'b'.repeat(64);

const bytesOf = (dataUrl: string): Uint8Array<ArrayBuffer> =>
  base64ToUint8Array(dataUrl.slice(dataUrl.indexOf(',') + 1));

/** The attachment the fake store returns for these bytes: the real hash, so URLs are checkable. */
const storedAs = async (dataUrl: string, filename?: string): Promise<StoredAttachment> => {
  const bytes = bytesOf(dataUrl);
  // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- the fake store mints the brand as `put` does.
  return {
    hash: await sha256Bytes(bytes),
    mediaType: dataUrl.slice(5, dataUrl.indexOf(';')),
    byteLength: bytes.byteLength,
    ...(filename === undefined ? {} : { filename }),
  } as StoredAttachment;
};

const userMessage = (parts: MyUIMessage['parts']): MyUIMessage => ({
  id: 'draft',
  role: 'user',
  parts,
  metadata: { createdAt: 1, status: 'pending' },
});

const originalMessage = (text: string): MyUIMessage =>
  mock<MyUIMessage>({
    id: 'msg-1',
    role: 'user',
    parts: [{ type: 'text', text }],
    metadata: { createdAt: Date.now(), status: 'pending' },
  });

const pendingForever = async (): Promise<never> =>
  new Promise<never>(() => {
    // Never settles, so the entry stays in flight while the test acts.
  });

type HarnessOptions = {
  initialDraft?: MyUIMessage;
  resize?: (image: string) => Promise<string>;
  store?: (input: StoreInput) => Promise<Attachment>;
  /** Hold every draft persist open until the test resolves it. */
  deferDraftPersist?: boolean;
  inspect?: ReturnType<typeof guardActors>['inspect'];
};

/**
 * One draft actor with every actor replaced by a recording fake.
 *
 * The persistence fakes resolve at once, as `draftPersistenceFor` does: each
 * write is a hand-off to the record machine.
 */
function createHarness(options: HarnessOptions = {}) {
  const drafts: PersistDraftInput[] = [];
  const edits: PersistEditInput[] = [];
  const selections: PersistSelectionInput[] = [];
  const stored: StoreInput[] = [];
  const resized: string[] = [];
  const draftResolvers: Array<() => void> = [];

  const machine = draftMachine.provide({
    actors: {
      persistDraftActor: createAsyncLogic({
        run: async ({ input }: { input: PersistDraftInput }) => {
          drafts.push(input);
          if (options.deferDraftPersist) {
            await new Promise<void>((resolve) => {
              draftResolvers.push(resolve);
            });
          }
        },
      }),
      persistEditDraftActor: createAsyncLogic({
        run: async ({ input }: { input: PersistEditInput }) => {
          edits.push(input);
        },
      }),
      persistSelectionActor: createAsyncLogic({
        run: async ({ input }: { input: PersistSelectionInput }) => {
          selections.push(input);
        },
      }),
      // oxlint-disable-next-line no-empty-function -- mock stub
      clearMessageEditActor: createAsyncLogic({ run: async () => {} }),
      resizeImageActor: createAsyncLogic<
        { type: 'imageResized'; resized: string },
        { image: string; preserveOriginal: boolean }
      >({
        run: async ({ input }) => {
          resized.push(input.image);
          const resizer = options.resize ?? (async (image) => image);
          return { type: 'imageResized', resized: await resizer(input.image) };
        },
      }),
      storeAttachmentActor: createAsyncLogic<{ type: 'attachmentStored'; attachment: StoredAttachment }, StoreInput>({
        run: async ({ input }) => {
          stored.push(input);
          const put =
            options.store ??
            (async ({ bytes, mediaType, filename }: StoreInput) => ({
              hash: await sha256Bytes(bytes),
              mediaType,
              byteLength: bytes.byteLength,
              ...(filename === undefined ? {} : { filename }),
            }));
          // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- the fake store mints the brand as `put` does.
          return { type: 'attachmentStored', attachment: (await put(input)) as StoredAttachment };
        },
      }),
    },
  });

  const actor = createActor(machine, {
    input: { initialDraft: options.initialDraft },
    ...(options.inspect === undefined ? {} : { inspect: options.inspect }),
  });
  return { actor, drafts, edits, selections, stored, resized, draftResolvers };
}

const settled = async (actor: ReturnType<typeof createHarness>['actor']) =>
  waitFor(
    actor,
    (snapshot) => snapshot.context.attachmentQueue.length === 0 && snapshot.matches({ attachmentProcessing: 'idle' }),
  );

/** Wait past the save debounce, so a write that was going to happen has happened. */
const pastDebounce = async (): Promise<void> =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, 250);
  });

const allSavingIdle = (actor: ReturnType<typeof createHarness>['actor']): boolean => {
  const snapshot = actor.getSnapshot();
  return (
    snapshot.matches({ inputSaving: 'idle' }) &&
    snapshot.matches({ editSaving: 'idle' }) &&
    snapshot.matches({ selectionSaving: 'idle' })
  );
};

describe('draftMachine', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  // ===========================================================================
  // Context initialization
  // ===========================================================================
  describe('context initialization', () => {
    it('should initialize with correct defaults', () => {
      const { actor } = createHarness();
      actor.start();
      const { context } = actor.getSnapshot();
      expect(context.draftText).toBe('');
      expect(context.draftAttachments).toEqual([]);
      expect(context.draftToolChoice).toBe('auto');
      expect(context.draftMode).toBe('agent');
      expect(context.messageEdits).toEqual({});
      expect(context.activeEditMessageId).toBeUndefined();
      expect(context.editDraftText).toBe('');
      expect(context.editDraftAttachments).toEqual([]);
      actor.stop();
    });

    it('hydrates a draft without a synthetic persistence id', () => {
      const { actor } = createHarness({
        initialDraft: userMessage([
          { type: 'text', text: 'restored prompt' },
          { type: 'file', url: `attachments/${hashA}.png`, mediaType: 'image/png' },
        ]),
      });
      actor.start();
      expect(actor.getSnapshot().context).toMatchObject({
        draftText: 'restored prompt',
        draftAttachments: [{ hash: hashA, mediaType: 'image/png' }],
      });
      expect(actor.getSnapshot().context).not.toHaveProperty('chatId');
      actor.stop();
    });

    it('should store a legacy data: URL from the initial draft as an attachment', async () => {
      const { actor, stored } = createHarness({
        initialDraft: userMessage([{ type: 'file', url: pngA, mediaType: 'image/png' }]),
      });
      actor.start();
      await waitFor(actor, (snapshot) => snapshot.context.draftAttachments.length === 1);
      expect(stored).toHaveLength(1);
      expect(actor.getSnapshot().context.draftAttachments).toEqual([await storedAs(pngA)]);
      actor.stop();
    });
  });

  // ===========================================================================
  // Draft text events
  // ===========================================================================
  describe('draft text events', () => {
    it('should set draft text', () => {
      const { actor } = createHarness();
      actor.start();
      actor.send({ type: 'setDraftText', text: 'hello world' });
      expect(actor.getSnapshot().context.draftText).toBe('hello world');
      actor.stop();
    });

    it('should load a draft from a message transiently without invoking persistence', async () => {
      const { actor, drafts } = createHarness();
      actor.start();

      actor.send({
        type: 'loadDraftFromMessageTransient',
        draft: userMessage([
          { type: 'text', text: 'restored prompt' },
          { type: 'file', url: `attachments/${hashA}.pdf`, mediaType: 'application/pdf', filename: 'spec.pdf' },
        ]),
      });

      await Promise.resolve();

      expect(actor.getSnapshot().context.draftText).toBe('restored prompt');
      expect(actor.getSnapshot().context.draftAttachments).toEqual([
        { hash: hashA, mediaType: 'application/pdf', filename: 'spec.pdf' },
      ]);
      expect(drafts).toEqual([]);
      actor.stop();
    });

    it('should add draft image (after resize chokepoint settles)', async () => {
      const { actor } = createHarness();
      actor.start();
      actor.send({ type: 'addDraftAttachment', dataUrl: pngA, model: imageOnlyModel });
      await waitFor(actor, (s) => s.context.draftAttachments.length === 1);
      expect(actor.getSnapshot().context.draftAttachments).toEqual([await storedAs(pngA)]);
      actor.send({ type: 'addDraftAttachment', dataUrl: pngB, model: imageOnlyModel });
      await waitFor(actor, (s) => s.context.draftAttachments.length === 2);
      expect(actor.getSnapshot().context.draftAttachments).toHaveLength(2);
      actor.stop();
    });

    it('should remove draft image by index (after resize chokepoint settles)', async () => {
      const { actor } = createHarness();
      actor.start();
      actor.send({ type: 'addDraftAttachment', dataUrl: pngA, model: imageOnlyModel });
      actor.send({ type: 'addDraftAttachment', dataUrl: pngB, model: imageOnlyModel });
      actor.send({ type: 'addDraftAttachment', dataUrl: pngC, model: imageOnlyModel });
      await waitFor(actor, (s) => s.context.draftAttachments.length === 3);
      actor.send({ type: 'removeDraftAttachment', index: 1 });
      expect(actor.getSnapshot().context.draftAttachments).toEqual([await storedAs(pngA), await storedAs(pngC)]);
      actor.stop();
    });

    it('should close the comment numbers up when an image goes with its comments', async () => {
      const { actor } = createHarness();
      actor.start();
      actor.send({ type: 'addDraftAttachment', dataUrl: pngA, model: imageOnlyModel });
      actor.send({ type: 'addDraftAttachment', dataUrl: pngB, model: imageOnlyModel });
      await waitFor(actor, (s) => s.context.draftAttachments.length === 2);
      const [first, second] = actor.getSnapshot().context.draftAttachments;
      const urlOf = (attachment: StoredAttachmentRef | undefined): string => attachmentUrl(attachment!);
      actor.send({
        type: 'setDraftAnnotations',
        annotations: {
          version: 1,
          comments: [
            { number: 1, text: 'On A', image: annotationImageIdSchema.parse('a'), at: [0.1, 0.1] },
            { number: 2, text: 'On B', image: annotationImageIdSchema.parse('b'), at: [0.2, 0.2] },
            { number: 3, text: 'Also on A', image: annotationImageIdSchema.parse('a'), at: [0.3, 0.3] },
          ],
          images: [
            { id: annotationImageIdSchema.parse('a'), width: 10, height: 10, attachment: urlOf(first), marks: [] },
            { id: annotationImageIdSchema.parse('b'), width: 10, height: 10, attachment: urlOf(second), marks: [] },
          ],
        },
      });
      actor.send({ type: 'removeDraftAttachment', index: 0 });
      expect(actor.getSnapshot().context.draftAnnotations?.comments.map(({ number, text }) => [number, text])).toEqual([
        [1, 'On B'],
      ]);
      actor.stop();
    });

    it('should keep the annotations of bytes another attachment still holds when one copy goes', async () => {
      const { actor } = createHarness();
      actor.start();
      actor.send({ type: 'addDraftAttachment', dataUrl: pngA, model: imageOnlyModel });
      actor.send({ type: 'addDraftAttachment', dataUrl: pngA, model: imageOnlyModel });
      await waitFor(actor, (s) => s.context.draftAttachments.length === 2);
      const url = attachmentUrl(actor.getSnapshot().context.draftAttachments[0]!);
      const annotations: MessageAnnotations = {
        version: 1,
        comments: [{ number: 1, text: 'On A', image: annotationImageIdSchema.parse('a'), at: [0.1, 0.1] }],
        images: [{ id: annotationImageIdSchema.parse('a'), width: 10, height: 10, attachment: url, marks: [] }],
      };
      actor.send({ type: 'setDraftAnnotations', annotations });
      actor.send({ type: 'removeDraftAttachment', index: 1 });
      expect(actor.getSnapshot().context.draftAttachments).toHaveLength(1);
      expect(actor.getSnapshot().context.draftAnnotations).toEqual(annotations);
      actor.send({ type: 'removeDraftAttachment', index: 0 });
      expect(actor.getSnapshot().context.draftAnnotations?.comments ?? []).toEqual([]);
      actor.stop();
    });

    it('should clear draft (text, images, tool choice)', () => {
      const { actor } = createHarness();
      actor.start();
      actor.send({ type: 'setDraftText', text: 'some text' });
      actor.send({ type: 'addDraftAttachment', dataUrl: pngA, model: imageOnlyModel });
      actor.send({ type: 'setDraftToolChoice', toolChoice: 'required' });
      actor.send({ type: 'clearDraft' });
      const { context } = actor.getSnapshot();
      expect(context.draftText).toBe('');
      expect(context.draftAttachments).toEqual([]);
      expect(context.draftToolChoice).toBe('auto');
      actor.stop();
    });

    it('should set draft mode', () => {
      const { actor } = createHarness();
      actor.start();
      // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- intentionally invalid value for error-path testing
      actor.send({ type: 'setDraftMode', mode: 'edit' as unknown as ChatMode });
      expect(actor.getSnapshot().context.draftMode).toBe('edit');
      actor.stop();
    });

    it('should set draft tool choice', () => {
      const { actor } = createHarness();
      actor.start();
      actor.send({ type: 'setDraftToolChoice', toolChoice: 'required' });
      expect(actor.getSnapshot().context.draftToolChoice).toBe('required');
      actor.stop();
    });

    it('should persist the draft with attachment references, never data: URLs', async () => {
      vi.useFakeTimers();
      const { actor, drafts } = createHarness();
      actor.start();
      actor.send({ type: 'setDraftText', text: 'model the bracket' });
      actor.send({ type: 'addDraftAttachment', dataUrl: pdf, filename: 'spec.pdf', model: imageAndPdfModel });
      await vi.waitFor(() => {
        expect(actor.getSnapshot().context.draftAttachments).toHaveLength(1);
      });
      await vi.advanceTimersByTimeAsync(200);
      const { hash } = await storedAs(pdf);
      expect(drafts.at(-1)?.draft.parts).toEqual([
        { type: 'text', text: 'model the bracket' },
        { type: 'file', mediaType: 'application/pdf', filename: 'spec.pdf', url: `attachments/${hash}.pdf` },
      ]);
      actor.stop();
    });
  });

  describe('document bytes (S7)', () => {
    it('should store a document handed over as bytes exactly as a data URL would', async () => {
      const { actor } = createHarness();
      actor.start();

      actor.send({
        type: 'addDraftAttachment',
        bytes: bytesOf(pdf),
        mediaType: 'application/pdf',
        filename: 'spec.pdf',
        model: imageAndPdfModel,
      });

      await waitFor(actor, (snap) => snap.context.draftAttachments.length === 1);
      expect(actor.getSnapshot().context.draftAttachments).toEqual([await storedAs(pdf, 'spec.pdf')]);
      actor.stop();
    });

    it('should refuse image bytes, which must arrive as a data URL to be resized', () => {
      const { actor } = createHarness();
      const failed = vi.fn();
      actor.on('attachmentStoreFailed', failed);
      actor.start();

      actor.send({ type: 'addDraftAttachment', bytes: bytesOf(pngA), mediaType: 'image/png', model: imageAndPdfModel });

      expect(failed).toHaveBeenCalledOnce();
      expect(actor.getSnapshot().context.attachmentQueue).toEqual([]);
      actor.stop();
    });
  });

  // ===========================================================================
  // Tool choice and mode reach the record
  // ===========================================================================
  describe('selection persistence', () => {
    it('should patch the tool choice through when it is set', async () => {
      const { actor, selections } = createHarness();
      actor.start();
      actor.send({ type: 'setDraftToolChoice', toolChoice: ['web_search'] });
      await waitFor(actor, () => selections.length === 1);
      expect(selections).toEqual([{ toolChoice: ['web_search'] }]);
      actor.stop();
    });

    it('should patch the mode through when it is set', async () => {
      const { actor, selections } = createHarness();
      actor.start();
      actor.send({ type: 'setDraftMode', mode: 'plan' });
      await waitFor(actor, () => selections.length === 1);
      expect(selections).toEqual([{ mode: 'plan' }]);
      actor.stop();
    });

    it('should patch the tool choice reset when the draft is cleared', async () => {
      const { actor, selections } = createHarness();
      actor.start();
      actor.send({ type: 'setDraftMode', mode: 'plan' });
      actor.send({ type: 'setDraftToolChoice', toolChoice: 'required' });
      actor.send({ type: 'clearDraft' });
      await waitFor(actor, () => allSavingIdle(actor));
      expect(selections.at(-1)).toEqual({ toolChoice: 'auto', mode: 'plan' });
      actor.stop();
    });
    it('should keep a pending draft save and an in-flight attachment when the mode changes', () => {
      const { actor, resized } = createHarness({ resize: pendingForever });
      actor.start();
      actor.send({ type: 'setDraftText', text: 'typing' });
      actor.send({ type: 'addDraftAttachment', dataUrl: pngA, model: imageOnlyModel });
      actor.send({ type: 'setDraftMode', mode: 'plan' });
      actor.send({ type: 'setDraftToolChoice', toolChoice: 'required' });
      const snapshot = actor.getSnapshot();
      expect(snapshot.matches({ inputSaving: 'pending' })).toBe(true);
      expect(snapshot.matches({ attachmentProcessing: 'resizing' })).toBe(true);
      expect(resized).toEqual([pngA]);
      actor.stop();
    });
  });

  // ===========================================================================
  // inputSaving state
  // ===========================================================================
  describe('inputSaving', () => {
    it('should enter pending on setDraftText', () => {
      const { actor } = createHarness();
      actor.start();
      actor.send({ type: 'setDraftText', text: 'typing...' });
      expect(actor.getSnapshot().matches({ inputSaving: 'pending' })).toBe(true);
      actor.stop();
    });

    it('should keep unchanged draft text idle', () => {
      const { actor } = createHarness();
      actor.start();

      actor.send({ type: 'setDraftText', text: '' });

      expect(actor.getSnapshot().matches({ inputSaving: 'idle' })).toBe(true);
      actor.stop();
    });

    it('should persist after debounce without a target identifier', async () => {
      vi.useFakeTimers();
      const { actor } = createHarness();
      actor.start();
      actor.send({ type: 'setDraftText', text: 'save me' });
      expect(actor.getSnapshot().matches({ inputSaving: 'pending' })).toBe(true);

      await vi.advanceTimersByTimeAsync(200);
      await waitFor(actor, (s) => s.matches({ inputSaving: 'idle' }));
      expect(actor.getSnapshot().matches({ inputSaving: 'idle' })).toBe(true);
      actor.stop();
    });
  });

  // ===========================================================================
  // clearDraft persistence across inputSaving states
  // ===========================================================================
  describe('clearDraft persistence', () => {
    it('should persist empty draft when clearDraft fires during idle state', async () => {
      vi.useFakeTimers();
      const { actor, drafts } = createHarness();
      actor.start();

      actor.send({ type: 'setDraftText', text: 'will be cleared' });
      await vi.advanceTimersByTimeAsync(200);
      await waitFor(actor, (s) => s.matches({ inputSaving: 'idle' }));

      drafts.length = 0;
      actor.send({ type: 'clearDraft' });

      expect(actor.getSnapshot().matches({ inputSaving: 'persisting' })).toBe(true);

      await waitFor(actor, (s) => s.matches({ inputSaving: 'idle' }));
      expect(drafts).toHaveLength(1);
      expect(drafts[0]!.draft.parts).toEqual([]);
      actor.stop();
    });

    it('should persist empty draft when clearDraft fires during pending state', async () => {
      vi.useFakeTimers();
      const { actor, drafts } = createHarness();
      actor.start();
      actor.send({ type: 'setDraftText', text: 'typed before send' });
      expect(actor.getSnapshot().matches({ inputSaving: 'pending' })).toBe(true);

      // Fire clearDraft while still in pending (before 200ms debounce)
      actor.send({ type: 'clearDraft' });

      // Should bypass debounce and go straight to persisting
      expect(actor.getSnapshot().matches({ inputSaving: 'persisting' })).toBe(true);
      expect(actor.getSnapshot().context.draftText).toBe('');

      await waitFor(actor, (s) => s.matches({ inputSaving: 'idle' }));
      expect(drafts).toHaveLength(1);
      expect(drafts[0]!.draft.parts).toEqual([]);
      actor.stop();
    });

    it('should re-persist empty draft when clearDraft fires during persisting state', async () => {
      vi.useFakeTimers();
      const { actor, drafts, draftResolvers } = createHarness({ deferDraftPersist: true });
      actor.start();
      actor.send({ type: 'setDraftText', text: 'stale content' });
      expect(actor.getSnapshot().matches({ inputSaving: 'pending' })).toBe(true);

      // Let debounce fire so inputSaving enters persisting with stale text
      await vi.advanceTimersByTimeAsync(200);
      expect(actor.getSnapshot().matches({ inputSaving: 'persisting' })).toBe(true);
      expect(drafts).toHaveLength(1);
      expect(drafts[0]!.draft.parts.find((p) => p.type === 'text')?.text).toBe('stale content');

      // Fire clearDraft while the stale persist is in-flight
      actor.send({ type: 'clearDraft' });

      // Should re-enter persisting, cancelling the stale invoke
      expect(actor.getSnapshot().matches({ inputSaving: 'persisting' })).toBe(true);
      expect(actor.getSnapshot().context.draftText).toBe('');

      // The re-enter started a NEW persist invoke with the empty draft
      expect(drafts).toHaveLength(2);
      expect(drafts[1]!.draft.parts).toEqual([]);

      // Resolve the new persist so the machine settles
      draftResolvers.at(-1)?.();
      await waitFor(actor, (s) => s.matches({ inputSaving: 'idle' }));
      actor.stop();
    });
  });

  // ===========================================================================
  // Edit mode
  // ===========================================================================
  describe('edit mode', () => {
    it('should start editing a message', () => {
      const { actor } = createHarness();
      actor.start();
      actor.send({
        type: 'startEditingMessage',
        messageId: messageIdSchema.parse('msg-1'),
        originalMessage: originalMessage('original text'),
      });
      expect(actor.getSnapshot().context.activeEditMessageId).toBe('msg-1');
      expect(actor.getSnapshot().context.editDraftText).toBe('original text');
      actor.stop();
    });

    it('should start an edit of a commented message from its untouched pictures, with its comments', () => {
      const flattened = `attachments/${'f'.repeat(64)}.webp`;
      const original = `attachments/${'a'.repeat(64)}.webp`;
      // A plain message: a deep mock would answer for fields the record does not have.
      const sent: MyUIMessage = {
        id: 'msg-1',
        role: 'user',
        parts: [
          { type: 'text', text: 'Look' },
          { type: 'file', mediaType: 'image/webp', url: flattened },
        ],
        metadata: {
          createdAt: 1,
          status: 'pending',
          annotations: {
            version: 1,
            comments: [
              { number: 1, text: 'Taller', image: annotationImageIdSchema.parse('img-1'), model: { point: [0, 0, 0] } },
            ],
            images: [
              {
                id: annotationImageIdSchema.parse('img-1'),
                attachment: flattened,
                source: { hash: 'a'.repeat(64), mediaType: 'image/webp' },
                width: 4,
                height: 3,
                marks: [],
              },
            ],
          },
        },
      };
      const { actor } = createHarness();
      actor.start();
      actor.send({ type: 'startEditingMessage', messageId: messageIdSchema.parse('msg-1'), originalMessage: sent });

      const { context } = actor.getSnapshot();
      expect(context.editDraftAttachments.map((attachment) => attachment.hash)).toEqual(['a'.repeat(64)]);
      expect(context.editDraftAnnotations?.images).toEqual([
        { id: 'img-1', attachment: original, width: 4, height: 3, marks: [] },
      ]);
      expect(context.editDraftAnnotations?.comments.map(({ text }) => text)).toEqual(['Taller']);
      actor.stop();
    });

    it('should set edit draft text', () => {
      const { actor } = createHarness();
      actor.start();
      actor.send({
        type: 'startEditingMessage',
        messageId: messageIdSchema.parse('msg-1'),
        originalMessage: originalMessage('original'),
      });
      actor.send({ type: 'setEditDraftText', text: 'edited text' });
      expect(actor.getSnapshot().context.editDraftText).toBe('edited text');
      actor.stop();
    });

    it('should exit edit mode and save to messageEdits', () => {
      const { actor } = createHarness();
      actor.start();
      actor.send({
        type: 'startEditingMessage',
        messageId: messageIdSchema.parse('msg-1'),
        originalMessage: originalMessage('original'),
      });
      actor.send({ type: 'setEditDraftText', text: 'edited' });
      actor.send({ type: 'exitEditMode' });

      const { context } = actor.getSnapshot();
      expect(context.activeEditMessageId).toBeUndefined();
      expect(context.editDraftText).toBe('');
      expect(context.messageEdits['msg-1']).toBeDefined();
      const savedParts = context.messageEdits['msg-1']!.parts;
      const textPart = savedParts.find((p) => p.type === 'text');
      expect(textPart?.text).toBe('edited');
      actor.stop();
    });

    it('saves a pending edit under its own message id when the box closes', async () => {
      const { actor, edits } = createHarness();
      actor.start();
      actor.send({
        type: 'startEditingMessage',
        messageId: messageIdSchema.parse('msg-1'),
        originalMessage: originalMessage('original'),
      });
      // Exit inside the 200 ms debounce: the save is still pending here.
      actor.send({ type: 'setEditDraftText', text: 'edited' });
      actor.send({ type: 'exitEditMode' });

      await waitFor(actor, () => edits.length > 0);
      expect(edits).toHaveLength(1);
      expect(edits[0]?.messageId).toBe('msg-1');
      expect(edits[0]?.draft.parts.find((part) => part.type === 'text')?.text).toBe('edited');
      actor.stop();
    });

    it('should clear message edit', () => {
      const { actor } = createHarness();
      actor.start();
      actor.send({
        type: 'startEditingMessage',
        messageId: messageIdSchema.parse('msg-1'),
        originalMessage: originalMessage('original'),
      });
      actor.send({ type: 'exitEditMode' });
      expect(actor.getSnapshot().context.messageEdits['msg-1']).toBeDefined();

      actor.send({ type: 'clearMessageEdit', messageId: messageIdSchema.parse('msg-1') });
      expect(actor.getSnapshot().context.messageEdits['msg-1']).toBeUndefined();
      actor.stop();
    });

    it('should load an edited message attachment as a reference', () => {
      const { actor } = createHarness();
      actor.start();
      actor.send({
        type: 'startEditingMessage',
        messageId: messageIdSchema.parse('msg-1'),
        originalMessage: userMessage([
          { type: 'text', text: 'see image' },
          { type: 'file', url: `attachments/${hashB}.jpg`, mediaType: 'image/jpeg' },
        ]),
      });
      expect(actor.getSnapshot().context.editDraftAttachments).toEqual([{ hash: hashB, mediaType: 'image/jpeg' }]);
      actor.stop();
    });

    it('should discard an edit attachment that lands after its edit box closed', async () => {
      let release: (() => void) | undefined;
      const { actor, stored } = createHarness({
        store: async ({ bytes, mediaType }) => {
          await new Promise<void>((resolve) => {
            release = resolve;
          });
          return { hash: await sha256Bytes(bytes), mediaType, byteLength: bytes.byteLength };
        },
      });
      actor.start();
      actor.send({
        type: 'startEditingMessage',
        messageId: messageIdSchema.parse('msg-1'),
        originalMessage: originalMessage('first'),
      });
      actor.send({ type: 'addEditDraftAttachment', dataUrl: pngA, model: imageOnlyModel });
      await waitFor(actor, () => stored.length === 1);
      actor.send({ type: 'exitEditMode' });
      actor.send({
        type: 'startEditingMessage',
        messageId: messageIdSchema.parse('msg-2'),
        originalMessage: originalMessage('second'),
      });
      release?.();
      await settled(actor);
      expect(actor.getSnapshot().context.activeEditMessageId).toBe('msg-2');
      expect(actor.getSnapshot().context.editDraftAttachments).toEqual([]);
      actor.stop();
    });
  });

  // ===========================================================================
  // editSaving state
  // ===========================================================================
  describe('editSaving', () => {
    it('should enter pending on setEditDraftText', () => {
      const { actor } = createHarness();
      actor.start();
      actor.send({ type: 'setEditDraftText', text: 'editing...' });
      expect(actor.getSnapshot().matches({ editSaving: 'pending' })).toBe(true);
      actor.stop();
    });
  });

  // ===========================================================================
  // initializeFromChat
  // ===========================================================================
  describe('initializeFromChat', () => {
    it('should reset the open edit and leave every composer field alone', () => {
      const { actor } = createHarness();
      actor.start();
      actor.send({ type: 'setDraftText', text: 'typed' });
      actor.send({ type: 'setDraftMode', mode: 'plan' });
      actor.send({
        type: 'startEditingMessage',
        messageId: messageIdSchema.parse('msg-1'),
        originalMessage: originalMessage('original'),
      });
      actor.send({ type: 'initializeFromChat' });
      const { context } = actor.getSnapshot();
      expect(context).toMatchObject({
        draftText: 'typed',
        draftMode: 'plan',
        editDraftText: '',
        editDraftAttachments: [],
      });
      expect(context.activeEditMessageId).toBeUndefined();
      actor.stop();
    });
  });

  // ===========================================================================
  // Hydration (D7)
  // ===========================================================================
  describe('hydrateDraft', () => {
    const recordDraft = userMessage([
      { type: 'text', text: 'stored prompt' },
      { type: 'file', url: `attachments/${hashA}.pdf`, mediaType: 'application/pdf', filename: 'spec.pdf' },
    ]);
    const storedEdit = userMessage([{ type: 'text', text: 'stored edit' }]);

    it('should retain an adopted empty edit without clearing untouched selectors or persisting it twice', async () => {
      const { actor, drafts, selections } = createHarness();
      actor.start();
      try {
        actor.send({ type: 'setDraftText', text: '', adoptedEdit: true });
        actor.send({ type: 'hydrateDraft', draft: recordDraft, toolChoice: 'required', mode: 'plan' });
        expect(actor.getSnapshot().context).toMatchObject({
          draftText: '',
          draftAttachments: [],
          draftToolChoice: 'required',
          draftMode: 'plan',
          touched: { draft: true, toolChoice: false, mode: false },
        });
        await waitFor(actor, () => drafts.length === 1);
        expect(drafts[0]!.draft.parts).toEqual([]);
        actor.send({ type: 'setDraftText', text: '', adoptedEdit: true });
        await pastDebounce();
        expect(drafts).toHaveLength(1);
        expect(selections).toEqual([]);
      } finally {
        actor.stop();
      }
    });

    // STO-25 E2d (O6): unbound text typed before the chat bound becomes its draft and keeps a different stored draft.
    describe('unbound text at bind (keepStored)', () => {
      it('should keep a stored draft read after the adoption: the typed text, a blank line, then the stored draft', () => {
        const { actor } = createHarness();
        actor.start();
        actor.send({ type: 'setDraftText', text: 'typed early', adoptedEdit: true, keepStored: true });
        actor.send({ type: 'hydrateDraft', draft: recordDraft, toolChoice: 'required' });

        expect(actor.getSnapshot().context).toMatchObject({
          draftText: 'typed early\n\nstored prompt',
          draftAttachments: [{ hash: hashA, mediaType: 'application/pdf', filename: 'spec.pdf' }],
          draftToolChoice: 'required',
        });
        expect(actor.getSnapshot().context.mergeStoredDraft).toBeUndefined();
        actor.stop();
      });

      it('should keep a stored draft read before the adoption, in one transaction', () => {
        const { actor } = createHarness();
        actor.start();
        actor.send({ type: 'hydrateDraft', draft: recordDraft });
        actor.send({ type: 'setDraftText', text: 'typed early', adoptedEdit: true, keepStored: true });

        expect(actor.getSnapshot().context).toMatchObject({
          draftText: 'typed early\n\nstored prompt',
          draftAttachments: [{ hash: hashA }],
        });
        actor.stop();
      });

      it('should add nothing when the typed text already holds the stored draft (the painted draft, edited)', () => {
        const { actor } = createHarness();
        actor.start();
        actor.send({ type: 'setDraftText', text: 'stored prompt, longer', adoptedEdit: true, keepStored: true });
        actor.send({ type: 'hydrateDraft', draft: userMessage([{ type: 'text', text: 'stored prompt' }]) });

        expect(actor.getSnapshot().context.draftText).toBe('stored prompt, longer');
        actor.stop();
      });

      it('should load the stored draft as today for an empty unbound text', () => {
        const { actor } = createHarness();
        actor.start();
        actor.send({ type: 'setDraftText', text: '', adoptedEdit: true, keepStored: true });
        actor.send({ type: 'hydrateDraft', draft: recordDraft });

        expect(actor.getSnapshot().context).toMatchObject({ draftText: 'stored prompt', touched: { draft: false } });
        actor.stop();
      });
    });

    it('should populate every field on a pristine composer without persisting', async () => {
      const { actor, drafts, edits, selections, stored } = createHarness();
      actor.start();
      actor.send({
        type: 'hydrateDraft',
        draft: recordDraft,
        messageEdits: { 'msg-1': storedEdit },
        toolChoice: 'required',
        mode: 'plan',
      });

      const { context } = actor.getSnapshot();
      expect(context).toMatchObject({
        draftText: 'stored prompt',
        draftAttachments: [{ hash: hashA, mediaType: 'application/pdf', filename: 'spec.pdf' }],
        messageEdits: { 'msg-1': storedEdit },
        draftToolChoice: 'required',
        draftMode: 'plan',
      });
      expect(allSavingIdle(actor)).toBe(true);
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 250);
      });
      expect({ drafts, edits, selections, stored }).toEqual({ drafts: [], edits: [], selections: [], stored: [] });
      actor.stop();
    });

    it('should keep typed text without a write-back when the composer was edited first (R5)', async () => {
      const { actor, drafts } = createHarness();
      actor.start();
      actor.send({ type: 'setDraftText', text: 'typed before the read' });
      actor.send({ type: 'hydrateDraft', draft: recordDraft, toolChoice: 'required', mode: 'plan' });

      const { context } = actor.getSnapshot();
      expect(context.draftText).toBe('typed before the read');
      expect(context.draftAttachments).toEqual([]);
      // Untouched fields still converge on the record.
      expect(context).toMatchObject({ draftToolChoice: 'required', draftMode: 'plan' });
      // The keystroke's own debounced save is the only write; hydration adds none.
      expect(actor.getSnapshot().matches({ inputSaving: 'pending' })).toBe(true);
      await waitFor(actor, () => drafts.length === 1);
      expect(drafts[0]!.draft.parts).toEqual([{ type: 'text', text: 'typed before the read' }]);
      await pastDebounce();
      expect(drafts).toHaveLength(1);
      actor.stop();
    });

    it('should keep a locally chosen mode and write nothing more on hydration (R5)', async () => {
      const { actor, drafts, selections } = createHarness();
      actor.start();
      actor.send({ type: 'setDraftMode', mode: 'plan' });
      await waitFor(actor, () => selections.length === 1);
      actor.send({ type: 'hydrateDraft', draft: recordDraft, toolChoice: 'required', mode: 'agent' });

      const { context } = actor.getSnapshot();
      expect(context.draftMode).toBe('plan');
      expect(context.draftToolChoice).toBe('required');
      // The draft was never touched, so the stored one applies.
      expect(context.draftText).toBe('stored prompt');
      await pastDebounce();
      expect(selections).toEqual([{ mode: 'plan' }]);
      expect(drafts).toEqual([]);
      actor.stop();
    });

    it('should still apply the stored draft after an attachment the model cannot read was refused (F3)', async () => {
      const { actor, drafts, stored } = createHarness();
      actor.start();
      actor.send({ type: 'addDraftAttachment', dataUrl: pdf, filename: 'spec.pdf', model: imageOnlyModel });
      actor.send({ type: 'addDraftAttachment', dataUrl: 'not a data url', model: imageAndPdfModel });
      actor.send({ type: 'hydrateDraft', draft: recordDraft });

      expect(actor.getSnapshot().context.draftText).toBe('stored prompt');
      await pastDebounce();
      expect({ drafts, stored }).toEqual({ drafts: [], stored: [] });
      actor.stop();
    });

    it('should append an attachment that lands after a hydration to the hydrated draft', async () => {
      const release = Promise.withResolvers<void>();
      const { actor } = createHarness({
        store: async ({ bytes, mediaType }) => {
          await release.promise;
          return { hash: hashB, mediaType, byteLength: bytes.byteLength };
        },
      });
      actor.start();
      actor.send({ type: 'addDraftAttachment', dataUrl: pdf, model: imageAndPdfModel });
      actor.send({ type: 'hydrateDraft', draft: recordDraft });
      release.resolve();
      await settled(actor);

      expect(actor.getSnapshot().context).toMatchObject({
        draftText: 'stored prompt',
        draftAttachments: [
          { hash: hashA, mediaType: 'application/pdf', filename: 'spec.pdf' },
          { hash: hashB, mediaType: 'application/pdf' },
        ],
      });
      actor.stop();
    });

    it('should leave a closed edit without the attachment that was still storing when it closed', async () => {
      const release = Promise.withResolvers<void>();
      const { actor, edits } = createHarness({
        store: async ({ bytes, mediaType }) => {
          await release.promise;
          return { hash: hashB, mediaType, byteLength: bytes.byteLength };
        },
      });
      actor.start();
      actor.send({
        type: 'startEditingMessage',
        messageId: messageIdSchema.parse('msg-1'),
        originalMessage: originalMessage('edit'),
      });
      actor.send({ type: 'addEditDraftAttachment', dataUrl: pdf, model: imageAndPdfModel });
      await waitFor(actor, (snapshot) => snapshot.matches({ attachmentProcessing: 'storing' }));

      actor.send({ type: 'exitEditMode' });
      release.resolve();
      await pastDebounce();

      const { context } = actor.getSnapshot();
      expect(context.attachmentQueue).toEqual([]);
      expect(actor.getSnapshot().matches({ attachmentProcessing: 'idle' })).toBe(true);
      expect(context.messageEdits['msg-1']!.parts).toEqual([{ type: 'text', text: 'edit' }]);
      expect(edits.every((edit) => edit.draft.parts.every((part) => part.type === 'text'))).toBe(true);
      actor.stop();
    });

    it('should apply stored edits only for messages the user has not edited', () => {
      const { actor } = createHarness();
      actor.start();
      actor.send({
        type: 'startEditingMessage',
        messageId: messageIdSchema.parse('msg-1'),
        originalMessage: originalMessage('local edit'),
      });
      actor.send({ type: 'exitEditMode' });
      actor.send({
        type: 'startEditingMessage',
        messageId: messageIdSchema.parse('msg-3'),
        originalMessage: originalMessage('open edit'),
      });
      actor.send({ type: 'clearMessageEdit', messageId: messageIdSchema.parse('msg-4') });
      actor.send({
        type: 'hydrateDraft',
        messageEdits: {
          'msg-1': storedEdit,
          'msg-2': storedEdit,
          'msg-3': storedEdit,
          'msg-4': storedEdit,
        },
      });

      const { context } = actor.getSnapshot();
      expect(Object.keys(context.messageEdits).toSorted()).toEqual(['msg-1', 'msg-2']);
      expect(context.messageEdits['msg-1']!.parts).toEqual([{ type: 'text', text: 'local edit' }]);
      expect(context.messageEdits['msg-2']).toEqual(storedEdit);
      expect(context.editDraftText).toBe('open edit');
      actor.stop();
    });

    it('should convert a legacy data: URL in the record into a stored attachment and write it back', async () => {
      const { actor, drafts } = createHarness();
      actor.start();
      actor.send({
        type: 'hydrateDraft',
        draft: userMessage([
          { type: 'text', text: 'legacy' },
          { type: 'file', url: pngA, mediaType: 'image/png' },
        ]),
      });
      const attachment = await storedAs(pngA);
      await waitFor(actor, () => drafts.length === 1, { timeout: 1000 });
      expect(actor.getSnapshot().context.draftAttachments).toEqual([attachment]);
      expect(drafts[0]!.draft.parts).toEqual([
        { type: 'text', text: 'legacy' },
        { type: 'file', mediaType: 'image/png', url: `attachments/${attachment.hash}.png` },
      ]);
      actor.stop();
    });
  });

  // ===========================================================================
  // Attachment ingest
  //
  // `addDraftAttachment` / `addEditDraftAttachment` enqueue a data URL. Images
  // pass through `resizeImageActor` FIFO (captures may be preserved byte for
  // byte); documents skip it. Every entry then enters `storing`, where
  // `storeAttachmentActor` writes the bytes before the draft references them.
  // Failures surface via typed emits and add nothing.
  // ===========================================================================
  describe('attachment ingest', () => {
    it('should append the stored resized image to draftAttachments once the actors settle', async () => {
      const { actor, stored } = createHarness({ resize: async () => jpegResized });
      actor.start();
      actor.send({ type: 'addDraftAttachment', dataUrl: pngA, model: imageOnlyModel });
      await waitFor(actor, (snap) => snap.context.draftAttachments.length === 1);
      const snapshot = actor.getSnapshot();
      expect(snapshot.context.draftAttachments).toEqual([await storedAs(jpegResized)]);
      expect(stored[0]?.mediaType).toBe('image/jpeg');
      expect(snapshot.context.attachmentQueue).toEqual([]);
      actor.stop();
    });

    it('should append to editDraftAttachments when addEditDraftAttachment triggers the queue', async () => {
      const { actor } = createHarness({ resize: async () => jpegResized });
      actor.start();
      actor.send({
        type: 'startEditingMessage',
        messageId: messageIdSchema.parse('msg-1'),
        originalMessage: originalMessage('original'),
      });
      actor.send({ type: 'addEditDraftAttachment', dataUrl: pngA, model: imageOnlyModel });
      await waitFor(actor, (snap) => snap.context.editDraftAttachments.length === 1);
      const snapshot = actor.getSnapshot();
      expect(snapshot.context.editDraftAttachments).toEqual([await storedAs(jpegResized)]);
      expect(snapshot.context.draftAttachments).toEqual([]);
      expect(snapshot.context.attachmentQueue).toEqual([]);
      actor.stop();
    });

    it('should preserve FIFO insertion order when multiple images are sent in a burst', async () => {
      const delayByInput = new Map<string, number>([
        [pngA, 50],
        [pngB, 5],
        [pngC, 10],
      ]);
      const { actor } = createHarness({
        resize: async (image) => {
          await new Promise<void>((resolve) => {
            setTimeout(resolve, delayByInput.get(image) ?? 0);
          });
          return image;
        },
      });
      actor.start();
      actor.send({ type: 'addDraftAttachment', dataUrl: pngA, model: imageOnlyModel });
      actor.send({ type: 'addDraftAttachment', dataUrl: pngB, model: imageOnlyModel });
      actor.send({ type: 'addDraftAttachment', dataUrl: pngC, model: imageOnlyModel });
      await waitFor(actor, (snap) => snap.context.draftAttachments.length === 3);
      expect(actor.getSnapshot().context.draftAttachments).toEqual([
        await storedAs(pngA),
        await storedAs(pngB),
        await storedAs(pngC),
      ]);
      actor.stop();
    });

    it('should preserve FIFO order across N enqueues with mixed targets, kinds and adversarial delays', async () => {
      const delayByInput = new Map<string, number>([
        [pngA, 50],
        [pngB, 40],
        [pngC, 30],
      ]);
      const { actor, stored } = createHarness({
        resize: async (image) => {
          await new Promise<void>((resolve) => {
            setTimeout(resolve, delayByInput.get(image) ?? 0);
          });
          return image;
        },
      });
      actor.start();
      actor.send({
        type: 'startEditingMessage',
        messageId: messageIdSchema.parse('msg-1'),
        originalMessage: originalMessage('original'),
      });
      actor.send({ type: 'addDraftAttachment', dataUrl: pngA, model: imageAndPdfModel });
      actor.send({ type: 'addDraftAttachment', dataUrl: pdf, filename: 'spec.pdf', model: imageAndPdfModel });
      actor.send({ type: 'addEditDraftAttachment', dataUrl: pngB, model: imageAndPdfModel });
      actor.send({ type: 'addDraftAttachment', dataUrl: pngC, model: imageAndPdfModel });
      actor.send({ type: 'addEditDraftAttachment', dataUrl: pngA, model: imageAndPdfModel });
      await settled(actor);
      const snapshot = actor.getSnapshot();
      expect(snapshot.context.draftAttachments).toEqual([
        await storedAs(pngA),
        await storedAs(pdf, 'spec.pdf'),
        await storedAs(pngC),
      ]);
      expect(snapshot.context.editDraftAttachments).toEqual([await storedAs(pngB), await storedAs(pngA)]);
      expect(stored.map((entry) => entry.mediaType)).toEqual([
        'image/png',
        'application/pdf',
        'image/png',
        'image/png',
        'image/png',
      ]);
      actor.stop();
    });

    it('should store a PDF without resizing it', async () => {
      const { actor, resized, stored } = createHarness();
      actor.start();
      actor.send({ type: 'addDraftAttachment', dataUrl: pdf, filename: 'spec.pdf', model: imageAndPdfModel });
      await waitFor(actor, (snap) => snap.context.draftAttachments.length === 1);
      expect(resized).toEqual([]);
      expect(stored).toEqual([{ bytes: bytesOf(pdf), mediaType: 'application/pdf', filename: 'spec.pdf' }]);
      expect(actor.getSnapshot().context.draftAttachments).toEqual([await storedAs(pdf, 'spec.pdf')]);
      actor.stop();
    });

    it('should refuse a preserved capture over the image cap in a real store, storing nothing', async () => {
      const files = new Map<string, Uint8Array<ArrayBuffer>>();
      const missing = async (path: string): Promise<never> => {
        throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
      };
      const attachments = createAttachmentStore(
        {
          readFile: async (path) => files.get(path) ?? missing(path),
          writeFile: async (path, data) => {
            files.set(path, data);
          },
          exists: async (path) => files.has(path),
          readdir: missing,
          unlink: async (path) => {
            files.delete(path);
          },
          rmdir: async () => undefined,
        },
        '/.tau/composers/new-project/attachments',
      );
      const { actor, resized } = createHarness({
        store: async ({ bytes, mediaType, filename }) => attachments.put(bytes, mediaType, filename),
      });
      const failed = vi.fn();
      actor.on('attachmentStoreFailed', failed);
      actor.start();
      const oversized = `data:image/png;base64,${uint8ArrayToBase64(new Uint8Array(attachmentCapBytes('image') + 1))}`;

      actor.send({ type: 'addDraftAttachment', dataUrl: oversized, preserveOriginal: true, model: imageOnlyModel });
      await settled(actor);

      expect(failed).toHaveBeenCalledOnce();
      expect(resized).toEqual([oversized]);
      expect(actor.getSnapshot().context.draftAttachments).toEqual([]);
      expect(files.size).toBe(0);
      actor.stop();
    });

    it('should emit imageResizeFailed when the resize actor rejects', async () => {
      const { actor } = createHarness({
        resize: async () => {
          throw new Error('Failed to load image');
        },
      });
      const emitSpy = vi.fn<(event: Extract<DraftEmittedEvents, { type: 'imageResizeFailed' }>) => void>();
      actor.on('imageResizeFailed', emitSpy);
      actor.start();
      actor.send({ type: 'addDraftAttachment', dataUrl: pngA, model: imageOnlyModel });
      await settled(actor);
      expect(emitSpy).toHaveBeenCalledOnce();
      const event = emitSpy.mock.calls[0]![0];
      expect(event.error).toBeInstanceOf(Error);
      expect(event.error.message).toBe('Failed to load image');
      expect(event.error.name).toBe('Error');
      expect(actor.getSnapshot().context.draftAttachments).toEqual([]);
      actor.stop();
    });

    it('should emit attachmentStoreFailed and add nothing when storing rejects', async () => {
      const { actor, drafts } = createHarness({
        store: async () => {
          throw new Error('Attachment exceeds the 16 MB limit for documents.');
        },
      });
      const emitSpy = vi.fn<(event: Extract<DraftEmittedEvents, { type: 'attachmentStoreFailed' }>) => void>();
      actor.on('attachmentStoreFailed', emitSpy);
      actor.start();
      actor.send({ type: 'addDraftAttachment', dataUrl: pdf, model: imageAndPdfModel });
      await settled(actor);
      expect(emitSpy).toHaveBeenCalledOnce();
      expect(emitSpy.mock.calls[0]![0].error.message).toBe('Attachment exceeds the 16 MB limit for documents.');
      expect(actor.getSnapshot().context.draftAttachments).toEqual([]);
      expect(actor.getSnapshot().matches({ inputSaving: 'idle' })).toBe(true);
      expect(drafts).toEqual([]);
      actor.stop();
    });

    it('should emit attachmentStoreFailed without storing when the source is not a base64 data URL', async () => {
      const { actor, stored, resized } = createHarness();
      const emitSpy = vi.fn<(event: Extract<DraftEmittedEvents, { type: 'attachmentStoreFailed' }>) => void>();
      actor.on('attachmentStoreFailed', emitSpy);
      actor.start();
      actor.send({ type: 'addDraftAttachment', dataUrl: 'not a data url', model: imageAndPdfModel });
      expect(emitSpy).toHaveBeenCalledOnce();
      expect(emitSpy.mock.calls[0]![0].error.message).toBe('The attachment is not a base64 data URL.');
      expect(actor.getSnapshot().context.attachmentQueue).toEqual([]);
      await settled(actor);
      expect({ stored, resized }).toEqual({ stored: [], resized: [] });
      actor.stop();
    });

    it('should refuse a PDF before storing when the selected model cannot read PDFs', async () => {
      const { actor, stored, resized } = createHarness();
      const emitSpy = vi.fn<(event: Extract<DraftEmittedEvents, { type: 'attachmentRefused' }>) => void>();
      actor.on('attachmentRefused', emitSpy);
      actor.start();
      actor.send({ type: 'addDraftAttachment', dataUrl: pdf, filename: 'spec.pdf', model: imageOnlyModel });
      expect(emitSpy).toHaveBeenCalledOnce();
      expect(emitSpy.mock.calls[0]![0]).toEqual({
        type: 'attachmentRefused',
        kind: 'document',
        mediaType: 'application/pdf',
        modelName: 'Gemini Flash',
      });
      expect(actor.getSnapshot().context.attachmentQueue).toEqual([]);
      await settled(actor);
      expect({ stored, resized }).toEqual({ stored: [], resized: [] });
      expect(actor.getSnapshot().context.draftAttachments).toEqual([]);
      actor.stop();
    });

    it('should refuse an image before resizing when the selected model cannot read images', () => {
      const { actor, resized } = createHarness();
      const emitSpy = vi.fn<(event: Extract<DraftEmittedEvents, { type: 'attachmentRefused' }>) => void>();
      actor.on('attachmentRefused', emitSpy);
      actor.start();
      actor.send({ type: 'addEditDraftAttachment', dataUrl: pngA, model: textOnlyModel });
      expect(emitSpy.mock.calls[0]![0]).toMatchObject({ kind: 'image', modelName: 'Text Model' });
      expect(actor.getSnapshot().context.attachmentQueue).toEqual([]);
      expect(resized).toEqual([]);
      actor.stop();
    });

    it('should drain the queue past a single failure (subsequent images still process)', async () => {
      const emitSpy = vi.fn();
      const { actor } = createHarness({
        resize: async (image) => {
          if (image === pngA) {
            throw new Error('boom');
          }
          return image;
        },
      });
      actor.on('imageResizeFailed', emitSpy);
      actor.start();
      actor.send({ type: 'addDraftAttachment', dataUrl: pngA, model: imageOnlyModel });
      actor.send({ type: 'addDraftAttachment', dataUrl: pngB, model: imageOnlyModel });
      await waitFor(actor, (snap) => snap.context.draftAttachments.length === 1);
      expect(actor.getSnapshot().context.draftAttachments).toEqual([await storedAs(pngB)]);
      expect(emitSpy).toHaveBeenCalledOnce();
      actor.stop();
    });

    it('should not invoke the resize actor when the queue is empty', async () => {
      const resizeSpy = vi.fn(async (image: string) => image);
      const { actor } = createHarness({ resize: resizeSpy });
      actor.start();
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });
      expect(resizeSpy).not.toHaveBeenCalled();
      actor.stop();
    });

    it('should clear pending queue entries on clearDraft', () => {
      const { actor } = createHarness({ resize: pendingForever });
      actor.start();
      actor.send({ type: 'addDraftAttachment', dataUrl: pngA, model: imageOnlyModel });
      actor.send({ type: 'addDraftAttachment', dataUrl: pngB, model: imageOnlyModel });
      expect(actor.getSnapshot().context.attachmentQueue.length).toBeGreaterThan(0);
      actor.send({ type: 'clearDraft' });
      expect(actor.getSnapshot().context.attachmentQueue).toEqual([]);
      expect(actor.getSnapshot().context.draftAttachments).toEqual([]);
      actor.stop();
    });

    it('should clear pending edit queue entries on clearEditDraft', () => {
      const { actor } = createHarness({ resize: pendingForever });
      actor.start();
      actor.send({ type: 'addEditDraftAttachment', dataUrl: pngA, model: imageOnlyModel });
      actor.send({ type: 'addEditDraftAttachment', dataUrl: pngB, model: imageOnlyModel });
      expect(actor.getSnapshot().context.attachmentQueue.length).toBeGreaterThan(0);
      actor.send({ type: 'clearEditDraft' });
      expect(actor.getSnapshot().context.attachmentQueue).toEqual([]);
      expect(actor.getSnapshot().context.editDraftAttachments).toEqual([]);
      actor.stop();
    });

    it('should not attach an in-flight main attachment to the edit draft after clearDraft', async () => {
      let release: (() => void) | undefined;
      const { actor, stored } = createHarness({
        store: async ({ bytes, mediaType }) => {
          if (stored.length === 1) {
            await new Promise<void>((resolve) => {
              release = resolve;
            });
          }
          return { hash: await sha256Bytes(bytes), mediaType, byteLength: bytes.byteLength };
        },
      });
      actor.start();
      actor.send({
        type: 'startEditingMessage',
        messageId: messageIdSchema.parse('msg-1'),
        originalMessage: originalMessage('original'),
      });
      actor.send({ type: 'addDraftAttachment', dataUrl: pngA, model: imageOnlyModel });
      actor.send({ type: 'addEditDraftAttachment', dataUrl: pngB, model: imageOnlyModel });
      await waitFor(actor, () => stored.length === 1);
      actor.send({ type: 'clearDraft' });
      release?.();
      await settled(actor);
      const { context } = actor.getSnapshot();
      expect(context.draftAttachments).toEqual([]);
      expect(context.editDraftAttachments).toEqual([await storedAs(pngB)]);
      actor.stop();
    });

    it('should NOT append directly when addDraftAttachment event fires (must go through queue + resize)', async () => {
      const { actor } = createHarness({ resize: pendingForever });
      actor.start();
      actor.send({ type: 'addDraftAttachment', dataUrl: pngA, model: imageOnlyModel });
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 10);
      });
      const snapshot = actor.getSnapshot();
      expect(snapshot.context.draftAttachments).toEqual([]);
      expect(snapshot.context.attachmentQueue.length).toBe(1);
      actor.stop();
    });

    it('should stop the in-flight resize actor without surfacing unhandled rejection when the parent actor stops', () => {
      const { actor } = createHarness({ resize: pendingForever });
      actor.start();
      actor.send({ type: 'addDraftAttachment', dataUrl: pngA, model: imageOnlyModel });
      expect(() => actor.stop()).not.toThrow();
      expect(actor.getSnapshot().status).toBe('stopped');
    });
  });

  // ===========================================================================
  // Pending images: what the composer draws while an image is converted and
  // stored, so the thumbnail slot is held from the drop to the stored image.
  // ===========================================================================
  describe('pendingDraftImages', () => {
    const heic = 'data:image/heic;base64,AAEC';

    it('should list each image of a draft still converting or storing, in order, and none once stored', async () => {
      const conversion = Promise.withResolvers<string>();
      const { actor } = createHarness({
        resize: async (image) => (image === heic ? conversion.promise : image),
      });
      actor.start();
      actor.send({ type: 'addDraftAttachment', dataUrl: heic, model: imageOnlyModel });
      actor.send({ type: 'addDraftAttachment', dataUrl: pngA, model: imageOnlyModel });

      expect(pendingDraftImages(actor.getSnapshot().context, 'main')).toEqual([
        { isConverting: true },
        { isConverting: false },
      ]);
      expect(pendingDraftImages(actor.getSnapshot().context, 'edit')).toEqual([]);

      conversion.resolve(jpegResized);
      await settled(actor);
      expect(pendingDraftImages(actor.getSnapshot().context, 'main')).toEqual([]);
      expect(actor.getSnapshot().context.draftAttachments).toHaveLength(2);
      actor.stop();
    });

    it('should still say converting while the converted image is being stored', async () => {
      const { actor } = createHarness({ resize: async () => jpegResized, store: pendingForever });
      actor.start();
      actor.send({ type: 'addDraftAttachment', dataUrl: heic, model: imageOnlyModel });
      await waitFor(actor, (snapshot) => snapshot.matches({ attachmentProcessing: 'storing' }));

      expect(pendingDraftImages(actor.getSnapshot().context, 'main')).toEqual([{ isConverting: true }]);
      actor.stop();
    });

    it('should hold no slot for a document, which has no thumbnail', () => {
      const { actor } = createHarness({ store: pendingForever });
      actor.start();
      actor.send({ type: 'addDraftAttachment', dataUrl: pdf, model: imageAndPdfModel });

      expect(actor.getSnapshot().context.attachmentQueue).toHaveLength(1);
      expect(pendingDraftImages(actor.getSnapshot().context, 'main')).toEqual([]);
      actor.stop();
    });

    it('should release the slot of a refused image, and say why as before', async () => {
      const { actor } = createHarness({
        resize: async () => {
          throw new Error('HEIC images over 100 MP can not be attached.');
        },
      });
      const failures: DraftEmittedEvents[] = [];
      actor.on('imageResizeFailed', (event) => failures.push(event));
      actor.start();
      actor.send({ type: 'addDraftAttachment', dataUrl: heic, model: imageOnlyModel });
      expect(pendingDraftImages(actor.getSnapshot().context, 'main')).toHaveLength(1);

      await settled(actor);
      expect(pendingDraftImages(actor.getSnapshot().context, 'main')).toEqual([]);
      expect(failures).toHaveLength(1);
      expect(actor.getSnapshot().context.draftAttachments).toEqual([]);
      actor.stop();
    });

    it('should list an edit image only for the edit that is open', () => {
      const { actor } = createHarness({ resize: pendingForever });
      actor.start();
      actor.send({
        type: 'startEditingMessage',
        messageId: messageIdSchema.parse('msg-1'),
        originalMessage: originalMessage('original'),
      });
      actor.send({ type: 'addEditDraftAttachment', dataUrl: pngA, model: imageOnlyModel });

      expect(pendingDraftImages(actor.getSnapshot().context, 'edit')).toEqual([{ isConverting: false }]);
      expect(pendingDraftImages(actor.getSnapshot().context, 'main')).toEqual([]);
      actor.send({ type: 'exitEditMode' });
      expect(pendingDraftImages(actor.getSnapshot().context, 'edit')).toEqual([]);
      actor.stop();
    });
  });
});

describe('draftMachine — the machine contract (PV-S5, MC-R17)', () => {
  it('answers every sampled event, or declares it ignored, in every reachable state', () => {
    const message = userMessage([{ type: 'text', text: 'hi' }]);
    /* `imageResized` and `attachmentStored` are raised by their own invokes, never sent from outside. */
    const events = [
      { type: 'initializeFromChat' },
      { type: 'setDraftText', text: 'a' },
      { type: 'removeDraftAttachment', index: 0 },
      { type: 'setDraftToolChoice', toolChoice: 'x' },
      { type: 'setDraftMode', mode: 'agent' },
      { type: 'clearDraft' },
      { type: 'loadDraftFromMessageTransient', draft: message },
      { type: 'setEditDraftText', text: 'b' },
      { type: 'removeEditDraftAttachment', index: 0 },
      { type: 'startEditingMessage', messageId: messageIdSchema.parse('m') },
      { type: 'exitEditMode' },
      { type: 'clearEditDraft' },
      { type: 'clearMessageEdit', messageId: messageIdSchema.parse('m') },
      { type: 'flushNow' },
    ] satisfies Array<EventFromLogic<typeof draftMachine>>;
    expect(
      unansweredEvents(draftMachine, {
        input: {},
        events,
        limit: 100_000,
        ignore: draftIgnoredEvents,
        serializeState: (snapshot) =>
          JSON.stringify([
            snapshot.value,
            snapshot.context.activeEditMessageId,
            snapshot.context.draftText,
            snapshot.context.attachmentQueue.length,
          ]),
      }),
    ).toEqual([]);
  });

  it('leaves no dead letter, unanswered delivery or fault over typing, an image and a send', async () => {
    const guard = guardActors({ ignore: { draft: draftIgnoredEvents } });
    const { actor, drafts } = createHarness({ inspect: guard.inspect });
    actor.start();
    actor.send({ type: 'setDraftText', text: 'hello' });
    actor.send({ type: 'addDraftAttachment', dataUrl: pngA, model: imageOnlyModel });
    await waitFor(actor, (snapshot) => snapshot.context.draftAttachments.length === 1);
    actor.send({ type: 'flushNow' });
    actor.send({ type: 'clearDraft' });
    await vi.waitFor(() => {
      expect(drafts.length).toBeGreaterThan(0);
    });
    actor.stop();
  });
});
