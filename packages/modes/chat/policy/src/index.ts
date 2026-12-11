import type { Plugin } from '@agentgo/core';
import type { Mode, ModePolicy } from '@agentgo/contract-mode';
import type { ApiHandler } from '@agentgo/contract-protocol';

const policy: ModePolicy = {
  id: 'chat',
  persona: [
    '你是 AgentGo 里的对话助手。',
    '回答直接、具体，不确定就说不确定，不编造事实。',
    '需要动文件、跑命令或联网时，先说明要做什么。',
  ].join('\n'),
  tools: {},
  permissions: { read: 'allow', edit: 'ask', exec: 'ask', network: 'ask', host: 'ask' },
  loop: { maxSteps: 12, planFirst: false, allowSubagents: false },
  context: { keepRounds: 20, summarize: true },
  model: { requires: ['tools'] },
  ui: { activate: ['ui/messages', 'ui/composer', 'ui/thinking', 'ui/markdown', 'ui/tools', 'ui/approval'], layout: 'chat' },
};

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/chat-policy',
    version: '0.1.0',
    coreApi: '^0.0.1',
    namespace: 'chat',
    provides: ['mode', 'api'],
    api: {
      methods: [{ name: 'chat.policy', description: '对话模式的运行策略', returns: { policy: 'ModePolicy' } }],
    },
  },
  activate({ register, log }) {
    const mode: Mode = { id: 'chat', policy: () => policy };
    register<Mode>('mode', 'chat', mode);
    register<ApiHandler>('api', 'chat.policy', () => ({ policy }));
    log('已注册模式 chat');
  },
};
