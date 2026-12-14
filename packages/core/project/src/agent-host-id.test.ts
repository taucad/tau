import { describe, expect, it } from 'vitest';

import { agentHostIdSchema, desktopAgentHostId, originAgentHostId } from '#agent-host-id.js';

/* An agent host id is opaque: two reserved names, a loopback daemon's origin, or a paired device's id. */
describe('agent host ids', () => {
  it('should name the two reserved hosts', () => {
    expect(originAgentHostId).toBe('origin');
    expect(desktopAgentHostId).toBe('desktop');
  });

  it.each([
    ['the daemon that served the page', 'origin'],
    ['the desktop launcher', 'desktop'],
    ['a loopback daemon', 'loopback:http://127.0.0.1:4100'],
    ['a paired device', '7c9e6679-7425-40de-944b-e07fc1f90ae7'],
    ['256 characters', 'h'.repeat(256)],
  ])('should accept %s', (_case, hostId) => {
    expect(agentHostIdSchema.parse(hostId)).toBe(hostId);
  });

  it.each([
    ['an empty id', '', ['too_small']],
    ['257 characters', 'h'.repeat(257), ['too_big']],
  ])('should refuse %s', (_case, hostId, codes) => {
    const result = agentHostIdSchema.safeParse(hostId);

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.code)).toEqual(codes);
  });
});
