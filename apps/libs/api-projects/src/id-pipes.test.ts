import { BadRequestException, NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { generateProjectId } from '@taucad/project-core/project-id';
import { generateProjectShareId, generatePublicationId } from '@taucad/project-core/publication-id';
import { projectIdPipe, publicationIdPipe, shareIdPipe } from '#id-pipes.js';

describe('route id params', () => {
  it('should hand a route its project id as the kind', () => {
    const projectId = generateProjectId();

    expect(projectIdPipe.transform(projectId)).toBe(projectId);
  });

  it.each(['p1', '..', 'wc_a00000000000000000000', 'proj_short'])(
    'should refuse %j as a project id with 400 PROJECT_ID_INVALID',
    (value) => {
      expect(() => projectIdPipe.transform(value)).toThrow(BadRequestException);
      expect(() => projectIdPipe.transform(value)).toThrow(
        expect.objectContaining({ response: { code: 'PROJECT_ID_INVALID', message: 'Not a project id' } }) as Error,
      );
    },
  );

  it('should answer a malformed link or publication id as not found, as an unknown one is', () => {
    expect(shareIdPipe.transform(generateProjectShareId())).toMatch(/^shr_/u);
    expect(publicationIdPipe.transform(generatePublicationId())).toMatch(/^pub_/u);
    expect(() => shareIdPipe.transform(generatePublicationId())).toThrow(NotFoundException);
    expect(() => publicationIdPipe.transform('pub_x')).toThrow(NotFoundException);
  });
});
