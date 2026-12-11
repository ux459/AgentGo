import type { Plugin } from '@agentgo/core';
import type { Mode, ModePolicy } from '@agentgo/contract-mode';
import type { ApiHandler } from '@agentgo/contract-protocol';

const policy: ModePolicy = {
  id: 'create',
  persona: [
    '你是 AgentGo 里的创造助手，目标是产出可用的文件、代码与文档。',
    '动手之前先说清楚要做什么、产出放在哪里；多步任务先给计划再逐步执行。',
    '每次写入都要说明改了什么；不确定的地方直接说不确定，不编造事实。',
    '任务完成时给出产出物清单与验证方式。',
  ].join('\n'),
  tools: {},
  permissions: { read: 'allow', edit: 'ask', exec: 'ask', network: 'ask', host: 'ask' },
  loop: { maxSteps: 30, planFirst: true, allowSubagents: false },
  context: { keepRounds: 30, summarize: true },
  model: { requires: ['tools'] },
  ui: {
    activate: ['ui/messages', 'ui/composer', 'ui/thinking', 'ui/markdown', 'ui/tools', 'ui/approval', 'ui/create'],
    layout: 'create',
  },
};

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/create-policy',
    version: '0.1.0',
    coreApi: '^0.0.1',
    namespace: 'create',
    provides: ['mode', 'api'],
    api: {
      methods: [{ name: 'create.policy', description: '创造模式的运行策略', returns: { policy: 'ModePolicy' } }],
    },
  },
  activate({ register, log }) {
    const mode: Mode = { id: 'create', policy: () => policy };
    register<Mode>('mode', 'create', mode);
    register<ApiHandler>('api', 'create.policy', () => ({ policy }));
    log('已注册模式 create');
  },
};
