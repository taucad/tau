import { workingCopyIdSchema } from '@taucad/project-core/project-id';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { createActor, waitFor, createCallbackLogic } from 'xstate';
import { importGitHubMachine } from '#machines/import-github.machine.js';
import type { ImportGitHubClient } from '#machines/import-github.machine.js';
import { fromSafeAsync } from '@taucad/ui-core/lib/xstate.lib';

const createdRouteKey = workingCopyIdSchema.parse('wc_created00000000000000');

/* The client the route hands in; each test provides the actors that would call it. */
const githubClient: ImportGitHubClient = {
  getRepository: vi.fn(async () => ({
    avatarUrl: 'https://avatar.url',
    description: 'Test repo',
    stars: 10,
    forks: 5,
    watchers: 3,
    license: 'MIT',
    defaultBranch: 'main',
    isPrivate: false,
    lastUpdated: '2024-01-01',
  })),
  listBranches: vi.fn(async () => ({
    branches: [{ name: 'main', sha: 'abc', updatedAt: 1000 }],
    hasMore: false,
    endCursor: undefined,
  })),
  listFiles: vi.fn(async () => [{ path: 'main.ts', size: 100 }]),
  getArchiveUrl: vi.fn(
    ({ owner, repo }: { owner: string; repo: string }) =>
      `http://localhost:4000/v1/repositories/archive?provider=github&owner=${encodeURIComponent(owner)}&repo=${encodeURIComponent(repo)}&ref=main`,
  ),
  getAuthHeaders: vi.fn(() => ({ 'User-Agent': 'test' })),
};

vi.mock('jszip', () => ({
  default: {
    loadAsync: vi.fn(async () => ({ files: {} })),
  },
}));

const stubMetadata = {
  avatarUrl: 'https://avatar.url' as string | undefined,
  description: 'Test repo' as string | undefined,
  stars: 10,
  forks: 5,
  watchers: 3,
  license: 'MIT' as string | undefined,
  defaultBranch: 'main',
  isPrivate: false,
  lastUpdated: '2024-01-01',
};

const stubBranches = [{ name: 'main', sha: 'abc', updatedAt: 1000 }];
const stubFiles = [{ path: 'main.ts', size: 100 }];

function createTestActor(options?: {
  owner?: string;
  repo?: string;
  ref?: string;
  path?: string;
  mainFile?: string;
  onWorkerInput?: (input: { root: string }) => void;
  onCreateInput?: (input: { path: string; mainFile: string }) => void;
  downloadThrows?: boolean;
  downloadTooLarge?: boolean;
  metadataFailure?: Error;
  branchesFailure?: Error;
}) {
  const machine = importGitHubMachine.provide({
    actors: {
      getRepoMetadataActor: fromSafeAsync(async () => {
        if (options?.metadataFailure !== undefined) {
          throw options.metadataFailure;
        }
        return { type: 'metadataRetrieved', metadata: stubMetadata };
      }),
      getBranchesActor: fromSafeAsync(async () => {
        if (options?.branchesFailure !== undefined) {
          throw options.branchesFailure;
        }
        return {
          type: 'branchesRetrieved',
          branches: stubBranches,
          hasMore: false as boolean,
          endCursor: undefined as string | undefined,
        };
      }),
      getFilesActor: fromSafeAsync(async () => {
        return { type: 'filesRetrieved', files: stubFiles };
      }),
      importWorkerActor: createCallbackLogic(({ sendBack, input }) => {
        options?.onWorkerInput?.(input as { root: string });
        if (options?.downloadTooLarge) {
          queueMicrotask(() => {
            sendBack({
              type: 'workerError',
              message: 'The repository download is larger than the 256 MB import limit.',
              phase: 'download',
              reason: 'tooLarge',
            });
          });
        } else if (options?.downloadThrows) {
          queueMicrotask(() => {
            sendBack({ type: 'workerError', message: 'download failed', phase: 'download' });
          });
        } else {
          queueMicrotask(() => {
            sendBack({
              type: 'workerExtractComplete',
              filePaths: ['main.ts'],
              files: [{ path: 'main.ts', size: 3 }],
            });
          });
        }
        // Noop cleanup
        return () => undefined;
      }),
      createProjectActor: fromSafeAsync(async ({ input }: { input: { path: string; mainFile: string } }) => {
        options?.onCreateInput?.(input);
        return { type: 'projectCreated', routeKey: createdRouteKey };
      }),
    },
    delays: {
      debounceDelay: 0,
    },
  });

  return createActor(machine, {
    input: {
      githubClient,
      owner: options?.owner,
      repo: options?.repo,
      ref: options?.ref,
      path: options?.path,
      mainFile: options?.mainFile,
    },
  });
}

describe('importGitHubMachine', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('initial state', () => {
    it('should start in enteringDetails state with no input', () => {
      const actor = createTestActor();
      actor.start();
      expect(actor.getSnapshot().value).toBe('enteringDetails');
      actor.stop();
    });

    it('should have correct context defaults', () => {
      const actor = createTestActor();
      actor.start();
      const { context } = actor.getSnapshot();
      expect(context.owner).toBe('');
      expect(context.repo).toBe('');
      expect(context.ref).toBe('main');
      expect(context.repoMetadata).toBeUndefined();
      expect(context.branches).toEqual([]);
      expect(context.files.size).toBe(0);
      expect(context.routeKey).toBeUndefined();
      expect(context.error).toBeUndefined();
      actor.stop();
    });
  });

  describe('repository URL parsing', () => {
    it('should transition to checkingRepo on updateRepoUrl', () => {
      const actor = createTestActor();
      actor.start();
      actor.send({ type: 'updateRepoUrl', url: 'https://github.com/test/repo' });
      expect(actor.getSnapshot().value).toBe('checkingRepo');
      actor.stop();
    });

    it('should parse valid GitHub URL and set owner/repo', () => {
      const actor = createTestActor();
      actor.start();
      actor.send({ type: 'updateRepoUrl', url: 'https://github.com/myorg/myrepo' });
      const { context } = actor.getSnapshot();
      expect(context.owner).toBe('myorg');
      expect(context.repo).toBe('myrepo');
      actor.stop();
    });
  });

  describe('fetching repo info', () => {
    it('should fetch repo info with valid owner/repo from input', async () => {
      const actor = createTestActor({ owner: 'test', repo: 'repo' });
      actor.start();

      // With debounceDelay: 0, should quickly move through checkingRepo -> fetchingRepoInfo
      await waitFor(actor, (s) => s.value === 'enteringDetails', { timeout: 5000 });

      const { context } = actor.getSnapshot();
      expect(context.repoMetadata).toBeDefined();
      expect(context.repoMetadata?.description).toBe('Test repo');
      actor.stop();
    });

    it('should set metadata in context', async () => {
      const actor = createTestActor({ owner: 'test', repo: 'repo' });
      actor.start();
      await waitFor(actor, (s) => s.value === 'enteringDetails' && s.context.repoMetadata !== undefined, {
        timeout: 5000,
      });
      const { context } = actor.getSnapshot();
      expect(context.repoMetadata?.stars).toBe(10);
      expect(context.repoMetadata?.license).toBe('MIT');
      expect(context.repoMetadata?.defaultBranch).toBe('main');
      actor.stop();
    });

    it('should set branches from branchesRetrieved', async () => {
      const actor = createTestActor({ owner: 'test', repo: 'repo' });
      actor.start();
      await waitFor(actor, (s) => s.value === 'enteringDetails' && s.context.branches.length > 0, { timeout: 5000 });
      expect(actor.getSnapshot().context.branches).toEqual(stubBranches);
      actor.stop();
    });

    it('should set repo files from filesRetrieved', async () => {
      const actor = createTestActor({ owner: 'test', repo: 'repo' });
      actor.start();
      await waitFor(actor, (s) => s.value === 'enteringDetails' && s.context.repoFiles.length > 0, { timeout: 5000 });
      expect(actor.getSnapshot().context.repoFiles).toEqual(stubFiles);
      actor.stop();
    });
  });

  describe('metadata failures', () => {
    it.each([
      [404, /couldn't find a public repository at this address/u, 'notFound'],
      [403, /rate limit for public reads/u, 'rateLimited'],
      [429, /rate limit for public reads/u, 'rateLimited'],
      [500, /couldn't read this repository from GitHub/u, 'failed'],
    ])('should explain a %i from GitHub without its raw message', async (status, message, failure) => {
      const refusal = Object.assign(new Error('Not Found - https://docs.github.com/rest/repos/repos'), { status });
      const actor = createTestActor({ owner: 'octo', repo: 'private', metadataFailure: refusal });
      actor.start();

      const snapshot = await waitFor(actor, (state) => state.context.error !== undefined);

      expect(snapshot.context.error?.message).toMatch(message);
      expect(snapshot.context.error?.message).not.toContain('docs.github.com');
      expect(snapshot.context.error).toMatchObject({ failure });
      actor.stop();
    });

    it('should not ask to check the address when GitHub fails for another reason', async () => {
      const refusal = Object.assign(new Error('Server Error'), { status: 502 });
      const actor = createTestActor({ owner: 'octo', repo: 'part', metadataFailure: refusal });
      actor.start();

      const snapshot = await waitFor(actor, (state) => state.context.error !== undefined);

      expect(snapshot.context.error?.message).not.toMatch(/address/u);
      actor.stop();
    });
  });

  describe('branch failures', () => {
    it('should mark a branch list this server is not configured to provide', async () => {
      const refusal = Object.assign(new Error('GitHub branch listing is not configured on this server.'), {
        status: 503,
        code: 'GITHUB_API_TOKEN_UNAVAILABLE',
      });
      const actor = createTestActor({ owner: 'octo', repo: 'part', branchesFailure: refusal });
      actor.start();

      const snapshot = await waitFor(
        actor,
        (state) => state.value === 'enteringDetails' && state.context.fetchErrors.branches !== undefined,
      );

      expect(snapshot.context.fetchErrors.branches).toMatchObject({
        failure: 'serverNotConfigured',
        message: 'GitHub branch listing is not configured on this server.',
      });
      expect(snapshot.context.repoMetadata).toBeDefined();
      expect(snapshot.context.error).toBeUndefined();
      actor.stop();
    });

    it('should keep other branch failures generic', async () => {
      const refusal = Object.assign(new Error('Repository not found.'), { status: 404, code: undefined });
      const actor = createTestActor({ owner: 'octo', repo: 'part', branchesFailure: refusal });
      actor.start();

      const snapshot = await waitFor(
        actor,
        (state) => state.value === 'enteringDetails' && state.context.fetchErrors.branches !== undefined,
      );

      expect(snapshot.context.fetchErrors.branches).not.toMatchObject({ failure: 'serverNotConfigured' });
      actor.stop();
    });
  });

  describe('importing', () => {
    it('should transition to downloading on startImport', async () => {
      const actor = createTestActor({ owner: 'test', repo: 'repo' });
      actor.start();
      await waitFor(actor, (s) => s.value === 'enteringDetails' && s.context.repoMetadata !== undefined, {
        timeout: 5000,
      });
      actor.send({ type: 'startImport' });
      const { value } = actor.getSnapshot();
      expect(['downloading', 'selectingMainFile'].includes(value as string)).toBe(true);
      actor.stop();
    });

    it('should reach selectingMainFile after successful worker extraction', async () => {
      const actor = createTestActor({ owner: 'test', repo: 'repo' });
      actor.start();
      await waitFor(actor, (s) => s.value === 'enteringDetails' && s.context.repoMetadata !== undefined, {
        timeout: 5000,
      });
      actor.send({ type: 'startImport' });
      await waitFor(actor, (s) => s.value === 'selectingMainFile', { timeout: 5000 });

      const { context } = actor.getSnapshot();
      expect(context.importedFilePaths).toEqual(['main.ts']);
      expect(context.files.size).toBe(1);
      expect(context.files.has('main.ts')).toBe(true);
      actor.stop();
    });

    it('should auto-select main file matching CAD extensions from importedFilePaths', async () => {
      const actor = createTestActor({ owner: 'test', repo: 'repo' });
      actor.start();
      await waitFor(actor, (s) => s.value === 'enteringDetails' && s.context.repoMetadata !== undefined, {
        timeout: 5000,
      });
      actor.send({ type: 'startImport' });
      await waitFor(actor, (s) => s.value === 'selectingMainFile', { timeout: 5000 });

      expect(actor.getSnapshot().context.selectedMainFile).toBe('main.ts');
      actor.stop();
    });

    it('should go to error on download failure', async () => {
      const actor = createTestActor({ owner: 'test', repo: 'repo', downloadThrows: true });
      actor.start();
      await waitFor(actor, (s) => s.value === 'enteringDetails' && s.context.repoMetadata !== undefined, {
        timeout: 5000,
      });
      actor.send({ type: 'startImport' });
      await waitFor(actor, (s) => s.value === 'error', { timeout: 5000 });
      expect(actor.getSnapshot().context.error?.message).toContain('download failed');
      actor.stop();
    });

    it('should mark an archive over the import limit as too large', async () => {
      const actor = createTestActor({ owner: 'test', repo: 'repo', downloadTooLarge: true });
      actor.start();
      await waitFor(actor, (s) => s.value === 'enteringDetails' && s.context.repoMetadata !== undefined, {
        timeout: 5000,
      });
      actor.send({ type: 'startImport' });
      const snapshot = await waitFor(actor, (s) => s.value === 'error', { timeout: 5000 });

      expect(snapshot.context.error).toMatchObject({
        failure: 'tooLarge',
        message: 'Import failed (download): The repository download is larger than the 256 MB import limit.',
      });
      actor.stop();
    });

    it('should include phase in error message from worker', async () => {
      const actor = createTestActor({ owner: 'test', repo: 'repo', downloadThrows: true });
      actor.start();
      await waitFor(actor, (s) => s.value === 'enteringDetails' && s.context.repoMetadata !== undefined, {
        timeout: 5000,
      });
      actor.send({ type: 'startImport' });
      await waitFor(actor, (s) => s.value === 'error', { timeout: 5000 });
      expect(actor.getSnapshot().context.error?.message).toContain('download');
      actor.stop();
    });

    it('should recover from error with retry', async () => {
      const actor = createTestActor({ owner: 'test', repo: 'repo', downloadThrows: true });
      actor.start();
      await waitFor(actor, (s) => s.value === 'enteringDetails' && s.context.repoMetadata !== undefined, {
        timeout: 5000,
      });
      actor.send({ type: 'startImport' });
      await waitFor(actor, (s) => s.value === 'error', { timeout: 5000 });
      actor.send({ type: 'retry' });
      expect(actor.getSnapshot().value).toBe('enteringDetails');
      actor.stop();
    });

    it('should return to enteringDetails on cancelDownload during downloading', async () => {
      const actor = createTestActor({ owner: 'test', repo: 'repo' });
      actor.start();
      await waitFor(actor, (s) => s.value === 'enteringDetails' && s.context.repoMetadata !== undefined, {
        timeout: 5000,
      });
      actor.send({ type: 'startImport' });

      const snap = actor.getSnapshot();
      if (snap.value === 'downloading') {
        actor.send({ type: 'cancelDownload' });
        expect(actor.getSnapshot().value).toBe('enteringDetails');
      }
      actor.stop();
    });

    it('should return to enteringDetails on cancelReview from selectingMainFile', async () => {
      const actor = createTestActor({ owner: 'test', repo: 'repo' });
      actor.start();
      await waitFor(actor, (s) => s.value === 'enteringDetails' && s.context.repoMetadata !== undefined, {
        timeout: 5000,
      });
      actor.send({ type: 'startImport' });
      await waitFor(actor, (s) => s.value === 'selectingMainFile', { timeout: 5000 });

      actor.send({ type: 'cancelReview' });

      const { context, value } = actor.getSnapshot();
      expect(value).toBe('enteringDetails');
      expect(context.repoUrl).toBe('');
      expect(context.owner).toBe('');
      expect(context.repo).toBe('');
      expect(context.files.size).toBe(0);
      actor.stop();
    });
  });

  describe('branch and file selection', () => {
    it('should handle selectBranch event', async () => {
      const actor = createTestActor({ owner: 'test', repo: 'repo' });
      actor.start();
      await waitFor(actor, (s) => s.value === 'enteringDetails' && s.context.repoMetadata !== undefined, {
        timeout: 5000,
      });
      actor.send({ type: 'selectBranch', branch: 'develop' });
      expect(actor.getSnapshot().context.selectedBranch).toBe('develop');
      expect(actor.getSnapshot().context.ref).toBe('develop');
      actor.stop();
    });

    it('should handle selectMainFile event', async () => {
      const actor = createTestActor({ owner: 'test', repo: 'repo' });
      actor.start();
      await waitFor(actor, (s) => s.value === 'enteringDetails' && s.context.repoMetadata !== undefined, {
        timeout: 5000,
      });
      actor.send({ type: 'selectMainFile', file: 'custom.ts' });
      expect(actor.getSnapshot().context.selectedMainFile).toBe('custom.ts');
      actor.stop();
    });
  });
  describe('repository folder', () => {
    it('imports the folder from its input and records it on the project', async () => {
      const workerInputs: Array<{ root: string }> = [];
      const createInputs: Array<{ path: string; mainFile: string }> = [];
      const actor = createTestActor({
        owner: 'KittyCAD',
        repo: 'modeling-app',
        path: '/public/kcl-samples/',
        onWorkerInput: (input) => workerInputs.push(input),
        onCreateInput: (input) => createInputs.push(input),
      });
      actor.start();
      await waitFor(actor, (s) => s.value === 'enteringDetails' && s.context.repoMetadata !== undefined, {
        timeout: 5000,
      });
      expect(actor.getSnapshot().context.path).toBe('public/kcl-samples');

      actor.send({ type: 'startImport' });
      await waitFor(actor, (s) => s.value === 'selectingMainFile', { timeout: 5000 });
      actor.send({ type: 'confirmImport' });
      await waitFor(actor, (s) => s.value === 'success', { timeout: 5000 });

      expect(workerInputs).toEqual([expect.objectContaining({ root: 'public/kcl-samples' })]);
      expect(createInputs).toEqual([expect.objectContaining({ path: 'public/kcl-samples', mainFile: 'main.ts' })]);
    });

    it('puts a chosen folder in the import URL and starts the main-file choice over', async () => {
      const actor = createTestActor({ owner: 'KittyCAD', repo: 'modeling-app', mainFile: 'main.ts' });
      const urls: string[] = [];
      actor.on('urlReplaced', (event) => urls.push(event.url));
      actor.start();
      await waitFor(actor, (s) => s.value === 'enteringDetails' && s.context.repoMetadata !== undefined, {
        timeout: 5000,
      });

      actor.send({ type: 'selectFolder', path: 'public/kcl-samples/' });

      expect(actor.getSnapshot().context).toMatchObject({ path: 'public/kcl-samples', selectedMainFile: undefined });
      expect(urls.at(-1)).toBe('/import/github.com/KittyCAD/modeling-app?path=public%2Fkcl-samples');

      actor.send({ type: 'selectFolder', path: '' });
      expect(urls.at(-1)).toBe('/import/github.com/KittyCAD/modeling-app');
    });

    it('takes the ref and folder from a pasted GitHub folder URL', () => {
      const actor = createTestActor();
      actor.start();

      actor.send({
        type: 'updateRepoUrl',
        url: 'https://github.com/KittyCAD/modeling-app/tree/next/public/kcl-samples',
      });

      expect(actor.getSnapshot().context).toMatchObject({
        owner: 'KittyCAD',
        repo: 'modeling-app',
        ref: 'next',
        selectedBranch: 'next',
        path: 'public/kcl-samples',
      });
    });

    it('re-checks the repository when navigation changes only the folder', async () => {
      const actor = createTestActor({ owner: 'KittyCAD', repo: 'modeling-app' });
      actor.start();
      await waitFor(actor, (s) => s.value === 'enteringDetails' && s.context.repoMetadata !== undefined, {
        timeout: 5000,
      });

      actor.send({
        type: 'syncLocation',
        owner: 'KittyCAD',
        repo: 'modeling-app',
        ref: 'main',
        path: 'public/kcl-samples',
        mainFile: '',
      });

      expect(actor.getSnapshot().context.path).toBe('public/kcl-samples');
    });

    it('keeps a requested ref after the repository metadata arrives', async () => {
      const actor = createTestActor({ owner: 'KittyCAD', repo: 'modeling-app', ref: 'next' });
      actor.start();
      const snapshot = await waitFor(
        actor,
        (s) => s.value === 'enteringDetails' && s.context.repoMetadata !== undefined,
        { timeout: 5000 },
      );

      expect(snapshot.context).toMatchObject({ ref: 'next', selectedBranch: 'next' });
    });
  });
});
