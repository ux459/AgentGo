import { createServer, type Server, type ServerResponse } from 'node:http';
import type { PluginRegistry } from '@agentgo/core';

export interface HttpChannelOptions {
  registry: PluginRegistry;
  port: number;
}

/** 入口层：把 HTTP 请求翻译成对 core 的调用。目前只暴露状态与能力查询。 */
export function startHttpChannel({ registry, port }: HttpChannelOptions): Server {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

    if (req.method === 'GET' && url.pathname === '/healthz') {
      return json(res, 200, { status: 'ok', coreApi: registry.coreApi, plugins: registry.loaded() });
    }

    if (req.method === 'GET' && url.pathname === '/v1/capabilities') {
      return json(res, 200, {
        tool: registry.list('tool'),
        provider: registry.list('provider'),
        adapter: registry.list('adapter'),
      });
    }

    json(res, 404, { error: 'not_found' });
  });

  server.listen(port, '127.0.0.1');
  return server;
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}
