import type { Principal } from '@agentgo/contract-auth';

export const PROTOCOL_VERSION = '1.0.0';

export interface ErrorPayload {
  code: string;
  message: string;
  data?: unknown;
}

export interface HelloFrame {
  v: 1;
  type: 'hello';
  protocol: string;
  token?: string;
  /** 一次性配对码：换取只能兑换 token 的 pairing 身份 */
  pairingCode?: string;
  client?: { name: string; version: string };
}

export interface HelloOkFrame {
  v: 1;
  type: 'hello.ok';
  protocol: string;
  coreApi: string;
  principal: Principal;
  features: string[];
}

export interface HelloErrorFrame {
  v: 1;
  type: 'hello.error';
  error: ErrorPayload;
}

export interface CallFrame {
  v: 1;
  type: 'call';
  id: string;
  plugin: string;
  method: string;
  params?: unknown;
}

export type ResultFrame =
  | { v: 1; type: 'result'; id: string; ok: true; data: unknown }
  | { v: 1; type: 'result'; id: string; ok: false; error: ErrorPayload };

export interface EventFrame {
  v: 1;
  type: 'event';
  seq: number;
  plugin: string;
  topic: string;
  data: unknown;
  ts: number;
}

export interface ErrorFrame {
  v: 1;
  type: 'error';
  error: ErrorPayload;
}

export type ClientFrame = HelloFrame | CallFrame;
export type ServerFrame = HelloOkFrame | HelloErrorFrame | ResultFrame | EventFrame | ErrorFrame;

export interface CallContext {
  /** 接收本次调用的传输能力 id；非连接型传输（CLI、定时）缺省 */
  transport?: string;
  connectionId?: string;
  principal?: Principal;
  signal: AbortSignal;
}

export type ApiHandler = (params: unknown, ctx: CallContext) => unknown | Promise<unknown>;
