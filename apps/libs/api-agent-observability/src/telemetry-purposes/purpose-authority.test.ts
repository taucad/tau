import { describe, expect, it } from 'vitest';
import type { PurposeAuthorityInput, RecordedPurposeDecision } from '#telemetry-purposes/purpose-authority.js';
import { contentCapturePermits, purposeEpoch, resolvePurposeAuthority } from '#telemetry-purposes/purpose-authority.js';
import type { PurposeRefusal } from '#telemetry-purposes/telemetry-purpose.schema.js';
import type { TelemetryPurpose } from '@taucad/api-database/schema/telemetry-purpose.types';
import { telemetryPurposes } from '@taucad/api-database/schema/telemetry-purpose.types';

const notice = 'observability-notice-2026-10-29';
const superseded = 'observability-notice-2026-09-01';

let sequence = 0;
const decided = (purpose: TelemetryPurpose, granted: boolean, version = notice): RecordedPurposeDecision => ({
  purpose,
  granted,
  noticeVersion: version,
  sequence: ++sequence,
});

const authority = (overrides: Partial<PurposeAuthorityInput> = {}): PurposeAuthorityInput => ({
  noticeVersion: notice,
  decisions: [],
  tier: 'free',
  tierAssured: true,
  /* The capture mode permits the account unless a test says otherwise; its own tests below leave it out. */
  contentCapture: true,
  ...overrides,
});

const allowed = (input: PurposeAuthorityInput): TelemetryPurpose[] =>
  resolvePurposeAuthority(input)
    .filter((state) => state.allowed)
    .map((state) => state.purpose);

const refusalOf = (input: PurposeAuthorityInput, purpose: TelemetryPurpose): PurposeRefusal | undefined =>
  resolvePurposeAuthority(input).find((state) => state.purpose === purpose)?.refusal;

describe('resolvePurposeAuthority', () => {
  it('denies every purpose for an account that has decided nothing', () => {
    const states = resolvePurposeAuthority(authority());

    expect(states.map((state) => state.purpose)).toEqual([...telemetryPurposes]);
    expect(states.every((state) => !state.allowed && !state.decided && !state.granted)).toBe(true);
    expect(states.every((state) => state.refusal === 'no-decision')).toBe(true);
  });

  it('keeps every purpose unavailable until an approved production notice is configured', () => {
    const states = resolvePurposeAuthority(
      authority({ noticeVersion: undefined, decisions: telemetryPurposes.map((purpose) => decided(purpose, true)) }),
    );

    expect(states.every((state) => state.refusal === 'notice-unapproved')).toBe(true);
    /* A grant taken against a notice that is no longer in force is not shown as a live decision. */
    expect(states.every((state) => !state.decided && !state.granted)).toBe(true);
  });

  it('decides each purpose independently, so a summary grant is not a content grant', () => {
    expect(allowed(authority({ decisions: [decided('summary', true)] }))).toEqual(['summary']);
    expect(refusalOf(authority({ decisions: [decided('summary', true)] }), 'content')).toBe('no-decision');
    expect(refusalOf(authority({ decisions: [decided('summary', true)] }), 'feedback')).toBe('no-decision');
    expect(allowed(authority({ decisions: [decided('feedback', true)] }))).toEqual(['feedback']);
  });

  it('refuses a decision taken against a superseded notice', () => {
    const input = authority({ decisions: [decided('content', true, superseded)] });

    expect(refusalOf(input, 'content')).toBe('notice-superseded');
    expect(allowed(input)).toEqual([]);
  });

  it('records a withdrawal distinctly from never having decided', () => {
    const input = authority({ decisions: [decided('content', false)] });
    const state = resolvePurposeAuthority(input).find((entry) => entry.purpose === 'content');

    expect(state).toMatchObject({ allowed: false, decided: true, granted: false, refusal: 'withdrawn' });
  });

  it('takes the account’s newest decision for a purpose', () => {
    const input = authority({
      decisions: [
        { purpose: 'summary', granted: true, noticeVersion: notice, sequence: 1 },
        { purpose: 'summary', granted: false, noticeVersion: notice, sequence: 2 },
      ],
    });

    expect(refusalOf(input, 'summary')).toBe('withdrawn');
  });

  it('says when the allowing decision was taken, and only for an allowed purpose', () => {
    const states = resolvePurposeAuthority(
      authority({
        decisions: [
          { purpose: 'summary', granted: true, noticeVersion: notice, sequence: 1, decidedAt: 1000 },
          { purpose: 'summary', granted: true, noticeVersion: notice, sequence: 2, decidedAt: 2000 },
          { purpose: 'feedback', granted: false, noticeVersion: notice, sequence: 3, decidedAt: 3000 },
        ],
      }),
    );

    expect(states.find((state) => state.purpose === 'summary')).toMatchObject({ allowed: true, allowedSince: 2000 });
    expect(states.find((state) => state.purpose === 'feedback')).not.toHaveProperty('allowedSince');
  });

  describe('tier', () => {
    const granted = telemetryPurposes.map((purpose) => decided(purpose, true));

    it('lets a paid tier that granted reuse and training use them', () => {
      for (const tier of ['pro', 'enterprise'] as const) {
        expect(allowed(authority({ decisions: granted, tier }))).toEqual([...telemetryPurposes]);
      }
    });

    it('keeps a paid tier out of reuse and training until it decides', () => {
      const capture = telemetryPurposes
        .filter((purpose) => purpose !== 'reuse' && purpose !== 'training')
        .map((purpose) => decided(purpose, true));
      const input = authority({ decisions: capture, tier: 'pro' });

      expect(refusalOf(input, 'reuse')).toBe('no-decision');
      expect(refusalOf(input, 'training')).toBe('no-decision');
    });

    it('refuses reuse when the free tier is only the unrecognised-plan fallback', () => {
      const input = authority({ decisions: granted, tierAssured: false });

      /* Billing access semantics are unchanged: capture purposes still resolve
       * from the account's own decision. Only the reuse purposes need the
       * entitlement established affirmatively. */
      expect(allowed(input)).toEqual(['summary', 'feedback', 'content', 'diagnosis']);
      expect(refusalOf(input, 'reuse')).toBe('tier-unverified');
      expect(refusalOf(input, 'training')).toBe('tier-unverified');
    });

    it('allows reuse and training for an assured free tier that granted them', () => {
      expect(allowed(authority({ decisions: granted }))).toEqual([...telemetryPurposes]);
    });
  });

  describe('free plan default', () => {
    const improvement: TelemetryPurpose[] = ['summary', 'content', 'reuse', 'training'];

    it('records an assured free account with the switch on until it opts out', () => {
      const states = resolvePurposeAuthority(authority({ improvementDefault: true }));

      expect(states.filter((state) => state.allowed).map((state) => state.purpose)).toEqual(improvement);
      /* Nothing was decided; the plan's default allows it. Ratings and diagnosis still need their own grant. */
      expect(states.every((state) => !state.decided && !state.granted)).toBe(true);
      expect(refusalOf(authority({ improvementDefault: true }), 'feedback')).toBe('no-decision');
      expect(refusalOf(authority({ improvementDefault: true }), 'diagnosis')).toBe('no-decision');
    });

    it('honours an opt-out, including one taken under an earlier notice', () => {
      expect(
        refusalOf(authority({ improvementDefault: true, decisions: [decided('content', false)] }), 'content'),
      ).toBe('withdrawn');
      expect(
        refusalOf(
          authority({ improvementDefault: true, decisions: [decided('content', false, superseded)] }),
          'content',
        ),
      ).toBe('withdrawn');
      expect(allowed(authority({ improvementDefault: false }))).toEqual([]);
    });

    it('grants nothing by default to a paid tier, an unassured tier, or before a notice is approved', () => {
      for (const tier of ['pro', 'enterprise'] as const) {
        expect(allowed(authority({ improvementDefault: true, tier }))).toEqual([]);
      }
      expect(allowed(authority({ improvementDefault: true, tierAssured: false }))).toEqual([]);
      expect(allowed(authority({ improvementDefault: true, noticeVersion: undefined }))).toEqual([]);
    });

    it('keeps project fences and the shared-material rule ahead of the default', () => {
      const project = { fenced: false, ownedByPrincipal: true, mixedSource: true };

      expect(allowed(authority({ improvementDefault: true, project }))).toEqual(['summary']);
      expect(allowed(authority({ improvementDefault: true, project: { ...project, fenced: true } }))).toEqual([]);
      expect(
        allowed(authority({ improvementDefault: true, project: { ...project, ownedByPrincipal: false } })),
      ).toEqual([]);
    });

    it('makes a cached answer stale when the switch is turned off', () => {
      const subject = { userId: 'user-a', projectId: undefined, noticeVersion: notice, decisions: [] };

      expect(purposeEpoch({ ...subject, improvementDefault: true })).not.toBe(
        purposeEpoch({ ...subject, improvementDefault: false }),
      );
      expect(purposeEpoch({ ...subject, improvementDefault: false })).toBe(purposeEpoch(subject));
    });
  });

  describe('project authority', () => {
    const granted = telemetryPurposes.map((purpose) => decided(purpose, true));
    const project = { fenced: false, ownedByPrincipal: true, mixedSource: false };

    it('refuses everything for a deletion-fenced project, ahead of every other check', () => {
      const input = authority({
        decisions: granted,
        project: { ...project, fenced: true, ownedByPrincipal: false },
      });

      expect(resolvePurposeAuthority(input).every((state) => state.refusal === 'project-fenced')).toBe(true);
    });

    it('refuses everything for a client that is never recorded, even in the principal’s own project', () => {
      const input = authority({
        decisions: granted,
        improvementDefault: true,
        project: { ...project, unrecordedClient: true },
      });

      expect(resolvePurposeAuthority(input).every((state) => state.refusal === 'client-unrecorded')).toBe(true);
    });

    it('refuses everything for a project the principal does not own', () => {
      const input = authority({ decisions: granted, project: { ...project, ownedByPrincipal: false } });

      expect(resolvePurposeAuthority(input).every((state) => state.refusal === 'project-not-owned')).toBe(true);
    });

    it('refuses content-bearing purposes when the project carries another account’s material', () => {
      const input = authority({ decisions: granted, project: { ...project, mixedSource: true } });

      /* Counts, timings and the account's own ratings stay available; prompts, designs and anything copied
       * out of them fail closed while the inherited protection is unknown. */
      expect(allowed(input)).toEqual(['summary', 'feedback']);
      for (const purpose of ['content', 'diagnosis', 'reuse', 'training'] as const) {
        expect(refusalOf(input, purpose)).toBe('project-mixed-source');
      }
    });

    it('allows the account’s grants for its own single-source project', () => {
      expect(allowed(authority({ decisions: granted, project }))).toEqual([...telemetryPurposes]);
    });
  });
});

describe('content capture mode', () => {
  const granted = telemetryPurposes.map((purpose) => decided(purpose, true));

  it('refuses content when the mode does not permit the account, whatever the account granted', () => {
    const { contentCapture: _permitted, ...unset } = authority({ decisions: granted });

    for (const input of [unset, { ...unset, contentCapture: false }]) {
      expect(refusalOf(input, 'content')).toBe('capture-off');
      expect(allowed(input)).toEqual(telemetryPurposes.filter((purpose) => purpose !== 'content'));
    }
  });

  it('refuses the free plan default for content while the mode is off', () => {
    const { contentCapture: _permitted, ...unset } = authority({ improvementDefault: true });

    expect(refusalOf(unset, 'content')).toBe('capture-off');
    expect(allowed(unset)).toEqual(['summary', 'reuse', 'training']);
  });

  it('keeps the account’s own refusals and the project fence ahead of the mode', () => {
    const input = authority({ decisions: granted, contentCapture: false });

    expect(refusalOf({ ...input, noticeVersion: undefined }, 'content')).toBe('notice-unapproved');
    expect(
      refusalOf({ ...input, project: { fenced: true, ownedByPrincipal: true, mixedSource: false } }, 'content'),
    ).toBe('project-fenced');
  });

  it('still needs the account’s permission when the mode permits it', () => {
    expect(refusalOf(authority({ decisions: [decided('content', false)] }), 'content')).toBe('withdrawn');
    expect(refusalOf(authority(), 'content')).toBe('no-decision');
    expect(allowed(authority({ decisions: [decided('content', true)] }))).toEqual(['content']);
  });
});

describe('contentCapturePermits', () => {
  it('denies every account by default and while the mode is off', () => {
    expect(contentCapturePermits({ mode: undefined, accounts: ['staff-a'] }, 'staff-a')).toBe(false);
    expect(contentCapturePermits({ mode: 'off', accounts: ['staff-a'] }, 'staff-a')).toBe(false);
  });

  it('permits only listed accounts under the allowlist', () => {
    const allowlist = { mode: 'allowlist', accounts: ['staff-a', 'staff-b'] } as const;

    expect(contentCapturePermits(allowlist, 'staff-a')).toBe(true);
    expect(contentCapturePermits(allowlist, 'staff-b')).toBe(true);
    expect(contentCapturePermits(allowlist, 'customer-a')).toBe(false);
    expect(contentCapturePermits({ mode: 'allowlist', accounts: [] }, 'staff-a')).toBe(false);
  });

  it('permits every account when on', () => {
    expect(contentCapturePermits({ mode: 'on', accounts: [] }, 'customer-a')).toBe(true);
  });
});

describe('purposeEpoch', () => {
  const base = { userId: 'user-a', projectId: undefined, noticeVersion: notice, decisions: [] as const };

  it('separates principals, projects and notices', () => {
    const epoch = purposeEpoch(base);

    expect(purposeEpoch({ ...base, userId: 'user-b' })).not.toBe(epoch);
    expect(purposeEpoch({ ...base, projectId: 'project-a' })).not.toBe(epoch);
    expect(purposeEpoch({ ...base, noticeVersion: superseded })).not.toBe(epoch);
  });

  it('changes when a decision is recorded, so a cached answer is recognised as stale', () => {
    expect(purposeEpoch({ ...base, decisions: [decided('summary', true)] })).not.toBe(purposeEpoch(base));
  });
});
