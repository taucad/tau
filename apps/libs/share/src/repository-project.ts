import { parseProjectManifestBytes, serializeProjectManifest } from '@taucad/types';
import { convertLegacyProjectManifestBytes, mainEntryPath } from '@taucad/project-core';
import type { ShareOpenedFile } from '#artifact.js';
import { ShareError } from '#provider.js';
import type { ShareProjectSnapshot } from '#snapshot.js';

const failInvalid = (message: string): never => {
  throw new ShareError('SHARE_ARTIFACT_INVALID', message);
};

/**
 * Read a repository folder's files as one Tau project.
 *
 * @param files - The folder's files, with paths relative to it.
 * @returns The project, its manifest in the current form.
 * @throws {ShareError} `SHARE_ARTIFACT_INVALID` when the folder is not a Tau project.
 * @internal
 */
export const repositoryProjectSnapshot = (files: readonly ShareOpenedFile[]): ShareProjectSnapshot => {
  const manifestFile = files.find(({ path }) => path === 'tau.json');
  if (!manifestFile) {
    return failInvalid('The repository project does not contain a root tau.json.');
  }
  const parsed = parseProjectManifestBytes(manifestFile.content);
  const legacy = parsed.success ? undefined : convertLegacyProjectManifestBytes(manifestFile.content);
  const manifest = parsed.success ? parsed.data : legacy?.success ? legacy.data.manifest : undefined;
  if (!manifest) {
    return failInvalid('The repository project manifest is invalid.');
  }
  const entryPath = mainEntryPath(manifest);
  if (entryPath === undefined) {
    return failInvalid('The repository project has no model file yet.');
  }
  if (!files.some(({ path }) => path === entryPath)) {
    failInvalid('The repository project entry file does not exist.');
  }
  return {
    entryPath,
    files: files.map((file) => ({
      ...file,
      content: file.path === 'tau.json' ? serializeProjectManifest(manifest) : file.content,
      sha256: '',
      role: file.path === entryPath ? 'entry' : 'project-metadata',
    })),
    warnings: [],
  };
};
