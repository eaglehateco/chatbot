import net from 'node:net';

export interface TcpProxyOptions {
  host: string;
  port: number;
}

export interface TcpProxyHandle {
  readonly host: string;
  readonly port: number;
  readonly url: string;
  /** Simulate network/service outage without stopping the host service */
  down(): void;
  /** Restore forwarding to target host:port */
  up(): void;
  /** Stop the proxy server and destroy all sockets */
  close(): Promise<void>;
}

/**
 * Lightweight local TCP proxy written with `node:net` for simulating Redis/Postgres outages
 * in tests without ever stopping or modifying host services.
 */
export async function createTcpProxy(options: TcpProxyOptions): Promise<TcpProxyHandle> {
  let isUp = true;
  const activeSockets = new Set<net.Socket>();

  const server = net.createServer((clientSocket) => {
    if (!isUp) {
      clientSocket.destroy();
      return;
    }

    const upstreamSocket = net.createConnection({
      host: options.host,
      port: options.port,
    });

    activeSockets.add(clientSocket);
    activeSockets.add(upstreamSocket);

    const cleanupPair = (): void => {
      activeSockets.delete(clientSocket);
      activeSockets.delete(upstreamSocket);
      if (!clientSocket.destroyed) clientSocket.destroy();
      if (!upstreamSocket.destroyed) upstreamSocket.destroy();
    };

    clientSocket.pipe(upstreamSocket);
    upstreamSocket.pipe(clientSocket);

    clientSocket.on('error', cleanupPair);
    upstreamSocket.on('error', cleanupPair);
    clientSocket.on('close', cleanupPair);
    upstreamSocket.on('close', cleanupPair);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve();
    });
  });

  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Failed to bind TCP proxy on 127.0.0.1');
  }

  const listenPort = address.port;
  return {
    host: '127.0.0.1',
    port: listenPort,
    url: `tcp://127.0.0.1:${listenPort}`,
    down(): void {
      isUp = false;
      for (const socket of activeSockets) {
        socket.destroy();
      }
      activeSockets.clear();
    },
    up(): void {
      isUp = true;
    },
    async close(): Promise<void> {
      isUp = false;
      for (const socket of activeSockets) {
        socket.destroy();
      }
      activeSockets.clear();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}
