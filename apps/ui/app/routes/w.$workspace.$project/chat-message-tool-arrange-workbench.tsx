import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { LayoutPanelTop, RotateCcw } from 'lucide-react';
import type { ToolInvocation } from '@taucad/chat';
import type { AdmittedToolPart } from '@taucad/chat/schemas/tool-part-admission';
import type { toolName } from '@taucad/chat/constants';
import { parseToolErrorEnvelope } from '@taucad/chat/utils';
import { workbenchPaths, workbenchTabSchema } from '@taucad/workbench';
import type { WorkbenchNode, WorkbenchTab } from '@taucad/workbench';
import { viewerLaneInputSchema, workbenchLaneInputSchema } from '@taucad/chat/schemas/tools/arrange-workbench';
import { Button } from '@taucad/ui/components/button';
import { ButtonBase } from '@taucad/ui/components/button-base';
import { DrawerList, drawerGroupCardClass, drawerRowAttributes, drawerRowClass } from '@taucad/ui/components/drawer';
import { useIsMobile } from '@taucad/ui/hooks/use-mobile';
import { cn } from '@taucad/ui/utils/cn';
import {
  ChatToolCard,
  ChatToolCardBody,
  ChatToolCardHeader,
  ChatToolCardContent,
  ChatToolCardIcon,
  ChatToolCardTitle,
} from '@taucad/chat-ui/components/chat-tool-card';
import { ChatToolHeadline } from '@taucad/chat-ui/components/chat-tool-headline';
import { countOf, formatCount } from '@taucad/chat-ui/utils/count-of';
import { isFailedErrorText } from '@taucad/chat-ui/utils/tool-outcome';
import { ChatToolError } from '#components/chat/chat-tool-error.js';
import { useProject } from '#hooks/use-project.js';
import {
  useProjectWorkspace,
  useWorkbenchLayoutController,
} from '#routes/w.$workspace.$project/project-workspace-context.js';
import { paneTitle } from '#workbench-records/pane-titles.js';
import type { WorkbenchLayoutSnapshot } from '#routes/w.$workspace.$project/workbench-layout-controller.js';
import {
  WorkbenchLayoutGrid,
  tabLabel,
  viewLabelSources,
} from '#routes/w.$workspace.$project/workbench-layout-grid.js';
import type { ViewLabelSource } from '#routes/w.$workspace.$project/workbench-layout-grid.js';

type ArrangeInvocation = ToolInvocation<typeof toolName.arrangeWorkbench>;

/** Equal tiles side by side, for tabs the arrangement opened without placing them. */
const rowOf = (tabs: readonly WorkbenchTab[]): WorkbenchNode | undefined =>
  tabs.length === 0
    ? undefined
    : tabs.length === 1
      ? { kind: 'group', tabs: [tabs[0]!] }
      : { kind: 'split', direction: 'row', children: tabs.map((tab) => ({ kind: 'group', tabs: [tab] })) };

/** A lane tree once it parses whole: while the call streams, a half-sent tree draws nothing rather than a guess. */
const laneOf = (
  schema: typeof viewerLaneInputSchema | typeof workbenchLaneInputSchema,
  value: unknown,
): WorkbenchNode | undefined => {
  const parsed = schema.safeParse(value);
  return parsed.success ? (parsed.data as WorkbenchNode) : undefined;
};

/** The tabs of a list that have fully arrived. */
const tabsOf = (value: unknown): WorkbenchTab[] =>
  Array.isArray(value)
    ? value.flatMap((tab) => {
        const parsed = workbenchTabSchema.safeParse(tab);
        return parsed.success ? [parsed.data] : [];
      })
    : [];

type Lanes = Readonly<{ viewer?: WorkbenchNode; workbench?: WorkbenchNode }>;

/**
 * The miniatures the card draws: each lane tree the call sent, placed as sent; otherwise the tabs it showed
 * (or asked to open, before it has a result), viewer and workbench apart.
 */
const lanesOf = (input: Readonly<Record<string, unknown>> | undefined, shown: unknown): Lanes => {
  const tabs = tabsOf(shown);
  const viewer = laneOf(viewerLaneInputSchema, input?.['viewer']) ?? rowOf(tabs.filter((tab) => tab.kind === 'view'));
  const workbench =
    laneOf(workbenchLaneInputSchema, input?.['workbench']) ?? rowOf(tabs.filter((tab) => tab.kind !== 'view'));
  return { ...(viewer ? { viewer } : {}), ...(workbench ? { workbench } : {}) };
};

const hasLanes = ({ viewer, workbench }: Lanes): boolean => Boolean(viewer ?? workbench);

const tabsIn = (node: WorkbenchNode): readonly WorkbenchTab[] =>
  node.kind === 'group' ? node.tabs : node.children.flatMap(tabsIn);

/** A tab's identity, so a tab placed twice (a split of one file) is listed once. */
const tabKey = (tab: WorkbenchTab): string =>
  tab.kind === 'pane' ? `pane:${tab.pane}` : tab.kind === 'file' ? `file:${tab.path}` : `view:${tab.view}`;

/**
 * What the arrangement opened, as a phone lists it: one row per view, pane or file (icon, name), each opening that
 * surface. A phone shows one thing at a time, so it draws no lanes, tabs or splits; the saved desktop layout still takes
 * the arrangement.
 */
function ArrangementRows({
  lanes: { viewer, workbench },
  views,
}: {
  readonly lanes: Lanes;
  readonly views: ReadonlyMap<string, ViewLabelSource>;
}): React.JSX.Element | undefined {
  const workspace = useProjectWorkspace({ enableNoContext: true });
  const controller = workspace?.layoutController;
  const project = useProject({ enableNoContext: true });
  const seen = new Set<string>();
  const tabs = [...(viewer ? tabsIn(viewer) : []), ...(workbench ? tabsIn(workbench) : [])].filter((tab) => {
    const key = tabKey(tab);
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
  if (tabs.length === 0) {
    return undefined;
  }
  const open = (tab: WorkbenchTab): void => {
    if (tab.kind === 'pane') {
      workspace?.openPanel(tab.pane);
      return;
    }
    if (tab.kind === 'file') {
      project?.editorRef.send({ type: 'openFile', path: tab.path, source: 'user' });
      return;
    }
    /* A view is the stage: show its model there and close the chat drawer onto it. */
    const entryPath = views.get(tab.view)?.entryPath;
    if (entryPath !== undefined) {
      controller?.requestViewerFile?.(entryPath);
    }
    project?.editorRef.send({ type: 'setPanelState', panelState: { mobileActiveTab: 'viewer' } });
  };
  return (
    <DrawerList
      data-slot='arrangement-rows'
      role='group'
      aria-label='Opened'
      className={cn(
        drawerGroupCardClass,
        'mx-0 my-1 flex flex-col [--drawer-row-gap:0.75rem] [--drawer-row-icon:1.25rem] [--drawer-row-inset:1rem] [&_[data-drawer-row]>svg:first-child]:size-5',
      )}
    >
      {tabs.map((tab) => {
        const { title, detail, icon: Icon } = tabLabel(tab, views);
        return (
          <ButtonBase
            key={tabKey(tab)}
            {...drawerRowAttributes}
            className={cn(drawerRowClass, 'relative flex items-center text-foreground')}
            onClick={() => {
              open(tab);
            }}
          >
            <Icon aria-hidden='true' className='shrink-0 text-muted-foreground' />
            <span className='min-w-0 flex-1 truncate'>{title}</span>
            {detail === undefined ? undefined : (
              <span className='max-w-1/2 shrink truncate text-sm text-muted-foreground'>{detail}</span>
            )}
          </ButtonBase>
        );
      })}
    </DrawerList>
  );
}

function ArrangementGrids({
  lanes,
  views,
}: {
  readonly lanes: Lanes;
  readonly views: ReadonlyMap<string, ViewLabelSource>;
}): React.JSX.Element | undefined {
  const isMobile = useIsMobile();
  const { viewer, workbench } = lanes;
  if (!viewer && !workbench) {
    return undefined;
  }
  if (isMobile) {
    return <ArrangementRows lanes={lanes} views={views} />;
  }
  const isBoth = Boolean(viewer && workbench);
  return (
    <div className='flex flex-col gap-2 py-1'>
      {viewer ? <WorkbenchLayoutGrid node={viewer} caption={isBoth ? 'Viewer' : undefined} views={views} /> : undefined}
      {workbench ? (
        <WorkbenchLayoutGrid node={workbench} caption={isBoth ? 'Workbench' : undefined} views={views} />
      ) : undefined}
    </div>
  );
}

/** What a failed arrangement means for the person, by the host's code (closeout blueprint, `arrange_workbench`). */
const failureExplanation = (code: string | undefined): string => {
  switch (code) {
    case 'RECORD_CONFLICT': {
      return 'The workbench changed while it was being arranged. Part of the arrangement may already be in place.';
    }
    case 'INVALID_RECORD': {
      return 'A saved workbench record couldn’t be read, so it was left as it was.';
    }
    case 'FILE_NOT_FOUND': {
      return 'A file in the arrangement doesn’t exist.';
    }
    case 'VALIDATION_ERROR':
    case 'TOOL_INPUT_VALIDATION_FAILED': {
      return 'The arrangement that was asked for wasn’t valid. Nothing changed.';
    }
    default: {
      return 'It isn’t clear whether the arrangement was applied. Part of it may already be in place.';
    }
  }
};

/**
 * Why Restore is off, said beside it: done already, this page has yet to show the arrangement, the layout
 * moved on since, or nothing earlier is saved.
 */
const restoreUnavailable = ({
  restored,
  adopted,
  layoutDigest,
  current,
}: {
  readonly restored: boolean;
  readonly adopted: boolean;
  /** The layout digest this call wrote. */
  readonly layoutDigest: string | undefined;
  readonly current: WorkbenchLayoutSnapshot | undefined;
}): string | undefined => {
  if (restored) {
    return 'Already restored.';
  }
  if (!adopted) {
    // Written but not yet acknowledged by this page is not the same as replaced by a later layout.
    const awaitingPage = current === undefined || (layoutDigest !== undefined && layoutDigest === current.layoutDigest);
    return awaitingPage
      ? 'This page hasn’t shown this arrangement yet.'
      : 'The layout has changed since this arrangement.';
  }
  return current?.restoreUnavailable ?? (current?.restoreTarget ? undefined : 'There is no earlier layout to restore.');
};

const viewPathsIn = (node: WorkbenchLayoutSnapshot['layout']['viewer']): string[] =>
  node.kind === 'group' ? node.tabs.map((tab) => workbenchPaths.view(tab.view)) : node.children.flatMap(viewPathsIn);

const isAdopted = (
  part: Extract<ArrangeInvocation, { state: 'output-available' }>,
  current: WorkbenchLayoutSnapshot | undefined,
  project: ReturnType<typeof useProject>,
): boolean => {
  const layoutRevision = part.output.revisions.find(({ path }) => path === workbenchPaths.layout);
  const layoutApplied =
    Boolean(layoutRevision && current && project) &&
    layoutRevision?.digest !== 'missing' &&
    layoutRevision?.digest === current?.layoutDigest &&
    // The layout's own acknowledgement (rule 4), unknown while no adapter is attached (A8b).
    current?.appliedDigest === layoutRevision?.digest;
  const openViewPaths = current ? new Set(viewPathsIn(current.layout.viewer)) : undefined;
  return (
    layoutApplied &&
    part.output.revisions.every(({ path, digest }) => {
      if (path === workbenchPaths.layout) {
        return true;
      }
      if (path === workbenchPaths.entries) {
        return (
          digest !== 'missing' &&
          (part.input.entries ?? []).every((entry) => project?.appliedEntryRevisions.get(entry.path) === digest)
        );
      }
      if (!path.startsWith('.tau/workbench/views/') || !path.endsWith('.json')) {
        return false;
      }
      return digest === 'missing'
        ? openViewPaths?.has(path) === false
        : project?.appliedWorkbenchRevisions.get(path) === digest;
    })
  );
};

/**
 * A call still running or waiting on its approval: the miniatures sent so far, and the approval note. Called as a
 * function, not mounted as a component, so the row keeps its element (and its focus) when the result arrives.
 */
function pendingArrangement({
  part,
  views,
  isOpen,
  onOpenChange,
}: {
  readonly part: Exclude<
    AdmittedToolPart<typeof toolName.arrangeWorkbench>,
    { state: 'output-available' | 'output-error' }
  >;
  readonly views: ReadonlyMap<string, ViewLabelSource>;
  readonly isOpen: boolean;
  readonly onOpenChange: (open: boolean) => void;
}): React.JSX.Element {
  const denied = part.state === 'output-denied';
  const approval = part.state === 'approval-requested';
  const responded = part.state === 'approval-responded';
  const lanes = lanesOf(part.input, part.input?.open);
  const note = denied
    ? 'The arrangement was not approved.'
    : approval
      ? 'Use the existing approval request to respond.'
      : undefined;
  /* A chevron promises content: a row with no miniature and no note has none. */
  const isCollapsible = hasLanes(lanes) || note !== undefined;
  return (
    <ChatToolCard
      variant='minimal'
      status={denied || approval ? 'warning' : 'loading'}
      isCollapsible={isCollapsible}
      isOpen={isCollapsible && isOpen}
      onOpenChange={onOpenChange}
    >
      <ChatToolCardHeader>
        <ChatToolCardIcon icon={LayoutPanelTop} />
        <ChatToolCardTitle>
          <ChatToolHeadline
            verb={denied ? 'Denied' : approval ? 'Awaiting approval' : responded ? 'Awaiting result' : 'Arranging'}
            target='workbench'
          />
        </ChatToolCardTitle>
      </ChatToolCardHeader>
      {isCollapsible ? (
        <ChatToolCardContent>
          <ChatToolCardBody variant={hasLanes(lanes) ? 'plain' : 'ruled'}>
            {note === undefined ? undefined : <p>{note}</p>}
            <ArrangementGrids lanes={lanes} views={views} />
          </ChatToolCardBody>
        </ChatToolCardContent>
      ) : undefined}
    </ChatToolCard>
  );
}

/** The transcript states the requested arrangement and whether this page adopted it. */
export function ChatMessageToolArrangeWorkbench({
  part,
}: {
  readonly part: AdmittedToolPart<typeof toolName.arrangeWorkbench>;
}): React.JSX.Element {
  const controller = useWorkbenchLayoutController();
  const project = useProject({ enableNoContext: true });
  const projectRef = useRef(project);
  useLayoutEffect(() => {
    projectRef.current = project;
  }, [project]);
  const current = useSyncExternalStore(controller.subscribe, controller.snapshot, () => undefined);
  const [isOpen, setIsOpen] = useState(false);
  const restorePending = useRef(false);
  const [restoring, setRestoring] = useState(false);
  const [restored, setRestored] = useState(false);
  const [restoreError, setRestoreError] = useState<string>();
  const views = viewLabelSources(project?.viewRecords, part.input?.views);
  const reasonId = useId();

  if (part.state === 'output-error') {
    const code = parseToolErrorEnvelope(part.errorText)?.errorCode;
    /* A step the person stopped keeps the stop's own sentence. */
    const isFailure = isFailedErrorText(part.errorText);
    return (
      <ChatToolError
        errorText={part.errorText}
        action='arrange the workbench'
        {...(isFailure ? { explanation: failureExplanation(code) } : {})}
        isOpen={isOpen}
        onOpenChange={setIsOpen}
      />
    );
  }

  if (part.state !== 'output-available') {
    return pendingArrangement({ part, views, isOpen, onOpenChange: setIsOpen });
  }

  const allRevisionsApplied = isAdopted(part, current, project);
  const adoptedSnapshot = allRevisionsApplied ? current : undefined;
  const viewCount = part.output.visible.filter((tab) => tab.kind === 'view').length;
  const files = part.output.visible.filter((tab) => tab.kind === 'file').length;
  const summary =
    [
      ...(viewCount ? [countOf(viewCount, 'view')] : []),
      ...part.output.visible.flatMap((tab) => (tab.kind === 'pane' ? [paneTitle(tab.pane)] : [])),
      ...(files ? [countOf(files, 'file')] : []),
    ].join(', ') || 'workbench';
  const unchanged =
    part.output.revisions.length > 0 &&
    part.output.revisions.every(({ digest, previousDigest }) => digest === previousDigest);
  const unavailable = restoreUnavailable({
    restored,
    adopted: allRevisionsApplied,
    layoutDigest: part.output.revisions.find(({ path }) => path === workbenchPaths.layout)?.digest,
    current,
  });
  const isRestoring = restoring || current?.restoring === true;
  const restoreFailed = 'The previous layout could not be restored. Try again.';
  const refused = adoptedSnapshot?.refused ?? [];

  return (
    <ChatToolCard
      variant='minimal'
      status={refused.length > 0 ? 'warning' : 'ready'}
      isOpen={isOpen}
      onOpenChange={setIsOpen}
    >
      <ChatToolCardHeader>
        <ChatToolCardIcon icon={LayoutPanelTop} />
        <ChatToolCardTitle>
          <ChatToolHeadline
            verb={unchanged ? 'Unchanged' : 'Arranged'}
            target={unchanged ? 'workbench' : summary}
            {...(refused.length > 0 ? { outcome: `${formatCount(refused.length)} not shown` } : {})}
          />
        </ChatToolCardTitle>
      </ChatToolCardHeader>
      <ChatToolCardContent>
        <ChatToolCardBody variant='plain'>
          <ArrangementGrids lanes={lanesOf(part.input, part.output.visible)} views={views} />
          {/*
           * History is silent (blueprint R10): only what the person just did here speaks, and only while the row is
           * open, where they pressed it.
           */}
          {refused.length > 0 ? (
            <p>
              {refused.map(({ tab }) => tabLabel(tab, views).title).join(', ')} can’t be shown while debug mode is off.
            </p>
          ) : undefined}
          <div className='flex flex-wrap items-center gap-x-2 gap-y-1'>
            {/* aria-disabled, not disabled: the button keeps focus, so its reason is reachable by keyboard. */}
            <Button
              type='button'
              variant='outline'
              size='xs'
              className='bg-transparent hover:bg-transparent aria-disabled:cursor-not-allowed aria-disabled:opacity-50 dark:bg-transparent dark:hover:bg-transparent'
              aria-disabled={Boolean(unavailable) || isRestoring}
              aria-busy={isRestoring}
              {...(unavailable === undefined ? {} : { 'aria-describedby': reasonId })}
              onClick={async () => {
                if (restorePending.current || isRestoring || unavailable !== undefined || !current?.restoreTarget) {
                  return;
                }
                restorePending.current = true;
                setRestoring(true);
                setRestoreError(undefined);
                try {
                  const saved =
                    controller.snapshot() === current &&
                    (await controller.restorePreviousArrangement({
                      layoutDigest: current.layoutDigest,
                      target: current.restoreTarget,
                      eligible: () => isAdopted(part, controller.snapshot(), projectRef.current),
                    }));
                  if (saved) {
                    setRestored(true);
                  } else {
                    setRestoreError(restoreFailed);
                  }
                } catch {
                  setRestoreError(restoreFailed);
                } finally {
                  restorePending.current = false;
                  setRestoring(false);
                }
              }}
            >
              <RotateCcw aria-hidden='true' /> Restore previous layout
            </Button>
            {unavailable === undefined || restored ? undefined : (
              <span id={reasonId} data-slot='restore-reason'>
                {unavailable}
              </span>
            )}
          </div>
          {restored ? (
            <p id={unavailable === undefined ? undefined : reasonId} role='status'>
              Restored the previous layout.
            </p>
          ) : undefined}
          {restoreError ? <p role='alert'>{restoreError}</p> : undefined}
        </ChatToolCardBody>
      </ChatToolCardContent>
    </ChatToolCard>
  );
}
