import type { Plugin, PluginRegistry } from '@agentgo/core';
import type { Bus } from '@agentgo/contract-bus';
import type { Topic, TopicLevel } from '@agentgo/contract-educate';
import type { ApiHandler, CallContext } from '@agentgo/contract-protocol';
import type { Lease, SessionStore } from '@agentgo/contract-session';
import type { Store } from '@agentgo/contract-store';
import type { Tool, ToolResult } from '@agentgo/contract-tool';
import { newId } from '@agentgo/lib-ids';

const COLLECTION = 'educate.curriculum';
const LEVELS: TopicLevel[] = ['basic', 'intermediate', 'advanced'];

interface TopicInput {
  title: string;
  summary?: string;
  level?: TopicLevel;
  order?: number;
  prereqs?: string[];
}

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/educate-curriculum',
    version: '0.1.0',
    coreApi: '^0.0.1',
    namespace: 'educate.curriculum',
    provides: ['api', 'tool'],
    requires: ['@agentgo/store-jsonl', '@agentgo/bus', '@agentgo/session'],
    api: {
      methods: [
        { name: 'educate.curriculum.get', description: '知识点大纲', params: { sessionId: 'string' } },
        {
          name: 'educate.curriculum.set',
          description: '整份替换大纲（需要控制端）',
          params: { sessionId: 'string', topics: 'TopicInput[]' },
        },
        {
          name: 'educate.curriculum.add',
          description: '追加一个知识点（需要控制端）',
          params: { sessionId: 'string', topic: 'TopicInput' },
        },
        {
          name: 'educate.curriculum.remove',
          description: '删除一个知识点（需要控制端）',
          params: { sessionId: 'string', topicId: 'string' },
        },
      ],
      events: [{ topic: 'educate.curriculum.updated', description: '大纲变更' }],
    },
  },
  activate({ register, use, log }) {
    const registry = use<PluginRegistry>('registry', 'registry');
    const sessions = use<SessionStore>('session', 'session');
    const store = use<Store>('store', 'store');
    const bus = use<Bus>('bus', 'bus');

    const load = async (sessionId: string): Promise<Topic[]> => {
      const topics = (await store.get<Topic[]>(COLLECTION, sessionId)) ?? [];
      return [...topics].sort((a, b) => a.order - b.order);
    };

    const save = async (sessionId: string, topics: Topic[]): Promise<Topic[]> => {
      const sorted = [...topics].sort((a, b) => a.order - b.order);
      await store.put(COLLECTION, sessionId, sorted);
      bus.publish('educate.curriculum', 'educate.curriculum.updated', { sessionId, count: sorted.length });
      return sorted;
    };

    const requireSession = async (sessionId: string): Promise<void> => {
      if (!(await sessions.get(sessionId))) throw fail('session.not_found', `会话不存在: ${sessionId}`);
    };

    const assertLease = (sessionId: string, ctx: CallContext): void => {
      registry.get<Lease>('lease', 'session.lease')?.assert(sessionId, ctx.connectionId);
    };

    const toTopic = (input: TopicInput, order: number): Topic => ({
      id: newId('top'),
      title: input.title,
      ...(input.summary === undefined ? {} : { summary: input.summary }),
      level: input.level ?? 'basic',
      order: input.order ?? order,
      ...(input.prereqs === undefined ? {} : { prereqs: input.prereqs }),
    });

    const replace = (sessionId: string, inputs: TopicInput[]): Promise<Topic[]> =>
      save(
        sessionId,
        inputs.map((input, index) => toTopic(input, index + 1)),
      );

    const add = async (sessionId: string, input: TopicInput): Promise<Topic[]> => {
      const topics = await load(sessionId);
      return save(sessionId, [...topics, toTopic(input, topics.length + 1)]);
    };

    const remove = async (sessionId: string, topicId: string): Promise<Topic[]> => {
      const topics = await load(sessionId);
      if (!topics.some((topic) => topic.id === topicId)) {
        throw fail('educate.curriculum.not_found', `知识点不存在: ${topicId}`);
      }
      return save(sessionId, topics.filter((topic) => topic.id !== topicId));
    };

    const outline = (topics: Topic[]): string => {
      if (topics.length === 0) return '（大纲为空）';
      return topics
        .map((topic, index) => {
          const level = { basic: '基础', intermediate: '进阶', advanced: '深入' }[topic.level];
          const summary = topic.summary ? ` — ${topic.summary}` : '';
          return `${index + 1}. [${level}] ${topic.title}${summary}（${topic.id}）`;
        })
        .join('\n');
    };

    register<ApiHandler>('api', 'educate.curriculum.get', async (params) => {
      const sessionId = requireString(params, 'sessionId');
      await requireSession(sessionId);
      return { topics: await load(sessionId) };
    });

    register<ApiHandler>('api', 'educate.curriculum.set', async (params, ctx) => {
      const sessionId = requireString(params, 'sessionId');
      await requireSession(sessionId);
      assertLease(sessionId, ctx);
      return { topics: await replace(sessionId, parseTopics(params, 'topics')) };
    });

    register<ApiHandler>('api', 'educate.curriculum.add', async (params, ctx) => {
      const sessionId = requireString(params, 'sessionId');
      await requireSession(sessionId);
      assertLease(sessionId, ctx);
      return { topics: await add(sessionId, parseTopic(params, 'topic')) };
    });

    register<ApiHandler>('api', 'educate.curriculum.remove', async (params, ctx) => {
      const sessionId = requireString(params, 'sessionId');
      await requireSession(sessionId);
      assertLease(sessionId, ctx);
      return { topics: await remove(sessionId, requireString(params, 'topicId')) };
    });

    const tool: Tool = {
      name: 'educate.curriculum',
      description: '维护本会话的知识点大纲：list / set / add / remove',
      input: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['list', 'set', 'add', 'remove'], description: '要做的操作' },
          topics: {
            type: 'array',
            description: 'set 时给出完整大纲',
            items: { type: 'object', properties: topicProperties, required: ['title'] },
          },
          topic: { type: 'object', description: 'add 时给出的知识点', properties: topicProperties, required: ['title'] },
          topicId: { type: 'string', description: 'remove 时指定知识点 id' },
        },
        required: ['action'],
        additionalProperties: false,
      },
      effects: [],
      preview: 'none',
      concurrency: 'safe',
      async run(input, ctx): Promise<ToolResult> {
        if (!isRecord(input) || typeof input.action !== 'string') {
          return failure('educate.curriculum.bad_input', 'params.action 必须是字符串');
        }
        if (!ctx.sessionId) return failure('educate.curriculum.no_session', '缺少会话上下文');

        if (input.action === 'list') {
          return { ok: true, output: outline(await load(ctx.sessionId)) };
        }
        if (input.action === 'set') {
          const inputs = parseTopicArray(input.topics);
          if (!inputs) return failure('educate.curriculum.bad_input', 'params.topics 必须是知识点数组');
          return { ok: true, output: outline(await replace(ctx.sessionId, inputs)) };
        }
        if (input.action === 'add') {
          const topic = parseTopicValue(input.topic);
          if (!topic) return failure('educate.curriculum.bad_input', 'params.topic 必须包含 title');
          return { ok: true, output: outline(await add(ctx.sessionId, topic)) };
        }
        if (input.action === 'remove') {
          if (typeof input.topicId !== 'string') {
            return failure('educate.curriculum.bad_input', 'params.topicId 必须是字符串');
          }
          try {
            return { ok: true, output: outline(await remove(ctx.sessionId, input.topicId)) };
          } catch (error) {
            return failure(codeOf(error), message(error));
          }
        }
        return failure('educate.curriculum.bad_action', `未知操作：${input.action}`);
      },
    };

    register<Tool>('tool', 'educate.curriculum', tool);
    log('教育模式课程就绪：知识点大纲');
  },
};

const topicProperties: Record<string, unknown> = {
  title: { type: 'string', description: '知识点标题' },
  summary: { type: 'string', description: '一句话说明' },
  level: { type: 'string', enum: LEVELS, description: '难度' },
  order: { type: 'number', description: '顺序，缺省按追加顺序' },
  prereqs: { type: 'array', items: { type: 'string' }, description: '先修知识点 id' },
};

function parseTopics(params: unknown, field: string): TopicInput[] {
  const value = isRecord(params) ? params[field] : undefined;
  const topics = parseTopicArray(value);
  if (!topics) throw fail('kernel.bad_request', `params.${field} 必须是知识点数组`);
  return topics;
}

function parseTopic(params: unknown, field: string): TopicInput {
  const value = isRecord(params) ? params[field] : undefined;
  const topic = parseTopicValue(value);
  if (!topic) throw fail('kernel.bad_request', `params.${field} 必须包含 title`);
  return topic;
}

function parseTopicArray(value: unknown): TopicInput[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const topics: TopicInput[] = [];
  for (const entry of value) {
    const topic = parseTopicValue(entry);
    if (!topic) return undefined;
    topics.push(topic);
  }
  return topics;
}

function parseTopicValue(value: unknown): TopicInput | undefined {
  if (!isRecord(value) || typeof value.title !== 'string' || value.title.trim() === '') return undefined;
  if (value.level !== undefined && (typeof value.level !== 'string' || !LEVELS.includes(value.level as TopicLevel))) {
    return undefined;
  }
  if (value.order !== undefined && typeof value.order !== 'number') return undefined;
  if (value.summary !== undefined && typeof value.summary !== 'string') return undefined;
  if (value.prereqs !== undefined && (!Array.isArray(value.prereqs) || value.prereqs.some((id) => typeof id !== 'string'))) {
    return undefined;
  }
  return {
    title: value.title.trim(),
    ...(value.summary === undefined ? {} : { summary: value.summary }),
    ...(value.level === undefined ? {} : { level: value.level as TopicLevel }),
    ...(value.order === undefined ? {} : { order: value.order }),
    ...(value.prereqs === undefined ? {} : { prereqs: value.prereqs as string[] }),
  };
}

function requireString(params: unknown, field: string): string {
  if (!isRecord(params) || typeof params[field] !== 'string') {
    throw fail('kernel.bad_request', `params.${field} 必须是字符串`);
  }
  return params[field] as string;
}

function failure(code: string, message: string): ToolResult {
  return { ok: false, failure: { code, message } };
}

function codeOf(error: unknown): string {
  return isRecord(error) && typeof error.code === 'string' ? error.code : 'kernel.internal';
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function fail(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
