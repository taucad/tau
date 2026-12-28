import { describe, expect, it, vi } from 'vitest';
import type { MetricsService } from '@taucad/api-observability/metrics';
import { GitRequestStages } from '#api/git/git-request-stages.js';

const clock = () => {
  const samples: Array<{ stage: unknown; operation: unknown; seconds: number }> = [];
  const metrics = {
    gitRequestStageDuration: {
      record: (seconds: number, attributes: Readonly<Record<string, unknown>>) => {
        samples.push({
          stage: attributes['tau.git.request.stage'],
          operation: attributes['tau.git.operation'],
          seconds,
        });
      },
    },
  } as unknown as MetricsService;
  return { samples, stages: new GitRequestStages({ metrics, operation: 'receive_pack', elapsedMilliseconds: 40 }) };
};

describe('GitRequestStages', () => {
  it('samples each stage once, sign-in from the time the request had already waited', () => {
    vi.useFakeTimers({ toFake: ['performance', 'Date'] });
    try {
      const { samples, stages } = clock();
      vi.advanceTimersByTime(100);
      stages.enter('storage');
      vi.advanceTimersByTime(500);
      stages.enter('record');
      vi.advanceTimersByTime(30);
      stages.finish();
      stages.finish();

      expect(samples).toEqual([
        { stage: 'sign_in', operation: 'receive_pack', seconds: 0.04 },
        { stage: 'admission', operation: 'receive_pack', seconds: 0.1 },
        { stage: 'storage', operation: 'receive_pack', seconds: 0.5 },
        { stage: 'record', operation: 'receive_pack', seconds: 0.03 },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('samples nothing for the stage a request failed in', () => {
    const { samples, stages } = clock();
    stages.enter('storage');
    stages.fail();
    stages.finish();

    expect(samples.map((sample) => sample.stage)).toEqual(['sign_in', 'admission']);
  });
});
