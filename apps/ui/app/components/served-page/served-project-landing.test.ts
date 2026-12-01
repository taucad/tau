import { describe, expect, it } from 'vitest';
import type { ProjectLocator } from '@taucad/filesystem';
import { servedProjectState } from '#components/served-page/served-project-landing.js';

const workspace = { root: '/srv/parts', directory: 'lamp', projectId: 'proj_lamp' };
const servedLocator: ProjectLocator = {
  backend: 'node',
  storageRootKey: 'node:/srv/parts',
  relativeDirectory: 'lamp',
  path: '/srv/parts',
};
const slugs = { workspaceSlug: 'parts', projectSlug: 'lamp' };

describe('servedProjectState (served-folder TS-3)', () => {
  it('should open while the daemon has not named its folder', () => {
    expect(servedProjectState({ workspace: undefined, projects: [], conflicts: [], error: undefined })).toStrictEqual({
      status: 'opening',
    });
  });

  it('should open the served project by its id once discovery lists it', () => {
    expect(
      servedProjectState({
        workspace,
        projects: [{ id: 'proj_lamp', locator: servedLocator, slugs }],
        conflicts: [],
        error: undefined,
      }),
    ).toStrictEqual({ status: 'open', slugs });
  });

  it('should adopt an empty served folder, which has an identity and no tau.json', () => {
    expect(
      servedProjectState({
        workspace,
        projects: [],
        conflicts: [{ status: 'adoption-required', locator: servedLocator }],
        error: undefined,
      }),
    ).toStrictEqual({ status: 'adopt', locator: servedLocator });
  });

  it('should say why a served folder that is not a project cannot open', () => {
    const state = servedProjectState({
      workspace,
      projects: [],
      conflicts: [{ status: 'invalid', locator: servedLocator }],
      error: undefined,
    });

    expect(state).toMatchObject({ status: 'failed' });
    expect(state.status === 'failed' && state.reason).toContain('lamp');
  });

  it('should keep opening while the listing has not seen the root, and fail with the daemon’s error', () => {
    expect(servedProjectState({ workspace, projects: [], conflicts: [], error: undefined })).toStrictEqual({
      status: 'opening',
    });
    expect(
      servedProjectState({ workspace: undefined, projects: [], conflicts: [], error: new Error('no answer') }),
    ).toStrictEqual({ status: 'failed', reason: 'no answer' });
  });
});
