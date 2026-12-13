import { describe, expect, it } from 'vitest';
import { generateProjectId } from '@taucad/project-core/project-id';
import {
  effectiveTelemetryPurposesSchema,
  telemetryPurposesQuerySchema,
} from '#telemetry-purposes/telemetry-purpose.schema.js';

describe('telemetryPurposesQuerySchema', () => {
  it('reads the purposes of one project, or of the account', () => {
    const projectId = generateProjectId();

    expect(telemetryPurposesQuerySchema.parse({ projectId })).toEqual({ projectId });
    expect(telemetryPurposesQuerySchema.parse({})).toEqual({});
  });

  it.each(['project-a', 'proj_abc', ''])('refuses %j as the project it reads', (projectId) => {
    expect(telemetryPurposesQuerySchema.safeParse({ projectId })).toMatchObject({
      success: false,
      error: { issues: [expect.objectContaining({ path: ['projectId'] })] },
    });
  });
});

describe('effectiveTelemetryPurposesSchema', () => {
  const answer = { epoch: 'epoch-1', purposes: [] };

  it('names the project it was scoped to by its project id', () => {
    const projectId = generateProjectId();

    expect(effectiveTelemetryPurposesSchema.parse({ ...answer, projectId })).toEqual({ ...answer, projectId });
    expect(effectiveTelemetryPurposesSchema.parse(answer)).toEqual(answer);
  });

  it.each(['project-a', 'wc_abc', ''])('refuses %j as the project it names', (projectId) => {
    expect(effectiveTelemetryPurposesSchema.safeParse({ ...answer, projectId })).toMatchObject({
      success: false,
      error: { issues: [expect.objectContaining({ path: ['projectId'] })] },
    });
  });
});
