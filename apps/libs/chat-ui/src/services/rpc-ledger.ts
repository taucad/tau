/**
 * In-memory record of Socket.IO RPC outcomes keyed by assistant tool-call id so
 * `finalizeInterruptedToolParts` preserves tools that settled before interrupt.
 *
 * Bridges the transport gap unique to Tau: the LangGraph agent runs on the API,
 * but mutating tools execute in the browser via Socket.IO RPC. When the SSE
 * stream is cancelled after the RPC settled but before the matching
 * `tool-output-available` chunk is delivered, the ledger lets the UI recover
 * the real outcome instead of stamping `USER_INTERRUPTED` over a real success
 * or a real RPC-side failure.
 */
import type { ToolCallId } from '@taucad/project-core/chat-history-id';
import type { ChatId } from '@taucad/project-core/chat-id';
import type { RpcClientErrorCode } from '@taucad/chat';

/**
 * Entry lifetime after settlement before automatic eviction. Milliseconds.
 *
 * The actual consumer (`finalizeInterruptedToolParts`) fires within
 * milliseconds of stream finalization, so 10s is a generous buffer for
 * tab-suspended scenarios where finalization is deferred. Smaller than the
 * prior 60s to keep idle ledger entries from lingering — namespace cleanup
 * on `release()` already covers session disposal, this TTL is the safety
 * net for streams that finalize successfully but never read the entry back.
 */
const rpcLedgerEntryTtl = 10_000;

export type RpcOutcome =
  | { kind: 'success'; output: unknown }
  | { kind: 'error'; errorCode: RpcClientErrorCode; message: string };

type LedgerEntry = { outcome: RpcOutcome; settledAt: number };

/**
 * One working copy's chat, whose settled RPCs these are (project identity W8): two copies of one project can hold the
 * same chat id, and a copy's ledger is never read for the other.
 */
export type RpcLedgerChat = Readonly<{ routeKey: string; chatId: ChatId }>;

/* By route key, then chat id. */
const ledgerByChat = new Map<string, Map<ChatId, Map<ToolCallId, LedgerEntry>>>();

function ledgerOf(chat: RpcLedgerChat): Map<ToolCallId, LedgerEntry> | undefined {
  return ledgerByChat.get(chat.routeKey)?.get(chat.chatId);
}

function dropLedger(chat: RpcLedgerChat): void {
  const copy = ledgerByChat.get(chat.routeKey);
  copy?.delete(chat.chatId);
  if (copy?.size === 0) {
    ledgerByChat.delete(chat.routeKey);
  }
}

function pruneExpiredEntries(chat: RpcLedgerChat): void {
  const ledger = ledgerOf(chat);
  if (!ledger) {
    return;
  }

  const cutoff = Date.now() - rpcLedgerEntryTtl;
  for (const [toolCallId, entry] of ledger) {
    if (entry.settledAt < cutoff) {
      ledger.delete(toolCallId);
    }
  }

  if (ledger.size === 0) {
    dropLedger(chat);
  }
}

/** Records the outcome of an RPC tied to {@link toolCallId} in one working copy's chat. */
export function recordRpcOutcome(chat: RpcLedgerChat, toolCallId: ToolCallId, outcome: RpcOutcome): void {
  pruneExpiredEntries(chat);
  let ledger = ledgerOf(chat);
  if (!ledger) {
    ledger = new Map();
    let copy = ledgerByChat.get(chat.routeKey);
    if (!copy) {
      copy = new Map();
      ledgerByChat.set(chat.routeKey, copy);
    }
    copy.set(chat.chatId, ledger);
  }

  ledger.set(toolCallId, { outcome, settledAt: Date.now() });
}

/** Lookup a recorded outcome after pruning stale entries for the copy's chat. */
export function getRpcOutcome(chat: RpcLedgerChat, toolCallId: ToolCallId): RpcOutcome | undefined {
  pruneExpiredEntries(chat);
  return ledgerOf(chat)?.get(toolCallId)?.outcome;
}

/** Removes every entry for one working copy's chat (e.g. session disposal). */
export function clearLedger(chat: RpcLedgerChat): void {
  dropLedger(chat);
}
