/* eslint-disable @typescript-eslint/naming-convention -- the vendor's field names */
import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Environment } from '@taucad/api-core';
import { ShutdownService } from '@taucad/api-lifecycle/shutdown';
import type { UserId } from '@taucad/types/user-id';
import { WebSocket } from 'ws';
import type { RawData } from 'ws';
import { z } from 'zod';
import { ConversationAllowance } from '#api/voice/conversation-allowance.service.js';
import { conversationChargeKey, ConversationMeter } from '#api/voice/conversation-meter.js';
import type { ConversationCharge } from '#api/voice/conversation-meter.js';
import { conversationCommandSchema, conversationSampleRate } from '#api/voice/conversation.types.js';
import type {
  ConversationCommand,
  ConversationEnd,
  ConversationEvent,
  ConversationStart,
} from '#api/voice/conversation.types.js';

/** Listens while it speaks, and hands work to the client instead of running a model of its own. */
const conversationModel = 'gpt-live-1.2';
const conversationVoice = 'marin';

/** Seconds counted at a time, each before it is used. */
const spendStep = 15;
/** Milliseconds a conversation stays open with nobody saying anything: silence costs as much as speech. */
const quietLimit = 120_000;
/** Milliseconds a client has to send `start`, and the vendor to answer it. */
const startLimit = 10_000;
/** Milliseconds the vendor has to confirm the end before its socket is cut. */
const closeLimit = 5000;
/** Bytes that may wait for a slow client: about 40 seconds of speech. */
const backlogLimit = 2_000_000;

/** Opens the vendor's socket. Replaced in tests. */
export type ConversationDial = (headers: Record<string, string>) => WebSocket;
export const conversationDialKey = Symbol('conversationDial');
export const dialOpenAi: ConversationDial = (headers) =>
  new WebSocket('wss://api.openai.com/v1/live/sessions', { headers, handshakeTimeout: startLimit });

const transcript = { delta: z.string(), start_ms: z.number(), end_ms: z.number() };
/** The vendor's events that matter here. The rest are read past. */
const vendorEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('session.started') }),
  z.object({ type: z.literal('session.output_audio.delta'), delta: z.string() }),
  z.object({ type: z.literal('session.input_transcript.delta'), ...transcript }),
  z.object({ type: z.literal('session.output_transcript.delta'), ...transcript }),
  z.object({ type: z.literal('session.delegation.created'), delegation: z.object({ id: z.string() }) }),
  z.object({
    type: z.literal('session.closed'),
    reason: z.string(),
    usage: z.object({ seconds: z.number() }).optional(),
  }),
  z.object({
    type: z.literal('error'),
    error: z.object({ code: z.string().nullish(), message: z.string().nullish() }),
  }),
]);

/** What the vendor's reasons mean to a client. The others are faults. */
const endings: Partial<Record<string, ConversationEnd>> = { expired: 'expired', content: 'refused' };

const parse = <T>(schema: z.ZodType<T>, raw: string): T | undefined => {
  try {
    return schema.safeParse(JSON.parse(raw)).data;
  } catch {
    return undefined;
  }
};

const read = (raw: RawData, encoding: 'utf8' | 'base64'): string =>
  (Array.isArray(raw) ? Buffer.concat(raw) : Buffer.isBuffer(raw) ? raw : Buffer.from(raw)).toString(encoding);

/**
 * Carries one spoken conversation between a client and the voice model.
 *
 * The client never sees the credential or the vendor's protocol, and cannot widen what the session may do: the model,
 * the voice and who does the work are set here. The voice model only talks. Work it hands over goes back to the client
 * as a `task`, and the client's own assistant does it through the funded gateway.
 */
@Injectable()
export class ConversationService {
  private readonly logger = new Logger(ConversationService.name);

  public constructor(
    private readonly config: ConfigService<Environment, true>,
    private readonly allowance: ConversationAllowance,
    @Inject(conversationDialKey) private readonly dial: ConversationDial,
    /** Absent where there are no Tau credits: a self-hosted API pays with its own key. */
    // oxlint-disable-next-line new-cap -- NestJS parameter decorators are invoked without new
    @Optional() @Inject(conversationChargeKey) private readonly charge?: ConversationCharge,
    // oxlint-disable-next-line new-cap -- NestJS parameter decorators are invoked without new
    @Optional() private readonly shutdown: ShutdownService = new ShutdownService(),
  ) {}

  /** Takes over an authenticated socket until the conversation ends. */
  public carry(client: WebSocket, userId: UserId): void {
    let vendor: WebSocket | undefined;
    let hasStarted = false;
    let isLive = false;
    let isOver = false;
    let left = 0;
    let quiet: NodeJS.Timeout | undefined;
    let meter: NodeJS.Timeout | undefined;

    const credit =
      this.charge === undefined
        ? undefined
        : new ConversationMeter({
            charge: this.charge,
            userId,
            end: (reason) => {
              end(reason);
            },
            track: (work) => {
              this.shutdown.track(work);
            },
            onError: (error) => {
              this.logger.error(`Conversation credit failed: ${String(error)}`);
            },
          });

    const tell = (event: ConversationEvent): void => {
      client.send(JSON.stringify(event));
    };
    const ask = (command: Record<string, unknown>): void => {
      if (vendor?.readyState === WebSocket.OPEN) {
        vendor.send(JSON.stringify(command));
      }
    };
    /** The one way out. The vendor is told to stop first, because its clock is what costs. */
    const end = (reason: ConversationEnd): void => {
      if (isOver) {
        return;
      }
      isOver = true;
      clearTimeout(starting);
      clearTimeout(quiet);
      clearInterval(meter);
      credit?.close();
      const closing = vendor;
      if (closing?.readyState === WebSocket.OPEN) {
        ask({ type: 'session.close' });
        setTimeout(() => {
          closing.terminate();
        }, closeLimit).unref();
      } else {
        closing?.terminate();
      }
      if (client.readyState === WebSocket.OPEN) {
        tell({ type: 'ended', reason });
        client.close(1000, reason);
      }
    };
    const starting = setTimeout(() => {
      end('failed');
    }, startLimit * 2);
    const stir = (): void => {
      clearTimeout(quiet);
      quiet = setTimeout(() => {
        end('quiet');
      }, quietLimit);
    };
    const spend = async (): Promise<boolean> => {
      try {
        const rest = await this.allowance.spend(userId, spendStep);
        left = rest ?? 0;
        if (rest === undefined) {
          end('limit');
        }
        return rest !== undefined;
      } catch (error) {
        // Without the count there is no bound on the cost.
        this.logger.error(`Conversation allowance could not be counted: ${String(error)}`);
        end('failed');
        return false;
      }
    };

    const hear = (raw: string): void => {
      const event = parse(vendorEventSchema, raw);
      if (event?.type === 'session.closed') {
        this.logger.log(`Conversation ended (${event.reason}) after ${event.usage?.seconds ?? 'unknown'} s`);
        end(endings[event.reason] ?? 'failed');
        vendor?.close();
        return;
      }
      if (event === undefined || isOver) {
        return;
      }
      switch (event.type) {
        case 'session.started': {
          clearTimeout(starting);
          isLive = true;
          credit?.start();
          meter = setInterval(spend, spendStep * 1000);
          stir();
          tell({ type: 'ready', secondsLeft: left });
          break;
        }
        case 'session.output_audio.delta': {
          if (client.bufferedAmount > backlogLimit) {
            end('failed');
            break;
          }
          client.send(Buffer.from(event.delta, 'base64'));
          break;
        }
        case 'session.input_transcript.delta': {
          stir();
          tell({ type: 'heard', text: event.delta, from: event.start_ms, to: event.end_ms });
          break;
        }
        case 'session.output_transcript.delta': {
          stir();
          tell({ type: 'said', text: event.delta, from: event.start_ms, to: event.end_ms });
          break;
        }
        case 'session.delegation.created': {
          stir();
          tell({ type: 'task', task: event.delegation.id });
          break;
        }
        case 'error': {
          // One refused command does not end a session; the vendor closes it when it must.
          this.logger.warn(`Conversation error: ${JSON.stringify(event.error)}`);
          if (!isLive) {
            end('failed');
          }
          break;
        }
      }
    };

    const open = async (start: ConversationStart): Promise<void> => {
      if (!(await spend()) || isOver || (credit !== undefined && !(await credit.open()))) {
        return;
      }
      const socket = this.dial({
        authorization: `Bearer ${this.config.get('OPENAI_API_KEY', { infer: true }) ?? ''}`,
        'openai-safety-identifier': createHash('sha256').update(userId).digest('hex'),
      });
      vendor = socket;
      socket.on('error', (error) => {
        this.logger.warn(`Conversation upstream failed: ${error.message}`);
        end('failed');
      });
      socket.on('close', () => {
        end('failed');
      });
      socket.on('message', (raw) => {
        hear(read(raw, 'utf8'));
      });
      socket.on('open', () => {
        ask({ type: 'session.start', session: this.session(start) });
      });
    };

    const obey = (command: ConversationCommand): void => {
      switch (command.type) {
        case 'start': {
          if (hasStarted) {
            end('failed');
            break;
          }
          hasStarted = true;
          void open(command);
          break;
        }
        case 'note':
        case 'say': {
          if (isLive) {
            stir();
            const type = command.type === 'say' ? 'session.commentary.append' : 'session.thinking.append';
            ask({ type, delegation_id: command.task, content: command.text });
          }
          break;
        }
        case 'end': {
          end('finished');
          break;
        }
      }
    };

    client.on('close', () => {
      end('finished');
    });
    client.on('message', (raw, isBinary) => {
      if (isOver) {
        return;
      }
      if (isBinary) {
        const audio = read(raw, 'base64');
        if (isLive && audio !== '') {
          ask({ type: 'session.input_audio.append', audio });
        }
        return;
      }
      const command = parse(conversationCommandSchema, read(raw, 'utf8'));
      if (command === undefined) {
        end('failed');
      } else {
        obey(command);
      }
    });
  }

  private session(start: ConversationStart): Record<string, unknown> {
    return {
      model: conversationModel,
      instructions: start.instructions,
      input: start.history.map(({ role, text }) => ({
        type: 'message',
        role,
        content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }],
      })),
      audio: {
        format: { type: 'audio/pcm', rate: conversationSampleRate },
        output: { voice: conversationVoice },
      },
      delegation: { type: 'client' },
      store: false,
    };
  }
}
