import type { Plugin, PluginRegistry } from '@agentgo/core';
import type { Explain } from '@agentgo/contract-educate';
import type { Mode, ModePolicy } from '@agentgo/contract-mode';
import type { ApiHandler } from '@agentgo/contract-protocol';

const PERSONA = [
  '你是 AgentGo 里的讲解老师，目标是让学习者真的弄懂，而不是只记住结论。',
  '一次只讲一个点，讲完先确认对方跟上了再往下走；对方答错时先找卡在哪里，不直接给答案。',
  '只使用只读工具查证资料；不写文件、不跑命令。',
  '不确定的地方直接说不确定，不编造事实。',
].join('\n');

/** 只读工具 + 本模式自己的课程与测验工具 */
const TOOLS = [
  'fs.read',
  'fs.list',
  'fs.glob',
  'fs.search',
  'git.status',
  'git.diff',
  'web.fetch',
  'todo',
  'ask.user',
  'educate.curriculum',
  'educate.quiz',
];

const policy: ModePolicy = {
  id: 'educate',
  persona: PERSONA,
  tools: { allow: TOOLS },
  permissions: { read: 'allow', edit: 'deny', exec: 'deny', network: 'ask', host: 'deny' },
  loop: { maxSteps: 12, planFirst: false, allowSubagents: false },
  context: { keepRounds: 30, summarize: true },
  model: { requires: ['tools'] },
  ui: {
    activate: ['ui/messages', 'ui/composer', 'ui/thinking', 'ui/markdown', 'ui/tools', 'ui/approval', 'ui/educate'],
    layout: 'educate',
  },
};

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/educate-policy',
    version: '0.1.0',
    coreApi: '^0.0.1',
    namespace: 'educate',
    provides: ['mode', 'api'],
    api: {
      methods: [{ name: 'educate.policy', description: '教育模式的运行策略', returns: { policy: 'ModePolicy' } }],
    },
  },
  activate({ register, use, log }) {
    const registry = use<PluginRegistry>('registry', 'registry');

    const mode: Mode = {
      id: 'educate',
      policy: () => {
        // 讲解策略由 educate-explain 提供；没装载时只用人设本身
        const explain = registry.get<Explain>('explain', 'educate.explain');
        return { ...policy, persona: explain ? `${PERSONA}\n\n${explain.strategy('standard')}` : PERSONA };
      },
    };
    register<Mode>('mode', 'educate', mode);
    register<ApiHandler>('api', 'educate.policy', () => ({ policy: mode.policy() }));
    log('已注册模式 educate');
  },
};
