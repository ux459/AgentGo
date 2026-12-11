import { AgentGoClient, ClientError } from '@agentgo/client';
import type { Principal } from '@agentgo/contract-auth';
import { matchesTopic } from '@agentgo/contract-bus';
import type { EventFrame } from '@agentgo/contract-protocol';
import type { UiHostContext, UiPlugin } from '@agentgo/contract-ui';
import { Badge, type HeaderActionContribution } from '@agentgo/ui-kit';
import { createStore, useStore } from 'zustand';
import styles from './connection.module.css';

export type ConnectionStatus = 'connecting' | 'ready' | 'unauthorized' | 'offline' | 'failed';

export interface KernelService {
  readonly url: string;
  readonly status: ConnectionStatus;
  readonly error?: string;
  readonly principal?: Principal;
  readonly coreApi?: string;
  /** 静态资源票据；插件块靠它通过 ui-serve */
  readonly ticket?: string;
  connect(options?: { token?: string; pairingCode?: string }): Promise<void>;
  disconnect(): void;
  call<T = unknown>(plugin: string, method: string, params?: unknown): Promise<T>;
  on(pattern: string, handler: (event: EventFrame) => void): () => void;
  onStatus(handler: (status: ConnectionStatus) => void): () => void;
  pluginNames(): string[];
  useStatus(): ConnectionStatus;
  usePrincipal(): Principal | undefined;
  useTicket(): string | undefined;
}

interface ConnState {
  status: ConnectionStatus;
  error?: string;
  principal?: Principal;
  coreApi?: string;
  ticket?: string;
  plugins: string[];
}

const TOKEN_KEY = 'agentgo.token';
const RETRY_MS = [1000, 2000, 4000, 8000, 15000];

const store = createStore<ConnState>(() => ({ status: 'connecting', plugins: [] }));

const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;

const listeners = new Set<{ pattern: string; handler: (event: EventFrame) => void }>();
const statusListeners = new Set<(status: ConnectionStatus) => void>();

let client: AgentGoClient | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let attempts = 0;
let lastSeq = 0;
let wantOpen = true;

function patch(next: Partial<ConnState>): void {
  const before = store.getState().status;
  store.setState(next);
  const after = store.getState().status;
  if (before !== after) {
    for (const handler of statusListeners) handler(after);
  }
}

function readToken(): string | undefined {
  try {
    return localStorage.getItem(TOKEN_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

function writeToken(token: string): void {
  try {
    localStorage.setItem(TOKEN_KEY, token);
  } catch {
    /* 隐私模式下存不了就算了：本次连接仍然有效 */
  }
}

function clearToken(): void {
  try {
    localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* 同上 */
  }
}

function readCodeFromUrl(): string | undefined {
  const code = new URLSearchParams(location.search).get('code');
  return code?.trim() || undefined;
}

function clearCodeFromUrl(): void {
  const params = new URLSearchParams(location.search);
  if (!params.has('code')) return;
  params.delete('code');
  const query = params.toString();
  history.replaceState(null, '', `${location.pathname}${query ? `?${query}` : ''}${location.hash}`);
}

function deviceName(): string {
  const mobile = /Mobi|Android|iPhone|iPad/.test(navigator.userAgent);
  return `${mobile ? '手机' : '桌面'}浏览器`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function clearTimer(): void {
  if (timer) clearTimeout(timer);
  timer = undefined;
}

function scheduleRetry(): void {
  if (!wantOpen || timer) return;
  const delay = RETRY_MS[Math.min(attempts, RETRY_MS.length - 1)] ?? 15000;
  attempts += 1;
  timer = setTimeout(() => {
    timer = undefined;
    void open();
  }, delay);
}

function handleClose(closed: AgentGoClient): void {
  if (client !== closed) return;
  client = undefined;
  patch({ status: 'offline', error: '连接已断开', ticket: undefined });
  scheduleRetry();
}

async function open(options: { token?: string; pairingCode?: string } = {}): Promise<void> {
  const token = options.token ?? readToken();
  const pairingCode = options.pairingCode ?? readCodeFromUrl();
  patch({ status: 'connecting', error: undefined });

  let next: AgentGoClient;
  try {
    next = await AgentGoClient.connect({
      url,
      token,
      pairingCode,
      client: { name: '@agentgo/ui-connection', version: '0.0.2' },
      onClose: () => handleClose(next),
    });
  } catch (error) {
    const code = error instanceof ClientError ? error.code : 'kernel.internal';
    if (code === 'kernel.unauthorized') {
      clearToken();
      patch({ status: 'unauthorized', error: messageOf(error), principal: undefined, ticket: undefined, plugins: [] });
      return;
    }
    patch({ status: 'offline', error: messageOf(error) });
    scheduleRetry();
    return;
  }

  // 配对身份只能兑换 token：换完立刻带着 token 重连
  if (next.principal.scopes?.includes('pairing')) {
    try {
      const issued = await next.call<{ token: string }>('auth.pairing', 'redeem', {
        code: pairingCode ?? '',
        name: deviceName(),
      });
      writeToken(issued.token);
      clearCodeFromUrl();
      next.close();
      await open({ token: issued.token, pairingCode: undefined });
    } catch (error) {
      next.close();
      patch({ status: 'unauthorized', error: messageOf(error), principal: undefined, ticket: undefined, plugins: [] });
    }
    return;
  }

  client = next;
  next.on('*', (event) => {
    lastSeq = Math.max(lastSeq, event.seq);
    for (const listener of listeners) {
      if (matchesTopic(listener.pattern, event.topic)) listener.handler(event);
    }
  });

  const ticket = await next.call<{ ticket: string }>('auth.ticket', 'issue').catch(() => undefined);
  const plugins = await next
    .call<{ plugins: Array<{ name: string }> }>('kernel', 'plugins.list')
    .then((result) => result.plugins.map((entry) => entry.name))
    .catch(() => [] as string[]);

  try {
    await next.subscribe(['*'], lastSeq > 0 ? lastSeq : undefined);
  } catch (error) {
    if (error instanceof ClientError && error.code === 'kernel.resync_required') {
      lastSeq = 0;
      await next.subscribe(['*']).catch(() => undefined);
    }
  }

  attempts = 0;
  patch({
    status: 'ready',
    error: undefined,
    principal: next.principal,
    coreApi: next.coreApi,
    ticket: ticket?.ticket,
    plugins,
  });
}

const service: KernelService = {
  url,
  get status() {
    return store.getState().status;
  },
  get error() {
    return store.getState().error;
  },
  get principal() {
    return store.getState().principal;
  },
  get coreApi() {
    return store.getState().coreApi;
  },
  get ticket() {
    return store.getState().ticket;
  },
  async connect(options = {}) {
    wantOpen = true;
    attempts = 0;
    clearTimer();
    await open(options);
  },
  disconnect() {
    wantOpen = false;
    clearTimer();
    const current = client;
    client = undefined;
    current?.close();
    patch({ status: 'offline', error: '已主动断开', ticket: undefined });
  },
  call<T = unknown>(plugin: string, method: string, params?: unknown): Promise<T> {
    if (!client) {
      return Promise.reject(new ClientError({ code: 'kernel.cancelled', message: '尚未连接到内核' }));
    }
    return client.call<T>(plugin, method, params);
  },
  on(pattern, handler) {
    const listener = { pattern, handler };
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  onStatus(handler) {
    statusListeners.add(handler);
    return () => {
      statusListeners.delete(handler);
    };
  },
  pluginNames() {
    return store.getState().plugins;
  },
  useStatus() {
    return useStore(store, (state) => state.status);
  },
  usePrincipal() {
    return useStore(store, (state) => state.principal);
  },
  useTicket() {
    return useStore(store, (state) => state.ticket);
  },
};

function StatusPill() {
  const status = service.useStatus();
  const tone = status === 'ready' ? 'ok' : status === 'connecting' ? 'info' : status === 'unauthorized' ? 'warn' : 'danger';
  const label =
    status === 'ready'
      ? '已连接'
      : status === 'connecting'
        ? '连接中'
        : status === 'unauthorized'
          ? '待配对'
          : status === 'offline'
            ? '已断开'
            : '连接失败';
  return (
    <span className={styles.pill}>
      <span className={styles.dot} data-status={status} />
      <Badge tone={tone}>{label}</Badge>
    </span>
  );
}

const statusAction: HeaderActionContribution = { order: 100, component: StatusPill };

export const plugin: UiPlugin = {
  manifest: {
    name: '@agentgo/ui-connection',
    version: '0.0.2',
    uiApi: '^1.0.0',
    slots: ['header.action'],
  },
  activate(ctx: UiHostContext) {
    ctx.provide('kernel', service);
    ctx.register('header.action', 'connection.status', statusAction);
    ctx.log(`内核地址 ${url}`);
    // 不阻塞宿主装载其它插件：状态由 useStatus / onStatus 驱动
    void service.connect();
  },
  deactivate() {
    service.disconnect();
  },
};
