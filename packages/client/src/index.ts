import type { Principal } from '@agentgo/contract-auth';
import { matchesTopic } from '@agentgo/contract-bus';
import {
  PROTOCOL_VERSION,
  type ClientFrame,
  type ErrorPayload,
  type EventFrame,
  type HelloOkFrame,
  type ServerFrame,
} from '@agentgo/contract-protocol';

export class ClientError extends Error {
  readonly code: string;
  readonly data?: unknown;

  constructor(payload: ErrorPayload) {
    super(payload.message);
    this.name = 'ClientError';
    this.code = payload.code;
    this.data = payload.data;
  }
}

export interface ClientOptions {
  url: string;
  token?: string;
  pairingCode?: string;
  client?: { name: string; version: string };
  /** 连接断开（含内核主动关闭）时回调；握手失败不会触发 */
  onClose?: (code: number, reason: string) => void;
}

interface PendingCall {
  resolve(value: unknown): void;
  reject(error: unknown): void;
}

interface Listener {
  pattern: string;
  handler: (event: EventFrame) => void;
}

export class AgentGoClient {
  readonly coreApi: string;
  readonly principal: Principal;
  /** 已收到的最大事件序号，重连后作为 since 续传 */
  lastSeq = 0;

  private readonly socket: WebSocket;
  private readonly pending = new Map<string, PendingCall>();
  private readonly listeners = new Set<Listener>();
  private calls = 0;

  private constructor(socket: WebSocket, hello: HelloOkFrame, onClose?: (code: number, reason: string) => void) {
    this.socket = socket;
    this.coreApi = hello.coreApi;
    this.principal = hello.principal;
    socket.onmessage = (event) => this.receive(String(event.data));
    socket.onclose = (event) => {
      this.rejectAll(new ClientError({ code: 'kernel.cancelled', message: '连接已断开' }));
      onClose?.(event.code, event.reason);
    };
  }

  static connect(options: ClientOptions): Promise<AgentGoClient> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(options.url);
      const hello: ClientFrame = {
        v: 1,
        type: 'hello',
        protocol: PROTOCOL_VERSION,
        token: options.token,
        pairingCode: options.pairingCode,
        client: options.client ?? { name: '@agentgo/client', version: '0.1.0' },
      };

      socket.onopen = () => socket.send(JSON.stringify(hello));
      socket.onmessage = (event) => {
        const frame = parse(String(event.data));
        if (frame?.type === 'hello.ok') {
          socket.onopen = null;
          socket.onerror = null;
          resolve(new AgentGoClient(socket, frame, options.onClose));
        } else if (frame?.type === 'hello.error') {
          socket.onclose = null;
          socket.close();
          reject(new ClientError(frame.error));
        }
      };
      socket.onerror = () => reject(new ClientError({ code: 'kernel.internal', message: `连接失败: ${options.url}` }));
    });
  }

  call<T = unknown>(plugin: string, method: string, params?: unknown): Promise<T> {
    this.calls += 1;
    const id = `c_${this.calls}`;
    const frame: ClientFrame = { v: 1, type: 'call', id, plugin, method, params };
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: (value) => resolve(value as T), reject });
      this.socket.send(JSON.stringify(frame));
    });
  }

  on(pattern: string, handler: (event: EventFrame) => void): () => void {
    const listener: Listener = { pattern, handler };
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async subscribe(topics: string[], since?: number): Promise<{ topics: string[]; lastSeq: number }> {
    return await this.call('kernel', 'events.subscribe', { topics, since });
  }

  close(): void {
    this.socket.close();
  }

  private receive(text: string): void {
    const frame = parse(text);
    if (!frame) return;

    switch (frame.type) {
      case 'result': {
        const pending = this.pending.get(frame.id);
        if (!pending) return;
        this.pending.delete(frame.id);
        if (frame.ok) pending.resolve(frame.data);
        else pending.reject(new ClientError(frame.error));
        return;
      }
      case 'event': {
        this.lastSeq = Math.max(this.lastSeq, frame.seq);
        for (const listener of this.listeners) {
          if (matchesTopic(listener.pattern, frame.topic)) listener.handler(frame);
        }
        return;
      }
      case 'error': {
        this.rejectAll(new ClientError(frame.error));
        return;
      }
      default:
        return;
    }
  }

  private rejectAll(error: ClientError): void {
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }
}

function parse(text: string): ServerFrame | undefined {
  try {
    return JSON.parse(text) as ServerFrame;
  } catch {
    return undefined;
  }
}
