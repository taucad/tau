// @vitest-environment node
// oxlint-disable-next-line import/no-unassigned-import -- Side-effect import to polyfill IndexedDB for the real provider.
import 'fake-indexeddb/auto';
import { ChangeEventBus, MountTable, ProviderRegistry, ResourceQueue, WorkspaceFileService } from '@taucad/filesystem';
import type { ChangeEvent } from '@taucad/filesystem';
import { projectIdSchema, workingCopyIdSchema } from '@taucad/project-core/project-id';
import { afterEach, describe, expect, it } from 'vitest';
// oxlint-disable-next-line no-restricted-imports -- Node-only fixture tests run without browser aliases.
import { writeProjectionFile } from './filesystem-projection-writer.ts';

const services: WorkspaceFileService[] = [];

afterEach(() => {
  for (const service of services.splice(0)) {
    service.dispose();
  }
});

describe('writeProjectionFile', () => {
  /* W7: the app mounts a working copy at its row's key, a minted `wc_` key the project id does not spell. A peer's
   * notice names its logical path, so an independent writer that mounted at the project id's migrated key would name a
   * route the app does not serve, and the app would drop the notice. */
  it("should write under the row's minted route, where a peer document sees the change", async () => {
    const databasePrefix = 'projection-writer-minted-route';
    const projectId = projectIdSchema.parse('proj_aaaaaaaaaaaaaaaaaaaaa');
    const workingCopyId = workingCopyIdSchema.parse('wc_bbbbbbbbbbbbbbbbbbbbb');
    const project = { workingCopyId, projectId, backend: 'indexeddb', providerBasePath: 'minted' } as const;
    const eventBus = new ChangeEventBus();
    const app = new WorkspaceFileService({
      providerRegistry: new ProviderRegistry({ databasePrefix }),
      resourceQueue: new ResourceQueue(),
      eventBus,
      mountTable: new MountTable(),
    });
    services.push(app);
    await app.configureProjectRoots({ projects: [{ ...project, routeId: workingCopyId }], roots: [] });
    const seen = Promise.withResolvers<ChangeEvent>();
    const unsubscribe = eventBus.subscribe((event) => {
      if (event.type === 'changeSet') {
        for (const entry of event.entries) {
          if (entry.type === 'fileWritten') {
            seen.resolve(entry);
          }
        }
      } else if (event.type === 'fileWritten') {
        seen.resolve(event);
      }
    });

    try {
      const receipt = await writeProjectionFile({ ...project, databasePrefix }, 'tau.json', '{}');

      expect(receipt.providerBasePath).toBe('minted');
      expect(await seen.promise).toMatchObject({ type: 'fileWritten', path: `/projects/${workingCopyId}/tau.json` });
    } finally {
      unsubscribe();
    }
  });
});
