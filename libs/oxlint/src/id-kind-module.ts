/** A module that declares kinds: `project-id.ts`, `job-ids.ts`, `ids.ts`, `digest-kinds.ts` or `project-id-schema.ts`. */
const kindModuleName = /(?:^|\/)(?:ids|[^/]+-(?:id|ids|id-schema|digests|kinds))\.ts$/u;

/**
 * Whether a file is named as a module that declares id kinds and nothing else (TypeScript policy § 14). A file so named
 * need not declare one: `api-request-id.ts` holds a helper. The kind index (`id-kinds.gen.js`) says which do.
 *
 * @param path - A path with forward slashes.
 * @returns `true` for a kind module's name.
 */
export const isKindModuleName = (path: string): boolean => kindModuleName.test(path);
