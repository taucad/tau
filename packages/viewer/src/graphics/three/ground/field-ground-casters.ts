/**
 * When the ground shadow traces its fields. A field's caster depends on its solid alone, so it is traced once per
 * {@link FieldGroundCaster.revision}, never for a camera move. A revision that is still changing (a parameter drag, a
 * playing clock) is not traced: the shadow keeps its last bake until the revision holds for one frame, then traces it,
 * so it settles on the state the drag stopped at.
 *
 * @module
 */

import type { FieldGroundCaster, GroundCaster } from '#graphics/three/ground/ground-caster.js';

type Entry = {
  readonly source: FieldGroundCaster;
  /** The revision the last frame saw. */
  seen: number | undefined;
  /** The revision of the trace in flight or of `caster`. */
  requested: number | undefined;
  /** Whether {@link Entry.caster} holds a finished trace. */
  traced: boolean;
  inFlight: boolean;
  caster: GroundCaster | undefined;
  /** The trace in flight, kept so it is never fired and forgotten. */
  landing: Promise<void> | undefined;
};

/**
 * The fields of one ground shadow and their latest casters.
 *
 * @public
 */
export class FieldGroundCasters {
  #entries: Entry[] = [];
  #epoch = 0;
  #changed = false;
  #traces = 0;

  /** Replace the fields, dropping every caster and every trace in flight. */
  public reset(sources: readonly FieldGroundCaster[]): void {
    this.#epoch += 1;
    this.#changed = sources.length > 0;
    this.#entries = sources.map((source) => ({
      source,
      seen: undefined,
      requested: undefined,
      traced: false,
      inFlight: false,
      caster: undefined,
      landing: undefined,
    }));
  }

  /** Whether any field casts. */
  public get size(): number {
    return this.#entries.length;
  }

  /** The fields themselves, in field order. */
  public sources(): FieldGroundCaster[] {
    return this.#entries.map(({ source }) => source);
  }

  /** Traces started since the casters were created. Diagnostics and tests. */
  public get traces(): number {
    return this.#traces;
  }

  /**
   * Once per frame: trace each field whose revision held since the last frame and differs from its caster's.
   *
   * @param trace - Starts one field's trace.
   * @param onSettled - Called when a trace finishes, so the frame loop can bake it.
   * @returns Whether a revision changed this frame, so another frame must come to see it hold.
   */
  public update(
    trace: (source: FieldGroundCaster) => Promise<GroundCaster | undefined>,
    onSettled: () => void,
  ): boolean {
    let isChanging = false;
    for (const entry of this.#entries) {
      const revision = entry.source.revision();
      if (revision !== entry.seen) {
        entry.seen = revision;
        isChanging ||= revision !== entry.requested;
        continue;
      }
      if (entry.inFlight || revision === entry.requested) {
        continue;
      }
      entry.inFlight = true;
      entry.requested = revision;
      this.#traces += 1;
      entry.landing = this.#land(entry, trace, onSettled);
    }
    return isChanging;
  }

  /** Whether every field has a finished trace. */
  public get isReady(): boolean {
    return this.#entries.every((entry) => entry.traced);
  }

  /**
   * Whether a caster changed since the last call, when every field has one; clears the flag.
   *
   * @returns Whether the shadow needs a new bake.
   */
  public takeChange(): boolean {
    if (!this.#changed || !this.isReady) {
      return false;
    }
    this.#changed = false;
    return true;
  }

  /** The finished casters, in field order, without the fields that meet no ray. */
  public casters(): GroundCaster[] {
    return this.#entries.flatMap((entry) => (entry.caster === undefined ? [] : [entry.caster]));
  }

  /** Await one field's trace and keep its caster, unless the fields were replaced meanwhile. */
  async #land(
    entry: Entry,
    trace: (source: FieldGroundCaster) => Promise<GroundCaster | undefined>,
    onSettled: () => void,
  ): Promise<void> {
    const epoch = this.#epoch;
    let caster: GroundCaster | undefined;
    try {
      caster = await trace(entry.source);
    } catch {
      // A trace that failed casts nothing until the field changes again.
      caster = undefined;
    }
    if (epoch !== this.#epoch) {
      return;
    }
    entry.inFlight = false;
    entry.traced = true;
    entry.caster = caster;
    entry.landing = undefined;
    this.#changed = true;
    onSettled();
  }
}
