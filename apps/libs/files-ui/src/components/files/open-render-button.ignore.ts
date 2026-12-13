import { sourcePathMatchesExtensions } from '@taucad/utils/file';

/**
 * Entry-path suffixes that must not show the file-operation "Open" action.
 *
 * GeoSpec test files are not CAD entry points — opening them in the viewer
 * would not focus a meaningful render.
 */
export const openRenderButtonIgnoreSuffixes = ['geospec.ts'] as const;

export function shouldShowOpenRenderButton(path: string): boolean {
  return !openRenderButtonIgnoreSuffixes.some((suffix) => path.endsWith(suffix));
}

/** What the viewer predicate reads of the runtime's capability manifest: each kernel's source extensions. */
export type ViewerKernelRegistrations = Readonly<{
  registrations: ReadonlyArray<Readonly<{ kind: string; extensions?: readonly string[] }>>;
}>;

/**
 * Whether the viewer opens a file: a registered kernel claims its extension, read from the runtime's capability
 * manifest, and it is not a GeoSpec test. The Files tree's viewer list and a delivered file's display kind both read
 * it, so a file opens in the viewer from every surface or from none.
 *
 * @param path - A project-relative path or a file name.
 * @param capabilities - The connected runtime's manifest; without one nothing opens.
 * @returns Whether a press opens the file in the viewer.
 */
export function opensInViewer(path: string, capabilities: ViewerKernelRegistrations | undefined): boolean {
  if (capabilities === undefined || !shouldShowOpenRenderButton(path)) {
    return false;
  }
  return capabilities.registrations.some(
    (registration) =>
      registration.kind === 'kernel' && sourcePathMatchesExtensions(path, registration.extensions ?? []),
  );
}
