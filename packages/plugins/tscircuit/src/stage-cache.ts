/** Holds computed stages by key, dropping the least recently used ones beyond a byte budget. */

type Entry<Value> = { readonly stage: Promise<Value>; settled?: Value };

/**
 * A memory of a render's costly stages. A stage is kept as the promise that computes it, so concurrent requests share
 * one computation, and one that fails is dropped at once.
 */
export class StageCache<Value extends { readonly byteLength: number }> {
  readonly #budget: number;
  /** In order of use, the oldest first. */
  readonly #entries = new Map<string, Entry<Value>>();

  /** @param budget - The bytes to hold. The latest stage stays even when it alone exceeds them. */
  public constructor(budget: number) {
    this.#budget = budget;
  }

  /** The bytes of the settled stages held. */
  public get byteLength(): number {
    return [...this.#entries.values()].reduce((total, { settled }) => total + (settled?.byteLength ?? 0), 0);
  }

  /** The stage under a key, which becomes the latest used, or `undefined`. */
  public get(key: string): Promise<Value> | undefined {
    const entry = this.#entries.get(key);
    if (entry) {
      this.#entries.delete(key);
      this.#entries.set(key, entry);
    }
    return entry?.stage;
  }

  /** Computes a stage and keeps it under a key, replacing any other. */
  public async set(key: string, compute: () => Promise<Value>): Promise<Value> {
    const entry: Entry<Value> = { stage: compute() };
    this.#entries.delete(key);
    this.#entries.set(key, entry);
    try {
      const value = await entry.stage;
      entry.settled = value;
      this.#evict();
      return value;
    } catch (error) {
      if (this.#entries.get(key) === entry) {
        this.#entries.delete(key);
      }
      throw error;
    }
  }

  /**
   * The stage under a key, computed when none is held. One that another request computes may be cancelled or fail with
   * that request: this one then computes for itself.
   */
  public async reuse(key: string, compute: () => Promise<Value>): Promise<Value> {
    const held = this.get(key);
    if (held) {
      try {
        return await held;
      } catch {
        return this.set(key, compute);
      }
    }
    return this.set(key, compute);
  }

  /** Drops a settled stage, unless another has taken its key. */
  public forget(key: string, value: Value): void {
    if (this.#entries.get(key)?.settled === value) {
      this.#entries.delete(key);
    }
  }

  #evict(): void {
    let held = this.byteLength;
    const latest = [...this.#entries.keys()].at(-1);
    for (const [key, { settled }] of this.#entries) {
      if (held <= this.#budget) {
        return;
      }
      if (key !== latest && settled) {
        this.#entries.delete(key);
        held -= settled.byteLength;
      }
    }
  }
}
