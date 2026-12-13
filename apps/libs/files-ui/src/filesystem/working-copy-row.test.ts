import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateProjectId } from '@taucad/project-core/project-id';
import { cloudProjectOf, knownWorkingCopy, subscribeWorkingCopies } from '#filesystem/working-copy-row.js';
import { mintWorkingCopyFixture } from '#testing/working-copy.fixture.js';
import type { WorkingCopyFixture } from '#testing/working-copy.fixture.js';

/* Route-key cloud identity D2 and I3: a route key becomes a cloud project only through the row, or as a migrated key. */
describe('cloudProjectOf', () => {
  const minted: WorkingCopyFixture[] = [];
  const mint = (options?: Parameters<typeof mintWorkingCopyFixture>[0]): WorkingCopyFixture => {
    const copy = mintWorkingCopyFixture(options);
    minted.push(copy);
    return copy;
  };
  afterEach(() => {
    for (const copy of minted.splice(0)) {
      copy.forget();
    }
  });

  it('should name the project a remembered row holds, never the route key', () => {
    const copy = mint();

    expect(cloudProjectOf(copy.routeKey)).toBe(copy.projectId);
    expect(cloudProjectOf(copy.routeKey)).not.toBe(copy.routeKey);
  });

  it('should name nothing for a minted key whose row is not read, rather than the key', () => {
    const copy = mint({ remember: false });

    expect(knownWorkingCopy(copy.routeKey)).toBeUndefined();
    expect(cloudProjectOf(copy.routeKey)).toBeUndefined();
  });

  it('should read a migrated key, a project id, as its own project', () => {
    const projectId = generateProjectId();

    expect(cloudProjectOf(projectId)).toBe(projectId);
  });

  it('should name nothing for a key that is neither', () => {
    expect(cloudProjectOf('p1')).toBeUndefined();
    expect(cloudProjectOf('')).toBeUndefined();
  });

  it('should tell a subscriber when rows arrive and are forgotten, until it unsubscribes', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeWorkingCopies(listener);
    const copy = mint();

    expect(listener).toHaveBeenCalledTimes(1);
    copy.forget();
    expect(listener).toHaveBeenCalledTimes(2);
    expect(cloudProjectOf(copy.routeKey)).toBeUndefined();
    unsubscribe();
    mint();
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
