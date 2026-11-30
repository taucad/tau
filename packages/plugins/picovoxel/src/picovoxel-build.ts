/**
 * The installed `picovoxel` package: its version, the SHA-256 of its two WebAssembly artifacts, and
 * one SHA-256 over every JavaScript file it ships (the facade and both glues).
 *
 * The digest of a shipped file is a build-time constant; `picovoxel.asset-ownership.test.ts`
 * recomputes all four from the installed package and fails when the dependency moves, so geometry
 * cached under one PicoVoxel build is never reused under another. The script digest catches a
 * facade-only change (lane semantics, defaults) that keeps the version and both binaries.
 *
 * @internal
 */
export const picovoxelBuild = {
  version: '0.4.0',
  serial: '35300f392592e09ee1d18d7b1d95e41c610997933174396c59800874bead09b2',
  multi: 'f9a05455650858c3d4efc275ca3a653a2990e14f147a6a0905767f9ea1f8848a',
  scripts: '0be39b65b68ba0e4d1824b8d72ed3e372ec039d17911e49c678343a112819b3e',
} as const;
