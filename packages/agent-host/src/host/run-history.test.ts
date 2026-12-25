import { testMessageId } from '#test/wire-ids.fixture.js';
import { describe, expect, it, vi } from 'vitest';
import { agentHostIdSchema, desktopAgentHostId } from '@taucad/project-core/agent-host-id';
import { abandonedTurnOf } from '#log/event-types.js';
import type { AgentLogEvent, UserProviderMessage } from '#log/event-types.js';
import { externalSessionOf, selectedHostOf } from '#host/run-history.js';
import { hostDeviceIdSchema } from '@taucad/project-core/host-device-id';
import { storedRunIdSchema } from '#wire/stored-ids.js';

const hostA = agentHostIdSchema.parse('A');
const hostB = agentHostIdSchema.parse('B');
const hostC = agentHostIdSchema.parse('C');

const session = (hostId: string | undefined, acpSessionId: string, sequence: number): AgentLogEvent => ({
  version: 1,
  leaderEpoch: 'epoch',
  sequence,
  recordedAt: '2026-10-16T00:00:00.000Z',
  runId: storedRunIdSchema.parse(`run-${String(sequence)}`),
  type: 'message.appended',
  message: {
    id: testMessageId(`user-${String(sequence)}`),
    role: 'user',
    content: 'Hello',
    metadata: {
      tauInternal: {
        kind: 'external-agent',
        runKind: 'acp',
        agentId: 'grok',
        acpSessionId,
        ...(hostId === undefined ? {} : { hostId }),
        config: { 'tau.grok.permissions': hostId === 'A' ? 'ask' : 'always-approve' },
      },
    },
  },
});

describe('external session host ownership', () => {
  it('restores the matching host when another host has newer settings', () => {
    const events = [session('A', 'session-A', 0), session('B', 'session-B', 1)];
    expect(externalSessionOf(events, 'grok', { hostId: hostA })).toMatchObject({
      hostId: 'A',
      acpSessionId: 'session-A',
      config: { 'tau.grok.permissions': 'ask' },
    });
    expect(externalSessionOf(events, 'grok', { hostId: hostB })?.acpSessionId).toBe('session-B');
    expect(externalSessionOf(events, 'grok', { hostId: hostC })).toBeUndefined();
  });
  it('does not infer ownership for legacy records', () => {
    const events = [session(undefined, 'legacy', 0)];
    expect(externalSessionOf(events, 'grok', { hostId: hostA })).toBeUndefined();
    expect(externalSessionOf(events, 'grok')?.acpSessionId).toBe('legacy');
  });
  /* A stored marker is read per row: one whose session id does not parse is reported and ends the earlier session's
   * ownership, so its turn's state is read without a session id and a fresh session opens. */
  it.each([{ label: 'too long', unreadable: 's'.repeat(1025) }])(
    'reads a marker whose session id does not parse ($label) as a fresh session, never the earlier one',
    ({ unreadable }) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      try {
        const events = [session('A', 'session-A', 0), session('A', unreadable, 1)];
        const remembered = externalSessionOf(events, 'grok', { hostId: hostA });
        expect(remembered).toMatchObject({ agentId: 'grok', hostId: 'A', config: { 'tau.grok.permissions': 'ask' } });
        expect(remembered).not.toHaveProperty('acpSessionId');
        expect(warn).toHaveBeenCalledOnce();
        expect(warn).toHaveBeenCalledWith(expect.stringContaining(`message ${testMessageId('user-1')}`));
      } finally {
        warn.mockRestore();
      }
    },
  );
  /* An empty id is the session machine's own mark for a session it never opened: it ends the earlier session's
   * ownership the same way, and is no unreadable id to report. */
  it('reads a marker whose session never opened as a fresh session, without a report', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const events = [session('A', 'session-A', 0), session('A', '', 1)];
      const remembered = externalSessionOf(events, 'grok', { hostId: hostA });
      expect(remembered).toMatchObject({ agentId: 'grok', hostId: 'A', config: { 'tau.grok.permissions': 'ask' } });
      expect(remembered).not.toHaveProperty('acpSessionId');
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
  /* Each row stands alone: a later readable session is read as ever, whatever an earlier row held. */
  it('reads a later readable session past an earlier marker that does not parse', () => {
    const events = [session('A', '', 0), session('A', 'session-A', 1)];
    expect(externalSessionOf(events, 'grok', { hostId: hostA })?.acpSessionId).toBe('session-A');
  });
});

describe('selected external agent host', () => {
  it('parses the host an agent selector names', () => {
    expect(selectedHostOf({ kind: 'acp', id: 'grok', hostId: 'desktop' })).toEqual({
      readable: true,
      hostId: desktopAgentHostId,
    });
    expect(selectedHostOf({ kind: 'acp', id: 'grok' })).toEqual({ readable: true, hostId: undefined });
    expect(selectedHostOf({ kind: 'acp', id: 'grok', hostId: 7 })).toEqual({ readable: true, hostId: undefined });
  });
  /* The admission refuses such a host id, so a stored one is reported and read as another host's: naming no host
   * instead would match every host's records. */
  it.each([
    { label: 'empty', hostId: '' },
    { label: 'too long', hostId: 'h'.repeat(257) },
  ])('reports a stored host id that does not parse ($label) and reads it as unreadable', ({ hostId }) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      expect(selectedHostOf({ kind: 'acp', id: 'grok', hostId })).toEqual({ readable: false });
      expect(warn).toHaveBeenCalledOnce();
    } finally {
      warn.mockRestore();
    }
  });
});

describe('external session device ownership', () => {
  /* Every desktop places its own agents as `desktop`: the host id alone does not say whose session a record names. */
  const words = (acpSessionId: string, sequence: number, deviceId?: string): UserProviderMessage => ({
    id: testMessageId(`user-${String(sequence)}`),
    role: 'user',
    content: 'Hello',
    metadata: {
      tauInternal: {
        kind: 'external-agent',
        runKind: 'acp',
        agentId: 'grok',
        acpSessionId,
        hostId: 'desktop',
        ...(deviceId === undefined ? {} : { deviceId }),
      },
    },
  });
  const appended = (message: UserProviderMessage, sequence: number): AgentLogEvent => ({
    version: 1,
    leaderEpoch: 'epoch',
    sequence,
    recordedAt: '2026-10-16T00:00:00.000Z',
    runId: storedRunIdSchema.parse(`run-${String(sequence)}`),
    type: 'message.appended',
    message,
  });

  it('restores only the session this device stamped, not one another desktop named later', () => {
    const events = [appended(words('session-1', 0, 'device-1'), 0), appended(words('session-2', 1, 'device-2'), 1)];
    expect(
      externalSessionOf(events, 'grok', { hostId: desktopAgentHostId, deviceId: hostDeviceIdSchema.parse('device-1') })
        ?.acpSessionId,
    ).toBe('session-1');
    expect(
      externalSessionOf(events, 'grok', { hostId: desktopAgentHostId, deviceId: hostDeviceIdSchema.parse('device-2') })
        ?.acpSessionId,
    ).toBe('session-2');
  });

  /* A takeover says another device's turn as data (XD3): it names that device's session, never one this device holds. */
  it('never restores a session from a copy of another device’s turn', () => {
    const own = appended(words('session-1', 0, 'device-1'), 0);
    const copy = appended(abandonedTurnOf(words('session-2', 1, 'device-2')), 1);
    expect(
      externalSessionOf([own, copy], 'grok', {
        hostId: desktopAgentHostId,
        deviceId: hostDeviceIdSchema.parse('device-1'),
      })?.acpSessionId,
    ).toBe('session-1');
    const legacy = appended(words('legacy', 0), 0);
    const unstampedCopy = appended(abandonedTurnOf(words('session-2', 1)), 1);
    expect(externalSessionOf([legacy, unstampedCopy], 'grok', { hostId: desktopAgentHostId })?.acpSessionId).toBe(
      'legacy',
    );
  });
});
