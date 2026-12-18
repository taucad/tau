import type { ModelFamily } from '@taucad/chat';

/*
 * The Cloud chunk's own copy of `@taucad/chat-ui/utils/model-groups` (adaptive app deployment mode gate G1, one-way
 * dependency): the Cloud model selector groups with it, so the chunk shares no module with the route chunks that group
 * models too. Pure and small; `cloud-model-groups.test.ts` holds it equal to the original.
 */

/** Who makes each model family, which is what the row's glyph shows (Kimi is served by Together but made by Moonshot). */
const makers: Readonly<Record<ModelFamily, string>> = {
  claude: 'Anthropic',
  gpt: 'OpenAI',
  gemini: 'Google',
  grok: 'xAI',
  kimi: 'Moonshot AI',
  deepseek: 'DeepSeek',
  glm: 'Z.ai',
  qwen: 'Qwen',
  llama: 'Meta',
  minimax: 'MiniMax',
  tau: 'Tau',
};

/** The heading over models that run on the person's own machine. */
const localGroupName = 'On this computer';

type GroupableModel = {
  readonly id: string;
  readonly providerKind: 'tau-hosted' | 'local' | 'in-browser';
  readonly details: { readonly family: ModelFamily };
};

/**
 * Sections a model list the way multi-model pickers commonly do (approach A of
 * `docs/research/chat-model-list-pinned-blueprint.md`, without its pinned
 * group): one group per maker, in catalog order; then models that run on this
 * computer. Empty groups are dropped.
 *
 * @param models - The models to list, in catalog order.
 * @returns The groups to draw, each with a heading.
 */
export const cloudGroupModels = <T extends GroupableModel>(
  models: readonly T[],
): Array<{ name: string; items: T[] }> => {
  const groups = new Map<string, T[]>();
  const local: T[] = [];
  for (const model of models) {
    if (model.providerKind === 'tau-hosted') {
      const maker = makers[model.details.family];
      groups.set(maker, [...(groups.get(maker) ?? []), model]);
    } else {
      local.push(model);
    }
  }
  return [...[...groups].map(([name, items]) => ({ name, items })), { name: localGroupName, items: local }].filter(
    (group) => group.items.length > 0,
  );
};
