import { describe, expect, it } from 'vitest';

import {
  durableEventIdSchema,
  durableStreamIdSchema,
  generateDurableEventId,
  generateDurableStreamId,
  generateJobId,
  jobArtifactIdSchema,
  jobAttemptIdSchema,
  jobIdSchema,
  jobOrchestratorRunIdSchema,
  jobProviderIdSchema,
  jobRunnerIdSchema,
  legacyJobProjectIdSchema,
  storedDurableEventIdSchema,
  storedDurableStreamIdSchema,
} from '#job-ids.js';

describe('job ids', () => {
  it('should mint job, stream and event ids with their prefixes', () => {
    expect(generateJobId()).toMatch(/^job_[\dA-Za-z]{21}$/u);
    expect(generateDurableStreamId()).toMatch(/^str_[\dA-Za-z]{21}$/u);
    expect(generateDurableEventId()).toMatch(/^evt_[\dA-Za-z]{21}$/u);
  });

  it('should accept job ids another coordinator chooses', () => {
    for (const value of ['job-1', 'job-1700000000000-1', `job_${'a'.repeat(21)}`, 'x'.repeat(256)]) {
      expect(jobIdSchema.safeParse(value).success).toBe(true);
    }
  });

  it('should refuse job ids that are empty, too long or path-like', () => {
    for (const value of ['', 'x'.repeat(257), 'job/1', '..', 'job 1']) {
      expect(jobIdSchema.safeParse(value).success).toBe(false);
    }
  });

  it('should bound attempt, artifact and runner ids by length only', () => {
    for (const schema of [jobAttemptIdSchema, jobArtifactIdSchema, jobRunnerIdSchema]) {
      expect(schema.safeParse('attempt 1/with:any chars').success).toBe(true);
      expect(schema.safeParse('x'.repeat(256)).success).toBe(true);
      expect(schema.safeParse('').success).toBe(false);
      expect(schema.safeParse('x'.repeat(257)).success).toBe(false);
    }
  });

  it("should accept a job's stream and a project's revision stream", () => {
    expect(durableStreamIdSchema.safeParse(`str_${'a'.repeat(21)}`).success).toBe(true);
    expect(durableStreamIdSchema.safeParse(`revision:proj_${'a'.repeat(21)}`).success).toBe(true);
    expect(durableStreamIdSchema.safeParse('revision/x').success).toBe(false);
  });

  it('should accept only minted event ids', () => {
    expect(durableEventIdSchema.safeParse(`evt_${'a'.repeat(21)}`).success).toBe(true);
    expect(durableEventIdSchema.safeParse('event-1').success).toBe(false);
    expect(durableEventIdSchema.safeParse(`evt_${'a'.repeat(20)}`).success).toBe(false);
  });

  it('should read a stored event or stream id as it was written', () => {
    const minted = `evt_${'a'.repeat(21)}`;
    expect(storedDurableEventIdSchema.parse(minted)).toBe(minted);
    for (const value of ['event-1', 'evt 1/with:any chars', 'x'.repeat(8192)]) {
      expect(storedDurableEventIdSchema.parse(value)).toBe(value);
    }
    expect(storedDurableStreamIdSchema.parse('stream/legacy 1')).toBe('stream/legacy 1');
    for (const schema of [storedDurableEventIdSchema, storedDurableStreamIdSchema]) {
      expect(schema.safeParse('').success).toBe(false);
      expect(schema.safeParse('x'.repeat(8193)).success).toBe(false);
    }
  });

  it('should read a stored project id, provider id and orchestrator run id as it was written', () => {
    for (const value of ['p', 'my project', 'proj/legacy:1 é', 'x'.repeat(8192)]) {
      expect(legacyJobProjectIdSchema.parse(value)).toBe(value);
      expect(jobOrchestratorRunIdSchema.parse(value)).toBe(value);
      expect(jobProviderIdSchema.parse(value)).toBe(value);
    }
    expect(jobProviderIdSchema.parse('x'.repeat(50 * 1024 * 1024))).toHaveLength(50 * 1024 * 1024);
    for (const schema of [legacyJobProjectIdSchema, jobOrchestratorRunIdSchema, jobProviderIdSchema]) {
      expect(schema.safeParse('').success).toBe(false);
    }
    expect(legacyJobProjectIdSchema.safeParse('x'.repeat(8193)).success).toBe(false);
    expect(jobOrchestratorRunIdSchema.safeParse('x'.repeat(8193)).success).toBe(false);
  });
});
