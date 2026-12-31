// Fixtures of the desktop's native-kernel tests: the frame main posts once it has read the dependency store, naming
// closures whose launch-index rows the kernel option mappers accept. Nothing on disk backs them.
import type { InstalledFile } from '@taucad/runtime/preparation/node';

import { nativeKernelsFrameType } from '#native-kernels-frame.js';
import type { NativeKernelSlot, NativeKernelsFrame } from '#native-kernels-frame.js';

const row = (path: string, digit: string): InstalledFile => ({
  path,
  byteLength: 1,
  sha256: digit.repeat(64),
  mode: 0o755,
});

/** The dependency store the fixture's frame names. */
export const fixtureDependencyStore = '/store';

/** Where the fixture's closures claim to live. */
export const fixtureStore = `${fixtureDependencyStore}/closures/sha256`;

const picogkSlot: NativeKernelSlot = {
  kernel: 'picogk',
  package: '@taucad/picogk',
  extensions: ['cs'],
  closure: {
    package: '@taucad/picogk',
    dependency: 'runtime',
    root: `${fixtureStore}/${'c'.repeat(64)}`,
    closureIntegrity: 'sha256-Y2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2M=',
    files: [
      row('dotnet/dotnet', '5'),
      row('dotnet/host/fxr/10.0.11/libhostfxr.dylib', '6'),
      row('dotnet/shared/Microsoft.NETCore.App/10.0.11/libhostpolicy.dylib', '7'),
      row('tau-worker/PicoGK.dll', '8'),
      row('tau-worker/Tau.PicoGK.Worker.dll', '9'),
      row('tau-worker/picogk.26.2.dylib', 'a'),
    ],
  },
};

/**
 * The frame main posts for a store holding a sealed Build123d closure and, when `picogk` is set, a sealed PicoGK one.
 * @param options - Which closures the store holds.
 * @returns The frame.
 */
export const nativeKernelsFixture = (options: { readonly picogk: boolean }): NativeKernelsFrame => ({
  type: nativeKernelsFrameType,
  store: fixtureDependencyStore,
  kernels: [
    {
      kernel: 'build123d',
      package: '@taucad/build123d',
      extensions: ['py'],
      closure: {
        package: '@taucad/build123d',
        dependency: 'engine',
        root: `${fixtureStore}/${'b'.repeat(64)}`,
        closureIntegrity: 'sha256-YmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmI=',
        files: [
          row('python/bin/python3', '1'),
          row('tau-worker/worker.py', '4'),
          row('tau-worker/native_materials.py', 'b'),
          row('tau-worker/mechanisms.py', 'c'),
          row('tau-worker/tau_kernel/analyzer.py', '2'),
          row('tau-worker/tau_kernel/authoring.py', '2'),
          row('tau-worker/tau_kernel/glb.py', '3'),
          row('tau-worker/tau_kernel/model.py', 'd'),
          row('tau-worker/tau_kernel/protocol.py', 'e'),
          row('tau-worker/taucad/params.py', 'e'),
        ],
      },
    },
    ...(options.picogk ? [picogkSlot] : []),
  ],
});
