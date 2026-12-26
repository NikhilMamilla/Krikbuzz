import type { FastifyInstance } from 'fastify';
import { WebSocketServer, type WebSocket } from 'ws';
import { PATHS, WS_CLOSE, wsParamsSchema } from '@krikbuzz/shared';
import { clientIp } from './clientIp';
import type { Config } from './config';
import { Hub } from './realtime/hub';

declare module 'fastify' {
  interface FastifyInstance {
    hub: Hub;
  }
}

// The /ws upgrade path: parameter checks and socket plumbing. Everything about balls lives in realtime/hub.ts.
export function attachWebSocket(app: FastifyInstance, config: Config): void {
  const hub = new Hub({
    db: app.db,
    bus: app.bus,
    log: app.log,
    ringSize: config.WS_RING_SIZE,
    replayMax: config.WS_REPLAY_MAX,
    replayConcurrency: config.WS_REPLAY_CONCURRENCY,
    replayQueueMax: config.WS_REPLAY_QUEUE_MAX,
    replayQueueTimeoutMs: config.WS_REPLAY_QUEUE_TIMEOUT_MS,
    maxBufferedBytes: config.WS_MAX_BUFFERED_BYTES,
    maxPerIp: config.WS_MAX_PER_IP,
    maxTotal: config.WS_MAX_TOTAL,
    pingMs: config.WS_PING_MS,
    onViewer: (matchId) => app.commentary.onViewer(matchId, false),
  });
  app.decorate('hub', hub);

  // Clients are not expected to send anything. A message above 1 KB makes the library close with 1009.
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });

  app.server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => undefined);
    // An address like "//" is not a URL, and an exception here would end the process.
    const url = URL.parse(req.url ?? '/', 'http://localhost');
    if (url?.pathname !== PATHS.ws) {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      // Corking the underlying socket turns a replay batch into one write instead of one per ball.
      const batch = (write: () => void) => {
        socket.cork();
        try {
          write();
        } finally {
          socket.uncork();
        }
      };
      onConnection(Object.assign(ws, { batch }), url, clientIp(req, config.TRUST_PROXY));
    });
  });

  function onConnection(ws: WebSocket, url: URL, ip: string): void {
    ws.on('error', () => undefined);
    ws.on('message', () => undefined); // ignored
    const params = wsParamsSchema.safeParse(Object.fromEntries(url.searchParams));
    if (!params.success) {
      ws.close(WS_CLOSE.badParams, 'invalid matchId or since');
      return;
    }
    let client: Awaited<ReturnType<Hub['connect']>> = null;
    let closed = false;
    ws.on('close', () => {
      closed = true;
      if (client) hub.remove(client);
    });
    ws.on('pong', () => client && hub.onPong(client));
    void hub.connect(ws, params.data.matchId, params.data.since, ip).then((c) => {
      client = c;
      if (c && closed) hub.remove(c); // the socket closed while the hub was still setting it up
    });
  }

  // preClose runs before Fastify waits for open connections to finish; upgraded sockets never would.
  app.addHook('preClose', async () => {
    await hub.shutdown();
    for (const ws of wss.clients) ws.terminate();
    wss.close();
  });
}
