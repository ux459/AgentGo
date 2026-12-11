import { readFile, stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { StaticTicket } from '@agentgo/contract-auth';
import type { HttpMount } from '@agentgo/contract-transport';
import type { Plugin, PluginRegistry } from '@agentgo/core';

const PREFIX = '/ui';
const COOKIE = 'agentgo_ticket';
const MANIFEST_TTL_MS = 5000;

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

/** 不需要票据就能取到的引导资产：壳、共享依赖、连接与配对插件 */
const ALWAYS_OPEN = ['/index.html', '/manifest.json', '/host.js', '/host.css'];

interface UiBuildManifest {
  plugins?: Array<{ name: string; entry: string; styles?: string[]; bootstrap?: boolean }>;
}

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/ui-serve',
    version: '0.0.2',
    coreApi: '^0.0.1',
    namespace: 'ui',
    provides: ['http'],
    requires: ['@agentgo/in-ws'],
    api: {
      methods: [],
      events: [{ topic: 'ui.asset.denied', description: '静态资源请求缺少有效票据' }],
    },
  },
  activate({ register, use, log }) {
    const registry = use<PluginRegistry>('registry', 'registry');
    const dist = resolve(process.env.AGENTGO_UI_DIST ?? fileURLToPath(new URL('../../../../build/ui', import.meta.url)));

    let cached: { at: number; open: Set<string> } = { at: 0, open: new Set() };

    const openPaths = async (): Promise<Set<string>> => {
      if (Date.now() - cached.at < MANIFEST_TTL_MS) return cached.open;
      const open = new Set(ALWAYS_OPEN);
      try {
        const manifest = JSON.parse(await readFile(join(dist, 'manifest.json'), 'utf8')) as UiBuildManifest;
        for (const entry of manifest.plugins ?? []) {
          if (!entry.bootstrap) continue;
          open.add(`/${entry.entry}`);
          for (const style of entry.styles ?? []) open.add(`/${style}`);
        }
      } catch {
        /* 还没构建：只有固定清单可用 */
      }
      cached = { at: Date.now(), open };
      return open;
    };

    const serve = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        send(res, 405, { error: 'method_not_allowed' });
        return;
      }

      const pathname = safeDecode(url.pathname);
      if (pathname === undefined || !pathname.startsWith(PREFIX)) {
        send(res, 404, { error: 'not_found' });
        return;
      }

      let relative = pathname.slice(PREFIX.length);
      if (relative === '' || relative === '/') relative = '/index.html';
      if (relative.includes('\0')) {
        send(res, 400, { error: 'bad_path' });
        return;
      }

      const target = resolve(dist, `.${relative}`);
      if (target !== dist && !target.startsWith(dist + sep)) {
        send(res, 403, { error: 'forbidden' });
        return;
      }

      const open = await openPaths();
      const isOpen = ALWAYS_OPEN.includes(relative) || relative.startsWith('/_vendor/') || open.has(relative);

      if (!isOpen) {
        const tickets = registry.get<StaticTicket>('auth', 'auth.ticket');
        const ticket = url.searchParams.get('ticket') ?? cookieValue(req, COOKIE);
        const principal = ticket && tickets ? await tickets.verify(ticket) : null;
        if (!principal) {
          log(`拒绝 ${relative}：缺少有效票据`);
          send(res, 401, { error: 'unauthorized', hint: '先完成握手并签发票据' });
          return;
        }
        if (url.searchParams.has('ticket')) {
          res.setHeader('set-cookie', `${COOKIE}=${ticket}; Path=${PREFIX}; HttpOnly; SameSite=Strict; Max-Age=600`);
        }
      }

      const info = await stat(target).catch(() => undefined);
      if (!info?.isFile()) {
        send(res, 404, { error: 'not_found', path: relative });
        return;
      }

      const body = await readFile(target);
      res.writeHead(200, {
        'content-type': TYPES[extname(target)] ?? 'application/octet-stream',
        'content-length': body.byteLength,
        'cache-control': 'no-store',
      });
      res.end(req.method === 'HEAD' ? undefined : body);
    };

    const root: HttpMount = {
      prefix: '/',
      handle(req, res) {
        const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
        if (url.pathname === '/') {
          res.writeHead(302, { location: `${PREFIX}/` });
          res.end();
          return;
        }
        send(res, 404, { error: 'not_found' });
      },
    };

    const mount: HttpMount = {
      prefix: PREFIX,
      handle(req, res) {
        void serve(req, res).catch((error: unknown) => {
          log(`静态资源失败：${error instanceof Error ? error.message : String(error)}`);
          if (!res.headersSent) send(res, 500, { error: 'internal' });
          else res.end();
        });
      },
    };

    register<HttpMount>('http', 'ui', mount);
    register<HttpMount>('http', 'ui.root', root);
    log(`界面静态资源挂载 ${PREFIX}，目录 ${dist}`);
  },
};

function send(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function safeDecode(path: string): string | undefined {
  try {
    return decodeURIComponent(path);
  } catch {
    return undefined;
  }
}

function cookieValue(req: IncomingMessage, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return rest.join('=');
  }
  return undefined;
}
