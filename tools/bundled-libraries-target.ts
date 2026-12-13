/**
 * The target that builds the private libraries a build bundles. `tools/tsdown.plugin.ts` infers it and makes the build
 * depend on it; `tools/copy-files-from-to.plugin.ts`, whose `build` replaces that `dependsOn`, lists it again. One
 * constant, so the two plugins cannot name different targets.
 */
export const bundledLibrariesTarget = 'build-libraries';
