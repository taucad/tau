/**
 * The two questions closing a project can ask (S46, I24, I28, A35).
 *
 * *Close* with runs in flight asks first, because stopping somebody's work is
 * not a side effect of tidying the sidebar. And a refused open says what to
 * close, by name, with what each candidate is doing — a budget nobody can see
 * is a budget nobody can act on.
 *
 * Neither dialog decides anything: the registry owns both verbs and both
 * refusals, and these only put its own words on screen. Both use the design
 * system's own `AlertDialogCancel` / `AlertDialogAction`, because Radix focuses
 * the cancel ref on open and a plain `Button` leaves that ref null — focus then
 * never enters the dialog at all (R6).
 */

import type { WorkingCopyId } from '@taucad/project-core/project-id';
import { useEffect, useState } from 'react';
import { ButtonBase } from '@taucad/ui/components/button-base';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@taucad/ui/components/alert-dialog';
import { useProjects } from '#hooks/use-projects.js';
import { useLiveRouteKeys, useSessions } from '#hooks/use-sessions.js';
import { pluralize, useProjectSidebarRow, useSidebarCommands } from '#hooks/use-sidebar-status.js';
import type { ProjectSidebarRow } from '#hooks/use-sidebar-status.js';

/** The close action's known effects; an aggregate sidebar row cannot classify runs. */
type ClosePlan = Readonly<{
  stoppableRunCount: number;
  continuingRuns: ReadonlyArray<Readonly<{ id: string; label: string; reason: 'other-build' | 'background-window' }>>;
}>;

/**
 * *Close X?* — name only the runs this window can actually stop.
 *
 * @param props - The project's row, name, classified close effects, and caller's control.
 * @returns The dialog, while it is open.
 * @public
 */
export function CloseProjectDialog({
  row,
  name,
  closePlan,
  isBeforeDelete = false,
  isOpen,
  onOpenChange,
  onConfirm,
}: {
  readonly row: ProjectSidebarRow;
  readonly name: string;
  readonly closePlan?: ClosePlan;
  /** This question only closes work; deletion needs a later, verified gesture. */
  readonly isBeforeDelete?: boolean;
  readonly isOpen: boolean;
  readonly onOpenChange: (next: boolean) => void;
  readonly onConfirm?: () => void;
}): React.JSX.Element {
  const { closeProject } = useSidebarCommands();
  const stopsRuns = closePlan !== undefined && closePlan.stoppableRunCount > 0;
  return (
    <AlertDialog open={isOpen} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {stopsRuns
              ? `Stop ${pluralize(closePlan.stoppableRunCount, 'run')} and close ${name}${isBeforeDelete ? ' before deleting' : ''}?`
              : `Close ${name}${isBeforeDelete ? ' before deleting' : ''}?`}
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div>
              {closePlan === undefined ? (
                <p>
                  Closing this project asks reachable runs to stop. Runs in another version of Tau or a background
                  window may continue.
                </p>
              ) : (
                <>
                  {stopsRuns && <p>{`This window will stop ${pluralize(closePlan.stoppableRunCount, 'run')}.`}</p>}
                  {closePlan.continuingRuns.length > 0 && (
                    <>
                      <p>
                        {closePlan.continuingRuns.length === 1
                          ? 'This one keeps running, because this window can’t stop it:'
                          : 'These keep running, because this window can’t stop them:'}
                      </p>
                      <ul className='list-disc pl-5'>
                        {closePlan.continuingRuns.map((run) => (
                          <li key={run.id}>
                            {`${run.label} — ${run.reason === 'other-build' ? 'another version of Tau is running it' : 'its window is in the background'}`}
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                </>
              )}
              <p>
                Work saved in History stays on this device. Anything not backed up yet backs up the next time you open
                this project. You can reopen the project any time.
              </p>
              {isBeforeDelete && <p>This does not delete the project. Choose Delete again after its work has ended.</p>}
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              if (onConfirm === undefined) {
                closeProject(row.routeKey);
              } else {
                onConfirm();
              }
            }}
          >
            {stopsRuns ? 'Stop and close' : 'Close'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** One candidate the budget dialog offers, with what it is doing. */
function BudgetCandidate({
  routeKey,
  name,
  onChoose,
}: {
  readonly routeKey: WorkingCopyId;
  readonly name: string;
  readonly onChoose: (routeKey: WorkingCopyId) => void;
}): React.JSX.Element {
  const row = useProjectSidebarRow(routeKey);
  /* Only the two things a person weighs: somebody is waiting on them, or
   * runs are working. A live project with neither is idle. */
  const doing = row.attention > 0 ? 'needs you' : row.runs > 0 ? pluralize(row.runs, 'run') : 'idle';
  return (
    <ButtonBase
      className='flex w-full items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-left text-sm hover:bg-accent'
      onClick={() => {
        onChoose(routeKey);
      }}
    >
      <span className='truncate'>{`Close ${name} and open`}</span>
      <span className='shrink-0 text-xs text-muted-foreground'>{doing}</span>
    </ButtonBase>
  );
}

/** The dialog's body, mounted only while a refusal is outstanding. */
function BudgetRefusedBody({
  refusedRouteKey,
  candidates,
  onChosen,
}: {
  readonly refusedRouteKey: WorkingCopyId;
  readonly candidates: readonly WorkingCopyId[];
  readonly onChosen: () => void;
}): React.JSX.Element {
  const { projects } = useProjects();
  const liveRouteKeys = useLiveRouteKeys();
  const { closeProject } = useSidebarCommands();
  const nameOf = (routeKey: WorkingCopyId): string =>
    projects.find((entry) => entry.id === routeKey)?.name ?? 'that project';
  return (
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>{`Close a project to open ${nameOf(refusedRouteKey)}`}</AlertDialogTitle>
        <AlertDialogDescription>
          {`${pluralize(liveRouteKeys.length, 'project')} are live and none is idle. Pick one to close:`}
        </AlertDialogDescription>
      </AlertDialogHeader>
      <div className='flex flex-col gap-1.5'>
        {candidates.map((candidate) => (
          <BudgetCandidate
            key={candidate}
            routeKey={candidate}
            name={nameOf(candidate)}
            onChoose={(chosen) => {
              /* One event, not two (R8): the registry remembered the refused
               * open, so closing the victim resumes it. Sending `open` here as
               * well would find the victim still in `refs` and close it twice. */
              closeProject(chosen);
              onChosen();
            }}
          />
        ))}
      </div>
      <AlertDialogFooter>
        <AlertDialogCancel>Not now</AlertDialogCancel>
      </AlertDialogFooter>
    </AlertDialogContent>
  );
}

/** A refused open the dialog shows: the route it was refused for and the registry's candidates to close. */
type BudgetRefusal = Readonly<{ routeKey: WorkingCopyId; suggestions: readonly WorkingCopyId[] }>;

/**
 * *Close a project to open X* — the visible half of the live-project budget.
 *
 * It listens for the registry's own `budgetRefused`, so the candidates are the
 * registry's list and never a second policy. It mounts in `SessionsProvider`
 * rather than in the sidebar (R5): on mobile the sidebar is a sheet that
 * unmounts its children while closed, and that is exactly where the budget
 * bites hardest.
 *
 * @returns The dialog, while a refusal is outstanding.
 * @public
 */
export function BudgetRefusedDialog(): React.JSX.Element | undefined {
  const sessions = useSessions();
  const [refusal, setRefusal] = useState<BudgetRefusal | undefined>();

  useEffect(() => {
    const subscription = sessions.on('budgetRefused', (event) => {
      setRefusal({ routeKey: event.routeKey, suggestions: event.suggestions });
    });
    return () => {
      subscription.unsubscribe();
    };
  }, [sessions]);

  if (refusal === undefined) {
    return undefined;
  }
  return (
    <AlertDialog
      open
      onOpenChange={(next) => {
        if (!next) {
          /* *Not now*: the registry remembered the refused open, and nothing
           * else will ever forget it. */
          sessions.send({ type: 'cancelPendingOpen' });
          setRefusal(undefined);
        }
      }}
    >
      <BudgetRefusedBody
        refusedRouteKey={refusal.routeKey}
        candidates={refusal.suggestions}
        onChosen={() => {
          setRefusal(undefined);
        }}
      />
    </AlertDialog>
  );
}
