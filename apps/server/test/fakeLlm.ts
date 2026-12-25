import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

// A local stand-in for an OpenAI-compatible provider. `script(n, body)` decides what request number n gets.
export type Behaviour =
  | { kind: 'ok'; text?: string; afterMs?: number }
  | { kind: 'status'; code: number; headers?: Record<string, string> }
  | { kind: 'hang' } // never answers
  | { kind: 'cut' } // sends the start of a 200 answer, then drops the connection
  | { kind: 'raw'; body: string }; // answers 200 with this body, whatever it is

export interface Seen { path: string; auth: string | undefined; body: { model?: string; messages?: { role: string; content: string }[]; max_tokens?: number } }
export interface FakeLlm { url: string; seen: Seen[]; close(): Promise<void> }

const readBody = (req: IncomingMessage) => new Promise<string>((resolve) => { let s = ''; req.on('data', (c) => (s += c)); req.on('end', () => resolve(s)); });

export async function startFakeLlm(script: Behaviour | ((n: number, seen: Seen) => Behaviour)): Promise<FakeLlm> {
  const seen: Seen[] = [];
  const server: Server = createServer(async (req, res) => {
    const raw = await readBody(req);
    let body: Seen['body'] = {};
    try { body = JSON.parse(raw); } catch { /* the request is recorded either way */ }
    const entry: Seen = { path: req.url ?? '', auth: req.headers.authorization, body };
    seen.push(entry);
    const b = typeof script === 'function' ? script(seen.length, entry) : script;
    if (b.kind === 'hang') return; // closed by close()
    if (b.kind === 'cut') { res.writeHead(200, { 'content-type': 'application/json' }).write('{"choices":', () => res.destroy()); return; }
    if (b.kind === 'status') { res.writeHead(b.code, { 'content-type': 'application/json', ...b.headers }).end('{"error":{"message":"fake failure"}}'); return; }
    if (b.kind === 'raw') { res.writeHead(200, { 'content-type': 'application/json' }).end(b.body); return; }
    const reply = () => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: b.text ?? '{"blocked": false}' } }] }));
    if (b.afterMs) setTimeout(reply, b.afterMs); else reply();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}/v1`, seen, close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }) };
}
