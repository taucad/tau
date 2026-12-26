/* eslint-disable @typescript-eslint/naming-convention -- the vendor's field names */
import { once } from 'node:events';
import type { IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ConfigService } from '@nestjs/config';
import type { HttpAdapterHost } from '@nestjs/core';
import type { Environment } from '@taucad/api-core';
import { fakeSessionResolver } from '@taucad/api-auth/testing';
import type { FakeSession } from '@taucad/api-auth/testing';
import type { DevWebSocketService } from '@taucad/api-lifecycle';
import type { RedisService } from '@taucad/api-redis';
import { testUserId } from '@taucad/types/testing/user-id.fixture';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { WebSocket, WebSocketServer } from 'ws';
import { ConversationAllowance } from '#api/voice/conversation-allowance.service.js';
import { ConversationGateway } from '#api/voice/conversation.gateway.js';
import { ConversationService } from '#api/voice/conversation.service.js';

type Message = Record<string, unknown> & { type: string };

const closers: Array<() => void> = [];
afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
});

const listen = async (): Promise<{ server: WebSocketServer; url: string }> => {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await once(server, 'listening');
  closers.push(() => {
    for (const client of server.clients) {
      client.terminate();
    }
    server.close();
  });
  return { server, url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}` };
};

/** Everything a socket receives, in order. */
const inbox = (socket: WebSocket) => {
  const texts: Message[] = [];
  const audio: string[] = [];
  socket.on('message', (raw, isBinary) => {
    const data = raw as Uint8Array<ArrayBuffer>;
    if (isBinary) {
      audio.push(Buffer.from(data).toString('hex'));
    } else {
      texts.push(JSON.parse(Buffer.from(data).toString('utf8')) as Message);
    }
  });
  const next = async (type: string): Promise<Message> =>
    vi.waitFor(() => {
      const found = texts.find((text) => text.type === type);
      if (!found) {
        throw new Error(`No ${type} yet`);
      }
      return found;
    });
  return { texts, audio, next };
};

const sender = (socket: WebSocket) => (event: unknown) => {
  socket.send(JSON.stringify(event));
};

/** The real gateway, service and allowance between a client socket and a stand-in for the vendor. */
const setup = async (options: { minutes?: number; spent?: number; signedIn?: boolean } = {}) => {
  let spent = options.spent ?? 0;
  const config = mock<ConfigService<Environment, true>>();
  config.get.mockImplementation((key: string) => (key === 'OPENAI_API_KEY' ? 'secret-key' : (options.minutes ?? 10)));
  const redis = {
    client: {
      get: async () => String(spent),
      eval: async (...input: [script: string, keys: number, key: string, seconds: number]) => {
        spent += input[3];
        return spent;
      },
    },
  } as unknown as RedisService;
  const allowance = new ConversationAllowance(config, redis);

  const vendorServer = await listen();
  const headers: Array<Record<string, string>> = [];
  const vendorSocket = once(vendorServer.server, 'connection') as Promise<[WebSocket]>;
  const vendor = (async () => {
    const [socket] = await vendorSocket;
    return { socket, ...inbox(socket), send: sender(socket) };
  })();
  const service = new ConversationService(config, allowance, (sent) => {
    headers.push(sent);
    return new WebSocket(vendorServer.url);
  });

  const session =
    options.signedIn === false ? null : mock<NonNullable<FakeSession>>({ user: { id: testUserId('user-1') } });
  const gateway = new ConversationGateway(
    service,
    allowance,
    mock<DevWebSocketService>(),
    fakeSessionResolver(async () => session),
    mock<HttpAdapterHost>(),
  );
  const door = await listen();
  door.server.on('connection', async (socket, request: IncomingMessage) => gateway.admit(socket, request));
  const socket = new WebSocket(door.url);
  const client = { socket, ...inbox(socket), send: sender(socket) };
  const closed = once(socket, 'close') as Promise<[number]>;
  const start = async () => {
    await once(socket, 'open');
    client.send({ type: 'start', instructions: 'Be brief.', history: [{ role: 'user', text: 'Make a cup' }] });
    const upstream = await vendor;
    await upstream.next('session.start');
    upstream.send({ type: 'session.started', session: { id: 'live_1' } });
    await client.next('ready');
    return upstream;
  };
  return { client, closed, headers, start, allowance };
};

describe('spoken conversation', () => {
  it('should carry speech, words, tasks and results both ways without showing the credential', async () => {
    const { client, headers, start } = await setup();
    const vendor = await start();

    expect(headers[0]).toMatchObject({ authorization: 'Bearer secret-key' });
    expect(headers[0]?.['openai-safety-identifier']).not.toContain('user-1');
    expect(await vendor.next('session.start')).toMatchObject({
      session: {
        model: 'gpt-live-1.2',
        instructions: 'Be brief.',
        input: [{ role: 'user', content: [{ type: 'input_text', text: 'Make a cup' }] }],
        delegation: { type: 'client' },
        store: false,
      },
    });

    client.socket.send(Buffer.from('0102', 'hex'));
    expect(await vendor.next('session.input_audio.append')).toMatchObject({ audio: 'AQI=' });

    vendor.send({ type: 'session.output_audio.delta', delta: 'AwQ=' });
    vendor.send({ type: 'session.input_transcript.delta', delta: 'taller', start_ms: 1, end_ms: 2 });
    vendor.send({ type: 'session.delegation.created', offset_ms: 2, delegation: { id: 'item_1', target: 'client' } });
    expect(await client.next('task')).toEqual({ type: 'task', task: 'item_1' });
    expect(await client.next('heard')).toEqual({ type: 'heard', text: 'taller', from: 1, to: 2 });
    expect(client.audio).toEqual(['0304']);

    client.send({ type: 'note', task: 'item_1', text: 'Building' });
    client.send({ type: 'say', task: 'item_1', text: 'It is taller now' });
    expect(await vendor.next('session.thinking.append')).toMatchObject({ delegation_id: 'item_1' });
    expect(await vendor.next('session.commentary.append')).toMatchObject({ content: 'It is taller now' });
  });

  it('should stop the vendor when the client ends or goes away', async () => {
    const ended = await setup();
    const first = await ended.start();
    ended.client.send({ type: 'end' });
    await first.next('session.close');
    expect(await ended.client.next('ended')).toEqual({ type: 'ended', reason: 'finished' });

    const dropped = await setup();
    const second = await dropped.start();
    dropped.client.socket.terminate();
    await second.next('session.close');
  });

  it('should end when the day is used up, and count time before it is used', async () => {
    const { client, start, allowance } = await setup({ minutes: 1, spent: 40 });
    await start();
    expect(await client.next('ready')).toMatchObject({ secondsLeft: 5 });
    expect(await allowance.left(testUserId('user-1'))).toBe(5);
    expect(await allowance.spend(testUserId('user-1'), 15)).toBeUndefined();
  });

  it('should never reach the vendor when the first count passes the limit', async () => {
    const { client, headers } = await setup({ minutes: 1, spent: 50 });
    await once(client.socket, 'open');
    client.send({ type: 'start', instructions: 'Be brief.' });
    expect(await client.next('ended')).toEqual({ type: 'ended', reason: 'limit' });
    expect(headers).toHaveLength(0);
  });

  it.each([
    ['switched off', { minutes: 0 }, 4403],
    ['used up', { minutes: 1, spent: 60 }, 4403],
    ['signed out', { signedIn: false }, 4401],
  ])('should refuse a caller while %s', async (_case, options, code) => {
    const { closed, headers } = await setup(options);
    const [received] = await closed;
    expect(received).toBe(code);
    expect(headers).toHaveLength(0);
  });

  it('should end on a command it does not know', async () => {
    const { client, start } = await setup();
    const vendor = await start();
    client.send({ type: 'session.update', session: { delegation: { type: 'responses' } } });
    expect(await client.next('ended')).toEqual({ type: 'ended', reason: 'failed' });
    await vendor.next('session.close');
  });
});
