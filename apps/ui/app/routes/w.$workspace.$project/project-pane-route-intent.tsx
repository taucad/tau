import { useFeature } from '#flags/use-feature.js';
import { useEffect } from 'react';
import { useSearchParams } from 'react-router';
import { searchParameterName } from '@taucad/ui-core/constants/search-parameter.constants';
import { useProjectWorkspace } from '#routes/w.$workspace.$project/project-workspace-context.js';

/** The workbench panes a `?workbench=` link opens here; Share reads its own parameters in its route intent. */
type RoutePane = 'print' | 'revisions';

const routePanes: readonly RoutePane[] = ['print', 'revisions'];

/**
 * Open the pane a `?workbench=` link names: Print for a source-job link (retaining its qualified machine and job
 * selection), History for the sidebar's and sync notice's *Open history*. The parameter is consumed once applied.
 */
export function ProjectPaneRouteIntent(): undefined {
  const [parameters, setParameters] = useSearchParams();
  const { openPanel } = useProjectWorkspace();
  const machinesEnabled = useFeature('machines');
  const named = parameters.get(searchParameterName.workbench);
  const pane = routePanes.find((candidate) => candidate === named);
  const requested = pane === 'print' && !machinesEnabled ? undefined : pane;
  useEffect(() => {
    if (requested === undefined) {
      return;
    }
    // A pane intent from the route: the layout keeps it across this replace and applies it once the workbench shows.
    openPanel(requested, 'route');
    setParameters(
      (previous) => {
        const next = new URLSearchParams(previous);
        next.delete(searchParameterName.workbench);
        return next;
      },
      { replace: true },
    );
  }, [openPanel, requested, setParameters]);
  return undefined;
}
