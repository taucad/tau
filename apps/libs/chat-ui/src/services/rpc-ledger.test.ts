import { toolCallIdSchema } from '@taucad/project-core/chat-history-id';
import { chatIdSchema } from '@taucad/project-core/chat-id';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { RpcClientErrorCode } from '@taucad/chat';
import { rpcClientErrorCode } from '@taucad/chat';
import type { RpcOutcome } from '#services/rpc-ledger.js';
import { clearLedger, getRpcOutcome, recordRpcOutcome } from '#services/rpc-ledger.js';

/* Two working copies' chats under one chat id, and another chat of the first copy (project identity W8). */
const c1 = { routeKey: 'wc_copyalpha', chatId: chatIdSchema.parse('c1') } as const;
const c1InCopyB = { routeKey: 'wc_copybravo', chatId: chatIdSchema.parse('c1') } as const;
const c2 = { routeKey: 'wc_copyalpha', chatId: chatIdSchema.parse('c2') } as const;

describe('rpcLedger', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    clearLedger(c1);
    clearLedger(c1InCopyB);
    clearLedger(c2);
    vi.useRealTimers();
  });

  it('isolates chats by chatId', () => {
    recordRpcOutcome(c1, toolCallIdSchema.parse('t1'), { kind: 'success', output: { a: 1 } });
    recordRpcOutcome(c2, toolCallIdSchema.parse('t1'), { kind: 'success', output: { b: 2 } });

    expect(getRpcOutcome(c1, toolCallIdSchema.parse('t1'))).toEqual({ kind: 'success', output: { a: 1 } });
    expect(getRpcOutcome(c2, toolCallIdSchema.parse('t1'))).toEqual({ kind: 'success', output: { b: 2 } });
  });

  it('isolates two working copies’ chats that share a chat id', () => {
    recordRpcOutcome(c1, toolCallIdSchema.parse('t1'), { kind: 'success', output: 'copy A' });

    expect(getRpcOutcome(c1InCopyB, toolCallIdSchema.parse('t1'))).toBeUndefined();
    recordRpcOutcome(c1InCopyB, toolCallIdSchema.parse('t1'), { kind: 'success', output: 'copy B' });
    clearLedger(c1InCopyB);
    expect(getRpcOutcome(c1, toolCallIdSchema.parse('t1'))).toEqual({ kind: 'success', output: 'copy A' });
  });

  it('drops entries older than the 10s TTL on read', () => {
    recordRpcOutcome(c1, toolCallIdSchema.parse('t_old'), { kind: 'success', output: {} });

    vi.advanceTimersByTime(10_001);
    expect(getRpcOutcome(c1, toolCallIdSchema.parse('t_old'))).toBeUndefined();
  });

  it('keeps entries within the 10s TTL window on read', () => {
    recordRpcOutcome(c1, toolCallIdSchema.parse('t_fresh'), { kind: 'success', output: { x: true } });

    vi.advanceTimersByTime(9000);
    expect(getRpcOutcome(c1, toolCallIdSchema.parse('t_fresh'))).toEqual({ kind: 'success', output: { x: true } });
  });

  it('clearLedger removes chat namespace', () => {
    recordRpcOutcome(c1, toolCallIdSchema.parse('tx'), { kind: 'success', output: null });
    clearLedger(c1);
    expect(getRpcOutcome(c1, toolCallIdSchema.parse('tx'))).toBeUndefined();
  });

  // T2.5: compile-only assertion that `RpcOutcome.errorCode` is the typed
  // `RpcClientErrorCode` union, not a free-form string. If the type widens,
  // the `satisfies` check below will fail to compile.
  it('typechecks RpcOutcome.errorCode as RpcClientErrorCode', () => {
    const errorOutcome = {
      kind: 'error',
      errorCode: rpcClientErrorCode.ioError,
      message: 'disk error',
    } satisfies RpcOutcome;

    const code: RpcClientErrorCode = errorOutcome.errorCode;
    expect(code).toBe(rpcClientErrorCode.ioError);
  });
});
