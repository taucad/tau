import { describe, expect, it, vi } from 'vitest';
import { createActor, toPromise } from 'xstate';

import { createMemoryProvider } from '@taucad/filesystem/backend';

import { revisionId } from '#algorithms/index.js';
import { createIsomorphicGitRevisionPort } from '#isomorphic-git-adapter.js';
import type { PublishPublicationActorInput, PublishPublicationActorOutput } from '#publish.types.js';
import { createRevisionActors } from '#revision-effects.js';
import type { RevisionFileSystem } from '#revision-effects.js';
import type { RevisionPort } from '#revision-port.js';
import { revisionBranchNameSchema } from '#revision-authority.js';
import { exampleProjectId, examplePublicationId } from '#test/example-ids.js';
import { testIdentity } from '#test/identity.js';

const picture = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3]);
const draft: PublishPublicationActorInput = {
  projectId: exampleProjectId('project-1'),
  projectName: 'Bracket',
  tag: 'v1',
  revisionId: revisionId('rev-1'),
  entryPath: 'main.ts',
};

/** Publishes `rev-1` from a live tree and answers what the host was asked to record. */
const publishFrom = async (
  live: Readonly<{ thumbnail: Uint8Array<ArrayBuffer> | undefined; readHead: RevisionPort['readHead'] }>,
): Promise<PublishPublicationActorInput | undefined> => {
  const filesystem = await createMemoryProvider();
  if (live.thumbnail !== undefined) {
    await filesystem.writeFile('thumbnail.webp', live.thumbnail);
  }
  const publishPublication = vi.fn<(input: PublishPublicationActorInput) => Promise<PublishPublicationActorOutput>>(
    async () => ({
      publicationId: examplePublicationId('pub-1'),
      url: 'https://tau.new/s/tau~shr_1',
      visibility: 'public',
    }),
  );
  const actors = createRevisionActors({
    identity: testIdentity,
    port: { ...createIsomorphicGitRevisionPort({ filesystem }), readHead: live.readHead },
    projectId: exampleProjectId('project-1'),
    filesystem: async () => Object.create(filesystem) as RevisionFileSystem,
    completeChanges: false,
    publishPublication,
  });
  const running = createActor(actors.publish.createPublication, { input: draft });
  running.start();
  await toPromise(running);
  return publishPublication.mock.calls[0]?.[0];
};

const headAt =
  (id: string): RevisionPort['readHead'] =>
  async () => ({ branch: revisionBranchNameSchema.parse('main'), head: revisionId(id) });

describe('the thumbnail a publish carries', () => {
  it('sends the generated thumbnail when the open files are the published revision', async () => {
    await expect(publishFrom({ thumbnail: picture, readHead: headAt('rev-1') })).resolves.toStrictEqual({
      ...draft,
      thumbnail: picture,
    });
  });

  it('sends none for a revision the open files are not on, which the picture may be ahead of', async () => {
    await expect(publishFrom({ thumbnail: picture, readHead: headAt('rev-2') })).resolves.toStrictEqual(draft);
  });

  it('publishes without one when the project has none, or it cannot be read', async () => {
    await expect(publishFrom({ thumbnail: undefined, readHead: headAt('rev-1') })).resolves.toStrictEqual(draft);
    await expect(
      publishFrom({
        thumbnail: picture,
        readHead: async () => {
          throw new Error('the store is busy');
        },
      }),
    ).resolves.toStrictEqual(draft);
  });
});
