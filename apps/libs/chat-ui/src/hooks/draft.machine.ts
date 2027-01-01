/**
 * Draft Machine
 *
 * XState machine for the composer's draft and edit state with debounced
 * persistence. Actors are provided via `machine.provide()` by each surface; a
 * surface with a composer record uses `draftPersistenceFor` from
 * `#hooks/composer-record.js`, whose actors hand each write to the record
 * machine and resolve at once.
 *
 * ## Attachment ingest chokepoint
 *
 * The `attachmentProcessing` region is the SINGLE path by which bytes enter a
 * draft. `addDraftAttachment` / `addEditDraftAttachment` accept a raw data URL
 * (or a document's bytes) and enqueue it in `context.attachmentQueue`, after refusing a kind the
 * selected model cannot read (D20). Entries are processed FIFO: images pass
 * through `resizing` (`resizeImageActor`, which applies the storage policy and
 * converts through the runtime), documents skip it, and every entry then enters `storing`, where `storeAttachmentActor` hashes and writes the
 * bytes. Only a stored attachment is referenced by the draft, so the blob is
 * durable before the reference (D18). Failures emit `imageResizeFailed` or
 * `attachmentStoreFailed` and add nothing; refusals emit `attachmentRefused`.
 *
 * Callers MUST send raw data URLs and MUST NOT pre-resize.
 *
 * ## Hydration (D7)
 *
 * The composer is interactive before its record is read. `hydrateDraft`
 * applies the record to every field the user has not touched since the
 * machine started — all of them while the composer is pristine. It writes
 * nothing: every touched field was already patched when it was touched, and
 * the record merges those patches over what it read (R5).
 */

import { assertEvent, createAsyncLogic, setup, types } from 'xstate';
import type { EnqueueObject, SystemRegistry } from 'xstate';
import { eventSchemas } from '@taucad/ui-core/lib/xstate.lib';
import type { MyUIMessage, ModelInputModality, ModelSupport } from '@taucad/chat';
import type { MessageId } from '@taucad/project-core/chat-history-id';
import { modelSupportsInput } from '@taucad/chat';
import type { ChatMode } from '@taucad/chat/constants';
import { base64ToUint8Array } from 'uint8array-extras';
import { isAttachmentMediaType } from '@taucad/agent-host/wire';
import { attachmentKind, attachmentReferenceOf, attachmentUrl } from '#utils/attachment.utils.js';
import { unflattened } from '#utils/message-attachments.js';
import {
  annotationsOf,
  brokenAnnotationLimit,
  renumberComments,
  hasAnnotations,
  withAnnotations,
  withImageAttachment,
  withoutAnnotatedImage,
} from '@taucad/chat/annotations';
import type { AnnotationImageId, AnnotationLimit, MessageAnnotations } from '@taucad/chat/annotations';
import type { AttachmentKind, StoredAttachment, StoredAttachmentRef } from '#utils/attachment.utils.js';

/**
 * An attachment held by a draft: a reference, whose `byteLength` is known only
 * when this device stored the bytes (S3).
 */
export type DraftAttachment = StoredAttachmentRef;

/** The selected model, as the kind refusal needs it: what it reads, and its name for the reason. */
export type DraftAttachmentModel = {
  readonly name: string;
  readonly support?: ModelSupport;
};

/** Which draft an event or queue entry addresses. */
export type DraftTarget = 'main' | 'edit';

// FIFO ingest queue entry. The machine processes one entry at a time via the
// `attachmentProcessing` region, preserving submission order.
type AttachmentQueueEntry = {
  readonly target: DraftTarget;
  /** The edit an `edit` entry belongs to; its attachment is dropped if that edit is no longer open. */
  readonly editMessageId?: MessageId;
  readonly mediaType: string;
  readonly filename?: string;
  /** An image awaiting `resizing`. */
  readonly dataUrl?: string;
  /** An image whose format is not stored as it is, so `resizing` converts it (a HEIC to a JPEG). */
  readonly converts?: true;
  readonly preserveOriginal: boolean;
  /** The file's declared type, for the intake counter only. */
  readonly declaredType?: string;
  /** The annotated image this picture belongs to; it lands only if the draft still holds that image. */
  readonly annotationImageId?: AnnotationImageId;
  /** Set once the entry is ready for `storing`: at enqueue for a document, after `resizing` for an image. */
  readonly bytes?: Uint8Array<ArrayBuffer>;
};

/** The record fields the user has changed since the machine started; hydration never overwrites them. */
type DraftTouched = {
  readonly draft: boolean;
  readonly toolChoice: boolean;
  readonly mode: boolean;
  /** Messages the user has opened, saved or cleared an edit for. */
  readonly editIds: readonly MessageId[];
};

// Context for draft state
export type DraftMachineContext = {
  // Main draft state
  draftText: string;
  draftAttachments: DraftAttachment[];
  /** The draft's numbered comments and annotated images (comment pins and image mark up). */
  draftAnnotations?: MessageAnnotations;
  draftToolChoice: string | string[];
  draftMode: ChatMode;
  // Edit draft state
  messageEdits: Record<string, MyUIMessage>;
  activeEditMessageId?: MessageId;
  /**
   * The message an edit save writes to. Kept through `exitEditMode`, which
   * clears `activeEditMessageId` while a debounced save may still be pending.
   */
  savingEditMessageId?: MessageId;
  editDraftText: string;
  editDraftAttachments: DraftAttachment[];
  editDraftAnnotations?: MessageAnnotations;
  /** FIFO queue of attachments awaiting `resizing` and `storing`. */
  attachmentQueue: readonly AttachmentQueueEntry[];
  touched: DraftTouched;
  /**
   * STO-25 E2d: unbound text typed before the chat bound was adopted, and the chat's stored draft is not read yet. When
   * it is, a different stored draft is kept after it (typed text, a blank line, the stored draft), not overwritten.
   */
  mergeStoredDraft?: true;
  /** An effect or child failure no transition modelled; the draft keeps answering (MC-R12). */
  fault?: string;
};

/**
 * Events the machine emits via `emit(...)`, for one toast subscriber per
 * surface — no per-caller try/catch needed.
 */
export type DraftEmittedEvents =
  | { type: 'imageResizeFailed'; error: Error }
  | { type: 'attachmentStoreFailed'; error: Error }
  | { type: 'attachmentRefused'; kind: AttachmentKind; mediaType: string; modelName: string }
  | { type: 'annotationsRefused'; limit: AnnotationLimit };

export type DraftMachineInput = {
  initialDraft?: MyUIMessage;
};

/** The record fields `hydrateDraft` carries; the shape of a composer record's chat fields. */
export type DraftHydration = {
  draft?: MyUIMessage;
  messageEdits?: Readonly<Record<string, MyUIMessage>>;
  toolChoice?: string | string[];
  mode?: ChatMode;
};

/**
 * What an attachment arrives as: an image or document data URL, or a
 * document's bytes as read, so a large PDF is never base64-decoded on the
 * main thread (S7). Images always arrive as data URLs, for `resizing`.
 */
export type DraftAttachmentSource = string | { readonly bytes: Uint8Array<ArrayBuffer>; readonly mediaType: string };

type AttachmentInput = { dataUrl: string } | { bytes: Uint8Array<ArrayBuffer>; mediaType: string };

type AddAttachment = AttachmentInput & {
  filename?: string;
  /** Keep a generated capture byte for byte instead of resizing it. */
  preserveOriginal?: boolean;
  /** The picked or pasted file's declared `type`, counted at intake; never used to label the bytes (I1). */
  declaredType?: string;
  /** The annotated image this picture belongs to: once stored, that image names the attachment. */
  annotationImageId?: AnnotationImageId;
  model: DraftAttachmentModel;
};

// Helper to build draft message from text and attachments
export function buildDraftMessage(
  text: string,
  attachments: readonly DraftAttachment[],
  annotations?: MessageAnnotations,
): MyUIMessage {
  const parts: MyUIMessage['parts'] = [];

  /* A message needs a part to be stored, and one with none reads as a cleared composer. A draft that holds only
   * comments keeps its (blank) text as that part, so its comments come back after a reload. */
  const isOnlyComments = attachments.length === 0 && hasAnnotations(annotations);
  if (text.trim().length > 0 || isOnlyComments) {
    parts.push({
      type: 'text',
      text,
    });
  }

  for (const attachment of attachments) {
    parts.push({
      type: 'file',
      mediaType: attachment.mediaType,
      ...(attachment.filename === undefined ? {} : { filename: attachment.filename }),
      url: attachmentUrl(attachment),
    });
  }

  return {
    id: 'draft',
    role: 'user',
    /* A draft is not a message yet: the send stamps its time (`buildUserMessage`), so this stays pure (MC-R6). */
    metadata: withAnnotations({ createdAt: 0, status: 'pending' } as const, annotations),
    parts,
  };
}

/**
 * The edit a save writes: the live text while the box is open, and the
 * snapshot `exitEditMode` took into `messageEdits` once it has closed.
 */
const editDraftToPersist = (context: DraftMachineContext): MyUIMessage => {
  const snapshot =
    context.savingEditMessageId === undefined ? undefined : context.messageEdits[context.savingEditMessageId];
  return context.activeEditMessageId === undefined && snapshot !== undefined
    ? snapshot
    : buildDraftMessage(context.editDraftText, context.editDraftAttachments, context.editDraftAnnotations);
};

// Helper to create empty draft
export function createEmptyDraftMessage(): MyUIMessage {
  return {
    id: '',
    role: 'user',
    parts: [],
    metadata: {
      createdAt: 0,
      status: 'pending',
    },
  };
}

const dataUrlPattern = /^data:([^,;]+)(?:;[^,;]+)*;base64,/;

/** Decode a base64 data URL, or `undefined` when it is not one. Never throws. */
const decodeDataUrl = (dataUrl: string): { mediaType: string; bytes: Uint8Array<ArrayBuffer> } | undefined => {
  const header = dataUrlPattern.exec(dataUrl);
  if (!header) {
    return undefined;
  }
  try {
    return { mediaType: header[1]!.toLowerCase(), bytes: base64ToUint8Array(dataUrl.slice(header[0].length)) };
  } catch {
    return undefined;
  }
};

const notDataUrlError = (): Error => new Error('The attachment is not a base64 data URL.');

type Enqueued = { entry: AttachmentQueueEntry } | { error: Error };

/**
 * Build the queue entry for one attachment. A document's bytes are taken as
 * given, or decoded from its data URL; an image waits for `resizing`.
 */
const queueEntryFor = (
  source: AttachmentInput,
  options: {
    target: DraftTarget;
    editMessageId?: MessageId;
    filename?: string;
    preserveOriginal: boolean;
    declaredType?: string;
    annotationImageId?: AnnotationImageId;
  },
): Enqueued => {
  const mediaType =
    'bytes' in source ? source.mediaType.toLowerCase() : dataUrlPattern.exec(source.dataUrl)?.[1]?.toLowerCase();
  if (mediaType === undefined) {
    return { error: notDataUrlError() };
  }
  const base = {
    target: options.target,
    mediaType,
    preserveOriginal: options.preserveOriginal,
    ...(options.editMessageId === undefined ? {} : { editMessageId: options.editMessageId }),
    ...(options.filename === undefined ? {} : { filename: options.filename }),
    ...(options.declaredType === undefined ? {} : { declaredType: options.declaredType }),
    ...(options.annotationImageId === undefined ? {} : { annotationImageId: options.annotationImageId }),
  };
  if ('bytes' in source) {
    return attachmentKind(mediaType) === 'image'
      ? { error: new Error('An image must arrive as a data URL, so it can be resized.') }
      : { entry: { ...base, bytes: source.bytes } };
  }
  if (attachmentKind(mediaType) === 'image') {
    return {
      entry: { ...base, dataUrl: source.dataUrl, ...(isAttachmentMediaType(mediaType) ? {} : { converts: true }) },
    };
  }
  const decoded = decodeDataUrl(source.dataUrl);
  return decoded ? { entry: { ...base, bytes: decoded.bytes } } : { error: notDataUrlError() };
};

const modalityOf = (kind: AttachmentKind): ModelInputModality => (kind === 'image' ? 'image' : 'pdf');

type LoadedDraft = {
  text: string;
  attachments: DraftAttachment[];
  legacy: string[];
  annotations: MessageAnnotations | undefined;
};

/**
 * STO-25 E2d: the unbound text and a stored draft together, in one transaction: the typed text, a blank line, then the
 * stored draft's text, with its attachments after the typed text's. A stored draft that is empty, or whose text the
 * typed text already holds (the painted draft, edited), adds nothing.
 *
 * @param context - The draft holding the typed text.
 * @param stored - The chat's stored draft, as read.
 * @returns The merged fields.
 */
const keptStoredDraft = (
  context: Pick<DraftMachineContext, 'draftText' | 'draftAttachments' | 'attachmentQueue'>,
  stored: LoadedDraft,
): Partial<DraftMachineContext> => {
  const isTextKept = stored.text.trim() === '' || context.draftText.includes(stored.text);
  if (isTextKept && stored.attachments.length === 0) {
    return {};
  }
  return {
    draftText: isTextKept ? context.draftText : `${context.draftText}\n\n${stored.text}`,
    draftAttachments: [...context.draftAttachments, ...stored.attachments],
    attachmentQueue: [...context.attachmentQueue, ...legacyEntries(stored.legacy, 'main')],
  };
};

/**
 * Split a stored message into what the draft shows now and what must still be
 * stored. A reference loads as-is; a legacy `data:` URL is re-ingested so the
 * next write converts it (D14); anything else cannot be resolved and is dropped.
 */
const loadMessage = (message: MyUIMessage | undefined): LoadedDraft => {
  const loaded: LoadedDraft = { text: '', attachments: [], legacy: [], annotations: annotationsOf(message?.metadata) };
  for (const part of message?.parts ?? []) {
    const reference = part.type === 'file' ? attachmentReferenceOf(part) : undefined;
    if (part.type === 'text' && loaded.text === '') {
      loaded.text = part.text;
    } else if (reference !== undefined) {
      loaded.attachments.push(reference);
    } else if (part.type === 'file' && part.url.startsWith('data:')) {
      loaded.legacy.push(part.url);
    }
  }
  // A sent message's flattened images give way to their originals: the draft draws its comments live.
  const editable = unflattened(loaded.attachments, loaded.annotations);
  loaded.attachments = editable.attachments;
  loaded.annotations = editable.annotations;
  return loaded;
};

/**
 * Queue entries for a loaded message's legacy parts. A part that is not even a
 * data URL has already been filtered, so only undecodable bytes are dropped.
 */
const legacyEntries = (
  legacy: readonly string[],
  target: DraftTarget,
  editMessageId?: MessageId,
): AttachmentQueueEntry[] =>
  legacy.flatMap((dataUrl) => {
    // Already processed when it was first attached, so it is kept byte for byte.
    const result = queueEntryFor({ dataUrl }, { target, editMessageId, preserveOriginal: true });
    return 'entry' in result ? [result.entry] : [];
  });

/**
 * The annotations left when the attachment at `index` goes: its image and the comments pinned on it go with it, and the
 * later comments close up to run 1 to n. The draft draws its pins live, so no painted picture is left disagreeing. An
 * attachment's URL is its content hash, so while another attachment holds the same bytes the annotations stay: they are
 * that attachment's too (a transcript image copied in beside the draft's own copy, then closed).
 */
const withoutAttachmentAt = (
  annotations: MessageAnnotations | undefined,
  attachments: readonly DraftAttachment[],
  index: number,
): MessageAnnotations | undefined => {
  const removed = attachments[index];
  if (removed === undefined) {
    return annotations;
  }
  const url = attachmentUrl(removed);
  if (attachments.some((attachment, position) => position !== index && attachmentUrl(attachment) === url)) {
    return annotations;
  }
  const left = withoutAnnotatedImage(annotations, (image) => image.attachment === url);
  return left === undefined || left === annotations ? left : renumberComments(left);
};

const touch = (
  touched: DraftTouched,
  fields: Partial<Omit<DraftTouched, 'editIds'>>,
  editId?: MessageId,
): DraftTouched => ({
  ...touched,
  ...fields,
  editIds: editId === undefined || touched.editIds.includes(editId) ? touched.editIds : [...touched.editIds, editId],
});

const withoutEdit = (edits: Record<string, MyUIMessage>, messageId: MessageId): Record<string, MyUIMessage> =>
  Object.fromEntries(Object.entries(edits).filter(([id]) => id !== messageId));

/**
 * An image the composer shows before it is stored: its thumbnail slot is held from the drop until the stored image
 * takes it, so the rail never grows under the pointer.
 */
export type PendingDraftImage = {
  /** Its format is converted on the way (a HEIC to a JPEG), rather than stored as it is. */
  readonly isConverting: boolean;
};

const noPendingImages: readonly PendingDraftImage[] = [];

/**
 * The images a draft is still converting or storing, in the order they will land after its stored attachments.
 * Documents hold no thumbnail slot; an edit's images count only while that edit is open.
 *
 * @param context - The draft machine's context.
 * @param target - The main draft or the open edit.
 * @returns One entry per image in flight, or a shared empty list.
 */
export const pendingDraftImages = (
  context: Pick<DraftMachineContext, 'attachmentQueue' | 'activeEditMessageId'>,
  target: DraftTarget,
): readonly PendingDraftImage[] => {
  const pending = context.attachmentQueue
    .filter(
      (entry) =>
        entry.target === target &&
        attachmentKind(entry.mediaType) === 'image' &&
        (target === 'main' || entry.editMessageId === context.activeEditMessageId),
    )
    .map((entry) => ({ isConverting: entry.converts === true }));
  return pending.length === 0 ? noPendingImages : pending;
};

/** Whether the queue head is an attachment for `target` (and, for an edit, for the edit still open). */
const headAddresses = (context: DraftMachineContext, target: DraftTarget): boolean => {
  const head = context.attachmentQueue[0];
  if (head?.target !== target) {
    return false;
  }
  return target === 'main' || (head.editMessageId !== undefined && head.editMessageId === context.activeEditMessageId);
};

// Events
type DraftMachineEvents =
  | { type: 'initializeFromChat' }
  | ({ type: 'hydrateDraft' } & DraftHydration)
  | {
      type: 'setDraftText';
      text: string;
      /** An edit made before this actor was available, including typing then deleting back to empty. */
      adoptedEdit?: true;
      /**
       * STO-25 E2d (`admissionOrder` flag): the adopted edit is unbound text, which becomes this chat's draft without
       * overwriting a different stored draft: both stay, the typed text first, in one transaction at bind.
       */
      keepStored?: true;
    }
  | ({ type: 'addDraftAttachment' } & AddAttachment)
  | { type: 'removeDraftAttachment'; index: number }
  /** Replace the draft's annotations; a record over a limit is refused and says which. */
  | { type: 'setDraftAnnotations'; annotations: MessageAnnotations | undefined }
  | { type: 'setEditDraftAnnotations'; annotations: MessageAnnotations | undefined }
  | { type: 'setDraftToolChoice'; toolChoice: string | string[] }
  | { type: 'setDraftMode'; mode: ChatMode }
  | { type: 'clearDraft' }
  | { type: 'loadDraftFromMessageTransient'; draft: MyUIMessage }
  | { type: 'setEditDraftText'; text: string }
  | ({ type: 'addEditDraftAttachment' } & AddAttachment)
  | { type: 'removeEditDraftAttachment'; index: number }
  | {
      type: 'startEditingMessage';
      messageId: MessageId;
      originalMessage?: MyUIMessage;
    }
  | { type: 'exitEditMode' }
  | { type: 'clearEditDraft' }
  | { type: 'clearMessageEdit'; messageId: MessageId }
  // Flush pending state immediately (bypasses debounce, used on tab close)
  | { type: 'flushNow' }
  // Emitted by `resizeImageActor` when the queue head finishes resizing.
  // Internal — callers must not send this directly.
  | { type: 'imageResized'; resized: string }
  // Emitted by `storeAttachmentActor` once the queue head's bytes are durable.
  // Internal — callers must not send this directly.
  | { type: 'attachmentStored'; attachment: StoredAttachment };

// Placeholder actors - actual implementations provided via machine.provide()
const persistDraftActor = createAsyncLogic<void, { draft: MyUIMessage }>({
  run: async () => {
    throw new Error('draftMachine: the persistDraftActor actor was not provided.');
  },
});

/** What an edit's save writes: the edited message's id and its draft. */
export type PersistEditDraftInput = { messageId: MessageId; draft: MyUIMessage };

/** The message whose edit is cleared. */
export type ClearMessageEditInput = { messageId: MessageId };

const persistEditDraftActor = createAsyncLogic<void, PersistEditDraftInput>({
  run: async () => {
    throw new Error('draftMachine: the persistEditDraftActor actor was not provided.');
  },
});

/** Patches the touched selector fields; an omitted field is left alone in the record. */
const persistSelectionActor = createAsyncLogic<void, { toolChoice?: string | string[]; mode?: ChatMode }>({
  run: async () => {
    throw new Error('draftMachine: the persistSelectionActor actor was not provided.');
  },
});

const clearMessageEditActor = createAsyncLogic<void, ClearMessageEditInput>({
  run: async () => {
    throw new Error('draftMachine: the clearMessageEditActor actor was not provided.');
  },
});

/**
 * Placeholder image step. The real implementation lives in
 * `apps/ui/app/hooks/attachment-image.actor.ts` and is provided via
 * `.provide({ actors: { resizeImageActor } })` by every ownership site.
 * Tests override with a deterministic fake.
 */
const resizeImageActor = createAsyncLogic<
  { type: 'imageResized'; resized: string },
  { image: string; preserveOriginal: boolean; declaredType?: string }
>({
  run: async () => {
    throw new Error('draftMachine: the resizeImageActor actor was not provided.');
  },
});

/**
 * Placeholder store actor. `draftPersistenceFor` provides one that `put`s the
 * bytes into the record's attachment store; the store enforces kind and cap.
 */
const storeAttachmentActor = createAsyncLogic<
  { type: 'attachmentStored'; attachment: StoredAttachment },
  { bytes: Uint8Array<ArrayBuffer>; mediaType: string; filename?: string }
>({
  run: async () => {
    throw new Error('draftMachine: the storeAttachmentActor actor was not provided.');
  },
});

const asError = (error: unknown, fallback: string): Error =>
  error instanceof Error ? error : new Error(typeof error === 'string' ? error : fallback);

const draftActors = {
  persistDraftActor,
  persistEditDraftActor,
  persistSelectionActor,
  clearMessageEditActor,
  resizeImageActor,
  storeAttachmentActor,
};

type DraftEnqueue = EnqueueObject<DraftMachineEvents, DraftEmittedEvents, SystemRegistry, typeof draftActors>;
type DraftArgs<EventType extends DraftMachineEvents['type']> = Readonly<{
  context: DraftMachineContext;
  event: Extract<DraftMachineEvents, { type: EventType }>;
}>;

/** Refuse, reject or enqueue one added attachment. */
const enqueueAttachment = (
  { context, event }: DraftArgs<'addDraftAttachment' | 'addEditDraftAttachment'>,
  enq: DraftEnqueue,
) => {
  const target: DraftTarget = event.type === 'addDraftAttachment' ? 'main' : 'edit';
  const result = queueEntryFor(event, {
    target,
    editMessageId: target === 'edit' ? context.activeEditMessageId : undefined,
    filename: event.filename,
    preserveOriginal: event.preserveOriginal ?? false,
    declaredType: event.declaredType,
    annotationImageId: event.annotationImageId,
  });
  if ('error' in result) {
    enq.emit({ type: 'attachmentStoreFailed', error: result.error });
    return {};
  }
  const { entry } = result;
  const kind = attachmentKind(entry.mediaType);
  // D20: refused before any byte is resized or written.
  if (!modelSupportsInput(event.model.support, modalityOf(kind))) {
    enq.emit({ type: 'attachmentRefused', kind, mediaType: entry.mediaType, modelName: event.model.name });
    return {};
  }
  return { context: { attachmentQueue: [...context.attachmentQueue, entry] } };
};

/** A failed resize or store shifts the queue and says so, so it never blocks the entries behind it. */
const dropHeadWith =
  (fallback: string, type: 'imageResizeFailed' | 'attachmentStoreFailed') =>
  (
    { context, event }: Readonly<{ context: DraftMachineContext; event: Readonly<{ error: unknown }> }>,
    enq: DraftEnqueue,
  ) => {
    enq.emit({ type, error: asError(event.error, fallback) });
    return { target: 'idle', context: { attachmentQueue: context.attachmentQueue.slice(1) } };
  };

/** Clearing a draft abandons the in-flight step for its head, and only for its own target. */
const abandonHeadFor =
  (target: DraftTarget) =>
  ({ context }: Readonly<{ context: DraftMachineContext }>) =>
    context.attachmentQueue[0]?.target === target ? { target: 'idle' } : undefined;

const whenDraftTextChanged =
  (transition: Readonly<{ target: string; reenter?: boolean }>) =>
  ({ context, event }: DraftArgs<'setDraftText'>) =>
    event.text === context.draftText && !(event.adoptedEdit && !context.touched.draft) ? undefined : transition;

const whenEditDraftTextChanged =
  (transition: Readonly<{ target: string; reenter?: boolean }>) =>
  ({ context, event }: DraftArgs<'setEditDraftText'>) =>
    event.text === context.editDraftText ? undefined : transition;

const whenStoredFor =
  (target: DraftTarget, transition: Readonly<{ target: string; reenter?: boolean }>) =>
  ({ context }: Readonly<{ context: DraftMachineContext }>) =>
    headAddresses(context, target) ? transition : undefined;

export const draftMachine = setup({
  schemas: {
    context: types<DraftMachineContext>(),
    events: eventSchemas<DraftMachineEvents>(),
    input: types<DraftMachineInput>(),
    emitted: eventSchemas<DraftEmittedEvents>(),
  },
  actors: draftActors,
  delays: {
    saveDebounce: 200,
  },
}).createMachine({
  id: 'draft',
  version: '2',
  /* A fault no transition modelled is recorded and the draft keeps answering (MC-R12). */
  onError: ({ event }) => ({
    context: { fault: event.error instanceof Error ? event.error.message : 'draft fault' },
  }),
  context: ({ input }) => {
    const loaded = loadMessage(input.initialDraft);
    return {
      draftText: loaded.text,
      draftAttachments: loaded.attachments,
      draftAnnotations: loaded.annotations,
      draftToolChoice: 'auto',
      draftMode: 'agent' as ChatMode,
      messageEdits: {},
      activeEditMessageId: undefined,
      editDraftText: '',
      editDraftAttachments: [],
      attachmentQueue: legacyEntries(loaded.legacy, 'main'),
      touched: { draft: false, toolChoice: false, mode: false, editIds: [] },
    };
  },
  type: 'parallel',
  states: {
    // Handles all draft events and updates context
    events: {
      on: {
        // A (re)loaded chat opens with no edit box; composer fields come from `hydrateDraft`.
        initializeFromChat: {
          context: {
            activeEditMessageId: undefined,
            editDraftText: '',
            editDraftAttachments: [],
            editDraftAnnotations: undefined,
          },
        },
        hydrateDraft: {
          context: ({ context, event }) => {
            const { touched } = context;
            const loaded = touched.draft || event.draft === undefined ? undefined : loadMessage(event.draft);
            const storedEdits = Object.entries(event.messageEdits ?? {}).filter(
              ([id]) => !touched.editIds.some((editId) => editId === id),
            );
            return {
              ...(loaded && {
                draftText: loaded.text,
                draftAttachments: loaded.attachments,
                draftAnnotations: loaded.annotations,
                attachmentQueue: [...context.attachmentQueue, ...legacyEntries(loaded.legacy, 'main')],
              }),
              messageEdits: { ...context.messageEdits, ...Object.fromEntries(storedEdits) },
              ...(!touched.toolChoice && event.toolChoice !== undefined && { draftToolChoice: event.toolChoice }),
              ...(!touched.mode && event.mode !== undefined && { draftMode: event.mode }),
              /* E2d: the adopted unbound text keeps a different stored draft after it, read now. */
              ...(context.mergeStoredDraft === true && {
                mergeStoredDraft: undefined,
                ...keptStoredDraft(context, loadMessage(event.draft)),
              }),
            };
          },
        },
        setDraftText: ({ context, event }) => {
          if (event.adoptedEdit === true && event.keepStored === true && !context.touched.draft) {
            if (event.text.trim() === '') {
              /* An empty unbound text (sent to the outbox, or typed and deleted) leaves the stored draft to load. */
              return {};
            }
            /* A stored draft already read is kept now; one not read yet is kept when `hydrateDraft` reads it. */
            const typed = { ...context, draftText: event.text, touched: touch(context.touched, { draft: true }) };
            const stored: LoadedDraft = {
              text: context.draftText,
              attachments: [],
              legacy: [],
              annotations: undefined,
            };
            return {
              context:
                context.draftText === '' && context.draftAttachments.length === 0
                  ? { ...typed, mergeStoredDraft: true }
                  : { ...typed, ...keptStoredDraft(typed, stored) },
            };
          }
          return event.text === context.draftText && !(event.adoptedEdit && !context.touched.draft)
            ? /* Idempotent re-delivery: the same text changes nothing. */ {}
            : { context: { draftText: event.text, touched: touch(context.touched, { draft: true }) } };
        },
        addDraftAttachment: enqueueAttachment,
        setDraftAnnotations: ({ context, event }, enq) => {
          const limit = event.annotations === undefined ? undefined : brokenAnnotationLimit(event.annotations);
          if (limit !== undefined) {
            enq.emit({ type: 'annotationsRefused', limit });
            return {};
          }
          return {
            context: { draftAnnotations: event.annotations, touched: touch(context.touched, { draft: true }) },
          };
        },
        setEditDraftAnnotations: ({ event }, enq) => {
          const limit = event.annotations === undefined ? undefined : brokenAnnotationLimit(event.annotations);
          if (limit !== undefined) {
            enq.emit({ type: 'annotationsRefused', limit });
            return {};
          }
          return { context: { editDraftAnnotations: event.annotations } };
        },
        removeDraftAttachment: {
          context: ({ context, event }) => ({
            draftAttachments: context.draftAttachments.filter((_, index) => index !== event.index),
            draftAnnotations: withoutAttachmentAt(context.draftAnnotations, context.draftAttachments, event.index),
            touched: touch(context.touched, { draft: true }),
          }),
        },
        setDraftToolChoice: {
          context: ({ context, event }) => ({
            draftToolChoice: event.toolChoice,
            touched: touch(context.touched, { toolChoice: true }),
          }),
        },
        setDraftMode: {
          context: ({ context, event }) => ({
            draftMode: event.mode,
            touched: touch(context.touched, { mode: true }),
          }),
        },
        clearDraft: {
          context: ({ context }) => ({
            draftText: '',
            draftAttachments: [],
            draftAnnotations: undefined,
            draftToolChoice: 'auto',
            // Purge any pending main-target entries so a cleared composer
            // doesn't sprout attachments from in-flight uploads.
            attachmentQueue: context.attachmentQueue.filter((entry) => entry.target !== 'main'),
            touched: touch(context.touched, { draft: true, toolChoice: true }),
          }),
        },
        loadDraftFromMessageTransient: {
          context: ({ context, event }) => {
            const loaded = loadMessage(event.draft);
            return {
              draftText: loaded.text,
              draftAttachments: loaded.attachments,
              draftAnnotations: loaded.annotations,
              attachmentQueue: [...context.attachmentQueue, ...legacyEntries(loaded.legacy, 'main')],
              touched: touch(context.touched, { draft: true }),
            };
          },
        },
        startEditingMessage: {
          context: ({ context, event }) => {
            const loaded = loadMessage(context.messageEdits[event.messageId] ?? event.originalMessage);
            const loadedEdit = {
              activeEditMessageId: event.messageId,
              savingEditMessageId: event.messageId,
              editDraftText: loaded.text,
              editDraftAttachments: loaded.attachments,
              editDraftAnnotations: loaded.annotations,
              attachmentQueue: [...context.attachmentQueue, ...legacyEntries(loaded.legacy, 'edit', event.messageId)],
              touched: touch(context.touched, {}, event.messageId),
            };

            // Save current edit if switching between edits
            if (context.activeEditMessageId && context.activeEditMessageId !== event.messageId) {
              return {
                ...loadedEdit,
                messageEdits: {
                  ...context.messageEdits,
                  [context.activeEditMessageId]: buildDraftMessage(
                    context.editDraftText,
                    context.editDraftAttachments,
                    context.editDraftAnnotations,
                  ),
                },
              };
            }

            return loadedEdit;
          },
        },
        exitEditMode: ({ context }) => {
          if (!context.activeEditMessageId) {
            return {};
          }
          return {
            context: {
              messageEdits: {
                ...context.messageEdits,
                [context.activeEditMessageId]: buildDraftMessage(
                  context.editDraftText,
                  context.editDraftAttachments,
                  context.editDraftAnnotations,
                ),
              },
              activeEditMessageId: undefined,
              editDraftText: '',
              editDraftAttachments: [],
              editDraftAnnotations: undefined,
            },
          };
        },
        setEditDraftText: { context: ({ event }) => ({ editDraftText: event.text }) },
        addEditDraftAttachment: enqueueAttachment,
        removeEditDraftAttachment: {
          context: ({ context, event }) => ({
            editDraftAttachments: context.editDraftAttachments.filter((_, index) => index !== event.index),
            editDraftAnnotations: withoutAttachmentAt(
              context.editDraftAnnotations,
              context.editDraftAttachments,
              event.index,
            ),
          }),
        },
        clearEditDraft: {
          context: ({ context }) => ({
            editDraftText: '',
            editDraftAttachments: [],
            editDraftAnnotations: undefined,
            attachmentQueue: context.attachmentQueue.filter((entry) => entry.target !== 'edit'),
          }),
        },
        clearMessageEdit: {
          context: ({ context, event }) => ({
            messageEdits: withoutEdit(context.messageEdits, event.messageId),
            touched: touch(context.touched, {}, event.messageId),
          }),
        },
      },
    },
    // Debounced saving for new message input draft
    inputSaving: {
      initial: 'idle',
      states: {
        idle: {
          on: {
            setDraftText: whenDraftTextChanged({ target: 'pending' }),
            // Persist once the attachment is stored and referenced; adding
            // only enqueues.
            attachmentStored: whenStoredFor('main', { target: 'pending' }),
            removeDraftAttachment: { target: 'pending' },
            setDraftAnnotations: { target: 'pending' },
            // Handle draft clearing with immediate persistence
            clearDraft: { target: 'persisting' },
          },
        },
        pending: {
          after: {
            saveDebounce: { target: 'persisting' },
          },
          on: {
            setDraftText: whenDraftTextChanged({ target: 'pending', reenter: true }),
            attachmentStored: whenStoredFor('main', { target: 'pending', reenter: true }),
            removeDraftAttachment: { target: 'pending', reenter: true },
            setDraftAnnotations: { target: 'pending', reenter: true },
            // Immediately bypass debounce and persist
            flushNow: { target: 'persisting' },
            // Bypass debounce — persist the (now-empty) draft immediately
            clearDraft: { target: 'persisting' },
          },
        },
        persisting: {
          invoke: {
            src: 'persistDraftActor',
            input: ({ context }) => ({
              draft: buildDraftMessage(context.draftText, context.draftAttachments, context.draftAnnotations),
            }),
            onDone: { target: 'idle' },
            onError: { target: 'idle' },
          },
          on: {
            // Queue new changes while persisting
            setDraftText: whenDraftTextChanged({ target: 'pending' }),
            attachmentStored: whenStoredFor('main', { target: 'pending' }),
            removeDraftAttachment: { target: 'pending' },
            setDraftAnnotations: { target: 'pending' },
            // Cancel stale in-flight persist and re-persist with empty draft
            clearDraft: { target: 'persisting', reenter: true },
          },
        },
      },
    },
    // Debounced saving for message edit draft
    editSaving: {
      initial: 'idle',
      states: {
        idle: {
          on: {
            setEditDraftText: whenEditDraftTextChanged({ target: 'pending' }),
            // Persist once the attachment is stored; adding only enqueues.
            attachmentStored: whenStoredFor('edit', { target: 'pending' }),
            removeEditDraftAttachment: { target: 'pending' },
            setEditDraftAnnotations: { target: 'pending' },
          },
        },
        pending: {
          after: {
            saveDebounce: { target: 'persisting' },
          },
          on: {
            setEditDraftText: whenEditDraftTextChanged({ target: 'pending', reenter: true }),
            attachmentStored: whenStoredFor('edit', { target: 'pending', reenter: true }),
            removeEditDraftAttachment: { target: 'pending', reenter: true },
            setEditDraftAnnotations: { target: 'pending', reenter: true },
            // Immediately bypass debounce and persist
            flushNow: { target: 'persisting' },
            // Closing the box mid-debounce still saves what was typed, under
            // the message the save targets rather than a cleared id.
            exitEditMode: { target: 'persisting' },
          },
        },
        persisting: {
          invoke: {
            src: 'persistEditDraftActor',
            input: ({ context }) => ({
              messageId: context.savingEditMessageId!,
              draft: editDraftToPersist(context),
            }),
            onDone: { target: 'idle' },
            onError: { target: 'idle' },
          },
          on: {
            // Queue new changes while persisting
            setEditDraftText: whenEditDraftTextChanged({ target: 'pending' }),
            attachmentStored: whenStoredFor('edit', { target: 'pending' }),
            removeEditDraftAttachment: { target: 'pending' },
            setEditDraftAnnotations: { target: 'pending' },
            // Re-persist the snapshot the exit took over a stale in-flight save
            exitEditMode: { target: 'persisting', reenter: true },
          },
        },
      },
    },
    /**
     * Tool choice and mode reach the record as soon as they change; they are
     * discrete choices, so there is nothing to debounce. Only touched fields are
     * written, so an untouched default never overwrites a stored choice.
     */
    selectionSaving: {
      initial: 'idle',
      states: {
        idle: {
          on: {
            setDraftToolChoice: { target: 'persisting' },
            setDraftMode: { target: 'persisting' },
            clearDraft: { target: 'persisting' },
          },
        },
        persisting: {
          invoke: {
            src: 'persistSelectionActor',
            input: ({ context }) => ({
              ...(context.touched.toolChoice && { toolChoice: context.draftToolChoice }),
              ...(context.touched.mode && { mode: context.draftMode }),
            }),
            onDone: { target: 'idle' },
            onError: { target: 'idle' },
          },
          // Leaf-level re-entry keeps the transition inside this region; a
          // region-level one would take the machine root as its domain.
          on: {
            setDraftToolChoice: { target: 'persisting', reenter: true },
            setDraftMode: { target: 'persisting', reenter: true },
            clearDraft: { target: 'persisting', reenter: true },
          },
        },
      },
    },
    /**
     * Attachment ingest FIFO chokepoint.
     *
     * While a queue entry exists, this region takes the head through
     * `resizing` (images without bytes yet) and `storing` (every entry), one
     * at a time so insertion order survives adversarial actor latency. The
     * store actor's `attachmentStored` event is consumed here (which appends
     * the attachment and shifts the queue) and by the saving regions (which
     * trigger debounced persistence). A failure at either step shifts the
     * queue and emits, so it never blocks the attachments behind it.
     *
     * Clearing a draft whose attachment is in flight abandons that step: the
     * actor is stopped with its state, so its result can never land on the
     * entry behind it. A blob it already wrote is reclaimed by `retainOnly`.
     */
    attachmentProcessing: {
      initial: 'idle',
      states: {
        idle: {
          always: ({ context }) => {
            const head = context.attachmentQueue[0];
            if (head === undefined) {
              return undefined;
            }
            return { target: head.bytes === undefined ? 'resizing' : 'storing' };
          },
        },
        resizing: {
          invoke: {
            src: 'resizeImageActor',
            input: ({ context }) => {
              const head = context.attachmentQueue[0]!;
              return {
                image: head.dataUrl!,
                preserveOriginal: head.preserveOriginal,
                ...(head.declaredType === undefined ? {} : { declaredType: head.declaredType }),
              };
            },
            /* The result is the `imageResized` event its handler below reads. */
            onDone: ({ event }, enq) => {
              enq.raise(event.output);
              return {};
            },
            onError: dropHeadWith('Image resize failed', 'imageResizeFailed'),
          },
          on: {
            /* Hand the resized head to `storing`, or drop it if the resized output is unusable. */
            imageResized: ({ context, event }, enq) => {
              const [head, ...rest] = context.attachmentQueue;
              if (!head) {
                return { target: 'idle' };
              }
              const decoded = decodeDataUrl(event.resized);
              if (!decoded) {
                enq.emit({ type: 'imageResizeFailed', error: new Error('Image resize produced no usable image.') });
                return { target: 'idle', context: { attachmentQueue: rest } };
              }
              const { dataUrl: _processed, ...ready } = head;
              return {
                target: 'idle',
                context: {
                  attachmentQueue: [{ ...ready, mediaType: decoded.mediaType, bytes: decoded.bytes }, ...rest],
                },
              };
            },
            clearDraft: abandonHeadFor('main'),
            clearEditDraft: abandonHeadFor('edit'),
          },
        },
        storing: {
          invoke: {
            src: 'storeAttachmentActor',
            input: ({ context }) => {
              const head = context.attachmentQueue[0]!;
              return {
                bytes: head.bytes!,
                mediaType: head.mediaType,
                ...(head.filename === undefined ? {} : { filename: head.filename }),
              };
            },
            /* Raised, because the saving regions react to a stored attachment too. */
            onDone: ({ event }, enq) => {
              enq.raise(event.output);
              return {};
            },
            onError: dropHeadWith('Attachment could not be stored', 'attachmentStoreFailed'),
          },
          on: {
            /* Reference the stored head from its draft; an edit that has since closed gets nothing. */
            attachmentStored: ({ context, event }) => {
              const [, ...rest] = context.attachmentQueue;
              // Only an attachment that lands touches its draft: a refused or failed one changes
              // nothing, so a late hydration still applies the stored draft (D7), and one that
              // lands after a hydration appends to the draft it brought.
              const [head] = context.attachmentQueue;
              const imageId = head?.annotationImageId;
              const url = attachmentUrl(event.attachment);
              if (headAddresses(context, 'main')) {
                // A picture taken for an annotated image lands only while the draft still holds that image.
                const annotations =
                  imageId === undefined
                    ? context.draftAnnotations
                    : withImageAttachment(context.draftAnnotations, imageId, url);
                if (imageId !== undefined && annotations === undefined) {
                  return { target: 'idle', context: { attachmentQueue: rest } };
                }
                return {
                  target: 'idle',
                  context: {
                    draftAttachments: [...context.draftAttachments, event.attachment],
                    draftAnnotations: annotations,
                    attachmentQueue: rest,
                    touched: touch(context.touched, { draft: true }),
                  },
                };
              }
              if (headAddresses(context, 'edit')) {
                const annotations =
                  imageId === undefined
                    ? context.editDraftAnnotations
                    : withImageAttachment(context.editDraftAnnotations, imageId, url);
                if (imageId !== undefined && annotations === undefined) {
                  return { target: 'idle', context: { attachmentQueue: rest } };
                }
                return {
                  target: 'idle',
                  context: {
                    editDraftAttachments: [...context.editDraftAttachments, event.attachment],
                    editDraftAnnotations: annotations,
                    attachmentQueue: rest,
                    touched: touch(context.touched, {}, context.activeEditMessageId),
                  },
                };
              }
              return { target: 'idle', context: { attachmentQueue: rest } };
            },
            clearDraft: abandonHeadFor('main'),
            clearEditDraft: abandonHeadFor('edit'),
          },
        },
      },
    },
    // Async clearing of message edits
    editClearing: {
      initial: 'idle',
      states: {
        idle: {
          on: {
            clearMessageEdit: { target: 'clearing' },
          },
        },
        clearing: {
          invoke: {
            src: 'clearMessageEditActor',
            input: ({ event }) => {
              assertEvent(event, 'clearMessageEdit');
              return { messageId: event.messageId };
            },
            onDone: { target: 'idle' },
            onError: { target: 'idle' },
          },
        },
      },
    },
  },
});

/**
 * The (state, event) pairs `draftMachine` leaves unanswered on purpose (MC-R17). `imageResized` and
 * `attachmentStored` are raised by their own invokes, so they are never delivered from outside.
 *
 * @public
 */
export const draftIgnoredEvents: ReadonlyArray<readonly [state: string, eventType: string]> = [
  /* With nothing waiting out a debounce, a flush has nothing to write. */
  ['*', 'flushNow'],
];
