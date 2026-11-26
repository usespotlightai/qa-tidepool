// @vitest-environment node
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type ViteDevServer } from 'vite';

describe('vite dev server', () => {
  let server: ViteDevServer;
  let baseUrl: string;

  beforeAll(async () => {
    server = await createServer({
      configFile: new URL('../vite.config.ts', import.meta.url).pathname,
      root: new URL('..', import.meta.url).pathname,
      logLevel: 'silent',
      server: { port: 0, host: '127.0.0.1' },
    });
    await server.listen();
    const address = server.httpServer?.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
  }, 30_000);

  afterAll(async () => {
    await server?.close();
  }, 30_000);

  it.each(['/', '/@vite/client', '/@react-refresh', '/src/main.tsx'])(
    'serves %s',
    async (path) => {
      const res = await fetch(baseUrl + path);
      const body = await res.text();
      expect(body).not.toContain('Internal server error');
      expect(res.status).toBe(200);
    },
    30_000,
  );
});
