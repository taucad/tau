import { builtinExamples } from '@taucad/tau-examples/builtin';
import type { BuiltinExample } from '@taucad/tau-examples/builtin';
import type { ProjectManifest } from '@taucad/types';
import { isKernelId } from '@taucad/types/constants';
import type { KernelId } from '@taucad/types/constants';
import { communityLocators } from '#constants/community-locators.js';

export type ProjectFiles = Record<string, { readonly content: Uint8Array<ArrayBuffer> }>;

/** Gallery-facing metadata for a manifest-backed builtin project. */
export type BuiltinProjectCardModel = {
  readonly locator: string;
  readonly kernel: KernelId;
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly tags: readonly string[];
  readonly assets: ProjectManifest['assets'];
  readonly thumbnail?: string;
  /** Drawn for the featured card's doubled size with proportionally thinner edges. */
  readonly featuredThumbnail?: string;
  readonly fileAssets: BuiltinExample['assets'];
};

/** Load one builtin's bytes only when a preview or Remix action needs them. */
export const loadBuiltinProjectFiles = async ({
  project,
  signal,
}: {
  readonly project: BuiltinProjectCardModel;
  readonly signal?: AbortSignal;
}): Promise<ProjectFiles> =>
  Object.fromEntries(
    await Promise.all(
      project.fileAssets.map(async ({ path, load }) => {
        signal?.throwIfAborted();
        const content = await load();
        signal?.throwIfAborted();
        return [path, { content }] as const;
      }),
    ),
  );

const builtinCatalog: readonly BuiltinExample[] = builtinExamples;

export const sampleProjects: readonly BuiltinProjectCardModel[] = builtinCatalog.flatMap((example) => {
  const { thumbnailUrl, featuredThumbnailUrl, kernel } = example;
  return thumbnailUrl && isKernelId(kernel)
    ? [
        {
          locator: example.locator,
          kernel,
          id: `builtin:${example.locator}`,
          name: example.manifest.name,
          description: example.manifest.description,
          tags: example.manifest.tags,
          assets: example.manifest.assets,
          thumbnail: thumbnailUrl,
          ...(featuredThumbnailUrl && { featuredThumbnail: featuredThumbnailUrl }),
          fileAssets: example.assets,
        },
      ]
    : [];
});

const sampleProjectsByLocator = new Map(sampleProjects.map((project) => [project.locator, project]));

// ponytail: a locator without a builtin is dropped here; project-examples.test.ts fails on it.
export const galleryProjects: readonly BuiltinProjectCardModel[] = communityLocators.flatMap((locator) => {
  const project = sampleProjectsByLocator.get(locator);
  return project ? [project] : [];
});
