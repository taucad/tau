import { randomUUID } from 'node:crypto';
import type { VoiceHold, VoiceMinutesService } from '@taucad/api-billing';
import type { UserId } from '@taucad/types/user-id';

/** Seconds of conversation held and charged at a time. The recovery sweep's deadline is set for this length. */
const blockSeconds = 60;
/** Milliseconds before a block runs out at which the next one is held. */
const lead = 10_000;

/** Holds and settles the credit of spoken conversations. Bound only where Tau credits exist. */
export type ConversationCharge = Pick<VoiceMinutesService, 'hold' | 'settle'>;
export const conversationChargeKey = Symbol('conversationCharge');

/** Why there is no credit held for the next block. */
export type UnpaidReason = 'credit' | 'failed';

/**
 * Pays for one conversation from Tau credit, block by block (`VoiceMinutes.tla`).
 *
 * A block is held before it is talked, and charged for the seconds it was talked. The next one is asked for while
 * there is still time left, so speech does not wait for it. Every hold ends in one `settle`, also one that arrives
 * after the conversation is over.
 */
export class ConversationMeter {
  readonly #conversationKey = randomUUID();
  #block = 0;
  #current: VoiceHold | undefined;
  #next: VoiceHold | UnpaidReason | undefined;
  /** When the current block began, in monotonic milliseconds; undefined until the vendor's clock runs. */
  #since: number | undefined;
  #timer: NodeJS.Timeout | undefined;
  #isOver = false;

  public constructor(
    private readonly port: {
      readonly charge: ConversationCharge;
      readonly userId: UserId;
      /** Ends the conversation, which closes this meter. */
      readonly end: (reason: UnpaidReason) => void;
      /** Keeps the process up for work that outlives the conversation, and reports its failure. */
      readonly track: (work: Promise<void>) => void;
      readonly onError: (error: unknown) => void;
    },
  ) {}

  /** Holds the first block. False when the conversation may not start; it has then ended. */
  public async open(): Promise<boolean> {
    const held = this.#hold();
    this.port.track(held);
    await held;
    if (this.#isOver) {
      return false;
    }
    return this.#enter();
  }

  /** The vendor's clock runs from now. */
  public start(): void {
    this.#since = performance.now();
    this.#schedule(this.#since);
  }

  /** Charges what was talked and gives back what was not. Safe to call twice. */
  public close(): void {
    if (this.#isOver) {
      return;
    }
    this.#isOver = true;
    clearTimeout(this.#timer);
    if (this.#current !== undefined) {
      const talked = this.#since === undefined ? undefined : Math.floor((performance.now() - this.#since) / 1000);
      this.#settle(this.#current, talked === undefined ? undefined : Math.min(blockSeconds, Math.max(0, talked)));
    }
    if (typeof this.#next === 'object') {
      this.#settle(this.#next, undefined);
    }
  }

  #schedule(since: number): void {
    const end = since + blockSeconds * 1000;
    this.#timer = setTimeout(
      () => {
        this.port.track(this.#hold());
        this.#timer = setTimeout(
          () => {
            this.#turn(end);
          },
          Math.max(0, end - performance.now()),
        );
      },
      Math.max(0, end - lead - performance.now()),
    );
  }

  /** A block has run out. */
  #turn(end: number): void {
    const done = this.#current;
    if (!this.#enter()) {
      return;
    }
    if (done !== undefined) {
      this.#settle(done, blockSeconds);
    }
    this.#since = end;
    this.#schedule(end);
  }

  /** Moves on to the held block, or ends the conversation. An answer that is still missing counts as a failure. */
  #enter(): boolean {
    const next = this.#next;
    if (typeof next !== 'object') {
      this.port.end(next ?? 'failed');
      return false;
    }
    this.#current = next;
    this.#next = undefined;
    return true;
  }

  async #hold(): Promise<void> {
    this.#block += 1;
    let answer: VoiceHold | UnpaidReason;
    try {
      const held = await this.port.charge.hold({
        authUserId: this.port.userId,
        conversationKey: this.#conversationKey,
        block: this.#block,
        seconds: blockSeconds,
      });
      answer = held === 'unavailable' ? 'failed' : held;
    } catch (error) {
      this.port.onError(error);
      answer = 'failed';
    }
    if (this.#isOver && typeof answer === 'object') {
      this.#settle(answer, undefined);
    } else {
      this.#next = answer;
    }
  }

  #settle(hold: VoiceHold, seconds: number | undefined): void {
    const work = async (): Promise<void> => {
      try {
        await this.port.charge.settle(hold, seconds);
      } catch (error) {
        this.port.onError(error);
        // Talk that cannot be charged stops here, so a failing ledger loses blocks at hand and no more.
        if (!this.#isOver) {
          this.port.end('failed');
        }
      }
    };
    this.port.track(work());
  }
}
