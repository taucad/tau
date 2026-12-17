/**
 * Choose the model the README hero chat is recorded with: the newest Anthropic Opus in Tau's public model catalog,
 * always at medium effort, so a new Opus release needs no edit here.
 */

/** The effort the hero chat always shows. */
export const heroEffort = 'medium';

/** The catalog id of an Opus model, with its version: `anthropic-claude-opus-5.5` is version 5.5. */
const opusIdPattern = /^anthropic-claude-opus-(\d+(?:\.\d+)*)$/u;

/** The hero chat's model, as the agent host and chat record take it. */
export type HeroModel = {
  readonly id: string;
  readonly name: string;
  readonly contextWindow: number;
};

/**
 * Order two dotted version strings numerically, so `5.10` is newer than `5.9` and `5.5` newer than `5`.
 *
 * @returns A negative number when `a` is older, positive when newer, zero when equal.
 */
const compareVersions = (a: string, b: string): number => {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) {
      return difference;
    }
  }
  return 0;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Pick the newest Opus that supports medium effort from the `/v1/models` catalog.
 *
 * @param catalog - The parsed catalog body.
 * @returns The newest Opus model.
 */
export const latestOpus = (catalog: unknown): HeroModel => {
  if (!Array.isArray(catalog)) {
    throw new TypeError('Model catalog is not a list.');
  }
  let best: { model: HeroModel; version: string } | undefined;
  for (const entry of catalog) {
    if (!isRecord(entry) || typeof entry['id'] !== 'string') {
      continue;
    }
    const version = opusIdPattern.exec(entry['id'])?.[1];
    const support = isRecord(entry['support']) ? entry['support'] : {};
    const reasoning = isRecord(support['reasoning']) ? support['reasoning'] : {};
    const levels = Array.isArray(reasoning['levels']) ? reasoning['levels'] : [];
    if (version === undefined || !levels.includes(heroEffort)) {
      continue;
    }
    const details = isRecord(entry['details']) ? entry['details'] : {};
    const model: HeroModel = {
      id: entry['id'],
      name: typeof entry['name'] === 'string' ? entry['name'] : entry['id'],
      contextWindow: typeof details['contextWindow'] === 'number' ? details['contextWindow'] : 200_000,
    };
    if (best === undefined || compareVersions(version, best.version) > 0) {
      best = { model, version };
    }
  }
  if (best === undefined) {
    throw new Error(`The model catalog lists no Opus model with ${heroEffort} effort.`);
  }
  return best.model;
};

/**
 * Fetch Tau's public model catalog and pick the newest Opus from it.
 *
 * @param apiUrl - The API origin, such as `https://api.taucad.dev`.
 * @returns The newest Opus model.
 */
export const fetchLatestOpus = async (apiUrl: string): Promise<HeroModel> => {
  const response = await fetch(`${apiUrl.replace(/\/$/u, '')}/v1/models`, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) {
    throw new Error(`Model catalog answered ${String(response.status)}.`);
  }
  return latestOpus(await response.json());
};
