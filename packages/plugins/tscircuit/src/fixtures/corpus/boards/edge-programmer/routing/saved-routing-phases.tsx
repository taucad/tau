/* oxlint-disable eslint/no-restricted-imports, import/extensions, typescript/explicit-module-boundary-types -- A corpus board is a tscircuit user project in tscircuit's own conventions (relative extensionless imports, JSON default imports, JSX typed by the engine); the kernel's bundler and engine check it, not Tau's library rules. */
import type { FanoutTracePath } from '@tscircuit/props';

import powerPaths from './power-paths.json';
import signalPaths from './signal-paths.json';

/**
 * Checked copper in board millimetres (+X right, +Y up). Power runs first in phase 1; the default
 * phase 2 autoroutes the rest; each saved signal path then runs in its own phase, bound through
 * `RoutedTrace`.
 *
 * @returns The routing phase elements.
 */
export function SavedRoutingPhases() {
  return (
    <>
      <autoroutingphase name='supply' phaseIndex={1} pcbTracePaths={powerPaths as FanoutTracePath[]} />
      {signalPaths.map((path, index) => (
        <autoroutingphase
          key={path.connection}
          name={`saved-signal-${index + 1}`}
          phaseIndex={index + 3}
          reroute
          connections={[]}
          pcbTracePaths={[path as FanoutTracePath]}
        />
      ))}
    </>
  );
}
