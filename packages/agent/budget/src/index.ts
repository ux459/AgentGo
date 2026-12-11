import type { Plugin } from '@agentgo/core';
import type { Budget, BudgetPolicy, BudgetUsage } from '@agentgo/contract-agent';
import type { Bus } from '@agentgo/contract-bus';
import type { ApiHandler } from '@agentgo/contract-protocol';
import type { Store } from '@agentgo/contract-store';

const COLLECTION = 'budget.policy';
const KEY = 'default';

const DEFAULT_POLICY: BudgetPolicy = {
  run: { maxTokens: 2_000_000, maxToolCalls: 64 },
  agent: { maxTokens: 8_000_000 },
  global: { maxTokens: 32_000_000, maxConcurrentRuns: 4 },
};

interface RunUsage {
  agentId?: string;
  inputTokens: number;
  outputTokens: number;
  toolCalls: number;
}

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/agent-budget',
    version: '0.1.0',
    coreApi: '^0.0.1',
    namespace: 'budget',
    provides: ['budget', 'api'],
    requires: ['@agentgo/store-jsonl', '@agentgo/bus'],
    api: {
      methods: [
        { name: 'budget.get', description: '配额策略与当前用量', returns: { policy: 'BudgetPolicy', usage: 'BudgetUsage' } },
        { name: 'budget.set', description: '整份覆盖配额策略（仅本机）' },
      ],
      events: [{ topic: 'budget.exhausted', description: '某一级配额耗尽' }],
    },
  },
  activate({ register, use, log }) {
    const store = use<Store>('store', 'store');
    const bus = use<Bus>('bus', 'bus');
    const runs = new Map<string, RunUsage>();
    const agents = new Map<string, { inputTokens: number; outputTokens: number }>();
    const global = { inputTokens: 0, outputTokens: 0 };

    const load = async (): Promise<BudgetPolicy> => {
      const stored = await store.get<BudgetPolicy>(COLLECTION, KEY);
      return stored ? structuredClone(stored) : structuredClone(DEFAULT_POLICY);
    };

    const exhausted = (runId: string, agentId: string | undefined, level: string, limit: number): Error => {
      bus.publish('budget', 'budget.exhausted', { runId, agentId, level, limit });
      return fail('budget.exhausted', `${level} 级配额耗尽（上限 ${limit}）`);
    };

    const budget: Budget = {
      id: 'budget',
      policy: load,

      async setPolicy(policy: BudgetPolicy): Promise<void> {
        await store.put(COLLECTION, KEY, checkPolicy(policy));
      },

      async acquire(runId: string, agentId?: string): Promise<void> {
        if (runs.has(runId)) return;
        const policy = await load();
        if (runs.size >= policy.global.maxConcurrentRuns) {
          throw exhausted(runId, agentId, 'global', policy.global.maxConcurrentRuns);
        }
        runs.set(runId, { agentId, inputTokens: 0, outputTokens: 0, toolCalls: 0 });
      },

      release(runId: string): void {
        runs.delete(runId);
      },

      async consume(runId, usage): Promise<void> {
        const policy = await load();
        const entry = runs.get(runId) ?? { inputTokens: 0, outputTokens: 0, toolCalls: 0 };
        runs.set(runId, entry);

        const inputTokens = usage.inputTokens ?? 0;
        const outputTokens = usage.outputTokens ?? 0;
        entry.inputTokens += inputTokens;
        entry.outputTokens += outputTokens;
        entry.toolCalls += usage.toolCalls ?? 0;
        global.inputTokens += inputTokens;
        global.outputTokens += outputTokens;

        const agent = entry.agentId ? (agents.get(entry.agentId) ?? { inputTokens: 0, outputTokens: 0 }) : undefined;
        if (agent && entry.agentId) {
          agent.inputTokens += inputTokens;
          agent.outputTokens += outputTokens;
          agents.set(entry.agentId, agent);
        }

        const runTokens = entry.inputTokens + entry.outputTokens;
        if (runTokens > policy.run.maxTokens) throw exhausted(runId, entry.agentId, 'run', policy.run.maxTokens);
        if (entry.toolCalls > policy.run.maxToolCalls) {
          throw exhausted(runId, entry.agentId, 'run', policy.run.maxToolCalls);
        }
        if (agent && agent.inputTokens + agent.outputTokens > policy.agent.maxTokens) {
          throw exhausted(runId, entry.agentId, 'agent', policy.agent.maxTokens);
        }
        if (global.inputTokens + global.outputTokens > policy.global.maxTokens) {
          throw exhausted(runId, entry.agentId, 'global', policy.global.maxTokens);
        }
      },

      async snapshot(): Promise<{ policy: BudgetPolicy; usage: BudgetUsage }> {
        return {
          policy: await load(),
          usage: {
            run: Object.fromEntries(
              [...runs].map(([runId, usage]) => [
                runId,
                { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, toolCalls: usage.toolCalls },
              ]),
            ),
            agent: Object.fromEntries([...agents]),
            global: { inputTokens: global.inputTokens, outputTokens: global.outputTokens, activeRuns: runs.size },
          },
        };
      },
    };

    register<Budget>('budget', 'budget', budget);

    register<ApiHandler>('api', 'budget.get', () => budget.snapshot());

    register<ApiHandler>('api', 'budget.set', async (params, ctx) => {
      if (ctx.principal?.kind !== 'local') {
        throw fail('kernel.unauthorized', '该方法只允许本机身份调用');
      }
      if (!isRecord(params) || !isRecord(params.policy)) {
        throw fail('kernel.bad_request', 'params.policy 必须是对象');
      }
      await budget.setPolicy(params.policy as unknown as BudgetPolicy);
      return budget.snapshot();
    });

    log('配额就绪：run / agent / global 三级');
  },
};

function checkPolicy(policy: BudgetPolicy): BudgetPolicy {
  if (!isRecord(policy) || !isRecord(policy.run) || !isRecord(policy.agent) || !isRecord(policy.global)) {
    throw fail('kernel.bad_request', '策略必须包含 run / agent / global');
  }
  return {
    run: { maxTokens: positive(policy.run.maxTokens, 'run.maxTokens'), maxToolCalls: positive(policy.run.maxToolCalls, 'run.maxToolCalls') },
    agent: { maxTokens: positive(policy.agent.maxTokens, 'agent.maxTokens') },
    global: {
      maxTokens: positive(policy.global.maxTokens, 'global.maxTokens'),
      maxConcurrentRuns: positive(policy.global.maxConcurrentRuns, 'global.maxConcurrentRuns'),
    },
  };
}

function positive(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw fail('kernel.bad_request', `${field} 必须是正数`);
  }
  return value;
}

function fail(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
