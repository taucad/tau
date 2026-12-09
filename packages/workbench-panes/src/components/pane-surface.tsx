import type { ReactNode } from 'react';
import { ControlSurface } from '@taucad/ui/components/control-surface';
import type { Surface } from '@taucad/ui/components/control-surface';
import { DensityProvider } from '@taucad/ui/components/density-context';

/**
 * Props for {@link PaneSurface}.
 *
 * @public
 */
type PaneSurfaceProps = Readonly<{
  /**
   * The surface the pane's controls sit on: `card` for a pane body (the default), `toolbar` for a pane's bar of
   * actions, `content` for the small actions inside a pane row or header.
   */
  surface?: Extract<Surface, 'card' | 'toolbar' | 'content'>;
  children?: ReactNode;
}>;

/**
 * Names a workbench pane's body once for everything inside it (Mobile UI Policy, Rules 2–4 and 13): the `pane` type
 * tier and the surface every `Button`, `PaneButton`, field and segmented group reads. At phone width each control then
 * draws 36 px with its round shape, and under a coarse pointer the card's stand-in fill; from `md` up under a fine
 * pointer nothing changes. A pane body, whether docked in the Workbench or shown in a phone drawer, renders inside one.
 *
 * @param props - The surface and the pane's content.
 * @returns The content with the pane density and surface provided.
 * @public
 */
function PaneSurface({ surface = 'card', children }: PaneSurfaceProps): React.JSX.Element {
  return (
    <DensityProvider density='pane'>
      <ControlSurface surface={surface}>{children}</ControlSurface>
    </DensityProvider>
  );
}

export { PaneSurface };
export type { PaneSurfaceProps };
