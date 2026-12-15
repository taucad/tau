import { join } from 'node:path';

import manifest from '@taucad/omega/tau-plugin.json' with { type: 'json' };
import { defineNativeKernelDeployment } from '@taucad/native-process-core/adopter';

import { omegaClosureSchema } from '#omega.schemas.js';

/** Closure-relative paths of the kernel's one executable: `bin/omega`, or `bin/omega.exe` in a Windows closure. */
const executables = ['bin/omega', 'bin/omega.exe'] as const;

/**
 * Omega's launch set: the worker executable, the only file a launch reads before its handshake. The licence texts
 * and the SBOM beside it were verified when the closure was sealed.
 * @param files - Every row of the sealed closure.
 * @returns Closure-relative paths.
 * @public
 */
export const omegaLaunchSet = (files: ReadonlyArray<{ readonly path: string }>): string[] => {
  const present = executables.filter((executable) => files.some(({ path }) => path === executable));
  // An empty closure (the adopter's own shape check) names the POSIX path.
  return present.length > 0 ? [...present] : [executables[0]];
};

/**
 * How a host prepares `@taucad/omega` and how the kernel binds to its closure: the sealed `engine` closure holds
 * one executable, which every launch hashes. Imports no kernel code, so a parent process can prepare the kernel by
 * importing this module alone.
 * @public
 */
export const omegaNative = defineNativeKernelDeployment({
  package: '@taucad/omega',
  ecosystem: 'none',
  manifest,
  moduleUrl: import.meta.url,
  optionsSchema: omegaClosureSchema,
  optionsFromClosure: (closure) => {
    const row = closure.files.find(
      ({ path, symlinkTarget }) => (executables as readonly string[]).includes(path) && symlinkTarget === undefined,
    );
    if (row === undefined) {
      throw new Error(
        `The ${closure.package} closure at ${closure.root} has no ${executables.join(' or ')}. Run tau prepare omega --verify.`,
      );
    }
    return {
      executablePath: join(closure.root, ...row.path.split('/')),
      executableSha256: row.sha256,
      runtimePath: closure.root,
    };
  },
  launchSet: omegaLaunchSet,
});
