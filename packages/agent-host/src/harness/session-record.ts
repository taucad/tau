import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { Api, AssistantMessage, AssistantMessageDiagnostic, Model } from '@earendil-works/pi-ai';
import { util as zodUtility } from 'zod';
import type { DurableEventLog, HostRunFailure, MaterializedDocument } from '#waist/ports.js';
import { encodeBase64 } from '#harness/base64.js';
import { EventLogError } from '#log/event-log-error.js';
import { attachmentPathPattern, fileRefBlockSchema } from '#log/event-schema.js';
import { sniffAttachmentMediaType } from '#wire/attachment-media.js';
import type {
  AgentLogEvent,
  AssistantProviderMessage,
  FileRefContentBlock,
  JsonValue,
  LogEventBase,
  ProviderMessage,
  ProviderMessageMetadata,
  ToolInputProviderMessage,
} from '#log/event-types.js';
import { normalizeToolInput, tauToolKinds, toPiToolContent } from '#harness/tools.js';
import type { HostToolExecutionDetails } from '#harness/tools.js';
import {
  hasStoredScreenshot,
  restoreScreenshotImages,
  storeScreenshotImages,
} from '#harness/screenshot-attachments.js';
import type { ChatId } from '@taucad/project-core/chat-id';
import { messageIdSchema, toolCallIdSchema } from '@taucad/project-core/chat-history-id';
import type { MessageId, ToolCallId } from '@taucad/project-core/chat-history-id';
import type { StoredRunId } from '#wire/stored-ids.js';

type WithoutBase<Event> = Event extends LogEventBase ? Omit<Event, Exclude<keyof LogEventBase, 'attempt'>> : never;

/**
 * Tau's own facts about one of its dispatched calls, in the shared vocabulary.
 *
 * N11: the same `call` field an external agent's row carries, so one client
 * projection renders both. Tau is the emitter, so the emitter's call id is
 * Tau's own; the native name is the tool's name, and there is no agent-authored
 * title to record.
 *
 * @param toolCallId - Tau's dispatch id for the call.
 * @param toolName - The tool's canonical name.
 * @returns The `call` projection, or `undefined` for a tool with no known kind.
 */
const tauCallFacts = (toolCallId: ToolCallId, toolName: string): ToolInputProviderMessage['call'] => {
  const kind = tauToolKinds.get(toolName);
  return kind === undefined ? undefined : { toolCallId, kind, nativeName: toolName };
};

/** Diagnostic type a coded transport refusal is recorded under. @internal */
export const transportFailureDiagnosticType = 'tau.model-transport-failure';
const providerMetadataDiagnosticType = 'tau.provider-message-metadata';
const liveMessageIdentityDiagnosticType = 'tau.live-message-identity';

/** How many errors under a transport failure its diagnostic names, and how many members of one aggregate. */
const transportCauseDepth = 4;

/** The fields of one underlying error that are safe to keep: never its message, which can name local paths. */
const transportCause = (error: Record<string, unknown>): Record<string, JsonValue> => {
  const name = error instanceof Error ? error.name : undefined;
  const code =
    typeof error['code'] === 'string' || typeof error['code'] === 'number' ? String(error['code']) : undefined;
  const syscall = typeof error['syscall'] === 'string' ? error['syscall'] : undefined;
  return {
    ...(name === undefined ? {} : { name }),
    ...(code === undefined ? {} : { code }),
    ...(syscall === undefined ? {} : { syscall }),
  };
};

/**
 * The chain of errors under a coded transport failure, outermost first, by name,
 * code and syscall. A `NETWORK_ERROR` on its own says only that the request did
 * not complete; the cause tells a refused connection (`ECONNREFUSED`) from a
 * socket the OS would not create or a request the runtime rejected before it
 * left. An `AggregateError` (Node's dual-stack connect) lists its members.
 */
const transportFailureCauses = (error: Record<string, unknown>): JsonValue[] => {
  const causes: JsonValue[] = [];
  let current: unknown = error['cause'];
  while (causes.length < transportCauseDepth && zodUtility.isObject(current)) {
    const members = Array.isArray(current['errors'])
      ? current['errors']
          .slice(0, transportCauseDepth)
          .filter((member): member is Record<string, unknown> => zodUtility.isObject(member))
          .map((member) => transportCause(member))
      : [];
    causes.push({
      ...transportCause(current),
      ...(members.length === 0 ? {} : { errors: members }),
    });
    current = current['cause'];
  }
  return causes;
};

/** Convert a coded transport exception into pi's durable diagnostic shape. @internal */
export const createTransportFailureDiagnostic = (
  error: unknown,
  timestamp: number,
): AssistantMessageDiagnostic | undefined => {
  if (!zodUtility.isObject(error) || typeof error['code'] !== 'string') {
    return undefined;
  }
  const message =
    error instanceof Error ? error.message : typeof error['message'] === 'string' ? error['message'] : error['code'];
  const status = typeof error['status'] === 'number' && Number.isFinite(error['status']) ? error['status'] : undefined;
  const refusal = zodUtility.isObject(error['details']) ? toJsonValue(error['details']) : undefined;
  const causes = transportFailureCauses(error);
  const details = {
    ...(status === undefined ? {} : { status }),
    ...(refusal === undefined ? {} : { refusal }),
    ...(causes.length === 0 ? {} : { causes }),
  };
  return {
    type: transportFailureDiagnosticType,
    timestamp,
    error: {
      name: error instanceof Error ? error.name : 'ModelTransportError',
      message,
      code: error['code'],
    },
    ...(Object.keys(details).length === 0 ? {} : { details }),
  };
};

/** Carry opaque provider metadata through pi's assistant-message copies. @internal */
export const createProviderMetadataDiagnostic = (
  metadata: ProviderMessageMetadata,
  timestamp: number,
): AssistantMessageDiagnostic => ({
  type: providerMetadataDiagnosticType,
  timestamp,
  details: { metadata: toJsonValue(metadata) },
});

/** Carry the live stream id through pi's immutable message copies without persisting the marker. @internal */
export const createLiveMessageIdentityDiagnostic = (
  messageId: MessageId,
  timestamp: number,
): AssistantMessageDiagnostic => ({
  type: liveMessageIdentityDiagnosticType,
  timestamp,
  details: { messageId },
});

const liveMessageIdFromDiagnostics = (
  diagnostics: readonly AssistantMessageDiagnostic[] | undefined,
): MessageId | undefined => {
  const value = diagnostics?.findLast((diagnostic) => diagnostic.type === liveMessageIdentityDiagnosticType)?.details?.[
    'messageId'
  ];
  const parsed = messageIdSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
};

const providerMetadataFromDiagnostics = (
  diagnostics: readonly AssistantMessageDiagnostic[] | undefined,
): ProviderMessageMetadata | undefined => {
  const value = diagnostics?.findLast((diagnostic) => diagnostic.type === providerMetadataDiagnosticType)?.details?.[
    'metadata'
  ];
  return zodUtility.isObject(value) ? (value as ProviderMessageMetadata) : undefined;
};

/**
 * Recover the typed transport refusal one run's own messages carry.
 *
 * A failure is a fact about the run that hit it, and a chat's history outlives
 * every run in it: an older refusal's marker survives any turn that did not
 * rewind it, so the newest diagnostic in the chat is not this run's. Reading it
 * as one made an abandoned run report a previous turn's code, and the surfaces
 * key the saved-turn card and `isResumableRunFailure` off exactly that field.
 * The run owns a message when its own record appended or replaced it.
 *
 * @internal
 * @param input - The chat's durable records, its reduced history and the run to describe.
 * @returns The refusal that run recorded, or `undefined` when it recorded none.
 */
export const transportFailureOfRun = (input: {
  readonly events: readonly AgentLogEvent[];
  readonly messages: readonly ProviderMessage[];
  readonly runId: StoredRunId;
}): HostRunFailure | undefined => {
  const owned = new Set(
    input.events.flatMap((event) => {
      if (event.runId === input.runId) {
        if (event.type === 'message.appended') {
          return [event.message.id];
        }
        if (event.type === 'message.envelope-replaced') {
          return [event.messageId];
        }
      }
      return [];
    }),
  );
  for (const message of input.messages.toReversed()) {
    if (!owned.has(message.id) || message.role !== 'assistant' || !Array.isArray(message.metadata?.diagnostics)) {
      continue;
    }
    for (const candidate of message.metadata.diagnostics.toReversed()) {
      if (!zodUtility.isObject(candidate) || candidate['type'] !== transportFailureDiagnosticType) {
        continue;
      }
      const error = zodUtility.isObject(candidate['error']) ? candidate['error'] : undefined;
      if (!error || typeof error['code'] !== 'string' || typeof error['message'] !== 'string') {
        continue;
      }
      const details = zodUtility.isObject(candidate['details']) ? candidate['details'] : undefined;
      const status = details && typeof details['status'] === 'number' ? details['status'] : undefined;
      const refusal = details && zodUtility.isObject(details['refusal']) ? details['refusal'] : undefined;
      return {
        code: error['code'],
        message: error['message'],
        ...(status === undefined ? {} : { status }),
        ...(refusal === undefined ? {} : { details: refusal }),
      };
    }
  }
  return undefined;
};

/** Event body completed with cursor metadata by the active session record. @public */
export type SessionLogEvent = WithoutBase<AgentLogEvent>;

/** A1-backed record used by the pi session adapter. @public */
export type SessionRecord = {
  readonly messages: MessageIdentities;
  append(event: SessionLogEvent): Promise<void>;
  /** Append rows that go together as one batch: one write and one flush where the owner's writer batches (WP-10). */
  appendAll(events: readonly SessionLogEvent[]): Promise<void>;
  events(): Promise<readonly AgentLogEvent[]>;
  /** The chat's rows across every device, in the order the history folds them (XD1); `events` is this device's. */
  rows(): Promise<readonly AgentLogEvent[]>;
  history(): Promise<readonly ProviderMessage[]>;
};

/** Stable provider-message identities for pi messages, which do not carry ids. @public */
export class MessageIdentities {
  readonly #ids = new WeakMap<AgentMessage, MessageId>();
  readonly #metadata = new WeakMap<AgentMessage, ProviderMessageMetadata>();
  readonly #createId: () => string;

  public constructor(createId: () => string) {
    this.#createId = createId;
  }

  public get(message: AgentMessage): MessageId | undefined {
    return this.#ids.get(message);
  }

  public id(message: AgentMessage): MessageId {
    const current = this.#ids.get(message);
    if (current) {
      return current;
    }
    const created = messageIdSchema.parse(this.#createId());
    this.#ids.set(message, created);
    return created;
  }

  public metadata(message: AgentMessage): ProviderMessageMetadata | undefined {
    return this.#metadata.get(message);
  }

  public set(message: AgentMessage, id: MessageId, metadata?: ProviderMessageMetadata): void {
    this.#ids.set(message, id);
    if (metadata) {
      this.#metadata.set(message, metadata);
    }
  }

  public transfer(from: AgentMessage, to: AgentMessage): void {
    const id = this.#ids.get(from);
    if (id) {
      this.#ids.set(to, id);
    }
    const metadata = this.#metadata.get(from);
    if (metadata) {
      this.#metadata.set(to, metadata);
    }
  }
}

/** Generate an opaque id with browser-safe Web Crypto available on non-secure origins. @public */
export const createPortableId = (): string =>
  Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join(
    '',
  );

/** Strip `undefined` and prototypes at the durable JSON trust boundary. @public */
export const toJsonValue = (value: unknown): JsonValue => {
  // oxlint-disable-next-line unicorn/prefer-structured-clone -- JSON serialization validates the durable wire format and strips prototypes.
  const parsed: unknown = JSON.parse(JSON.stringify({ value }));
  if (typeof parsed !== 'object' || parsed === null || !Object.hasOwn(parsed, 'value')) {
    throw new TypeError('Agent session values must be JSON serializable.');
  }
  return (parsed as { readonly value: JsonValue }).value;
};

type CreateSessionRecordOptions = {
  readonly log: DurableEventLog;
  readonly runId: StoredRunId;
  readonly leaderEpoch: string;
  readonly createId?: (() => string) | undefined;
  readonly now?: (() => string) | undefined;
  /**
   * The owner's writer, when the session is one of several on this log (I2).
   *
   * A host runs many writers over one `events.jsonl` — the run's session, a
   * revision settlement, an external runner — and each one that derives the
   * next sequence number from the tail it read itself will collide with the
   * others on `EVENT_MUTATED`. Given a writer, the record stamps nothing and
   * decides nothing: position and legality belong to whoever owns the log.
   */
  readonly append?: ((event: SessionLogEvent) => Promise<void>) | undefined;
  /** The owner's writer for a batch, with `append`; absent, a batch goes through `append` one row at a time. */
  readonly appendAll?: ((events: readonly SessionLogEvent[]) => Promise<void>) | undefined;
  /**
   * Writes one attachment of the owning chat (D-UI-04). Given, each screenshot
   * capture is stored as `attachments/<sha256>.<ext>` before its row is
   * appended, and the row keeps only the reference.
   */
  readonly writeAttachment?: ((path: string, bytes: Uint8Array<ArrayBuffer>) => Promise<void>) | undefined;
};

/**
 * The event as it is to be stored: a message row's screenshot captures written out as attachments (D-UI-04).
 *
 * @param body - The event about to be appended.
 * @param write - The chat's attachment writer, when the host has one.
 * @returns The event, unchanged when it carries no inline capture.
 */
const storedBody = async (
  body: SessionLogEvent,
  write: ((path: string, bytes: Uint8Array<ArrayBuffer>) => Promise<void>) | undefined,
): Promise<SessionLogEvent> => {
  if (write === undefined) {
    return body;
  }
  if (body.type === 'message.appended') {
    const message = await storeScreenshotImages(body.message, write);
    return message === body.message ? body : { ...body, message };
  }
  if (body.type === 'message.envelope-replaced') {
    const replacement = await storeScreenshotImages(body.replacement, write);
    return replacement === body.replacement ? body : { ...body, replacement };
  }
  return body;
};

/** Adapt pi's append-oriented session shape directly onto the PH19 event log. @public */
export const createSessionRecord = async (options: CreateSessionRecordOptions): Promise<SessionRecord> => {
  const existing = await options.log.read();
  const last = existing.at(-1);
  let sequence = last?.leaderEpoch === options.leaderEpoch ? last.sequence + 1 : 0;
  const messages = new MessageIdentities(options.createId ?? createPortableId);
  const now = options.now ?? (() => new Date().toISOString());
  let pending: Promise<void> = Promise.resolve();

  const write = options.append;
  const queued = async (operation: () => Promise<void>): Promise<void> => {
    const prior = pending;
    const next = Promise.withResolvers<void>();
    pending = next.promise;
    await prior;
    try {
      await operation();
    } finally {
      next.resolve();
    }
  };
  const appendOne = async (stored: SessionLogEvent): Promise<void> => {
    if (write) {
      await write(stored);
      return;
    }
    const event: AgentLogEvent = {
      ...stored,
      version: 1,
      leaderEpoch: options.leaderEpoch,
      sequence,
      recordedAt: now(),
      runId: options.runId,
    };
    const outcome = await options.log.append(event);
    if (outcome.appended) {
      sequence++;
    }
  };
  const append = async (body: SessionLogEvent): Promise<void> =>
    queued(async () => appendOne(await storedBody(body, options.writeAttachment)));
  const appendAll = async (bodies: readonly SessionLogEvent[]): Promise<void> =>
    queued(async () => {
      const stored: SessionLogEvent[] = [];
      for (const body of bodies) {
        // oxlint-disable-next-line no-await-in-loop -- each row's attachments are written before its row (D-UI-04).
        stored.push(await storedBody(body, options.writeAttachment));
      }
      if (write && options.appendAll) {
        await options.appendAll(stored);
        return;
      }
      for (const body of stored) {
        // oxlint-disable-next-line no-await-in-loop -- rows are appended in order (W1).
        await appendOne(body);
      }
    });

  return {
    messages,
    append,
    appendAll,
    events: async () => {
      await pending;
      return options.log.read();
    },
    rows: async () => {
      await pending;
      return options.log.rows === undefined ? options.log.read() : options.log.rows();
    },
    /* RA-S10: the appender's incremental reduction, not a re-read of the file. It reads tolerantly; a run executes
     * strictly, so a history the open flagged broken is refused (D16). */
    history: async () => {
      await pending;
      if (!(await options.log.historyIntact())) {
        throw new EventLogError(
          'HISTORY_INVALID',
          'This chat has a history row Tau cannot apply; it can be read, not run.',
        );
      }
      return options.log.messages();
    },
  };
};

/**
 * Reads a chat's attachment bytes for materialisation (D15).
 *
 * @public
 */
export type AttachmentReader = {
  /**
   * Read one attachment of one chat.
   *
   * @param chatId - The chat whose `.tau/chats/<chatId>` directory owns the reference.
   * @param path - The durable `file-ref` path, `attachments/<sha256>.<ext>`.
   * @returns The bytes, or `undefined` when they have not arrived on this device.
   */
  read(chatId: ChatId, path: string): Promise<Uint8Array<ArrayBuffer> | undefined>;
  /**
   * Write one attachment of one chat, when this host can (D-UI-04).
   *
   * Paths are content-addressed, so a path already present holds these bytes.
   *
   * @param chatId - The chat whose `.tau/chats/<chatId>` directory owns the reference.
   * @param path - The durable path, `attachments/<sha256>.<ext>`.
   * @param bytes - The attachment's bytes.
   */
  write?(chatId: ChatId, path: string, bytes: Uint8Array<ArrayBuffer>): Promise<void>;
};

/**
 * The project-root-relative path of one chat attachment.
 *
 * Readers are public, so the segments are checked here rather than trusted: a
 * chat id is one directory name, and the path must be exactly the shape a
 * durable `file-ref` may carry.
 *
 * @param chatId - The owning chat.
 * @param path - The durable `file-ref` path.
 * @returns `.tau/chats/<chatId>/attachments/<sha256>.<ext>`.
 * @internal
 */
export const chatAttachmentPath = (chatId: ChatId, path: string): string => {
  /* A forged or cast id is refused here too: the path must stay one storage segment whatever the type says. */
  const segment: string = chatId;
  if (!segment || segment === '.' || segment === '..' || /[/\\]/u.test(segment)) {
    throw Object.assign(new Error('chatId must be one storage path segment.'), {
      code: 'STORAGE_PATH_INVALID',
    });
  }
  if (!attachmentPathPattern.test(path)) {
    throw Object.assign(new Error(`"${path}" is not an attachment path.`), {
      code: 'STORAGE_PATH_INVALID',
    });
  }
  return `.tau/chats/${chatId}/${path}`;
};

/**
 * The text a document reference becomes until a transport rewrites it (D15, D21).
 *
 * @param hash - The document's lowercase hex SHA-256, as its attachment path names it.
 * @returns The sentinel, which must never reach a provider.
 * @internal
 */
export const documentSentinel = (hash: string): string => `⟃tau:document:${hash}⟄`;

/**
 * The text a user message is left with when every attachment it held was
 * omitted, so the turn still reaches the model instead of vanishing (F10).
 *
 * @internal
 */
export const absentAttachmentMarker = '[attachment not available on this device]';

/**
 * Builds the transient block — or blocks — a document reference becomes.
 *
 * An array is carried through flattened, so one document may reach the agent by
 * more than one carrier at once (a link it can open *and* the bytes themselves).
 * A block is always an object, so a returned array is never mistaken for one.
 * Annotate a multi-block builder's return as `readonly JsonValue[]`: an
 * unannotated heterogeneous array literal normalises to `prop?: undefined`
 * members, which no index signature of `JsonValue` accepts.
 *
 * @public
 */
export type DocumentBlockBuilder = (
  hash: string,
  document: MaterializedDocument,
  reference: FileRefContentBlock,
) => JsonValue | readonly JsonValue[];

/** The transient result of {@link materializeAttachments}. @public */
export type MaterializedAttachments = {
  /** The input messages with every reference replaced; unchanged messages keep their identity. */
  readonly messages: ProviderMessage[];
  /** Each document read, keyed by its SHA-256 (the side table). */
  readonly documents: Map<string, MaterializedDocument>;
  /** The paths of references whose bytes were absent or could not be read; each was omitted. */
  readonly absent: string[];
  /** How many reference rows were malformed; each was omitted. */
  readonly malformed: number;
};

const hashOf = (path: string): string => path.slice('attachments/'.length, path.lastIndexOf('.'));

const isFileRef = (block: unknown): boolean => zodUtility.isObject(block) && block['type'] === 'file-ref';

/**
 * Whether a builder returned several blocks rather than one.
 *
 * `Array.isArray` alone widens a readonly array to `any[]`, so the predicate is
 * written out. A content block is always an object, never an array.
 *
 * @param built - What {@link DocumentBlockBuilder} returned.
 * @returns `true` when the blocks must be flattened into the message.
 */
const isBlockList = (built: JsonValue | readonly JsonValue[]): built is readonly JsonValue[] => Array.isArray(built);

/**
 * Replace every attachment reference in message content with the bytes a model reads (D15).
 *
 * Returns a transient copy: the input messages — the durable rows — are never
 * mutated. An image becomes an inline `image` block. A document becomes the
 * block `buildDocument` returns — by default a text block holding its
 * {@link documentSentinel} — and an entry in the side table. A reference whose
 * bytes are absent or unreadable is omitted and reported in `absent`, and a
 * malformed reference row is omitted and counted in `malformed`; it never
 * throws (D19). A user message left with no content keeps
 * {@link absentAttachmentMarker}, because every provider codec drops an empty
 * message and the user's turn would vanish with it.
 *
 * @param messages - Durable provider history.
 * @param read - Reads one attachment path of the owning chat.
 * @param buildDocument - The block a document becomes; defaults to the sentinel text block.
 * @returns The materialised copy, the side table and the omitted references.
 * @public
 */
export const materializeAttachments = async (
  messages: readonly ProviderMessage[],
  read: (path: string) => Promise<Uint8Array<ArrayBuffer> | undefined>,
  buildDocument: DocumentBlockBuilder = (hash) => ({
    type: 'text',
    text: documentSentinel(hash),
  }),
): Promise<MaterializedAttachments> => {
  const documents = new Map<string, MaterializedDocument>();
  const absent: string[] = [];
  let malformed = 0;
  const readOrAbsent = async (path: string): Promise<Uint8Array<ArrayBuffer> | undefined> => {
    try {
      return await read(path);
    } catch {
      // An unreadable file (EACCES, EIO) is, to this turn, a file that is not here.
      return undefined;
    }
  };
  const materializeBlock = async (block: JsonValue): Promise<JsonValue[]> => {
    if (!isFileRef(block)) {
      return [block];
    }
    const parsed = fileRefBlockSchema.safeParse(block);
    if (!parsed.success) {
      malformed += 1;
      return [];
    }
    const reference = parsed.data;
    const bytes = await readOrAbsent(reference.path);
    if (bytes === undefined) {
      absent.push(reference.path);
      return [];
    }
    const data = encodeBase64(bytes);
    /* The bytes name their type (I1). A row recorded with a declared type the bytes contradict — PNG or WebP
     * stored as `image/jpeg` — is repaired here, on every read, without rewriting the row (I10). */
    const mimeType = sniffAttachmentMediaType(bytes) ?? reference.mimeType;
    if (mimeType.startsWith('image/')) {
      return [{ type: 'image', mimeType, data }];
    }
    const hash = hashOf(reference.path);
    const document: MaterializedDocument = {
      data,
      mediaType: mimeType,
      ...(reference.filename === undefined ? {} : { filename: reference.filename }),
    };
    documents.set(hash, document);
    const built = buildDocument(hash, document, reference);
    return isBlockList(built) ? [...built] : [built];
  };
  const materialized = await Promise.all(
    messages.map(async (message): Promise<ProviderMessage> => {
      /* Any role: an external agent's image is recorded by reference on its own
       * assistant and tool-output rows, and hydration refuses a reference left unread. */
      if (hasStoredScreenshot(message)) {
        return restoreScreenshotImages(message, readOrAbsent, absent);
      }
      if (message.role === 'tool-input' || !Array.isArray(message.content) || !message.content.some(isFileRef)) {
        return message;
      }
      const blocks = await Promise.all(message.content.map(materializeBlock));
      const content = blocks.flat();
      return {
        ...message,
        content: content.length === 0 ? [{ type: 'text', text: absentAttachmentMarker }] : content,
      };
    }),
  );
  return { messages: materialized, documents, absent, malformed };
};

/**
 * Whether a message still carries an unresolved attachment reference.
 *
 * @param message - A provider message.
 * @returns `true` when any content block is a `file-ref`, or a screenshot result names a stored capture.
 * @internal
 */
export const hasFileRef = (message: ProviderMessage): boolean =>
  (Array.isArray(message.content) && message.content.some(isFileRef)) || hasStoredScreenshot(message);

const metadataNumber = (message: ProviderMessage, key: string, fallback = 0): number => {
  const value = message.metadata?.[key];
  return typeof value === 'number' ? value : fallback;
};

/** Convert one pi message to the provider-native A1 log envelope. @public */
export const piMessageToProvider = (message: AgentMessage, identities: MessageIdentities): ProviderMessage => {
  const liveId = message.role === 'assistant' ? liveMessageIdFromDiagnostics(message.diagnostics) : undefined;
  if (liveId) {
    identities.set(message, liveId);
  }
  const id = liveId ?? identities.id(message);
  if (message.role === 'user') {
    return {
      id,
      role: 'user',
      content: toJsonValue(message.content),
      metadata: {
        ...identities.metadata(message),
        timestamp: message.timestamp,
      },
    };
  }
  if (message.role === 'assistant') {
    const content = message.content.map((block) =>
      block.type === 'toolCall'
        ? {
            ...block,
            arguments: normalizeToolInput(block.name, block.arguments) as typeof block.arguments,
          }
        : block,
    );
    const diagnostics = message.diagnostics?.filter(
      (diagnostic) =>
        diagnostic.type !== providerMetadataDiagnosticType && diagnostic.type !== liveMessageIdentityDiagnosticType,
    );
    return {
      id,
      role: 'assistant',
      content: toJsonValue(content),
      metadata: toJsonValue({
        ...providerMetadataFromDiagnostics(message.diagnostics),
        ...identities.metadata(message),
        api: message.api,
        provider: message.provider,
        model: message.model,
        responseModel: message.responseModel,
        responseId: message.responseId,
        diagnostics: diagnostics?.length ? diagnostics : undefined,
        usage: message.usage,
        stopReason: message.stopReason,
        errorMessage: message.errorMessage,
        timestamp: message.timestamp,
      }) as AssistantProviderMessage['metadata'],
    };
  }
  if (message.role !== 'toolResult') {
    throw new TypeError(`Unsupported pi session message role: ${String(message.role)}`);
  }
  const details = message.details as HostToolExecutionDetails | undefined;
  // The provider minted the call's id: it is parsed here, where pi's message becomes Tau's.
  const toolCallId = toolCallIdSchema.parse(message.toolCallId);
  const call = tauCallFacts(toolCallId, message.toolName);
  return {
    id,
    role: 'tool-output',
    toolCallId,
    toolName: message.toolName,
    content: toJsonValue(details?.content ?? message.content),
    isError: message.isError,
    ...(call ? { call: { ...call, status: message.isError ? 'failed' : 'completed' } } : {}),
    metadata: {
      timestamp: message.timestamp,
      ...(details ? { substituted: details.substituted } : {}),
      /* The recalled approval this call used: recorded with its output, so it is spent once (D5). */
      ...(details?.approval ? { approval: { interruptId: details.approval.interruptId } } : {}),
    },
  };
};

/** Build the explicit tool-input row that pi otherwise keeps in an assistant block. @public */
export const toolInputToProvider = (options: {
  readonly id: MessageId;
  readonly toolCallId: ToolCallId;
  readonly toolName: string;
  readonly input: unknown;
}): ToolInputProviderMessage => {
  const call = tauCallFacts(options.toolCallId, options.toolName);
  return {
    id: options.id,
    role: 'tool-input',
    toolCallId: options.toolCallId,
    toolName: options.toolName,
    content: toJsonValue(options.input),
    ...(call ? { call } : {}),
  };
};

/** Rehydrate pi's linear context from the A1 reducer projection. @public */
export function providerMessageToPi(
  message: ToolInputProviderMessage,
  model: Model<Api>,
  identities: MessageIdentities,
): undefined;
export function providerMessageToPi(
  message: Exclude<ProviderMessage, ToolInputProviderMessage>,
  model: Model<Api>,
  identities: MessageIdentities,
): AgentMessage;
export function providerMessageToPi(
  message: ProviderMessage,
  model: Model<Api>,
  identities: MessageIdentities,
): AgentMessage | undefined;
export function providerMessageToPi(
  message: ProviderMessage,
  model: Model<Api>,
  identities: MessageIdentities,
): AgentMessage | undefined {
  if (message.role === 'tool-input') {
    return undefined;
  }
  if (message.role === 'user') {
    const hydrated: AgentMessage = {
      role: 'user',
      content: typeof message.content === 'string' ? message.content : toPiToolContent(message.content),
      timestamp: metadataNumber(message, 'timestamp'),
    };
    identities.set(hydrated, message.id, message.metadata);
    return hydrated;
  }
  if (message.role === 'assistant') {
    const metadata = message.metadata ?? {};
    const api =
      metadata.provider === 'anthropic' && metadata.api === 'openai-completions' && model.provider === 'anthropic'
        ? model.api
        : typeof metadata.api === 'string'
          ? (metadata.api as Api)
          : model.api;
    const hydrated: AssistantMessage = {
      role: 'assistant',
      content: message.content as unknown as AssistantMessage['content'],
      api,
      provider: typeof metadata.provider === 'string' ? metadata.provider : model.provider,
      model: typeof metadata.model === 'string' ? metadata.model : model.id,
      ...(typeof metadata.responseModel === 'string' ? { responseModel: metadata.responseModel } : {}),
      ...(typeof metadata.responseId === 'string' ? { responseId: metadata.responseId } : {}),
      /* Pi-ai puts the level back in front of the reply when the model reads its effort from the transcript. */
      ...(typeof metadata.reasoningLevel === 'string' ? { providerThinkingLevel: metadata.reasoningLevel } : {}),
      ...(Array.isArray(metadata.diagnostics)
        ? {
            diagnostics: metadata.diagnostics as AssistantMessage['diagnostics'],
          }
        : {}),
      usage: isUsage(metadata.usage) ? metadata.usage : zeroUsage,
      stopReason: metadata.stopReason ?? 'stop',
      ...(typeof metadata.errorMessage === 'string' ? { errorMessage: metadata.errorMessage } : {}),
      timestamp: metadataNumber(message, 'timestamp'),
    };
    identities.set(hydrated, message.id, message.metadata);
    return hydrated;
  }
  const hydrated: AgentMessage = {
    role: 'toolResult',
    toolCallId: message.toolCallId,
    toolName: message.toolName,
    content: toPiToolContent(message.content),
    details: {
      content: message.content,
      isError: message.isError,
      substituted: message.metadata?.substituted === true,
    },
    isError: message.isError,
    timestamp: metadataNumber(message, 'timestamp'),
  };
  identities.set(hydrated, message.id, message.metadata);
  return hydrated;
}

const zeroUsage: AssistantMessage['usage'] = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

const isUsage = (value: unknown): value is AssistantMessage['usage'] =>
  typeof value === 'object' && value !== null && 'input' in value && 'output' in value && 'cost' in value;
