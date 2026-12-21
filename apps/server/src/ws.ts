import type { FastifyInstance } from 'fastify';
import { WebSocketServer, type WebSocket } from 'ws';
import { PATHS, WS_CLOSE, wsParamsSchema, type WsMessage } from '@krikbuzz/shared';

// M0 stub: proves the upgrade path works through Fastify. Replay and fan-out arrive in M3.
export function attachWebSocket(app: FastifyInstance): void {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });

  app.server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => undefined);
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== PATHS.ws) {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => onConnection(ws, url));
  });

  // preClose runs before Fastify waits for open connections to finish; upgraded sockets never would.
  app.addHook('preClose', async () => {
    for (const client of wss.clients) client.terminate();
    wss.close();
  });
}

function onConnection(ws: WebSocket, url: URL): void {
  ws.on('error', () => undefined);
  const params = wsParamsSchema.safeParse(Object.fromEntries(url.searchParams));
  if (!params.success) {
    ws.close(WS_CLOSE.badParams, 'invalid matchId or since');
    return;
  }
  const hello: WsMessage = { type: 'hello', matchId: params.data.matchId, firstSeq: 0, lastSeq: 0 };
  ws.send(JSON.stringify(hello));
}
