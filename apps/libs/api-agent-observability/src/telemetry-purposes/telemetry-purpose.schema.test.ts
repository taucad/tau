import { describe, expect, it } from 'vitest';
import { generateProjectId } from '@taucad/project-core/project-id';
import { telemetryPurposesQuerySchema } from '#telemetry-purposes/telemetry-purpose.schema.js';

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
