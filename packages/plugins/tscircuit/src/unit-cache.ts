/** The pieces of a render that are built once and used by every later one, each under the digest of all it is built from. */

import { sha256String } from '@taucad/runtime/kernel';

import { StageCache } from '#stage-cache.js';

/** What a unit cache holds: anything whose bytes it can count. */
export type Unit = { readonly byteLength: number };

/** A unit and the key it is held under: equal for equal geometry, whatever render or part asks for it. */
export type Keyed<Value extends Unit> = { readonly key: string; readonly value: Value };

/**
 * A memory of units. A unit is a pure function of its inputs, so one that is held is what building it again would give:
 * which units are held changes how long a render takes and nothing else.
 */
export class UnitCache {
  readonly #environment: string;
  readonly #stages: StageCache<Unit>;

  /**
   * @param environment - What every unit is built with: the versions of the code that builds them.
   * @param budget - The bytes to hold.
   */
  public constructor(environment: string, budget: number) {
    this.#environment = environment;
    this.#stages = new StageCache<Unit>(budget);
  }

  /**
   * A unit, built when it is not held.
   *
   * @param kind - What the unit is.
   * @param inputs - Everything `build` reads, as JSON data.
   * @param build - Builds the unit.
   * @returns The unit and its key.
   */
  public async unit<Value extends Unit>(
    kind: string,
    inputs: unknown,
    build: () => Value | Promise<Value>,
  ): Promise<Keyed<Value>> {
    const key = await this.#keyOf(kind, inputs);
    // A key names its kind, and a kind is built in one place.
    return { key, value: (await this.#stages.reuse(key, async () => build())) as Value };
  }

  /** A unit another request built, or `undefined`: for a caller whose own result is not certain to be that unit. */
  public async held<Value extends Unit>(kind: string, inputs: unknown): Promise<Value | undefined> {
    try {
      return (await this.#stages.get(await this.#keyOf(kind, inputs))) as Value | undefined;
    } catch {
      return undefined;
    }
  }

  async #keyOf(kind: string, inputs: unknown): Promise<string> {
    return `${kind}/${await sha256String(`${this.#environment}\n${JSON.stringify(inputs)}`)}`;
  }
}
