import type { Plugin, PluginRegistry } from '@agentgo/core';
import type { Bus } from '@agentgo/contract-bus';
import type { Progress, ProgressItem, Quiz, QuizInput } from '@agentgo/contract-educate';
import type { ApiHandler, CallContext } from '@agentgo/contract-protocol';
import type { Lease, SessionStore } from '@agentgo/contract-session';
import type { Store } from '@agentgo/contract-store';
import type { Tool, ToolResult } from '@agentgo/contract-tool';
import { newId } from '@agentgo/lib-ids';

const COLLECTION = 'educate.quiz';

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/educate-quiz',
    version: '0.1.0',
    coreApi: '^0.0.1',
    namespace: 'educate.quiz',
    provides: ['api', 'tool'],
    requires: ['@agentgo/store-jsonl', '@agentgo/bus', '@agentgo/session', '@agentgo/educate-progress'],
    api: {
      methods: [
        {
          name: 'educate.quiz.list',
          description: '练习题列表，可按知识点过滤',
          params: { sessionId: 'string', topicId: 'string?' },
          returns: { quizzes: 'Quiz[]' },
        },
        {
          name: 'educate.quiz.create',
          description: '出一道练习题（需要控制端）',
          params: { sessionId: 'string', topicId: 'string', question: 'string', options: 'string[]?', answer: 'string' },
        },
        {
          name: 'educate.quiz.answer',
          description: '作答并判分，结果计入学习进度（需要控制端）',
          params: { sessionId: 'string', quizId: 'string', answer: 'string' },
        },
      ],
      events: [
        { topic: 'educate.quiz.created', description: '新增练习题' },
        { topic: 'educate.quiz.answered', description: '练习题已作答' },
      ],
    },
  },
  activate({ register, use, log }) {
    const registry = use<PluginRegistry>('registry', 'registry');
    const sessions = use<SessionStore>('session', 'session');
    const store = use<Store>('store', 'store');
    const bus = use<Bus>('bus', 'bus');
    const progress = use<Progress>('progress', 'educate.progress');

    const key = (sessionId: string, quizId: string): string => `${sessionId}:${quizId}`;

    const requireSession = async (sessionId: string): Promise<void> => {
      if (!(await sessions.get(sessionId))) throw fail('session.not_found', `会话不存在: ${sessionId}`);
    };

    const assertLease = (sessionId: string, ctx: CallContext): void => {
      registry.get<Lease>('lease', 'session.lease')?.assert(sessionId, ctx.connectionId);
    };

    const list = async (sessionId: string, topicId?: string): Promise<Quiz[]> => {
      const { items } = await store.list<Quiz>(COLLECTION, { prefix: `${sessionId}:`, limit: 500 });
      return items
        .map(({ value }) => value)
        .filter((quiz) => topicId === undefined || quiz.topicId === topicId)
        .sort((a, b) => a.createdAt - b.createdAt);
    };

    const create = async (sessionId: string, input: QuizInput): Promise<Quiz> => {
      const quiz: Quiz = { id: newId('qz'), sessionId, ...input, createdAt: Date.now() };
      await store.put(COLLECTION, key(sessionId, quiz.id), quiz);
      bus.publish('educate.quiz', 'educate.quiz.created', { sessionId, quizId: quiz.id, topicId: quiz.topicId });
      return quiz;
    };

    const answer = async (
      sessionId: string,
      quizId: string,
      given: string,
    ): Promise<{ quiz: Quiz; correct: boolean; progress: ProgressItem }> => {
      const quiz = await store.get<Quiz>(COLLECTION, key(sessionId, quizId));
      if (!quiz) throw fail('educate.quiz.not_found', `练习题不存在: ${quizId}`);
      if (quiz.answeredAt !== undefined) throw fail('educate.quiz.answered', `练习题已作答: ${quizId}`);

      const correct = normalize(given) === normalize(quiz.answer);
      const graded: Quiz = { ...quiz, answeredAt: Date.now(), given, correct };
      await store.put(COLLECTION, key(sessionId, quizId), graded);

      const item = await progress.update(sessionId, quiz.topicId, { correct });
      bus.publish('educate.quiz', 'educate.quiz.answered', { sessionId, quizId, correct });
      return { quiz: graded, correct, progress: item };
    };

    const parseInput = (value: unknown): QuizInput | undefined => {
      if (!isRecord(value)) return undefined;
      if (typeof value.topicId !== 'string' || value.topicId === '') return undefined;
      if (typeof value.question !== 'string' || value.question.trim() === '') return undefined;
      if (typeof value.answer !== 'string' || value.answer.trim() === '') return undefined;
      if (value.options !== undefined && (!Array.isArray(value.options) || value.options.some((o) => typeof o !== 'string'))) {
        return undefined;
      }
      if (value.explanation !== undefined && typeof value.explanation !== 'string') return undefined;
      return {
        topicId: value.topicId,
        question: value.question.trim(),
        answer: value.answer.trim(),
        ...(value.options === undefined ? {} : { options: value.options as string[] }),
        ...(value.explanation === undefined ? {} : { explanation: value.explanation }),
      };
    };

    register<ApiHandler>('api', 'educate.quiz.list', async (params) => {
      const sessionId = requireString(params, 'sessionId');
      await requireSession(sessionId);
      const topicId = isRecord(params) && typeof params.topicId === 'string' ? params.topicId : undefined;
      return { quizzes: await list(sessionId, topicId) };
    });

    register<ApiHandler>('api', 'educate.quiz.create', async (params, ctx) => {
      const sessionId = requireString(params, 'sessionId');
      await requireSession(sessionId);
      assertLease(sessionId, ctx);
      const input = parseInput(params);
      if (!input) throw fail('kernel.bad_request', '需要 topicId、question 与 answer');
      return { quiz: await create(sessionId, input) };
    });

    register<ApiHandler>('api', 'educate.quiz.answer', async (params, ctx) => {
      const sessionId = requireString(params, 'sessionId');
      const quizId = requireString(params, 'quizId');
      const given = requireString(params, 'answer');
      await requireSession(sessionId);
      assertLease(sessionId, ctx);
      return answer(sessionId, quizId, given);
    });

    const tool: Tool = {
      name: 'educate.quiz',
      description: '给学习者出练习题：create 出题，list 查看已有题目',
      input: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['create', 'list'], description: '要做的操作' },
          topicId: { type: 'string', description: '知识点 id；list 时可省略' },
          question: { type: 'string', description: '题目' },
          options: { type: 'array', items: { type: 'string' }, description: '选择题的选项' },
          answer: { type: 'string', description: '标准答案' },
          explanation: { type: 'string', description: '判分后给出的解释' },
        },
        required: ['action'],
        additionalProperties: false,
      },
      effects: [],
      preview: 'none',
      concurrency: 'safe',
      async run(input, ctx): Promise<ToolResult> {
        if (!isRecord(input) || typeof input.action !== 'string') {
          return failure('educate.quiz.bad_input', 'params.action 必须是字符串');
        }
        if (!ctx.sessionId) return failure('educate.quiz.no_session', '缺少会话上下文');

        if (input.action === 'list') {
          const topicId = typeof input.topicId === 'string' ? input.topicId : undefined;
          const quizzes = await list(ctx.sessionId, topicId);
          if (quizzes.length === 0) return { ok: true, output: '（还没有练习题）' };
          const body = quizzes
            .map((quiz) => {
              const options = quiz.options ? `\n  选项：${quiz.options.join(' / ')}` : '';
              const state = quiz.answeredAt === undefined ? '未作答' : quiz.correct ? '已答对' : '已答错';
              return `- ${quiz.id}（${quiz.topicId}，${state}）${quiz.question}${options}`;
            })
            .join('\n');
          return { ok: true, output: body };
        }

        if (input.action === 'create') {
          const parsed = parseInput(input);
          if (!parsed) return failure('educate.quiz.bad_input', '需要 topicId、question 与 answer');
          const quiz = await create(ctx.sessionId, parsed);
          return { ok: true, output: `已出题 ${quiz.id}：${quiz.question}` };
        }

        return failure('educate.quiz.bad_action', `未知操作：${input.action}`);
      },
    };

    register<Tool>('tool', 'educate.quiz', tool);
    log('教育模式练习就绪：出题、判分、计入进度');
  },
};

function normalize(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, ' ');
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

function fail(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
