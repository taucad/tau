import type { IncomingMessage } from 'node:http';

import { Inject, Injectable, Optional } from '@nestjs/common';
import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import type { FastifyInstance } from 'fastify';
import { WebSocket, WebSocketServer } from 'ws';
import type { RawData } from 'ws';

import { SessionResolver } from '@taucad/api-auth';
import { asBuffer, hostFrameMaxPayload } from '#host-frame-relay.js';
import { HostsService } from '#hosts.service.js';
import { absorbSocketErrors, DevWebSocketService, trackSocket, UpgradeRouter } from '@taucad/api-lifecycle';
import { ShutdownService } from '@taucad/api-lifecycle/shutdown';
import { MetricsService } from '@taucad/api-observability/metrics';
import type { WsUpgradeRejection } from '@taucad/api-observability/metrics';
import type { PairedDeviceId } from '@taucad/project-core/paired-device-id';
import { hostSessionIdSchema } from '@taucad/project-core/host-session-id';
import { pairedDeviceIdSchema } from '@taucad/project-core/paired-device-id';

const controlPath = '/v1/agents/control';
const sessionPathPrefix = '/v1/agents/sessions/';

@Injectable()
export class HostsGateway implements OnModuleInit, OnModuleDestroy {
  private socketServer: WebSocketServer | undefined;

  public constructor(
    private readonly hostsService: HostsService,
    private readonly devWebSocketService: DevWebSocketService,
    @Inject(SessionResolver) private readonly sessions: SessionResolver,
    @Inject(HttpAdapterHost) private readonly httpAdapterHost: HttpAdapterHost,
    // oxlint-disable-next-line new-cap -- NestJS decorator
    @Optional() private readonly upgradeRouter: UpgradeRouter = new UpgradeRouter(),
    // oxlint-disable-next-line new-cap -- NestJS decorator
    @Optional() private readonly shutdown: ShutdownService = new ShutdownService(),
    // oxlint-disable-next-line new-cap -- NestJS decorator
    @Optional() private readonly metrics: MetricsService = new MetricsService(),
  ) {}

  public async onModuleInit(): Promise<void> {
    if (import.meta.env.DEV) {
      this.devWebSocketService.registerPathHandler(controlPath, async (socket, request) =>
        this.handle(socket, request),
      );
      this.devWebSocketService.registerPrefixHandler(sessionPathPrefix, async (socket, request) =>
        this.handle(socket, request),
      );
      await this.devWebSocketService.ensureStarted();
      return;
    }
    const socketServer = new WebSocketServer({ noServer: true, maxPayload: hostFrameMaxPayload });
    this.socketServer = socketServer;
    const fastify = this.httpAdapterHost.httpAdapter.getInstance<FastifyInstance>();
    this.upgradeRouter.route(fastify.server, {
      gateway: 'hosts',
      matches: (pathname) => pathname === controlPath || pathname.startsWith(sessionPathPrefix),
      handle: (request, socket, head) => {
        socketServer.handleUpgrade(request, socket, head, (accepted) => {
          absorbSocketErrors(accepted);
          socketServer.emit('connection', accepted, request);
          void this.closeOnHandleFailure(accepted, request);
        });
      },
    });
    /* `HostsService` departs the sockets it has registered; this also reaches
     * one still in admission, which would otherwise register after the stop and
     * stay open until the cut. */
    this.shutdown.signal.addEventListener(
      'abort',
      () => {
        this.closeClients();
      },
      { once: true },
    );
  }

  public async onModuleDestroy(): Promise<void> {
    if (import.meta.env.DEV) {
      this.devWebSocketService.unregisterPathHandler(controlPath);
      this.devWebSocketService.unregisterPrefixHandler(sessionPathPrefix);
      return;
    }
    this.closeClients();
    /* Every client was told 1012 above; shutdown does not wait on their close
     * handshakes. This is what the code here always did: `close(cb)` returns
     * undefined, so the `?? resolve()` that used to follow it fired synchronously
     * and the awaited promise was already settled — the wait never existed. */
    this.socketServer?.close();
  }

  /**
   * 1012 Service Restart: reconnect, to a Machine that is staying. Resumed as
   * well, because a socket still paused in admission would never read the
   * peer's close reply and `ws` would hold it open for its 30 s close timeout.
   */
  private closeClients(): void {
    for (const socket of this.socketServer?.clients ?? []) {
      socket.close(1012, 'service restart');
      socket.resume();
    }
  }

  /** The upgrade callback is synchronous, so a route that fails admission closes its socket here. */
  private async closeOnHandleFailure(socket: WebSocket, request: IncomingMessage): Promise<void> {
    try {
      await this.handle(socket, request);
    } catch {
      socket.close(1011, 'host gateway failed');
    }
  }

  /**
   * `ws` buffers nothing: a frame that arrives before a `message` listener is
   * attached is dropped on the floor. Every route below attaches its listener
   * only after an await — a device lookup, a Redis subscribe, a one-use grant
   * read — while both callers hand the socket over synchronously from the
   * upgrade callback, and a daemon sends on open (the control `ready` frame goes
   * out in the same turn the socket opens). So the socket stays paused until the
   * route that owns it is listening; the kernel holds those frames meanwhile,
   * and a socket that fails admission is resumed only to finish its close
   * handshake, with nothing listening to what it sent.
   */
  private async handle(socket: WebSocket, request: IncomingMessage): Promise<void> {
    trackSocket(this.metrics, 'hosts', socket);
    socket.pause();
    try {
      await this.route(socket, request);
    } finally {
      socket.resume();
    }
  }

  /**
   * Control frames are handled strictly in arrival order, one at a time.
   *
   * `handleControlMessage` reaches PostgreSQL and Redis, so it can fail for reasons
   * the frame knows nothing about. A rejection left on this chain would reach the
   * process-level handler and end the replica, so it ends the one connection
   * instead: swallowing it would leave a daemon whose `ready` was dropped believing
   * its presence write landed, while a close makes it reconnect. Every link settles,
   * so the frames already in flight behind a failure are still handled in order
   * rather than being dropped by a poisoned `previous`.
   */
  private async afterControlMessage(options: {
    readonly previous: Promise<void>;
    readonly socket: WebSocket;
    readonly deviceId: PairedDeviceId;
    readonly raw: RawData;
  }): Promise<void> {
    try {
      await options.previous;
      await this.hostsService.handleControlMessage(options.deviceId, asBuffer(options.raw).toString('utf8'));
    } catch {
      options.socket.close(1011, 'control message failed');
    }
  }

  private async route(socket: WebSocket, request: IncomingMessage): Promise<void> {
    const { pathname } = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`);
    if (pathname === controlPath) {
      const device = await this.hostsService.authenticateDevice(request.headers.authorization);
      if (!device) {
        this.metrics.wsUpgradeRejections.add(1, {
          'ws.gateway': 'hosts',
          reason: 'unauthenticated',
        } satisfies WsUpgradeRejection);
        socket.close(4401, 'device credential rejected');
        return;
      }
      const deviceId = pairedDeviceIdSchema.parse(device.id);
      await this.hostsService.registerControl(deviceId, socket);
      let messages = Promise.resolve();
      socket.on('message', (raw) => {
        messages = this.afterControlMessage({ previous: messages, socket, deviceId, raw });
      });
      return;
    }

    // Segments are read off sessionPathPrefix (both callers above admit only that prefix) so the
    // route cannot drift from the filter the way a second copy of the path literal did.
    const [sessionName, side, route, ...rest] = pathname.slice(sessionPathPrefix.length).split('/');
    const session = hostSessionIdSchema.safeParse(sessionName);
    if (
      rest.length > 0 ||
      !session.success ||
      (side !== 'browser' && side !== 'host') ||
      (route !== 'runtime' && route !== 'fs' && route !== 'agent')
    ) {
      this.metrics.wsUpgradeRejections.add(1, {
        'ws.gateway': 'hosts',
        reason: 'unknown_route',
      } satisfies WsUpgradeRejection);
      socket.close(1008, 'unknown host route');
      return;
    }
    const sessionId = session.data;
    if (side === 'host') {
      await this.hostsService.acceptHostRoute({
        sessionId,
        route,
        authorization: request.headers.authorization,
        socket,
      });
      return;
    }
    // One check admits a long-lived socket, so the upgrade always reads the store.
    const { user } = await this.sessions.resolve({ headers: request.headers, method: 'GET', authoritative: true });
    if (user === null) {
      this.metrics.wsUpgradeRejections.add(1, {
        'ws.gateway': 'hosts',
        reason: 'unauthenticated',
      } satisfies WsUpgradeRejection);
      socket.close(4401, 'browser session required');
      return;
    }
    await this.hostsService.acceptBrowserRoute({ sessionId, route, userId: user.id, socket });
  }
}
