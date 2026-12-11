import { mkdir, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { KernelConfig, Plugin, PluginRegistry } from '@agentgo/core';
import type { Run } from '@agentgo/contract-agent';
import type { Bus } from '@agentgo/contract-bus';
import type { Mode } from '@agentgo/contract-mode';
import type { ApiHandler, CallContext } from '@agentgo/contract-protocol';
import type {
  Lease,
  LeaseHolder,
  Session,
  SessionInput,
  SessionPatch,
  SessionStore,
} from '@agentgo/contract-session';
import type { Store } from '@agentgo/contract-store';
import { newId } from '@agentgo/lib-ids';

const COLLECTION = 'session.sessions';
const DEFAULT_MODE = 'chat';

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/session',
    version: '0.1.0',
    coreApi: '^0.0.1',
    namespace: 'session',
    provides: ['session', 'lease', 'api'],
    requires: ['@agentgo/store-jsonl', '@agentgo/bus'],
    api: {
      methods: [
        { name: 'session.create', description: '创建会话', returns: { session: 'Session' } },
        { name: 'session.get', description: '读取会话' },
        { name: 'session.list', description: '会话列表，按更新时间倒序' },
        { name: 'session.update', description: '更新会话（需要控制端）' },
        { name: 'session.delete', description: '删除会话（需要控制端）' },
        { name: 'session.lease.acquire', description: '获取会话控制端' },
        { name: 'session.lease.release', description: '释放会话控制端' },
        { name: 'session.lease.get', description: '当前控制端' },
      ],
      events: [
        { topic: 'session.created', description: '会话创建' },
        { topic: 'session.updated', description: '会话更新' },
        { topic: 'session.deleted', description: '会话删除' },
        { topic: 'session.lease.changed', description: '控制端变更' },
        { topic: 'session.lease.lost', description: '控制端被抢占' },
      ],
    },
  },
  activate({ register, use, log }) {
    const registry = use<PluginRegistry>('registry', 'registry');
    const config = use<KernelConfig>('config', 'config');
    const store = use<Store>('store', 'store');
    const bus = use<Bus>('bus', 'bus');
    const holders = new Map<string, LeaseHolder>();

    /** 模式必须由已装载的插件注册，否则运行时会直接失败 */
    function assertMode(mode: string): void {
      if (!registry.get<Mode>('mode', mode)) throw fail('mode.not_found', `模式未注册: ${mode}`);
    }

    const sessions: SessionStore = {
      id: 'session',
      async create(input: SessionInput = {}): Promise<Session> {
        const id = newId('ses');
        const workspace = await resolveWorkspace(input.workspace, join(config.dataDir, 'workspaces', id));
        const mode = input.mode ?? DEFAULT_MODE;
        assertMode(mode);
        const now = Date.now();
        const session: Session = {
          id,
          title: input.title?.trim() || '新会话',
          workspace,
          mode,
          createdAt: now,
          updatedAt: now,
        };
        await store.put(COLLECTION, id, session);
        bus.publish('session', 'session.created', { session });
        return session;
      },
      async get(id: string): Promise<Session | undefined> {
        return store.get<Session>(COLLECTION, id);
      },
      async list(): Promise<Session[]> {
        const { items } = await store.list<Session>(COLLECTION, { limit: 1000 });
        return items.map(({ value }) => value).sort((a, b) => b.updatedAt - a.updatedAt);
      },
      async update(id: string, patch: SessionPatch): Promise<Session> {
        const session = await require_(id);
        if (patch.mode !== undefined && patch.mode !== session.mode) {
          if (registry.get<Run>('run', 'run')?.active(id)) {
            throw fail('mode.busy', '运行进行中不能切换模式');
          }
          assertMode(patch.mode);
        }
        const workspace =
          patch.workspace === undefined ? session.workspace : await resolveWorkspace(patch.workspace);
        const next: Session = {
          ...session,
          title: patch.title?.trim() || session.title,
          workspace,
          mode: patch.mode ?? session.mode,
          updatedAt: Date.now(),
        };
        await store.put(COLLECTION, id, next);
        bus.publish('session', 'session.updated', { session: next });
        return next;
      },
      async delete(id: string): Promise<void> {
        await require_(id);
        await store.delete(COLLECTION, id);
        holders.delete(id);
        bus.publish('session', 'session.deleted', { sessionId: id });
      },
    };

    const lease: Lease = {
      id: 'session.lease',
      async acquire(sessionId, connectionId, options): Promise<LeaseHolder> {
        await require_(sessionId);
        const current = holders.get(sessionId);
        if (current && current.connectionId !== connectionId && !options?.force) {
          throw fail('session.lease_held', `会话 ${sessionId} 的控制端是 ${current.connectionId}`);
        }
        const holder: LeaseHolder = { sessionId, connectionId, since: Date.now() };
        holders.set(sessionId, holder);
        if (current && current.connectionId !== connectionId) {
          bus.publish('session', 'session.lease.lost', {
            sessionId,
            holder: current.connectionId,
            reason: 'preempted',
          });
        }
        bus.publish('session', 'session.lease.changed', {
          sessionId,
          holder: connectionId,
          previous: current?.connectionId,
        });
        return holder;
      },
      async release(sessionId, connectionId): Promise<void> {
        const current = holders.get(sessionId);
        if (!current || current.connectionId !== connectionId) return;
        holders.delete(sessionId);
        bus.publish('session', 'session.lease.changed', { sessionId, holder: undefined, previous: connectionId });
      },
      holder(sessionId): LeaseHolder | undefined {
        return holders.get(sessionId);
      },
      assert(sessionId, connectionId): void {
        if (connectionId === undefined) return;
        const current = holders.get(sessionId);
        if (!current || current.connectionId !== connectionId) {
          throw fail('session.lease_required', `会话 ${sessionId} 需要先获取控制端`);
        }
      },
    };

    register<SessionStore>('session', 'session', sessions);
    register<Lease>('lease', 'session.lease', lease);

    bus.subscribe('ws.connection.closed', (event) => {
      const { connectionId } = event.data as { connectionId?: string };
      if (!connectionId) return;
      for (const holder of [...holders.values()]) {
        if (holder.connectionId === connectionId) void lease.release(holder.sessionId, connectionId);
      }
    });

    const connection = (ctx: CallContext): string => {
      if (!ctx.connectionId) {
        throw fail('kernel.bad_request', '该方法只能经连接型传输调用');
      }
      return ctx.connectionId;
    };

    register<ApiHandler>('api', 'session.create', async (params) => {
      return { session: await sessions.create(parseSession(params)) };
    });
    register<ApiHandler>('api', 'session.get', async (params) => {
      const sessionId = requireString(params, 'sessionId');
      const session = await sessions.get(sessionId);
      if (!session) throw fail('session.not_found', `会话不存在: ${sessionId}`);
      return { session, lease: lease.holder(sessionId) };
    });
    register<ApiHandler>('api', 'session.list', async () => ({ sessions: await sessions.list() }));
    register<ApiHandler>('api', 'session.update', async (params, ctx) => {
      const sessionId = requireString(params, 'sessionId');
      lease.assert(sessionId, ctx.connectionId);
      return { session: await sessions.update(sessionId, parseSession(params)) };
    });
    register<ApiHandler>('api', 'session.delete', async (params, ctx) => {
      const sessionId = requireString(params, 'sessionId');
      lease.assert(sessionId, ctx.connectionId);
      await sessions.delete(sessionId);
      return { deleted: sessionId };
    });
    register<ApiHandler>('api', 'session.lease.acquire', async (params, ctx) => {
      const sessionId = requireString(params, 'sessionId');
      const force = isRecord(params) && params.force === true;
      return { lease: await lease.acquire(sessionId, connection(ctx), { force }) };
    });
    register<ApiHandler>('api', 'session.lease.release', async (params, ctx) => {
      const sessionId = requireString(params, 'sessionId');
      await lease.release(sessionId, connection(ctx));
      return { released: sessionId };
    });
    register<ApiHandler>('api', 'session.lease.get', (params) => {
      const sessionId = requireString(params, 'sessionId');
      return { lease: lease.holder(sessionId) ?? null };
    });

    async function require_(id: string): Promise<Session> {
      const session = await sessions.get(id);
      if (!session) throw fail('session.not_found', `会话不存在: ${id}`);
      return session;
    }

    log('会话与租约就绪');
  },
};

async function resolveWorkspace(input: string | undefined, fallback?: string): Promise<string> {
  if (input === undefined) {
    if (!fallback) throw fail('session.workspace_required', '缺少工作区路径');
    await mkdir(fallback, { recursive: true });
    return fallback;
  }
  const workspace = resolve(input);
  const info = await stat(workspace).catch(() => undefined);
  if (!info?.isDirectory()) {
    throw fail('session.workspace_not_found', `工作区不存在或不是目录: ${workspace}`);
  }
  return workspace;
}

function parseSession(params: unknown): SessionInput & SessionPatch {
  if (params === undefined || params === null) return {};
  if (!isRecord(params)) throw fail('kernel.bad_request', 'params 必须是对象');
  return {
    title: optionalString(params, 'title'),
    workspace: optionalString(params, 'workspace'),
    mode: optionalString(params, 'mode'),
  };
}

function optionalString(params: Record<string, unknown>, field: string): string | undefined {
  const value = params[field];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw fail('kernel.bad_request', `params.${field} 必须是字符串`);
  return value;
}

function requireString(params: unknown, field: string): string {
  if (!isRecord(params) || typeof params[field] !== 'string') {
    throw fail('kernel.bad_request', `params.${field} 必须是字符串`);
  }
  return params[field] as string;
}

function fail(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

