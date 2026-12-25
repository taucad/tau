import { describe, expect, it } from 'vitest';
import { projectIdSchema, workingCopyIdSchema } from '@taucad/project-core/project-id';
import { routeKeyFixture } from '#machines/route-key.fixture.js';

describe('routeKeyFixture', () => {
  it('should make a parsed working-copy key from a seed, and the same key for the same seed', () => {
    const key = routeKeyFixture('fixture-a');
    expect(workingCopyIdSchema.parse(key)).toBe(key);
    expect(routeKeyFixture('fixture-a')).toBe(key);
  });

  it('should make the key of a migrated copy, its project id, when asked', () => {
    const key = routeKeyFixture('fixture-b', 'migrated');
    expect(projectIdSchema.parse(key)).toBe('proj_fixtureb0000000000000');
    expect(key).not.toBe(routeKeyFixture('fixture-b'));
  });

  it('should throw when two different seeds reduce to one key', () => {
    routeKeyFixture('proj_collide');
    expect(() => routeKeyFixture('projcollide')).toThrow(/both make wc_projcollide/u);
  });
});
