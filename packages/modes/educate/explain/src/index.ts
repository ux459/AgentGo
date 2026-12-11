import type { Explain, ExplainLevel, ExplainPlan, ExplainStep } from '@agentgo/contract-educate';
import type { Plugin } from '@agentgo/core';
import type { ApiHandler } from '@agentgo/contract-protocol';

const LEVELS: ExplainLevel[] = ['intro', 'standard', 'deep'];

const STRATEGY: Record<ExplainLevel, string> = {
  intro: '用一句话说清它是什么、解决什么问题；先给一个生活中的类比，再给一个最小例子。',
  standard: [
    '苏格拉底式提问：先问学习者是怎么想的，再顺着他的回答追问，让他自己发现漏洞。',
    '每个抽象概念配一个类比；每个类比之后回到正题，指出类比在哪里不成立。',
    '讲完一段就停下来确认：用自己的话复述一遍，或者做一道小题。',
  ].join('\n'),
  deep: [
    '先讲清它为什么存在：没有它时会发生什么，代价是什么。',
    '给出机制与边界：什么情况下会失效，常见的误解是什么。',
    '让学习者自己推一遍结论，再对照真实实现或资料核对。',
  ].join('\n'),
};

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/educate-explain',
    version: '0.1.0',
    coreApi: '^0.0.1',
    namespace: 'educate.explain',
    provides: ['explain', 'api'],
    api: {
      methods: [
        {
          name: 'educate.explain.plan',
          description: '某个知识点的讲解计划：提问链、类比、例子与检查点',
          params: { topic: 'string', level: 'intro | standard | deep?' },
          returns: { plan: 'ExplainPlan' },
        },
      ],
    },
  },
  activate({ register, log }) {
    const explain: Explain = {
      id: 'educate.explain',

      strategy(level: ExplainLevel): string {
        return `讲解要求：${STRATEGY[level]}`;
      },

      plan(topic: string, level: ExplainLevel): ExplainPlan {
        const steps: ExplainStep[] = [
          { kind: 'question', text: `提到「${topic}」，你现在是怎么理解的？哪里最没把握？` },
          { kind: 'analogy', text: `用一个贴近日常的类比解释「${topic}」，并指出类比不成立的地方。` },
          { kind: 'example', text: `给一个能自己动手验证的最小例子，说明「${topic}」在什么条件下成立。` },
          { kind: 'check', text: `让学习者用自己的话复述「${topic}」，或出一道小题检验。` },
        ];
        if (level === 'deep') {
          steps.splice(1, 0, {
            kind: 'question',
            text: `如果没有「${topic}」，会遇到什么问题？代价是什么？`,
          });
          steps.push({ kind: 'check', text: `让学习者自己推一遍结论，再对照资料核对边界与常见误解。` });
        }
        return { topic, level, steps, prompt: explain.strategy(level) };
      },
    };

    register<Explain>('explain', 'educate.explain', explain);

    register<ApiHandler>('api', 'educate.explain.plan', (params) => {
      if (!isRecord(params) || typeof params.topic !== 'string' || params.topic.trim() === '') {
        throw fail('kernel.bad_request', 'params.topic 必须是非空字符串');
      }
      const level = parseLevel(params.level);
      return { plan: explain.plan(params.topic.trim(), level) };
    });

    log('讲解策略就绪：苏格拉底式提问、类比、分级解释');
  },
};

function parseLevel(value: unknown): ExplainLevel {
  if (value === undefined) return 'standard';
  if (typeof value !== 'string' || !LEVELS.includes(value as ExplainLevel)) {
    throw fail('kernel.bad_request', 'params.level 必须是 intro / standard / deep');
  }
  return value as ExplainLevel;
}

function fail(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
