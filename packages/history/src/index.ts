import type { Plugin, PluginRegistry } from '@agentgo/core';
import type { Bus } from '@agentgo/contract-bus';
import type { ApiHandler } from '@agentgo/contract-protocol';
import type { History, HistoryPage, Lease, Message, MessageInput } from '@agentgo/contract-session';
import type { Store } from '@agentgo/contract-store';
import { newId } from '@agentgo/lib-ids';

const DEFAULT_LIMIT = 200;
const SESSION_ID = /^[A-Za-z0-9_-]{1,64}$/;

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/history',
    version: '0.0.2',
    coreApi: '^0.0.1',
    namespace: 'history',
    provides: ['history', 'api'],
    requires: ['@agentgo/store-jsonl', '@agentgo/bus'],
    api: {
      methods: [
        { name: 'history.list', description: '按时间正序分页读取消息', returns: { items: 'Message[]', cursor: 'string?' } },
        { name: 'history.append', description: '追加消息（需要控制端）' },
      ],
      events: [{ topic: 'history.appended', description: '消息追加' }],
    },
  },
  activate({ register, use, log }) {
    const registry = use<PluginRegistry>('registry', 'registry');
    const store = use<Store>('store', 'store');
    const bus = use<Bus>('bus', 'bus');

    const collection = (sessionId: string): string => {
      if (!SESSION_ID.test(sessionId)) {
        throw fail('kernel.bad_request', `非法会话 id: ${sessionId}`);
      }
      return `history.${sessionId}`;
    };

    const history: History = {
      id: 'history',
      async append(sessionId, input: MessageInput): Promise<Message> {
        const message: Message = {
          id: input.id ?? newId('msg'),
          sessionId,
          role: input.role,
          content: input.content,
          runId: input.runId,
          ts: Date.now(),
        };
        await store.append(collection(sessionId), message);
        bus.publish('history', 'history.appended', { sessionId, message });
        return message;
      },
      async list(sessionId, options): Promise<HistoryPage> {
        const limit = Math.max(1, Math.min(options?.limit ?? DEFAULT_LIMIT, 1000));
        const offset = options?.cursor ? Number.parseInt(options.cursor, 10) || 0 : 0;
        const records: Message[] = [];
        for await (const record of store.read(collection(sessionId), {
          cursor: String(offset),
          limit: limit + 1,
        })) {
          records.push(record as Message);
        }
        const items = records.slice(0, limit);
        return records.length > limit ? { items, cursor: String(offset + limit) } : { items };
      },
    };

    register<History>('history', 'history', history);

    register<ApiHandler>('api', 'history.list', async (params) => {
      const sessionId = requireString(params, 'sessionId');
      const limit = isRecord(params) && typeof params.limit === 'number' ? params.limit : undefined;
      const cursor = isRecord(params) && typeof params.cursor === 'string' ? params.cursor : undefined;
      return history.list(sessionId, { limit, cursor });
    });

    register<ApiHandler>('api', 'history.append', async (params, ctx) => {
      const sessionId = requireString(params, 'sessionId');
      registry.get<Lease>('lease', 'session.lease')?.assert(sessionId, ctx.connectionId);
      const message = isRecord(params) ? params.message : undefined;
      if (!isRecord(message) || !Array.isArray(message.content)) {
        throw fail('kernel.bad_request', 'params.message.content 必须是数组');
      }
      if (message.role !== 'user' && message.role !== 'assistant') {
        throw fail('kernel.bad_request', 'params.message.role 必须是 user 或 assistant');
      }
      const input: MessageInput = {
        role: message.role,
        content: message.content as Message['content'],
        runId: typeof message.runId === 'string' ? message.runId : undefined,
      };
      return { message: await history.append(sessionId, input) };
    });

    log('消息历史就绪');
  },
};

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
