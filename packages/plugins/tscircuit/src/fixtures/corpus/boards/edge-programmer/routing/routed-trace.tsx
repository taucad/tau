/* oxlint-disable eslint/no-restricted-imports, import/extensions, typescript/explicit-module-boundary-types -- A corpus board is a tscircuit user project in tscircuit's own conventions (relative extensionless imports, JSON default imports, JSX typed by the engine); the kernel's bundler and engine check it, not Tau's library rules. */
import type { TraceProps } from '@tscircuit/props';

import signalPaths from './signal-paths.json';

/**
 * A trace whose routing phase follows `signal-paths.json`: connections with a saved path run in
 * their own phase after the default phase 2.
 *
 * @param props - `<trace>` props; `routingPhaseIndex` overrides the saved-path phase.
 * @returns The trace element.
 */
export function RoutedTrace(props: TraceProps) {
  const index =
    'from' in props && 'to' in props
      ? signalPaths.findIndex((path) => path.from === props.from && path.to === props.to)
      : -1;
  return <trace {...props} routingPhaseIndex={props.routingPhaseIndex ?? (index < 0 ? 2 : index + 3)} />;
}
