import type { IDockviewHeaderActionsProps } from 'dockview-react';
import { Separator } from '@taucad/ui/components/separator';
import { useSidebar } from '#components/ui/sidebar.js';
import { ViewerHeaderActions } from '@taucad/workbench-panes/shell/viewer-header-actions';
import { useIsTopRightGroup } from '#components/panes/use-is-top-right-group.js';
import { RevisionStatusAction } from '#routes/w.$workspace.$project/revision-status-action.js';
import { RecordIssuesAction } from '#routes/w.$workspace.$project/record-issues-action.js';
import { useProjectWorkspace, useWorkspaceLanes } from '#routes/w.$workspace.$project/project-workspace-context.js';

export const WorkbenchToggleSlot = (): React.JSX.Element => (
  /* Under a coarse pointer from `md` the floating toggle stands 2 px further in (`chat-interface-desktop.tsx`). */
  <span aria-hidden className='size-7 shrink-0 md:pointer-coarse:mr-0.5' data-testid='workbench-toggle-slot' />
);

// The variant, not `h-4`: the separator's own `data-[orientation=vertical]:h-full` outranks a bare height.
// In a viewer under 20rem the cluster heads its own row (`dockview-theme.ts`), so no hairline leads it.
const GroupSeparator = (): React.JSX.Element => (
  <Separator orientation='vertical' className='data-[orientation=vertical]:h-4 md:viewer-max-sm:hidden' />
);

/**
 * The viewer's top-right cluster, the shared `ViewerHeaderActions`: the project group — the revision trigger,
 * the settings-records trigger when a record needs a person, Share and Export (folding to icons below the `xl` viewer tier) —
 * and, while the workbench lane is hidden, the slot its floating toggle lands in. One geometry (`PaneButton`, 28 px) and a hairline
 * before every group, the first included, so the cluster reads apart from the
 * tabs on its left. The chat lane's toggle is not here: it heads the chat pane
 * header, or the viewer's tab bar while the lane is closed.
 *
 * Below `md` the cluster is not drawn at all: the phone top bar
 * (`MobileProjectTopBar`, H1) owns the sidebar, the status and Share, and its
 * project sheet owns Revisions, Export and Details, so no destination shows twice
 * (D2, I4).
 *
 * @param properties - Dockview's header-action props for the group.
 * @returns The cluster in the top-right group on desktop, nothing in every other group or on a phone.
 */
export function ProjectWorkspaceActions(properties: IDockviewHeaderActionsProps): React.JSX.Element | undefined {
  const { openPanel, registerRecordRecoveryFocus, restoreRecordRecoveryFocus } = useProjectWorkspace();
  const isTopRight = useIsTopRightGroup(properties.group, properties.containerApi);
  const { workbench: workbenchVisible } = useWorkspaceLanes();
  const { isMobile } = useSidebar();

  if (!isTopRight || isMobile) {
    return undefined;
  }

  return (
    <ViewerHeaderActions
      shareRef={registerRecordRecoveryFocus}
      onOpenPane={openPanel}
      leading={
        <>
          <GroupSeparator />
          {/* S29/A19: always on — the chat may be working somewhere else at any
              time, and this is the one place outside the pane that says where you
              are (review R10). */}
          <RevisionStatusAction />
          {/* Settings records that need a person; nothing while every record is fine. */}
          <RecordIssuesAction fallbackFocus={restoreRecordRecoveryFocus} />
        </>
      }
      trailing={workbenchVisible ? undefined : <WorkbenchToggleSlot />}
    />
  );
}
