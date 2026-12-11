import { mkdir, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { resolve, sep } from 'node:path';
import type { Plugin, PluginRegistry } from '@agentgo/core';
import type { Bus } from '@agentgo/contract-bus';
import type { ApiHandler, CallContext } from '@agentgo/contract-protocol';
import type { Lease, Session, SessionStore } from '@agentgo/contract-session';

const MAX_ENTRIES = 50;

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/create-workspace',
    version: '0.1.0',
    coreApi: '^0.0.1',
    namespace: 'create.workspace',
    provides: ['api'],
    requires: ['@agentgo/session', '@agentgo/bus'],
    api: {
      methods: [
        {
          name: 'create.workspace.get',
          description: '会话工作区与顶层条目',
          params: { sessionId: 'string' },
          returns: { workspace: 'string', exists: 'boolean', entries: 'string[]' },
        },
        {
          name: 'create.workspace.set',
          description: '切换到已有目录（需要控制端与本机身份）',
          params: { sessionId: 'string', path: 'string' },
        },
        {
          name: 'create.workspace.init',
          description: '按需创建目录并切换过去（需要控制端与本机身份）',
          params: { sessionId: 'string', path: 'string?' },
        },
      ],
      events: [{ topic: 'create.workspace.changed', description: '会话工作区变更' }],
    },
  },
  activate({ register, use, log }) {
    const registry = use<PluginRegistry>('registry', 'registry');
    const sessions = use<SessionStore>('session', 'session');
    const bus = use<Bus>('bus', 'bus');

    const sessionOf = async (params: unknown): Promise<Session> => {
      const sessionId = requireString(params, 'sessionId');
      const session = await sessions.get(sessionId);
      if (!session) throw fail('session.not_found', `会话不存在: ${sessionId}`);
      return session;
    };

    /** 切换工作区等于把读写范围指向任意目录，只允许本机身份在持有控制端时操作 */
    const assertLocal = (sessionId: string, ctx: CallContext): void => {
      registry.get<Lease>('lease', 'session.lease')?.assert(sessionId, ctx.connectionId);
      if (ctx.principal?.kind !== 'local') {
        throw fail('create.workspace.local_only', '切换工作区只能在本机进行');
      }
    };

    const switchTo = async (session: Session, path: string): Promise<Session> => {
      const target = absolute(path);
      const info = await stat(target).catch(() => undefined);
      if (!info?.isDirectory()) throw fail('create.workspace.not_found', `目录不存在: ${target}`);
      const next = await sessions.update(session.id, { workspace: target });
      bus.publish('create.workspace', 'create.workspace.changed', {
        sessionId: session.id,
        workspace: next.workspace,
        previous: session.workspace,
      });
      return next;
    };

    register<ApiHandler>('api', 'create.workspace.get', async (params) => {
      const session = await sessionOf(params);
      const info = await stat(session.workspace).catch(() => undefined);
      if (!info?.isDirectory()) {
        return { workspace: session.workspace, exists: false, entries: [] };
      }
      const entries = await readdir(session.workspace, { withFileTypes: true });
      return {
        workspace: session.workspace,
        exists: true,
        entries: entries
          .slice(0, MAX_ENTRIES)
          .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name)),
      };
    });

    register<ApiHandler>('api', 'create.workspace.set', async (params, ctx) => {
      const session = await sessionOf(params);
      assertLocal(session.id, ctx);
      const next = await switchTo(session, requireString(params, 'path'));
      return { session: next };
    });

    register<ApiHandler>('api', 'create.workspace.init', async (params, ctx) => {
      const session = await sessionOf(params);
      assertLocal(session.id, ctx);
      const path = isRecord(params) && typeof params.path === 'string' ? params.path : session.workspace;
      const target = absolute(path);
      await mkdir(target, { recursive: true });
      const next = await switchTo(session, target);
      return { session: next, created: target };
    });

    log('创造模式工作区就绪：查看、切换、初始化');
  },
};

/** 只接受绝对路径与 ~/ 开头的路径，避免把相对路径解释到进程目录 */
function absolute(path: string): string {
  const trimmed = path.trim();
  if (trimmed === '') throw fail('kernel.bad_request', '路径不能为空');
  const expanded = trimmed === '~' || trimmed.startsWith('~/') ? `${homedir()}${trimmed.slice(1)}` : trimmed;
  if (!expanded.startsWith(sep)) throw fail('create.workspace.relative_path', `需要绝对路径: ${path}`);
  return resolve(expanded);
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
