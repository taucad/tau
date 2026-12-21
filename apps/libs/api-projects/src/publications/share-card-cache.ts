import { Injectable, ServiceUnavailableException } from '@nestjs/common';

type Card = Uint8Array<ArrayBuffer>;

const maxCards = 32;
const maxRendering = 2;
const maxWaiting = 16;

/**
 * The link preview cards this process rendered last. A chat app asks for the same card many times in a burst, so
 * requests for one card share its render; renders of different cards run two at a time.
 *
 * It holds pictures, never permission: the caller authorizes every request before it asks for a card.
 */
// oxlint-disable-next-line eslint/new-cap -- Nest's Injectable decorator is a function by contract.
@Injectable()
export class ShareCardCache {
  /** Least recently used first. */
  private readonly cards = new Map<string, Card>();
  private readonly rendering = new Map<string, Promise<Card>>();
  private readonly waiting: Array<() => void> = [];
  private running = 0;

  /**
   * One card, rendered when it is not held.
   *
   * @param key - What the card is made from: its layout version and its picture's storage key.
   * @param render - Makes the card.
   * @returns The card's JPEG bytes.
   * @throws ServiceUnavailableException When too many other cards are already waiting.
   */
  public async get(key: string, render: () => Promise<Card>): Promise<Card> {
    const held = this.cards.get(key);
    if (held !== undefined) {
      this.cards.delete(key);
      this.cards.set(key, held);
      return held;
    }

    const shared = this.rendering.get(key);
    if (shared !== undefined) {
      return shared;
    }

    const started = this.renderInTurn(key, render);
    this.rendering.set(key, started);
    try {
      return await started;
    } finally {
      this.rendering.delete(key);
    }
  }

  private async renderInTurn(key: string, render: () => Promise<Card>): Promise<Card> {
    if (this.running < maxRendering) {
      this.running += 1;
    } else {
      if (this.waiting.length >= maxWaiting) {
        throw new ServiceUnavailableException('Too many link previews are being drawn');
      }
      /* The render that ends hands its place over, so `running` does not change. */
      await new Promise<void>((resolve) => {
        this.waiting.push(resolve);
      });
    }

    try {
      const card = await render();
      this.cards.set(key, card);
      const [oldest] = this.cards.keys();
      if (this.cards.size > maxCards && oldest !== undefined) {
        this.cards.delete(oldest);
      }
      return card;
    } finally {
      const next = this.waiting.shift();
      if (next === undefined) {
        this.running -= 1;
      } else {
        next();
      }
    }
  }
}
