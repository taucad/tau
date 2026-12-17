import { describe, expect, it } from 'vitest';

import { latestOpus } from '#readme-hero-model.js';

const entry = (id: string, levels: string[] = ['low', 'medium', 'high']): Record<string, unknown> => ({
  id,
  name: id,
  support: { reasoning: { levels } },
  details: { contextWindow: 200_000 },
});

describe('latestOpus', () => {
  it('picks the highest Opus version, ignoring other families', () => {
    const catalog = [
      entry('anthropic-claude-fable-5.2'),
      entry('anthropic-claude-opus-5'),
      entry('anthropic-claude-opus-5.5'),
      entry('anthropic-claude-opus-4.8'),
      entry('anthropic-claude-sonnet-6'),
    ];
    expect(latestOpus(catalog).id).toBe('anthropic-claude-opus-5.5');
  });

  it('compares versions numerically', () => {
    expect(latestOpus([entry('anthropic-claude-opus-5.9'), entry('anthropic-claude-opus-5.10')]).id).toBe(
      'anthropic-claude-opus-5.10',
    );
  });

  it('skips an Opus without medium effort and variant ids', () => {
    const catalog = [
      entry('anthropic-claude-opus-6', ['high']),
      entry('anthropic-claude-opus-6-fast'),
      entry('anthropic-claude-opus-5.5'),
    ];
    expect(latestOpus(catalog).id).toBe('anthropic-claude-opus-5.5');
  });

  it('throws when no Opus is listed', () => {
    expect(() => latestOpus([entry('anthropic-claude-fable-5.2')])).toThrow(/no Opus/u);
  });
});
