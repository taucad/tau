import { describe, expect, it, vi } from 'vitest';
import { mock, mockDeep } from 'vitest-mock-extended';
import { BadRequestException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { DatabaseService } from '@taucad/api-database';
import type { TierAssuranceSource } from '#telemetry-purposes/tier-assurance.js';
import type {
  project,
  projectDeletion,
  projectInvitation,
  telemetryPurposeDecision,
} from '@taucad/api-database/schema';
import { TelemetryPurposeService, grantAt } from '#telemetry-purposes/telemetry-purpose.service.js';
import type { TelemetryPurpose } from '@taucad/api-database/schema/telemetry-purpose.types';
import { generateProjectId } from '@taucad/project-core/project-id';
import { userIdSchema } from '@taucad/types/user-id';
import { exampleId } from '@taucad/ids/testing';

const notice = 'observability-notice-2026-10-29';
const projectA = generateProjectId();
const missingProject = generateProjectId();

type DecisionRow = typeof telemetryPurposeDecision.$inferSelect;

/** The five columns the service actually selects; the rest of the row is never read. */
type SelectedDecision = Pick<DecisionRow, 'id' | 'purpose' | 'granted' | 'noticeVersion' | 'decidedAt'>;

const row = (id: number, purpose: TelemetryPurpose, granted: boolean): SelectedDecision => ({
  id,
  purpose,
  granted,
  noticeVersion: notice,
  decidedAt: new Date(Date.UTC(2026, 9, 29) + id * 1000),
});

/* `findMany` is typed against the whole row, but the service narrows the query with
 * `columns`, so the fixtures carry only the five columns it can see. */
const resolvesTo = (decisions: readonly SelectedDecision[]): DecisionRow[] => [...decisions] as DecisionRow[];

const createService = (
  options: Readonly<{
    noticeVersion?: string | undefined;
    decisions?: readonly SelectedDecision[];
    tier?: 'free' | 'pro' | 'enterprise';
    assured?: boolean;
    /** The content capture setting; `on` unless a test says otherwise, so other rules are tested on their own. */
    capture?: Readonly<{ mode: string | undefined; accounts?: readonly string[] }>;
  }> = {},
) => {
  const database = mockDeep<DatabaseService>();
  database.database.query.telemetryPurposeDecision.findMany.mockResolvedValue(resolvesTo(options.decisions ?? []));
  const values = vi.fn().mockResolvedValue(undefined);
  database.database.insert.mockReturnValue(mock<ReturnType<DatabaseService['database']['insert']>>({ values }));

  const configService = mock<ConfigService>();
  const capture = options.capture ?? { mode: 'on' };
  const settings = new Map<string, unknown>([
    ['TAU_OBSERVABILITY_NOTICE_VERSION', options.noticeVersion],
    ['TAU_OBSERVABILITY_CONTENT_CAPTURE', capture.mode],
    ['TAU_OBSERVABILITY_CONTENT_ACCOUNTS', capture.accounts ?? []],
  ]);
  configService.get.mockImplementation((key: string) => settings.get(key));

  const tierAssurance = mock<TierAssuranceSource>();
  tierAssurance.getTierAssurance.mockResolvedValue({
    tier: options.tier ?? 'free',
    assured: options.assured ?? true,
  });

  return {
    service: new TelemetryPurposeService(
      database,
      configService as unknown as ConstructorParameters<typeof TelemetryPurposeService>[1],
      tierAssurance,
    ),
    database,
    values,
  };
};

const allowedPurposes = (purposes: ReadonlyArray<{ purpose: TelemetryPurpose; allowed: boolean }>): string[] =>
  purposes.filter((state) => state.allowed).map((state) => state.purpose);

describe('TelemetryPurposeService', () => {
  describe('getEffectivePurposes', () => {
    it('refuses every purpose for an account that has decided nothing', async () => {
      const { service } = createService({ noticeVersion: notice });

      const effective = await service.getEffectivePurposes(exampleId(userIdSchema, 'user-a'));

      expect(effective.noticeVersion).toBe(notice);
      expect(allowedPurposes(effective.purposes)).toEqual([]);
      expect(effective.purposes.every((state) => state.refusal === 'no-decision')).toBe(true);
    });

    it('records a free account by default while its switch is on, and never a paid one', async () => {
      type UserRow = Awaited<ReturnType<DatabaseService['database']['query']['user']['findFirst']>>;
      const free = createService({ noticeVersion: notice });
      free.database.database.query.user.findFirst.mockResolvedValue({ allowsAiTraining: true } as UserRow);
      const off = createService({ noticeVersion: notice });
      off.database.database.query.user.findFirst.mockResolvedValue({ allowsAiTraining: false } as UserRow);
      const paid = createService({ noticeVersion: notice, tier: 'pro' });
      paid.database.database.query.user.findFirst.mockResolvedValue({ allowsAiTraining: true } as UserRow);

      const [onFree, offFree, onPaid] = await Promise.all([
        free.service.getEffectivePurposes(exampleId(userIdSchema, 'user-a')),
        off.service.getEffectivePurposes(exampleId(userIdSchema, 'user-a')),
        paid.service.getEffectivePurposes(exampleId(userIdSchema, 'user-a')),
      ]);
      expect(allowedPurposes(onFree.purposes)).toEqual(['summary', 'content', 'reuse', 'training']);
      expect(allowedPurposes(offFree.purposes)).toEqual([]);
      expect(allowedPurposes(onPaid.purposes)).toEqual([]);
      /* The answer names the protection ingress records, so a host claims it instead of `unknown`. */
      expect(onFree.protection).toBe('free');
      expect(onPaid.protection).toBe('pro');
    });

    it('refuses content for every account while the capture mode is unset or off (default deny)', async () => {
      type UserRow = Awaited<ReturnType<DatabaseService['database']['query']['user']['findFirst']>>;
      for (const mode of [undefined, 'off']) {
        const { service, database } = createService({
          noticeVersion: notice,
          decisions: [row(1, 'summary', true), row(2, 'content', true)],
          capture: { mode, accounts: ['user-a'] },
        });
        database.database.query.user.findFirst.mockResolvedValue({ allowsAiTraining: true } as UserRow);

        // oxlint-disable-next-line no-await-in-loop -- two modes, one service each
        const effective = await service.getEffectivePurposes(exampleId(userIdSchema, 'user-a'));

        /* The Free default still allows the other improvement purposes; only content waits for the mode. */
        expect(allowedPurposes(effective.purposes)).toEqual(['summary', 'reuse', 'training']);
        expect(effective.purposes.find((state) => state.purpose === 'content')?.refusal).toBe('capture-off');
      }
    });

    it('allows content under the allowlist only for a listed account that granted it', async () => {
      const decisions = [row(1, 'content', true)];
      const capture = { mode: 'allowlist', accounts: ['staff-a'] };
      const listed = createService({ noticeVersion: notice, decisions, capture });
      const unlisted = createService({ noticeVersion: notice, decisions, capture });

      const [staff, customer] = await Promise.all([
        listed.service.getEffectivePurposes(exampleId(userIdSchema, 'staff-a')),
        unlisted.service.getEffectivePurposes(exampleId(userIdSchema, 'customer-a')),
      ]);

      expect(allowedPurposes(staff.purposes)).toEqual(['content']);
      expect(customer.purposes.find((state) => state.purpose === 'content')?.refusal).toBe('capture-off');
    });

    it('keeps every purpose unavailable while no notice is approved', async () => {
      const { service } = createService({ decisions: [row(1, 'summary', true)] });

      const effective = await service.getEffectivePurposes(exampleId(userIdSchema, 'user-a'));

      expect(effective.noticeVersion).toBeUndefined();
      expect(effective.purposes.every((state) => state.refusal === 'notice-unapproved')).toBe(true);
    });

    it('takes the newest row per purpose', async () => {
      const { service } = createService({
        noticeVersion: notice,
        decisions: [row(1, 'summary', true), row(2, 'summary', false)],
      });

      const effective = await service.getEffectivePurposes(exampleId(userIdSchema, 'user-a'));

      expect(effective.purposes.find((state) => state.purpose === 'summary')?.refusal).toBe('withdrawn');
    });

    it('answers when the allowing decision was taken', async () => {
      const { service } = createService({ noticeVersion: notice, decisions: [row(1, 'summary', true)] });

      const effective = await service.getEffectivePurposes(exampleId(userIdSchema, 'user-a'));

      expect(effective.purposes.find((state) => state.purpose === 'summary')?.allowedSince).toBe(
        Date.UTC(2026, 9, 29) + 1000,
      );
      /* Its own clock beside it, so a host can read that time on the host's clock. */
      expect(effective.answeredAt).toEqual(expect.any(Number));
    });

    it('binds the answer to the principal and the project', async () => {
      const { service, database } = createService({ noticeVersion: notice });
      database.database.query.project.findFirst.mockResolvedValue(
        mock<typeof project.$inferSelect>({ ownerId: 'user-a', forkedFrom: null }),
      );
      database.database.query.projectDeletion.findFirst.mockResolvedValue(undefined);
      database.database.query.projectInvitation.findFirst.mockResolvedValue(undefined);

      const account = await service.getEffectivePurposes(exampleId(userIdSchema, 'user-a'));
      const scoped = await service.getEffectivePurposes(exampleId(userIdSchema, 'user-a'), projectA);

      expect(scoped.projectId).toBe(projectA);
      expect(scoped.epoch).not.toBe(account.epoch);
    });

    it('refuses a project the principal does not own', async () => {
      const { service, database } = createService({
        noticeVersion: notice,
        decisions: [row(1, 'summary', true)],
      });
      database.database.query.project.findFirst.mockResolvedValue(
        mock<typeof project.$inferSelect>({ ownerId: 'user-b', forkedFrom: null }),
      );
      database.database.query.projectDeletion.findFirst.mockResolvedValue(undefined);
      database.database.query.projectInvitation.findFirst.mockResolvedValue(undefined);

      const effective = await service.getEffectivePurposes(exampleId(userIdSchema, 'user-a'), projectA);

      expect(effective.purposes.every((state) => state.refusal === 'project-not-owned')).toBe(true);
    });

    it('refuses a project made in Rev0, even once a row names the principal as its owner', async () => {
      const { service, database } = createService({
        noticeVersion: notice,
        decisions: [row(1, 'summary', true), row(2, 'content', true)],
      });
      database.database.query.project.findFirst.mockResolvedValue(
        mock<typeof project.$inferSelect>({ ownerId: 'user-a', forkedFrom: null }),
      );
      database.database.query.projectDeletion.findFirst.mockResolvedValue(undefined);
      database.database.query.projectInvitation.findFirst.mockResolvedValue(undefined);

      const { effective } = await service.getAdmissionAuthority('user-a', 'rz_6f1c0a52-7d0e-4b7e-9a43-0c2f5b1d8e90');

      expect(allowedPurposes(effective.purposes)).toEqual([]);
      expect(effective.purposes.every((state) => state.refusal === 'client-unrecorded')).toBe(true);
    });

    it('refuses a deletion-fenced project', async () => {
      const { service, database } = createService({
        noticeVersion: notice,
        decisions: [row(1, 'summary', true)],
      });
      database.database.query.project.findFirst.mockResolvedValue(
        mock<typeof project.$inferSelect>({ ownerId: 'user-a', forkedFrom: null }),
      );
      database.database.query.projectDeletion.findFirst.mockResolvedValue(
        mock<typeof projectDeletion.$inferSelect>({ projectId: projectA }),
      );
      database.database.query.projectInvitation.findFirst.mockResolvedValue(undefined);

      const effective = await service.getEffectivePurposes(exampleId(userIdSchema, 'user-a'), projectA);

      expect(effective.purposes.every((state) => state.refusal === 'project-fenced')).toBe(true);
    });

    it('refuses content-bearing purposes for a forked project', async () => {
      const { service, database } = createService({
        noticeVersion: notice,
        decisions: [row(1, 'summary', true), row(2, 'content', true)],
      });
      database.database.query.project.findFirst.mockResolvedValue(
        mock<typeof project.$inferSelect>({ ownerId: 'user-a', forkedFrom: 'publication-a' }),
      );
      database.database.query.projectDeletion.findFirst.mockResolvedValue(undefined);
      database.database.query.projectInvitation.findFirst.mockResolvedValue(undefined);

      const effective = await service.getEffectivePurposes(exampleId(userIdSchema, 'user-a'), projectA);

      expect(allowedPurposes(effective.purposes)).toEqual(['summary']);
      expect(effective.purposes.find((state) => state.purpose === 'content')?.refusal).toBe('project-mixed-source');
    });

    it('refuses content-bearing purposes for a project with an accepted write collaborator', async () => {
      const { service, database } = createService({
        noticeVersion: notice,
        decisions: [row(1, 'summary', true), row(2, 'content', true)],
      });
      database.database.query.project.findFirst.mockResolvedValue(
        mock<typeof project.$inferSelect>({ ownerId: 'user-a', forkedFrom: null }),
      );
      database.database.query.projectDeletion.findFirst.mockResolvedValue(undefined);
      database.database.query.projectInvitation.findFirst.mockResolvedValue(
        mock<typeof projectInvitation.$inferSelect>({ email: 'other@example.com' }),
      );

      const effective = await service.getEffectivePurposes(exampleId(userIdSchema, 'user-a'), projectA);

      expect(allowedPurposes(effective.purposes)).toEqual(['summary']);
      expect(effective.purposes.find((state) => state.purpose === 'content')?.refusal).toBe('project-mixed-source');
    });

    it('refuses a project row that does not exist', async () => {
      const { service, database } = createService({
        noticeVersion: notice,
        decisions: [row(1, 'summary', true)],
      });
      database.database.query.project.findFirst.mockResolvedValue(undefined);
      database.database.query.projectDeletion.findFirst.mockResolvedValue(undefined);
      database.database.query.projectInvitation.findFirst.mockResolvedValue(undefined);

      const effective = await service.getEffectivePurposes(exampleId(userIdSchema, 'user-a'), missingProject);

      expect(allowedPurposes(effective.purposes)).toEqual([]);
    });

    it('lets a paid tier use reuse and training only once it granted them', async () => {
      const { service } = createService({
        noticeVersion: notice,
        tier: 'pro',
        decisions: [row(1, 'content', true), row(2, 'reuse', true)],
      });

      const effective = await service.getEffectivePurposes(exampleId(userIdSchema, 'user-a'));

      expect(allowedPurposes(effective.purposes)).toEqual(['content', 'reuse']);
      expect(effective.purposes.find((state) => state.purpose === 'training')?.refusal).toBe('no-decision');
    });

    it('refuses reuse when the free tier is only the unrecognised-plan fallback', async () => {
      const { service } = createService({
        noticeVersion: notice,
        assured: false,
        decisions: [row(1, 'content', true), row(2, 'reuse', true)],
      });

      const effective = await service.getEffectivePurposes(exampleId(userIdSchema, 'user-a'));

      expect(allowedPurposes(effective.purposes)).toEqual(['content']);
      expect(effective.purposes.find((state) => state.purpose === 'reuse')?.refusal).toBe('tier-unverified');
    });
  });

  describe('recordDecisions', () => {
    it('refuses a submission while no notice is approved', async () => {
      const { service } = createService();

      await expect(
        service.recordDecisions(exampleId(userIdSchema, 'user-a'), { noticeVersion: notice, decisions: [] }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('refuses a submission naming a notice that is no longer in force', async () => {
      const { service, values } = createService({ noticeVersion: notice });

      await expect(
        service.recordDecisions(exampleId(userIdSchema, 'user-a'), {
          noticeVersion: 'observability-notice-2026-09-01',
          decisions: [{ purpose: 'summary', granted: true }],
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(values).not.toHaveBeenCalled();
    });

    it('refuses a submission that names a purpose twice', async () => {
      const { service, values } = createService({ noticeVersion: notice });

      await expect(
        service.recordDecisions(exampleId(userIdSchema, 'user-a'), {
          noticeVersion: notice,
          decisions: [
            { purpose: 'summary', granted: true },
            { purpose: 'summary', granted: false },
          ],
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(values).not.toHaveBeenCalled();
    });

    it('appends a row per decided purpose against the notice in force', async () => {
      const { service, values } = createService({ noticeVersion: notice });

      await service.recordDecisions(exampleId(userIdSchema, 'user-a'), {
        noticeVersion: notice,
        decisions: [
          { purpose: 'summary', granted: true },
          { purpose: 'content', granted: false },
        ],
      });

      expect(values).toHaveBeenCalledExactlyOnceWith([
        { userId: 'user-a', purpose: 'summary', granted: true, noticeVersion: notice },
        { userId: 'user-a', purpose: 'content', granted: false, noticeVersion: notice },
      ]);
    });
  });

  describe('withdrawAll', () => {
    it('appends a withdrawal for every live grant', async () => {
      const { service, database, values } = createService({ noticeVersion: notice });
      database.database.query.telemetryPurposeDecision.findMany.mockResolvedValue(
        resolvesTo([row(1, 'summary', true), row(2, 'content', true)]),
      );

      await service.withdrawAll(exampleId(userIdSchema, 'user-a'));

      expect(values).toHaveBeenCalledExactlyOnceWith([
        { userId: 'user-a', purpose: 'summary', granted: false, noticeVersion: notice },
        { userId: 'user-a', purpose: 'content', granted: false, noticeVersion: notice },
      ]);
    });

    it('writes nothing when the account has decided nothing', async () => {
      const { service, values } = createService({ noticeVersion: notice });

      await service.withdrawAll(exampleId(userIdSchema, 'user-a'));

      expect(values).not.toHaveBeenCalled();
    });
  });

  describe('feedbackGrants', () => {
    const at = Date.parse('2026-10-29T00:00:00.000Z');

    it('answers each account by its last feedback decision at the time asked, and any other account as unknown', async () => {
      const { service, database } = createService();
      database.database.query.telemetryPurposeDecision.findMany.mockResolvedValue([
        { userId: 'user-a', granted: true, decidedAt: new Date(at + 1000) },
        { userId: 'user-a', granted: false, decidedAt: new Date(at + 5000) },
      ] as DecisionRow[]);

      const grants = await service.feedbackGrants(['user-a', 'user-b']);

      expect([at, at + 1000, at + 4999, at + 5000].map((time) => grants('user-a', time))).toEqual([
        'withheld',
        'granted',
        'granted',
        'withheld',
      ]);
      expect(grants('user-b', at + 2000)).toBe('withheld');
      expect(grants('user-c', at + 2000)).toBe('unknown');
    });

    it('asks nothing of the database for no accounts', async () => {
      const { service, database } = createService();

      const grants = await service.feedbackGrants([]);

      expect(database.database.query.telemetryPurposeDecision.findMany).not.toHaveBeenCalled();
      expect(grants('user-a', Date.now())).toBe('unknown');
    });

    it('takes the later of two decisions at the same instant', () => {
      expect(
        grantAt(
          [
            { granted: true, decidedAt: at },
            { granted: false, decidedAt: at },
          ],
          at,
        ),
      ).toBe('withheld');
    });
  });
});
