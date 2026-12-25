/* oxlint-disable new-cap -- NestJS decorators are factories */
import type { IncomingMessage } from 'node:http';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import type { FastifyInstance } from 'fastify';
import { WebSocketServer } from 'ws';
import type { WebSocket } from 'ws';
import { SessionResolver } from '@taucad/api-auth';
import { absorbSocketErrors, DevWebSocketService, trackSocket, UpgradeRouter } from '@taucad/api-lifecycle';
import { ShutdownService } from '@taucad/api-lifecycle/shutdown';
import { MetricsService } from '@taucad/api-observability/metrics';
import type { WsUpgradeRejection } from '@taucad/api-observability/metrics';
import { ConversationAllowance } from '#api/voice/conversation-allowance.service.js';
import { ConversationService } from '#api/voice/conversation.service.js';
import { conversationPath } from '#api/voice/conversation.types.js';

/** Largest frame a client may send: a `start` with its history, or five seconds of speech. */
const maxPayload = 256 * 1024;

/** Admits sockets on {@link conversationPath}: signed in, switched on and with time left today. */
@Injectable()
export class ConversationGateway implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ConversationGateway.name);

  public constructor(
    private readonly conversations: ConversationService,
    private readonly allowance: ConversationAllowance,
    private readonly devWebSocketService: DevWebSocketService,
    @Inject(SessionResolver) private readonly sessions: SessionResolver,
    @Inject(HttpAdapterHost) private readonly httpAdapterHost: HttpAdapterHost,
    @Optional() private readonly upgradeRouter: UpgradeRouter = new UpgradeRouter(),
    @Optional() private readonly shutdown: ShutdownService = new ShutdownService(),
    @Optional() private readonly metrics: MetricsService = new MetricsService(),
  ) {}

  public async onModuleInit(): Promise<void> {
    if (import.meta.env.DEV) {
      this.devWebSocketService.registerPathHandler(conversationPath, async (socket, request) =>
        this.admit(socket, request),
      );
      await this.devWebSocketService.ensureStarted();
      return;
    }
    const server = new WebSocketServer({ noServer: true, maxPayload });
    const fastify = this.httpAdapterHost.httpAdapter.getInstance<FastifyInstance>();
    this.upgradeRouter.route(fastify.server, {
      gateway: 'voice',
      matches: (pathname) => pathname === conversationPath,
      handle: (request, socket, head) => {
        server.handleUpgrade(request, socket, head, (accepted) => {
          absorbSocketErrors(accepted);
          void this.admit(accepted, request);
        });
      },
    });
    this.shutdown.signal.addEventListener(
      'abort',
      () => {
        for (const client of server.clients) {
          client.close(1012, 'service restart');
          client.resume();
        }
      },
      { once: true },
    );
  }

  public onModuleDestroy(): void {
    if (import.meta.env.DEV) {
      this.devWebSocketService.unregisterPathHandler(conversationPath);
    }
  }

  /** The socket stays paused until the conversation listens, so a `start` sent on open is not lost. */
  public async admit(socket: WebSocket, request: IncomingMessage): Promise<void> {
    trackSocket(this.metrics, 'voice', socket);
    socket.pause();
    try {
      const { user } = await this.sessions.resolve({ headers: request.headers, method: 'GET', authoritative: true });
      if (user === null) {
        this.refuse(socket, 4401, 'unauthenticated');
      } else if ((await this.allowance.left(user.id)) === 0) {
        this.refuse(socket, 4403, 'forbidden');
      } else {
        this.conversations.carry(socket, user.id);
      }
    } catch (error) {
      this.logger.error(`Conversation admission failed: ${String(error)}`);
      this.refuse(socket, 1011, 'auth_error');
    } finally {
      socket.resume();
    }
  }

  private refuse(socket: WebSocket, code: number, reason: WsUpgradeRejection['reason']): void {
    this.metrics.wsUpgradeRejections.add(1, { 'ws.gateway': 'voice', reason } satisfies WsUpgradeRejection);
    socket.close(code, reason);
  }
}
