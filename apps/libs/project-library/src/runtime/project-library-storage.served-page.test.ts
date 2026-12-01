/**
 * The served folder's node root on a page a `tau serve` daemon served (served-folder TS-3): that page has a node host
 * and no node Home, so binding a project under the root names the root's path and never asks for Home's.
 */
import { describe, expect, it, vi } from 'vitest';
import type { ProjectLocator } from '@taucad/filesystem';

/* A served page: the daemon's node host, whose Home is browser storage. */
vi.mock('@taucad/files-ui/filesystem/node-host', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isServedPage: () => true,
  nodeHost: () => ({ kind: 'origin', nodeFs: { connect: vi.fn() } }),
}));

const { locatorToPendingStorage, routeConfigFor } = await import('#runtime/project-library-storage.js');

const served: ProjectLocator = {
  backend: 'node',
  storageRootKey: 'node:/tmp',
  relativeDirectory: 'tau-av4-ws-a',
  path: '/tmp',
};

describe('the served root on a served page (served-folder TS-3)', () => {
  it('binds a project under the served root by the root’s path', () => {
    expect(routeConfigFor('project-a', served)).toEqual({
      projectId: 'project-a',
      backend: 'node',
      path: '/tmp',
      providerBasePath: 'tau-av4-ws-a',
    });
  });

  it('records an operation under the served root by the root’s path', () => {
    expect(locatorToPendingStorage(served)).toEqual({
      backend: 'node',
      path: '/tmp',
      providerBasePath: 'tau-av4-ws-a',
    });
  });
});
