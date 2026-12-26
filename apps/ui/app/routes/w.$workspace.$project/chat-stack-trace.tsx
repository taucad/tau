import type { KernelId } from '@taucad/types/constants';
import { useCallback, useLayoutEffect, useMemo, useRef } from 'react';
import type { KernelIssue, IssueSeverity } from '@taucad/runtime';
import { generateChatStartupRequestId } from '@taucad/project-core/chat-id';
import { languageFromKernel } from '@taucad/types/constants';
import { formatViewerIssue, ViewerIssues as ViewerIssuesBar } from '@taucad/workbench-panes/shell/viewer-issues';
import type { ViewerIssueLocation, ViewerNotice } from '@taucad/workbench-panes/shell/viewer-issues';
import { MarkdownViewer } from '@taucad/editor-ui/components/markdown/markdown-viewer';
import { useProject } from '#hooks/use-project.js';
import { useChatSessionInScope } from '#hooks/active-chat-provider.js';
import { useCad, useCadSelector } from '#hooks/use-cad.js';
import { useNativeKernelDownload } from '#hooks/use-native-kernel-download.js';
import type { NativeKernelDownload } from '#hooks/use-native-kernel-download.js';
import { useWindowsSandboxNotice } from '#hooks/use-windows-sandbox-notice.js';
import { windowsSandboxSetupStateOf } from '@taucad/types/desktop-sandbox';
import { formatBytes } from '@taucad/ui-core/lib/format-bytes';
import { useChats } from '#hooks/use-chats.js';
import { useCadChatClient } from '#chat-clients/use-cad-chat-client.js';
import { buildUserMessage } from '#utils/chat.utils.js';
import { decodeTextFile } from '@taucad/ui-core/utils/filesystem.utils';
import { useFileManager } from '#hooks/use-file-manager.js';
import { useProjectWorkspace } from '#routes/w.$workspace.$project/project-workspace-context.js';
import { selectCadEntryIssues, selectCadFailureIssues } from '#machines/cad.machine.js';
import { useOptionalGraphics, useOptionalGraphicsSelector } from '@taucad/viewer/hooks/use-graphics';
import { selectSvgMarkerIds } from '@taucad/viewer/machines/graphics.machine';
import type { IssueMarkerId } from '@taucad/viewer/graphics/metadata/issue-marker';

const severityRank: Record<IssueSeverity, number> = { error: 0, warning: 1, info: 2 };

const noMarkers: ReadonlySet<IssueMarkerId> = new Set();

type FormatErrorPromptOptions = {
  errors: readonly KernelIssue[];
  filePath: string;
  code: string;
  /** The kernel the file is written for; absent under Auto while no kernel has bound the entry. */
  kernel: KernelId | undefined;
};

/**
 * Formats one or more kernel issues into a prompt for AI assistance.
 */
function formatErrorPrompt({ errors, filePath, code, kernel }: FormatErrorPromptOptions): string {
  const [first] = errors;
  const errorText = errors.map((error) => formatViewerIssue(error)).join('\n\n');

  // Get code context around the first issue's line (if available)
  let codeContext = '';
  const errorLine = first?.location?.startLineNumber;
  if (code && errorLine) {
    const lines = code.split('\n');
    const startLine = Math.max(0, errorLine - 3);
    const endLine = Math.min(lines.length, errorLine + 3);
    const contextLines = lines.slice(startLine, endLine);
    codeContext = contextLines
      .map((line, index) => {
        const lineNumber = startLine + index + 1;
        const marker = lineNumber === errorLine ? '> ' : '  ';

        return `${marker}${lineNumber} | ${line}`;
      })
      .join('\n');
  }

  const subject = errors.length > 1 ? `${errors.length} issues` : 'an error';
  const pronoun = errors.length > 1 ? 'them' : 'it';
  /* Tau's copy in the person's voice: it asks for the answer a person who pressed a button wants, the fix and what was
   * wrong in plain words (agent user-facing prose blueprint, U4). */
  return `I'm getting ${subject} in my ${kernel ?? 'model'} code and need help fixing ${pronoun}. Fix ${pronoun} and tell me in plain words what was wrong.

**File:** ${filePath}

${errorText}

${
  codeContext
    ? `**Code Context:**
\`\`\`
${codeContext}
\`\`\`
`
    : ''
}
${
  code
    ? `**Full Code:**
\`\`\`${kernel === undefined ? '' : languageFromKernel[kernel]}
${code}
\`\`\`
`
    : ''
}

Please analyze the error and fix the code. Focus on:
1. Identifying the root cause of the error
2. Providing a corrected version of the code
3. Explaining what was wrong and why the fix works

Please update the code to resolve this error.`;
}

/**
 * The notice for a native kernel the desktop is downloading on first use, or could not download.
 * @param download - The download's state.
 * @returns A notice that cancels a running download or retries a stopped one.
 */
/**
 * The notice for an engine a kernel could not fetch (`details.engineFailure`, such as cadmpeg's engine from the
 * dependency host). Nothing in the runtime keeps the refusal, so rendering again fetches again: the notice offers that
 * as "Retry", because a failed build re-runs only on an edit and a native file is not edited.
 * @param issues - The failed build's issues.
 * @param retry - Renders the model again.
 * @returns The notice, or `undefined` when no engine delivery failed.
 */
const engineDeliveryNotice = (
  issues: readonly KernelIssue[] | undefined,
  retry: () => void,
): ViewerNotice | undefined => {
  for (const issue of issues ?? []) {
    if (issue.severity !== 'error' || typeof issue.details !== 'object' || issue.details === null) {
      continue;
    }
    const failure: unknown = Reflect.get(issue.details, 'engineFailure');
    if (typeof failure !== 'string') {
      continue;
    }
    const host: unknown = Reflect.get(issue.details, 'host');
    const where = typeof host === 'string' && host !== '' ? host : 'the engine host';
    return {
      message: `The model renders once its engine loads. Retry when ${where} is reachable; no reload is needed.`,
      actionLabel: 'Retry',
      onAct: retry,
    };
  }
  return undefined;
};

const downloadNotice = (download: NativeKernelDownload): ViewerNotice => {
  if (download.status === 'stopped') {
    return { message: download.message, actionLabel: 'Retry', onAct: download.retry };
  }
  const size = download.byteLength === undefined ? '' : ` (${formatBytes(download.byteLength)})`;
  const { progress } = download;
  return {
    message: `Downloading the ${download.kernel} kernel runtime${size}. It is needed once; the model renders when it is ready.`,
    actionLabel: 'Cancel',
    onAct: download.cancel,
    progress: progress === undefined || progress.total <= 0 ? 0 : Math.min(100, (progress.done / progress.total) * 100),
  };
};

type ViewerIssuesProps = Readonly<{
  /** Entry path being rendered in this viewer */
  entryPath: string;
  /** Shown first in the list, which opens for it: the view cannot show anything until it is resolved. */
  notice?: ViewerNotice;
  /**
   * Places the two parts in the viewer bar: `segment` (the failure and issue counts, which toggles the list) at
   * the start of its controls line, and `list` (the open issues) directly above that line.
   */
  children: (parts: Readonly<{ segment: React.ReactNode; list: React.ReactNode }>) => React.ReactNode;
}>;

/** Issue messages are Markdown, such as a backticked name. */
const renderIssueMessage = (message: string): React.ReactNode => (
  <MarkdownViewer className='inline w-auto! text-xs text-inherit [&_code]:bg-muted'>{message}</MarkdownViewer>
);

type FixInChat = (issues: readonly KernelIssue[], createNewChat: boolean) => Promise<void>;

/**
 * Fix in chat, which needs the focused chat's session: it renders nothing, and holds its handler in `handlerRef` for
 * the issues beside it, so their content keeps its mount when the session arrives (STO-25 E2b).
 */
function ChatFixInChat({ handlerRef }: { readonly handlerRef: React.RefObject<FixInChat | undefined> }): undefined {
  const { getMainFilename, routeKey, setFocusedChatId } = useProject();
  const { setChatOpen } = useProjectWorkspace();
  const fileManager = useFileManager();
  const { createChat } = useChats(routeKey, { enabled: false });
  // The chat-client composes the per-request `agent` payload (model, kernel,
  // mode, toolChoice, testingEnabled, snapshot, contextPayload) from the
  // current chat's active values. Fix-in-chat no longer stamps any of those
  // fields onto the user message — the regression-coverage test asserts the
  // captured wire body carries the full `agent` block via the chat-client.
  const cadChat = useCadChatClient();
  const { agent } = cadChat;

  const handleFixInChat = useCallback(
    async (targets: readonly KernelIssue[], createNewChat: boolean) => {
      if (targets.length === 0) {
        return;
      }

      /* Under Auto the code is in the kernel the runtime bound for the entry (the snapshot's owner). */
      const fixKernel = agent.kernel === 'auto' ? agent.snapshot?.kernel?.owner?.kernel : agent.kernel;
      const filePath = await getMainFilename();
      const fileContent = await fileManager.readFile(filePath);
      const code = decodeTextFile(fileContent);

      const errorPrompt = formatErrorPrompt({
        errors: targets,
        filePath,
        code,
        kernel: fixKernel,
      });

      setChatOpen(true);

      if (createNewChat) {
        // Persist the pending user message with an explicit one-shot startup
        // request so hydration can fire this intentional Fix-in-chat turn
        // without treating every pending user tail as command state.
        const message = buildUserMessage({ text: errorPrompt });
        const newChat = await createChat({
          name: 'New chat',
          messages: [message],
          startupRequest: {
            id: generateChatStartupRequestId(),
            kind: 'regenerate-tail',
            messageId: message.id,
            message,
            source: 'fix-with-ai-new-chat',
            createdAt: Date.now(),
          },
          activeExecution: agent.execution,
          ...(fixKernel === undefined ? {} : { activeKernel: fixKernel }),
        });
        setFocusedChatId(newChat.id);
      } else {
        void cadChat.submit({ text: errorPrompt });
      }
    },
    [
      getMainFilename,
      fileManager,
      agent.kernel,
      agent.snapshot?.kernel?.owner?.kernel,
      agent.execution,
      createChat,
      setFocusedChatId,
      cadChat,
      setChatOpen,
    ],
  );
  useLayoutEffect(() => {
    handlerRef.current = handleFixInChat;
    return () => {
      handlerRef.current = undefined;
    };
  }, [handleFixInChat, handlerRef]);
  return undefined;
}

/**
 * The CAD actor's issues for this entry in the shared viewer issues (the running phase is the top pill,
 * `ChatViewerStatus`), with the first-use download of a native kernel in place of its refusal.
 */
function ViewerIssuesContent({
  entryPath,
  notice,
  children,
  onFixInChat,
}: ViewerIssuesProps &
  Readonly<{
    onFixInChat?: (issues: readonly KernelIssue[], createNewChat: boolean) => Promise<void>;
  }>): React.ReactNode {
  const { projectRef, editorRef } = useProject();
  const openLocation = useCallback(
    ({ fileName, lineNumber, column }: ViewerIssueLocation) => {
      editorRef.send({
        type: 'openFile',
        path: fileName,
        source: 'user',
        lineNumber: lineNumber ?? 1,
        column: column ?? 1,
      });
    },
    [editorRef],
  );

  // CadProvider may retain the previous project's actor during a transition.
  const selectIsCadActorStale = useCallback(
    (snapshot: Parameters<typeof selectCadFailureIssues>[0]) => snapshot.context.parentRef !== projectRef,
    [projectRef],
  );
  const isCadActorStale = useCadSelector(selectIsCadActorStale, true);

  const failureIssues = useCadSelector(selectCadFailureIssues, undefined);
  const selectEntryIssues = useMemo(() => selectCadEntryIssues(entryPath), [entryPath]);
  const entryIssues = useCadSelector(selectEntryIssues, undefined);
  const errors = isCadActorStale ? undefined : (failureIssues ?? entryIssues);
  const ordered = useMemo(
    () => [...(errors ?? [])].sort((a, b) => severityRank[a.severity] - severityRank[b.severity]),
    [errors],
  );

  // Download on first use: a native kernel the desktop has not prepared yet downloads at once and renders again.
  const cad = useCad();
  const renderAgain = useCallback(() => {
    cad?.send({ type: 'initializeModel', entryPath });
  }, [cad, entryPath]);
  const download = useNativeKernelDownload(ordered, renderAgain);
  /* A native kernel Tau's Windows sandbox refused, in a state setup repairs: the sandbox's own notice replaces the
     refusal text and a stopped download's Retry, which could not help (Windows sandbox target state, W3). */
  const stoppedDownload = download?.status === 'stopped' ? download : undefined;
  const sandboxNotice = useWindowsSandboxNotice(
    [...ordered.map((issue) => issue.message), ...(stoppedDownload === undefined ? [] : [stoppedDownload.message])],
    () => {
      if (stoppedDownload === undefined) {
        renderAgain();
      } else {
        stoppedDownload.retry();
      }
    },
  );
  const shown = ordered.filter(
    (issue) =>
      (download === undefined || issue.code !== 'KERNEL_NOT_PREPARED') &&
      (sandboxNotice === undefined || windowsSandboxSetupStateOf(issue.message) === undefined),
  );
  // Only while the build stands failed: a retry in flight leaves the entry's old issues listed until it settles.
  const engineRetry = isCadActorStale ? undefined : engineDeliveryNotice(failureIssues, renderAgain);
  const notices = [
    notice,
    sandboxNotice,
    download === undefined || (sandboxNotice !== undefined && stoppedDownload !== undefined)
      ? undefined
      : downloadNotice(download),
    engineRetry,
  ].filter((listed): listed is ViewerNotice => listed !== undefined);
  const isFailed =
    !isCadActorStale &&
    failureIssues !== undefined &&
    failureIssues.length > 0 &&
    ((!download && sandboxNotice === undefined) || shown.length > 0);

  // "Show on board": an issue that names a check marker the pane's board drawing holds frames and marks it (W6).
  const graphics = useOptionalGraphics();
  const markerIds = useOptionalGraphicsSelector(selectSvgMarkerIds, noMarkers);
  const showMarker = useCallback(
    (markerId: IssueMarkerId) => {
      graphics?.send({ type: 'revealSvgMarker', markerId });
    },
    [graphics],
  );

  return (
    <ViewerIssuesBar
      issues={shown}
      markerIds={markerIds}
      onShowMarker={showMarker}
      isFailed={isFailed}
      notices={notices}
      onOpenLocation={openLocation}
      onFix={onFixInChat === undefined ? undefined : async ({ issues }) => onFixInChat(issues, false)}
      onFixInNewChat={onFixInChat === undefined ? undefined : async ({ issues }) => onFixInChat(issues, true)}
      renderMessage={renderIssueMessage}
    >
      {children}
    </ViewerIssuesBar>
  );
}

/** Diagnostics retain their normal controls while optional chat data arrives. */
export function ViewerIssues(props: ViewerIssuesProps): React.ReactNode {
  /* Fix in chat reads the chat's session: offered once the session is in scope, not on the chat id. */
  const isSessionInScope = useChatSessionInScope();
  const fixInChatRef = useRef<FixInChat | undefined>(undefined);
  const fixInChat = useCallback<FixInChat>(async (issues, createNewChat) => {
    await fixInChatRef.current?.(issues, createNewChat);
  }, []);
  return (
    <>
      {isSessionInScope ? <ChatFixInChat handlerRef={fixInChatRef} /> : null}
      <ViewerIssuesContent {...props} onFixInChat={isSessionInScope ? fixInChat : undefined} />
    </>
  );
}
