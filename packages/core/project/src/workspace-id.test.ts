import { describe, expect, it } from 'vitest';

import { generateWorkspaceId, workspaceIdSchema } from '#workspace-id.js';

/* A workspace id is minted by Tau alone: `wsp_` and 21 letters or digits. */
describe('workspace ids', () => {
  it('should mint an id the kind reads', () => {
    const minted = generateWorkspaceId();

    expect(minted).toMatch(/^wsp_[\dA-Za-z]{21}$/u);
    expect(workspaceIdSchema.parse(minted)).toBe(minted);
  });

  it.each([
    ['an empty id', ''],
    ['another kind of id', 'proj_abcdefghijklmnopqrstu'],
    ['a short body', 'wsp_abc'],
    ['a body with a dash', 'wsp_abcdefghij-lmnopqrstu'],
  ])('should refuse %s', (_case, workspaceId) => {
    const result = workspaceIdSchema.safeParse(workspaceId);

    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe('Expected a workspace id: wsp_ followed by 21 letters or digits.');
  });
});
