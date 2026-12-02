import { describe, expect, it } from 'vitest';
import { walkConcurrent } from '#project-index/project-indexes.js';

type Tree = Readonly<Record<string, readonly string[]>>;

/** A walk over `tree` that records each visit's start and end, and how many were in flight at most. */
const walkOf = (tree: Tree, delays: Readonly<Record<string, Promise<void>>> = {}) => {
  const events: string[] = [];
  let inFlight = 0;
  let most = 0;
  const visit = async (node: string): Promise<readonly string[]> => {
    events.push(`start ${node}`);
    inFlight += 1;
    most = Math.max(most, inFlight);
    await (delays[node] ?? Promise.resolve());
    inFlight -= 1;
    events.push(`end ${node}`);
    return tree[node] ?? [];
  };
  return { events, visit, most: () => most };
};

describe('walkConcurrent', () => {
  it('should visit every node once, each after the visit that found it', async () => {
    const tree: Tree = { '': ['a', 'b'], a: ['a/1', 'a/2'], b: ['b/1'], 'a/1': ['a/1/x'] };
    const { events, visit } = walkOf(tree);

    await walkConcurrent('', 2, visit);

    const started = events.filter((event) => event.startsWith('start ')).map((event) => event.slice(6));
    expect(started.toSorted()).toEqual(['', 'a', 'a/1', 'a/1/x', 'a/2', 'b', 'b/1']);
    for (const [parent, children] of Object.entries(tree)) {
      for (const child of children) {
        expect(events.indexOf(`end ${parent}`)).toBeLessThan(events.indexOf(`start ${child}`));
      }
    }
  });

  it('should never have more than its limit in flight', async () => {
    const children = Array.from({ length: 40 }, (_, index) => `d${String(index)}`);
    const tree: Tree = { '': children, ...Object.fromEntries(children.map((child) => [child, [`${child}/x`]])) };
    const { visit, most } = walkOf(tree);

    await walkConcurrent('', 3, visit);

    expect(most()).toBe(3);
  });

  it('should go on under a fast directory while a sibling is still slow, not wait level by level', async () => {
    /* `slow` answers once `fast/deep` is visited, or after a fallback: a walk that waits for the whole level first
     * reaches `fast/deep` only after `slow` gave up waiting. */
    let reachedDeep: () => void = () => undefined;
    const deep = new Promise<void>((resolve) => {
      reachedDeep = resolve;
    });
    const fallback = new Promise<void>((resolve) => {
      setTimeout(resolve, 200);
    });
    const tree: Tree = { '': ['slow', 'fast'], fast: ['fast/deep'] };
    const { events, visit } = walkOf(tree, { slow: Promise.race([deep, fallback]) });
    const visiting = async (node: string): Promise<readonly string[]> => {
      if (node === 'fast/deep') {
        reachedDeep();
      }
      return visit(node);
    };

    await walkConcurrent('', 4, visiting);

    expect(events.indexOf('start fast/deep')).toBeLessThan(events.indexOf('end slow'));
  });

  it('should reject with the first failure and start nothing after it', async () => {
    const tree: Tree = { '': ['bad', 'ok'], ok: ['ok/child'] };
    const visited: string[] = [];
    let releaseOk: () => void = () => undefined;
    const okHeld = new Promise<void>((resolve) => {
      releaseOk = resolve;
    });

    const walking = walkConcurrent('', 4, async (node) => {
      visited.push(node);
      if (node === 'bad') {
        /* `ok` answers, finding a child, only after this failure. */
        setTimeout(releaseOk, 0);
        throw new Error('listing failed');
      }
      if (node === 'ok') {
        await okHeld;
      }
      return tree[node] ?? [];
    });
    await expect(walking).rejects.toThrow('listing failed');
    expect(visited).not.toContain('ok/child');
  });

  it('should reject only once the visits in flight have settled', async () => {
    const events: string[] = [];
    const failed = Promise.withResolvers<void>();
    const held = Promise.withResolvers<void>();
    const walking = walkConcurrent('', 4, async (node) => {
      if (node === 'bad') {
        failed.resolve();
        throw new Error('listing failed');
      }
      if (node === 'slow') {
        await held.promise;
        events.push('slow settled');
      }
      return node === '' ? ['bad', 'slow'] : [];
    });
    const settled = (async () => {
      try {
        await walking;
      } catch (error) {
        events.push('rejected');
        throw error;
      }
    })();
    await failed.promise;
    /* A turn of the event loop after the failure: the walk is still waiting for `slow`. */
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    expect(events).toEqual([]);

    held.resolve();

    await expect(settled).rejects.toThrow('listing failed');
    expect(events).toEqual(['slow settled', 'rejected']);
  });

  it.each([0, -1, Number.NaN])('should visit one node at a time, every node, for a limit of %s', async (limit) => {
    const tree: Tree = { '': ['a', 'b'], a: ['a/1'] };
    const { events, visit, most } = walkOf(tree);

    await walkConcurrent('', limit, visit);

    expect(most()).toBe(1);
    expect(events.filter((event) => event.startsWith('start ')).length).toBe(4);
  });
});
