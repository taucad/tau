import { useProjectAvailability } from '#hooks/use-project-availability.js';
import { CoveringSheetStatus } from '#routes/w.$workspace.$project/covering-sheet.js';
import { PaneWaitSkeleton, ProjectWaitSkeleton } from '#routes/w.$workspace.$project/project-wait-skeleton.js';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { useSelector } from '@xstate/react';
import { Button } from '@taucad/ui/components/button';
import { useRevisionCommands, useRevisionStatus } from '#hooks/use-revision-status.js';
import { useProject } from '#hooks/use-project.js';
import { ActiveChatProvider, useChatSessionInScope } from '#hooks/active-chat-provider.js';
import { ComposerAgentProvider } from '#components/chat/use-composer-agent.js';
import { ChatTurnHost } from '#chat-clients/chat-turn-host.js';
import { ChatSignInReturn } from '#routes/w.$workspace.$project/chat-sign-in-return.js';
import { ENV } from '#environment.config.js';
import { ChatLaneFrame } from '#routes/w.$workspace.$project/workspace-frame.js';
import { lazyCode } from '@taucad/ui-core/lib/lazy-code';
import { useAdmissionCommitRef, useAdmissionInputLane, useAdmissionOutboxRef } from '#hooks/use-admission.js';
import { QueuedSends } from '#routes/w.$workspace.$project/queued-sends.js';

/* Debug-only probes for the e2e specs, with the headless capture recipe: their own chunk (progressive loading PL5). */
const DebugProbes = lazyCode(async () => {
  const module = await import('#chat-clients/debug-probes.js');
  return { default: module.DebugProbes };
});

/**
 * Renders when `ensureFocusedChatActor` rejects. Surfaces the typed
 * error from the editor machine and offers a retry CTA that dispatches
 * `retryEnsureFocusedChat`, re-invoking the actor without a full reload.
 *
 * Receives the editor `error` from the machine context so the user sees
 * the underlying failure (worker offline, IDB quota, etc.) rather than
 * a generic message.
 */
export function FocusedChatErrorPanel({ error }: { readonly error: Error }): React.JSX.Element {
  const { editorRef } = useProject();
  const onRetry = useCallback(() => {
    editorRef.send({ type: 'retryEnsureFocusedChat' });
  }, [editorRef]);
  /* E2d: only an input lane (the `admissionOrder` flag) draws queued messages; without it no element is created. */
  const hasOutbox = useAdmissionInputLane();

  return (
    <div
      className='flex size-full flex-col items-center justify-center gap-4 bg-sidebar/50 p-6 text-center'
      data-slot='floating-panel'
      role='alert'
      data-testid='focused-chat-error-panel'
    >
      <div className='space-y-1'>
        <p className='text-sm font-medium'>Couldn&apos;t open this project&apos;s chat</p>
        <p className='text-xs text-muted-foreground'>{error.message}</p>
      </div>
      <Button onClick={onRetry} variant='outline' size='sm'>
        Try again
      </Button>
      {/* E2d (P37): a Send made before the chat bound stays queued here, with why, until the retry binds it. */}
      {hasOutbox ? <QueuedSends isInline /> : null}
    </div>
  );
}

/* The chat's session-scoped hosts, beside the panes while a session is in scope, so their arrival moves no pane. */
const sessionHosts = (
  <>
    {/* The chat's one turn host: it owns the agent-host binding and the
        bodyless body factory, which every consumer of `useCadChatClient`
        used to write over each other. */}
    <ChatTurnHost />
    {/* The chat's one owner of a return from sign-in: the card that sends the person there only arms it. */}
    <ChatSignInReturn />
    {ENV.TAU_DEBUG ? (
      <Suspense fallback={null}>
        <DebugProbes />
      </Suspense>
    ) : null}
  </>
);

/**
 * Provider mount for the editor surface. Sole owner of
 * `<ActiveChatProvider>` so every session-required consumer in the
 * editor — viewer toolbar (`CaptureViewControl`), chat pane
 * (`ChatHistory`), file tree, parameters, etc. — sees the same live
 * `Chat` instance.
 *
 * The provider stays at one place in the tree and takes a chat id that may be absent (STO-25 E2b, design Finding 6):
 * every state below renders the same elements above the panes, so the focused chat arriving after the panes mounted
 * (a chat project's records land last) remounts none of the panes, the viewer included. Inside a pane, a part that
 * reads the chat's session gates on `useChatSessionInScope()`, since for one pass the chat id is set and no session is
 * in scope. One sub-pane still remounts when the session arrives: the Print panel (`AvailablePrintPanel`), whose
 * approval bridge is render data from the chat's session hooks, which take no absent chat.
 *
 * - Before the editor is `ready` with no chat: the `fallback`, in the panes' place.
 * - `ready` with no chat yet (optional chat discovery deferred): the panes, with no session in scope; the
 *   chat pane's {@link ChatHistoryGate} draws its own wait, and session-required controls wait for a real ID.
 * - During runtime ensure (`ready.operation.ensuringFocusedChat`), `focusedChatId` may be transiently `undefined`.
 *   The previous `chatId` stays bound via `lastValidChatId`.
 * - The `fallback` is also the fallback of the session's own Suspense boundary, below the provider, so a suspension
 *   in the layout never hides the provider and releases the session.
 */
export function ChatInterfaceSessionGate({
  children,
  fallback,
}: {
  readonly children: React.ReactNode;
  readonly fallback: React.ReactNode;
}): React.JSX.Element {
  'use no memo';

  const { editorRef, routeKey } = useProject();
  const focusedChatId = useSelector(editorRef, (state) => state.context.focusedChatId);
  const [lastValidChatId, setLastValidChatId] = useState(focusedChatId);

  useEffect(() => {
    if (focusedChatId !== undefined && focusedChatId !== lastValidChatId) {
      // oxlint-disable-next-line react/set-state-in-effect -- The `use no memo` boundary preserves the provider's same-commit chat handoff.
      setLastValidChatId(focusedChatId);
    }
  }, [focusedChatId, lastValidChatId]);

  const effectiveChatId = focusedChatId ?? lastValidChatId;
  const isReady = useSelector(editorRef, (state) => state.matches('ready'));
  /* E2d (`admissionOrder` flag): the input lane listens to this page's served composer input, from the gate's commit,
   * before the editor is ready or a chat is in scope. Without the flag there is no ref and no element. */
  const outboxRef = useAdmissionOutboxRef();

  return (
    <>
      {outboxRef === undefined ? null : <span hidden ref={outboxRef} />}
      <ActiveChatProvider
        chatId={effectiveChatId}
        projectId={routeKey}
        sessionHosts={sessionHosts}
        placeholder={effectiveChatId === undefined && !isReady ? fallback : undefined}
      >
        {/* The session's own boundary, below the provider and the turn host, which own the session's lifetime: a
            resource first rendered in the layout's subtree after the session is acquired (a stylesheet with a
            precedence, a lazy chunk) hides only the layout here. A boundary above the provider would hide the provider
            too, and its hide releases the session's last view, so the store disposes it (Progressive Loading Policy
            rule 9). The fallback is the gate's own marker in the layout's place: the frame shows through, its composer
            box keeps the served input, and the hidden layout's marker leaves the accessibility tree with it. */}
        <Suspense fallback={fallback}>
          <ComposerAgentProvider>{children}</ComposerAgentProvider>
        </Suspense>
      </ActiveChatProvider>
    </>
  );
}

/**
 * Visual gate for the chat pane's transcript lane. The input lane is not gated here (STO-25 E2d, design revision 8):
 * the frame's served input takes typing from the route fact, and with the `admissionOrder` flag its Send goes to the
 * outbox from `entryOnce` ({@link ChatInterfaceSessionGate} hands the input lane that input), and the messages it
 * queued show in the lane's wait ({@link QueuedSends}) until the chat binds. Decides between the lane's frame (while
 * the project opens, with the transcript's shape, or while the editor
 * machine is re-ensuring the focused chat), the typed error panel (when
 * ensure rejected), or the pane's real content.
 *
 * Does NOT mount `<ActiveChatProvider>` — that is owned by
 * {@link ChatInterfaceSessionGate} so the viewer toolbar and every
 * other pane share the same provider scope. Mounting it here would
 * leave outside-pane consumers (e.g. `CaptureViewControl`) without a
 * session and crash the editor route (see provider-hoist plan).
 */
export function ChatHistoryGate({ children }: { readonly children: React.ReactNode }): React.JSX.Element {
  const content = useChatHistoryGateContent(children);
  /* E2c (`admissionOrder` flag): the transcript lane reports the urgent outputs to the admission fold from the commit
   * it renders in, below the reveal and the session gate (rule 2); without the flag there is no ref and no element. */
  const urgentRef = useAdmissionCommitRef(noUnits, 'transcript', true);
  return (
    <>
      {urgentRef === undefined ? null : <span hidden ref={urgentRef} />}
      {content}
    </>
  );
}

const noUnits = [] as const;

/**
 * What the chat lane shows now, as {@link ChatHistoryGate} decides it.
 *
 * @param children - The pane's real content.
 * @returns The lane's content.
 */
function useChatHistoryGateContent(children: React.ReactNode): React.JSX.Element {
  const { editorRef } = useProject();
  /* Open on the chats' own records (SP2h), never on a partial history (I7): not on the whole apply. */
  const availability = useProjectAvailability('chats');
  const chats = useRevisionStatus()?.sync.chats;
  const { syncNow } = useRevisionCommands();
  const focusedChatId = useSelector(editorRef, (state) => state.context.focusedChatId);

  const focusedChatError = useSelector(editorRef, (state) => state.context.focusedChatError);
  const isEnsuring = useSelector(
    editorRef,
    (state) =>
      state.matches({ loading: 'ensuringFocusedChat' }) ||
      state.matches({ ready: { operation: 'ensuringFocusedChat' } }),
  );
  const isUnresolved = useSelector(editorRef, (state) =>
    state.matches({ ready: { operation: 'focusedChatUnresolved' } }),
  );
  /* The pane's content reads the chat's session, which the session gate's provider puts in scope once acquired. */
  const hasSession = useChatSessionInScope();
  /* E2d: the input lane's queued messages, drawn in the lane's wait; without the flag no element is created. */
  const hasOutbox = useAdmissionInputLane();
  const queued = hasOutbox ? <QueuedSends /> : null;

  if (availability !== 'ready') {
    /* The lane keeps its frame through the open and its feed draws the transcript's shape; the viewer says the open
       (Progressive Loading Policy rules 15 and 17). The frame's composer box, served from first paint, stays over the
       lane's foot until a composer adopts it, and queues a send meanwhile (rule 20). */
    return (
      <ChatLaneFrame headerStatus={<CoveringSheetStatus />}>
        <ProjectWaitSkeleton state={availability} shape='transcript' label='Chat' />
        {queued}
      </ChatLaneFrame>
    );
  }
  if (focusedChatId === undefined && !focusedChatError && chats !== 'disabled' && chats !== 'failed') {
    /* The chats are still on their way: the lane keeps its frame and its feed draws the transcript's shape, with no
       words (Progressive Loading Policy rule 15; UI Policy § 5). */
    return (
      <ChatLaneFrame>
        <PaneWaitSkeleton shape='transcript' label='Chat' />
        {queued}
      </ChatLaneFrame>
    );
  }
  if (focusedChatId === undefined && !focusedChatError) {
    return (
      <div className='flex size-full flex-col items-center justify-center gap-2 p-6 text-center' role='status'>
        <p className='text-sm font-medium'>
          {chats === 'disabled' ? 'Chats aren’t included in this project’s backup' : 'Couldn’t load chat history'}
        </p>
        <p className='max-w-64 text-xs text-muted-foreground'>
          {chats === 'disabled'
            ? 'Your project files are available. Create a new chat to work here.'
            : 'Your project files are available. Try loading your chats again.'}
        </p>
        {chats === 'failed' ? (
          <Button size='sm' variant='outline' onClick={syncNow}>
            Try again
          </Button>
        ) : null}
        {/* E2d (P37): queued, with why, until the chats land and a chat binds. */}
        {hasOutbox ? <QueuedSends isInline /> : null}
      </div>
    );
  }
  if (isUnresolved && focusedChatError) {
    return <FocusedChatErrorPanel error={focusedChatError} />;
  }

  if (isEnsuring || !hasSession) {
    /* The focused chat is being established again, or its session is not in scope yet: the same frame and shape, no
       words. */
    return (
      <ChatLaneFrame>
        <PaneWaitSkeleton shape='transcript' label='Chat' />
        {queued}
      </ChatLaneFrame>
    );
  }

  // oxlint-disable-next-line react/jsx-no-useless-fragment -- forwarding children verbatim
  return <>{children}</>;
}
