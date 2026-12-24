import { once } from 'node:events';
import { createServer } from 'node:http';
import { isIP } from 'node:net';
import { pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';
import { createRelay } from './core.mjs';
import { openMemoryRelayStore } from './memory-store.mjs';
import { attachWebSocketRelay, MAX_CONNECTIONS, websocketOptions } from './websocket.mjs';

const HOST = '127.0.0.1';
const DEFAULT_PORT = 8787;
const DEFAULT_IP_LIMIT = 32;
const PATH = '/relay';
const BODY = 'Not Found\n';

function rejectUpgrade(socket, status = '404 Not Found', body = BODY) {
  socket.on('error', () => socket.destroy());
  socket.end(
    `HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Type: text/plain\r\n` +
    `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
  );
}

function clientIp(request, trustProxy) {
  const remote = request.socket.remoteAddress;
  const forwarded = request.headers['x-forwarded-for'];
  if (!trustProxy || remote !== HOST || typeof forwarded !== 'string') return remote;
  // A single trusted proxy appends the address it observed to any supplied chain.
  const ip = forwarded.slice(forwarded.lastIndexOf(',') + 1).trim();
  const version = isIP(ip);
  if (!version || ip.includes('%')) return remote;
  return version === 6 ? new URL(`http://[${ip}]`).hostname.slice(1, -1) : ip;
}

export async function startRelayServer({
  port = DEFAULT_PORT, dbPath, trustProxy = false, maxConnectionsPerIp = DEFAULT_IP_LIMIT, passKey,
} = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65_535 ||
      (dbPath !== undefined && (typeof dbPath !== 'string' || !dbPath.trim())) ||
      !Number.isInteger(maxConnectionsPerIp) || maxConnectionsPerIp < 1) {
    throw new TypeError('RELAY_CONFIG');
  }
  const store = dbPath === undefined
    ? openMemoryRelayStore()
    : (await import('./sqlite-store.mjs')).openRelayStore(dbPath);
  const httpServer = createServer((_request, response) => {
    response.writeHead(404, { 'Content-Type': 'text/plain', 'Content-Length': Buffer.byteLength(BODY) });
    response.end(BODY);
  });
  const slots = new Map();
  const websocketServer = new WebSocketServer({
    ...websocketOptions,
    noServer: true,
    verifyClient({ req }, done) {
      const ip = clientIp(req, trustProxy);
      const available = (slots.get(ip) ?? 0) < maxConnectionsPerIp &&
        websocketServer.clients.size < MAX_CONNECTIONS;
      done(available, 429, 'Too Many Requests');
    },
  });
  const closeRelay = attachWebSocketRelay(websocketServer, createRelay(store, { passKey }));
  let closing;
  websocketServer.on('wsClientError', (_error, socket) => rejectUpgrade(socket));
  httpServer.on('upgrade', (request, socket, head) => {
    if (closing || request.url !== PATH) {
      rejectUpgrade(socket);
      return;
    }
    websocketServer.handleUpgrade(request, socket, head, client => {
      const ip = clientIp(request, trustProxy);
      slots.set(ip, (slots.get(ip) ?? 0) + 1);
      client.once('close', () => {
        const count = slots.get(ip) - 1;
        if (count > 0) slots.set(ip, count);
        else slots.delete(ip);
      });
      websocketServer.emit('connection', client);
    });
  });

  try {
    const listening = once(httpServer, 'listening');
    httpServer.listen(port, HOST);
    await listening;
  } catch (error) {
    await closeRelay();
    websocketServer.close();
    store.close();
    throw error;
  }

  return {
    address: httpServer.address(),
    close() {
      closing ??= (async () => {
        const stopped = new Promise(resolve => httpServer.close(resolve));
        httpServer.closeAllConnections();
        const websocketStopped = new Promise(resolve => websocketServer.close(resolve));
        const deadline = setTimeout(() => {
          for (const client of websocketServer.clients) client.terminate();
        }, 1_000).unref();
        try {
          await closeRelay();
        } finally {
          await Promise.all([stopped, websocketStopped]);
          clearTimeout(deadline);
          store.close();
        }
      })();
      return closing;
    },
  };
}

async function main() {
  const value = process.env.RELAY_PORT;
  const port = value === undefined ? DEFAULT_PORT : (/^\d+$/.test(value) ? Number(value) : NaN);
  let server;
  try {
    server = await startRelayServer({
      port,
      dbPath: process.env.RELAY_DB_PATH,
      trustProxy: process.env.RELAY_TRUST_PROXY === '1',
      passKey: process.env.RELAY_PASS_KEY,
      maxConnectionsPerIp: process.env.RELAY_MAX_CONNECTIONS_PER_IP === undefined
        ? DEFAULT_IP_LIMIT : Number(process.env.RELAY_MAX_CONNECTIONS_PER_IP),
    });
  } catch (error) {
    console.error(error.message === 'RELAY_CONFIG' ? 'RELAY_CONFIG' : 'RELAY_START_FAILED');
    process.exitCode = 1;
    return;
  }
  const shutdown = () => {
    void server.close().catch(() => {
      console.error('RELAY_STOP_FAILED');
      process.exitCode = 1;
    });
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  console.log('RELAY_READY');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
