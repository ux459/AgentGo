import type { Plugin, PluginRegistry } from '@agentgo/core';
import type { Bus } from '@agentgo/contract-bus';
import type { Progress, ProgressItem, ProgressPatch, ProgressStatus } from '@agentgo/contract-educate';
import type { ApiHandler, CallContext } from '@agentgo/contract-protocol';
import type { Lease, SessionStore } from '@agentgo/contract-session';
import type { Store } from '@agentgo/contract-store';

const COLLECTION = 'educate.progress';
const GAIN = 0.25;
const LOSS = 0.15;

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/educate-progress',
    version: '0.1.0',
    coreApi: '^0.0.1',
    namespace: 'educate.progress',
    provides: ['progress', 'api'],
    requires: ['@agentgo/store-jsonl', '@agentgo/bus', '@agentgo/session'],
    api: {
      methods: [
        {
          name: 'educate.progress.get',
          description: '各知识点的掌握度与状态',
          params: { sessionId: 'string' },
          returns: { items: 'ProgressItem[]' },
        },
        {
          name: 'educate.progress.update',
          description: '更新掌握度（需要控制端）',
          params: { sessionId: 'string', topicId: 'string', mastery: 'number?', status: 'string?', correct: 'boolean?' },
        },
      ],
      events: [{ topic: 'educate.progress.updated', description: '学习进度变更' }],
    },
  },
  activate({ register, use, log }) {
    const registry = use<PluginRegistry>('registry', 'registry');
    const sessions = use<SessionStore>('session', 'session');
    const store = use<Store>('store', 'store');
    const bus = use<Bus>('bus', 'bus');

    const progress: Progress = {
      id: 'educate.progress',

      async get(sessionId: string): Promise<ProgressItem[]> {
        const { items } = await store.list<ProgressItem>(COLLECTION, { prefix: `${sessionId}:`, limit: 500 });
        return items.map(({ value }) => value).sort((a, b) => a.topicId.localeCompare(b.topicId));
      },

      async update(sessionId: string, topicId: string, patch: ProgressPatch): Promise<ProgressItem> {
        const key = `${sessionId}:${topicId}`;
        const previous = await store.get<ProgressItem>(COLLECTION, key);
        const item: ProgressItem = previous ?? {
          topicId,
          mastery: 0,
          status: 'new',
          attempts: 0,
          correct: 0,
          updatedAt: 0,
        };

        let mastery = item.mastery;
        if (patch.mastery !== undefined) mastery = patch.mastery;
        else if (patch.correct === true) mastery += GAIN;
        else if (patch.correct === false) mastery -= LOSS;

        const next: ProgressItem = {
          topicId,
          mastery: clamp(mastery),
          status: patch.status ?? statusOf(clamp(mastery)),
          attempts: item.attempts + (patch.correct === undefined ? 0 : 1),
          correct: item.correct + (patch.correct === true ? 1 : 0),
          updatedAt: Date.now(),
        };
        await store.put(COLLECTION, key, next);
        bus.publish('educate.progress', 'educate.progress.updated', { sessionId, item: next });
        return next;
      },
    };

    register<Progress>('progress', 'educate.progress', progress);

    register<ApiHandler>('api', 'educate.progress.get', async (params) => {
      const sessionId = requireString(params, 'sessionId');
      if (!(await sessions.get(sessionId))) throw fail('session.not_found', `会话不存在: ${sessionId}`);
      return { items: await progress.get(sessionId) };
    });

    register<ApiHandler>('api', 'educate.progress.update', async (params, ctx) => {
      const sessionId = requireString(params, 'sessionId');
      const topicId = requireString(params, 'topicId');
      if (!(await sessions.get(sessionId))) throw fail('session.not_found', `会话不存在: ${sessionId}`);
      registry.get<Lease>('lease', 'session.lease')?.assert(sessionId, ctx.connectionId);

      const patch: ProgressPatch = {};
      if (isRecord(params)) {
        if (params.mastery !== undefined) {
          if (typeof params.mastery !== 'number' || Number.isNaN(params.mastery)) {
            throw fail('kernel.bad_request', 'params.mastery 必须是数字');
          }
          patch.mastery = params.mastery;
        }
        if (params.status !== undefined) {
          if (typeof params.status !== 'string' || !STATUSES.includes(params.status as ProgressStatus)) {
            throw fail('kernel.bad_request', 'params.status 必须是 new / learning / review / mastered');
          }
          patch.status = params.status as ProgressStatus;
        }
        if (params.correct !== undefined) {
          if (typeof params.correct !== 'boolean') throw fail('kernel.bad_request', 'params.correct 必须是布尔值');
          patch.correct = params.correct;
        }
      }
      return { item: await progress.update(sessionId, topicId, patch) };
    });

    log('教育模式进度就绪：掌握度与状态');
  },
};

const STATUSES: ProgressStatus[] = ['new', 'learning', 'review', 'mastered'];

function clamp(value: number): number {
  if (Number.isNaN(value)) return 0;
  return Math.min(1, Math.max(0, Math.round(value * 100) / 100));
}

function statusOf(mastery: number): ProgressStatus {
  if (mastery >= 0.85) return 'mastered';
  if (mastery >= 0.5) return 'review';
  if (mastery > 0) return 'learning';
  return 'new';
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
