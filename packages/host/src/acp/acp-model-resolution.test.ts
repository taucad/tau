import type { SessionConfigOption } from '@agentclientprotocol/sdk';
import { describe, expect, it } from 'vitest';

import {
  knownModelsOf,
  listedModelsOf,
  maxModelReopens,
  modelStepOf,
  modelUnavailableCode,
} from '#acp/acp-model-resolution.js';

const lane = (currentValue: string, values: readonly string[]): SessionConfigOption[] => [
  {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue,
    options: values.map((value) => ({ value, name: value })),
  },
];

const full = ['default', 'fable', 'fable[1m]', 'opus'];
const degraded = ['default', 'fable', 'opus'];

const step = (overrides: Partial<Parameters<typeof modelStepOf>[0]> = {}) =>
  modelStepOf({
    agentId: 'claude',
    wanted: 'fable[1m]',
    options: lane('default', full),
    attempted: false,
    known: [],
    reopens: 0,
    canReopen: true,
    ...overrides,
  });

describe('modelStepOf', () => {
  it('should set an offered id that is not current, by its exact value', () => {
    expect(step()).toEqual({ kind: 'set', configId: 'model', value: 'fable[1m]' });
  });

  it('should be ready when the session already runs the wanted id', () => {
    expect(step({ options: lane('fable[1m]', full) })).toEqual({ kind: 'ready' });
  });

  it('should never resolve a missing id to a sibling lane (NoLaneSwap)', () => {
    for (const reopens of [0, maxModelReopens]) {
      const result = step({ options: lane('fable', degraded), reopens, known: reopens === 0 ? [] : full });
      expect(result.kind).toBe('refuse');
    }
  });

  it('should reopen when the id is known but missing, a bounded number of times (NoFalseRefusal, TurnResolves)', () => {
    const missing = { options: lane('default', degraded), known: full };
    for (let reopens = 0; reopens < maxModelReopens; reopens++) {
      expect(step({ ...missing, reopens })).toEqual({ kind: 'reopen' });
    }
    expect(step({ ...missing, reopens: maxModelReopens })).toEqual({
      kind: 'refuse',
      failure: {
        code: modelUnavailableCode,
        message: `claude does not offer the model "fable[1m]". It offers: default, fable, opus. Tau reopened the session ${String(maxModelReopens)} times for a full list.`,
      },
    });
  });

  it('should refuse a known missing id at once when the agent cannot reopen', () => {
    expect(step({ options: lane('default', degraded), known: full, canReopen: false })).toMatchObject({
      kind: 'refuse',
      failure: { code: modelUnavailableCode },
    });
  });

  it('should refuse an unknown missing id without reopening, naming what the agent offers', () => {
    expect(step({ options: lane('default', degraded) })).toEqual({
      kind: 'refuse',
      failure: {
        code: modelUnavailableCode,
        message: 'claude does not offer the model "fable[1m]". It offers: default, fable, opus.',
      },
    });
    const none = step({ options: undefined });
    expect(none.kind === 'refuse' ? none.failure.message : '').toContain('It offers: none.');
  });

  it('should refuse a set the session did not take (R9 readback)', () => {
    expect(step({ options: lane('fable', full), attempted: true })).toEqual({
      kind: 'refuse',
      failure: {
        code: modelUnavailableCode,
        message: 'claude was asked to run the model "fable[1m]" but reports "fable", so this turn was not sent.',
      },
    });
  });
});

describe('knownModelsOf', () => {
  it('should union discovery, the record and this child, without duplicates', () => {
    expect(
      knownModelsOf({
        discovered: ['default', 'opus'],
        record: { knownModels: ['opus', 'fable', 3], model: 'fable[1m]' },
        listed: ['default', 'haiku'],
      }),
    ).toEqual(['default', 'opus', 'fable', 'fable[1m]', 'haiku']);
  });

  it('should be empty with no evidence', () => {
    expect(knownModelsOf({})).toEqual([]);
  });
});

describe('listedModelsOf', () => {
  it("should list a session's model ids in its order", () => {
    expect(listedModelsOf(lane('default', full))).toEqual(full);
    expect(listedModelsOf(undefined)).toEqual([]);
  });
});
