import type { SessionConfigOption } from '@agentclientprotocol/sdk';
import { describe, expect, it } from 'vitest';

import {
  bypassModeIds,
  defaultModeOf,
  discoveredModeOptions,
  grokNoAutoFallback,
  modeDecisionOf,
  modePickOf,
  planModeId,
  withoutPlanModes,
} from '#acp/acp-modes.js';
import { acpAgentProfiles } from '#acp/registry.js';

type Select = Extract<SessionConfigOption, { readonly type: 'select' }>;

/* The claude-agent-acp 0.114.0 `buildAvailableModes` on a model with `supportsAutoMode` (ALLOW_BYPASS on). */
const claudeModes = ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'];
/* The same on a model without it (Haiku). */
const claudeModesWithoutAuto = claudeModes.filter((id) => id !== 'auto');
/* The codex-acp 2.13.0 `AgentMode.all()`. */
const codexModes = ['read-only', 'workspace-write', 'agent', 'agent-full-access'];
/* Tau's Grok permission select, before and after Grok reports Auto enabled. */
const grokModes = ['ask', 'always-approve'];
const grokModesWithAuto = ['ask', 'auto', 'always-approve'];

const preferenceOf = (id: string): readonly string[] =>
  acpAgentProfiles.find((profile) => profile.id === id)?.defaultModePreference ?? [];

const select = (id: string, values: readonly string[], currentValue: string): Select => ({
  id,
  name: id,
  category: 'mode',
  type: 'select',
  currentValue,
  options: values.map((value) => ({ value, name: `${value} name`, description: `${value} description` })),
});

describe('defaultModeOf', () => {
  it('should choose auto when the agent advertises it', () => {
    expect(defaultModeOf(claudeModes, preferenceOf('claude'))).toBe('auto');
    expect(defaultModeOf(grokModesWithAuto, preferenceOf('grok'))).toBe('auto');
  });

  it('should fall back to the most permissive mode that keeps a vendor boundary', () => {
    expect(defaultModeOf(claudeModesWithoutAuto, preferenceOf('claude'))).toBe('acceptEdits');
    expect(defaultModeOf(codexModes, preferenceOf('codex'))).toBe('agent');
    expect(defaultModeOf(['read-only', 'agent-full-access'], preferenceOf('codex'))).toBe('read-only');
  });

  it('should start Grok without Auto in always-approve (PR5 amendment, operator 2026-11-17T03:42Z)', () => {
    expect(grokNoAutoFallback).toBe('always-approve');
    expect(defaultModeOf(grokModes, preferenceOf('grok'))).toBe('always-approve');
  });

  it('should never choose a bypass mode other than the ruled Grok fallback, nor a plan mode', () => {
    const everything = [...claudeModes, ...codexModes, ...grokModesWithAuto];
    for (const profile of acpAgentProfiles) {
      for (const offered of [everything, everything.filter((id) => id !== 'auto')]) {
        const chosen = defaultModeOf(offered, profile.defaultModePreference);
        expect(chosen).not.toBe(planModeId);
        expect(chosen === undefined || !bypassModeIds.has(chosen) || chosen === grokNoAutoFallback).toBe(true);
      }
    }
    expect(defaultModeOf(['bypassPermissions', 'plan'], ['bypassPermissions', 'plan'])).toBeUndefined();
    expect(defaultModeOf(['agent-full-access'], ['agent-full-access'])).toBeUndefined();
  });

  it('should keep every reviewed profile free of plan and of bypass ids but the Grok fallback', () => {
    for (const profile of acpAgentProfiles) {
      expect(profile.defaultModePreference[0]).toBe('auto');
      for (const id of profile.defaultModePreference) {
        expect(id).not.toBe(planModeId);
        expect(!bypassModeIds.has(id) || (profile.id === 'grok' && id === grokNoAutoFallback)).toBe(true);
      }
    }
  });
});

describe('modeDecisionOf', () => {
  const claude = preferenceOf('claude');

  it('should choose the default when the turn names no mode and none is stored', () => {
    const option = select('mode', claudeModes, 'default');
    expect(
      modeDecisionOf({ option, offered: claudeModes, named: undefined, stored: undefined, preference: claude }),
    ).toEqual({ configId: 'mode', value: 'auto', defaulted: true, pick: undefined });
  });

  it('should make a named mode the pick, even when it equals the default', () => {
    const option = select('mode', claudeModes, 'auto');
    for (const named of ['default', 'auto', 'acceptEdits']) {
      expect(modeDecisionOf({ option, offered: claudeModes, named, stored: undefined, preference: claude })).toEqual({
        configId: 'mode',
        value: named,
        defaulted: false,
        pick: named,
      });
    }
  });

  it('should use the stored pick on a turn that names no mode, never the session value (Finding 5, case 4)', () => {
    /* A fresh child opens in `default`; the stored pick is `acceptEdits`. */
    const option = select('mode', claudeModes, 'default');
    expect(
      modeDecisionOf({ option, offered: claudeModes, named: undefined, stored: 'acceptEdits', preference: claude }),
    ).toEqual({ configId: 'mode', value: 'acceptEdits', defaulted: false, pick: 'acceptEdits' });
  });

  it('should never turn a session value into a pick (DefaultNeverBecomesPick)', () => {
    for (const current of claudeModes) {
      const decision = modeDecisionOf({
        option: select('mode', claudeModes, current),
        offered: claudeModes,
        named: undefined,
        stored: undefined,
        preference: claude,
      });
      expect(decision).toEqual({ configId: 'mode', value: 'auto', defaulted: true, pick: undefined });
    }
  });

  it('should keep a pick equal to the default when the default moves, and return to it (PickEqualToDefaultIsKept)', () => {
    /* `auto` picked while it was the default; a model without `auto` defaults to `acceptEdits`. */
    const withoutAuto = modeDecisionOf({
      option: select('mode', claudeModesWithoutAuto, 'default'),
      offered: claudeModesWithoutAuto,
      named: undefined,
      stored: 'auto',
      preference: claude,
    });
    expect(withoutAuto).toEqual({ configId: 'mode', value: 'acceptEdits', defaulted: true, pick: 'auto' });
    const withAuto = modeDecisionOf({
      option: select('mode', claudeModes, 'acceptEdits'),
      offered: claudeModes,
      named: undefined,
      stored: withoutAuto?.pick,
      preference: claude,
    });
    expect(withAuto).toEqual({ configId: 'mode', value: 'auto', defaulted: false, pick: 'auto' });
  });

  it('should keep a picked acceptEdits when a model switch brings auto back', () => {
    expect(
      modeDecisionOf({
        option: select('mode', claudeModes, 'acceptEdits'),
        offered: claudeModes,
        named: undefined,
        stored: 'acceptEdits',
        preference: claude,
      }),
    ).toEqual({ configId: 'mode', value: 'acceptEdits', defaulted: false, pick: 'acceptEdits' });
  });

  it('should let a newly named mode replace the stored pick', () => {
    expect(
      modeDecisionOf({
        option: select('mode', claudeModes, 'acceptEdits'),
        offered: claudeModes,
        named: 'default',
        stored: 'acceptEdits',
        preference: claude,
      }),
    ).toEqual({ configId: 'mode', value: 'default', defaulted: false, pick: 'default' });
  });

  it('should move a session off plan even when the turn asks for it, and never store plan', () => {
    const option = select('mode', claudeModes, 'plan');
    expect(
      modeDecisionOf({ option, offered: claudeModes, named: 'plan', stored: undefined, preference: claude }),
    ).toEqual({ configId: 'mode', value: 'auto', defaulted: true, pick: undefined });
    expect(modePickOf('plan', 'default')).toBe('default');
  });

  it("should keep the agent's own mode when no preferred mode is offered", () => {
    const option = select('mode', ['default', 'plan'], 'default');
    expect(
      modeDecisionOf({
        option,
        offered: ['default', 'plan'],
        named: undefined,
        stored: undefined,
        preference: claude,
      }),
    ).toEqual({ configId: 'mode', value: 'default', defaulted: true, pick: undefined });
  });

  it('should decide every case of the small domain by the R4 rule', () => {
    /* Exhaustive over named x stored x offered: the pick is named, else stored; the value is the pick when offered. */
    const names = [undefined, ...claudeModes];
    for (const offered of [claudeModes, claudeModesWithoutAuto]) {
      for (const named of names) {
        for (const stored of names) {
          const decision = modeDecisionOf({
            option: select('mode', offered, 'default'),
            offered,
            named,
            stored,
            preference: claude,
          });
          const pick = named !== undefined && named !== planModeId ? named : stored;
          expect(decision?.pick).toBe(pick);
          expect(decision?.defaulted).toBe(!(pick !== undefined && offered.includes(pick)));
          expect(decision?.value).toBe(decision?.defaulted ? defaultModeOf(offered, claude) : pick);
        }
      }
    }
  });
});

describe('withoutPlanModes', () => {
  it("should drop plan from the mode menu and keep the adapter's names and descriptions", () => {
    const [mode] = withoutPlanModes([select('mode', claudeModes, 'auto')]);
    expect(mode).toEqual(
      select(
        'mode',
        claudeModes.filter((id) => id !== 'plan'),
        'auto',
      ),
    );
  });

  it('should drop a select left with one value (Codex collaboration mode, Grok planning)', () => {
    const options = withoutPlanModes([
      { ...select('collaboration_mode', ['default', 'plan'], 'default'), category: 'collaboration_mode' },
      { ...select('model', ['plan', 'other'], 'other'), category: 'model' },
    ]);
    expect(options.map((option) => option.id)).toEqual(['model']);
  });

  it('should keep a plan value the session is in, so the person can leave it', () => {
    expect(withoutPlanModes([select('mode', claudeModes, 'plan')])[0]).toEqual(select('mode', claudeModes, 'plan'));
  });
});

describe('discoveredModeOptions', () => {
  it('should show a new chat its default mode and no plan', () => {
    const [mode] = discoveredModeOptions([select('mode', claudeModesWithoutAuto, 'default')], preferenceOf('claude'));
    expect(mode).toMatchObject({ currentValue: 'acceptEdits' });
    expect(mode?.type === 'select' && mode.options.some((entry) => 'value' in entry && entry.value === 'plan')).toBe(
      false,
    );
  });

  it('should move a discovery session that opens in plan to its fallback and drop plan', () => {
    const [mode] = discoveredModeOptions(
      [select('mode', ['default', 'dontAsk', 'plan'], 'plan')],
      preferenceOf('claude'),
    );
    expect(mode).toMatchObject({ currentValue: 'default' });
    expect(mode?.type === 'select' && mode.options.some((entry) => 'value' in entry && entry.value === 'plan')).toBe(
      false,
    );
  });
});
