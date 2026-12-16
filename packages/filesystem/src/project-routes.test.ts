import { describe, expect, it, vi } from 'vitest';
import { checkoutRoute, nodeModulesRoute, parseRoute, policyAtRoot, projectRoute } from '#project-routes.js';
import { tauPathPolicy } from '#path-registry.js';
import { MountTable } from '#mount-table.js';
import { MemoryProvider } from '#backend/memory-provider.js';
import { ProviderRegistry } from '#provider-registry.js';
import { ResourceQueue } from '#resource-queue.js';
import { ChangeEventBus } from '#change-event-bus.js';
import { WorkspaceFileService } from '#workspace-file-service.js';
import { migratedRouteKeys } from '#testing/route-keys.js';
import { exampleCheckoutId } from '#testing/example-ids.js';

/**
 * The route grammar and the mount kind that replaces reading it back out of a
 * prefix (charter D10).
 *
 * The behaviour pins mount a prefix that *spells* a project route while its
 * `kind` says otherwise: the route assertion and the lock-owner lookup must
 * follow the kind, which is what proves they no longer parse the prefix.
 */

/* A route id: the migrated key of a project id, as every route's is until working copies are minted. */
const projectId = migratedRouteKeys('proj_rrrrrrrrrrrrrrrrrrrrr').routeId;

async function createService() {
  const providerRegistry = new ProviderRegistry({ databasePrefix: 'tau-project-routes-test' });
  const provider = await providerRegistry.getProvider({ backend: 'memory', storageRootKey: 'memory:0' });
  const mountTable = new MountTable();
  mountTable.mount('/', provider, { class: 'authored', backend: 'memory', storageRootKey: 'memory:0' });
  const resourceQueue = new ResourceQueue();
  const service = new WorkspaceFileService({
    providerRegistry,
    resourceQueue,
    eventBus: new ChangeEventBus(),
    mountTable,
  });
  return { service, provider, mountTable, resourceQueue };
}

describe('ProjectRoutes', () => {
  it('classifies every product route, its descendants and everything it does not claim', () => {
    expect(parseRoute('/')).toEqual({ kind: 'root', rest: '' });
    expect(parseRoute(projectRoute(projectId))).toEqual({
      kind: 'project',
      id: projectId,
      rest: '',
      head: projectRoute(projectId),
    });
    expect(parseRoute(`${projectRoute(projectId)}/src/main.ts`)).toEqual({
      kind: 'project',
      id: projectId,
      rest: 'src/main.ts',
      head: projectRoute(projectId),
    });
    expect(parseRoute(checkoutRoute(projectId, exampleCheckoutId('candidate')))).toEqual({
      kind: 'checkout',
      id: `${projectId}/candidate`,
      rest: '',
      head: checkoutRoute(projectId, exampleCheckoutId('candidate')),
    });
    /* OQ6: a checkout's identity is its working copy's key and its id, so its descendants keep both. */
    expect(parseRoute(`${checkoutRoute(projectId, exampleCheckoutId('candidate'))}/src/main.ts`)).toEqual({
      kind: 'checkout',
      id: `${projectId}/candidate`,
      rest: 'src/main.ts',
      head: checkoutRoute(projectId, exampleCheckoutId('candidate')),
    });
    expect(parseRoute(`/checkouts/${projectId}`)).toEqual({ kind: 'other', rest: '' });
    expect(parseRoute('/previews/card-a')).toEqual({
      kind: 'preview',
      id: 'card-a',
      rest: '',
      head: '/previews/card-a',
    });
    expect(parseRoute(nodeModulesRoute)).toEqual({ kind: 'node_modules', rest: '' });
    expect(parseRoute(`${nodeModulesRoute}/three/index.d.ts`)).toEqual({
      kind: 'node_modules',
      rest: 'three/index.d.ts',
    });
    expect(parseRoute('/projects')).toEqual({ kind: 'other', rest: '' });
    expect(parseRoute('/cube-design/main.ts')).toEqual({ kind: 'other', rest: '' });
  });

  it('should rebase project paths only when the view is rooted above them', () => {
    const workspacePolicy = policyAtRoot(tauPathPolicy, '/');
    // eslint-disable-next-line no-restricted-syntax -- Exact retired spelling reproduces the authority-boundary regression.
    const reserved = ['.tau', 'revisions', 'secret'].join('/');

    expect(workspacePolicy.classify(`projects/alpha/${reserved}`)).toEqual(tauPathPolicy.classify(reserved));
    expect(workspacePolicy.classify(`checkouts/${projectId}/candidate/exports/model.step`)).toEqual(
      tauPathPolicy.classify('exports/model.step'),
    );
    expect(workspacePolicy.classify('previews/card/thumbnail.webp')).toEqual(tauPathPolicy.classify('thumbnail.webp'));
    expect(workspacePolicy.classify('projects/alpha')).toEqual(tauPathPolicy.classify('projects/alpha'));
    expect(workspacePolicy.classify('home.txt')).toEqual(tauPathPolicy.classify('home.txt'));
    expect(policyAtRoot(tauPathPolicy, projectRoute(projectId))).toBe(tauPathPolicy);
  });
});

describe('MountEntry.kind', () => {
  it('derives the kind and route id from the prefix', () => {
    const mountTable = new MountTable();
    mountTable.mount('/', new MemoryProvider(), { class: 'authored', backend: 'memory' });
    mountTable.mount(projectRoute(projectId), new MemoryProvider(), { class: 'authored', backend: 'memory' });
    mountTable.mount(nodeModulesRoute, new MemoryProvider(), { class: 'derived', backend: 'opfs' });

    expect(mountTable.getExactMount('/')).toMatchObject({ kind: 'root', routeId: undefined });
    expect(mountTable.getExactMount(projectRoute(projectId))).toMatchObject({
      kind: 'project',
      routeId: projectId,
    });
    expect(mountTable.getExactMount(nodeModulesRoute)).toMatchObject({
      kind: 'node_modules',
      routeId: undefined,
    });
  });

  it('keeps the kind the caller declared over the one the prefix spells', () => {
    const mountTable = new MountTable();
    mountTable.mount(projectRoute(projectId), new MemoryProvider(), {
      class: 'authored',
      backend: 'memory',
      kind: 'other',
    });

    expect(mountTable.getExactMount(projectRoute(projectId))).toMatchObject({ kind: 'other' });
  });

  it('refuses a route whose mount is not a project mount, so the assertion reads the kind', async () => {
    const { service, provider, mountTable } = await createService();
    try {
      mountTable.mount(projectRoute(projectId), provider, {
        class: 'authored',
        backend: 'memory',
        storageRootKey: 'memory:0',
        providerBasePath: 'cube-design',
        kind: 'other',
      });

      await expect(service.readFile(`${projectRoute(projectId)}/main.ts`)).rejects.toThrow(
        expect.objectContaining({ code: 'UNBOUND_PROJECT_ROUTE' }),
      );
    } finally {
      service.dispose();
    }
  });

  /* The positive control is `flat workspace layout locks` in
   * `workspace-file-service.test.ts`: the same write under a derived `project`
   * kind does take the `project:<id>` lock. */
  it('leaves a physical write unlocked by a project whose mount kind says it is not one', async () => {
    const { service, provider, mountTable, resourceQueue } = await createService();
    try {
      await provider.mkdir('cube-design', { recursive: true });
      mountTable.mount(projectRoute(projectId), provider, {
        class: 'authored',
        backend: 'memory',
        storageRootKey: 'memory:0',
        providerBasePath: 'cube-design',
        kind: 'other',
      });
      const queueForClaims = vi.spyOn(resourceQueue, 'queueForClaims');

      await service.writeFile('/cube-design/main.ts', 'physical route');

      expect(queueForClaims.mock.calls.at(-1)?.[0].filter(({ key }) => key.startsWith('project:'))).toEqual([]);
    } finally {
      service.dispose();
    }
  });
});

describe('the head of an id route', () => {
  it('should name the head a path lies under, and nothing for any other path', () => {
    expect(parseRoute(`${projectRoute(projectId)}/src/main.ts`).head).toBe(projectRoute(projectId));
    expect(parseRoute(checkoutRoute(projectId, exampleCheckoutId('chk_one'))).head).toBe(
      checkoutRoute(projectId, exampleCheckoutId('chk_one')),
    );
    expect(parseRoute('/projects').head).toBeUndefined();
    expect(parseRoute(`${nodeModulesRoute}/pkg`).head).toBeUndefined();
    expect(parseRoute('/scratch/a').head).toBeUndefined();
  });
});
