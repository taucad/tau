import { z } from 'zod';

/** Path of the spoken-conversation socket; a plain `GET` on it answers {@link ConversationStatus}. */
export const conversationPath = '/v1/voice/conversation';

/** Audio in both directions: mono signed 16-bit little-endian PCM at this rate, in binary frames. */
export const conversationSampleRate = 24_000;

/** Whether the caller can talk now, and for how much longer today. */
export type ConversationStatus = { readonly available: boolean; readonly secondsLeft: number };

/** Longest text of one update: the vendor takes 500 tokens. */
const updateText = z.string().max(1500);
const task = z.string().min(1).max(200).nullable();

/** What a client may say in a text frame. Which model answers, and what it may run, is never the client's to choose. */
export const conversationCommandSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('start'),
    instructions: z.string().min(1).max(20_000),
    history: z
      .array(z.object({ role: z.enum(['user', 'assistant']), text: z.string().min(1).max(4000) }))
      .max(40)
      .default([]),
  }),
  /** Something to know, not to say. */
  z.object({ type: z.literal('note'), task, text: updateText }),
  /** Something to say, in the model's own words. */
  z.object({ type: z.literal('say'), task, text: updateText.min(1) }),
  z.object({ type: z.literal('end') }),
]);

export type ConversationCommand = z.infer<typeof conversationCommandSchema>;
export type ConversationStart = Extract<ConversationCommand, { type: 'start' }>;

/** Why a conversation is over. `limit` is the day's talking time, `credit` the account's Tau credit. */
export type ConversationEnd = 'finished' | 'limit' | 'credit' | 'quiet' | 'expired' | 'refused' | 'failed';

/** What a client reads in a text frame. Speech arrives in binary frames, in order. */
export type ConversationEvent =
  | { readonly type: 'ready'; readonly secondsLeft: number }
  /** A piece of what the person, or the assistant, said. Times are milliseconds since the start. */
  | { readonly type: 'heard' | 'said'; readonly text: string; readonly from: number; readonly to: number }
  /** The voice hands a task over. The words are in what was heard. */
  | { readonly type: 'task'; readonly task: string }
  | { readonly type: 'ended'; readonly reason: ConversationEnd };
