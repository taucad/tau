import { describe, expect, it, vi } from 'vitest';
import { modelSupportsInput } from '@taucad/chat';
import { toolName } from '@taucad/chat/constants';
import type { ConfigService } from '@nestjs/config';
import { assertSingleDefaultModel, isModelListEntryEnabled, modelList } from '#models/model.constants.js';
import { ModelService } from '#models/model.service.js';
import { gatewayModelRoutes } from '#providers/provider-gateway.js';
import { ProviderService } from '#providers/provider.service.js';
import type { Environment } from '@taucad/api-core';
import { modelRouteIdSchema } from '@taucad/project-core/model-route-id';
import { exampleId } from '@taucad/ids/testing';

const maxEffectiveContextWindow = 200_000;

const cappedModelIds = [
  'anthropic-claude-fable-5.2',
  'anthropic-claude-fable-5.1',
  'anthropic-claude-fable-5',
  'anthropic-claude-opus-5.6',
  'anthropic-claude-opus-5.5',
  'anthropic-claude-opus-5',
  'anthropic-claude-opus-4.8',
  'anthropic-claude-sonnet-5.6',
  'anthropic-claude-sonnet-5.5',
  'anthropic-claude-sonnet-5',
  'openai-gpt-6.1-terra',
  'openai-gpt-6.3-astra',
  'openai-gpt-6.2-astra',
  'openai-gpt-6.2-sol',
  'openai-gpt-6-luna',
  'google-gemini-4-neon',
  'google-gemini-4-argon',
  'google-gemini-4-carbon',
  'google-gemini-helium',
  'google-gemini-4-hydrogen',
  'together-kimi-k3.1-pro',
  'together-glm-5.3',
  'together-glm-5.3-flash',
  'together-minimax-m3.1-flash',
  'together-deepseek-v4-pro',
  'morph-deepseek-v4.1-flash',
  'xai-grok-4.7',
  'xai-grok-4.6',
  'moonshot-kimi-k3',
] as const;

/** Every model Tau sends a PDF to. Vertex rows are included because the gateway rewrites their completions file part into an image_url PDF data URI. */
const pdfInputModelIds = [
  'anthropic-claude-fable-5.2',
  'anthropic-claude-fable-5.1',
  'anthropic-claude-fable-5',
  'anthropic-claude-opus-5.6',
  'anthropic-claude-opus-5.5',
  'anthropic-claude-opus-5',
  'anthropic-claude-opus-4.8',
  'anthropic-claude-sonnet-5.6',
  'anthropic-claude-sonnet-5.5',
  'anthropic-claude-sonnet-5',
  'anthropic-claude-sonnet-4.6',
  'anthropic-claude-haiku-5.5',
  'openai-gpt-6.1-terra',
  'openai-gpt-6.3-astra',
  'openai-gpt-6.2-astra',
  'openai-gpt-6.2-sol',
  'openai-gpt-6-luna',
  'google-gemini-4-neon',
  'google-gemini-4-argon',
  'google-gemini-4-carbon',
  'google-gemini-helium',
  'google-gemini-4-hydrogen',
];

const getCloudCatalogEntries = () => Object.values(modelList).flatMap((modelsBySlug) => Object.values(modelsBySlug));

const createModelService = () => {
  const providerService = {} satisfies Partial<ProviderService>;
  const configService = {
    get: vi.fn((key: string) => {
      if (key === 'OLLAMA_ENABLED' || key === 'TAU_CLOUD_ENABLED') {
        return false;
      }
      if (key === 'GOOGLE_VERTEX_AI_CREDENTIALS') {
        // eslint-disable-next-line @typescript-eslint/naming-convention -- Google service-account wire keys
        return { client_email: 'test@example.com', private_key: 'test-key', project_id: 'test-project' };
      }
      return 'test-key';
    }),
  } satisfies Pick<ConfigService<Environment>, 'get'>;

  return new ModelService(
    providerService as unknown as ProviderService,
    configService as unknown as ConfigService<Environment>,
  );
};

describe('modelList', () => {
  it('should name Opus 5.6 as the single enabled default model', () => {
    const defaults = getCloudCatalogEntries().filter((model) => model.default === true);
    expect(defaults.map((model) => model.id)).toEqual(['anthropic-claude-opus-5.6']);
    expect(isModelListEntryEnabled(defaults[0]!)).toBe(true);
  });

  it('marks every cloud catalog entry as explicitly Tau-hosted', () => {
    for (const model of getCloudCatalogEntries()) {
      expect(model.providerKind, model.id).toBe('tau-hosted');
    }
  });

  it('caps every cloud catalog effective context window at 200K tokens', () => {
    for (const model of getCloudCatalogEntries()) {
      expect(model.details.contextWindow, model.id).toBeLessThanOrEqual(maxEffectiveContextWindow);
    }
  });

  it('declares input and output modalities for every cloud catalog entry', () => {
    for (const model of getCloudCatalogEntries()) {
      expect(model.support?.modalities?.input.length, model.id).toBeGreaterThan(0);
      expect(model.support?.modalities?.output.length, model.id).toBeGreaterThan(0);
    }
  });

  describe('reasoning levels', () => {
    /** The effort a row sends by default, in the shared vocabulary, per the codec that forwards it. */
    const forwardedDefault = (model: ReturnType<typeof getCloudCatalogEntries>[number]): string | undefined => {
      const { configuration } = model;
      switch (model.provider.id) {
        case 'anthropic': {
          return configuration.thinking?.type === 'adaptive' ? configuration.outputConfig?.effort : undefined;
        }
        case 'vertexai': {
          return configuration.thinkingLevel?.toLowerCase();
        }
        case 'openai':
        case 'xai': {
          return configuration.reasoning?.effort;
        }
        default: {
          // The completions codec forwards no effort for any other provider.
          return undefined;
        }
      }
    };

    it('should offer levels on exactly the rows whose codec forwards an effort', () => {
      for (const model of getCloudCatalogEntries()) {
        expect(model.support?.reasoning !== undefined, model.id).toBe(forwardedDefault(model) !== undefined);
      }
    });

    it('should include every row default in its own levels, sent at medium', () => {
      for (const model of getCloudCatalogEntries()) {
        const levels: readonly string[] | undefined = model.support?.reasoning?.levels;
        if (levels !== undefined) {
          expect(levels, model.id).toContain(forwardedDefault(model));
          expect(forwardedDefault(model), model.id).toBe('medium');
        }
      }
    });

    it('should declare transcript effort on exactly the models whose provider accepted the form (U14, per model)', () => {
      /* Probed through the gateway on 2026-11-10: the other Anthropic and OpenAI rows answer 400, both Grok rows 422. */
      expect(
        getCloudCatalogEntries()
          .filter((model) => model.support?.reasoning?.effortInTranscript === true)
          .map((model) => model.id),
      ).toEqual([
        'anthropic-claude-fable-5.2',
        'anthropic-claude-fable-5.1',
        'anthropic-claude-opus-5.6',
        'anthropic-claude-opus-5.5',
        'anthropic-claude-opus-5',
        'anthropic-claude-sonnet-5.6',
        'anthropic-claude-sonnet-5.5',
        'anthropic-claude-haiku-5.5',
        'openai-gpt-6.1-terra',
        'openai-gpt-6.3-astra',
        'openai-gpt-6.2-astra',
        'openai-gpt-6.2-sol',
        'openai-gpt-6-luna',
      ]);
    });

    it('should declare the replay binding control on every Anthropic row that thinks, and on no other', () => {
      for (const model of getCloudCatalogEntries()) {
        expect(model.support?.reasoning?.replayBinding === true, model.id).toBe(
          model.provider.id === 'anthropic' && model.configuration.thinking !== undefined,
        );
      }
    });

    it('should only offer xhigh and max on models that accept them', () => {
      const extraHigh = getCloudCatalogEntries()
        .filter((model) => model.support?.reasoning?.levels.includes('xhigh'))
        .map((model) => model.id);
      expect(extraHigh).toEqual([
        'anthropic-claude-fable-5.2',
        'anthropic-claude-fable-5.1',
        'anthropic-claude-fable-5',
        'anthropic-claude-opus-5.6',
        'anthropic-claude-opus-5.5',
        'anthropic-claude-opus-5',
        'anthropic-claude-opus-4.8',
        'anthropic-claude-sonnet-5.6',
        'anthropic-claude-sonnet-5.5',
        'openai-gpt-6.1-terra',
        'openai-gpt-6.3-astra',
        'openai-gpt-6.2-astra',
        'openai-gpt-6.2-sol',
        'google-gemini-4-neon',
        'google-gemini-helium',
        'google-gemini-4-hydrogen',
      ]);
      expect(
        getCloudCatalogEntries()
          .filter((model) => model.support?.reasoning?.levels.includes('max'))
          .map((model) => model.id),
      ).toEqual([
        'anthropic-claude-sonnet-5.6',
        'anthropic-claude-sonnet-5.5',
        'openai-gpt-6.1-terra',
        'openai-gpt-6.3-astra',
        'openai-gpt-6.2-astra',
        'openai-gpt-6.2-sol',
      ]);
    });
  });

  it('should offer PDF input on every Gemini catalog model', () => {
    const geminiModelIds = [
      'google-gemini-4-neon',
      'google-gemini-4-argon',
      'google-gemini-4-carbon',
      'google-gemini-helium',
      'google-gemini-4-hydrogen',
    ];

    for (const id of geminiModelIds) {
      const model = getCloudCatalogEntries().find((entry) => entry.id === id);
      expect(modelSupportsInput(model?.support, 'pdf'), id).toBe(true);
      expect(modelSupportsInput(model?.support, 'image'), id).toBe(true);
    }
  });

  it('declares PDF input on exactly the proven Anthropic, OpenAI, and Vertex models', () => {
    const pdfModelIds = getCloudCatalogEntries()
      .filter((model) => modelSupportsInput(model.support, 'pdf'))
      .map((model) => model.id);

    expect(pdfModelIds).toEqual(pdfInputModelIds);
  });

  it('never declares PDF input outside a proven codec or a vision model', () => {
    const wireByRouteId = new Map(gatewayModelRoutes().map((route) => [route.routeId, route]));

    for (const model of getCloudCatalogEntries().filter((entry) => modelSupportsInput(entry.support, 'pdf'))) {
      // Provider PDF support rasterises pages, so it is only offered on a vision-capable model.
      expect(modelSupportsInput(model.support, 'image'), model.id).toBe(true);
      if (isModelListEntryEnabled(model)) {
        expect(wireByRouteId.get(exampleId(modelRouteIdSchema, model.id))?.wire, model.id).toBeOneOf([
          'anthropic',
          'openai-responses',
          'openai-completions',
        ]);
      }
    }
  });
});

describe('ModelService', () => {
  it('advertises only configured providers and keeps direct-only providers out of Cloud', async () => {
    const configService = {
      get: vi.fn((key: string) => {
        if (key === 'TAU_CLOUD_ENABLED') {
          return true;
        }
        return key === 'CEREBRAS_API_KEY' ? 'test-key' : false;
      }),
    } satisfies Pick<ConfigService<Environment>, 'get'>;
    const service = new ModelService({} as ProviderService, configService as unknown as ConfigService<Environment>);

    expect(await service.getModels()).toEqual([]);
    configService.get.mockImplementation((key: string) => (key === 'CEREBRAS_API_KEY' ? 'test-key' : false));
    const models = await service.getModels();
    expect(models.every((model) => model.provider.id === 'cerebras')).toBe(true);
  });

  it('returns the 200K effective context window for all capped model IDs', async () => {
    const service = createModelService();
    await service.getModels();

    for (const modelId of cappedModelIds) {
      expect(service.getContextWindow(exampleId(modelRouteIdSchema, modelId)), modelId).toBe(maxEffectiveContextWindow);
    }
  });

  it('sends the default model with the listed models', async () => {
    const listedModels = await createModelService().getModels();
    expect(listedModels.filter((model) => model.default === true).map((model) => model.id)).toEqual([
      'anthropic-claude-opus-5.6',
    ]);
  });

  it('recommends Sonnet 5.6 while retaining Sonnet 5.5 and Sonnet 5', async () => {
    const listedModels = await createModelService().getModels();
    expect(
      listedModels.find((model) => model.id === modelRouteIdSchema.parse('anthropic-claude-sonnet-5.6')),
    ).toMatchObject({
      recommended: true,
      model: 'claude-sonnet-5-6',
      provider: { id: 'anthropic', name: 'Anthropic' },
      support: {
        reasoning: { levels: ['low', 'medium', 'high', 'xhigh', 'max'] },
        toolChoice: false,
        modalities: { input: ['text', 'image', 'pdf'], output: ['text'] },
      },
      details: {
        contextWindow: maxEffectiveContextWindow,
        maxTokens: 128_000,
        cost: { inputTokens: 2, outputTokens: 10, cacheReadTokens: 0.1, cacheWriteTokens: 2.5 },
      },
      configuration: { thinking: { type: 'adaptive', display: 'summarized' }, outputConfig: { effort: 'medium' } },
    });
    expect(modelList.anthropic['claude-sonnet-5.5']?.recommended).toBe(false);
    expect(modelList.anthropic['claude-sonnet-5']?.recommended).toBe(false);
  });

  it('recommends Opus 5.6 instead of Opus 5.5 and Opus 5', async () => {
    const service = createModelService();
    const listedModels = await service.getModels();
    const opus56 = listedModels.find((model) => model.id === modelRouteIdSchema.parse('anthropic-claude-opus-5.6'));

    expect(opus56).toMatchObject({
      recommended: true,
      model: 'claude-opus-5-6',
      provider: { id: 'anthropic', name: 'Anthropic' },
      support: {
        toolChoice: false,
        modalities: { input: ['text', 'image', 'pdf'], output: ['text'] },
      },
      details: {
        family: 'claude',
        contextWindow: maxEffectiveContextWindow,
        maxTokens: 128_000,
        knowledgeCutoff: '2026-10',
        cost: { inputTokens: 4, outputTokens: 20, cacheReadTokens: 0.2, cacheWriteTokens: 5 },
      },
      configuration: {
        streaming: true,
        maxTokens: 120_000,
        thinking: { type: 'adaptive', display: 'summarized' },
        outputConfig: { effort: 'medium' },
      },
    });
    expect(opus56?.configuration).toHaveProperty('max_tokens', 120_000);
    expect(modelList.anthropic['claude-opus-5.5']?.recommended).toBe(false);
    expect(modelList.anthropic['claude-opus-5']?.recommended).toBe(false);
  });

  it('recommends Fable 5.2 while retaining Fable 5.1 and Fable 5', async () => {
    const service = createModelService();
    const listedModels = await service.getModels();
    const fable52 = listedModels.find((model) => model.id === modelRouteIdSchema.parse('anthropic-claude-fable-5.2'));

    expect(fable52).toMatchObject({
      recommended: true,
      model: 'claude-fable-5-2',
      provider: { id: 'anthropic', name: 'Anthropic' },
      support: {
        toolChoice: false,
        modalities: { input: ['text', 'image', 'pdf'], output: ['text'] },
      },
      details: {
        family: 'claude',
        contextWindow: maxEffectiveContextWindow,
        maxTokens: 128_000,
        knowledgeCutoff: '2026-06',
        cost: { inputTokens: 8, outputTokens: 40, cacheReadTokens: 0.2, cacheWriteTokens: 10 },
      },
      configuration: {
        streaming: true,
        maxTokens: 120_000,
        thinking: { type: 'adaptive', display: 'summarized' },
        outputConfig: { effort: 'medium' },
      },
    });
    expect(fable52?.configuration).toHaveProperty('max_tokens', 120_000);
    expect(modelList.anthropic['claude-fable-5.1']?.recommended).toBe(false);
    expect(modelList.anthropic['claude-fable-5']?.recommended).toBe(false);
  });

  it('lists no GPT-5 generation model', async () => {
    const listedModels = await createModelService().getModels();

    expect(listedModels.filter((model) => model.id.startsWith('openai-gpt-5'))).toEqual([]);
    expect(Object.keys(modelList.openai).filter((key) => key.startsWith('gpt-5'))).toEqual([]);
  });

  it('should recommend GPT-6.1 Terra', async () => {
    const listedModels = await createModelService().getModels();
    expect(listedModels.find((model) => model.id === modelRouteIdSchema.parse('openai-gpt-6.1-terra'))).toMatchObject({
      recommended: true,
      model: 'gpt-6.1-terra',
      provider: { id: 'openai', name: 'OpenAI' },
      support: {
        reasoning: { levels: ['low', 'medium', 'high', 'xhigh', 'max'] },
        modalities: { input: ['text', 'image', 'pdf'], output: ['text'] },
      },
      details: {
        contextWindow: maxEffectiveContextWindow,
        maxTokens: 128_000,
        knowledgeCutoff: '2026-06',
        cost: { inputTokens: 1, outputTokens: 5, cacheReadTokens: 0.05, cacheWriteTokens: 1.25 },
      },
      configuration: { streaming: true, reasoning: { effort: 'medium', summary: 'auto' } },
    });
    expect(gatewayModelRoutes()).toContainEqual({
      routeId: 'openai-gpt-6.1-terra',
      modelId: 'gpt-6.1-terra',
      providerId: 'openai',
      wire: 'openai-responses',
    });
  });

  it('lists GPT-6.3 Astra as the recommended OpenAI Astra and keeps GPT-6.2 Astra listed but not recommended', async () => {
    const service = createModelService();
    const listedModels = await service.getModels();
    const listedModelIds = listedModels.map((model) => model.id);

    expect(listedModelIds).toContain('openai-gpt-6.3-astra');
    expect(modelList.openai['gpt-6.3-astra']?.recommended).toBe(true);
    expect(listedModelIds).toContain('openai-gpt-6.2-astra');
    expect(modelList.openai['gpt-6.2-astra']?.recommended).toBe(false);
  });

  it.each([
    ['gemini-4-neon', ['low', 'medium', 'high', 'xhigh']],
    ['gemini-4-argon', ['low', 'medium', 'high']],
    ['gemini-4-carbon', ['low', 'medium', 'high']],
    ['gemini-helium', ['low', 'medium', 'high', 'xhigh']],
    ['gemini-4-hydrogen', ['low', 'medium', 'high', 'xhigh']],
  ])('should list %s with image and PDF input and selectable reasoning', async (model, levels) => {
    const listedModels = await createModelService().getModels();
    const entry = listedModels.find((listed) => listed.id === `google-${model}`);

    expect(entry).toMatchObject({
      model,
      provider: { id: 'vertexai', name: 'Google' },
      support: {
        tools: true,
        toolChoice: false,
        modalities: { input: ['text', 'image', 'pdf'], output: ['text'] },
        reasoning: { levels },
      },
    });
  });

  it('lists GLM 5.3 as an enabled text-only tool-capable model', async () => {
    const service = createModelService();
    const models = await service.getModels();
    const glm = models.find((model) => model.id === modelRouteIdSchema.parse('together-glm-5.3'));

    expect(glm).toBeDefined();
    expect(glm?.support?.tools).toBe(true);
    expect(modelSupportsInput(glm?.support, 'text')).toBe(true);
    expect(modelSupportsInput(glm?.support, 'image')).toBe(false);
  });

  it('lists Grok 4.7 as the recommended image-capable xAI model', async () => {
    const service = createModelService();
    const listedModels = await service.getModels();
    const grok = listedModels.find((model) => model.id === modelRouteIdSchema.parse('xai-grok-4.7'));

    expect(grok).toMatchObject({
      recommended: true,
      model: 'grok-4.7',
      provider: { id: 'xai', name: 'xAI' },
      support: {
        tools: true,
        toolChoice: false,
        modalities: { input: ['text', 'image'], output: ['text'] },
      },
      details: {
        family: 'grok',
        contextWindow: maxEffectiveContextWindow,
        maxTokens: 64_000,
        knowledgeCutoff: '2026-05',
        cost: { inputTokens: 2, outputTokens: 6, cacheReadTokens: 0.5, cacheWriteTokens: 0 },
      },
      configuration: {
        streaming: true,
        maxOutputTokens: 64_000,
        reasoning: { effort: 'medium', summary: 'auto' },
      },
    });
    expect(modelList.xai['grok-4.6']?.recommended).toBe(false);
  });

  it('lists Together Kimi K3.1 Pro while retaining Moonshot as a hidden fallback', async () => {
    const service = createModelService();
    const listedModels = await service.getModels();
    const kimi = service.models.find((model) => model.id === modelRouteIdSchema.parse('together-kimi-k3.1-pro'));
    const moonshotKimi = service.models.find((model) => model.id === modelRouteIdSchema.parse('moonshot-kimi-k3'));
    const listedModelIds = listedModels.map((model) => model.id);

    expect(kimi).toMatchObject({
      recommended: true,
      model: 'moonshotai/Kimi-K3.1-Pro',
      provider: { id: 'together', name: 'Together AI' },
      support: {
        tools: true,
        toolChoice: false,
        modalities: { input: ['text', 'image'], output: ['text'] },
      },
      details: {
        family: 'kimi',
        contextWindow: maxEffectiveContextWindow,
        maxTokens: 200_000,
        cost: { inputTokens: 2, outputTokens: 10, cacheReadTokens: 0.2, cacheWriteTokens: 0 },
      },
      configuration: { streaming: true },
    });
    expect(kimi?.configuration).not.toHaveProperty('maxTokens');
    expect(kimi?.configuration).not.toHaveProperty('maxOutputTokens');
    expect(kimi?.configuration).not.toHaveProperty('reasoning');
    expect(listedModelIds).toContain('together-kimi-k3.1-pro');
    expect(moonshotKimi).toMatchObject({
      recommended: false,
      model: 'kimi-k3',
      provider: { id: 'moonshot' },
      details: { contextWindow: maxEffectiveContextWindow },
    });
    expect(listedModelIds).not.toContain('moonshot-kimi-k3');
    expect(service.getContextWindow(exampleId(modelRouteIdSchema, 'together-kimi-k3.1-pro'))).toBe(
      maxEffectiveContextWindow,
    );
    expect(service.getContextWindow(exampleId(modelRouteIdSchema, 'moonshot-kimi-k3'))).toBe(maxEffectiveContextWindow);
  });

  it('subtracts Together cache hits from inclusive prompt tokens exactly once', async () => {
    const configService = {
      get: vi.fn((key: string) => (key === 'TOGETHER_API_KEY' ? 'sk-test-together' : false)),
    } satisfies Pick<ConfigService<Environment>, 'get'>;
    const service = new ModelService(new ProviderService(), configService as unknown as ConfigService<Environment>);
    await service.getModels();

    expect(
      service.normalizeUsageTokens(exampleId(modelRouteIdSchema, 'together-kimi-k3.1-pro'), {
        inputTokens: 100,
        outputTokens: 20,
        reasoningTokens: 10,
        cacheReadTokens: 60,
        cacheWriteTokens: 0,
      }),
    ).toEqual({
      inputTokens: 40,
      outputTokens: 20,
      reasoningTokens: 10,
      cacheReadTokens: 60,
      cacheWriteTokens: 0,
    });
  });

  it('filters screenshot from GLM 5.3 while preserving text-only spatial tools', async () => {
    const service = createModelService();
    await service.getModels();

    expect(
      service.filterProviderToolNamesForModel({
        modelId: exampleId(modelRouteIdSchema, 'together-glm-5.3'),
        toolNames: [toolName.screenshot, toolName.testModel, toolName.evaluateModel, toolName.exportModel],
      }),
    ).toEqual([toolName.testModel, toolName.evaluateModel, toolName.exportModel]);
  });
});

describe('assertSingleDefaultModel', () => {
  it('should accept a catalog with no default and one with a single default', () => {
    expect(() => {
      assertSingleDefaultModel([{ id: 'a' }, { id: 'b', default: false }]);
    }).not.toThrow();
    expect(() => {
      assertSingleDefaultModel([{ id: 'a', default: true }, { id: 'b' }]);
    }).not.toThrow();
  });

  it('should throw when more than one model is the default', () => {
    expect(() => {
      assertSingleDefaultModel([{ id: 'a', default: true }, { id: 'b' }, { id: 'c', default: true }]);
    }).toThrow('Only one model may be the default, but 2 are: a, c');
  });
});
