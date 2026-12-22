import { checkoutIdSchema } from '@taucad/project-core/checkout-id';
import { messageIdSchema } from '@taucad/project-core/chat-history-id';
import { describe, expect, it } from 'vitest';
import type { MyUIMessage } from '@taucad/chat';
import { commandOf, turnIntentOf } from '#chat-clients/turn-intent.js';
import { chatIdSchema, commandIdSchema, runIdSchema, startCommandIdOf } from '@taucad/agent-host/wire';
import { idPrefix } from '@taucad/ids';
import { examplePrefixedId } from '@taucad/ids/testing';
import { modelRouteIdSchema } from '@taucad/project-core/model-route-id';

const message = (id: string, role: 'user' | 'assistant'): MyUIMessage =>
  // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- a transcript row is `id` and `role` as far as the rewind point is concerned.
  ({ id, role, parts: [{ type: 'text', text: id }] }) as MyUIMessage;

/** One completed turn, then a second whose user message the provider refused. */
const refusedSecondTurn = [message('u1', 'user'), message('a1', 'assistant'), message('u2', 'user')];

describe('turnIntentOf', () => {
  it('should admit a fresh send as a submit that leases its own message', () => {
    expect(turnIntentOf([], { kind: 'send', messageId: messageIdSchema.parse('u1') })).toEqual({
      trigger: 'submit',
      leaseTurnId: 'u1',
    });
  });

  it('should admit a seeded first turn as a submit', () => {
    expect(turnIntentOf([message('u1', 'user')], { kind: 'regenerate' })).toEqual({
      trigger: 'submit',
      leaseTurnId: 'u1',
    });
  });

  it('should admit an empty transcript as a submit with no lease', () => {
    expect(turnIntentOf([], { kind: 'regenerate' })).toEqual({ trigger: 'submit', leaseTurnId: undefined });
  });

  it('should rewind a completed tail to its own user message', () => {
    expect(turnIntentOf([message('u1', 'user'), message('a1', 'assistant')], { kind: 'regenerate' })).toEqual({
      trigger: 'regenerate',
      leaseTurnId: 'u1',
      retainedMessageIds: [],
    });
  });

  it('should rewind a refused later turn to that turn, not to the previous reply', () => {
    /* The defect this row exists for: deriving from the last *assistant*
     * message leased `u1` and retained nothing, so the host was handed a
     * transcript ending in `u2` over a prefix it had already moved past. */
    expect(turnIntentOf(refusedSecondTurn, { kind: 'regenerate' })).toEqual({
      trigger: 'regenerate',
      leaseTurnId: 'u2',
      retainedMessageIds: ['u1', 'a1'],
    });
  });

  it('should retain nothing when the first message is edited', () => {
    expect(turnIntentOf(refusedSecondTurn, { kind: 'edit', messageId: messageIdSchema.parse('u1') })).toEqual({
      trigger: 'edit',
      leaseTurnId: 'u1',
      retainedMessageIds: [],
    });
  });

  it('should retain the whole prefix when a later message is edited', () => {
    expect(turnIntentOf(refusedSecondTurn, { kind: 'edit', messageId: messageIdSchema.parse('u2') })).toEqual({
      trigger: 'edit',
      leaseTurnId: 'u2',
      retainedMessageIds: ['u1', 'a1'],
    });
  });

  it('should refuse a rewind over an earlier message whose id no message id parses', () => {
    /* The transcript holds the AI SDK's text ids; a prefix naming one the host cannot read is refused here, at the
     * gesture, rather than admitted and refused by the host. */
    expect(() =>
      turnIntentOf([message('', 'user'), message('a1', 'assistant'), message('u2', 'user')], { kind: 'regenerate' }),
    ).toThrow();
  });

  /* T3-D5: an edit is admitted seconds after the gesture — a reattach rebuilds
   * the transcript and a stop truncates its tail. Clamping the missing index to
   * 0 leased a checkout and minted a run id for a rewind point that does not
   * exist, and the dispatcher then returned silently: lifecycle wedged in
   * `invoking`, lease held forever. A turn with no rewind point is refused. */
  it('should refuse an edit for a message the transcript no longer holds', () => {
    expect(() => turnIntentOf(refusedSecondTurn, { kind: 'edit', messageId: messageIdSchema.parse('gone') })).toThrow(
      /no longer in this chat/u,
    );
  });

  /* I1: a continuation is a second *attempt* at the same turn, so it leases the
   * same message the first attempt leased. It used to be a lease-less special
   * case in the turn host, which is why a resumed run's writes were unfenced,
   * its completion minted no revision and nothing settled it. */
  it('should continue the last turn over its own lease, rewinding nothing', () => {
    expect(turnIntentOf(refusedSecondTurn, { kind: 'continue' })).toEqual({
      trigger: 'resume',
      leaseTurnId: 'u2',
    });
  });

  /* W10-B. A lease-less continuation is not a lease-less special case any more
   * — `prepare` falls back to the *run id* as the lease's turn id, so the
   * attempt fences its writes under a turn no message has, and the settlement
   * names a turn id the saved-turn card can never match. The error card renders
   * over an empty transcript (`chat-history.tsx`, `groups.length === 0`) while
   * the host record that makes *Try again* a continuation survives a reload, so
   * this is a button a person can press. There is no turn to continue: say so. */
  it('should refuse a continuation of a transcript with no user message', () => {
    expect(() => turnIntentOf([], { kind: 'continue' })).toThrow(/nothing to continue/u);
  });
});

describe('commandOf', () => {
  const runId = runIdSchema.parse(examplePrefixedId(idPrefix.run, 'new'));
  const oldRunId = runIdSchema.parse(examplePrefixedId(idPrefix.run, 'old'));
  const resumeCommandId = commandIdSchema.parse(examplePrefixedId(idPrefix.command, 'resume'));
  const context = {
    chatId: chatIdSchema.parse('chat-1'),
    commandId: startCommandIdOf(runId),
    runId,
    config: { systemPrompt: 'Build CAD.', toolChoice: 'auto' },
    checkoutId: checkoutIdSchema.parse('checkout-1'),
  } as const;

  it('sends one keyed start from a fresh user message', () => {
    expect(
      commandOf({ kind: 'send', messageId: messageIdSchema.parse('u1') }, [message('u1', 'user')], context),
    ).toEqual({
      type: 'start',
      commandId: startCommandIdOf(runId),
      payload: {
        chatId: chatIdSchema.parse('chat-1'),
        runId,
        message: { id: 'u1', role: 'user', content: 'u1' },
        trigger: 'submit',
        config: context.config,
        checkoutId: checkoutIdSchema.parse('checkout-1'),
      },
    });
  });

  it('uses the edited transcript and preserves the rewind prefix', () => {
    expect(
      commandOf({ kind: 'edit', messageId: messageIdSchema.parse('u2') }, refusedSecondTurn, context),
    ).toMatchObject({
      type: 'start',
      commandId: startCommandIdOf(runId),
      payload: {
        runId,
        message: { id: 'u2', content: 'u2' },
        trigger: 'edit',
        retainedMessageIds: ['u1', 'a1'],
      },
    });
  });

  it('replays a completed turn under a new command id, without changing its user message', () => {
    const transcript = [message('u1', 'user'), message('a1', 'assistant')];
    const first = commandOf({ kind: 'regenerate' }, transcript, context);
    const resent = commandOf({ kind: 'regenerate' }, transcript, context);
    expect(resent).toEqual(first);
    expect(first).toMatchObject({
      type: 'start',
      commandId: startCommandIdOf(runId),
      payload: { runId, trigger: 'regenerate', retainedMessageIds: [], message: { id: 'u1' } },
    });
  });

  it('resumes only the named run with the current model selection', () => {
    const selection = {
      id: modelRouteIdSchema.parse('openai-gpt-5.5'),
      providerKind: 'openai',
      contextWindow: 200_000,
    } as const;
    expect(
      commandOf({ kind: 'continue' }, refusedSecondTurn, {
        ...context,
        commandId: resumeCommandId,
        runId: oldRunId,
        selection,
      }),
    ).toEqual({
      type: 'resume',
      commandId: resumeCommandId,
      payload: { chatId: chatIdSchema.parse('chat-1'), runId: oldRunId, selection },
    });
  });

  it('refuses a command whose user message no longer exists', () => {
    expect(() => commandOf({ kind: 'send', messageId: messageIdSchema.parse('missing') }, [], context)).toThrow(
      /no longer in this chat/u,
    );
  });
});
