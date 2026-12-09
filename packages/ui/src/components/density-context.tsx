import * as React from 'react';

/**
 * The type tier a container sets for what it holds (Mobile UI Policy, Rule 13): `sheet` for navigation, pickers,
 * menus, settings and the sidebar (the 17px row text at phone width), `pane` for a workbench pane (the chat body's
 * 14/20). From `md` up both resolve to today's desktop sizes.
 *
 * @public
 */
type Density = 'sheet' | 'pane';

const DensityContext = React.createContext<Density | undefined>(undefined);

/**
 * Sets the density for the rows, labels, fields, search fields and badges inside a container. A floating drawer, a
 * menu, a picker, Settings and the sidebar set `sheet`; a workbench pane host sets `pane`. No site passes a size.
 *
 * @public
 * @param properties - The density and the content it applies to.
 * @returns The content with the density provided.
 *
 * @example <caption>Set the pane tier for a workbench pane's body</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { DensityProvider } from '@taucad/ui/components/density-context';
 *
 * export const example = createElement(DensityProvider, { density: 'pane' }, 'Parameters');
 * ```
 */
function DensityProvider({
  density,
  children,
}: {
  readonly density: Density;
  readonly children?: React.ReactNode;
}): React.JSX.Element {
  return <DensityContext.Provider value={density}>{children}</DensityContext.Provider>;
}

/**
 * Reads the density the nearest {@link DensityProvider} sets.
 *
 * @public
 * @returns The density, or `undefined` outside any container that sets one.
 *
 * @example <caption>Choose a row's text size from its container</caption>
 * ```typescript
 * import { useDensity } from '@taucad/ui/components/density-context';
 *
 * export function useRowTextClass(): string {
 *   return useDensity() === 'pane' ? 'text-(length:--text-pane)' : 'text-(length:--text-row)';
 * }
 * ```
 */
function useDensity(): Density | undefined {
  return React.useContext(DensityContext);
}

export { DensityProvider, useDensity };
export type { Density };
