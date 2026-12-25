import { useCallback, useState, useSyncExternalStore } from 'react';
import { ThumbsDown, ThumbsUp } from 'lucide-react';
import { messageRole } from '@taucad/chat/constants';
import { Button } from '@taucad/ui/components/button';
import { useChatSessionStore } from '#hooks/chat-session-store-provider.js';
import { useChatContext, useChatSelector } from '#hooks/use-chat.js';
import { usePrivacyPreferences } from '#hooks/use-privacy-preferences.js';
import { useProject } from '#hooks/use-project.js';
import { useTelemetryPurposes } from '#hooks/use-telemetry-purposes.js';
import { selectRatableRun, selectRunRating } from '#services/chat-rating.js';
import type { RunRating } from '#services/chat-rating.js';
import { commandableChatIdOf } from '#services/agent-chat-id.js';
import { turnIdSchema } from '@taucad/project-core/chat-history-id';

/** Refusals the user's own rating answers: no feedback decision yet, one under an older notice, or a withdrawal. */
const answeredByRating = new Set(['no-decision', 'notice-superseded', 'withdrawn']);

const choices = [
  { value: 'positive', label: 'Good reply', Icon: ThumbsUp },
  { value: 'negative', label: 'Bad reply', Icon: ThumbsDown },
] as const;

/**
 * Rate the run that answered a turn (T12), under the last message of that turn, once the run has ended. Rating is the
 * feedback consent: while the account has not decided, the click records a feedback grant first and then rates. The
 * control is hidden while "Improve Tau for everyone" is off or unknown, so a click never grants what the user switched
 * off, and while the project refuses feedback for another reason. A run is rated once, so the first choice stands and
 * the control then shows it. What it shows is this device's rating record (D11): a choice shows as pending until the
 * record holds it, and says so when it could not be written, leaving the reply unrated.
 *
 * @param props - `messageId` is the turn's last message.
 * @returns The two rating buttons, or nothing.
 */
export function ChatMessageRating({ messageId }: Readonly<{ messageId: string }>): React.JSX.Element | undefined {
  /* The device's rating record is keyed by the route; the consent question names the cloud project the copy holds. */
  const { routeKey, cloudProjectId } = useProject();
  const { activeChatId } = useChatContext();
  const store = useChatSessionStore();
  const { isAllowed, stateOf, canDecide, decide, isDeciding } = useTelemetryPurposes({
    projectId: cloudProjectId,
    enabled: cloudProjectId !== undefined,
  });
  const { preferences } = usePrivacyPreferences();
  /* The turn's request opens its group; only the group's last message carries the control. */
  const turnId = useChatSelector((state) => {
    const group = state.turnGroups.find((candidate) => candidate.messageIds.includes(messageId));
    const first = group?.messageIds[0];
    return group?.messageIds.at(-1) === messageId &&
      first !== messageId &&
      state.messagesById.get(first ?? '')?.role === messageRole.user
      ? turnIdSchema.safeParse(first).data
      : undefined;
  });
  /* Read inside the chat selector, so the log wakes the control when it says the run ended (D10). */
  const runId = useChatSelector((state) =>
    turnId === undefined ? undefined : selectRatableRun(state.projection, turnId),
  );
  /* The device's record, by subscription: written ratings show from it, across a reload (D10, D11). */
  const { ratings } = store;
  const subscribe = useCallback((listener: () => void) => ratings.subscribe(routeKey, listener), [ratings, routeKey]);
  const snapshot = useCallback(() => ratings.snapshot(routeKey), [ratings, routeKey]);
  const record = useSyncExternalStore(subscribe, snapshot, snapshot);
  /* Only the choice being written, or the one that could not be: never a rating the record does not hold. */
  const [writing, setWriting] = useState<Readonly<{ value: RunRating['value']; failed: boolean }> | undefined>(
    undefined,
  );

  const allowed = isAllowed('feedback');
  const askable = canDecide && answeredByRating.has(stateOf('feedback').refusal ?? '');
  if (runId === undefined || preferences?.allowsAiTraining !== true || !(allowed || askable)) {
    return undefined;
  }
  const rating = selectRunRating(record, activeChatId, runId);
  const isPending = rating === undefined && writing?.failed === false;
  const isFailed = rating === undefined && writing?.failed === true;
  const rate = async (value: RunRating['value']): Promise<void> => {
    if (!allowed) {
      try {
        await decide([{ purpose: 'feedback', granted: true }]);
      } catch {
        /* A refused decision leaves the reply unrated; the refetched answer decides whether to show the control. */
        return;
      }
    }
    setWriting({ value, failed: false });
    try {
      await ratings.rateRun(routeKey, { chatId: commandableChatIdOf(activeChatId), runId }, value);
      setWriting(undefined);
    } catch {
      setWriting({ value, failed: true });
    }
  };

  /* The choice being written is shown dimmed, and pressed only once the record holds it. */
  const pendingValue = isPending ? writing.value : undefined;
  return (
    <span className='flex flex-row items-center' aria-busy={isPending}>
      {choices.map(({ value, label, Icon }) => (
        <Button
          key={value}
          size='icon-xs'
          variant='ghost'
          /* Under a coarse pointer the 24 px action reaches 4 px all round, to the 32 px target it drew before. */
          className='touch-reach-1'
          aria-label={label}
          aria-pressed={rating === value}
          title={`${label} (shared with Tau to improve replies)`}
          disabled={isDeciding || isPending || (rating !== undefined && rating !== value)}
          onClick={async () => {
            await rate(value);
          }}
        >
          <Icon className={rating === value ? 'fill-current' : pendingValue === value ? 'opacity-50' : undefined} />
        </Button>
      ))}
      {/* Always present, so a screen reader announces the message when it appears. */}
      <span role='status' className={isFailed ? 'ml-1 text-xs text-destructive' : undefined}>
        {isFailed ? 'Rating not saved. Try again.' : ''}
      </span>
    </span>
  );
}
