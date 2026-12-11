import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import { type KernelConfig, type PluginRegistry } from '@agentgo/core';
import type { AuthGuard, AuthHandshake, Principal } from '@agentgo/contract-auth';
import { matchesTopic, type Bus, type BusEvent } from '@agentgo/contract-bus';
import {
  PROTOCOL_VERSION,
  type ApiHandler,
  type CallContext,
  type CallFrame,
  type ErrorPayload,
  type EventFrame,
  type HelloFrame,
  type ServerFrame,
} from '@agentgo/contract-protocol';
import type { HttpMount, Transport } from '@agentgo/contract-transport';

const MAX_PAYLOAD = 8 * 1024 * 1024;

interface Connection {
  readonly id: string;
  readonly socket: WebSocket;
  readonly remote: string;
  readonly lifetime: AbortController;
  principal?: Principal;
  topics: string[];
}

export class WsTransport implements Transport {
  readonly name = 'ws';
  private readonly registry: PluginRegistry;
  private readonly config: KernelConfig;
  private readonly log: (message: string) => void;
  private readonly links = new Map<string, Connection>();
  private readonly server: Server;
  private readonly wss: WebSocketServer;
  private readonly stopBus?: () => void;
  private readonly bus?: Bus;

  constructor(registry: PluginRegistry, config: KernelConfig, log: (message: string) => void) {
    if (!registry.get<AuthHandshake>('auth', 'auth.handshake') && !isLoopback(config.host)) {
      throw Object.assign(new Error(`监听 ${config.host} 需要鉴权插件（auth:auth.handshake）`), {
        code: 'ws.auth_required',
      });
    }

    this.registry = registry;
    this.config = config;
    this.log = log;
    this.server = createServer((req, res) => this.handleHttp(req, res));
    this.wss = new WebSocketServer({ server: this.server, maxPayload: MAX_PAYLOAD });
    this.wss.on('connection', (socket, request) => this.accept(socket, request));
    this.bus = registry.get<Bus>('bus', 'bus');
    this.stopBus = this.bus?.subscribe('*', (event) => this.fanout(event));
    this.server.listen(config.port, config.host, () => log(`WebSocket 监听 ${config.host}:${config.port}`));
  }

  send(connectionId: string, frame: ServerFrame): void {
    const connection = this.links.get(connectionId);
    if (connection) this.write(connection, frame);
  }

  close(connectionId: string, code?: number, reason?: string): void {
    this.links.get(connectionId)?.socket.close(code, reason);
  }

  subscribe(connectionId: string, topics: string[]): void {
    const connection = this.links.get(connectionId);
    if (connection) connection.topics = [...topics];
  }

  connections(): string[] {
    return [...this.links.keys()];
  }

  async shutdown(): Promise<void> {
    this.stopBus?.();
    for (const connection of this.links.values()) {
      connection.socket.close(1001, 'shutdown');
    }
    await new Promise<void>((resolve) => this.wss.close(() => resolve()));
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private accept(socket: WebSocket, request: IncomingMessage): void {
    const connection: Connection = {
      id: `conn_${randomUUID()}`,
      socket,
      remote: request.socket.remoteAddress ?? '',
      lifetime: new AbortController(),
      topics: [],
    };
    this.links.set(connection.id, connection);
    socket.on('message', (data) => {
      void this.receive(connection, toText(data));
    });
    socket.on('close', () => this.drop(connection));
    socket.on('error', () => this.drop(connection));
  }

  private drop(connection: Connection): void {
    if (!this.links.delete(connection.id)) return;
    connection.lifetime.abort();
    this.bus?.publish('ws', 'ws.connection.closed', {
      connectionId: connection.id,
      principal: connection.principal,
    });
    this.log(`连接断开 ${connection.id}`);
  }

  private async receive(connection: Connection, text: string): Promise<void> {
    let frame: unknown;
    try {
      frame = JSON.parse(text);
    } catch {
      this.fail(connection, 'kernel.bad_frame', '帧不是合法 JSON');
      return;
    }

    if (!isRecord(frame) || typeof frame.type !== 'string') {
      this.fail(connection, 'kernel.bad_frame', '帧缺少 type');
      return;
    }
    if (frame.v !== 1) {
      this.fail(connection, 'kernel.unsupported_protocol', `不支持的帧版本: ${String(frame.v)}`);
      return;
    }

    if (frame.type === 'hello') {
      if (connection.principal) {
        this.fail(connection, 'kernel.bad_frame', '重复握手');
        return;
      }
      await this.handshake(connection, frame as unknown as HelloFrame);
      return;
    }

    if (!connection.principal) {
      this.fail(connection, 'kernel.unauthorized', '握手前只接受 hello');
      this.close(connection.id, 1002, 'unauthorized');
      return;
    }

    if (frame.type === 'call') {
      await this.call(connection, frame as unknown as CallFrame);
      return;
    }

    this.fail(connection, 'kernel.bad_frame', `未知帧类型: ${frame.type}`);
  }

  private async handshake(connection: Connection, frame: HelloFrame): Promise<void> {
    if (frame.protocol !== PROTOCOL_VERSION) {
      this.write(connection, {
        v: 1,
        type: 'hello.error',
        error: { code: 'kernel.unsupported_protocol', message: `不支持的协议版本: ${String(frame.protocol)}` },
      });
      this.close(connection.id, 1002, 'unsupported_protocol');
      return;
    }

    const auth = this.registry.get<AuthHandshake>('auth', 'auth.handshake');
    let principal: Principal | null;
    try {
      principal = auth
        ? await auth.authenticate(
            { token: frame.token, pairingCode: frame.pairingCode, client: frame.client, remote: connection.remote },
            { signal: connection.lifetime.signal },
          )
        : isLoopback(connection.remote)
          ? { kind: 'local', id: 'local' }
          : null;
    } catch (error) {
      this.write(connection, { v: 1, type: 'hello.error', error: toPayload(error) });
      this.close(connection.id, 1011, 'handshake_failed');
      return;
    }

    if (!principal) {
      this.write(connection, {
        v: 1,
        type: 'hello.error',
        error: { code: 'kernel.unauthorized', message: '鉴权失败' },
      });
      this.close(connection.id, 1008, 'unauthorized');
      return;
    }

    connection.principal = principal;
    this.bus?.publish('ws', 'ws.connection.opened', { connectionId: connection.id, principal });
    this.write(connection, {
      v: 1,
      type: 'hello.ok',
      protocol: PROTOCOL_VERSION,
      coreApi: this.registry.coreApi,
      principal,
      features: ['events', 'resume'],
    });
    this.log(`握手完成 ${connection.id}（${principal.kind}:${principal.id}）`);
  }

  private async call(connection: Connection, frame: CallFrame): Promise<void> {
    if (typeof frame.id !== 'string' || typeof frame.plugin !== 'string' || typeof frame.method !== 'string') {
      this.fail(connection, 'kernel.bad_frame', 'call 帧缺少 id / plugin / method');
      return;
    }

    const method = `${frame.plugin}.${frame.method}`;
    const blocked = this.registry
      .list<AuthGuard>('guard')
      .some(({ impl }) => !impl.allow(method, connection.principal as Principal));
    if (blocked) {
      this.write(connection, {
        v: 1,
        type: 'result',
        id: frame.id,
        ok: false,
        error: { code: 'kernel.unauthorized', message: `当前身份无权调用: ${method}` },
      });
      return;
    }

    const handler = this.registry.get<ApiHandler>('api', method);
    if (!handler) {
      this.write(connection, {
        v: 1,
        type: 'result',
        id: frame.id,
        ok: false,
        error: { code: 'kernel.method_not_found', message: `方法不存在: ${method}` },
      });
      return;
    }

    const controller = new AbortController();
    const abort = () => controller.abort();
    connection.lifetime.signal.addEventListener('abort', abort, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.config.callTimeoutMs);

    const context: CallContext = {
      transport: this.name,
      connectionId: connection.id,
      principal: connection.principal,
      signal: controller.signal,
    };

    try {
      const data = await handler(frame.params, context);
      this.write(connection, { v: 1, type: 'result', id: frame.id, ok: true, data: data ?? null });
    } catch (error) {
      const override = timedOut
        ? 'kernel.timeout'
        : connection.lifetime.signal.aborted
          ? 'kernel.cancelled'
          : undefined;
      this.write(connection, { v: 1, type: 'result', id: frame.id, ok: false, error: toPayload(error, override) });
    } finally {
      clearTimeout(timer);
      connection.lifetime.signal.removeEventListener('abort', abort);
    }
  }

  private fanout(event: BusEvent): void {
    const frame: EventFrame = {
      v: 1,
      type: 'event',
      seq: event.seq,
      plugin: event.plugin,
      topic: event.topic,
      data: event.data,
      ts: event.ts,
    };
    for (const connection of this.links.values()) {
      if (!connection.principal) continue;
      if (!connection.topics.some((pattern) => matchesTopic(pattern, event.topic))) continue;
      this.write(connection, frame);
    }
  }

  private handleHttp(req: IncomingMessage, res: ServerResponse): void {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

    if (req.method === 'GET' && url.pathname === '/healthz') {
      const body = {
        status: 'ok',
        coreApi: this.registry.coreApi,
        plugins: this.registry.loaded().map((manifest) => manifest.name),
        connections: this.links.size,
      };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
      return;
    }

    const mount = this.registry
      .list<HttpMount>('http')
      .filter((entry) => url.pathname.startsWith(entry.impl.prefix))
      .sort((a, b) => b.impl.prefix.length - a.impl.prefix.length)[0];

    if (!mount) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'not_found' }));
      return;
    }
    mount.impl.handle(req, res);
  }

  private write(connection: Connection, frame: ServerFrame): void {
    if (connection.socket.readyState !== WebSocket.OPEN) return;
    connection.socket.send(JSON.stringify(frame));
  }

  private fail(connection: Connection, code: string, message: string): void {
    this.write(connection, { v: 1, type: 'error', error: { code, message } });
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isLoopback(address: string): boolean {
  return address === 'localhost' || address === '::1' || address === '::ffff:127.0.0.1' || address.startsWith('127.');
}

function toText(data: RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  return Buffer.from(data).toString('utf8');
}

function toPayload(error: unknown, override?: string): ErrorPayload {
  const code = override ?? (isRecord(error) && typeof error.code === 'string' ? error.code : 'kernel.internal');
  const message = error instanceof Error ? error.message : String(error);
  const data = isRecord(error) ? error.data : undefined;
  return { code, message, data };
}
