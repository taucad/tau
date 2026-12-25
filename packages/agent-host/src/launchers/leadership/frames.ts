/**
 * The cross-tab leadership frame (W6 RH-R7, guide question `envelope-names`). Every build must read every other
 * build's frame, so the envelope is loose (unknown fields pass) and `kind` is an open string: a kind this build does
 * not know is ignored, never a parse failure. The bodies are parsed here, at the adapter only (EQ5).
 */

import { z } from 'zod';

import { commandAnswerSchema } from '#wire/commands.schema.js';
import { agentWorkerIdSchema, commandIdSchema } from '#wire/ids.js';
import type { AgentWorkerId, CommandId } from '#wire/ids.js';
import { readStored } from '@taucad/ids';
import { chatIdSchema } from '@taucad/project-core/chat-id';
import type { CommandAnswer, HostCommand } from '#wire/commands.schema.js';
import { sourceLiveEventSchema, readAnswerSchema, readRequestSchema } from '#wire/frames.schema.js';
import type { SourceLiveEvent } from '#waist/ports.js';
import type { ReadAnswer, ReadRequest } from '#wire/frames.schema.js';
import type { ChatId } from '@taucad/project-core/chat-id';
import { storedCommandIdSchema } from '#wire/stored-ids.js';

/** The envelope every build reads. @internal */
export const leadershipFrameSchema = z.looseObject({
  /** W4's agent protocol version, the number the rpc hello carries as `wire`. */
  wire: z.number().int().positive(),
  /** The composition root's build identity, compared only for equality (W4 T5). */
  build: z.string().min(1),
  kind: z.string().min(1),
  chatId: chatIdSchema,
  /** The worker's `tabId` (RH-R5). */
  sender: agentWorkerIdSchema,
  /** The sender's integer term epoch (D5); for `cmd` and `es`, the epoch the frame addresses. */
  epoch: z.number().int().nonnegative(),
  body: z.unknown(),
});

/** One envelope. @internal */
export type LeadershipFrame = z.infer<typeof leadershipFrameSchema>;

const corr = z.string().min(1);

/** The bodies this build reads, by kind. */
const bodies = {
  hb: z.looseObject({ state: z.enum(['leading', 'released']) }),
  /* The command is the holder's own to read: an unreadable one is answered `COMMAND_UNREADABLE` (SC-R4). */
  cmd: z.looseObject({ corr, commandId: commandIdSchema, type: z.string().min(1), payload: z.unknown() }),
  ans: z.looseObject({ to: agentWorkerIdSchema, corr, answer: commandAnswerSchema }),
  es: z.looseObject({ corr, request: readRequestSchema }),
  en: z.looseObject({ to: agentWorkerIdSchema, corr, answer: readAnswerSchema }),
  live: z.looseObject({ event: sourceLiveEventSchema }),
  /* A relaying worker's ask for the holder's tail (chat reconnect D7), answered by `lt` to its sender. */
  ls: z.looseObject({ corr }),
  /* Only `to` is read before the frame is known to be this worker's: another worker's tail is not parsed. */
  ltTo: z.looseObject({ to: agentWorkerIdSchema }),
  lt: z.looseObject({
    to: agentWorkerIdSchema,
    corr,
    events: z.array(sourceLiveEventSchema),
    withheldInputs: z.array(z.string()),
  }),
} as const;

/** A frame this build understood, or why it did not. @internal */
export type LeadershipMessage =
  | Readonly<{ kind: 'hb'; sender: AgentWorkerId; epoch: number; state: 'leading' | 'released'; foreign: boolean }>
  | Readonly<{ kind: 'cmd'; sender: AgentWorkerId; epoch: number; corr: string; command: HostCommand; foreign: false }>
  /**
   * Another build's command (I32): read only for its return address and its key as that build wrote it, which may be
   * an id this build no longer reads (a `req_` key from before run and command ids had their own kinds). It is
   * refused `LEADER_VERSION_MISMATCH`, never run, so the sending tab holds the send rather than giving it up. `key` is
   * that command's `commandId`, unparsed, and absent when it sent none: the refusal then goes by its `corr` alone.
   */
  | Readonly<{ kind: 'cmd'; sender: AgentWorkerId; epoch: number; corr: string; key?: string; foreign: true }>
  | Readonly<{
      kind: 'ans';
      sender: AgentWorkerId;
      epoch: number;
      to: AgentWorkerId;
      corr: string;
      answer: CommandAnswer;
    }>
  | Readonly<{ kind: 'es'; sender: AgentWorkerId; epoch: number; corr: string; request: ReadRequest; foreign: boolean }>
  | Readonly<{ kind: 'en'; sender: AgentWorkerId; epoch: number; to: AgentWorkerId; corr: string; answer: ReadAnswer }>
  /** A live delta of the holder's run, for this worker's subscribers (SC-R15). */
  | Readonly<{ kind: 'live'; sender: AgentWorkerId; epoch: number; event: SourceLiveEvent }>
  /** A relaying worker of this build asks the holder for its live tail (D7). */
  | Readonly<{ kind: 'ls'; sender: AgentWorkerId; epoch: number; corr: string }>
  /**
   * The holder's answer to this worker's `ls`, posted behind every live frame it had buffered: its tail, and the tool
   * calls whose input deltas a subscriber served from it is not sent (D7).
   */
  | Readonly<{
      kind: 'lt';
      sender: AgentWorkerId;
      epoch: number;
      corr: string;
      events: readonly SourceLiveEvent[];
      withheldInputs: readonly string[];
    }>
  /** A `cmd` whose body this build cannot read: still answered (I15), with its return address and its key if it has them. */
  | Readonly<{ kind: 'unreadable'; sender: AgentWorkerId; epoch: number; corr?: string; commandId?: CommandId }>;

/**
 * Parse one frame for a chat, as this build reads it.
 *
 * @param value - The raw `BroadcastChannel` data.
 * @param self - This worker's identity: its chat, sender, wire and build.
 * @returns The message, or `undefined` for another chat, this sender, a kind this build does not know, or a frame
 *   whose envelope does not parse.
 * @internal
 */
export const parseLeadershipFrame = (
  value: unknown,
  self: Readonly<{ chatId: ChatId; sender: AgentWorkerId; wire: number; build: string }>,
): LeadershipMessage | undefined => {
  const envelope = leadershipFrameSchema.safeParse(value).data;
  if (envelope === undefined || envelope.chatId !== self.chatId || envelope.sender === self.sender) {
    return undefined;
  }
  const { sender, epoch } = envelope;
  /* I32: another build's frame is read only for its return address and its heartbeat. */
  const foreign = envelope.wire !== self.wire || envelope.build !== self.build;
  switch (envelope.kind) {
    case 'hb': {
      const body = bodies.hb.safeParse(envelope.body).data;
      return body === undefined ? undefined : { kind: 'hb', sender, epoch, state: body.state, foreign };
    }
    case 'cmd': {
      /* I32: another build's command is only refused, so it is read for its return address and its key as sent. */
      const body = foreign ? undefined : bodies.cmd.safeParse(envelope.body).data;
      if (body === undefined) {
        const loose = z.looseObject({ corr: corr.optional() }).safeParse(envelope.body).data;
        if (foreign && loose?.corr !== undefined) {
          const key = readStored(storedCommandIdSchema, loose['commandId']);
          return { kind: 'cmd', sender, epoch, corr: loose.corr, ...(key === undefined ? {} : { key }), foreign };
        }
        const commandId = readStored(commandIdSchema, loose?.['commandId']);
        return {
          kind: 'unreadable',
          sender,
          epoch,
          ...(loose?.corr === undefined ? {} : { corr: loose.corr }),
          ...(commandId === undefined ? {} : { commandId }),
        };
      }
      return {
        kind: 'cmd',
        sender,
        epoch,
        corr: body.corr,
        // The holder's command owner parses the payload strictly (SC-R4); the frame carries it as sent.
        // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- the owner's strict parse is the check.
        command: { type: body.type, commandId: body.commandId, payload: body.payload } as HostCommand,
        foreign: false,
      };
    }
    case 'ans': {
      const body = bodies.ans.safeParse(envelope.body).data;
      return body === undefined || body.to !== self.sender
        ? undefined
        : { kind: 'ans', sender, epoch, to: body.to, corr: body.corr, answer: body.answer };
    }
    case 'es': {
      const body = bodies.es.safeParse(envelope.body).data;
      return body === undefined
        ? undefined
        : { kind: 'es', sender, epoch, corr: body.corr, request: body.request, foreign };
    }
    case 'en':
    case 'ef': {
      const body = bodies.en.safeParse(envelope.body).data;
      return body === undefined || body.to !== self.sender
        ? undefined
        : { kind: 'en', sender, epoch, to: body.to, corr: body.corr, answer: body.answer };
    }
    case 'live': {
      const body = foreign ? undefined : bodies.live.safeParse(envelope.body).data;
      // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- the wire schema is the live event's.
      return body === undefined ? undefined : { kind: 'live', sender, epoch, event: body.event as SourceLiveEvent };
    }
    /* I32: another build's ask and tail are not read, as its live frames are not. */
    case 'ls': {
      const body = foreign ? undefined : bodies.ls.safeParse(envelope.body).data;
      return body === undefined ? undefined : { kind: 'ls', sender, epoch, corr: body.corr };
    }
    case 'lt': {
      const addressed = foreign ? undefined : bodies.ltTo.safeParse(envelope.body).data;
      const body = addressed?.to === self.sender ? bodies.lt.safeParse(envelope.body).data : undefined;
      return body === undefined
        ? undefined
        : {
            kind: 'lt',
            sender,
            epoch,
            corr: body.corr,
            // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- the wire schema is the live event's.
            events: body.events as readonly SourceLiveEvent[],
            withheldInputs: body.withheldInputs,
          };
    }
    default: {
      return undefined;
    }
  }
};
