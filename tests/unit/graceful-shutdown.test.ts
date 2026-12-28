import { once } from 'node:events';
import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createShutdown } from '../../src/utils/graceful-shutdown';

const logger = { info: jest.fn(), error: jest.fn() };
let server: Server;

async function listen(handler: RequestListener): Promise<string> {
  server = createServer(handler).listen(0);
  await once(server, 'listening');
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

afterEach(() => {
  server.closeAllConnections();
  server.close();
});

describe('createShutdown', () => {
  it('finishes the running request before closing resources, and runs once', async () => {
    const events: string[] = [];
    let finish = () => {};
    const url = await listen((_req, res) => {
      finish = () => {
        events.push('response');
        res.end('done');
      };
      server.emit('test:received');
    });
    const exit = jest.fn();
    const shutdown = createShutdown({
      server,
      closeResources: async () => void events.push('resources'),
      timeoutMs: 5_000,
      logger,
      exit,
    });

    const received = once(server, 'test:received');
    const response = fetch(url);
    await received;
    const first = shutdown('SIGTERM');
    const second = shutdown('SIGINT');
    expect(events).toEqual([]);
    finish();

    expect(await (await response).text()).toBe('done');
    await Promise.all([first, second]);
    expect(events).toEqual(['response', 'resources']);
    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('forces exit when a request never finishes', async () => {
    const url = await listen(() => server.emit('test:received'));
    const received = once(server, 'test:received');
    fetch(url).catch(() => {}); // cut off by afterEach
    await received;

    const code = await new Promise<number>((resolve) => {
      const shutdown = createShutdown({
        server,
        closeResources: async () => {},
        timeoutMs: 50,
        logger,
        exit: resolve,
      });
      void shutdown('SIGTERM');
    });
    expect(code).toBe(1);
  });

  it('exits with 1 when closing resources fails', async () => {
    await listen((_req, res) => res.end());
    const exit = jest.fn();
    await createShutdown({
      server,
      closeResources: () => Promise.reject(new Error('boom')),
      timeoutMs: 5_000,
      logger,
      exit,
    })('SIGTERM');
    expect(exit).toHaveBeenCalledWith(1);
  });
});
