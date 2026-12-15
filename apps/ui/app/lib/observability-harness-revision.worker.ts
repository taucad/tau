import { ChangeEventBus, MountTable, ProviderRegistry, ResourceQueue, WorkspaceFileService } from '@taucad/filesystem';
import { createMemoryProvider } from '@taucad/filesystem/backend';
import { projectIdSchema } from '@taucad/project-core/project-id';
import { createIsomorphicGitRevisionPort } from '@taucad/revisions';
import {
  createCheckoutRoutes,
  createWorkerRevisionRegistry,
  versionedChangePaths,
} from '#machines/file-manager.worker.revisions.js';

// Same browser revision root and Git adapter as the file manager, with an isolated in-memory authority.
// No project, credentials or filesystem capability from the application is handed to this worker.
const provider = await createMemoryProvider();
const mountTable = new MountTable();
const eventBus = new ChangeEventBus();
const service = new WorkspaceFileService({
  providerRegistry: new ProviderRegistry(),
  resourceQueue: new ResourceQueue(),
  eventBus,
  mountTable,
});
const registry = createWorkerRevisionRegistry({
  createPort: async (copy) =>
    createIsomorphicGitRevisionPort({
      filesystem: service.createRootedFileSystem(`/projects/${copy.key}`, undefined, { placeholders: 'raw' }),
      checkouts: createCheckoutRoutes({ mountTable, fileService: service })(copy),
    }),
  filesystem: (root) => service.createRootedFileSystem(root, undefined, { placeholders: 'raw' }),
  completeChanges: true,
  observe: (root, onChanged) =>
    eventBus.subscribe((event) => {
      const paths = versionedChangePaths(event, root);
      if (paths.length > 0) {
        onChanged(paths);
      }
    }),
});
globalThis.addEventListener('message', ({ data }: MessageEvent<unknown>) => {
  if (
    typeof data !== 'object' ||
    data === null ||
    !('type' in data) ||
    data.type !== 'revisionsConnect' ||
    !('projectId' in data) ||
    !('port' in data) ||
    !(data.port instanceof MessagePort)
  ) {
    return;
  }
  /* The harness mints a disposable project id for its in-memory project; anything else is not the harness's. */
  const projectId = projectIdSchema.safeParse(data.projectId);
  if (!projectId.success) {
    return;
  }
  mountTable.mount(`/projects/${projectId.data}`, provider, {
    class: 'authored',
    backend: 'memory',
    storageRootKey: `memory:${projectId.data}`,
  });
  registry.connect(data.port, projectId.data);
});
