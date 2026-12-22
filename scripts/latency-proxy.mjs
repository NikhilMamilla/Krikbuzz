// Adds a fixed delay to a TCP connection, to make a local Postgres behave like a far-away one.
// Usage: node scripts/latency-proxy.mjs <listenPort> <targetHost:port> <oneWayMs>
// The delay applies in each direction, so one query round trip costs 2 x oneWayMs (35 gives about 70 ms).
// Ordering is preserved: every chunk waits the same time, and timers of equal length fire in order.
import net from 'node:net';

const [listenArg, targetArg, delayArg] = process.argv.slice(2);
const listenPort = Number(listenArg);
const [host, portText] = (targetArg ?? '').split(':');
const targetPort = Number(portText);
const delay = Number(delayArg);
if (!(listenPort > 0) || !host || !(targetPort > 0) || !(delay >= 0)) {
  console.error('usage: node scripts/latency-proxy.mjs <listenPort> <targetHost:port> <oneWayMs>');
  process.exit(2);
}

function pipeDelayed(from, to) {
  from.on('data', (chunk) => setTimeout(() => { if (!to.destroyed) to.write(chunk); }, delay));
  from.on('end', () => setTimeout(() => { if (!to.destroyed) to.end(); }, delay));
}

const server = net.createServer((client) => {
  const upstream = net.connect(targetPort, host);
  client.setNoDelay(true);
  upstream.setNoDelay(true);
  pipeDelayed(client, upstream);
  pipeDelayed(upstream, client);
  const close = () => { client.destroy(); upstream.destroy(); };
  client.on('error', close);
  upstream.on('error', close);
  client.on('close', close);
  upstream.on('close', close);
});
server.listen(listenPort, '127.0.0.1', () => console.log(`latency proxy 127.0.0.1:${listenPort} -> ${host}:${targetPort}, +${delay} ms each way`));
