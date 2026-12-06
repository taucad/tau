import { Component, Fragment, createContext, useContext } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import { RotateCcw, TriangleAlert } from 'lucide-react';
import type { MyMessagePart, MyUIMessage } from '@taucad/chat';
import { Button } from '@taucad/ui/components/button';
import { ChatToolError } from '#components/chat/chat-tool-error.js';
import { reportToolPartFailure, toolPartLabel } from '#lib/chat-part-reporting.js';
import type { ToolPartLabel } from '#lib/chat-part-reporting.js';
import { useChatContext, useChatSelector } from '#hooks/use-chat.js';
import type { ChatContextValue } from '#hooks/use-chat.js';

/*
 * The chat's containment rings (chat tool part isolation blueprint R1, WP1). Ring 1 wraps each rendered part of an
 * assistant message (`ChatPart`), ring 2 each message of a turn (`ChatMessageBoundary`). A part or message that throws
 * while rendering is replaced in place by a compact failed step, so its siblings, the other messages, the task list
 * and the composer stay mounted (TPI-3); the panel's own boundary is the last resort.
 */

/** What a failed part or message shows in its place. */
export type PartBoundaryFallbackProps = {
  readonly error: unknown;
  /** Renders the content again, from new. Absent once a retry failed again: one retry per identity (OQ4). */
  readonly retry?: () => void;
};

type PartBoundaryProps = {
  /** The content's data: when it changes (a new part or message object) a failed boundary renders again unasked. */
  readonly resetKey: unknown;
  /**
   * Called for every failure the boundary catches, its retries included: the reporter sends one event per part
   * identity and state (`ErrorDetails.dedupeKey`), and recording that key on each thrown value is what drops the root
   * hook's copy of it.
   */
  readonly onError: (error: unknown, componentStack: string | undefined) => void;
  readonly fallback: (props: PartBoundaryFallbackProps) => ReactNode;
  readonly children: ReactNode;
};

type PartBoundaryState = {
  readonly hasError: boolean;
  readonly error: unknown;
  readonly resetKey: unknown;
  /** Bumped by a retry: the content mounts from new instead of rendering its failed tree again. */
  readonly generation: number;
  readonly hasRetried: boolean;
};

/** No reset key yet: never equal to a part or message. */
const unsetResetKey = Symbol('unset reset key');

/**
 * An error boundary for one chat part or message, in the shape of `CloudSurfaceBoundary` and the floating panel's
 * boundary. The parent keys it by the part's (or message's) identity, so one instance is one identity: it hands every
 * failure to `onError`, whose reporter sends one event per identity and state (TPI-4), and it offers one retry.
 */
export class PartBoundary extends Component<PartBoundaryProps, PartBoundaryState> {
  public static getDerivedStateFromError(error: unknown): Partial<PartBoundaryState> {
    return { hasError: true, error };
  }

  public static getDerivedStateFromProps(
    props: PartBoundaryProps,
    state: PartBoundaryState,
  ): Partial<PartBoundaryState> {
    if (Object.is(props.resetKey, state.resetKey)) {
      return {};
    }
    // New data for the same identity: render it, no click needed. A retry already spent stays spent.
    return { resetKey: props.resetKey, hasError: false, error: undefined };
  }

  /* The first render takes its reset key from its props (`getDerivedStateFromProps` runs before it). */
  public override state: PartBoundaryState = {
    hasError: false,
    error: undefined,
    resetKey: unsetResetKey,
    generation: 0,
    hasRetried: false,
  };

  public override componentDidCatch(error: unknown, errorInfo: ErrorInfo): void {
    this.props.onError(error, errorInfo.componentStack ?? undefined);
  }

  public override render(): ReactNode {
    if (this.state.hasError) {
      return this.props.fallback({
        error: this.state.error,
        ...(this.state.hasRetried ? {} : { retry: this.handleRetry }),
      });
    }
    return <Fragment key={this.state.generation}>{this.props.children}</Fragment>;
  }

  private readonly handleRetry = (): void => {
    this.setState((state) => ({
      hasError: false,
      error: undefined,
      generation: state.generation + 1,
      hasRetried: true,
    }));
  };
}

/** Where a part identity lives: its message, its key within the message (the tool call id for a tool) and its place. */
export type ChatPartIdentity = {
  /** The chat, where the surface knows it; within a transcript message ring 2 provides it. */
  readonly chatId?: ChatContextValue['activeChatId'];
  readonly messageId: MyUIMessage['id'];
  readonly partKey: string;
  /** The part's index in its message's parts. */
  readonly partIndex?: number;
};

/** The surface that mounts a part. */
export type ChatPartSurface = 'transcript' | 'packages-panel';

/** The chat of the message ring 2 holds, for the parts inside it: one context read per part, no store subscription. */
const MessageChatIdContext = createContext<ChatContextValue['activeChatId'] | undefined>(undefined);

/** A tool part's own state; any other part has none the reporter knows. */
const isToolPart = (part: MyMessagePart): part is Extract<MyMessagePart, { toolCallId: string }> =>
  part.type === 'dynamic-tool' || part.type.startsWith('tool-');

/**
 * The label a non-tool part (text, a thought, a source, data) reports under: `retired`, the allowlist's name for a
 * part no registry entry describes. Never the part's type, so a report's labels stay the allowlist's.
 */
const nonToolLabel: ToolPartLabel = { tool: 'retired', toolKind: 'retired' };

type PartFailure = {
  readonly error: unknown;
  readonly componentStack: string | undefined;
  readonly part: MyMessagePart;
  readonly identity: ChatPartIdentity;
  readonly surface: ChatPartSurface;
};

/**
 * Report a part that failed to render, content-safe (TPI-5): the allowlisted tool and state, random ids and the
 * component stack, never the error's message. One event per part identity and state, across retries, re-renders and
 * the root hook (TPI-4).
 *
 * @param failure - The error, React's component stack and the part's identity.
 */
const reportPartFailure = ({ error, componentStack, part, identity, surface }: PartFailure): void => {
  const isTool = isToolPart(part);
  void reportToolPartFailure(error, {
    ...(isTool ? toolPartLabel(part) : nonToolLabel),
    partState: isTool ? part.state : 'unknown',
    boundary: 'part',
    surface,
    ...(identity.chatId === undefined ? {} : { chatId: identity.chatId }),
    messageId: identity.messageId,
    ...(isTool ? { toolCallId: part.toolCallId } : {}),
    ...(identity.partIndex === undefined ? {} : { partIndex: identity.partIndex }),
    ...(componentStack ? { componentStack } : {}),
  });
};

/**
 * A short name of what a part shows, for its failed step. Display only: never reported.
 *
 * @param part - The part that failed.
 * @returns A noun such as `read file`, `text` or `thought`.
 */
const partNoun = (part: MyMessagePart): string => {
  if (part.type === 'dynamic-tool') {
    return part.toolName.replaceAll('_', ' ');
  }
  if (part.type.startsWith('tool-')) {
    return part.type.slice('tool-'.length).replaceAll('_', ' ');
  }
  if (part.type === 'reasoning') {
    return 'thought';
  }
  if (part.type.startsWith('source-')) {
    return 'source';
  }
  if (part.type.startsWith('data-')) {
    return 'update';
  }
  return part.type;
};

/**
 * The error's constructor name, the only detail a failed step shows: its message can hold chat content.
 *
 * @param error - The thrown value.
 * @returns `TypeError`, `Error`, … or the value's type for a non-error.
 */
const errorName = (error: unknown): string => (error instanceof Error ? error.name : typeof error);

function FailedStep({
  noun,
  text,
  error,
  retry,
}: PartBoundaryFallbackProps & { readonly noun: string; readonly text: string }): React.JSX.Element {
  return (
    <div className='flex min-w-0 items-start gap-1' data-slot='chat-part-failed'>
      <ChatToolError
        className='min-w-0 flex-1'
        icon={TriangleAlert}
        noun={noun}
        errorText={`${text} (${errorName(error)})`}
      />
      {retry === undefined ? undefined : (
        <Button variant='ghost' size='xs' className='shrink-0' onClick={retry}>
          <RotateCcw />
          Retry
        </Button>
      )}
    </div>
  );
}

type ChatPartProps = {
  /** The part as the transcript holds it: a new object means new data, which renders again unasked. */
  readonly part: MyMessagePart;
  readonly identity: ChatPartIdentity;
  readonly surface?: ChatPartSurface;
  readonly children: ReactNode;
};

/**
 * Ring 1: one rendered part of an assistant message, contained. A part that throws shows a compact failed step in its
 * own place (inside its activity row, so groups and folds keep working), is reported once per part and state, and offers one retry.
 *
 * @param props - The part, its identity and what renders it.
 * @returns The part's rendering, or its failed step.
 */
export function ChatPart({ part, identity, surface = 'transcript', children }: ChatPartProps): React.JSX.Element {
  const messageChatId = useContext(MessageChatIdContext);
  const chatId = identity.chatId ?? messageChatId;
  return (
    <PartBoundary
      resetKey={part}
      onError={(error, componentStack) => {
        reportPartFailure({
          error,
          componentStack,
          part,
          identity: chatId === undefined ? identity : { ...identity, chatId },
          surface,
        });
      }}
      fallback={(props) => <FailedStep {...props} noun={partNoun(part)} text="Tau couldn't show this step." />}
    >
      {children}
    </PartBoundary>
  );
}

/**
 * Ring 2: one message of a turn, contained. It catches the message's own work above its parts (grouping, activity
 * summaries, the fold line, the revision marker), keyed by the message object so new data renders again unasked. It
 * reports with no part, under the fixed label `retired` (no registry entry describes a message) and the state
 * `unknown`, so one message is one event. It also gives its parts their chat id.
 *
 * @param props - The message's id and the message's rendering.
 * @returns The message, or its failed step.
 */
export function ChatMessageBoundary({
  messageId,
  children,
}: {
  readonly messageId: MyUIMessage['id'];
  readonly children: ReactNode;
}): React.JSX.Element {
  const { activeChatId } = useChatContext();
  const message = useChatSelector((state) => state.messagesById.get(messageId));
  return (
    <MessageChatIdContext.Provider value={activeChatId}>
      <PartBoundary
        resetKey={message}
        onError={(error, componentStack) => {
          void reportToolPartFailure(error, {
            ...nonToolLabel,
            partState: 'unknown',
            boundary: 'message',
            surface: 'transcript',
            chatId: activeChatId,
            messageId,
            ...(componentStack ? { componentStack } : {}),
          });
        }}
        fallback={(props) => <FailedStep {...props} noun='message' text="Tau couldn't show this message." />}
      >
        {children}
      </PartBoundary>
    </MessageChatIdContext.Provider>
  );
}
